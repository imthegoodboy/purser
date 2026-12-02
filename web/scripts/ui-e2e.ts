/**
 * ui-e2e.ts - drive the Purser dashboard in Edge with a QoreX test double,
 * against the live QoreChain testnet: connect, link an agent session key,
 * sign a payee policy (relayed to the contract by /api/relay), message the
 * agent, and revoke the key.
 *
 * The wallet is @qorechain/qorex-wallet-mock, QoreChain's official test
 * double of QoreX: same `window.qorex` objects, real hybrid secp256k1 +
 * ML-DSA-87 signing. A fresh owner is funded with a little test QOR from the
 * relayer account (RELAYER_MNEMONIC in .env, never printed).
 *
 *   pnpm dev            (in another terminal, with .env)
 *   pnpm ui-e2e         SHOTS_DIR=… to keep screenshots elsewhere
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createQorexMock } from "@qorechain/qorex-wallet-mock";
import {
  createClient,
  deriveNativeAccount,
  derivePqcCanonical,
  deriveUnifiedAccount,
  directSignerFromPrivateKey,
  ensurePqcRegistered,
  generateMnemonic,
  signAuthenticatorLinkEd25519,
} from "@qorechain/sdk";
import { chromium, type Page } from "playwright-core";
import { bytesToHex } from "viem";
import { broadcastNative, sendMsg } from "../server/native";
import { waitForNativeTx } from "../src/lib/chain";
import { NETWORK } from "../src/lib/config";

const BASE = process.env.UI_BASE ?? "http://localhost:5173";
const SHOTS = process.env.SHOTS_DIR ?? "ui-shots";
mkdirSync(SHOTS, { recursive: true });

const env = Object.fromEntries(
  readFileSync(".env", "utf8")
    .split(/\r?\n/)
    .filter((l) => /^[A-Z0-9_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^"(.*)"$/, "$1")]),
);

const step = (s: string) => console.log(`\n> ${s}`);
const ok = (s: string) => console.log(`  ok ${s}`);
const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, `e2e-${name}.png`), fullPage: true });
const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64url");

async function main() {
  console.log(`Purser UI end-to-end against ${BASE} on ${NETWORK.nativeChainId}`);

  step("A fresh QoreX owner, funded, with its ML-DSA-87 key registered");
  if (!env.RELAYER_MNEMONIC) throw new Error("RELAYER_MNEMONIC missing from .env");
  const funder = await deriveUnifiedAccount(env.RELAYER_MNEMONIC, 0);
  const mnemonic = generateMnemonic();
  const owner = await deriveNativeAccount(mnemonic);
  const fund = await broadcastNative(funder, [sendMsg(funder.cosmos, owner.address, 700_000n)]);
  assert.equal(fund.code, 0, "funding refused");
  await waitForNativeTx(fund.txHash);
  const signer = await directSignerFromPrivateKey(owner.privateKey, "qor");
  const pqcKeypair = derivePqcCanonical(owner.address, mnemonic);
  const tx = await createClient().connectTx(signer, { pqcKeypair });
  await ensurePqcRegistered(tx, { pqcKeypair, rest: NETWORK.rest, fee: { amount: [{ denom: "uqor", amount: "60000" }], gas: "600000" } });
  ok(`owner ${owner.address}`);

  step("An agent: ed25519 session key + identity account, and its link code");
  const sessionKey = randomBytes(32);
  const identity = await deriveUnifiedAccount(generateMnemonic(), 0);
  const proof = signAuthenticatorLinkEd25519({ chainId: NETWORK.nativeChainId, account: owner.address, privateKey: sessionKey });
  const code =
    "pr1:" +
    b64url(
      JSON.stringify({
        v: 1,
        owner: owner.address,
        agent: identity.cosmos,
        agentEvm: identity.evm,
        pubkey: bytesToHex(proof.pubkey).slice(2),
        proof: bytesToHex(proof.possessionProof).slice(2),
        label: "E2E research agent",
      }),
    );
  ok(`agent identity ${identity.cosmos}`);

  const browser = await chromium.launch({ channel: "msedge", headless: true });
  let current: Page | undefined;
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await ctx.addInitScript({ content: createQorexMock({ profile: "current", mnemonic }).initScript() });
    const page = await ctx.newPage();
    current = page;
    page.on("pageerror", (e) => console.log(`  page error: ${e.message}`));

    step("Connect QoreX on the overview: onboarding checklist, no agents yet");
    await page.goto(`${BASE}/app`);
    await page.getByRole("button", { name: "Connect QoreX" }).last().click();
    await page.getByText("Get your first agent paying").waitFor({ timeout: 30_000 });
    await page.getByText("No agents linked yet").waitFor({ timeout: 30_000 });
    await shot(page, "1-overview-empty");
    ok("connected, onboarding and empty state shown");

    step("Link the agent: paste the code, set limits, sign in QoreX");
    await page.goto(`${BASE}/app/link`);
    await page.fill("#link-code", code);
    await page.getByText("Valid: the agent holds this key").waitFor({ timeout: 30_000 });
    await page.fill("#per-tx", "0.5");
    await page.fill("#daily", "2");
    await page.fill("#hours", "2");
    await page.getByText("Pay up to 0.5 QOR at a time").waitFor();
    await page.getByText("purser.mjs owner link pr1:").waitFor();
    await shot(page, "2-link-filled");
    await page.getByText("Or try signing in QoreX").click();
    await page.getByRole("button", { name: "Link agent in QoreX" }).click();
    await page.getByText("E2E research agent is linked.").waitFor({ timeout: 120_000 });
    ok("session key linked on chain");

    step("Set the first payee policy (relayed to setPolicy)");
    await page.getByLabel("Payee 1 address").fill("0xcec2f97d60b5D47d21287CD0B568b40d2f0751Ee");
    await page.getByLabel("Payee 1 name").fill("weather-api");
    await page.getByLabel("Payee 1 daily cap in QOR").fill("1");
    await page.getByRole("button", { name: "Sign policy in QoreX" }).click();
    await Promise.race([
      page.getByText("Policy saved").waitFor({ timeout: 180_000 }),
      page
        .locator(".note.bad, .note.warn[role=alert]")
        .first()
        .waitFor({ timeout: 180_000 })
        .then(async () => {
          throw new Error(`policy failed: ${await page.locator(".note.bad, .note.warn[role=alert]").first().innerText()}`);
        }),
    ]);
    await shot(page, "3-policy-saved");
    ok("policy verified and stored by the contract");

    step("Agents page shows the agent as active, with its payee");
    await page.goto(`${BASE}/app/agents`);
    // The on-chain label ("purser:0x<agent> <name>", 64 bytes) keeps only the start of a long name.
    await page.getByText("E2E research").first().waitFor({ timeout: 60_000 });
    await page.locator(".agent-card .pill.ok").first().waitFor({ timeout: 60_000 });
    await page.getByText("weather-api").first().waitFor({ timeout: 60_000 });
    await shot(page, "4-agents-active");
    ok("agent card active with weather-api");

    step("Message the agent from the agent page");
    await page.goto(`${BASE}/app/agent/${identity.evm}`);
    await page.fill("#message", `E2E check ${new Date().toISOString()}: do not buy anything today.`);
    await page.getByRole("button", { name: "Sign and send" }).click();
    await page.getByText("Sent and verified by the chain.").waitFor({ timeout: 120_000 });
    await page.goto(`${BASE}/app/messages`);
    await page.getByText("ML-DSA-87 verified by chain").first().waitFor({ timeout: 60_000 });
    await shot(page, "5-message-sent");
    ok("message signed, included, listed in Messages as ML-DSA-87 verified");

    step("Revoke the agent's session key (kill switch)");
    await page.goto(`${BASE}/app/agents`);
    await page.getByRole("button", { name: "Revoke" }).first().click();
    await page.getByRole("button", { name: "Revoke in QoreX" }).click();
    await page.getByText("Session key revoked.").waitFor({ timeout: 120_000 });
    await page.waitForTimeout(4000);
    await shot(page, "6-revoked");
    ok("session key revoked");
  } catch (err) {
    if (current) await shot(current, "failure").catch(() => undefined);
    throw err;
  } finally {
    await browser.close();
  }
  console.log("\nAll UI end-to-end checks passed.");
}

main().catch((err) => {
  console.error("\nUI E2E FAILED:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
