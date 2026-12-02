/** Reads of the QoreGuard contract (browser and Node). */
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
export interface PaymentIntent {
  owner: Address;
  agent: Address;
  payee: Address;
  amount: bigint;
  ref: Hex;
  deadline: bigint;
  salt: bigint;
  purpose: string;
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
  nativeTx: Hex;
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
  policyMemo = (owner: Address, agent: Address, validUntil: bigint, payees: readonly PayeeRule[]) => this.read<string>("policyMemo", [owner, agent, validUntil, payees]);
  async paymentForRef(payee: Address, ref: Hex) {
    const [intentId, amount, owner] = await this.read<[Hex, bigint, Address]>("paymentForRef", [payee, ref]);
    return { intentId, amount, owner };
  }
  async stats() {
    const [owners, payments, volume, notes] = await this.read<[bigint, bigint, bigint, bigint]>("stats");
    return { owners, payments, volume, notes };
  }
}
