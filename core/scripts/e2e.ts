/**
 * End-to-end on qorechain-diana: every lock of QoreGuard exercised for real.
 * Uses the dev accounts in core/.env (owner, agent identity = GAS, merchant) and
 * a fresh ed25519 session key per run.
 *
 *   QOREGUARD_ADDRESS=0x… pnpm e2e
 */
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { deriveUnifiedAccount, buildPhantomExecuteCosmos, buildPhantomExecuteEvm, fetchAuthNonce, resolveEvmAuthDigestVersion, decodeAuthenticatorExecutions } from "@qorechain/sdk";
import { ed25519 } from "@noble/curves/ed25519";
import { toFunctionSelector } from "viem";
import {
  ChainRefusal,
  QOREGUARD_ABI,
  QoreGuardAgent,
  broadcast,
  checkTransaction,
  formatQor,
  guardAddress,
  linkAgent,
  makeLinkCode,
  messageAgent,
  networkFromEnv,
  ownerMessages,
  parseLinkCode,
  revokeAgent,
  setPolicy,
  toEvm,
  toUqor,
  unifiedOwner,
  uqorToWei,
  waitForTx,
} from "../src/index.ts";

const env = Object.fromEntries(
  readFileSync(new URL("../.env", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => /^[A-Z0-9_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^"(.*)"$/, "$1")]),
);
const net = networkFromEnv();
const guard = guardAddress();
if (!guard) throw new Error("set QOREGUARD_ADDRESS");

// A fresh payee per run: the contract's per-payee daily cap is per UTC day.
const run = 2 + Math.floor(Math.random() * 100_000);
const [owner, identity, merchant, stranger] = await Promise.all([
  deriveUnifiedAccount(env.OWNER_MNEMONIC, 0),
  deriveUnifiedAccount(env.GAS_MNEMONIC, 0),
  deriveUnifiedAccount(env.MERCHANT_MNEMONIC, run),
  deriveUnifiedAccount(env.MERCHANT_MNEMONIC, 1),
]);
const ownerSigner = unifiedOwner(net, owner);
const sessionKey = randomBytes(32);
const keys = { sessionKey: Uint8Array.from(sessionKey), identity };
const agent = new QoreGuardAgent(net, guard, keys, owner.cosmos);
const selectors = {
  pay: toFunctionSelector(QOREGUARD_ABI.find((x: any) => x.type === "function" && x.name === "pay") as any),
  postNote: toFunctionSelector(QOREGUARD_ABI.find((x: any) => x.type === "function" && x.name === "postNote") as any),
};

let step = 0;
const log = (s: string) => console.log(`${String(++step).padStart(2)}. ${s}`);
async function refused(p: Promise<unknown>, re: RegExp, what: string) {
  try {
    await p;
  } catch (e) {
    const m = (e as Error).message;
    assert.match(m, re, `${what}: unexpected refusal "${m}"`);
    log(`${what}: refused — ${m.split("\n")[0].slice(0, 160)}${(e as ChainRefusal).txHash ? `  (tx ${(e as ChainRefusal).txHash})` : ""}`);
    return;
  }
  assert.fail(`${what}: expected a refusal`);
}

// 1. link a fresh session key (chain lock)
const code = parseLinkCode(makeLinkCode(net, keys, owner.cosmos, "e2e agent"));
const linkTx = await linkAgent(net, ownerSigner, code, { perTxUqor: toUqor(1), dailyUqor: toUqor(20), hours: 2 }, guard, selectors);
log(`owner linked session key (per payment 1 QOR, per day 20 QOR, 2 h, evm calls: pay + postNote only)  ${linkTx}`);

// 2. owner policy with ML-DSA-87, verified by the contract
const validUntil = BigInt(Math.floor(Date.now() / 1000) + 3 * 86400);
const pol = await setPolicy(net, ownerSigner, owner, guard, identity.cosmos, validUntil, [
  { payee: toEvm(merchant.cosmos), dailyCap: uqorToWei(toUqor("1.5")), label: "weather-api" },
]);
log(`owner policy set (weather-api, 1.5 QOR/day): native ${pol.nativeTx}, setPolicy ${pol.evmTx} gas ${pol.gasUsed}`);

const st = await agent.status();
assert.equal(st.session.state, "active");
assert.equal(st.policy?.payees.length, 1);
assert.deepEqual(st.problems, []);
log(`status: session ${st.session.state}, limits ${formatQor(st.chainRule!.perTxUqor)}/${formatQor(st.chainRule!.dailyUqor)}, payees ${st.policy!.payees.map((p) => p.label)}`);

// 3. a good payment
const before = await (await fetch(`${net.rest}/cosmos/bank/v1beta1/balances/${merchant.cosmos}/by_denom?denom=uqor`)).json().catch(() => ({ balance: { amount: "0" } }));
const paid = await agent.pay({ payee: "weather-api", amountUqor: toUqor("0.4"), purpose: "Forecast for Berlin, 7 days" });
const after = await (await fetch(`${net.rest}/cosmos/bank/v1beta1/balances/${merchant.cosmos}/by_denom?denom=uqor`)).json();
assert.equal(BigInt(after.balance.amount) - BigInt(before?.balance?.amount ?? "0"), toUqor("0.4"));
log(`paid 0.4 QOR to weather-api, merchant +0.4 QOR, envelope ML-DSA-87 verified by chain: ${paid.pqcVerified}  ${paid.txHash}`);

const report = await checkTransaction(net, paid.txHash, guard);
assert.equal(report.qoreguard?.agentSignatureValid, true);
assert.equal(report.pqcVerified, true);
log(`check_transaction: agent ML-DSA-87 signature over "${report.qoreguard?.signedMessage.slice(0, 40)}…" valid`);

