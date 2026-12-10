/**
 * Contrat web / fragments docs/contracts/auth-mot-de-passe.openapi.json 0.4.2 et inscription-essai.openapi.json 0.5.4 :
 * le corps envoye par le web et les reponses du mock respectent les schemas des fragments (le mock est la seule source de
 * reponses tant que BE-MDP-07 n'est pas integre), et chaque regle d'erreur du contrat a un message lisible.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mockTransport } from '../mocks/server';
import { MOCK_LEGAL_VERSION, NO_PROOF_ACCOUNT, liveLinks, resetSignup, setMockSignupOpen } from '../mocks/signup';
import { buildBody, signupErrorText, type SignupForm } from '../pages/public/Signup';
import { checkShape, type Json } from '../test/schemaCheck';
import { ApiError, setTransport } from './client';
import { composePhone, newUuid, signupApi } from './signup';

type Doc = Json & {
  info: { version: string };
  paths: Record<string, Record<string, { responses: Record<string, { content?: { 'application/json': { schema: Json } } }> }>>;
  components: { schemas: Record<string, Json> };
};
const read = (f: string) => JSON.parse(readFileSync(resolve(process.cwd(), '..', '..', 'docs/contracts', f), 'utf8')) as Doc;
const auth = read('auth-mot-de-passe.openapi.json');
const essai = read('inscription-essai.openapi.json');
const respSchema = (d: Doc, path: string, method: string, status: string) => d.paths[path][method].responses[status].content!['application/json'].schema;

const form: SignupForm = { country: 'CM', phone: '699123456', name: 'Awa', email: 'Awa@Exemple.cm', password: 'une phrase facile', cgu: true, sms: true, whatsapp: false, surveillance: false };
const versions = { cgu: MOCK_LEGAL_VERSION, confidentialite: MOCK_LEGAL_VERSION };

afterEach(() => {
  setTransport(null);
  resetSignup();
});

describe('versions des fragments', () => {
  it('auth-mot-de-passe 0.4.2 et inscription-essai 0.5.5', () => {
    expect(auth.info.version).toBe('0.4.2');
    expect(essai.info.version).toBe('0.5.5');
  });
});

describe('corps envoyes', () => {
  it('POST /auth/register respecte RegisterDto (UUID v4, E.164, consentements, adresse en minuscules)', () => {
    const body = buildBody(newUuid(), form, '+237699123456', versions, 'fr');
    expect(checkShape(auth, auth.components.schemas.RegisterDto, body)).toEqual([]);
    expect(body.email).toBe('awa@exemple.cm');
    // cases non cochees : granted:false (jamais lues comme un retrait)
    expect(body.consents.messages_whatsapp).toEqual({ granted: false, text_version: MOCK_LEGAL_VERSION });
  });

  it('sans nom : full_name absent (minLength 1 du contrat)', () => {
    const body = buildBody(newUuid(), { ...form, name: '  ' }, '+237699123456', versions, 'fr');
    expect('full_name' in body).toBe(false);
    expect(checkShape(auth, auth.components.schemas.RegisterDto, body)).toEqual([]);
  });

  it('le numero est compose depuis le pays du pack (indicatif, longueurs, prefixes)', () => {
    const cm = { country: 'CM', name: 'Cameroun', calling_code: '237', national_numbers: [{ prefixes: ['6'], length: 9 }], languages: ['fr'] };
    expect(composePhone(cm, '6 99 12 34 56')).toBe('+237699123456');
    expect(composePhone(cm, '+237 699 123 456')).toBe('+237699123456');
    expect(composePhone(cm, '799123456')).toBeNull();
    expect(composePhone(cm, '69912345')).toBeNull();
    expect(composePhone(cm, 'abc')).toBeNull();
    expect(composePhone({ ...cm, national_numbers: [] }, '123456789')).toBe('+237123456789');
  });
});

describe('reponses du mock', () => {
  it('register 202, email/resend 202, email/verify 200 respectent les schemas', async () => {
    setTransport(mockTransport);
    const id = newUuid();
    const a = await signupApi.register(buildBody(id, form, '+237699123456', versions, 'fr'));
    expect(checkShape(auth, respSchema(auth, '/v1/auth/register', 'post', '202'), a)).toEqual([]);
    const r = await signupApi.resend('awa@exemple.cm');
    expect(checkShape(auth, respSchema(auth, '/v1/auth/email/resend', 'post', '202'), r)).toEqual([]);
    const token = r.dev_link!.split('#t=')[1];
    const pv = await signupApi.previewLink(token);
    expect(checkShape(auth, auth.components.schemas.LinkPreviewView, pv)).toEqual([]);
    expect(pv.phone_masked).toBe('+237 ••• ••• •56');
    // l'apercu ne consomme pas le lien : une seconde lecture reussit encore
    await signupApi.previewLink(token);
    await expect(signupApi.confirmLink(token, 'mauvais mot de passe')).rejects.toMatchObject({ status: 403, details: { rule: 'AUTH-SIGNUP-PASSWORD', attempts_left: 4 } });
    const v = await signupApi.confirmLink(token, 'une phrase facile');
    expect(checkShape(auth, respSchema(auth, '/v1/auth/email/verify', 'post', '200'), v)).toEqual([]);
    expect(v.status).toBe('compte_cree');
    expect(v.trial).toBe('essai_demarre');
    expect(v.trial_last_day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // le jeton est a usage unique
    await expect(signupApi.confirmLink(token, 'une phrase facile')).rejects.toMatchObject({ details: { rule: 'AUTH-LINK-INVALID' } });
    // aucune session : login seulement avec le mot de passe
    const l = await signupApi.login('awa@exemple.cm', 'une phrase facile');
    expect(checkShape(auth, respSchema(auth, '/v1/auth/login', 'post', '200'), { ...l, user: { id: l.user.id } })).toEqual([]);
  });

  it('GET /countries et GET /legal/texts respectent CountriesView et LegalTextView', async () => {
    setTransport(mockTransport);
    const c = await signupApi.countries();
    expect(checkShape(essai, respSchema(essai, '/v1/countries', 'get', '200'), c)).toEqual([]);
    for (const type of ['cgu', 'confidentialite'] as const) {
      const t = await signupApi.legalText(type, 'fr');
      expect(checkShape(essai, respSchema(essai, '/v1/legal/texts', 'get', '200'), t)).toEqual([]);
    }
  });

  it('les issues essai_deja_utilise et essai_indisponible portent trial_last_day null', async () => {
    setTransport(mockTransport);
    for (const [suffix, trial] of [['0000', 'essai_deja_utilise'], ['8888', 'essai_indisponible']] as const) {
      const email = `x${suffix}@exemple.cm`;
      await signupApi.register(buildBody(newUuid(), { ...form, email }, `+23769912${suffix}`, versions, 'fr'));
      const r = await signupApi.resend(email);
      const v = await signupApi.confirmLink(r.dev_link!.split('#t=')[1], 'une phrase facile');
      expect(checkShape(auth, respSchema(auth, '/v1/auth/email/verify', 'post', '200'), v)).toEqual([]);
      expect(v).toEqual({ status: 'compte_cree', trial, trial_last_day: null });
    }
  });

  it('erreurs : SIGNUP-IDEMPOTENCY, SIGNUP-PHONE-TAKEN, SIGNUP-EMAIL-TAKEN, AUTH-PASSWORD-POLICY, SIGNUP-COUNTRY, SIGNUP-RATE', async () => {
    setTransport(mockTransport);
    const id = newUuid();
    await signupApi.register(buildBody(id, form, '+237699123456', versions, 'fr'));
    await expect(signupApi.register(buildBody(id, { ...form, name: 'Autre' }, '+237699123456', versions, 'fr'))).rejects.toMatchObject({ status: 409, details: { rule: 'SIGNUP-IDEMPOTENCY' } });
    await expect(signupApi.register(buildBody(newUuid(), { ...form, password: 'court' }, '+237699123456', versions, 'fr'))).rejects.toMatchObject({ status: 422, details: { rule: 'AUTH-PASSWORD-POLICY', reason: 'too_short' } });
    await expect(signupApi.register(buildBody(newUuid(), form, '+237699129999', versions, 'fr'))).rejects.toMatchObject({ details: { rule: 'SIGNUP-COUNTRY' } });
    await expect(signupApi.register(buildBody(newUuid(), form, '+237699124290', versions, 'fr'))).rejects.toMatchObject({ status: 429, details: { rule: 'SIGNUP-RATE', retry_after_s: 120 } });
    for (const [email, phone, rule] of [['pris@exemple.cm', '+237699123457', 'SIGNUP-EMAIL-TAKEN'], ['y@exemple.cm', '+237699121111', 'SIGNUP-PHONE-TAKEN']] as const) {
      await signupApi.register(buildBody(newUuid(), { ...form, email }, phone, versions, 'fr'));
      const r = await signupApi.resend(email);
      await expect(signupApi.confirmLink(r.dev_link!.split('#t=')[1], 'une phrase facile')).rejects.toMatchObject({ status: 409, details: { rule } });
    }
  });
});

describe('corps d’erreur du mock', () => {
  const view = (name: string) => auth.components.schemas[name];
  async function raw(method: string, url: string, body?: unknown): Promise<{ status: number; json: unknown }> {
    const r = await mockTransport(method, url, { headers: { 'Content-Type': 'application/json' }, body: body === undefined ? null : JSON.stringify(body) });
    return { status: r.status, json: await r.json() };
  }
  const reg = (over: object, phone = '+237699123456') => ({ ...buildBody(newUuid(), form, phone, versions, 'fr'), ...over });

  it('chaque erreur du mock respecte la vue d’erreur de son contrat', async () => {
    const id = newUuid();
    const okBody = { ...buildBody(id, form, '+237699123456', versions, 'fr') };
    await raw('POST', '/v1/auth/register', okBody);
    const cases: [string, { status: number; json: unknown }, number][] = [
      ['PasswordPolicyErrorView', await raw('POST', '/v1/auth/register', reg({ password: 'court' })), 422],
      ['SignupIdempotencyErrorView', await raw('POST', '/v1/auth/register', { ...okBody, full_name: 'Autre' }), 409],
      ['SignupRateLimitedErrorView', await raw('POST', '/v1/auth/register', reg({}, '+237699124290')), 429],
      ['LinkInvalidErrorView', await raw('POST', '/v1/auth/email/verify', { token: 'A'.repeat(43), action: 'apercu' }), 422],
      ['InvalidCredentialsErrorView', await raw('POST', '/v1/auth/login', { identifier: 'nobody@exemple.cm', password: 'x' }), 401],
      // demande en attente avec le bon mot de passe : 401 identique (aucun oracle, jamais de session)
      ['InvalidCredentialsErrorView', await raw('POST', '/v1/auth/login', { identifier: 'awa@exemple.cm', password: 'une phrase facile' }), 401],
      // compte existant sans aucune preuve, mot de passe juste : 403
      ['EmailUnverifiedErrorView', await raw('POST', '/v1/auth/login', { identifier: NO_PROOF_ACCOUNT, password: 'demo-motdepasse' }), 403],
    ];
    for (const [name, r, status] of cases) {
      expect(r.status, name).toBe(status);
      expect(checkShape(auth, view(name), r.json), name).toEqual([]);
    }
    // 409 SIGNUP-PHONE-TAKEN / SIGNUP-EMAIL-TAKEN au clic du lien
    for (const [email, phone] of [['pris@exemple.cm', '+237699123457'], ['z@exemple.cm', '+237699121111']] as const) {
      await raw('POST', '/v1/auth/register', reg({ email }, phone));
      const link = (await raw('POST', '/v1/auth/email/resend', { identifier: email })).json as { dev_link: string };
      const r = await raw('POST', '/v1/auth/email/verify', { token: link.dev_link.split('#t=')[1], action: 'confirmer', password: 'une phrase facile' });
      expect(r.status).toBe(409);
      expect(checkShape(auth, view('SignupConflictErrorView'), r.json)).toEqual([]);
    }
    // limite de connexion : AuthRateLimitedErrorView
    let last: { status: number; json: unknown } = { status: 0, json: null };
    for (let i = 0; i < 6; i++) last = await raw('POST', '/v1/auth/login', { identifier: 'zzz@exemple.cm', password: 'x' });
    expect(last.status).toBe(429);
    expect(checkShape(auth, view('AuthRateLimitedErrorView'), last.json)).toEqual([]);
  });

  it('refuser : demande_refusee conforme ; mot de passe faux : SignupPasswordErrorView ; corps conformes à EmailVerifyDto', async () => {
    await raw('POST', '/v1/auth/register', reg({}));
    const link = (await raw('POST', '/v1/auth/email/resend', { identifier: 'awa@exemple.cm' })).json as { dev_link: string };
    const token = link.dev_link.split('#t=')[1];
    const dto = auth.components.schemas.EmailVerifyDto;
    for (const body of [{ token, action: 'apercu' }, { token, action: 'confirmer', password: 'x' }, { token, action: 'refuser' }]) expect(checkShape(auth, dto, body)).toEqual([]);
    const bad = await raw('POST', '/v1/auth/email/verify', { token, action: 'confirmer', password: 'faux' });
    expect(bad.status).toBe(403);
    expect(checkShape(auth, auth.components.schemas.SignupPasswordErrorView, bad.json)).toEqual([]);
    const refused = await raw('POST', '/v1/auth/email/verify', { token, action: 'refuser' });
    expect(checkShape(auth, auth.components.schemas.EmailVerifiedView, refused.json)).toEqual([]);
    expect(refused.json).toEqual({ status: 'demande_refusee', trial: null, trial_last_day: null });
    // jamais de confirmation par defaut : action et mot de passe obligatoires
    expect((await raw('POST', '/v1/auth/email/verify', { token })).status).toBe(422);
  });

  it('deux demandes, même adresse : deux liens confirmables, chacun avec le mot de passe de sa demande', async () => {
    const a = await raw('POST', '/v1/auth/register', { ...buildBody(newUuid(), { ...form, password: 'mot de passe de A' }, '+237699123401', versions, 'fr') });
    const b = await raw('POST', '/v1/auth/register', { ...buildBody(newUuid(), { ...form, password: 'mot de passe de B' }, '+237699123402', versions, 'fr') });
    const tokA = (a.json as { dev_link: string }).dev_link.split('#t=')[1];
    const tokB = (b.json as { dev_link: string }).dev_link.split('#t=')[1];
    expect(tokA).not.toBe(tokB);
    // les deux liens vivent (la seconde demande ne revoque pas la première)
    for (const tok of [tokA, tokB]) expect(checkShape(auth, auth.components.schemas.LinkPreviewView, (await raw('POST', '/v1/auth/email/verify', { token: tok, action: 'apercu' })).json)).toEqual([]);
    // chaque lien exige le mot de passe de SA demande
    expect((await raw('POST', '/v1/auth/email/verify', { token: tokA, action: 'confirmer', password: 'mot de passe de B' })).status).toBe(403);
    const okA = await raw('POST', '/v1/auth/email/verify', { token: tokA, action: 'confirmer', password: 'mot de passe de A' });
    expect(okA.status).toBe(200);
    expect(okA.json).toMatchObject({ status: 'compte_cree' });
    // la seconde confirmation de la même adresse échoue sur l'index unique
    const okB = await raw('POST', '/v1/auth/email/verify', { token: tokB, action: 'confirmer', password: 'mot de passe de B' });
    expect(okB.status).toBe(409);
    expect(okB.json).toMatchObject({ error: { details: { rule: 'SIGNUP-EMAIL-TAKEN' } } });
  });

  it('resend : un lien neuf pour chaque demande vivante (3 plus récentes), les anciens liens de ces demandes sont révoqués', async () => {
    const olds: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await raw('POST', '/v1/auth/register', { ...buildBody(newUuid(), form, `+23769912340${i}`, versions, 'fr') });
      olds.push((r.json as { dev_link: string }).dev_link.split('#t=')[1]);
    }
    expect((await raw('POST', '/v1/auth/email/resend', { identifier: 'awa@exemple.cm' })).status).toBe(202);
    const fresh = liveLinks('awa@exemple.cm').map((l) => l.split('#t=')[1]);
    expect(fresh).toHaveLength(4);
    // les 3 plus récentes ont un lien neuf ; l'ancien lien de chacune est révoqué
    for (const old of olds.slice(1)) expect((await raw('POST', '/v1/auth/email/verify', { token: old, action: 'apercu' })).status).toBe(422);
    for (const tok of fresh.slice(1)) expect((await raw('POST', '/v1/auth/email/verify', { token: tok, action: 'apercu' })).status).toBe(200);
    // la plus ancienne (hors des 3) garde son lien d'origine
    expect((await raw('POST', '/v1/auth/email/verify', { token: olds[0], action: 'apercu' })).status).toBe(200);
  });

  it('EmailVerifyDto : apercu avec mot de passe et confirmer sans mot de passe sont refusés par le schéma (if/then, not)', () => {
    const dto = auth.components.schemas.EmailVerifyDto;
    const t = 'A'.repeat(43);
    expect(checkShape(auth, dto, { token: t, action: 'apercu', password: 'x' }).length).toBeGreaterThan(0);
    expect(checkShape(auth, dto, { token: t, action: 'refuser', password: 'x' }).length).toBeGreaterThan(0);
    expect(checkShape(auth, dto, { token: t, action: 'confirmer' }).length).toBeGreaterThan(0);
    expect(checkShape(auth, dto, { token: t, action: 'confirmer', password: 'x' })).toEqual([]);
    expect(checkShape(auth, dto, { token: t, action: 'apercu' })).toEqual([]);
    expect(checkShape(auth, dto, { token: t })).not.toEqual([]);
  });

  it('inscription fermée : 422 SIGNUP-CLOSED conforme à SignupClosedErrorView, même réponse pour un corps invalide', async () => {
    setMockSignupOpen(false);
    for (const body of [reg({}), {}]) {
      const r = await raw('POST', '/v1/auth/register', body);
      expect(r.status).toBe(422);
      expect(checkShape(auth, view('SignupClosedErrorView'), r.json)).toEqual([]);
    }
  });

  it('checkShape verifie les contraintes de longueur et de valeur', () => {
    const sch = { type: 'object', properties: { a: { type: 'string', minLength: 2, maxLength: 3 }, n: { type: 'integer', minimum: 1, maximum: 5 } } };
    expect(checkShape({}, sch, { a: 'x', n: 0 })).toHaveLength(2);
    expect(checkShape({}, sch, { a: 'abcd', n: 6 })).toHaveLength(2);
    expect(checkShape({}, sch, { a: 'ab', n: 3 })).toEqual([]);
  });
});

describe('regles d’erreur du contrat', () => {
  it('chaque regle SIGNUP-* et AUTH-* de register, verify, resend, login a un message lisible', () => {
    const text = JSON.stringify([auth.paths['/v1/auth/register'], auth.paths['/v1/auth/email/verify'], auth.paths['/v1/auth/email/resend'], auth.paths['/v1/auth/login'], auth.components.schemas]);
    const rules = [...new Set(text.match(/\b(?:SIGNUP|AUTH)-[A-Z-]+[A-Z]/g) ?? [])].sort();
    // ensemble du contrat : si une regle est ajoutee, ce test force a la traiter (ou a justifier qu'elle ne concerne pas le site)
    const handled: Record<string, string> = {
      'SIGNUP-IDEMPOTENCY': 'signup',
      'SIGNUP-COUNTRY': 'signup',
      'SIGNUP-CLOSED': 'signup',
      'SIGNUP-RATE': 'signup',
      'AUTH-PASSWORD-POLICY': 'signup',
      'AUTH-BUSY': 'signup',
      'AUTH-RATE': 'signup',
      'SIGNUP-PHONE-TAKEN': 'confirm',
      'SIGNUP-EMAIL-TAKEN': 'confirm',
      'AUTH-LINK-INVALID': 'confirm',
      'AUTH-SIGNUP-PASSWORD': 'confirm',
      'AUTH-INVALID-CREDENTIALS': 'login',
      'AUTH-EMAIL-UNVERIFIED': 'login',
      'AUTH-ACCOUNT-INACTIVE': 'login',
    };
    const notForSite = ['AUTH-CURRENT-PASSWORD', 'AUTH-NO-PASSWORD', 'AUTH-OTP-RETIRED', 'AUTH-REAUTH-REQUIRED', 'AUTH-L'];
    const unknown = rules.filter((r) => !(r in handled) && !notForSite.some((n) => r.startsWith(n)));
    expect(unknown).toEqual([]);
    for (const [rule, where] of Object.entries(handled)) {
      if (where !== 'signup') continue;
      const p = signupErrorText(new ApiError(429, rule.endsWith('RATE') || rule === 'AUTH-BUSY' ? 'RATE_LIMITED' : 'CONFLICT', 'technique', undefined, { rule, retry_after_s: 30, reason: 'too_common' }));
      expect(p.text).not.toMatch(/technique|SIGNUP|AUTH-/);
      expect(p.text).not.toBe('L’inscription n’a pas abouti. Réessayez dans un instant.');
    }
  });
});

describe('garde-fous du code de production', () => {
  const files = ['src/api/signup.ts', 'src/pages/public/Signup.tsx', 'src/pages/public/ConfirmEmail.tsx', 'src/pages/public/SiteLogin.tsx', 'src/pages/public/TrialCard.tsx'];
  const code = (f: string) => readFileSync(resolve(process.cwd(), f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  it('ni localStorage, ni sessionStorage, ni X-RF-Replay dans les fichiers du site (jetons en memoire seulement)', () => {
    for (const f of files) expect(code(f), f).not.toMatch(/localStorage|sessionStorage|X-RF-Replay/i);
  });
  it('src/lib/ : aucun stockage navigateur, sauf exceptions explicites (resetOrigin.ts : le seul mot « site », sans secret, Q-WEB-MDP-10)', () => {
    const allowed = ['resetOrigin.ts'];
    const libs = readdirSync(resolve(process.cwd(), 'src/lib')).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f));
    expect(libs.length).toBeGreaterThan(5);
    const using = libs.filter((f) => /localStorage|sessionStorage/.test(code(`src/lib/${f}`)));
    expect(using).toEqual(allowed);
  });
  it('aucun pays ni indicatif ecrits en dur dans les fichiers du site', () => {
    for (const f of files) expect(code(f), f).not.toMatch(/\+237|\+221|Cameroun|'CM'|\bXAF\b|FCFA/);
  });
});
