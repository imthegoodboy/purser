/**
 * Authenticated messages between owner and agent, and generic QoreSign
 * signing/verification against the keys registered on chain.
 */
import { fetchPqcStatus, type UnifiedAccount } from "@qorechain/sdk";
import {
  classicalKeyFromPrivate,
  fromBase64,
  messagePqSignBytes,
  pqVerify,
  signMessage,
  verifyHybridTx,
  verifyMessage,
  type MessageSignature,
} from "@qorechain/qoresign";
import { hexToBytes } from "viem";
import { toQor } from "./address.ts";
import { txUrl, type Network } from "./config.ts";
import { hybridVerified, type TxEvent } from "./native.ts";
import { getJson } from "./rest.ts";

export const OWNER_MESSAGE_PREFIX = "purser:msg:";
/** Memo prefixes read as owner instructions (QoreGuard v1 used the second). */
export const OWNER_MESSAGE_PREFIXES = ["purser:msg:", "qoreguard:msg:"] as const;
const ownerPrefix = (memo: string) => OWNER_MESSAGE_PREFIXES.find((p) => memo.startsWith(p));

export interface OwnerMessage {
  text: string;
  txHash: string;
  height: number;
  time: string;
  /** The chain's own hybrid check at inclusion. */
  chainVerified: boolean;
  /** Re-verified here: secp256k1 + ML-DSA-87 against the owner's registered key. */
  locallyVerified: boolean;
  explorer: string;
}

/** The owner's own QoreX-signed self-transfers whose memo carries an instruction. */
export async function ownerMessages(net: Network, owner: string, limit = 10): Promise<OwnerMessage[]> {
  const addr = toQor(owner);
  // Only plain transfers: every session-key execution also emits message.sender=<owner>,
  // so without the action filter a busy agent would push the owner's instructions out of the page.
  const q = encodeURIComponent(`message.sender='${addr}' AND message.action='/cosmos.bank.v1beta1.MsgSend'`);
  const page = await getJson<{ tx_responses?: any[] }>(net, `/cosmos/tx/v1beta1/txs?query=${q}&order_by=ORDER_BY_DESC&limit=50&pagination.limit=50`, { timeoutMs: 20_000 });
  const rows = (page?.tx_responses ?? []).filter((t) => {
    const memo: string = t?.tx?.body?.memo ?? "";
    const msgs: any[] = t?.tx?.body?.messages ?? [];
    // Only a plain transfer FROM the owner proves the owner signed it; a relayer's
    // tx that merely touches the owner's account must never count.
    return (
      t.code === 0 &&
      !!ownerPrefix(memo) &&
      msgs.length === 1 &&
      msgs[0]["@type"] === "/cosmos.bank.v1beta1.MsgSend" &&
      msgs[0].from_address === addr
    );
  });

  const pq = await fetchPqcStatus({ rest: net.rest, address: addr }).catch(() => null);
  const acct = await getJson<any>(net, `/cosmos/auth/v1beta1/accounts/${addr}`).catch(() => null);
  const accountNumber = BigInt((acct?.account?.base_account ?? acct?.account)?.account_number ?? 0);
  const pqKey = pq?.registered ? toBytes(pq as any) : undefined;

  const out: OwnerMessage[] = [];
  for (const t of rows.slice(0, limit)) {
    let locallyVerified = false;
    try {
      const raw = await rawTx(net, t.txhash);
      const pk = t.tx?.auth_info?.signer_infos?.[0]?.public_key;
      const pkB64: string | undefined = pk?.key;
      // QoreX accounts sign with cosmos secp256k1, SDK unified accounts with eth_secp256k1.
      const classicalKeyType = /ethsecp256k1/i.test(pk?.["@type"] ?? "") ? "eth_secp256k1" : "secp256k1";
      if (raw && pkB64 && pqKey) {
        const r = verifyHybridTx({ txBytes: raw, chainId: net.chainId, accountNumber, classicalPublicKey: fromBase64(pkB64), classicalKeyType, pqPublicKey: pqKey, signBytesVersion: "either" });
        locallyVerified = r.valid;
      }
    } catch {
      locallyVerified = false;
    }
    out.push({
      text: (t.tx.body.memo as string).slice(ownerPrefix(t.tx.body.memo)!.length),
      txHash: t.txhash,
      height: Number(t.height),
      time: t.timestamp,
      chainVerified: hybridVerified(t.events as TxEvent[]),
      locallyVerified,
      explorer: txUrl(t.txhash),
    });
  }
  return out;
}

