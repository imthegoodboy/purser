/**
 * Linking contract records back to the QoreChain transactions that made
 * them. A payment is a MsgExecuteEVM relayed by the agent and run as the
 * owner's account; the value it moves makes the owner a `message.sender` of
 * that transaction, so the owner's own transaction list finds it, and the
 * calldata inside says which intent it paid.
 */
import { decodeFunctionData, getAddress, type Address, type Hex } from "viem";
import { searchTxs, type RestTx } from "./chain";
import { GUARD } from "./config";
import type { Payment } from "./guard";
import { base64ToBytes } from "./hybridTx";

export interface ExecutedCall {
  txHash: string;
  time: Date;
  functionName: "pay" | "postNote";
  args: readonly unknown[];
}

const toHex = (bytes: Uint8Array) => `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}` as Hex;

/** Decode the QoreGuard calls (pay / postNote) inside a REST transaction. */
export function guardCallsIn(t: RestTx): ExecutedCall[] {
  if (!GUARD.address) return [];
  const out: ExecutedCall[] = [];
  for (const m of t.tx.body.messages) {
    if (m["@type"] !== "/qorechain.abstractaccount.v1.MsgExecuteEVM") continue;
    const to = typeof m.to === "string" ? m.to : "";
    if (!to || to.toLowerCase() !== GUARD.address.toLowerCase() || typeof m.data !== "string" || !m.data) continue;
    try {
      const { functionName, args } = decodeFunctionData({ abi: GUARD.abi, data: toHex(base64ToBytes(m.data)) } as never) as {
        functionName: string;
        args: readonly unknown[];
      };
      if (functionName === "pay" || functionName === "postNote") out.push({ txHash: t.txhash.toUpperCase(), time: new Date(t.timestamp), functionName, args });
    } catch {
      // not a QoreGuard call we know
    }
  }
  return out;
}

interface IntentArgs {
  owner: Address;
  agent: Address;
  payee: Address;
  amount: bigint;
  ref: Hex;
  purpose: string;
}

/** Map intent id → native transaction hash for the given payments, from the owner's recent transactions. */
export async function resolvePaymentTxs(owner: string, payments: Payment[]): Promise<Record<string, string>> {
  if (!GUARD.address || payments.length === 0) return {};
  const { txs } = await searchTxs(`message.sender='${owner}'`, 100);
  const calls = txs.filter((t) => t.code === 0).flatMap(guardCallsIn).filter((c) => c.functionName === "pay");
  const found: Record<string, string> = {};
  const used = new Set<string>();
  for (const p of payments) {
    const hit = calls.find((c) => {
      if (used.has(c.txHash)) return false;
      const i = c.args[0] as IntentArgs;
      return (
        getAddress(i.payee) === p.payee &&
        getAddress(i.agent) === p.agent &&
        i.amount === p.amount &&
        i.purpose === p.purpose &&
        i.ref.toLowerCase() === p.ref.toLowerCase()
      );
    });
    if (hit) {
      found[p.intentId.toLowerCase()] = hit.txHash;
      used.add(hit.txHash);
    }
  }
  return found;
}
