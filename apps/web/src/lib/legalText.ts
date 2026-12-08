/**
 * Textes juridiques provisoires (docs/legal) embarques au build (import ?raw de Vite, aucun appel API). Les fichiers restent la
 * source : les balises [A VALIDER : ...] n'y sont pas retirees, elles sont remplacees a l'affichage (decision du PO, README §6.2 bis).
 */
import cguEn from '../../../../docs/legal/cgu.en.md?raw';
import cguFr from '../../../../docs/legal/cgu.fr.md?raw';
import confEn from '../../../../docs/legal/confidentialite.en.md?raw';
import confFr from '../../../../docs/legal/confidentialite.fr.md?raw';

export type LegalKind = 'cgu' | 'confidentialite';
export type LegalLang = 'fr' | 'en';

/** Date de mise en ligne de la version provisoire (a changer a la publication de la version validee). */
export const LEGAL_PUBLISHED_ON = '2026-12-08';

export const LEGAL_SOURCES: Record<LegalKind, Record<LegalLang, string>> = {
  cgu: { fr: cguFr, en: cguEn },
  confidentialite: { fr: confFr, en: confEn },
};

export const PLACEHOLDER: Record<LegalLang, string> = { fr: '(à préciser)', en: '(to be specified)' };

/** Remplace chaque balise [A VALIDER : ...] (parfois sur plusieurs lignes) par le texte neutre de la langue. */
export function replaceValidationTags(md: string, lang: LegalLang): string {
  let out = '';
  let i = 0;
  while (i < md.length) {
    if (md.startsWith('[A VALIDER', i)) {
      let depth = 0;
      let j = i;
      for (; j < md.length; j++) {
        if (md[j] === '[') depth++;
        else if (md[j] === ']' && --depth === 0) break;
      }
      out += PLACEHOLDER[lang];
      i = j + 1;
    } else out += md[i++];
  }
  return out;
}

/** Retire l'en-tete interne (lignes « PROJET ... » et « Version proposee ... » entre le titre et le premier filet ---). */
export function stripInternalHeader(md: string): string {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const title = lines.findIndex((l) => /^#\s/.test(l));
  const rule = lines.findIndex((l, n) => n > title && /^---+\s*$/.test(l));
  if (title < 0 || rule < 0 || rule > 20) return lines.join('\n');
  return [...lines.slice(0, title + 1), '', ...lines.slice(rule + 1)].join('\n');
}

export function preparedLegalText(kind: LegalKind, lang: LegalLang): string {
  return replaceValidationTags(stripInternalHeader(LEGAL_SOURCES[kind][lang]), lang);
}
