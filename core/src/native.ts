/**
 * Native-lane signing and broadcasting (Node). Every transaction is signed
 * hybrid (secp256k1 + ML-DSA-87) except the one-time key registration.
 */
import { StargateClient } from "@cosmjs/stargate";
import type { EncodeObject } from "@cosmjs/proto-signing";
import {
  EthNativeSigner,
  buildRegisterPqcKeyMsg,
  fetchPqcStatus,
  isRegisteredPqcKey,
  signProofOfPossession,
  type UnifiedAccount,
} from "@qorechain/sdk";
import { GAS_PRICE_UQOR, type Network } from "./config.ts";
import { getJson } from "./rest.ts";

export interface TxEvent {
  type: string;
  attributes: { key: string; value: string }[];
}

export interface BroadcastResult {
  txHash: string;
  code: number;
  height?: number;
  rawLog?: string;
  gasUsed?: bigint;
  /** Present on delivered transactions (needed to decode authenticator executions). */
  events: TxEvent[];
  msgResponses: { typeUrl: string; value: Uint8Array }[];
}

export class ChainRefusal extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly codespace?: string,
    readonly txHash?: string,
  ) {
    super(message);
  }
}

export async function accountSequence(net: Pick<Network, "rest">, address: string) {
  const body = await getJson<{ account?: Record<string, any> }>(net, `/cosmos/auth/v1beta1/accounts/${address}`);
  if (!body) throw new ChainRefusal(`${address} does not exist on chain yet: send it some QOR first`);
  const acc = (body.account?.base_account ?? body.account ?? {}) as Record<string, string>;
  return { accountNumber: BigInt(acc.account_number ?? "0"), sequence: BigInt(acc.sequence ?? "0") };
}

/** One signer at a time per account, so sequences never collide inside a process. */
const locks = new Map<string, Promise<unknown>>();
async function withAccountLock<T>(address: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(address) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((r) => (release = r));
  const chained = prev.then(() => next);
  locks.set(address, chained);
  try {
    await prev.catch(() => undefined);
    return await fn();
  } finally {
    release();
    if (locks.get(address) === chained) locks.delete(address);
  }
}

/** Parse "codespace: x, code: n" style details out of a CosmJS error message. */
function refusalFrom(e: unknown): ChainRefusal {
  const msg = String((e as Error)?.message ?? e);
  const code = Number(msg.match(/code[:= ]+(\d+)/i)?.[1] ?? NaN);
  const codespace = msg.match(/codespace[:= ]+([a-z_]+)/i)?.[1];
  return new ChainRefusal(msg, Number.isNaN(code) ? undefined : code, codespace);
}

export interface BroadcastOptions {
  memo?: string;
  mode?: "hybrid" | "classical";
  /** Gas limit; when omitted the tx is simulated and padded. */
  gas?: number;
}

export async function broadcast(net: Network, account: UnifiedAccount, messages: readonly EncodeObject[], opts: BroadcastOptions = {}): Promise<BroadcastResult> {
  return withAccountLock(account.cosmos, async () => {
    const signer = new EthNativeSigner(account, { signMode: opts.mode ?? "hybrid", rest: net.rest });
    const transport = await StargateClient.connect(net.rpc);
    try {
      for (let attempt = 0; ; attempt++) {
        const { accountNumber, sequence } = await accountSequence(net, account.cosmos);
        const req = { chainId: net.chainId, accountNumber, sequence, memo: opts.memo, messages };
        let gas = opts.gas ?? 900_000;
        if (!opts.gas) {
          try {
            const sim = await (signer as any).simulate?.(transport, req);
            if (sim) gas = Math.max(200_000, Math.ceil(Number(sim) * 1.4));
          } catch {
            // Simulation is advisory; the generous default still lets the chain give the real answer.
          }
        }
        const fee = { amount: [{ denom: "uqor", amount: String(Math.ceil(gas * GAS_PRICE_UQOR)) }], gas: String(gas) };
        try {
          const res: any = await signer.signAndBroadcast(transport as any, { ...req, fee });
          return {
            txHash: res.transactionHash,
            code: res.code,
            height: res.height,
            rawLog: res.rawLog,
            gasUsed: res.gasUsed,
            events: res.events ?? [],
            msgResponses: res.msgResponses ?? [],
          };
        } catch (e) {
          const msg = String((e as Error)?.message ?? e);
          // A concurrent signer used the sequence: read it again once.
          if (attempt < 2 && /account sequence mismatch|incorrect account sequence/i.test(msg)) continue;
          throw refusalFrom(e);
        }
      }
    } finally {
      transport.disconnect();
    }
  });
}

/** Wait for a transaction to be indexed by the REST API and return its record. */
export async function waitForTx(net: Pick<Network, "rest">, hash: string, timeoutMs = 30_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const t = await getJson<{ tx_response: any; tx: any }>(net, `/cosmos/tx/v1beta1/txs/${hash}`).catch(() => null);
    if (t?.tx_response) return t;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}

/** True when the chain's own hybrid check on the transaction passed. */
export function hybridVerified(events: TxEvent[]): boolean {
  return events.some((e) => e.type === "pqc_hybrid_verify" && e.attributes.some((a) => a.key === "status" && a.value === "verified"));
}

/** Register the account's ML-DSA-87 key once (the only message signed classically). */
export async function ensurePqcKey(net: Network, account: UnifiedAccount): Promise<"registered" | "already"> {
  const status = await fetchPqcStatus({ rest: net.rest, address: account.cosmos });
  if (status.registered) {
    if (isRegisteredPqcKey(status, account.pqc.publicKey) === false) throw new Error(`${account.cosmos} has a different ML-DSA-87 key registered`);
    return "already";
  }
  const proofOfPossession = signProofOfPossession({ chainId: net.chainId, account: account.cosmos, keypair: account.pqc });
  const msg = buildRegisterPqcKeyMsg(account.cosmos, { pqcKeypair: account.pqc, proofOfPossession });
  const res = await broadcast(net, account, [msg], { mode: "classical", memo: "register ML-DSA-87 key" });
  if (res.code !== 0) throw new ChainRefusal(`ML-DSA-87 key registration failed (code ${res.code}): ${res.rawLog ?? ""}`, res.code);
  return "registered";
}

export function sendMsg(from: string, to: string, uqor: bigint): EncodeObject {
  return {
    typeUrl: "/cosmos.bank.v1beta1.MsgSend",
    value: { fromAddress: from, toAddress: to, amount: [{ denom: "uqor", amount: uqor.toString() }] },
  };
}
