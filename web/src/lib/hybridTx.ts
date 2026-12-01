/**
 * Decode a QoreChain native transaction that carries the hybrid
 * secp256k1 + ML-DSA-87 signature, and rebuild everything needed to verify it
 * independently. Mirrors contracts/contracts/HybridTx.sol byte for byte.
 */
import { bytesToHex, sha256, type Hex } from "viem";
import { concatBytes, fields, ProtobufError } from "./protobuf";

export const PQC_EXT_TYPE = "/qorechain.pqc.v1.PQCHybridSignature";
export const ML_DSA_87_ALGORITHM_ID = 1n;
const SIGN_BYTES_V2_DOMAIN = new TextEncoder().encode("qorechain-pqc-hybrid-v2");

const utf8 = new TextDecoder();

export interface DecodedHybridTx {
  body: Uint8Array;
  authInfo: Uint8Array;
  classicalSig: Uint8Array;
  memo: string;
  /** Present when the tx carries the ML-DSA-87 extension. */
  pqcSignature?: Uint8Array;
  /** The bytes the ML-DSA-87 key signed (v2 form). */
  signBytes?: Uint8Array;
  /** sha256(TxRaw), upper-case hex without 0x: the native tx hash. */
  txHash: string;
  /** First message's type and signer (`from_address` or `sender`). */
  messageType?: string;
  sender?: string;
}

function be(n: number, bytes: number): Uint8Array {
  const out = new Uint8Array(bytes);
  let v = BigInt(n);
  for (let i = bytes - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

/** x/pqc HybridSignBytes v2. */
export function hybridSignBytesV2(chainId: string, bodyWithoutExt: Uint8Array, authInfo: Uint8Array): Uint8Array {
  const cid = new TextEncoder().encode(chainId);
  return concatBytes([
    SIGN_BYTES_V2_DOMAIN,
    be(cid.length, 8),
    cid,
    be(bodyWithoutExt.length, 4),
    bodyWithoutExt,
    be(authInfo.length, 4),
    authInfo,
  ]);
}

export function decodeHybridTx(txRaw: Uint8Array, chainId: string): DecodedHybridTx {
  const top = fields(txRaw);
  const body = top.find((f) => f.num === 1)?.payload;
  const authInfo = top.find((f) => f.num === 2)?.payload;
  const classicalSig = top.find((f) => f.num === 3)?.payload;
  if (!body || !authInfo || !classicalSig) throw new ProtobufError("not a TxRaw");

  let memo = "";
  let pqcSignature: Uint8Array | undefined;
  let messageType: string | undefined;
  let sender: string | undefined;
  const kept: Uint8Array[] = [];

  for (const f of fields(body)) {
    if (f.num === 2 && f.payload) memo = utf8.decode(f.payload);
    if (f.num === 1 && f.payload && messageType === undefined) {
      const any = fields(f.payload);
      messageType = utf8.decode(any.find((a) => a.num === 1)?.payload ?? new Uint8Array());
      const value = any.find((a) => a.num === 2)?.payload;
      // MsgSend.from_address and most `sender` fields are field 1.
      const first = value ? fields(value).find((x) => x.num === 1)?.payload : undefined;
      if (first) sender = utf8.decode(first);
    }
    if (f.num === 1023 && f.payload) {
      const any = fields(f.payload);
      const typeUrl = utf8.decode(any.find((a) => a.num === 1)?.payload ?? new Uint8Array());
      if (typeUrl === PQC_EXT_TYPE) {
        const ext = fields(any.find((a) => a.num === 2)?.payload ?? new Uint8Array());
        const alg = ext.find((e) => e.num === 1)?.value;
        if (alg !== ML_DSA_87_ALGORITHM_ID) throw new ProtobufError(`unexpected PQC algorithm ${alg}`);
        pqcSignature = ext.find((e) => e.num === 2)?.payload;
        continue;
      }
    }
    kept.push(body.subarray(f.start, f.end));
  }

  const bodyWithoutExt = concatBytes(kept);
  return {
    body,
    authInfo,
    classicalSig,
    memo,
    pqcSignature,
    signBytes: pqcSignature ? hybridSignBytesV2(chainId, bodyWithoutExt, authInfo) : undefined,
    txHash: sha256(txRaw).slice(2).toUpperCase(),
    messageType,
    sender,
  };
}

/** The struct the Pactum contract takes. */
export function toContractProof(d: Pick<DecodedHybridTx, "body" | "authInfo" | "classicalSig">): {
  body: Hex;
  authInfo: Hex;
  classicalSig: Hex;
} {
  return { body: bytesToHex(d.body), authInfo: bytesToHex(d.authInfo), classicalSig: bytesToHex(d.classicalSig) };
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}
