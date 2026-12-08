/**
 * BE-08 (EF-CON-01, Q-WEB-INS-02) : textes legaux versionnes servis par `GET /v1/legal/texts`. `version` est la valeur a envoyer en
 * `text_version` des consentements ; une version inconnue a l'inscription rend 422 `fields.consents`.
 *
 * Les textes sont des DONNEES versionnees : une nouvelle version (ex. mention de majorite, Q-SEC01-04) s'ajoute en tete de la liste d'un
 * type, sans toucher a la logique. Ils ne contiennent ni pays ni espece. Textes de travail a faire valider (docs/plan/questions.md Q-BE08-01).
 */
export const LEGAL_TYPES = ['cgu', 'confidentialite'] as const;
export type LegalType = (typeof LEGAL_TYPES)[number];
export const LEGAL_LANGS = ['fr', 'en'] as const;
export type LegalLang = (typeof LEGAL_LANGS)[number];

/** `brouillon` : texte de travail, non valide par le PO / un juriste ; en production l'inscription du site est refusee tant que le texte en vigueur est un brouillon (E-3). */
export type LegalStatus = 'brouillon' | 'valide';

export interface LegalTextRecord {
  type: LegalType;
  status: LegalStatus;
  lang: LegalLang;
  /** Valeur de `text_version` (celle de l'application mobile pour la version d'octobre 2026). */
  version: string;
  title: string;
  summary: string;
  body: string;
  /** ISO 8601 UTC. */
  published_at: string;
}

export interface LegalTextView {
  type: LegalType;
  version: string;
  lang: LegalLang;
  title: string;
  body: string;
  published_at: string;
  summary: string;
}

/** Du plus recent au plus ancien, par type et par langue. */
export const LEGAL_TEXTS: readonly LegalTextRecord[] = [
  {
    type: 'cgu',
    status: 'brouillon',
    lang: 'fr',
    version: 'cgu-2026-10',
    title: "Conditions d'utilisation",
    summary: "J'accepte les conditions d'utilisation de RecallFarm.",
    body:
      "# Conditions d'utilisation\n\nRecallFarm vous aide à suivre votre élevage et vos rappels de santé. Vous restez responsable des décisions prises dans votre élevage.\n\n" +
      "Vos données d'élevage vous appartiennent. Vous pouvez les exporter et supprimer votre compte à tout moment.\n",
    published_at: '2026-10-01T00:00:00.000Z',
  },
  {
    type: 'cgu',
    status: 'brouillon',
    lang: 'en',
    version: 'cgu-2026-10',
    title: 'Terms of use',
    summary: 'I accept the RecallFarm terms of use.',
    body:
      '# Terms of use\n\nRecallFarm helps you follow your livestock and your health reminders. You remain responsible for the decisions made on your farm.\n\n' +
      'Your farm data belongs to you. You can export it and delete your account at any time.\n',
    published_at: '2026-10-01T00:00:00.000Z',
  },
  {
    type: 'confidentialite',
    status: 'brouillon',
    lang: 'fr',
    version: 'confidentialite-2026-10',
    title: 'Politique de confidentialité',
    summary: "J'ai lu la politique de confidentialité.",
    body:
      "# Politique de confidentialité\n\nNous gardons votre numéro, votre adresse e-mail et les données de votre élevage pour faire fonctionner votre compte et vos rappels.\n\n" +
      "Aucun partage sans votre accord. Les statistiques de surveillance sont toujours regroupées. Vous pouvez retirer un consentement à tout moment.\n",
    published_at: '2026-10-01T00:00:00.000Z',
  },
  {
    type: 'confidentialite',
    status: 'brouillon',
    lang: 'en',
    version: 'confidentialite-2026-10',
    title: 'Privacy policy',
    summary: 'I have read the privacy policy.',
    body:
      '# Privacy policy\n\nWe keep your number, your e-mail address and your farm data to run your account and your reminders.\n\n' +
      'Nothing is shared without your agreement. Surveillance statistics are always grouped. You can withdraw a consent at any time.\n',
    published_at: '2026-10-01T00:00:00.000Z',
  },
];

/** Texte en vigueur (le premier de la liste pour ce type et cette langue), ou null. */
export function currentLegalText(type: string, lang: string, texts: readonly LegalTextRecord[] = LEGAL_TEXTS): LegalTextView | null {
  const found = texts.find((t) => t.type === type && t.lang === lang);
  if (!found) return null;
  return { type: found.type, version: found.version, lang: found.lang, title: found.title, body: found.body, published_at: found.published_at, summary: found.summary };
}

/** Versions EN VIGUEUR (le premier texte de chaque type et langue) : toute autre `text_version`, y compris une version historique, est refusee a l'inscription. */
export function knownTextVersions(texts: readonly LegalTextRecord[] = LEGAL_TEXTS): ReadonlySet<string> {
  const current = new Set<string>();
  for (const type of LEGAL_TYPES) for (const lang of LEGAL_LANGS) {
    const t = texts.find((x) => x.type === type && x.lang === lang);
    if (t) current.add(t.version);
  }
  return current;
}

/**
 * Texte auquel renvoie chaque case de consentement du formulaire d'inscription (revue A3) : la case CGU porte la version des CGU, les cases de
 * messages et de surveillance celle de la politique de confidentialite (ce que le site envoie, apps/web Signup.tsx). Une version d'un autre texte
 * est refusee (422). La case `cgu_confidentialite` ne porte qu'UNE version (contrat RequiredConsentDto) : celle des CGU ; la version de la politique
 * acceptee avec elle n'est pas enregistree (question Q-A3-01 a l'architecte).
 */
export const CONSENT_TEXT_TYPE = {
  cgu_confidentialite: 'cgu',
  messages_sms: 'confidentialite',
  messages_whatsapp: 'confidentialite',
  surveillance_agregats: 'confidentialite',
} as const satisfies Record<string, LegalType>;

/** Versions EN VIGUEUR d'un type de texte (toutes langues). */
export function currentVersionsOf(type: LegalType, texts: readonly LegalTextRecord[] = LEGAL_TEXTS): ReadonlySet<string> {
  const out = new Set<string>();
  for (const lang of LEGAL_LANGS) {
    const t = texts.find((x) => x.type === type && x.lang === lang);
    if (t) out.add(t.version);
  }
  return out;
}

/** Vrai quand le texte en vigueur de chaque type (dans chaque langue) est valide : sinon l'inscription ne s'ouvre pas en production. */
export function legalTextsValidated(texts: readonly LegalTextRecord[] = LEGAL_TEXTS): boolean {
  return LEGAL_TYPES.every((type) => LEGAL_LANGS.every((lang) => texts.find((t) => t.type === type && t.lang === lang)?.status === 'valide'));
}

/**
 * Inscription ouverte (Q-WEB-MDP-12) : hors production toujours ; en production, textes legaux valides ET SIGNUP_CUTOVER_AT posee et passee.
 * Une seule fonction pour `POST /v1/auth/register` (422 SIGNUP-CLOSED) et `signup_open` de `GET /v1/countries`.
 */
export function isSignupOpen(opts: { production: boolean; cutoverAt: Date | null; now?: Date; texts?: readonly LegalTextRecord[] }): boolean {
  if (!opts.production) return true;
  const now = opts.now ?? new Date();
  return legalTextsValidated(opts.texts ?? LEGAL_TEXTS) && opts.cutoverAt !== null && opts.cutoverAt.getTime() <= now.getTime();
}
