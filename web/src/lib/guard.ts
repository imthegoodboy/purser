/**
 * Reads from the QoreGuard contract. Every function throws NotDeployedError
 * while src/generated/qoreguard.ts has no address.
 */
import { getAddress, parseEventLogs, type Address, type Hex } from "viem";
import { estimateBlockAt, MAX_LOG_RANGE, publicClient } from "./chain";
import { GUARD } from "./config";
import { startOfUtcDay } from "./format";

export class NotDeployedError extends Error {
  constructor() {
    super("The QoreGuard contract is not deployed yet.");
  }
}

export function guardAddress(): Address {
  if (!GUARD.address) throw new NotDeployedError();
  return GUARD.address;
}

export const isDeployed = () => GUARD.address !== null;

const read = <T>(functionName: string, args: readonly unknown[] = []): Promise<T> =>
  publicClient.readContract({ address: guardAddress(), abi: GUARD.abi, functionName, args } as never) as Promise<T>;

export interface PayeeRule {
  payee: Address;
  /** wei per UTC day */
  dailyCap: bigint;
  label: string;
}

export interface Policy {
  version: bigint;
  validUntil: bigint;
  updatedAt: bigint;
  nativeTx: Hex;
}

export interface Payment {
  intentId: Hex;
  agent: Address;
  payee: Address;
  /** wei */
  amount: bigint;
  ref: Hex;
  at: bigint;
  purpose: string;
}

export interface NoteRecord {
  noteId: Hex;
  agent: Address;
  at: bigint;
  text: string;
}

export interface GuardStats {
  owners: bigint;
  payments: bigint;
  /** wei */
  volume: bigint;
  notes: bigint;
}

export async function stats(): Promise<GuardStats> {
  const [owners, payments, volume, notes] = await read<readonly [bigint, bigint, bigint, bigint]>("stats");
  return { owners, payments, volume, notes };
}

export async function agentsOf(owner: Address): Promise<Address[]> {
  return (await read<readonly Address[]>("agentsOf", [owner])).map((a) => getAddress(a));
}

export async function policyOf(owner: Address, agent: Address): Promise<Policy> {
  const p = await read<Policy>("policyOf", [owner, agent]);
  return { version: p.version, validUntil: p.validUntil, updatedAt: p.updatedAt, nativeTx: p.nativeTx };
}

export async function payeesOf(owner: Address, agent: Address): Promise<Array<PayeeRule & { spentToday: bigint }>> {
  const [payees, spent] = await read<readonly [readonly PayeeRule[], readonly bigint[]]>("payeesOf", [owner, agent]);
  return payees.map((p, i) => ({ payee: getAddress(p.payee), dailyCap: p.dailyCap, label: p.label, spentToday: spent[i] ?? 0n }));
}

export const paymentCount = (owner: Address) => read<bigint>("paymentCount", [owner]);
export const noteCount = (owner: Address) => read<bigint>("noteCount", [owner]);

export async function recentPayments(owner: Address, offset = 0n, limit = 20n): Promise<Payment[]> {
  return [...(await read<readonly Payment[]>("recentPayments", [owner, offset, limit]))].map((p) => ({
    ...p,
    agent: getAddress(p.agent),
    payee: getAddress(p.payee),
  }));
}

export async function recentNotes(owner: Address, offset = 0n, limit = 20n): Promise<NoteRecord[]> {
  return [...(await read<readonly NoteRecord[]>("recentNotes", [owner, offset, limit]))].map((n) => ({ ...n, agent: getAddress(n.agent) }));
}

export const intentUsed = (id: Hex) => read<boolean>("intentUsed", [id]);

export async function paymentForRef(payee: Address, ref: Hex): Promise<{ intentId: Hex; amount: bigint; owner: Address }> {
  const [intentId, amount, owner] = await read<readonly [Hex, bigint, Address]>("paymentForRef", [payee, ref]);
  return { intentId, amount, owner };
}

export const nativeChainIdOnChain = () => read<string>("nativeChainId");

/** The memo the owner must sign for this policy, computed by the contract itself. */
export const policyMemo = (owner: Address, agent: Address, validUntil: bigint, payees: readonly PayeeRule[]) =>
  read<string>("policyMemo", [owner, agent, validUntil, payees]);

/**
 * Every payment made today (UTC) for this owner, from `recentPayments`
 * (newest first), paging until one is older than today.
 */
export async function paymentsToday(owner: Address, nowMs = Date.now()): Promise<Payment[]> {
  const since = BigInt(startOfUtcDay(nowMs));
  const out: Payment[] = [];
  const page = 50n;
  for (let offset = 0n; offset < 1000n; offset += page) {
    const chunk = await recentPayments(owner, offset, page);
    for (const p of chunk) {
      if (p.at < since) return out;
      out.push(p);
    }
    if (BigInt(chunk.length) < page) return out;
  }
  return out;
}

// ─────────────────────────── finding transactions ───────────────────────────

export interface FoundLog {
  transactionHash: Hex;
  blockNumber: bigint;
}

/**
 * The EVM transaction that emitted a Paid / NotePosted event, found from the
 * time the contract recorded (the RPC searches at most 10,000 blocks per call,
 * so the search starts at the block estimated for `at` and widens once).
 * Undefined when the node does not return it.
 */
export async function findEventTx(
  eventName: "Paid" | "NotePosted",
  owner: Address,
  id: Hex,
  at: bigint,
): Promise<FoundLog | undefined> {
  const address = guardAddress();
  const center = await estimateBlockAt(Number(at));
  const half = MAX_LOG_RANGE / 2n;
  const latest = await publicClient.getBlockNumber();
  const windows: Array<[bigint, bigint]> = [
    [center - half, center + half],
    [center - half - MAX_LOG_RANGE, center - half - 1n],
    [center + half + 1n, center + half + MAX_LOG_RANGE],
  ];
  for (const [from, to] of windows) {
    const fromBlock = from < GUARD.deployBlock ? GUARD.deployBlock : from < 0n ? 0n : from;
    const toBlock = to > latest ? latest : to;
    if (toBlock < fromBlock) continue;
    const logs = await publicClient.getLogs({ address, fromBlock, toBlock });
    const parsed = parseEventLogs({ abi: GUARD.abi, logs, eventName } as never) as unknown as Array<{
      args: { owner: Address; intentId?: Hex; noteId?: Hex };
      transactionHash: Hex;
      blockNumber: bigint;
    }>;
    const hit = parsed.find(
      (l) => getAddress(l.args.owner) === getAddress(owner) && (l.args.intentId ?? l.args.noteId)?.toLowerCase() === id.toLowerCase(),
    );
    if (hit) return { transactionHash: hit.transactionHash, blockNumber: hit.blockNumber };
  }
  return undefined;
}
