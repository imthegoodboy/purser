/** Reads of the Purser contract (browser and Node). */
import { createPublicClient, defineChain, http, type Address, type Hex, type PublicClient } from "viem";
import { QOREGUARD_ABI } from "./abi.ts";
import type { Network } from "./config.ts";

export { QOREGUARD_ABI };

export const qorechainDiana = defineChain({
  id: 9800,
  name: "QoreChain Diana Testnet",
  nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 },
  rpcUrls: { default: { http: ["https://evm-testnet.qore.host"] } },
  blockExplorers: { default: { name: "QoreChain Explorer", url: "https://explore.qore.network" } },
  testnet: true,
});

const clients = new Map<string, PublicClient>();
export function publicClient(net: Pick<Network, "evmRpc">): PublicClient {
  let c = clients.get(net.evmRpc);
  if (!c) {
    c = createPublicClient({ chain: qorechainDiana, transport: http(net.evmRpc, { retryCount: 2, timeout: 15_000 }) }) as PublicClient;
    clients.set(net.evmRpc, c);
  }
  return c;
}

export interface PayeeRule {
  payee: Address;
  dailyCap: bigint;
  label: string;
}
/** What the owner signs besides the payees (v2). 0 means "no extra limit" for the caps. */
export interface PolicyTerms {
  validUntil: bigint;
  relayBy: bigint;
  agentDailyCap: bigint;
  budget: bigint;
  maxPaymentsPerDay: number;
  approvalAbove: bigint;
}
export interface PaymentIntent {
  owner: Address;
  agent: Address;
  payee: Address;
  amount: bigint;
  ref: Hex;
  /** The policy version the agent pays under (v2). */
  version: bigint;
  deadline: bigint;
  salt: bigint;
  purpose: string;
}
export interface ApprovalRequest {
  owner: Address;
  agent: Address;
  payee: Address;
  amount: bigint;
  ref: Hex;
  expiresAt: bigint;
  salt: bigint;
  purpose: string;
}
export const REQUEST_STATUS = ["none", "pending", "approved", "declined", "used"] as const;
export type RequestStatus = (typeof REQUEST_STATUS)[number];
export interface RequestView {
  requestId: Hex;
  request: ApprovalRequest;
  status: number;
  policyVersion: bigint;
  createdAt: bigint;
}
export interface Note {
  owner: Address;
  agent: Address;
  salt: bigint;
  text: string;
}
export interface Policy {
  version: bigint;
  validUntil: bigint;
  updatedAt: bigint;
  relayBy: bigint;
  nativeTx: Hex;
  digest: Hex;
  agentDailyCap: bigint;
  budget: bigint;
  budgetUsed: bigint;
  agentSpentToday: bigint;
  maxPaymentsPerDay: number;
  agentPaymentsToday: number;
  approvalAbove: bigint;
}
export interface Payment {
  intentId: Hex;
  agent: Address;
  payee: Address;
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

export class Guard {
  constructor(
    readonly net: Pick<Network, "evmRpc">,
    readonly address: Address,
  ) {}

  private read<T>(functionName: string, args: readonly unknown[] = []): Promise<T> {
    return publicClient(this.net).readContract({ address: this.address, abi: QOREGUARD_ABI, functionName: functionName as any, args: args as any }) as Promise<T>;
  }

  nativeChainId = () => this.read<string>("nativeChainId");
  policyOf = (owner: Address, agent: Address) => this.read<Policy>("policyOf", [owner, agent]);
  agentsOf = (owner: Address) => this.read<readonly Address[]>("agentsOf", [owner]);
  async payeesOf(owner: Address, agent: Address): Promise<{ rule: PayeeRule; spentToday: bigint }[]> {
    const [rules, spent] = await this.read<[readonly PayeeRule[], readonly bigint[]]>("payeesOf", [owner, agent]);
    return rules.map((rule, i) => ({ rule, spentToday: spent[i] ?? 0n }));
  }
  paymentCount = (owner: Address) => this.read<bigint>("paymentCount", [owner]);
  recentPayments = (owner: Address, offset = 0, limit = 20) => this.read<readonly Payment[]>("recentPayments", [owner, BigInt(offset), BigInt(limit)]);
  noteCount = (owner: Address) => this.read<bigint>("noteCount", [owner]);
  recentNotes = (owner: Address, offset = 0, limit = 20) => this.read<readonly NoteRecord[]>("recentNotes", [owner, BigInt(offset), BigInt(limit)]);
  intentUsed = (id: Hex) => this.read<boolean>("intentUsed", [id]);
  noteUsed = (id: Hex) => this.read<boolean>("noteUsed", [id]);
  intentId = (p: PaymentIntent) => this.read<Hex>("intentId", [p]);
  intentMessage = (p: PaymentIntent) => this.read<string>("intentMessage", [p]);
  noteId = (n: Note) => this.read<Hex>("noteId", [n]);
  noteMessage = (n: Note) => this.read<string>("noteMessage", [n]);
  policyMemo = (owner: Address, agent: Address, terms: PolicyTerms, payees: readonly PayeeRule[]) => this.read<string>("policyMemo", [owner, agent, terms, payees]);
  /** For merchants: did `owner` pay invoice `ref` to `payee`? (refs are per payer) */
  async paymentForRef(payee: Address, owner: Address, ref: Hex) {
    const [intentId, amount] = await this.read<[Hex, bigint]>("paymentForRef", [payee, owner, ref]);
    return { intentId, amount };
  }
  // ---- approvals of large payments ----
  requestId = (r: ApprovalRequest) => this.read<Hex>("requestId", [r]);
  requestMessage = (r: ApprovalRequest) => this.read<string>("requestMessage", [r]);
  approveMemo = (id: Hex) => this.read<string>("approveMemo", [id]);
  declineMemo = (id: Hex) => this.read<string>("declineMemo", [id]);
  requestCount = (owner: Address) => this.read<bigint>("requestCount", [owner]);
  recentRequests = (owner: Address, offset = 0, limit = 20) => this.read<readonly RequestView[]>("recentRequests", [owner, BigInt(offset), BigInt(limit)]);
  async requestOf(id: Hex) {
    const [request, status, policyVersion, createdAt] = await this.read<[ApprovalRequest, number, bigint, bigint]>("requestOf", [id]);
    return { request, status: REQUEST_STATUS[status] ?? "none", policyVersion, createdAt };
  }
  async stats() {
    const [owners, payments, volume, notes] = await this.read<[bigint, bigint, bigint, bigint]>("stats");
    return { owners, payments, volume, notes };
  }
}
