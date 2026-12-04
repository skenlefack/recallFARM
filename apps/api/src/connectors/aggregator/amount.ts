/**
 * X12 (ADR-017 D8): amounts read from an aggregator, converted to integer minor units without floating point.
 * 'minor' (default): the literal must be an integer. 'major': main unit, shifted by the ISO 4217 exponent of the
 * currency ("5000" XAF -> 5000 ; "19.99" EUR -> 1999) ; a value that is not a whole number of minor units ("19.999" EUR,
 * "10.5" XAF) is refused (null), as are exponents, signs other than "-", and non-numeric text.
 */
import { currencyExponent } from '../template';

const DECIMAL = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?$/;

export function toMinorUnits(literal: string | undefined, unit: 'minor' | 'major' | undefined, currency: string): number | null {
  if (literal === undefined) return null;
  const m = DECIMAL.exec(literal.trim());
  if (!m) return null;
  const [, sign, int, frac = ''] = m;
  const exp = (unit ?? 'minor') === 'major' ? currencyExponent(currency) : 0;
  // Digits beyond the exponent must all be zeros: otherwise the amount is not a whole number of minor units.
  if (/[^0]/.test(frac.slice(exp))) return null;
  const digits = `${int}${frac.slice(0, exp).padEnd(exp, '0')}`;
  const n = Number(digits);
  if (!Number.isSafeInteger(n)) return null;
  return sign === '-' && n !== 0 ? -n : n;
}
