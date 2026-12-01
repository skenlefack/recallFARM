import { addDays } from '../common/dates';
import { entityValidity } from '../params/engine/validity';
import type { ValidityRule } from '../params/engine/entities';

/** `120093000418271` -> `120 ••• ••• 271` (twin of `maskChip` in apps/mobile/lib/features/health/certificate_pdf.dart). */
export function maskChip(chip: string | null | undefined): string | null {
  if (!chip) return null;
  return chip.length < 6 ? chip : `${chip.slice(0, 3)} ••• ••• ${chip.slice(-3)}`;
}

/** `Awa Nkoa Mballa` -> `A. N. M.` : a full name never leaves in a document shared with a third party (GOV-06, T-35, Q-CERT-01). */
export function ownerInitials(fullName: string | null | undefined): string {
  return (fullName ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => `${String.fromCodePoint(p.codePointAt(0) as number).toUpperCase()}.`)
    .join(' ');
}

/** Accent folding table SHARED with the app (`_kFold` in certificate_pdf.dart): the same letters on both sides (cases in both tests). */
const FOLD: Record<string, string> = {
  'i̇': 'i',
  'ß': 'ss',
  'à': 'a',
  'á': 'a',
  'â': 'a',
  'ã': 'a',
  'ä': 'a',
  'å': 'a',
  'æ': 'ae',
  'ç': 'c',
  'è': 'e',
  'é': 'e',
  'ê': 'e',
  'ë': 'e',
  'ì': 'i',
  'í': 'i',
  'î': 'i',
  'ï': 'i',
  'ð': 'd',
  'ñ': 'n',
  'ò': 'o',
  'ó': 'o',
  'ô': 'o',
  'õ': 'o',
  'ö': 'o',
  'ø': 'o',
  'ù': 'u',
  'ú': 'u',
  'û': 'u',
  'ü': 'u',
  'ý': 'y',
  'þ': 'th',
  'ÿ': 'y',
  'ā': 'a',
  'ă': 'a',
  'ą': 'a',
  'ć': 'c',
  'ĉ': 'c',
  'ċ': 'c',
  'č': 'c',
  'ď': 'd',
  'đ': 'd',
  'ē': 'e',
  'ĕ': 'e',
  'ė': 'e',
  'ę': 'e',
  'ě': 'e',
  'ĝ': 'g',
  'ğ': 'g',
  'ġ': 'g',
  'ģ': 'g',
  'ĥ': 'h',
  'ħ': 'h',
  'ĩ': 'i',
  'ī': 'i',
  'ĭ': 'i',
  'į': 'i',
  'ı': 'i',
  'ĵ': 'j',
  'ķ': 'k',
  'ĺ': 'l',
  'ļ': 'l',
  'ľ': 'l',
  'ł': 'l',
  'ń': 'n',
  'ņ': 'n',
  'ň': 'n',
  'ō': 'o',
  'ŏ': 'o',
  'ő': 'o',
  'œ': 'oe',
  'ŕ': 'r',
  'ŗ': 'r',
  'ř': 'r',
  'ś': 's',
  'ŝ': 's',
  'ş': 's',
  'š': 's',
  'ţ': 't',
  'ť': 't',
  'ŧ': 't',
  'ũ': 'u',
  'ū': 'u',
  'ŭ': 'u',
  'ů': 'u',
  'ű': 'u',
  'ų': 'u',
  'ŵ': 'w',
  'ŷ': 'y',
  'ź': 'z',
  'ż': 'z',
  'ž': 'z',
  'ơ': 'o',
  'ư': 'u',
  'ǎ': 'a',
  'ǐ': 'i',
  'ǒ': 'o',
  'ǔ': 'u',
  'ǖ': 'u',
  'ǘ': 'u',
  'ǚ': 'u',
  'ǜ': 'u',
  'ǟ': 'a',
  'ǡ': 'a',
  'ǧ': 'g',
  'ǩ': 'k',
  'ǫ': 'o',
  'ǭ': 'o',
  'ǰ': 'j',
  'ǵ': 'g',
  'ǹ': 'n',
  'ǻ': 'a',
  'ȁ': 'a',
  'ȃ': 'a',
  'ȅ': 'e',
  'ȇ': 'e',
  'ȉ': 'i',
  'ȋ': 'i',
  'ȍ': 'o',
  'ȏ': 'o',
  'ȑ': 'r',
  'ȓ': 'r',
  'ȕ': 'u',
  'ȗ': 'u',
  'ș': 's',
  'ț': 't',
  'ȟ': 'h',
  'ȧ': 'a',
  'ȩ': 'e',
  'ȫ': 'o',
  'ȭ': 'o',
  'ȯ': 'o',
  'ȱ': 'o',
  'ȳ': 'y',
  'ḁ': 'a',
  'ḃ': 'b',
  'ḅ': 'b',
  'ḇ': 'b',
  'ḉ': 'c',
  'ḋ': 'd',
  'ḍ': 'd',
  'ḏ': 'd',
  'ḑ': 'd',
  'ḓ': 'd',
  'ḕ': 'e',
  'ḗ': 'e',
  'ḙ': 'e',
  'ḛ': 'e',
  'ḝ': 'e',
  'ḟ': 'f',
  'ḡ': 'g',
  'ḣ': 'h',
  'ḥ': 'h',
  'ḧ': 'h',
  'ḩ': 'h',
  'ḫ': 'h',
  'ḭ': 'i',
  'ḯ': 'i',
  'ḱ': 'k',
  'ḳ': 'k',
  'ḵ': 'k',
  'ḷ': 'l',
  'ḹ': 'l',
  'ḻ': 'l',
  'ḽ': 'l',
  'ḿ': 'm',
  'ṁ': 'm',
  'ṃ': 'm',
  'ṅ': 'n',
  'ṇ': 'n',
  'ṉ': 'n',
  'ṋ': 'n',
  'ṍ': 'o',
  'ṏ': 'o',
  'ṑ': 'o',
  'ṓ': 'o',
  'ṕ': 'p',
  'ṗ': 'p',
  'ṙ': 'r',
  'ṛ': 'r',
  'ṝ': 'r',
  'ṟ': 'r',
  'ṡ': 's',
  'ṣ': 's',
  'ṥ': 's',
  'ṧ': 's',
  'ṩ': 's',
  'ṫ': 't',
  'ṭ': 't',
  'ṯ': 't',
  'ṱ': 't',
  'ṳ': 'u',
  'ṵ': 'u',
  'ṷ': 'u',
  'ṹ': 'u',
  'ṻ': 'u',
  'ṽ': 'v',
  'ṿ': 'v',
  'ẁ': 'w',
  'ẃ': 'w',
  'ẅ': 'w',
  'ẇ': 'w',
  'ẉ': 'w',
  'ẋ': 'x',
  'ẍ': 'x',
  'ẏ': 'y',
  'ẑ': 'z',
  'ẓ': 'z',
  'ẕ': 'z',
  'ẖ': 'h',
  'ẗ': 't',
  'ẘ': 'w',
  'ẙ': 'y',
  'ạ': 'a',
  'ả': 'a',
  'ấ': 'a',
  'ầ': 'a',
  'ẩ': 'a',
  'ẫ': 'a',
  'ậ': 'a',
  'ắ': 'a',
  'ằ': 'a',
  'ẳ': 'a',
  'ẵ': 'a',
  'ặ': 'a',
  'ẹ': 'e',
  'ẻ': 'e',
  'ẽ': 'e',
  'ế': 'e',
  'ề': 'e',
  'ể': 'e',
  'ễ': 'e',
  'ệ': 'e',
  'ỉ': 'i',
  'ị': 'i',
  'ọ': 'o',
  'ỏ': 'o',
  'ố': 'o',
  'ồ': 'o',
  'ổ': 'o',
  'ỗ': 'o',
  'ộ': 'o',
  'ớ': 'o',
  'ờ': 'o',
  'ở': 'o',
  'ỡ': 'o',
  'ợ': 'o',
  'ụ': 'u',
  'ủ': 'u',
  'ứ': 'u',
  'ừ': 'u',
  'ử': 'u',
  'ữ': 'u',
  'ự': 'u',
  'ỳ': 'y',
  'ỵ': 'y',
  'ỷ': 'y',
  'ỹ': 'y',
};
const plain = (s: string): string => [...s.toLowerCase()].map((c) => FOLD[c] ?? c).join('');

