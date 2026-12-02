/**
 * GET /api/demo/forecast?city=<name>[&ref=0x…&expires=<unix>]
 *
 * A real paid API, to show agent commerce over HTTP 402 with QoreGuard:
 *
 * 1. Without `ref`, it answers 402 with an invoice: who to pay (`payee`), how
 *    much, and a `ref` that binds the invoice to this city and expiry
 *    (HMAC-SHA256 with a server secret, so nobody else can mint refs).
 * 2. The agent pays through QoreGuard: `pay(intent{ payee, amount, ref, … })`,
 *    which records `paymentForRef[payee][ref]` on chain.
 * 3. With `ref`, `expires` and `payer` (the paying owner account), it checks
 *    the HMAC, then asks the contract `paymentForRef(payee, payer, ref)` — refs
 *    are per payer, so nobody can squat someone else's invoice. Paid in full:
 *    it returns the real 3-day forecast from Open-Meteo with the payment proof.
 *    Otherwise 402 again.
 *
 * Nothing is stored server-side: the contract is the ledger.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { publicClient } from "../../src/lib/chain";
import { GUARD, NETWORK } from "../../src/lib/config";
import { clientIp, json, rateLimited } from "../http";
import { getRelayer, RelayError } from "../relayer";

const PRICE_UQOR = 100_000n;
const PRICE_WEI = PRICE_UQOR * 1_000_000_000_000n;
const INVOICE_TTL_S = 600;
/** A paid ref keeps answering for a day after its invoice expired. */
const PAID_GRACE_S = 24 * 3600;
const ZERO = `0x${"0".repeat(64)}`;

const CORS = { "access-control-allow-origin": "*" };
const reply = (body: unknown, status = 200) => json(body, status, CORS);

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The HMAC secret: DEMO_SECRET, else derived from the relayer mnemonic (never returned). */
function secret(): Buffer {
  const explicit = process.env.DEMO_SECRET?.trim();
  if (explicit) return Buffer.from(explicit, "utf8");
  const mnemonic = process.env.RELAYER_MNEMONIC?.trim();
  if (mnemonic) return createHash("sha256").update(`qoreguard-demo|${mnemonic}`).digest();
  throw new HttpError(503, "DEMO_NOT_CONFIGURED", "The demo API is not configured on this server.");
}

async function payee(): Promise<Address> {
  const configured = process.env.DEMO_PAYEE?.trim();
  if (configured) {
    if (!isAddress(configured, { strict: false })) throw new HttpError(503, "DEMO_NOT_CONFIGURED", "DEMO_PAYEE is not a 0x address.");
    return getAddress(configured);
  }
  try {
    return getAddress((await getRelayer().account()).evm);
  } catch (err) {
    if (err instanceof RelayError) throw new HttpError(503, "DEMO_NOT_CONFIGURED", "The demo API has no payee configured.");
    throw err;
  }
}

const normalizeCity = (city: string) => city.trim().replace(/\s+/g, " ").toLowerCase();
const titleCase = (city: string) => normalizeCity(city).replace(/(^|[\s-])(\p{L})/gu, (_m, sep: string, c: string) => sep + c.toUpperCase());

function refFor(city: string, expires: number): Hex {
  return `0x${createHmac("sha256", secret()).update(`${normalizeCity(city)}|${expires}`).digest("hex")}`;
}

async function invoice(city: string, expires = Math.floor(Date.now() / 1000) + INVOICE_TTL_S) {
  const to = await payee();
  return {
    x402: "purser-v1",
    payee: to,
    amountUqor: PRICE_UQOR.toString(),
    amountWei: PRICE_WEI.toString(),
    ref: refFor(city, expires),
    expires,
    purpose: `Forecast for ${titleCase(city)}`,
    contract: GUARD.address,
    chainId: NETWORK.evmChainId,
    howToPay:
      "Pay `amountWei` to `payee` with this `ref` through the Purser contract (pay), before `expires`; then repeat this request with &ref=<ref>&expires=<expires>&payer=<your owner 0x address>.",
  };
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(8_000), headers: { accept: "application/json" } });
  if (!res.ok) throw new HttpError(502, "UPSTREAM", `The forecast provider answered HTTP ${res.status}.`);
  return (await res.json()) as T;
}

interface GeoResult {
  results?: Array<{ name: string; country?: string; country_code?: string; latitude: number; longitude: number; timezone?: string }>;
}

