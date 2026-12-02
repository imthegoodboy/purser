/** Units: 1 QOR = 1,000,000 uqor (native) = 10^18 aqor (EVM wei). 1 uqor = 10^12 wei. */
export const UQOR_PER_QOR = 1_000_000n;
export const WEI_PER_UQOR = 1_000_000_000_000n;

export const uqorToWei = (uqor: bigint) => uqor * WEI_PER_UQOR;
/** Wei to uqor, rounding down (contract amounts are whole uqor in practice). */
export const weiToUqor = (wei: bigint) => wei / WEI_PER_UQOR;

/** Parse a QOR amount typed by a person ("1", "0.25", up to 6 decimals) into uqor; undefined if invalid. */
export function parseQor(input: string): bigint | undefined {
  const s = input.trim().replace(/,/g, "");
  if (!/^\d{1,12}(\.\d{0,6})?$/.test(s)) return undefined;
  const [i, f = ""] = s.split(".");
  return BigInt(i) * UQOR_PER_QOR + BigInt((f + "000000").slice(0, 6));
}

/** uqor → "12.5 QOR" (up to 6 decimals, trailing zeros dropped). */
export function formatQor(uqor: bigint, { unit = true, maxDecimals = 6 }: { unit?: boolean; maxDecimals?: number } = {}): string {
  const neg = uqor < 0n;
  const a = neg ? -uqor : uqor;
  const whole = a / UQOR_PER_QOR;
  const frac = (a % UQOR_PER_QOR).toString().padStart(6, "0").slice(0, maxDecimals).replace(/0+$/, "");
  const s = `${neg ? "-" : ""}${whole.toLocaleString("en-US")}${frac ? `.${frac}` : ""}`;
  return unit ? `${s} QOR` : s;
}

/** wei → "12.5 QOR" */
export const formatWei = (wei: bigint, opts?: { unit?: boolean; maxDecimals?: number }) => formatQor(weiToUqor(wei), opts);

/** uqor → the plain decimal a person would type back ("0.25"). */
export const qorInput = (uqor: bigint) => formatQor(uqor, { unit: false }).replace(/,/g, "");

const dateFmt = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZoneName: "short",
});
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

export const fromUnix = (s: bigint | number) => new Date(Number(s) * 1000);
export const nowUnix = () => Math.floor(Date.now() / 1000);

export const formatDate = (d: Date) => dateFmt.format(d);
export const formatDateTime = (d: Date) => dateTimeFmt.format(d);
export const formatTime = (d: Date) => timeFmt.format(d);

export function formatRelative(d: Date, now = Date.now()): string {
  const sec = Math.round((d.getTime() - now) / 1000);
  const abs = Math.abs(sec);
  if (abs < 60) return rtf.format(sec, "second");
  if (abs < 3600) return rtf.format(Math.round(sec / 60), "minute");
  if (abs < 86_400) return rtf.format(Math.round(sec / 3600), "hour");
  if (abs < 86_400 * 45) return rtf.format(Math.round(sec / 86_400), "day");
  return formatDate(d);
}

/** Seconds left → "2d 4h", "3h 12m", "45m 10s", or "expired". */
export function formatCountdown(secondsLeft: number): string {
  if (secondsLeft <= 0) return "expired";
  const d = Math.floor(secondsLeft / 86_400);
  const h = Math.floor((secondsLeft % 86_400) / 3600);
  const m = Math.floor((secondsLeft % 3600) / 60);
  const s = Math.floor(secondsLeft % 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s}s`;
}

/** Start of the current UTC day, unix seconds (the chain and the contract count days in UTC). */
export function startOfUtcDay(nowMs = Date.now()): number {
  const d = new Date(nowMs);
  return Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000);
}

export const plural = (n: number | bigint, one: string, many = `${one}s`) => `${n.toLocaleString()} ${Number(n) === 1 ? one : many}`;

const utf8 = new TextEncoder();
export const byteLength = (s: string) => utf8.encode(s).length;

/** Cut a string to at most `max` UTF-8 bytes without splitting a character. */
export function truncateBytes(s: string, max: number): string {
  let out = "";
  for (const ch of s) {
    if (byteLength(out + ch) > max) break;
    out += ch;
  }
  return out;
}

export const errorText = (err: unknown) => (err instanceof Error ? err.message.split("\n")[0] : String(err));
