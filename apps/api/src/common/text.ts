/** Renders `{{var}}` placeholders of a message template. */
export function renderTemplate(text: string, vars: Record<string, string | number | null | undefined>): string {
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => (vars[k] === undefined || vars[k] === null ? '' : String(vars[k])));
}

export const E164 = /^\+[1-9]\d{7,14}$/;

/** Shape of a plain e-mail address (no display name, no spaces, no quoted local part). Use isEmailAddress for the full check. */
export const EMAIL_ADDRESS = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}$/;

/**
 * Strict check of a plain e-mail address (EMAIL_FROM, connector `email.from`, users.email): 254 characters at most, the shape
 * above, no empty dot-separated part ("a..b", ".a@", "a.@"), no domain label starting or ending with "-".
 */
export function isEmailAddress(s: unknown): s is string {
  if (typeof s !== 'string' || s.length > 254 || !EMAIL_ADDRESS.test(s)) return false;
  const [local, domain] = s.split('@');
  if (local.split('.').some((p) => !p)) return false;
  return domain.split('.').every((l) => !!l && !l.startsWith('-') && !l.endsWith('-'));
}

/**
 * Phone rules of a country, read from the `phone` block of its published country pack
 * (packages/params/ENGINES.md §3, params/phone.ts `countryPhoneOf`). The code knows no country.
 */
export interface CountryPhone {
  /** ITU calling code, digits only (e.g. "237"). */
  calling_code: string;
  /** National numbers of the country: a number is national when it has one rule's length and starts with one of its prefixes. */
  national_numbers: Array<{ prefixes: string[]; length: number }>;
}

/** True when `digits` (digits only) is a national number of the country. No regular expression from a pack is ever run. */
export function isNationalNumber(digits: string, phone: CountryPhone): boolean {
  return phone.national_numbers.some((r) => digits.length === r.length && r.prefixes.some((p) => digits.startsWith(p)));
}

/**
 * E.164 form of a typed phone, or null (ENGINES.md §3, vectors/phone.json; same rule as the mobile `toE164`):
 * spaces, dots and dashes removed; `+…` kept; `00…` becomes `+…` (never a national number); digits only that
 * form a national number of the given country get its calling code. The result must be E.164.
 */
export function phoneToE164(raw: string, phone?: CountryPhone | null): string | null {
  const s = raw.replace(/[\s.-]/g, '');
  let out: string | null = null;
  if (s.startsWith('+')) out = s;
  else if (s.startsWith('00')) out = `+${s.slice(2)}`;
  else if (phone && /^\d+$/.test(s) && isNationalNumber(s, phone)) out = `+${phone.calling_code}${s}`;
  return out !== null && E164.test(out) ? out : null;
}

/** phoneToE164, or the cleaned input unchanged for E164 to refuse (callers report the error). */
export function normalisePhone(raw: string, phone?: CountryPhone | null): string {
  return phoneToE164(raw, phone) ?? raw.replace(/[\s.-]/g, '');
}

/** Validation message for a phone that is not E.164 after normalisePhone (with the country's calling code if known). */
export function phoneFormatError(phone?: CountryPhone | null): string {
  return phone
    ? `format E.164 attendu (+${phone.calling_code}…) ou numéro national du pays`
    : 'format E.164 attendu (+ indicatif du pays) : aucun format national connu pour ce pays';
}

/** Masks a phone for display to third parties (k-anonymised views, exports). */
export function maskPhone(p: string): string {
  return p.length > 6 ? `${p.slice(0, 6)}••••${p.slice(-2)}` : '••••';
}

/**
 * E-mail address for logs and command output: first letter of the local part and of the domain, then the last label
 * ("serge@gmail.com" -> "s***@g***.com"). Anything that is not an address gives "***".
 */
export function maskEmail(e: string): string {
  const at = e.lastIndexOf('@');
  if (at < 1 || at === e.length - 1) return '***';
  const domain = e.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  const tld = dot > 0 && dot < domain.length - 1 ? domain.slice(dot) : '';
  return `${[...e][0]}***@${[...domain][0]}***${tld}`;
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
