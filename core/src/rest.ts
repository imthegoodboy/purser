import type { Network } from "./config.ts";

export class RestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: unknown,
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** GET a REST path. 404 returns null; 5xx and network errors are retried. */
export async function getJson<T = any>(net: Pick<Network, "rest">, path: string, opts: { retries?: number; timeoutMs?: number } = {}): Promise<T | null> {
  const retries = opts.retries ?? 2;
  let last: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const r = await fetch(`${net.rest}${path}`, { signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000) });
      if (r.status === 404) return null;
      const text = await r.text();
      const body = text ? JSON.parse(text) : null;
      if (r.ok) return body as T;
      // The LCD answers some "not found" cases with 400/500 and a gRPC code 5.
      if (body && typeof body === "object" && (body as any).code === 5) return null;
      if (r.status < 500) throw new RestError(`${path}: HTTP ${r.status} ${(body as any)?.message ?? ""}`.trim(), r.status, body);
      last = new RestError(`${path}: HTTP ${r.status}`, r.status, body);
    } catch (e) {
      if (e instanceof RestError && e.status < 500) throw e;
      last = e;
    }
    if (attempt < retries) await sleep(600 * (attempt + 1));
  }
  throw last instanceof Error ? last : new Error(String(last));
}

export async function balanceUqor(net: Pick<Network, "rest">, address: string): Promise<bigint> {
  const b = await getJson<{ balance?: { amount?: string } }>(net, `/cosmos/bank/v1beta1/balances/${address}/by_denom?denom=uqor`);
  return BigInt(b?.balance?.amount ?? "0");
}
