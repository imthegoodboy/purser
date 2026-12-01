/**
 * Read access to QoreChain for the browser and the API routes. Everything
 * here is read-only and comes straight from the chain's public endpoints.
 */
import { createPublicClient, defineChain, http, type Address, type Hex } from "viem";
import { NETWORK, PQC_PRECOMPILES } from "./config";
import { base64ToBytes } from "./hybridTx";

export const qorechainDiana = defineChain({
  id: NETWORK.evmChainId,
  name: "QoreChain Testnet (diana)",
  nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 },
  rpcUrls: { default: { http: [NETWORK.evmRpc] } },
  blockExplorers: { default: { name: "QoreChain Explorer", url: NETWORK.explorer } },
  testnet: true,
});

export const publicClient = createPublicClient({
  chain: qorechainDiana,
  transport: http(NETWORK.evmRpc, { retryCount: 3, retryDelay: 400, timeout: 20_000, batch: { wait: 16 } }),
});

export class ChainError extends Error {
  constructor(
    message: string,
    readonly code: "NOT_FOUND" | "NETWORK" | "BAD_RESPONSE" = "NETWORK",
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** fetch JSON with a timeout and a few retries on network errors and 5xx. 4xx bodies are returned as-is. */
export async function getJson<T>(url: string, { retries = 3, timeoutMs = 15_000 } = {}): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctl.signal, headers: { accept: "application/json" } });
      if (res.status >= 500) throw new ChainError(`HTTP ${res.status} from ${new URL(url).host}`);
      return (await res.json()) as T;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await sleep(400 * 2 ** attempt);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr instanceof ChainError ? lastErr : new ChainError(`Cannot reach ${new URL(url).host}. Check your connection and try again.`);
}

// ─────────────────────────── native lane ───────────────────────────

export interface NativeTx {
  hash: string;
  height: number;
  code: number;
  log: string;
  txRaw: Uint8Array;
}

interface RpcTxResponse {
  result?: { hash: string; height: string; tx: string; tx_result: { code: number; log: string } };
  error?: { message: string; data?: string };
}

/** One lookup by hash through CometBFT RPC; undefined while the node has not indexed it yet. */
export async function fetchNativeTx(hash: string): Promise<NativeTx | undefined> {
  const h = hash.replace(/^0x/i, "").toUpperCase();
  const res = await getJson<RpcTxResponse>(`${NETWORK.rpc}/tx?hash=0x${h}`);
  if (!res.result) return undefined;
  return {
    hash: res.result.hash.toUpperCase(),
    height: Number(res.result.height),
    code: res.result.tx_result.code,
    log: res.result.tx_result.log,
    txRaw: base64ToBytes(res.result.tx),
  };
}

/** Poll until the transaction is indexed (QoreX may return before inclusion). */
export async function waitForNativeTx(hash: string, timeoutMs = 45_000): Promise<NativeTx> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const tx = await fetchNativeTx(hash).catch(() => undefined);
    if (tx) return tx;
    if (Date.now() > deadline) throw new ChainError(`Transaction ${hash.slice(0, 12)}… was not found on ${NETWORK.nativeChainId} in time.`, "NOT_FOUND");
    await sleep(1200);
  }
}

export interface TxEvent {
  type: string;
  attributes: Array<{ key: string; value: string }>;
}

/** The REST (LCD) form of a transaction: decoded JSON with events. */
export interface RestTx {
  txhash: string;
  height: string;
  code: number;
  timestamp: string;
  raw_log?: string;
  events: TxEvent[];
  tx: {
    body: { messages: Array<Record<string, unknown> & { "@type": string }>; memo: string };
  };
}

export async function fetchRestTx(hash: string): Promise<RestTx | undefined> {
  const h = hash.replace(/^0x/i, "").toUpperCase();
  const res = await getJson<{ tx_response?: RestTx; code?: number }>(`${NETWORK.rest}/cosmos/tx/v1beta1/txs/${h}`);
  return res.tx_response;
}

/**
 * Search transactions with a CometBFT event query, newest first. The node
 * takes `query=` (not `events=`) and `limit`/`page` (not `pagination.*`).
 */