/**
 * performed_by is free text: every WORD of the owner's name (3 letters or more, accents and case ignored) is reduced to its
 * initial ("Mme Nkoa" -> "Mme N.", "Awa Nkoa" -> "A. N."); other words ("Dr Ba") are left alone (twin of maskNameWords in the app).
 */
export function maskNameWords(text: string | null | undefined, fullName: string | null | undefined): string {
  const words = new Set((fullName ?? '').split(/[^\p{L}]+/u).filter((w) => w.length >= 3).map(plain));
  return (text ?? '').replace(/\p{L}+/gu, (w) => (words.has(plain(w)) ? `${String.fromCodePoint(w.codePointAt(0) as number).toUpperCase()}.` : w));
}

interface ProtoLike {
  species?: unknown;
  recurring?: unknown;
}

/**
 * Validity of an act (EF-VAC-06), from the packs only, never a hard-coded duration:
 *  1. the entity's `validity_rule` when it targets the act's disease: `entityValidity` (ENGINES.md §5, twin of the Dart rule),
 *     first matching protocol, else `default_every_days`;
 *  2. else the first recurring protocol of the species for this disease;
 *  3. else the `next_due` recorded on the act; else null (no validity claimed).
 */
export function certificateValidUntil(
  ev: { disease: string | null; event_date: string; next_due?: string | null },
  entity: { species: string; validity_rule?: ValidityRule } | null,
  protocols: ProtoLike[],
): string | null {
  if (ev.disease && entity?.validity_rule?.disease === ev.disease) {
    const v = entityValidity(entity, protocols, [{ disease: ev.disease, event_date: ev.event_date }], ev.event_date);
    if (v?.valid_until) return v.valid_until;
  }
  for (const p of protocols) {
    const r = p.recurring as { disease?: unknown; every_days?: unknown } | undefined;
    if (ev.disease && r && r.disease === ev.disease && Number.isInteger(r.every_days) && (r.every_days as number) > 0) {
      return addDays(ev.event_date, r.every_days as number);
    }
  }
  return ev.next_due ?? null;
}

