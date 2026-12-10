/** Integer arithmetic of the impact snapshots: amounts are minor units (never a float), counts and rates in basis points. */

/** n / d rounded half away from zero, d > 0, integers only. */
export function roundDivSigned(n: number, d: number): number {
  const a = Math.abs(n);
  const q = Math.floor(a / d);
  const r = a - q * d;
  const v = 2 * r >= d ? q + 1 : q;
  return n < 0 ? -v : v;
}

/** Rounded to 3 decimals (indicator values of kind `nombre`), without drift of repeated floats. */
export const round3 = (x: number): number => Math.round(x * 1000) / 1000;

/**
 * Median of numbers. Even count: mean of the two middle values; `integer` keeps the result an integer (minor units, basis points),
 * otherwise it is rounded to 3 decimals. Null for an empty list.
 */
export function median(values: readonly number[], integer: boolean): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  if (s.length % 2 === 1) return s[m];
  return integer ? roundDivSigned(s[m - 1] + s[m], 2) : round3((s[m - 1] + s[m]) / 2);
}

/** Mean of integers rounded half away from zero (minor units); of decimals, 3 decimals. */
export function mean(values: readonly number[], integer: boolean): number | null {
  if (values.length === 0) return null;
  const sum = values.reduce((a, b) => a + b, 0);
  return integer ? roundDivSigned(sum, values.length) : round3(sum / values.length);
}
