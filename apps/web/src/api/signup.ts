/**
 * Inscription du site par mot de passe et lien e-mail (D-13, ADR-020) : contrats
 * docs/contracts/auth-mot-de-passe.openapi.json 0.2.0 et inscription-essai.openapi.json 0.4.0.
 * Aucune de ces requetes n'est authentifiee et aucune n'envoie X-RF-Replay (reserve a la file du mobile).
 * Les jetons de la connexion restent en MEMOIRE (variable de module) : jamais localStorage ni sessionStorage (revue m-10).
 */
import { http } from './client';

export interface ConsentChoice {
  granted: boolean;
  text_version: string;
}

export interface RegisterConsents {
  cgu_confidentialite: { granted: true; text_version: string };
  messages_sms?: ConsentChoice;
  messages_whatsapp?: ConsentChoice;
  surveillance_agregats?: ConsentChoice;
}

export interface RegisterRequest {
  /** UUID v4 cree par le client, reutilise pour toute relance reseau ; nouveau des qu'un champ change. */
  id: string;
  /** E.164, compose depuis l'indicatif du pays choisi. */
  phone: string;
  email: string;
  password: string;
  full_name?: string;
  locale?: 'fr' | 'en';
  consents: RegisterConsents;
}

export interface RegisterAccepted {
  id: string;
  status: 'lien_envoye';
  expires_in_s: number;
  retry_after_s: number;
  /** Hors production seulement. */
  dev_link?: string;
}

/** Apercu d'un lien (action `apercu`, sans consommation) : de quoi reconnaitre sa propre demande. */
export interface LinkPreview {
  purpose: 'inscription' | 'changement_adresse';
  /** Indicatif, points, deux derniers chiffres. */
  phone_masked: string;
  name_initial: string | null;
  /** Date-heure UTC de la demande. */
  requested_at: string;
}

export interface EmailVerified {
  status: 'compte_cree' | 'adresse_confirmee' | 'demande_refusee';
  trial: 'essai_demarre' | 'essai_deja_utilise' | 'essai_indisponible' | null;
  /** YYYY-MM-DD, fuseau du pays : dernier jour inclus de l'essai (null hors essai_demarre). */
  trial_last_day: string | null;
}

export interface LinkSent {
  sent: true;
  retry_after_s: number;
  dev_link?: string;
}

export interface Country {
  country: string;
  name: string;
  /** Sans le « + ». */
  calling_code: string;
  national_numbers: { prefixes?: string[]; length: number }[];
  national_example?: string;
  languages: string[];
}

/** GET /v1/countries : `signup_open` = false quand l'inscription est fermee (Q-WEB-MDP-12) ; le serveur decide a l'envoi (SIGNUP-CLOSED). */
export interface CountriesResponse {
  data: Country[];
  signup_open: boolean;
}

export interface LegalText {
  type: 'cgu' | 'confidentialite';
  version: string;
  lang: 'fr' | 'en';
  title: string;
  body: string;
  published_at: string;
  summary?: string;
}

export interface SessionTokens {
  access_token: string;
  refresh_token: string;
  token_type: 'Bearer';
  expires_in: number;
  user: { id: string } & Record<string, unknown>;
}

const noAuth = { auth: false } as const;

export const signupApi = {
  countries: () => http.get<CountriesResponse>('/countries', undefined, noAuth),
  legalText: (type: LegalText['type'], lang: 'fr' | 'en') => http.get<LegalText>('/legal/texts', { type, lang }, noAuth),
  register: (b: RegisterRequest) => http.post<RegisterAccepted>('/auth/register', b, noAuth),
  /** Jamais de confirmation sans clic : l'apercu ne consomme pas le lien, confirmer exige le mot de passe choisi, refuser ne cree rien. */
  previewLink: (token: string) => http.post<LinkPreview>('/auth/email/verify', { token, action: 'apercu' }, noAuth),
  confirmLink: (token: string, password: string) => http.post<EmailVerified>('/auth/email/verify', { token, action: 'confirmer', password }, noAuth),
  refuseLink: (token: string) => http.post<EmailVerified>('/auth/email/verify', { token, action: 'refuser' }, noAuth),
  resend: (identifier: string) => http.post<LinkSent>('/auth/email/resend', { identifier }, noAuth),
  /** Revoque le jeton de rafraichissement cote serveur (tache de fond a la deconnexion). */
  logout: (refreshToken: string) => http.post<unknown>('/auth/logout', { refresh_token: refreshToken }, noAuth),
  login: (identifier: string, password: string) => http.post<SessionTokens>('/auth/login', { identifier, password }, noAuth),
};

/**
 * Jetons de la connexion du site : variable de module, jamais ecrite dans un stockage du navigateur ; perdus au rechargement.
 * (L'espace eleveur web et son stockage de session relevent de P1.5, ADR-019.) La console /admin a sa propre session.
 */
let memoryTokens: { access: string; refresh: string } | null = null;
export const memorySession = {
  set(access: string, refresh: string): void {
    memoryTokens = { access, refresh };
  },
  get access(): string | null {
    return memoryTokens?.access ?? null;
  },
  get refresh(): string | null {
    return memoryTokens?.refresh ?? null;
  },
  get active(): boolean {
    return memoryTokens !== null;
  },
  clear(): void {
    memoryTokens = null;
  },
};

/** UUID v4 : crypto.randomUUID s'il existe (contexte securise), sinon getRandomValues. */
export function newUuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Compose le numero E.164 : « + », indicatif du pays, chiffres nationaux. Rend null si la forme ne correspond pas au pack. */
export function composePhone(country: Country, national: string): string | null {
  let d = national.replace(/[\s.()-]/g, '');
  if (d.startsWith('+' + country.calling_code)) d = d.slice(country.calling_code.length + 1);
  if (!/^\d+$/.test(d)) return null;
  const shapes = country.national_numbers;
  if (shapes.length > 0 && !shapes.some((s) => d.length === s.length && (!s.prefixes?.length || s.prefixes.some((p) => d.startsWith(p))))) return null;
  const full = `+${country.calling_code}${d}`;
  return /^\+[1-9][0-9]{7,14}$/.test(full) ? full : null;
}
