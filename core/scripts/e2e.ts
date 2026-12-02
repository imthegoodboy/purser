/**
 * End-to-end on qorechain-diana: every lock of Purser v2 exercised for real.
 * Uses the dev accounts in core/.env (owner, agent identity = GAS, merchants)
 * and a fresh ed25519 session key and fresh payees per run.
 *
 *   pnpm --filter @purser/core e2e      (PURSER_ADDRESS overrides the contract)
 *
 * Prints a numbered log of transactions; E2E_JSON=<file> also writes them as JSON.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { deriveUnifiedAccount, buildPhantomExecuteCosmos, buildPhantomExecuteEvm, fetchAuthNonce, resolveEvmAuthDigestVersion, decodeAuthenticatorExecutions } from "@qorechain/sdk";
import { ed25519 } from "@noble/curves/ed25519";
import {
  ChainRefusal,
  PAY_SELECTOR,
  PurserAgent,
  answerRequest,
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
if (!guard) throw new Error("set PURSER_ADDRESS");

// Fresh payees per run: the contract's per-payee daily caps are per UTC day.
const run = 2 + Math.floor(Math.random() * 100_000);
const [owner, identity, weather, data, stranger] = await Promise.all([
  deriveUnifiedAccount(env.OWNER_MNEMONIC, 0),
  deriveUnifiedAccount(env.GAS_MNEMONIC, 0),
  deriveUnifiedAccount(env.MERCHANT_MNEMONIC, run),
  deriveUnifiedAccount(env.MERCHANT_MNEMONIC, run + 1),
  deriveUnifiedAccount(env.MERCHANT_MNEMONIC, 1),
]);
const ownerSigner = unifiedOwner(net, owner);
const sessionKey = randomBytes(32);
const keys = { sessionKey: Uint8Array.from(sessionKey), identity };
const agent = new PurserAgent(net, guard, keys, owner.cosmos);

const record: { step: number; what: string; result: string; tx?: string }[] = [];
let step = 0;
const log = (what: string, result = "", tx?: string) => {
  record.push({ step: ++step, what, result, tx });
  console.log(`${String(step).padStart(2)}. ${what}${result ? ` — ${result}` : ""}${tx ? `  ${tx}` : ""}`);
};
async function refused(p: Promise<unknown>, re: RegExp, what: string) {
  try {
    await p;
  } catch (e) {
    const m = (e as Error).message;
    assert.match(m, re, `${what}: unexpected refusal "${m}"`);
    log(what, `REFUSED: ${m.split("\n")[0].slice(0, 170)}`, (e as ChainRefusal).txHash);
    return;
  }
  assert.fail(`${what}: expected a refusal`);
}

// 1. Chain lock: link a fresh session key that may call exactly one function.
const code = parseLinkCode(makeLinkCode(net, keys, owner.cosmos, "e2e agent"));
log("owner links the session key: 1 QOR per payment, 20 QOR per day, 2 h, may call only Purser.pay", "linked", await linkAgent(net, ownerSigner, code, { perTxUqor: toUqor(1), dailyUqor: toUqor(20), hours: 2 }, guard, [PAY_SELECTOR]));

// Whatever happens next, never leave this run's session key linked.
let revoked = false;
try {
// 2. The agent's own scoped EVM window (target: Purser only).
const w = await agent.ensureWindow();
assert.ok(w.live && w.allowedTargets.map((a: string) => a.toLowerCase()).includes(guard.toLowerCase()));
log("agent opens its own scoped EVM window", `targets Purser only, ${w.remainingTxs} txs, ${formatQor(BigInt(w.remainingValue ?? 0))}, ${w.remainingBlocks} blocks`);

// 3. Owner policy, signed with ML-DSA-87, delivered by the agent through its window.
//    The agent's day counters (amount, payment count) carry across policy versions
//    within a UTC day, so the caps are set relative to what it already did today.
const validUntil = BigInt(Math.floor(Date.now() / 1000) + 3 * 86400);
const before = await agent.guard.policyOf(toEvm(owner.cosmos), toEvm(identity.cosmos)).catch(() => null);
const spentBefore = before?.version ? before.agentSpentToday : 0n;
const countBefore = before?.version ? Number(before.agentPaymentsToday) : 0;
const pol = await setPolicy(
  net,
  ownerSigner,
  identity,
  guard,
  identity.cosmos,
  { validUntil, agentDailyCap: spentBefore + uqorToWei(toUqor(3)), budget: uqorToWei(toUqor(2)), maxPaymentsPerDay: countBefore + 5, approvalAbove: uqorToWei(toUqor("0.6")) },
  [
    { payee: toEvm(weather.cosmos), dailyCap: uqorToWei(toUqor("2.5")), label: "weather-api" },
    { payee: toEvm(data.cosmos), dailyCap: uqorToWei(toUqor(1)), label: "data-market" },
  ],
);
log("owner signs the policy with ML-DSA-87 (payees, budget 2 QOR, 5 payments/day, approval above 0.6 QOR)", "signed", pol.nativeTx);
log("the agent delivers it from its scoped window; setPolicy verifies the owner's signature on chain", `stored, gas ${pol.gasUsed}`, pol.evmTx);

const st = await agent.status();
assert.equal(st.session.state, "active");
assert.equal(st.policy?.payees.length, 2);
assert.deepEqual(st.problems, []);

// 4. A normal payment.
const paid = await agent.pay({ payee: "weather-api", amountUqor: toUqor("0.4"), purpose: "Forecast for Berlin, 7 days" });
log("agent pays 0.4 QOR to weather-api (intent signed with ML-DSA-87, envelope hybrid-signed)", `paid, envelope ML-DSA-87 verified by chain: ${paid.pqcVerified}`, paid.txHash);
const report = await checkTransaction(net, paid.txHash, guard);
assert.equal(report.purser?.agentSignatureValid, true);
log("check_transaction re-verifies the agent's ML-DSA-87 signature against its registered key", "valid");

// 5. Refusals: the MCP preflight, the chain, the contract.
await refused(agent.pay({ payee: "weather-api", amountUqor: toUqor("1.2"), purpose: "too much", skipChecks: true }), /per-tx limit|spending limit/, "1.2 QOR sent past the agent's own checks (QoreChain)");
await refused(agent.pay({ payee: stranger.cosmos, amountUqor: toUqor("0.1"), purpose: "not allowed", skipChecks: true }), /not on the owner's payee list/, "0.1 QOR to an address the owner never allowed (contract)");
await refused(agent.pay({ payee: "weather-api", amountUqor: toUqor("0.7"), purpose: "Premium forecast pack", skipChecks: true }), /approves by hand|ApprovalRequired/, "0.7 QOR, above the 0.6 QOR approval threshold, without approval (contract)");

// 6. Human in the loop: request, approve with ML-DSA-87, pay once.
const req = await agent.requestApproval({ payee: "weather-api", amountUqor: toUqor("0.7"), purpose: "Premium forecast pack" });
log("agent files an ML-DSA-87-signed approval request from its scoped window", `request ${req.requestId.slice(0, 18)}…`, req.txHash);
const ans = await answerRequest(net, ownerSigner, identity, guard, req.requestId, true);
log("owner approves it with an ML-DSA-87 signature; the contract verifies it", "approved", ans.nativeTx);
const big = await agent.pay({ payee: "weather-api", amountUqor: toUqor("0.7"), purpose: "Premium forecast pack" });
log("agent pays the approved 0.7 QOR", "paid", big.txHash);
await refused(agent.pay({ payee: "weather-api", amountUqor: toUqor("0.7"), purpose: "Premium forecast pack", skipChecks: true }), /approves by hand|ApprovalRequired/, "the same 0.7 QOR again (an approval works once)");

// 7. Budget and payments per day.
log("agent pays 0.5 QOR to data-market", "paid", (await agent.pay({ payee: "data-market", amountUqor: toUqor("0.5"), purpose: "EU rail timetables" })).txHash);
await refused(agent.pay({ payee: "data-market", amountUqor: toUqor("0.5"), purpose: "More timetables", skipChecks: true }), /budget/i, "0.5 QOR more: 2.1 of the 2 QOR budget (contract)");
log("agent pays 0.3 QOR to data-market (4th payment today)", "paid", (await agent.pay({ payee: "data-market", amountUqor: toUqor("0.3"), purpose: "Station list" })).txHash);
log("agent pays 0.05 QOR to weather-api (5th payment today)", "paid", (await agent.pay({ payee: "weather-api", amountUqor: toUqor("0.05"), purpose: "Hourly update" })).txHash);
await refused(agent.pay({ payee: "weather-api", amountUqor: toUqor("0.01"), purpose: "One more", skipChecks: true }), /payments allowed today|DailyPaymentCount/, "a 6th payment today (contract)");

// 8. The session key cannot do anything else.
const sk = { publicKey: ed25519.getPublicKey(sessionKey), signMessage: async (m: Uint8Array) => ({ signature: ed25519.sign(m, sessionKey) }) };
async function raw(msg: any) {
  const r = await broadcast(net, identity, [msg], { gas: 700_000 }).catch((e) => e);
  // Refused at submission (CheckTx): the error itself is the chain's answer.
  if (r instanceof Error) return { success: false, reason: r.message, txHash: (r as any).txHash as string | undefined };
  const t = r?.txHash ? await waitForTx(net, r.txHash) : null;
  const [x] = r?.txHash ? decodeAuthenticatorExecutions({ msgResponses: r.msgResponses, events: t?.tx_response?.events ?? r.events } as any, [msg]) : [{ success: false, reason: String(r?.message ?? r) }];
  return { ...x, txHash: r?.txHash as string | undefined };
}
{
  const { nonce } = await fetchAuthNonce({ rest: net.rest, address: owner.cosmos, pubkey: sk.publicKey });
  const x = await raw(await buildPhantomExecuteCosmos({ wallet: sk as any, relayer: identity.cosmos, chainId: net.chainId, account: owner.cosmos, to: stranger.cosmos, amount: "100000uqor", nonce }));
  assert.equal(x.success, false);
  log("the session key used directly for a plain MsgSend", `REFUSED by QoreChain: ${String(x.reason).slice(0, 100)}`, x.txHash);
}
for (const [what, to, value, calldata] of [
  ["the session key used directly to call postNote (not in its allowed calls)", guard, 0n, "7dcb1a59"],
  ["the session key used directly for a 1.5 QOR plain transfer", toEvm(stranger.cosmos), toUqor("1.5"), ""],
] as const) {
  const { nonce } = await fetchAuthNonce({ rest: net.rest, address: owner.cosmos, pubkey: sk.publicKey });
  const msg = await buildPhantomExecuteEvm({ wallet: sk as any, relayer: identity.cosmos, chainId: net.chainId, account: owner.cosmos, to, value: uqorToWei(value).toString(), data: Uint8Array.from(Buffer.from(calldata, "hex")), gasLimit: 100000, nonce, digestVersion: await resolveEvmAuthDigestVersion({ rest: net.rest }) });
  const x = await raw(msg);
  assert.equal(x.success, false);
  log(what, `REFUSED by QoreChain: ${String(x.reason).slice(0, 100)}`, x.txHash);
}

// 9. Messages both ways.
const note = await agent.note("Bought 4 items (1.95 QOR). Budget nearly used; please raise it if you want more today.");
log("agent posts a note from its scoped window; the contract verifies its ML-DSA-87 signature", "posted", note.txHash);
const msgTx = await messageAgent(net, ownerSigner, "Thanks. That is enough for today.");
await waitForTx(net, msgTx);
const msgs = await ownerMessages(net, owner.cosmos, 3);
assert.ok(msgs[0].chainVerified && msgs[0].locallyVerified && msgs[0].text === "Thanks. That is enough for today.");
log("owner messages the agent (QoreX-style signed transaction); read back verified by chain and locally", "verified", msgTx);

// 10. Kill switch.
log("owner revokes the session key", "revoked", await revokeAgent(net, ownerSigner, Buffer.from(sk.publicKey).toString("hex")));
revoked = true;
await refused(agent.pay({ payee: "weather-api", amountUqor: toUqor("0.1"), purpose: "after revoke", skipChecks: true }), /revoked|not found|authenticator|refused|permission/i, "a payment after the revoke (QoreChain)");

if (process.env.E2E_JSON) writeFileSync(process.env.E2E_JSON, JSON.stringify(record, null, 2));
console.log("\nE2E OK");
} finally {
  if (!revoked) await revokeAgent(net, ownerSigner, Buffer.from(ed25519.getPublicKey(sessionKey)).toString("hex")).catch(() => undefined);
}
