/** 1 QOR = 1,000,000 uqor (native) = 10^18 aqor (EVM wei). */
export const UQOR_PER_QOR = 1_000_000n;
export const WEI_PER_UQOR = 1_000_000_000_000n;

/** Parse a QOR amount ("1", "0.25", up to 6 decimals) into uqor. */
export function toUqor(qor: string | number): bigint {
  const s = String(qor).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(s)) throw new Error(`amount must be QOR with at most 6 decimals, e.g. 1 or 0.25 (got "${s}")`);
  const [i, f = ""] = s.split(".");
  return BigInt(i) * UQOR_PER_QOR + BigInt((f + "000000").slice(0, 6));
}

export const uqorToWei = (uqor: bigint) => uqor * WEI_PER_UQOR;

export function weiToUqor(wei: bigint): bigint {
  if (wei % WEI_PER_UQOR !== 0n) throw new Error("amount has more precision than 1 uqor");
  return wei / WEI_PER_UQOR;
}

/** Format uqor as a QOR string without trailing zeros ("1.5 QOR"). */
export function formatQor(uqor: bigint | string | number, unit = true): string {
  const v = BigInt(uqor);
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / UQOR_PER_QOR;
  const frac = (a % UQOR_PER_QOR).toString().padStart(6, "0").replace(/0+$/, "");
  const s = `${neg ? "-" : ""}${whole.toLocaleString("en-US")}${frac ? "." + frac : ""}`;
  return unit ? `${s} QOR` : s;
}
