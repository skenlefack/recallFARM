import { CountryPhone } from '../common/text';

/** Country phone rules of a pack, plus the example shown to users (mobile E02 hint). */
export interface PackPhone extends CountryPhone {
  national_example: string | null;
}

const CALLING_CODE = /^[1-9]\d{0,2}$/;
const PATTERN_MAX_LENGTH = 64;

/**
 * Why a `phone.national_pattern` of a pack is refused, or null when it is usable (ENGINES.md §6).
 * Allowed: an anchored pattern `^…$` made of digits, `\d`, `[ ] - { } , ( ) | ?`, with `|` only inside
 * parentheses, so that it means the same in JavaScript and Dart and always matches a whole number.
 * Same rules in apps/mobile/lib/core/params/country_phone.dart (RG-PAR-02).
 */
export function nationalPatternError(pattern: string): string | null {
  if (pattern.length > PATTERN_MAX_LENGTH) return 'motif trop long';
  if (pattern.length < 2 || !pattern.startsWith('^') || !pattern.endsWith('$')) return 'motif non ancre (^…$)';
  const inner = pattern.slice(1, -1);
  const bare = inner.replace(/\\d/g, '');
  if (!/^[0-9[\]{}(),|?-]*$/.test(bare)) return 'caractere non autorise (chiffres, \\d, [ ] - { } , ( ) | ? seulement)';
  if (!/[0-9]|\\d/.test(inner)) return 'motif vide';
  let depth = 0;
  for (const ch of bare) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === '|' && depth === 0) return "alternative '|' hors parentheses";
    if (depth < 0) return 'parentheses desequilibrees';
  }
  if (depth !== 0) return 'parentheses desequilibrees';
  try {
    new RegExp(pattern);
  } catch (e) {
    return `motif invalide : ${(e as Error).message}`;
  }
  return null;
}

/**
 * The `phone` block of a country pack (`{ calling_code, national_pattern, national_example? }`), checked;
 * null when absent or unusable: callers then only accept E.164 numbers.
 */
export function countryPhoneOf(doc: { phone?: unknown }): PackPhone | null {
  const b = doc.phone;
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  const { calling_code, national_pattern, national_example } = b as Record<string, unknown>;
  if (typeof calling_code !== 'string' || !CALLING_CODE.test(calling_code)) return null;
  if (typeof national_pattern !== 'string' || nationalPatternError(national_pattern) !== null) return null;
  const national = new RegExp(national_pattern);
  const example = typeof national_example === 'string' && national.test(national_example.replace(/\s/g, '')) ? national_example : null;
  return { calling_code, national, national_example: example };
}
