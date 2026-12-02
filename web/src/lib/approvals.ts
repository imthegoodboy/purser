/**
 * Post-quantum approvals for large payments (contract v2). When a payment is
 * above the policy's approvalAbove, the agent files a request signed with its
 * ML-DSA-87 key; the owner approves (or declines) it with a QoreX-signed
 * 1 uqor self-transfer whose memo is approveMemo(id), relayed to the
 * contract, which verifies the owner's ML-DSA-87 signature. The approved
 * payment can then go through once.
 */
import { getAddress, type Address, type Hex } from "viem";
import { publicClient } from "./chain";
import { GUARD } from "./config";
import { abiHas, HAS_APPROVALS, PROTOCOL } from "./contract";

export type RequestStatus = "none" | "pending" | "approved" | "declined" | "used" | "expired";
const STATUS: RequestStatus[] = ["none", "pending", "approved", "declined", "used"];

export interface ApprovalRequest {
  id: Hex;
  owner: Address;
  agent: Address;
  payee: Address;
  /** wei */
  amount: bigint;
  ref: Hex;
  expiresAt: bigint;
  purpose: string;
  status: RequestStatus;
  policyVersion?: bigint;
  createdAt?: bigint;
}

export class ApprovalsUnavailable extends Error {
  constructor() {
    super("Approvals need Purser contract v2, which is not deployed yet.");
  }
}

const read = <T>(functionName: string, args: readonly unknown[]): Promise<T> => {
  if (!GUARD.address || !HAS_APPROVALS) throw new ApprovalsUnavailable();
  return publicClient.readContract({ address: GUARD.address, abi: GUARD.abi, functionName, args } as never) as Promise<T>;
};

type Raw = Record<string, unknown> & { request?: Record<string, unknown> };

/** Normalise one request as the contract returns it (flat, or { id, request, status, … }). */
function normalise(raw: Raw, idHint?: Hex, nowS = Math.floor(Date.now() / 1000)): ApprovalRequest {
  const r = (raw.request ?? raw) as Record<string, unknown>;
  const statusIdx = Number(raw.status ?? 0);
  const expiresAt = BigInt((r.expiresAt as bigint | number | undefined) ?? 0);
  let status = STATUS[statusIdx] ?? "none";
  if (status === "pending" && Number(expiresAt) < nowS) status = "expired";
  return {
    id: ((raw.id ?? raw.requestId ?? idHint) as Hex) ?? ("0x" as Hex),
    owner: getAddress(r.owner as string),
    agent: getAddress(r.agent as string),
    payee: getAddress(r.payee as string),
    amount: BigInt(r.amount as bigint),
    ref: r.ref as Hex,
    expiresAt,
    purpose: String(r.purpose ?? ""),
    status,
    policyVersion: raw.policyVersion !== undefined ? BigInt(raw.policyVersion as bigint) : undefined,
    createdAt: raw.createdAt !== undefined ? BigInt(raw.createdAt as bigint) : undefined,
  };
}

/** The owner's payment requests, newest first. */
export async function recentRequests(owner: Address, offset = 0n, limit = 50n): Promise<ApprovalRequest[]> {
  const list = await read<readonly Raw[]>("recentRequests", [owner, offset, limit]);
  return list.map((r) => normalise(r));
}

export async function requestOf(id: Hex): Promise<ApprovalRequest> {
  const out = await read<readonly unknown[] | Raw>("requestOf", [id]);
  if (Array.isArray(out)) {
    const [request, status, policyVersion, createdAt] = out as [Record<string, unknown>, number, bigint, bigint];
    return normalise({ request, status, policyVersion, createdAt, id } as Raw, id);
  }
  return normalise(out as Raw, id);
}

/** The memo the owner signs to approve: computed by the contract ("purser:v1:approve:0x<id>"). */
export const approveMemo = (id: Hex) => read<string>("approveMemo", [id]);

/** The memo to decline (from the contract when it offers declineMemo). */
export const declineMemo = async (id: Hex) => (abiHas("declineMemo") ? read<string>("declineMemo", [id]) : `${PROTOCOL.decline}${id}`);

export const STATUS_TEXT: Record<RequestStatus, string> = {
  none: "Unknown",
  pending: "Waiting for you",
  approved: "Approved",
  declined: "Declined",
  used: "Paid",
  expired: "Expired",
};

export const STATUS_TONE: Record<RequestStatus, "ok" | "warn" | "bad" | "neutral" | "info"> = {
  none: "neutral",
  pending: "warn",
  approved: "info",
  declined: "bad",
  used: "ok",
  expired: "neutral",
};
