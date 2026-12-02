/**
 * Explain a transaction: was it signed post-quantum, did the chain accept it,
 * and, for a QoreGuard payment or note, does the agent's ML-DSA-87 signature
 * verify against the key registered on chain.
 */
import { fromBase64, messagePqSignBytes, pqVerify } from "@qorechain/qoresign";
import { bytesToHex, decodeFunctionData, keccak256, type Address, type Hex } from "viem";
import { txUrl, type Network } from "./config.ts";
import { Guard, QOREGUARD_ABI, type Note, type PaymentIntent } from "./guard.ts";
import { hybridVerified, type TxEvent } from "./native.ts";
import { registeredPqKey } from "./messages.ts";
import { getJson } from "./rest.ts";
import { formatQor, weiToUqor } from "./units.ts";
import { toQor } from "./address.ts";

export interface QoreGuardCall {
  kind: "pay" | "note";
  owner: Address;
  agent: Address;
  payee?: Address;
  amount?: string;
  purpose?: string;
  text?: string;
  ref?: Hex;
  id: Hex;
  signedMessage: string;
  agentSigHash: Hex;
  /** ML-DSA-87 verified here against the agent's key registered on chain. */
  agentSignatureValid: boolean;
}

export interface TxReport {
  hash: string;
  found: boolean;
  code?: number;
  height?: number;
  time?: string;
  memo?: string;
  messages: string[];
  /** The chain's hybrid (secp256k1 + ML-DSA-87) check on the envelope. */
  pqcVerified: boolean;
  /** For agent executions: success or the chain's refusal reason. */
  executions: { success: boolean; reason?: string }[];
  qoreguard?: QoreGuardCall;
  explorer: string;
}

export async function checkTransaction(net: Network, hash: string, guardAddress?: Address | null): Promise<TxReport> {
  const h = hash.trim().replace(/^0x/i, "").toUpperCase();
  if (!/^[0-9A-F]{64}$/.test(h)) throw new Error("a transaction hash is 64 hex characters");
  const t = await getJson<{ tx_response: any }>(net, `/cosmos/tx/v1beta1/txs/${h}`, { timeoutMs: 15_000 });
  if (!t?.tx_response) return { hash: h, found: false, messages: [], pqcVerified: false, executions: [], explorer: txUrl(h) };
  const r = t.tx_response;
  const events = (r.events ?? []) as TxEvent[];
  const msgs: any[] = r.tx?.body?.messages ?? [];
  const failures = events.filter((e) => e.type === "abstractaccount_execution_failed").map((e) => Object.fromEntries(e.attributes.map((a) => [a.key, a.value])));
  const executions = msgs
    .filter((m) => /MsgExecute(EVM|Cosmos)$/.test(m["@type"]))
    .map((_m, i) => (failures[i] ? { success: false, reason: failures[i].reason } : { success: r.code === 0 }));

  const report: TxReport = {
    hash: h,
    found: true,
    code: r.code,
    height: Number(r.height),
    time: r.timestamp,
    memo: r.tx?.body?.memo,
    messages: msgs.map((m) => m["@type"]),
    pqcVerified: hybridVerified(events),
    executions,
    explorer: txUrl(h),
  };

  const exec = msgs.find((m) => /MsgExecuteEVM$/.test(m["@type"]));
  if (exec && guardAddress && String(exec.to ?? "").toLowerCase() === guardAddress.toLowerCase() && exec.data) {
    report.qoreguard = await explainGuardCall(net, guardAddress, bytesToHex(fromBase64(exec.data)));
  }
  return report;
}

export async function explainGuardCall(net: Network, guardAddress: Address, data: Hex): Promise<QoreGuardCall | undefined> {
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: QOREGUARD_ABI, data });
  } catch {
    return undefined;
  }
  const guard = new Guard(net, guardAddress);
  if (decoded.functionName === "pay") {
    const [p, sig] = decoded.args as unknown as [PaymentIntent, Hex];
    const [message, id, key] = await Promise.all([guard.intentMessage(p), guard.intentId(p), registeredPqKey(net, toQor(p.agent))]);
    return {
      kind: "pay",
      owner: p.owner,
      agent: p.agent,
      payee: p.payee,
      amount: formatQor(weiToUqorSafe(p.amount)),
      purpose: p.purpose,
      ref: p.ref,
      id,
      signedMessage: message,
      agentSigHash: keccak256(sig),
      agentSignatureValid: !!key && pqVerify(key, messagePqSignBytes(net.chainId, message), hexBytes(sig)),
    };
  }
  if (decoded.functionName === "postNote") {
    const [n, sig] = decoded.args as unknown as [Note, Hex];
    const [message, id, key] = await Promise.all([guard.noteMessage(n), guard.noteId(n), registeredPqKey(net, toQor(n.agent))]);
    return {
      kind: "note",
      owner: n.owner,
      agent: n.agent,
      text: n.text,
      id,
      signedMessage: message,
      agentSigHash: keccak256(sig),
      agentSignatureValid: !!key && pqVerify(key, messagePqSignBytes(net.chainId, message), hexBytes(sig)),
    };
  }
  return undefined;
}

const hexBytes = (h: Hex) => Uint8Array.from(h.slice(2).match(/../g) ?? [], (b) => parseInt(b, 16));
const weiToUqorSafe = (w: bigint) => {
  try {
    return weiToUqor(w);
  } catch {
    return w / 1_000_000_000_000n;
  }
};
