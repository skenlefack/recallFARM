import { extendDict } from './i18n';

/** Textes d'habillage des pages juridiques (/conditions, /confidentialite) : fr par defaut, en par cles. */
const FR = {
  'legal.skip': 'Aller au contenu',
  'legal.banner': 'Version provisoire, en cours de relecture juridique',
  'legal.online': 'Mise en ligne le {date}.',
  'legal.toc': 'Sommaire',
  'legal.lang': 'Langue du texte',
  'legal.title.cgu': 'Conditions d’utilisation · RecallFarm',
  'legal.title.confidentialite': 'Confidentialité · RecallFarm',
} as const satisfies Record<string, string>;

const EN: Record<keyof typeof FR, string> = {
  'legal.skip': 'Skip to content',
  'legal.banner': 'Provisional version, under legal review',
  'legal.online': 'Published on {date}.',
  'legal.toc': 'Contents',
  'legal.lang': 'Language of the text',
  'legal.title.cgu': 'Terms of use · RecallFarm',
  'legal.title.confidentialite': 'Privacy · RecallFarm',
};

let loaded = false;
export function ensureLegalTexts(): void {
  if (loaded) return;
  loaded = true;
  extendDict('fr', FR);
  extendDict('en', EN);
}