async function forecast(city: string) {
  const geo = await fetchJson<GeoResult>(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city.trim())}&count=1&language=en&format=json`,
  );
  const place = geo.results?.[0];
  if (!place) throw new HttpError(404, "UNKNOWN_CITY", `No place called “${city.trim()}” was found.`);
  const params = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    daily: "temperature_2m_max,temperature_2m_min,precipitation_sum",
    timezone: "auto",
    forecast_days: "3",
  });
  const f = await fetchJson<{ daily?: Record<string, unknown>; daily_units?: Record<string, string>; timezone?: string }>(
    `https://api.open-meteo.com/v1/forecast?${params}`,
  );
  return {
    city: { name: place.name, country: place.country ?? place.country_code ?? "", latitude: place.latitude, longitude: place.longitude, timezone: f.timezone },
    daily: f.daily ?? {},
    units: f.daily_units ?? {},
  };
}

function sameRef(a: string, b: string): boolean {
  const x = Buffer.from(a.toLowerCase());
  const y = Buffer.from(b.toLowerCase());
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function OPTIONS(): Promise<Response> {
  return new Response(null, {
    status: 204,
    headers: { ...CORS, "access-control-allow-methods": "GET, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" },
  });
}

export async function GET(req: Request): Promise<Response> {
  if (rateLimited(`demo:${clientIp(req)}`, 60)) {
    return reply({ error: "RATE_LIMITED", message: "Too many requests. Wait a minute and try again." }, 429);
  }
  try {
    const url = new URL(req.url);
    const city = url.searchParams.get("city") ?? "";
    if (!/^[\p{L}][\p{L} .,'-]{0,63}$/u.test(city.trim())) {
      throw new HttpError(400, "BAD_CITY", "Give a city name: 1 to 64 letters, spaces or .,'- (e.g. ?city=Lisbon).");
    }
    const ref = url.searchParams.get("ref");
    const expiresRaw = url.searchParams.get("expires");

    // 1. No ref: the invoice.
    if (!ref) return reply(await invoice(city), 402);

    // 2. A ref: is it ours, for this city and expiry?
    if (!/^0x[0-9a-fA-F]{64}$/.test(ref) || !expiresRaw || !/^\d{1,12}$/.test(expiresRaw)) {
      throw new HttpError(400, "BAD_REF", "ref must be the 32-byte hex ref of an invoice, with its expires.");
    }
    const expires = Number(expiresRaw);
    if (!sameRef(ref, refFor(city, expires))) {
      throw new HttpError(400, "BAD_REF", "This ref was not issued for this city and expiry.");
    }
    if (!GUARD.address) throw new HttpError(503, "NOT_DEPLOYED", "The Purser contract is not deployed yet.");
    const payerRaw = url.searchParams.get("payer") ?? "";
    if (!isAddress(payerRaw, { strict: false })) throw new HttpError(400, "BAD_PAYER", "Add &payer=<the 0x address of the account that paid> (refs are per payer).");
    const owner = getAddress(payerRaw);

    // 3. Paid on chain, by this payer?
    const to = await payee();
    const [intentId, amount] = (await publicClient.readContract({
      address: GUARD.address,
      abi: GUARD.abi,
      functionName: "paymentForRef",
      args: [to, owner, ref as Hex],
    } as never)) as readonly [Hex, bigint];
    const paid = intentId.toLowerCase() !== ZERO && amount >= PRICE_WEI;
    const now = Math.floor(Date.now() / 1000);

    if (!paid) {
      if (now > expires) return reply({ ...(await invoice(city)), error: "EXPIRED", message: "This invoice expired unpaid. Here is a new one." }, 402);
      return reply({ ...(await invoice(city, expires)), error: "NOT_PAID", message: "No QoreGuard payment for this ref yet." }, 402);
    }
    if (now > expires + PAID_GRACE_S) {
      return reply({ ...(await invoice(city)), error: "EXPIRED", message: "This paid invoice is more than a day past its expiry. Pay a new one." }, 402);
    }

    const data = await forecast(city);
    return reply({
      ...data,
      paid: { intentId, amountWei: amount.toString(), owner: getAddress(owner), payee: to, ref: ref.toLowerCase() },
      source: "open-meteo.com",
    });
  } catch (err) {
    if (err instanceof HttpError) return reply({ error: err.code, message: err.message }, err.status);
    console.error("demo forecast failed:", err instanceof Error ? err.message : "unknown error");
    return reply({ error: "INTERNAL", message: "The demo API hit an unexpected error." }, 500);
  }
}
