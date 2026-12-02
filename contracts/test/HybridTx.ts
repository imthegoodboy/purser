import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { network } from "hardhat";
import { bytesToHex, hexToBytes, toBytes, type Hex } from "viem";

import { CHAIN_ID, fields, newAccount, signHybrid } from "./helpers/hybrid.js";

// ── tiny protobuf writer for hand-made malformed bodies ────────────────
function varint(n: bigint): number[] {
  const out: number[] = [];
  while (n >= 0x80n) {
    out.push(Number(n & 0x7fn) | 0x80);
    n >>= 7n;
  }
  out.push(Number(n));
  return out;
}
const key = (field: number, wire: number) => varint(BigInt(field * 8 + wire));
const ld = (field: number, payload: number[]) => [...key(field, 2), ...varint(BigInt(payload.length)), ...payload];
const hex = (b: number[]): Hex => bytesToHex(Uint8Array.from(b));
const PQC_TYPE = [...toBytes("/qorechain.pqc.v1.PQCHybridSignature")];
const MEMO = ld(2, [0x41]); // a valid memo field "A" that follows the broken part

describe("HybridTx", async () => {
  const { viem } = await network.create();
  const harness = await viem.deployContract("HybridTxHarness");
  const parse = (body: Hex) => harness.read.parse([body, "0x0a00", `0x${"11".repeat(64)}`, CHAIN_ID]);
  const malformed = (body: number[]) => viem.assertions.revertWithCustomError(parse(hex(body)), harness, "MalformedTx");

  it("rebuilds a real hybrid transaction exactly like an independent decoder", async () => {
    const acc = await newAccount();
    const s = signHybrid(acc, "purser:v1:policy:0xabc");
    const p = await harness.read.parse([s.proof.body, s.proof.authInfo, s.proof.classicalSig, CHAIN_ID]);
    assert.equal(p.signBytes, bytesToHex(s.signBytes));
    assert.equal(p.txHash, `0x${s.txHash.toLowerCase()}`);
    const body = hexToBytes(s.proof.body);
    assert.equal(Buffer.from(body.subarray(Number(p.memoStart), Number(p.memoEnd))).toString(), "purser:v1:policy:0xabc");
    assert.deepEqual(body.subarray(Number(p.sigStart), Number(p.sigEnd)), s.pqcSignature);
    // Sanity: the body really carries extension field 1023.
    assert.ok(fields(body).some((f) => f.num === 1023));
  });

  describe("malformed input reverts MalformedTx, never a Panic", () => {
    it("truncated varint at the end of the body", () => malformed([...MEMO, 0x12, 0x80]));

    it("varint longer than 10 bytes", () => malformed([...Array(10).fill(0x80), 0x01]));

    it("truncated length varint inside an extension (would read the next field)", () =>
      // Any = [key 1 wire 2, length byte with the continuation bit set] and the
      // memo right after it: the length must not continue into the memo.
      malformed([...ld(1023, [0x0a, 0x85]), ...MEMO]));

    it("field of the PQC signature message running past its end (would read the next field)", () =>
      // PQCHybridSignature value = [key 2 wire 2] with its length outside the value.
      malformed([...ld(1023, [...ld(1, PQC_TYPE), ...ld(2, [0x12])]), ...MEMO]));

    it("top-level length larger than the body", () => malformed([...key(2, 2), ...varint(50n), 0x41]));

    it("length near 2^64 (no overflow when added to the position)", () =>
      malformed([...key(2, 2), ...varint(2n ** 64n - 1n), 0x41]));

    it("extension field length larger than the extension", () => malformed([...ld(1023, [0x0a, 0x05, 0x41]), ...MEMO]));

    it("fixed64 field past the end", () => malformed([...MEMO, ...key(3, 1), 1, 2, 3]));

    it("fixed32 field past the end", () => malformed([...MEMO, ...key(3, 5), 1]));

    it("unknown wire type", () => malformed([...key(3, 3)]));
  });

  it("a well-formed body without the PQC extension reverts MissingPqcSignature", async () => {
    await viem.assertions.revertWithCustomError(parse(hex(MEMO)), harness, "MissingPqcSignature");
  });
});