/**
 * The visible lines of the certificate (label, value): the single source drawn by `renderPdf` AND asserted by the tests
 * (pdfkit writes text as hexadecimal glyphs, so the PDF bytes cannot be searched). No phone, no full name, masked chip.
 */
export function certificateLines(input: {
  animal_name: string;
  species: string;
  chip_number?: string | null;
  disease_label: string;
  event_date: string;
  valid_until: string | null;
  product?: string | null;
  product_batch_no?: string | null;
  performed_by?: string | null;
  owner_full_name?: string | null;
  expired?: boolean;
}): Array<[string, string]> {
  const owner = ownerInitials(input.owner_full_name);
  // performed_by is free text: an owner who vaccinates alone often types their name there (revue m2, m-B).
  const by = maskNameWords(input.performed_by, input.owner_full_name);
  return [
    ['Sujet', input.animal_name],
    ['Espèce', input.species],
    ...(input.chip_number ? ([['Puce', maskChip(input.chip_number) as string]] as Array<[string, string]>) : []),
    ...(owner ? ([['Propriétaire', owner]] as Array<[string, string]>) : []),
    ['Maladie', input.disease_label],
    ['Date de l’acte', input.event_date],
    ['Produit / lot', [input.product, input.product_batch_no].filter(Boolean).join(' · ') || '—'],
    ['Réalisé par', by || '—'],
    ['Valide jusqu’au', input.valid_until ? `${input.valid_until}${input.expired ? ' (expiré)' : ''}` : '—'],
  ];
}