// 4. refusals: MCP preflight, chain, contract
await refused(agent.pay({ payee: "weather-api", amountUqor: toUqor("1.2"), purpose: "too much" }), /per-payment limit/, "1.2 QOR (preflight)");
await refused(agent.pay({ payee: "weather-api", amountUqor: toUqor("1.2"), purpose: "too much", skipChecks: true }), /per-tx limit|spending limit/, "1.2 QOR forced past the MCP checks: QoreChain");
await refused(agent.pay({ payee: stranger.cosmos, amountUqor: toUqor("0.1"), purpose: "not allowed", skipChecks: true }), /refused/i, "0.1 QOR to a payee the owner never allowed: contract");
await agent.pay({ payee: "weather-api", amountUqor: toUqor("0.9"), purpose: "Forecast for Paris" });
log("paid 0.9 QOR (1.3 of 1.5 QOR used today for weather-api)");
await refused(agent.pay({ payee: "weather-api", amountUqor: toUqor("0.3"), purpose: "over the payee cap", skipChecks: true }), /refused/i, "0.3 QOR over weather-api's daily cap: contract");

// 5. the session key cannot do anything else
const sk = { publicKey: ed25519.getPublicKey(sessionKey), signMessage: async (m: Uint8Array) => ({ signature: ed25519.sign(m, sessionKey) }) };
{
  const { nonce } = await fetchAuthNonce({ rest: net.rest, address: owner.cosmos, pubkey: sk.publicKey });
  const msg = await buildPhantomExecuteCosmos({ wallet: sk as any, relayer: identity.cosmos, chainId: net.chainId, account: owner.cosmos, to: stranger.cosmos, amount: "100000uqor", nonce });
  const r = await broadcast(net, identity, [msg]).catch((e) => e);
  const t = r?.txHash ? await waitForTx(net, r.txHash) : null;
  const [x] = r?.txHash ? decodeAuthenticatorExecutions({ msgResponses: r.msgResponses, events: t?.tx_response?.events ?? r.events } as any, [msg]) : [{ success: false, reason: String(r?.message ?? r) }];
  assert.equal(x.success, false);
  log(`plain transfer with the session key: refused by QoreChain — ${String(x.reason).slice(0, 120)}`);
}
/** Use the session key directly, the way a thief or a forger would. */
async function rawEvm(to: string, valueUqor: bigint, data: Uint8Array) {
  const { nonce } = await fetchAuthNonce({ rest: net.rest, address: owner.cosmos, pubkey: sk.publicKey });
  const msg = await buildPhantomExecuteEvm({ wallet: sk as any, relayer: identity.cosmos, chainId: net.chainId, account: owner.cosmos, to, value: uqorToWei(valueUqor).toString(), data, gasLimit: 100000, nonce, digestVersion: await resolveEvmAuthDigestVersion({ rest: net.rest }) });
  const r = await broadcast(net, identity, [msg], { gas: 700_000 }).catch((e) => e);
  const t = r?.txHash ? await waitForTx(net, r.txHash) : null;
  const [x] = r?.txHash ? decodeAuthenticatorExecutions({ msgResponses: r.msgResponses, events: t?.tx_response?.events ?? r.events } as any, [msg]) : [{ success: false, reason: String(r?.message ?? r) }];
  return { ...x, txHash: r?.txHash as string | undefined };
}
{
  // Any contract call outside QoreGuard's pay/postNote: allowed_evm_calls refuses it.
  const transferCall = Uint8Array.from(Buffer.from("a9059cbb" + "00".repeat(12) + toEvm(stranger.cosmos).slice(2).toLowerCase() + "00".repeat(31) + "01", "hex"));
  const x = await rawEvm(toEvm(merchant.cosmos), 0n, transferCall);
  assert.equal(x.success, false);
  log(`contract call outside QoreGuard with the session key: refused by QoreChain — ${String(x.reason).slice(0, 120)}  (tx ${x.txHash})`);
}
{
  // A plain value transfer is outside allowed_evm_calls (calls with calldata only),
  // so the chain's per-payment and daily caps are its hard bound.
  const x = await rawEvm(toEvm(stranger.cosmos), toUqor("1.5"), new Uint8Array());
  assert.equal(x.success, false);
  log(`1.5 QOR plain transfer with the session key: refused by QoreChain — ${String(x.reason).slice(0, 120)}  (tx ${x.txHash})`);
}

// 6. messages both ways
const note = await agent.note("Bought 2 forecasts (1.3 QOR). Need 0.5 QOR more for Rome; please raise the cap if you agree.");
log(`agent note posted, ML-DSA-87 verified by the contract  ${note.txHash}`);
const msgTx = await messageAgent(net, ownerSigner, "Approved: skip Rome today, Berlin and Paris are enough.");
await waitForTx(net, msgTx);
const msgs = await ownerMessages(net, owner.cosmos, 3);
assert.ok(msgs[0].chainVerified && msgs[0].locallyVerified);
log(`owner message read back: "${msgs[0].text}" (chain + local ML-DSA-87 verified)`);

// 7. kill switch
const rv = await revokeAgent(net, ownerSigner, Buffer.from(sk.publicKey).toString("hex"));
log(`owner revoked the session key  ${rv}`);
await refused(agent.pay({ payee: "weather-api", amountUqor: toUqor("0.1"), purpose: "after revoke", skipChecks: true }), /revoked|not found|authenticator|refused/i, "payment after revoke: QoreChain");

console.log("\nE2E OK");
