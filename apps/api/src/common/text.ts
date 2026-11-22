/** Renders `{{var}}` placeholders of a message template. */
export function renderTemplate(text: string, vars: Record<string, string | number | null | undefined>): string {
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => (vars[k] === undefined || vars[k] === null ? '' : String(vars[k])));
}

/**
 * Phone rules of a country, read from the `phone` block of its published country pack
 * (packages/params/ENGINES.md §3, params/phone.ts `countryPhoneOf`). The code knows no country.
 */
export interface CountryPhone {
  /** ITU calling code, digits only (e.g. "237"). */
  calling_code: string;
  /** Anchored pattern of a national number, digits only once spaces, dots and dashes are removed. */
  national: RegExp;
}

/** Longest national number a pack pattern is ever run on (E.164: 15 digits including the calling code). */
const NATIONAL_MAX_DIGITS = 15;

/**
 * Normalises a phone to E.164 when it can: `+…` kept, `00…` turned into `+…`; a national number is
 * completed with the calling code ONLY when a country phone block is given and the number matches its
 * national pattern. Anything else is returned cleaned but unchanged, for E164 to refuse.
 */
export function normalisePhone(raw: string, phone?: CountryPhone | null): string {
  const s = raw.replace(/[\s.-]/g, '');
  if (/^\+\d{8,15}$/.test(s)) return s;
  if (/^00\d{8,15}$/.test(s)) return `+${s.slice(2)}`;
  if (phone && s.length <= NATIONAL_MAX_DIGITS && /^\d+$/.test(s) && phone.national.test(s)) return `+${phone.calling_code}${s}`;
  return s;
}

/** Validation message for a phone that is not E.164 after normalisePhone (with the country's calling code if known). */
export function phoneFormatError(phone?: CountryPhone | null): string {
  return phone
    ? `format E.164 attendu (+${phone.calling_code}…) ou numéro national du pays`
    : 'format E.164 attendu (+ indicatif du pays) : aucun format national connu pour ce pays';
}

export const E164 = /^\+[1-9]\d{7,14}$/;

/** Masks a phone for display to third parties (k-anonymised views, exports). */
export function maskPhone(p: string): string {
  return p.length > 6 ? `${p.slice(0, 6)}••••${p.slice(-2)}` : '••••';
}

/**
 * A text cell a spreadsheet would run as a formula (CSV injection, OWASP): =, @, tab or CR first, or + / -
 * followed by something other than a number or a phone ("+237 690...", "-12.5" stay as they are).
 */
const FORMULA = /^(?:[=@\t\r]|[+-](?![\d\s.]*$))/;

export function csvEscape(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (typeof v === 'string' && FORMULA.test(s)) s = `'${s}`;
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers: string[], rows: Array<Record<string, unknown>>): string {
  return [headers.join(','), ...rows.map((r) => headers.map((h) => csvEscape(r[h])).join(','))].join('\n') + '\n';
}
