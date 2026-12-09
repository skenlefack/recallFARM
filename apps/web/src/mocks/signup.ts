/**
 * Mock de l'inscription par mot de passe et lien e-mail, aligne sur docs/contracts/auth-mot-de-passe.openapi.json 0.2.0 et
 * inscription-essai.openapi.json 0.4.0 (VITE_MOCK=1 et tests uniquement ; jamais dans le bundle de production).
 * Declencheurs : numero se terminant par 9999 = SIGNUP-COUNTRY, 4290 = SIGNUP-RATE ; au clic du lien : numero 1111 = SIGNUP-PHONE-TAKEN,
 * 0000 = essai_deja_utilise, 8888 = essai_indisponible, adresse « pris@... » = SIGNUP-EMAIL-TAKEN.
 * Les demandes survivent au rechargement (sessionStorage) : le lien du message s'ouvre dans une nouvelle page.
 */
import { addDays, today } from './db';
import { DEMO_PASSWORD } from './demo';

type Ctx = { body: unknown; query?: URLSearchParams };
type On = (method: string, pattern: string, h: (ctx: Ctx, p: Record<string, string>) => unknown, auth?: boolean) => void;
type HttpErrorCtor = new (status: number, code: string, message: string, fields?: Record<string, string>, details?: Record<string, unknown>) => Error;

export const TRIAL_DAYS = 5;
/** Compte de demonstration sans aucune preuve (mode mock et tests) : mot de passe DEMO_PASSWORD. */
export const NO_PROOF_ACCOUNT = 'sans-preuve@exemple.cm';
const KEY = 'mock-signup-v2';

interface Pending {
  id: string;
  fingerprint: string;
  email: string;
  phone: string;
  password: string;
  name?: string;
  token: string | null;
  consumed: boolean;
  requestedAt: string;
  fails: number;
}
interface Store {
  pending: Pending[];
  accounts: { id: string; email: string; phone: string; password: string }[];
}

let memory: Store = { pending: [], accounts: [] };
function load(): Store {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Store) : memory;
  } catch {
    return memory;
  }
}
function save(s: Store): void {
  memory = s;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* stockage indisponible : la memoire du module suffit */
  }
}

/** Etat « inscription fermee » du mock : pose par les tests (setMockSignupOpen) ou, dans le navigateur, par sessionStorage `mock-signup-closed`. */
let mockClosed = false;
export function setMockSignupOpen(open: boolean): void {
  mockClosed = !open;
}
function isClosed(): boolean {
  try {
    return mockClosed || sessionStorage.getItem('mock-signup-closed') === '1';
  } catch {
    return mockClosed;
  }
}

export function resetSignup(): void {
  mockClosed = false;
  save({ pending: [], accounts: [] });
}

const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(43)), (b) => ABC[b % 64]).join('');

export const MOCK_COUNTRIES = [
  { country: 'CM', name: 'Cameroun', calling_code: '237', national_numbers: [{ prefixes: ['6', '2'], length: 9 }], national_example: '6 99 12 34 56', languages: ['fr', 'en'] },
  { country: 'SN', name: 'Sénégal', calling_code: '221', national_numbers: [{ prefixes: ['7'], length: 9 }], national_example: '77 123 45 67', languages: ['fr'] },
];

const LEGAL: Record<string, { title: string; summary: string; body: string }> = {
  cgu: { title: 'Conditions d’utilisation', summary: 'Vous gardez la main sur vos données ; l’essai est gratuit et sans engagement.', body: 'Article 1. Objet.\nCes conditions décrivent l’usage de RecallFarm.\n\nArticle 2. Vos données.\nElles vous appartiennent.' },
  confidentialite: { title: 'Politique de confidentialité', summary: 'Nous ne partageons rien sans votre accord.', body: 'Nous collectons votre numéro et votre adresse e-mail pour gérer votre compte.' },
};
export const MOCK_LEGAL_VERSION = '2026-12';

/** Connexion d'un compte cree par l'inscription (appelee par la route /auth/login du mock). null = pas un compte d'inscription. */
export function signupLogin(identifier: string, password: string): { status: 'ok'; id: string } | { status: 'bad' } | { status: 'unverified' } | null {
  const s = load();
  const id = identifier.toLowerCase();
  const acc = s.accounts.find((a) => a.email === id || a.phone === identifier);
  if (acc) return acc.password === password ? { status: 'ok', id: acc.id } : { status: 'bad' };
  // Compte de demonstration existant mais sans aucune preuve (ni adresse ni numero) : mot de passe juste -> 403 AUTH-EMAIL-UNVERIFIED.
  if (id === NO_PROOF_ACCOUNT) return password === DEMO_PASSWORD ? { status: 'unverified' } : { status: 'bad' };
  // Une demande en attente (lien non clique) n'a aucune ligne users : meme 401 qu'un compte inconnu (aucun oracle).
  return null;
}

