/**
 * Nettoyage des textes juridiques provisoires (docs/legal) AU BUILD (plugin Vite `rf-legal-clean`, vite.config.ts) : le JavaScript
 * public ne contient jamais l'en-tete interne, les balises [A VALIDER : ...] ni leurs notes, ni les renvois internes des titres.
 * Fonctions pures, sans import : utilisables par la configuration Vite, par l'application et par les tests.
 */
export type LegalLang = 'fr' | 'en';

export const PLACEHOLDER: Record<LegalLang, string> = { fr: '(à préciser)', en: '(to be specified)' };

/** Motifs qui ne doivent jamais figurer dans le JavaScript public (verifies au build par le plugin et par scripts/check-public-bundle.mjs). */
export const FORBIDDEN_IN_PUBLIC: RegExp[] = [
  /A VALIDER/,
  /PROJET/,
  /DRAFT\s*[—–-]+\s*to be/, // en-tete reel du texte anglais (« DRAFT — to be reviewed ... ») et ses variantes
  /\bDRAFT\b(?![-_])/, // le mot isole, sensible a la casse (decision de l'orchestrateur du 2026-12-08 : voir scripts/check-public-bundle.mjs)
  /\(\s*T-\d+/, // renvoi au registre des traitements
  /SEC-0\d/,
  /Q-SEC/,
  /Q-RET/,
  /Ne pas publier/,
  /Do not publish/,
  /Version propos/,
  /Proposed version/,
];

/** Remplace chaque balise [A VALIDER : ...] (parfois sur plusieurs lignes) par le texte neutre. Une balise jamais fermee leve une erreur. */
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
      if (j >= md.length) throw new Error(`Balise [A VALIDER non fermee a la position ${i} : ${md.slice(i, i + 60).replace(/\s+/g, ' ')}…`);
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
  if (title < 0 || rule < 0 || rule > 20) throw new Error('En-tete interne introuvable (titre puis filet --- dans les 20 premieres lignes) : le texte a change de forme.');
  return [...lines.slice(0, title + 1), '', ...lines.slice(rule + 1)].join('\n');
}

/** Retire du texte public (titres ET corps) les renvois internes au registre des traitements : « (T-01) », « (T-14, propose) », « (T-08, T-09) ». */
export function removeRecordRefs(md: string): string {
  return md
    .split('\n')
    .map((l) => (l.includes('(') ? l.replace(/\s*\(\s*T-\d+(?:\s*(?:,|and|et)\s*(?:T-\d+|proposed|proposé|propose))*\s*\)/gi, '') : l))
    .join('\n');
}

/** Texte public : en-tete retire, balises remplacees, renvois de titres retires. Echoue si un motif interdit subsiste. */
export function cleanLegalText(md: string, lang: LegalLang): string {
  const out = removeRecordRefs(replaceValidationTags(stripInternalHeader(md), lang));
  for (const re of FORBIDDEN_IN_PUBLIC) if (re.test(out)) throw new Error(`Texte juridique public : motif interne interdit apres nettoyage (${re}).`);
  return out;
}
