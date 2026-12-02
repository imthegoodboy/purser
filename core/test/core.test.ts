/** Unit tests for the pure parts of the core library (no network). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { encodeErrorResult, getAddress } from "viem";
import { deriveUnifiedAccount, generateMnemonic } from "@qorechain/sdk";
import {
  NETWORK,
  QOREGUARD_ABI,
  decodeRevert,
  formatQor,
  makeLinkCode,
  parseLinkCode,
  purserRule,
  sameAddress,
  splitTxRaw,
  toEvm,
  toQor,
  toUqor,
  uqorToWei,
  weiToUqor,
  PAY_SELECTOR,
  POSTNOTE_SELECTOR,
} from "../src/index.ts";

test("QOR amounts parse exactly and refuse what they cannot represent", () => {
  assert.equal(toUqor("1"), 1_000_000n);
  assert.equal(toUqor("0.25"), 250_000n);
  assert.equal(toUqor("0.000001"), 1n);
  assert.equal(toUqor(" 12.5 "), 12_500_000n);
  for (const bad of ["-1", "1.0000001", "abc", "", "1e3", "0x10", "1,5"]) assert.throws(() => toUqor(bad), /amount/, bad);
});

test("uqor and wei convert both ways; sub-uqor wei is refused", () => {
  assert.equal(uqorToWei(1n), 1_000_000_000_000n);
  assert.equal(weiToUqor(1_500_000_000_000_000_000n), 1_500_000n);
  assert.throws(() => weiToUqor(1n));
});

test("formatQor trims zeros and keeps sign", () => {
  assert.equal(formatQor(1_000_000n), "1 QOR");
  assert.equal(formatQor(1_500_000n), "1.5 QOR");
  assert.equal(formatQor(1n), "0.000001 QOR");
  assert.equal(formatQor(-2_000_000n), "-2 QOR");
  assert.equal(formatQor(1_234_567_000_000n), "1,234,567 QOR");
  assert.equal(formatQor(500_000n, false), "0.5");
});

test("qor1 and 0x are the same 20 bytes", () => {
  const evm = "0xbD1Ba99aa8B02482977b83BDc1Fd007aBb9c4694";
  const qor = "qor1h5d6nx4gkqjg99mmsw7urlgq02aec3552x5894";
  assert.equal(toQor(evm), qor);
  assert.equal(toEvm(qor), getAddress(evm));
  assert.equal(toEvm(evm.toLowerCase()), getAddress(evm));
  assert.ok(sameAddress(qor, evm.toLowerCase()));
  assert.ok(!sameAddress(qor, "0x0000000000000000000000000000000000000001"));
  for (const bad of ["qor1abc", "cosmos1h5d6nx4gkqjg99mmsw7urlgq02aec3552x5894", "0x123", ""]) assert.throws(() => toEvm(bad), bad);
});

test("a link code round-trips and carries a possession proof bound to the owner", async () => {
  const identity = await deriveUnifiedAccount(generateMnemonic(), 0);
  const keys = { sessionKey: Uint8Array.from(randomBytes(32)), identity };
  const owner = "qor1h5d6nx4gkqjg99mmsw7urlgq02aec3552x5894";
  const code = makeLinkCode(NETWORK, keys, owner, "unit test agent");
  assert.match(code, /^pr1:[A-Za-z0-9_-]+$/);
  // QoreGuard-era codes still parse.
  assert.equal(parseLinkCode("qg1:" + code.slice(4)).agent, identity.cosmos);
  const parsed = parseLinkCode(code);
  assert.equal(parsed.owner, owner);
  assert.equal(parsed.agent, identity.cosmos);
  assert.equal(parsed.agentEvm, getAddress(identity.evm));
  assert.match(parsed.pubkey, /^[0-9a-f]{64}$/);
  assert.ok(parsed.proof.length >= 128);
  assert.equal(parsed.label, "unit test agent");
  assert.throws(() => parseLinkCode("qg2:xyz"), /link code/);
  assert.throws(() => parseLinkCode("qg1:%%%"), /damaged/);
  assert.throws(() => parseLinkCode(code.slice(0, 40)), /damaged/);
});

test("Purser's spending rule allows only pay and postNote on the contract", () => {
  const guard = "0xA279D4c67483cc04497E9A88834c9AF7614f91D5";
  const r = purserRule(1_000_000n, 5_000_000n, guard, { pay: PAY_SELECTOR, postNote: POSTNOTE_SELECTOR });
  assert.deepEqual(r.allowedEvmCalls, [`${guard.toLowerCase()}/${PAY_SELECTOR}`, `${guard.toLowerCase()}/${POSTNOTE_SELECTOR}`]);
  assert.deepEqual(r.allowedDenoms, ["uqor"]);
  assert.equal(r.enabled, true);
  assert.throws(() => purserRule(0n, 1n, guard, { pay: PAY_SELECTOR, postNote: POSTNOTE_SELECTOR }));
  assert.throws(() => purserRule(2n, 1n, guard, { pay: PAY_SELECTOR, postNote: POSTNOTE_SELECTOR }), /per-payment/);
});

test("contract errors decode into plain words", () => {
  const payee = "0x0decdA590de1005b417970057386Cde36383D78E";
  const capped = encodeErrorResult({ abi: QOREGUARD_ABI, errorName: "DailyCapExceeded", args: [payee, 50_000_000_000_000_000n, 600_000_000_000_000_000n, 500_000_000_000_000_000n] } as any);
  assert.equal(decodeRevert(capped), `the Purser contract refused it: ${payee} has 0.45 QOR left of its 0.5 QOR daily limit today (asked 0.6 QOR)`);
  const owner = "0xbD1Ba99aa8B02482977b83BDc1Fd007aBb9c4694";
  const notAllowed = encodeErrorResult({ abi: QOREGUARD_ABI, errorName: "PayeeNotAllowed", args: [owner, owner, payee] } as any);
  assert.match(decodeRevert(notAllowed)!, /is not on the owner's payee list/);
  assert.equal(decodeRevert("0x"), undefined);
  assert.equal(decodeRevert("0xdeadbeef"), "revert 0xdeadbeef");
});

test("splitTxRaw refuses bytes that are not a transaction", () => {
  assert.throws(() => splitTxRaw(new Uint8Array([1, 2, 3])));
});

test("free-text signing refuses Purser protocol messages", async () => {
  const { signText } = await import("../src/index.ts");
  const identity = await deriveUnifiedAccount(generateMnemonic(), 0);
  for (const t of ["purser:pay:v1:0x" + "ab".repeat(32), "  Purser:note:v1:0x00", "purser:anything"]) assert.throws(() => signText(NETWORK, identity, t), /refusing to sign/, t);
  const sig = signText(NETWORK, identity, "I am the agent of qor1h5d6…");
  assert.equal(sig.signatureType, "ml-dsa-87-hybrid");
});