function toBytes(status: { publicKey?: Uint8Array | string; pubkey?: string }): Uint8Array | undefined {
  const k = (status as any).publicKey ?? (status as any).pubkey ?? (status as any).public_key;
  if (!k) return undefined;
  if (k instanceof Uint8Array) return k;
  if (typeof k === "string") return /^(0x)?[0-9a-f]+$/i.test(k) ? hexToBytes((k.startsWith("0x") ? k : `0x${k}`) as `0x${string}`) : fromBase64(k);
  return undefined;
}

/** Raw TxRaw bytes from CometBFT RPC. */
export async function rawTx(net: Pick<Network, "rpc">, hash: string): Promise<Uint8Array | null> {
  const r = await fetch(`${net.rpc}/tx?hash=0x${hash.replace(/^0x/i, "")}`, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) return null;
  const j = (await r.json()) as { result?: { tx?: string } };
  return j.result?.tx ? fromBase64(j.result.tx) : null;
}

/** The ML-DSA-87 key registered on chain for an account, or null. */
export async function registeredPqKey(net: Pick<Network, "rest">, address: string): Promise<Uint8Array | null> {
  const st = await fetchPqcStatus({ rest: net.rest, address: toQor(address) }).catch(() => null);
  if (!st?.registered) return null;
  return toBytes(st as any) ?? null;
}

/** Sign any text with the agent identity (secp256k1 + ML-DSA-87, QoreSign format). */
/**
 * Purser's own protocol messages ("purser:pay:v1:0x…", "purser:note:v1:0x…")
 * use the same QoreSign bytes as free text, so free-text signing must never produce
 * one: a tricked agent would otherwise hand out a valid payment or note signature.
 */
export const RESERVED_TEXT = /^\s*(purser|qoreguard):/i;

export function signText(net: Pick<Network, "chainId">, identity: UnifiedAccount, text: string): MessageSignature {
  if (RESERVED_TEXT.test(text)) throw new Error("refusing to sign text that starts with \"purser:\": those are payment and note authorisations; use pay or send_note");
  const classicalKey = classicalKeyFromPrivate(hexToBytes(identity.privateKey.startsWith("0x") ? (identity.privateKey as `0x${string}`) : (`0x${identity.privateKey}` as `0x${string}`)), "eth_secp256k1");
  return signMessage({ chainId: net.chainId, signer: identity.cosmos, data: text, classicalKey, pqKey: identity.pqc });
}

export interface TextVerification {
  valid: boolean;
  signer: string;
  pqKeyRegistered: boolean;
  classical: boolean;
  pq: boolean;
  reason?: string;
}

/** Verify a QoreSign signature against the signer's key registered on QoreChain. */
export async function verifyText(net: Network, signer: string, text: string, signature: MessageSignature): Promise<TextVerification> {
  const addr = toQor(signer);
  const key = await registeredPqKey(net, addr);
  const pqOk = !!(key && signature.pq?.signature && pqVerify(key, messagePqSignBytes(net.chainId, text), fromBase64(signature.pq.signature)));
  try {
    verifyMessage({ chainId: net.chainId, signer: addr, data: text, signature, pqPublicKey: key ?? undefined, requirePq: true });
    return { valid: true, signer: addr, pqKeyRegistered: !!key, classical: true, pq: pqOk };
  } catch (e) {
    return { valid: false, signer: addr, pqKeyRegistered: !!key, classical: false, pq: pqOk, reason: (e as Error).message };
  }
}
