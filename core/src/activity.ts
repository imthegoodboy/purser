/**
 * Everything the owner's session keys did, read from the chain, with each
 * execution classified: through Purser (payee list + agent ML-DSA-87
 * signature) or not. A session key can make plain transfers within the chain's
 * caps without Purser, so the owner should see every one of them.
 */
import { bytesToHex } from "viem";
import { fromBase64 } from "@qorechain/qoresign";
import { toQor } from "./address.ts";
import { txUrl, type Network } from "./config.ts";
import { getJson } from "./rest.ts";
import { LEGACY_GUARDS } from "./deployment.ts";

export interface SessionExecution {
  txHash: string;
  time: string;
  lane: "evm" | "cosmos";
  /** Hex ed25519/secp256k1 key that authorised it. */
  pubkey: string;
  to: string;
  amountUqor: bigint;
  /** A call to Purser (pay / postNote). */
  guarded: boolean;
  success: boolean;
  reason?: string;
  explorer: string;
}

export async function sessionExecutions(net: Network, owner: string, guard: string | null, limit = 50): Promise<SessionExecution[]> {
  const addr = toQor(owner);
  const q = encodeURIComponent(`message.sender='${addr}'`);
  const page = await getJson<{ tx_responses?: any[] }>(net, `/cosmos/tx/v1beta1/txs?query=${q}&order_by=ORDER_BY_DESC&limit=${Math.min(100, limit)}&pagination.limit=${Math.min(100, limit)}`, { timeoutMs: 20_000 });
  const out: SessionExecution[] = [];
  for (const t of page?.tx_responses ?? []) {
    const msgs: any[] = t?.tx?.body?.messages ?? [];
    const failures = (t.events ?? [])
      .filter((e: any) => e.type === "abstractaccount_execution_failed")
      .map((e: any) => Object.fromEntries(e.attributes.map((a: any) => [a.key, a.value])));
    msgs.forEach((m, i) => {
      const type: string = m["@type"] ?? "";
      if (!/abstractaccount\.v1\.MsgExecute(EVM|Cosmos)$/.test(type) || m.account !== addr) return;
      const evm = type.endsWith("EVM");
      const fail = failures.find((f: any) => String(f.msg_index ?? "") === String(i) || f.nonce === m.nonce);
      const to: string = evm ? String(m.to ?? "") : String(m.to ?? m.to_address ?? "");
      let amountUqor = 0n;
      try {
        amountUqor = evm ? BigInt(m.value ?? "0") / 1_000_000_000_000n : BigInt(String(m.amount?.amount ?? m.amount ?? "0").replace(/uqor$/, ""));
      } catch {
        amountUqor = 0n;
      }
      out.push({
        txHash: t.txhash,
        time: t.timestamp,
        lane: evm ? "evm" : "cosmos",
        pubkey: m.pubkey ? bytesToHex(fromBase64(m.pubkey)).slice(2) : "",
        to,
        amountUqor,
        guarded: evm && [guard, ...LEGACY_GUARDS].some((g) => !!g && to.toLowerCase() === g.toLowerCase()),
        success: t.code === 0 && !fail,
        reason: fail?.reason,
        explorer: txUrl(t.txhash),
      });
    });
  }
  return out;
}
