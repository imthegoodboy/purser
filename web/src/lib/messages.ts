/**
 * Owner → agent messages: QoreX-signed 1 uqor transfers to the owner's own
 * account whose memo is `qoreguard:msg:<text>`. The chain verifies the hybrid
 * signature at inclusion (`pqc_hybrid_verify`, `status=verified`); the agent
 * trusts only these, never instructions found on web pages.
 */
import { hybridVerified, searchTxs, type RestTx } from "./chain";
import { LIMITS, MEMO } from "./config";
import { MESSAGE_PREFIXES } from "./contract";
import { byteLength } from "./format";

export interface OwnerMemoTx {
  txHash: string;
  height: number;
  time: Date;
  memo: string;
  code: number;
  /** The chain checked the owner's ML-DSA-87 signature on this transaction. */
  pqcVerified: boolean;
}

export interface OwnerMessage extends OwnerMemoTx {
  text: string;
}

/**
 * Relayed agent transactions also match message.sender=<owner> (the spend
 * comes from the owner's account), so keep only transactions whose single
 * message is a MsgSend the owner signed.
 */
const isOwnerTransfer = (t: RestTx, owner: string) =>
  t.tx.body.messages.length === 1 &&
  t.tx.body.messages[0]["@type"] === "/cosmos.bank.v1beta1.MsgSend" &&
  t.tx.body.messages[0].from_address === owner;

/** The owner's recent QoreX-signed transfers with a QoreGuard memo (messages and policy signatures), newest first. */
export async function ownerMemoTxs(owner: string, limit = 50): Promise<OwnerMemoTx[]> {
  const { txs } = await searchTxs(`message.sender='${owner}'`, limit);
  return txs
    .filter((t) => isOwnerTransfer(t, owner) && /^(qoreguard|purser):/.test(t.tx.body.memo))
    .map((t) => ({
      txHash: t.txhash.toUpperCase(),
      height: Number(t.height),
      time: new Date(t.timestamp),
      memo: t.tx.body.memo,
      code: t.code,
      pqcVerified: t.code === 0 && hybridVerified(t.events, owner),
    }));
}

export async function ownerMessages(owner: string): Promise<OwnerMessage[]> {
  return (await ownerMemoTxs(owner))
    .filter((t) => t.code === 0 && MESSAGE_PREFIXES.some((p) => t.memo.startsWith(p)))
    .map((t) => ({ ...t, text: t.memo.slice(MESSAGE_PREFIXES.find((p) => t.memo.startsWith(p))!.length) }));
}

export const messageMemo = (text: string) => `${MEMO.message}${text}`;

/** Bytes left for the message text inside QoreX's 256-byte memo. */
export const messageBytesLeft = (text: string) => LIMITS.maxMemoBytes - byteLength(messageMemo(text));