export async function searchTxs(query: string, limit = 30, page = 1): Promise<{ total: number; txs: RestTx[] }> {
  const params = new URLSearchParams({ query, order_by: "ORDER_BY_DESC", limit: String(limit), page: String(page) });
  const res = await getJson<{ tx_responses?: RestTx[]; total?: string; code?: number; message?: string }>(
    `${NETWORK.rest}/cosmos/tx/v1beta1/txs?${params}`,
  );
  if (res.code && !res.tx_responses) throw new ChainError(res.message ?? `transaction search failed (code ${res.code})`, "BAD_RESPONSE");
  return { total: Number(res.total ?? 0), txs: res.tx_responses ?? [] };
}

/** True when the chain's own hybrid check passed for `signer` (or any signer when omitted). */
export function hybridVerified(events: TxEvent[], signer?: string): boolean {
  return events.some(
    (e) =>
      e.type === "pqc_hybrid_verify" &&
      e.attributes.some((a) => a.key === "status" && a.value === "verified") &&
      (!signer || e.attributes.some((a) => a.key === "address" && a.value === signer)),
  );
}

/** Spendable QOR of a native account, in uqor. */
export async function nativeBalance(qor: string): Promise<bigint> {
  const res = await getJson<{ balance?: { amount?: string } }>(
    `${NETWORK.rest}/cosmos/bank/v1beta1/balances/${qor}/by_denom?denom=${NETWORK.denom}`,
  );
  return BigInt(res.balance?.amount ?? "0");
}

// ─────────────────────────── PQC precompiles ───────────────────────────

const KEY_STATUS_ABI = [
  {
    type: "function",
    name: "pqcKeyStatus",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [
      { name: "registered", type: "bool" },
      { name: "algorithmId", type: "uint8" },
      { name: "pubkey", type: "bytes" },
    ],
  },
] as const;

const VERIFY_ABI = [
  {
    type: "function",
    name: "pqcVerify",
    stateMutability: "view",
    inputs: [
      { name: "pubkey", type: "bytes" },
      { name: "signature", type: "bytes" },
      { name: "message", type: "bytes" },
    ],
    outputs: [{ name: "valid", type: "bool" }],
  },
] as const;

export interface PqcKey {
  registered: boolean;
  algorithmId: number;
  publicKey: Hex;
}

/** The ML-DSA-87 key an account registered, from the pqcKeyStatus precompile (0x…0a02). */
export async function pqcKeyStatus(account: Address): Promise<PqcKey> {
  const [registered, algorithmId, publicKey] = await publicClient.readContract({
    address: PQC_PRECOMPILES.keyStatus,
    abi: KEY_STATUS_ABI,
    functionName: "pqcKeyStatus",
    args: [account],
  });
  return { registered, algorithmId, publicKey };
}

/** Ask the chain's own ML-DSA verifier (pqcVerify precompile 0x…0a01, eth_call, no gas). */
export async function pqcVerifyOnChain(publicKey: Hex, signature: Hex, message: Hex): Promise<boolean> {
  return publicClient.readContract({
    address: PQC_PRECOMPILES.verify,
    abi: VERIFY_ABI,
    functionName: "pqcVerify",
    args: [publicKey, signature, message],
  });
}

// ─────────────────────────── EVM block search ───────────────────────────

/** The EVM RPC answers eth_getLogs over at most 10,000 blocks. */
export const MAX_LOG_RANGE = 9_999n;

let blockRate: Promise<{ number: bigint; timestamp: bigint; secondsPerBlock: number }> | undefined;

/** Latest block and the recent average block time (measured, cached for the session). */
export function chainClock() {
  blockRate ??= (async () => {
    const latest = await publicClient.getBlock({ blockTag: "latest" });
    const back = latest.number > 50_000n ? 50_000n : latest.number - 1n;
    const earlier = await publicClient.getBlock({ blockNumber: latest.number - back });
    const secondsPerBlock = Number(latest.timestamp - earlier.timestamp) / Number(back);
    return { number: latest.number, timestamp: latest.timestamp, secondsPerBlock: secondsPerBlock > 0 ? secondsPerBlock : 1.5 };
  })().catch((err) => {
    blockRate = undefined;
    throw err;
  });
  return blockRate;
}

/** Estimate the EVM block at a unix time, from the measured block rate. */
export async function estimateBlockAt(unix: number): Promise<bigint> {
  const c = await chainClock();
  const delta = Math.round((Number(c.timestamp) - unix) / c.secondsPerBlock);
  const b = c.number - BigInt(Math.max(0, delta));
  return b < 1n ? 1n : b;
}
