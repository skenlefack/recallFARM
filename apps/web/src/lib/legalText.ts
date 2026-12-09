/**
 * Textes juridiques provisoires (docs/legal) embarques au build (import ?raw de Vite, aucun appel API). Le plugin `rf-legal-clean`
 * (vite.config.ts) les nettoie AVANT qu'ils entrent dans le JavaScript : en-tete interne retire, balises [A VALIDER : ...] remplacees,
 * renvois internes des titres retires. Les fichiers de docs/legal restent la source et gardent leurs balises (README §6.2 bis).
 */
import cguEn from '../../../../docs/legal/cgu.en.md?raw';
import cguFr from '../../../../docs/legal/cgu.fr.md?raw';
import confEn from '../../../../docs/legal/confidentialite.en.md?raw';
import confFr from '../../../../docs/legal/confidentialite.fr.md?raw';
import type { LegalLang } from './legalClean';

export type { LegalLang } from './legalClean';
export type LegalKind = 'cgu' | 'confidentialite';

/** Date de mise en ligne de la version provisoire (a changer a la publication de la version validee). */
export const LEGAL_PUBLISHED_ON = '2026-12-08';

export const LEGAL_TEXTS: Record<LegalKind, Record<LegalLang, string>> = {
  cgu: { fr: cguFr, en: cguEn },
  confidentialite: { fr: confFr, en: confEn },
};

export function preparedLegalText(kind: LegalKind, lang: LegalLang): string {
  return LEGAL_TEXTS[kind][lang];
}
