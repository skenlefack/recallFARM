import { CountryPhone, isNationalNumber } from '../common/text';

/** Country phone rules of a pack, plus the example shown to users (mobile E02 hint). */
export interface PackPhone extends CountryPhone {
  national_example: string | null;
}

export interface PhoneIssue {
  path: string;
  message: string;
}

const MAX_RULES = 20;
const MAX_PREFIXES = 100;
const MIN_LENGTH = 4;
/** E.164: at most 15 digits, calling code included. */
const E164_MAX_DIGITS = 15;

const isDigits = (s: string): boolean => s.length > 0 && [...s].every((c) => c >= '0' && c <= '9');
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Problems of the `phone` block of a country pack (ENGINES.md §3, vectors/phone.json); empty when usable.
 * The block is declarative (prefixes and lengths): no regular expression from a pack is ever compiled or run,
 * so a pack cannot make phone checks slow (revue v6 M1). Same rules in apps/mobile/lib/core/params/country_phone.dart.
 */
export function phoneBlockErrors(block: unknown): PhoneIssue[] {
  if (block === undefined || block === null) return [{ path: 'phone', message: 'bloc phone absent' }];
  if (!isObject(block)) return [{ path: 'phone', message: 'objet attendu' }];
  const out: PhoneIssue[] = [];
  const cc = block.calling_code;
  const ccOk = typeof cc === 'string' && cc.length <= 3 && isDigits(cc) && cc[0] !== '0';
  if (!ccOk) out.push({ path: 'phone.calling_code', message: 'indicatif attendu : 1 à 3 chiffres sans 0 initial, sans + (ex. "237")' });
  if (block.national_pattern !== undefined) out.push({ path: 'phone.national_pattern', message: 'motif non pris en charge : décrire les numéros par national_numbers' });
  const rules = block.national_numbers;
  if (!Array.isArray(rules) || rules.length === 0 || rules.length > MAX_RULES) {
    out.push({ path: 'phone.national_numbers', message: `liste de 1 à ${MAX_RULES} règles { prefixes, length } attendue` });
    return out;
  }
  const maxLength = E164_MAX_DIGITS - (ccOk ? (cc as string).length : 1);
  rules.forEach((r, i) => {
    const rp = `phone.national_numbers[${i}]`;
    if (!isObject(r)) {
      out.push({ path: rp, message: 'objet { prefixes, length } attendu' });
      return;
    }
    const len = r.length;
    const lenOk = typeof len === 'number' && Number.isInteger(len) && len >= MIN_LENGTH && len <= maxLength;
    if (!lenOk) out.push({ path: `${rp}.length`, message: `longueur entière de ${MIN_LENGTH} à ${maxLength} chiffres attendue` });
    const prefixes = r.prefixes;
    if (!Array.isArray(prefixes) || prefixes.length === 0 || prefixes.length > MAX_PREFIXES) {
      out.push({ path: `${rp}.prefixes`, message: `liste de 1 à ${MAX_PREFIXES} préfixes attendue` });
      return;
    }
    prefixes.forEach((p, j) => {
      if (typeof p !== 'string' || !isDigits(p)) out.push({ path: `${rp}.prefixes[${j}]`, message: 'préfixe de chiffres attendu (ex. "6")' });
      else if (lenOk && p.length > (len as number)) out.push({ path: `${rp}.prefixes[${j}]`, message: 'préfixe plus long que le numéro' });
    });
  });
  if (out.length === 0 && typeof block.national_example === 'string') {
    const digits = block.national_example.replace(/\s/g, '');
    if (!isDigits(digits) || !isNationalNumber(digits, block as unknown as CountryPhone)) {
      out.push({ path: 'phone.national_example', message: 'exemple qui ne respecte pas national_numbers' });
    }
  }
  return out;
}

/**
 * The `phone` block of a country pack, checked; null when absent or unusable (callers then only accept E.164).
 * A wrong example does not make the block unusable: it is dropped (the studio reports it).
 */
export function countryPhoneOf(doc: { phone?: unknown }): PackPhone | null {
  const errors = phoneBlockErrors(doc.phone);
  if (errors.some((e) => e.path !== 'phone.national_example')) return null;
  const b = doc.phone as Record<string, unknown>;
  const national_numbers = (b.national_numbers as Array<{ prefixes: string[]; length: number }>).map((r) => ({ prefixes: [...r.prefixes], length: r.length }));
  const example = errors.length === 0 && typeof b.national_example === 'string' ? b.national_example : null;
  return { calling_code: b.calling_code as string, national_numbers, national_example: example };
}
