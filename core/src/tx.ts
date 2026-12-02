/**
 * Explain a transaction: was it signed post-quantum, did the chain accept it,
 * and, for a Purser payment or note, does the agent's ML-DSA-87 signature
 * verify against the key registered on chain.
 */
import { fromBase64, messagePqSignBytes, pqVerify } from "@qorechain/qoresign";
import { bytesToHex, decodeFunctionData, keccak256, type Address, type Hex } from "viem";
import { txUrl, type Network } from "./config.ts";
import { Guard, QOREGUARD_ABI, publicClient, type ApprovalRequest, type Note, type PaymentIntent } from "./guard.ts";
import { hybridVerified, type TxEvent } from "./native.ts";
import { registeredPqKey } from "./messages.ts";
import { getJson } from "./rest.ts";
import { formatQor, weiToUqor } from "./units.ts";
import { toQor } from "./address.ts";

export interface PurserCall {
  kind: "pay" | "note" | "request";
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
  purser?: PurserCall;
  explorer: string;
}

export async function checkTransaction(net: Network, hash: string, guardAddress?: Address | null): Promise<TxReport> {
  // EVM transactions (the agent's own scoped window, the relayer) carry a 0x hash.
  if (/^0x[0-9a-fA-F]{64}$/.test(hash.trim())) {
    const evm = await checkEvmTransaction(net, hash.trim() as Hex, guardAddress);
    if (evm) return evm;
  }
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
    report.purser = await explainGuardCall(net, guardAddress, bytesToHex(fromBase64(exec.data)));
  }
  return report;
}

/** An EVM transaction: status, and the Purser call it made. EVM transactions are secp256k1-signed only. */
async function checkEvmTransaction(net: Network, hash: Hex, guardAddress?: Address | null): Promise<TxReport | null> {
  const pc = publicClient(net);
  const [tx, receipt] = await Promise.all([pc.getTransaction({ hash }).catch(() => null), pc.getTransactionReceipt({ hash }).catch(() => null)]);
  if (!tx) return null;
  const report: TxReport = {
    hash,
    found: true,
    code: receipt ? (receipt.status === "success" ? 0 : 1) : undefined,
    height: receipt ? Number(receipt.blockNumber) : undefined,
    messages: ["EVM transaction (secp256k1, sent inside a scoped EVM window)"],
    pqcVerified: false,
    executions: [],
    explorer: txUrl(hash),
  };
  if (guardAddress && tx.to?.toLowerCase() === guardAddress.toLowerCase()) report.purser = await explainGuardCall(net, guardAddress, tx.input);
  return report;
}

export async function explainGuardCall(net: Network, guardAddress: Address, data: Hex): Promise<PurserCall | undefined> {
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
  if (decoded.functionName === "requestApproval") {
    const [r, sig] = decoded.args as unknown as [ApprovalRequest, Hex];
    const [message, id, key] = await Promise.all([guard.requestMessage(r), guard.requestId(r), registeredPqKey(net, toQor(r.agent))]);
    return {
      kind: "request",
      owner: r.owner,
      agent: r.agent,
      payee: r.payee,
      amount: formatQor(weiToUqorSafe(r.amount)),
      purpose: r.purpose,
      ref: r.ref,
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
