/**
 * Everything the owner's session keys did, read from the chain, with each
 * execution classified: through QoreGuard (payee list + agent ML-DSA-87
 * signature) or not. A session key can make plain transfers within the
 * chain's caps without QoreGuard, so the owner should see every one of them.
 * Ported from core/src/activity.ts.
 */
import { searchTxs, type RestTx } from "./chain";
import { GUARD } from "./config";
import { PURSER_CONTRACTS } from "./contract";
import { WEI_PER_UQOR } from "./format";
import { base64ToBytes } from "./hybridTx";

export interface SessionExecution {
  txHash: string;
  time: Date;
  lane: "evm" | "cosmos";
  /** Hex (lowercase, no 0x) key that authorised it. */
  pubkey: string;
  scheme: string;
  /** Who it sent value to (0x for EVM, qor1 for Cosmos). */
  to: string;
  amountUqor: bigint;
  /** A call to a Purser contract (pay / postNote, any deployment). */
  guarded: boolean;
  /** The execution carried calldata (a contract call, not a plain transfer). */
  hasData: boolean;
  /** The chain executed it (no abstractaccount_execution_failed for it). */
  success: boolean;
  reason?: string;
  memo: string;
}

const toHex = (b64: string) => Array.from(base64ToBytes(b64), (b) => b.toString(16).padStart(2, "0")).join("");

/** uqor in a Cosmos amount: "123", "123uqor", { amount }, or [{ denom, amount }]. */
function cosmosAmount(raw: unknown): bigint {
  const one = (v: unknown): bigint => {
    if (v && typeof v === "object" && "amount" in v) {
      const denom = (v as { denom?: string }).denom;
      if (denom && denom !== "uqor") return 0n;
      return one((v as { amount: unknown }).amount);
    }
    const s = String(v ?? "0").replace(/uqor$/, "");
    return /^\d+$/.test(s) ? BigInt(s) : 0n;
  };
  return Array.isArray(raw) ? raw.reduce((sum: bigint, c) => sum + one(c), 0n) : one(raw);
}

const isPurser = (to: string) => {
  const t = to.toLowerCase();
  return (!!GUARD.address && t === GUARD.address.toLowerCase()) || PURSER_CONTRACTS.includes(t);
};

/** The session-key executions run as `owner` inside one transaction. */
export function executionsIn(t: RestTx, owner: string): SessionExecution[] {
  const failures = (t.events ?? [])
    .filter((e) => e.type === "abstractaccount_execution_failed")
    .map((e) => Object.fromEntries(e.attributes.map((a) => [a.key, a.value])) as Record<string, string>);
  const out: SessionExecution[] = [];
  t.tx.body.messages.forEach((m, i) => {
    const type = m["@type"];
    if (!/abstractaccount\.v1\.MsgExecute(EVM|Cosmos)$/.test(type) || m.account !== owner) return;
    const evm = type.endsWith("EVM");
    const fail = failures.find((f) => String(f.msg_index ?? "") === String(i) || (f.nonce !== undefined && f.nonce === m.nonce));
    const to = String(m.to ?? m.to_address ?? "");
    let amountUqor = 0n;
    try {
      amountUqor = evm ? BigInt(String(m.value ?? "0")) / WEI_PER_UQOR : cosmosAmount(m.amount);
    } catch {
      amountUqor = 0n;
    }
    out.push({
      txHash: t.txhash.toUpperCase(),
      time: new Date(t.timestamp),
      lane: evm ? "evm" : "cosmos",
      pubkey: typeof m.pubkey === "string" ? toHex(m.pubkey) : "",
      scheme: String(m.scheme ?? ""),
      to,
      amountUqor,
      guarded: evm && isPurser(to),
      hasData: typeof m.data === "string" && m.data.length > 0,
      success: t.code === 0 && !fail,
      reason: fail?.reason ?? (t.code !== 0 ? t.raw_log : undefined),
      memo: t.tx.body.memo ?? "",
    });
  });
  return out;
}

/** The owner's latest session-key executions (newest first), from the last `limit` transactions. */
export async function sessionExecutions(owner: string, limit = 50): Promise<SessionExecution[]> {
  const { txs } = await searchTxs(`message.sender='${owner}'`, limit);
  return txs.flatMap((t) => executionsIn(t, owner));
}

/** Value that left the account through a session key without going through QoreGuard. */
export const isUnguardedSpend = (e: SessionExecution) => !e.guarded && e.success && e.amountUqor > 0n;
/** A session-key spend outside QoreGuard that the chain refused. */
export const isRefusedAttempt = (e: SessionExecution) => !e.guarded && !e.success;
