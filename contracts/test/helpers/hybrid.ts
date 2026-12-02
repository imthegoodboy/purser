/**
 * Real QoreChain hybrid transactions for the tests: built and signed with
 * @qorechain/sdk (secp256k1 + ML-DSA-87), never broadcast.
 */
import { createHash } from "node:crypto";
import { EthNativeSigner, deriveUnifiedAccount, generateMnemonic, type UnifiedAccount } from "@qorechain/sdk";
import { hybridSignBytes, mldsa87 } from "@qorechain/pqc";
import { bytesToHex, type Hex } from "viem";

export const CHAIN_ID = "qorechain-diana";
const PQC_EXT_TYPE = "/qorechain.pqc.v1.PQCHybridSignature";

export interface HybridProof {
  body: Hex;
  authInfo: Hex;
  classicalSig: Hex;
}

export interface SignedHybrid {
  proof: HybridProof;
  /** sha256(TxRaw), upper-case hex, as explorers print it. */
  txHash: string;
  /** What the ML-DSA-87 key signed. */
  signBytes: Uint8Array;
  pqcSignature: Uint8Array;
  pqcPublicKey: Uint8Array;
}

// ── minimal protobuf reader ────────────────────────────────────────────
interface Field {
  num: number;
  wire: number;
  start: number;
  end: number;
  payload?: Uint8Array;
}

function readVarint(buf: Uint8Array, pos: number): [number, number] {
  let result = 0;
  let shift = 0;
  for (;;) {
    const b = buf[pos++];
    result += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) return [result, pos];
    shift += 7;
  }
}

export function fields(buf: Uint8Array): Field[] {
  const out: Field[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const start = pos;
    const [key, p1] = readVarint(buf, pos);
    pos = p1;
    const num = Math.floor(key / 8);
    const wire = key & 7;
    let payload: Uint8Array | undefined;
    if (wire === 2) {
      const [len, p2] = readVarint(buf, pos);
      payload = buf.subarray(p2, p2 + len);
      pos = p2 + len;
    } else if (wire === 0) {
      [, pos] = readVarint(buf, pos);
    } else if (wire === 1) {
      pos += 8;
    } else if (wire === 5) {
      pos += 4;
    } else {
      throw new Error(`unsupported wire type ${wire}`);
    }
    out.push({ num, wire, start, end: pos, payload });
  }
  return out;
}

/** Split a TxRaw and pull out everything the contract rebuilds, independently. */
export function decodeHybridTxRaw(txRaw: Uint8Array) {
  const top = fields(txRaw);
  const body = top.find((f) => f.num === 1)!.payload!;
  const authInfo = top.find((f) => f.num === 2)!.payload!;
  const classicalSig = top.find((f) => f.num === 3)!.payload!;

  let pqcSignature: Uint8Array | undefined;
  const kept: Uint8Array[] = [];
  for (const f of fields(body)) {
    if (f.num === 1023 && f.payload) {
      const any = fields(f.payload);
      const typeUrl = Buffer.from(any.find((a) => a.num === 1)!.payload!).toString();
      if (typeUrl === PQC_EXT_TYPE) {
        pqcSignature = fields(any.find((a) => a.num === 2)!.payload!).find((e) => e.num === 2)!.payload!;
        continue;
      }
    }
    kept.push(body.subarray(f.start, f.end));
  }
  const bodyWithoutExt = Uint8Array.from(Buffer.concat(kept));
  return {
    body,
    authInfo,
    classicalSig,
    pqcSignature,
    signBytes: hybridSignBytes("v2", CHAIN_ID, bodyWithoutExt, authInfo),
    txHash: createHash("sha256").update(txRaw).digest("hex").toUpperCase(),
  };
}

export async function newAccount(): Promise<UnifiedAccount> {
  return deriveUnifiedAccount(generateMnemonic(), 0);
}

let sequence = 0n;

/**
 * Sign a self-transfer of 1 uqor carrying `memo`, exactly like the QoreGuard web
 * app asks QoreX to, and return it as a contract proof.
 */
export function signHybrid(account: UnifiedAccount, memo: string): SignedHybrid {
  const signer = new EthNativeSigner(account, { signMode: "hybrid", signBytesVersion: "v2" });
  const signed = signer.sign({
    chainId: CHAIN_ID,
    accountNumber: 1n,
    sequence: sequence++,
    fee: { amount: [{ denom: "uqor", amount: "100000" }], gas: "800000" },
    memo,
    messages: [
      {
        typeUrl: "/cosmos.bank.v1beta1.MsgSend",
        value: {
          fromAddress: account.cosmos,
          toAddress: account.cosmos,
          amount: [{ denom: "uqor", amount: "1" }],
        },
      },
    ],
    signBytesVersion: "v2",
  });

  const d = decodeHybridTxRaw(signed.txRawBytes);
  if (!d.pqcSignature) throw new Error("SDK produced no PQC extension");
  // Ground truth: the real ML-DSA-87 verifier must accept these bytes.
  if (!mldsa87.verify(account.pqc.publicKey, d.signBytes, d.pqcSignature)) {
    throw new Error("ML-DSA-87 signature does not verify over the rebuilt sign bytes");
  }
  return {
    proof: { body: bytesToHex(d.body), authInfo: bytesToHex(d.authInfo), classicalSig: bytesToHex(d.classicalSig) },
    txHash: d.txHash,
    signBytes: d.signBytes,
    pqcSignature: d.pqcSignature,
    pqcPublicKey: account.pqc.publicKey,
  };
}
