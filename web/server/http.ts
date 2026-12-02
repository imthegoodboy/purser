/** Small HTTP helpers shared by the API routes (Web Request/Response). */

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

export function clientIp(req: Request): string {
  return (
    req.headers.get("x-real-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "local"
  );
}

/**
 * Best-effort per-IP rate limit (per server instance). Real abuse is bounded
 * anyway: every relay needs a fresh hybrid-signed transaction from a wallet
 * with a registered ML-DSA-87 key, and the relayer's window caps total spend.
 */
const hits = new Map<string, number[]>();
export function rateLimited(ip: string, limit = 20, windowMs = 60_000): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) {
    for (const [k, v] of hits) if (v.every((t) => now - t >= windowMs)) hits.delete(k);
  }
  return recent.length > limit;
}

export async function readJsonBody<T>(req: Request, maxBytes = 16 * 1024): Promise<T> {
  const text = await req.text();
  if (text.length > maxBytes) throw Object.assign(new Error("request body too large"), { httpStatus: 413 });
  try {
    return JSON.parse(text) as T;
  } catch {
    throw Object.assign(new Error("request body is not JSON"), { httpStatus: 400 });
  }
}
