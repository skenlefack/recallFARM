/**
 * COPIE de apps/api/src/params/expr/dates.ts (RG-PAR-02, Q-EXPR-01) : ne pas modifier ici sans modifier la source ;
 * exprDates.parity.test.ts echoue des qu'elles divergent (le build web ne sort pas de apps/web).
 *
 * Strict date reading of the expression engine (EXPRESSIONS.md, "Dates"; RG-PAR-02). Twin of
 * apps/mobile/lib/core/params/expr/dates.dart: same grammar, same arithmetic, no Date.parse.
 *
 * Accepted, and nothing else:
 *   YYYY-MM-DD
 *   YYYY-MM-DDTHH:MM[:SS[.f{1,6}]](Z|+HH:MM|-HH:MM)
 * with a real calendar check (month 01-12, day of the month, leap years, hour 00-23, minutes and seconds 00-59,
 * offset hour 00-23 and minutes 00-59). Years 0000-9999, proleptic Gregorian calendar.
 */

/** Microseconds in a day. */
const DAY_US = 86_400_000_000;

/**
 * A read date. `day`: days from 1970-01-01 of the date WRITTEN in the first 10 characters; `us`: microseconds of the
 * written time of day minus the offset (may be negative or exceed a day). Instant = day * DAY_US + us.
 */
export interface ExprInstant {
  day: number;
  us: number;
}

/** Days from 1970-01-01 of a civil date (H. Hinnant, days_from_civil). */
export function daysFromCivil(y0: number, m: number, d: number): number {
  const y = m <= 2 ? y0 - 1 : y0;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = (m + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** `YYYY-MM-DD` of a day number (H. Hinnant, civil_from_days). */
export function civilFromDays(z0: number): string {
  const z = z0 + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  const y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** First and last day accepted by the grammar (0000-01-01, 9999-12-31). */
export const MIN_DAY = daysFromCivil(0, 1, 1);
export const MAX_DAY = daysFromCivil(9999, 12, 31);

function isLeap(y: number): boolean {
  return y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
}

function daysInMonth(y: number, m: number): number {
  if (m === 2) return isLeap(y) ? 29 : 28;
  return m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
}

/** ASCII digit at [i] (0-9), or -1 (outside the string or any other character). */
function digitAt(s: string, i: number): number {
  const c = s.charCodeAt(i); // NaN outside the string
  return c >= 48 && c <= 57 ? c - 48 : -1;
}

/** Value of the [n] ASCII digits from [i], or -1. */
function digits(s: string, i: number, n: number): number {
  let v = 0;
  for (let k = 0; k < n; k++) {
    const x = digitAt(s, i + k);
    if (x < 0) return -1;
    v = v * 10 + x;
  }
  return v;
}

/** Day number of a `YYYY-MM-DD` at the start of [s], or null (calendar checked). */
function readYmd(s: string): number | null {
  const y = digits(s, 0, 4);
  const m = digits(s, 5, 2);
  const d = digits(s, 8, 2);
  if (y < 0 || m < 0 || d < 0 || s[4] !== '-' || s[7] !== '-') return null;
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  return daysFromCivil(y, m, d);
}

/** Offset in minutes of `Z` or `±HH:MM` from [i] to the end of [s], or null. */
function readOffset(s: string, i: number): number | null {
  if (s[i] === 'Z') return s.length === i + 1 ? 0 : null;
  const sign = s[i] === '+' ? 1 : s[i] === '-' ? -1 : 0;
  if (sign === 0 || s.length !== i + 6 || s[i + 3] !== ':') return null;
  const h = digits(s, i + 1, 2);
  const m = digits(s, i + 4, 2);
  if (h < 0 || m < 0 || h > 23 || m > 59) return null;
  return sign * (h * 60 + m);
}

/** Reads a date of the grammar; null for anything else. */
export function parseExprDate(s: string): ExprInstant | null {
  const day = readYmd(s);
  if (day === null) return null;
  if (s.length === 10) return { day, us: 0 };
  if (s[10] !== 'T' || s[13] !== ':') return null;
  const hh = digits(s, 11, 2);
  const mm = digits(s, 14, 2);
  let i = 16;
  let ss = 0;
  let frac = 0;
  if (s[i] === ':') {
    ss = digits(s, i + 1, 2);
    i += 3;
    if (s[i] === '.') {
      let n = 0;
      i++;
      while (digitAt(s, i) >= 0) {
        frac = frac * 10 + digitAt(s, i);
        n++;
        i++;
      }
      if (n === 0 || n > 6) return null;
      frac *= 10 ** (6 - n);
    }
  }
  if (hh < 0 || mm < 0 || ss < 0 || hh > 23 || mm > 59 || ss > 59) return null;
  const off = readOffset(s, i);
  if (off === null) return null;
  return { day, us: ((hh * 60 + mm - off) * 60 + ss) * 1_000_000 + frac };
}

/** True when [s] is exactly a `YYYY-MM-DD` of an existing day. */
export function isExprYmd(s: string): boolean {
  return s.length === 10 && readYmd(s) !== null;
}

/** Whole days from [a] to [b], instants compared, truncated toward zero (never -0). */
export function daysBetweenInstants(a: ExprInstant, b: ExprInstant): number {
  const du = b.us - a.us;
  const r = ((du % DAY_US) + DAY_US) % DAY_US; // in [0, DAY_US), like Dart's `%`
  let q = b.day - a.day + (du - r) / DAY_US;
  if (q < 0 && r !== 0) q += 1;
  return q;
}

/** `YYYY-MM-DD` of the written day of [a] shifted by the integer [n]; null outside 0000-01-01..9999-12-31. */
export function addDaysTo(a: ExprInstant, n: number): string | null {
  const day = a.day + n;
  if (day < MIN_DAY || day > MAX_DAY) return null;
  return civilFromDays(day);
}