/** Tests : liens vivants d'un identifiant (le contrat ne rend qu'un dev_link, le plus recent). */
export function liveLinks(identifier: string): string[] {
  const id = identifier.toLowerCase();
  return load()
    .pending.filter((x) => !x.consumed && x.token && (x.email === id || x.phone === id))
    .map((x) => `/compte/confirmer#t=${x.token}`);
}

const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export function registerSignupRoutes(on: On, HttpError: HttpErrorCtor): void {
  const err = (status: number, code: string, message: string, rule?: string, extra?: Record<string, unknown>, fields?: Record<string, string>) =>
    new HttpError(status, code, message, fields, rule ? { rule, ...extra } : extra);

  on('GET', '/countries', () => ({ data: MOCK_COUNTRIES, signup_open: !isClosed() }), false);

  on(
    'GET',
    '/legal/texts',
    ({ query }: Ctx) => {
      const type = query?.get('type') ?? '';
      const lang = query?.get('lang') === 'en' ? 'en' : 'fr';
      const t = LEGAL[type];
      if (!t) throw err(422, 'VALIDATION_ERROR', 'Type inconnu.', undefined, undefined, { type: 'cgu ou confidentialite' });
      return { type, version: MOCK_LEGAL_VERSION, lang, title: t.title, body: t.body, published_at: '2026-12-01T00:00:00.000Z', summary: t.summary };
    },
    false,
  );

  on(
    'POST',
    '/auth/register',
    ({ body }: Ctx) => {
      // inscription fermee : meme reponse quel que soit le corps, AVANT toute validation
      if (isClosed()) throw err(422, 'BUSINESS_RULE', 'L’inscription ouvre bientôt.', 'SIGNUP-CLOSED');
      const b = body as {
        id?: string;
        phone?: string;
        email?: string;
        password?: string;
        full_name?: string;
        consents?: { cgu_confidentialite?: { granted?: boolean; text_version?: string } };
      };
      const fields: Record<string, string> = {};
      if (!b?.id || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(b.id)) fields.id = 'UUID v4 attendu';
      if (!b?.phone || !/^\+[1-9][0-9]{7,14}$/.test(b.phone)) fields.phone = 'format E.164 attendu';
      if (!b?.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email)) fields.email = 'adresse invalide';
      if (b?.consents?.cgu_confidentialite?.granted !== true || b.consents.cgu_confidentialite.text_version !== MOCK_LEGAL_VERSION) fields.consents = 'CGU obligatoires, version connue';
      if (Object.keys(fields).length) throw err(422, 'VALIDATION_ERROR', 'Informations invalides.', undefined, undefined, fields);
      const pw = String(b.password ?? '');
      const n = [...pw.normalize('NFKC')].length;
      const email = (b.email as string).toLowerCase();
      const phone = b.phone as string;
      const reason = n < 8 ? 'too_short' : n > 128 ? 'too_long' : ['motdepasse', 'password', '12345678'].includes(pw.toLowerCase()) ? 'too_common' : pw === phone || pw.toLowerCase() === email ? 'contains_identifier' : null;
      if (reason) throw err(422, 'VALIDATION_ERROR', 'Mot de passe refusé.', 'AUTH-PASSWORD-POLICY', { reason }, { password: reason });
      if (phone.endsWith('9999')) throw err(422, 'VALIDATION_ERROR', 'Pays non servi.', 'SIGNUP-COUNTRY', undefined, { phone: 'pays non servi' });
      if (phone.endsWith('4290')) throw err(429, 'RATE_LIMITED', 'Trop de demandes.', 'SIGNUP-RATE', { retry_after_s: 120 });
      const s = load();
      const fingerprint = JSON.stringify({ ...b, id: undefined, password: undefined });
      const known = s.pending.find((p) => p.id === b.id);
      if (known && known.fingerprint !== fingerprint) throw err(409, 'CONFLICT', 'Même identifiant, autre corps.', 'SIGNUP-IDEMPOTENCY');
      let link: string | undefined;
      if (!known) {
        // un lien par demande : les autres demandes de la meme adresse gardent le leur (chaque lien exige le mot de passe de sa demande)
        const token = newToken();
        s.pending.push({ id: b.id as string, fingerprint, email, phone, password: pw, name: b.full_name, token, consumed: false, requestedAt: new Date().toISOString(), fails: 0 });
        link = `/compte/confirmer#t=${token}`;
        save(s);
      }
      return res(202, { id: b.id, status: 'lien_envoye', expires_in_s: 86400, retry_after_s: 30, ...(link ? { dev_link: link } : {}) });
    },
    false,
  );

  on(
    'POST',
    '/auth/email/resend',
    ({ body }: Ctx) => {
      const id = String((body as { identifier?: string })?.identifier ?? '').toLowerCase();
      if (!id) throw err(422, 'VALIDATION_ERROR', 'Identifiant requis.', undefined, undefined, { identifier: 'requis' });
      const s = load();
      const alive = s.pending.filter((x) => !x.consumed && (x.email === id || x.phone === id)).slice(-3);
      let link: string | undefined;
      // lien neuf pour CHAQUE demande vivante ; les anciens liens de ces demandes seulement sont revoques
      for (const p of alive) p.token = newToken();
      if (alive.length > 0) {
        link = `/compte/confirmer#t=${alive[alive.length - 1].token}`;
        save(s);
      }
      return res(202, { sent: true, retry_after_s: 30, ...(link ? { dev_link: link } : {}) });
    },
    false,
  );

  on(
    'POST',
    '/auth/email/verify',
    ({ body }: Ctx) => {
      const b = body as { token?: string; action?: string; password?: string };
      const token = String(b?.token ?? '');
      const action = b?.action;
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw err(422, 'VALIDATION_ERROR', 'Jeton invalide.', undefined, undefined, { token: 'format invalide' });
      if (action !== 'apercu' && action !== 'confirmer' && action !== 'refuser') throw err(422, 'VALIDATION_ERROR', 'Action requise.', undefined, undefined, { action: 'apercu, confirmer ou refuser' });
      if (action === 'confirmer' && typeof b.password !== 'string') throw err(422, 'VALIDATION_ERROR', 'Mot de passe requis.', undefined, undefined, { password: 'requis pour confirmer' });
      if (action !== 'confirmer' && b.password !== undefined) throw err(422, 'VALIDATION_ERROR', 'Mot de passe interdit.', undefined, undefined, { password: 'interdit' });
      const s = load();
      const p = s.pending.find((x) => x.token === token && !x.consumed);
      if (!p) throw err(422, 'BUSINESS_RULE', 'Ce lien n’est plus valable. Si vous avez déjà confirmé, connectez-vous. Sinon, demandez-en un nouveau.', 'AUTH-LINK-INVALID');
      if (action === 'apercu') {
        const last2 = p.phone.slice(-2);
        const cc = /^\+(?:1|7|2[0-9]{2}|[3-9][0-9]{1,2})/.exec(p.phone)?.[0] ?? '+0';
        return res(200, { purpose: 'inscription', phone_masked: `${cc} ••• ••• •${last2}`, name_initial: p.name ? p.name.trim().charAt(0).toUpperCase() : null, requested_at: p.requestedAt });
      }
      if (action === 'refuser') {
        p.consumed = true;
        p.token = null;
        save(s);
        return res(200, { status: 'demande_refusee', trial: null, trial_last_day: null });
      }
      if (b.password !== p.password) {
        p.fails += 1;
        const left = Math.max(0, 5 - p.fails);
        if (left === 0) p.token = null;
        save(s);
        throw err(403, 'FORBIDDEN', 'Ce n’est pas le mot de passe choisi à l’inscription.', 'AUTH-SIGNUP-PASSWORD', { attempts_left: left });
      }
      p.consumed = true;
      p.token = null;
      if (p.phone.endsWith('1111')) {
        save(s);
        throw err(409, 'CONFLICT', 'Numéro déjà inscrit.', 'SIGNUP-PHONE-TAKEN');
      }
      if (p.email.startsWith('pris@') || s.accounts.some((a) => a.email === p.email)) {
        save(s);
        throw err(409, 'CONFLICT', 'Adresse déjà prise.', 'SIGNUP-EMAIL-TAKEN');
      }
      s.accounts.push({ id: `signup-${p.id}`, email: p.email, phone: p.phone, password: p.password });
      save(s);
      const trial = p.phone.endsWith('0000') ? 'essai_deja_utilise' : p.phone.endsWith('8888') ? 'essai_indisponible' : 'essai_demarre';
      return res(200, { status: 'compte_cree', trial, trial_last_day: trial === 'essai_demarre' ? addDays(today(), TRIAL_DAYS) : null });
    },
    false,
  );
}
