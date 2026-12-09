/**
 * BE-MDP-07, BE-MDP-08a, BE-08, BE-04, BE-02 (D-13, ADR-018, ADR-020) de bout en bout sur TEST_DATABASE_URL et TEST_REDIS_URL (bases jetables) :
 * POST /auth/register, /auth/email/verify, /auth/email/resend, la connexion d'un compte du site, DELETE /me {password}, GET /countries,
 * GET /legal/texts, le canal de consentement `web`, l'essai d'un compte cree par code. E-mails : simulateur (aucun envoi reel).
 *
 * L'essai (startTrial, BB-01) est un DOUBLE DE TEST branche sur SignupService / AuthService : il ecrit une ligne `trial_grants` dans la
 * transaction de l'appelant (preuve d'atomicite), avec une empreinte par identifiant PROUVE seulement (x-trial-start.fingerprints).
 */
import { createHash, randomUUID } from 'crypto';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import Redis from 'ioredis';
import { RESET_SQL, appUrl } from './db-harness';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const TEST_REDIS = process.env.TEST_REDIS_URL;
Object.assign(process.env, {
  NODE_ENV: 'test',
  TZ: 'Africa/Douala',
  DATABASE_URL: TEST_DB,
  OTP_DEV_ECHO: 'true',
  SCHEDULER_ENABLED: 'false',
  THROTTLE_LIMIT: '100000',
  OTP_MAX_PER_WINDOW: '100',
  OTP_MAX_REQUESTS_PER_DAY: '100',
  OTP_NEW_NUMBER_SMS_DAILY_CAP: '1000',
  AUTH_SCRYPT_LN: '14',
  AUTH_SCRYPT_P: '1',
  AUTH_DEV_ECHO_LINKS: 'true',
  SIGNUP_CUTOVER_AT: '2020-01-01T00:00:00Z', // register n'est ouvert que si la bascule est posee et passee (Q-MDP-18)
  PUBLIC_APP_URL: 'https://app.exemple.test',
  EMAIL_PROVIDER: 'simulator',
  PAYMENT_WEBHOOK_SECRET: 'e2e-webhook-secret',
  KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
  EXPORTS_DIR: mkdtempSync(join(tmpdir(), 'rf-exports-')),
});
if (TEST_REDIS) process.env.REDIS_URL = TEST_REDIS;
else delete process.env.REDIS_URL;

/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../src/config');
const { runMigrations } = require('../src/database/data-source');
const { createApp } = require('../src/bootstrap');
const { runSeed } = require('../src/seed/seed');
const { SignupService } = require('../src/users/signup.service');
const { AuthService } = require('../src/users/auth.service');
const { RetentionService } = require('../src/users/retention.service');
const { MessagingService } = require('../src/notifications/messaging.service');
const { PasswordHasher } = require('../src/users/password-hasher.service');
const { KvService } = require('../src/common/kv.service');
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let ipCounter = 10;
const nextIp = () => `198.51.${100 + Math.floor(ipCounter / 250)}.${ipCounter++ % 250}`;
let phoneCounter = 100;
/** Numeros du Cameroun (pack pays.CM : prefixe 6, 9 chiffres) : chaque numero dans sa propre tranche (SIG-L03). */
const nextPhone = () => `+2376${String(phoneCounter++).padStart(5, '0')}123`;
let mailCounter = 1;
/** Dix adresses par domaine : la limite par domaine (SIG-L07, 20 / h) ne gene pas les tests qui ne la visent pas. */
const nextMail = () => `eleveur.${mailCounter}@ferme${Math.floor(mailCounter++ / 10)}.cm`;
const PW = 'ferme-du-lac-2026';
const VERSION = 'cgu-2026-10';
/** Version de la politique de confidentialite : celle des cases de messages et de surveillance (revue A3, CONSENT_TEXT_TYPE). */
const PRIVACY = 'confidentialite-2026-10';
const LAST_DAY = '2027-01-15';

const sql = async (q: string, params: unknown[] = []) => {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  try {
    return (await c.query(q, params)).rows;
  } finally {
    await c.end();
  }
};
const flush = () => new Promise((r) => setTimeout(r, 400));
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const tokenOf = (link: string) => link.split('#t=')[1];

const form = (over: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  phone: nextPhone(),
  email: nextMail(),
  password: PW,
  full_name: 'Awa Mballa',
  locale: 'fr',
  consents: { cgu_confidentialite: { granted: true, text_version: VERSION }, messages_sms: { granted: false, text_version: PRIVACY }, surveillance_agregats: { granted: true, text_version: PRIVACY } },
  ...over,
});
const register = (body: Record<string, unknown>, ip = nextIp()) => http.post('/v1/auth/register').set('X-Forwarded-For', ip).send(body);
/** Confirmer (par defaut avec le mot de passe de l'inscription, PW) ; `act` apercu ou refuser pour les autres actions. */
const verify = (token: string, ip = nextIp(), password: string | undefined = PW) => http.post('/v1/auth/email/verify').set('X-Forwarded-For', ip).send({ token, action: 'confirmer', password });
const act = (token: string, action: 'apercu' | 'refuser', ip = nextIp()) => http.post('/v1/auth/email/verify').set('X-Forwarded-For', ip).send({ token, action });
const resend = (identifier: string, ip = nextIp()) => http.post('/v1/auth/email/resend').set('X-Forwarded-For', ip).send({ identifier });
const login = (identifier: string, password: string, ip = nextIp()) => http.post('/v1/auth/login').set('X-Forwarded-For', ip).send({ identifier, password });
const asUser = (access: string) => ({ Authorization: `Bearer ${access}` });
const mails = async (template: string) => sql(`SELECT recipient_phone FROM outbound_messages WHERE template_code = $1 AND channel = 'email'`, [template]);

/** Inscription complete jusqu'au clic du lien ; rend le corps du formulaire, le jeton et la reponse de confirmation. */
async function signedUp(over: Record<string, unknown> = {}) {
  const body = form(over);
  const r = await register(body).expect(202);
  const confirmed = await verify(tokenOf(r.body.dev_link)).expect(200);
  return { body, confirmed };
}

/** Double de BB-01 : une ligne trial_grants dans la transaction de l'appelant, une empreinte par identifiant prouve. */
const trialCalls: Array<{ source: string; userId: string }> = [];
const trialResults: Array<{ userId: string; outcome: string }> = [];
/** `nopepper` : startTrial et recordProof levent (TRIAL_HASH_PEPPER absent) ; `sqlerror` : ils echouent par une erreur SQL dans la transaction de l'appelant (f-d). */
let trialMode: 'ok' | 'nopepper' | 'sqlerror' = 'ok';
const failTrial = async (m: { query: (q: string, p: unknown[]) => Promise<unknown[]> }) => {
  if (trialMode === 'nopepper') throw new Error('TRIAL_HASH_PEPPER absent ou trop court');
  if (trialMode === 'sqlerror') await m.query('SELECT * FROM table_qui_n_existe_pas', []);
};
const fakeTrial = {
  async startTrial(user: { id: string; phone: string; email?: string | null; country: string }, source: string, m: { query: (q: string, p: unknown[]) => Promise<unknown[]> }) {
    trialCalls.push({ source, userId: user.id });
    await failTrial(m);
    const rows = (await m.query(`SELECT phone_verified_at IS NOT NULL AS pv, email_verified_at IS NOT NULL AS ev FROM users WHERE id = $1 FOR UPDATE`, [user.id])) as Array<{ pv: boolean; ev: boolean }>;
    const proofs = rows[0];
    const phoneHmac = proofs.pv ? sha(`phone:${user.phone}`) : null;
    const emailHmac = proofs.ev && user.email ? sha(`email:${user.email.toLowerCase().replace(/\+[^@]*@/, '@')}`) : null;
    // Idempotent pour le compte qui detient deja l'essai.
    if ((await m.query(`SELECT 1 FROM trial_grants WHERE user_id = $1`, [user.id])).length) {
      trialResults.push({ userId: user.id, outcome: 'essai_demarre' });
      return { outcome: 'essai_demarre' as const, last_day: LAST_DAY };
    }
    const taken = (await m.query(
      `SELECT 1 FROM trial_grants WHERE ($1::text IS NOT NULL AND phone_hmac = $1) OR ($2::text IS NOT NULL AND email_hmac = $2)`,
      [phoneHmac, emailHmac],
    )) as unknown[];
    if (taken.length) {
      trialResults.push({ userId: user.id, outcome: 'essai_deja_utilise' });
      return { outcome: 'essai_deja_utilise' as const };
    }
    await m.query(`INSERT INTO trial_grants (phone_hmac, email_hmac, hash_key_id, user_id, trial_code, source) VALUES ($1, $2, 'test', $3, 'essai', $4)`, [phoneHmac, emailHmac, user.id, source]);
    trialResults.push({ userId: user.id, outcome: 'essai_demarre' });
    return { outcome: 'essai_demarre' as const, last_day: LAST_DAY };
  },
  /** Preuve tardive (BB-01 TrialService.recordProof) : l'empreinte du numero s'ajoute a la ligne du compte. */
  async recordProof(userId: string, kind: 'phone' | 'email', m: { query: (q: string, p: unknown[]) => Promise<unknown[]> }) {
    await failTrial(m);
    const rows = (await m.query(`SELECT phone FROM users WHERE id = $1`, [userId])) as Array<{ phone: string }>;
    if (kind === 'phone') await m.query(`UPDATE trial_grants SET phone_hmac = $2 WHERE user_id = $1 AND phone_hmac IS NULL`, [userId, sha(`phone:${rows[0].phone}`)]);
  },
};

async function flushRedis() {
  if (!TEST_REDIS) throw new Error('TEST_REDIS_URL requis (Redis jetable) : les limites SIG-L* et AUTH-L* vivent dans Redis');
  const r = new Redis(TEST_REDIS);
  await r.flushdb();
  r.disconnect();
}
const redisKeys = async (pattern: string) => {
  const r = new Redis(TEST_REDIS as string);
  const keys = await r.keys(pattern);
  r.disconnect();
  return keys;
};

beforeAll(async () => {
  reloadConfig();
  await flushRedis();
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query(RESET_SQL);
  await c.end();
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app.init();
  await runSeed(app);
  (app.get(SignupService) as unknown as { trial: unknown }).trial = fakeTrial;
  (app.get(AuthService) as unknown as { trial: unknown }).trial = fakeTrial;
  http = request(app.getHttpServer());
});

afterAll(async () => {
  await app?.close();
});

beforeEach(async () => {
  await flushRedis();
});

describe('POST /v1/auth/register', () => {
  it('nominal : 202 lien_envoye, demande gardee avec le haché, aucun compte, aucun jeton de session, mot de passe jamais rendu', async () => {
    const body = form();
    const r = await register(body).expect(202);
    expect(Object.keys(r.body).sort()).toEqual(['dev_link', 'expires_in_s', 'id', 'retry_after_s', 'status']);
    expect(r.body).toMatchObject({ id: body.id, status: 'lien_envoye', expires_in_s: 86400, retry_after_s: 60 });
    expect(r.body.dev_link).toMatch(/^https:\/\/app\.exemple\.test\/compte\/confirmer#t=[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(r.body)).not.toContain(PW);
    const [req] = await sql(`SELECT step, password_hash, country, phone, email, EXTRACT(EPOCH FROM (expires_at - created_at))::int AS life_s FROM signup_requests WHERE id = $1`, [body.id]);
    expect(req).toMatchObject({ step: 'email', country: 'CM', phone: body.phone, email: body.email });
    expect(req.password_hash).toMatch(/^\$scrypt\$v=1\$/);
    expect(req.life_s).toBe(86400); // SIG-L28 : 24 h
    expect(await sql(`SELECT 1 FROM users WHERE phone = $1`, [body.phone])).toHaveLength(0); // aucune ligne users avant le clic
    const [link] = await sql(`SELECT token_hash, expires_at <= (SELECT expires_at FROM signup_requests WHERE id = $1) AS bounded FROM auth_link_tokens WHERE signup_request_id = $1`, [body.id]);
    expect(link.token_hash).toBe(sha(tokenOf(r.body.dev_link))); // le jeton n'est stocke que haché
    expect(link.bounded).toBe(true);
    await flush();
    // SIG-L28 (revue globale P1.4-v2) : l'e-mail est journalise, mais sans le numero saisi (jamais prouve) : marqueur, aucun compte.
    const [mailed] = await sql(`SELECT recipient_phone, recipient_user_id FROM outbound_messages WHERE template_code = 'auth_email_verify' AND channel = 'email' ORDER BY queued_at DESC LIMIT 1`);
    expect(mailed).toEqual({ recipient_phone: '-', recipient_user_id: null });
    expect(await sql(`SELECT 1 FROM outbound_messages WHERE recipient_phone = $1`, [body.phone])).toHaveLength(0);
  });

  it('validation : 422 AVANT tout compteur (aucune cle de limite creee pour une entree invalide)', async () => {
    const ip = nextIp();
    const [{ n: requestsBefore }] = await sql(`SELECT count(*)::int AS n FROM signup_requests`);
    const bad = async (over: Record<string, unknown>) => (await register(form(over), ip).expect(422)).body.error;
    expect((await bad({ email: 'sans-arobase' })).fields.email).toBeDefined();
    expect((await bad({ email: 'é@exemple.cm' })).fields.email).toBeDefined(); // ASCII strict
    expect((await bad({ email: 'a b@exemple.cm' })).fields.email).toBeDefined();
    expect((await bad({ phone: '690000001' })).fields.phone).toBeDefined(); // pas E.164
    expect((await bad({ phone: '+237512345678' })).fields.phone).toBeDefined(); // bloc phone du pack : prefixe 6, 9 chiffres
    expect(await bad({ phone: '+33612345678' })).toMatchObject({ details: { rule: 'SIGNUP-COUNTRY' } }); // pays non servi
    expect(await bad({ password: 'court' })).toMatchObject({ details: { rule: 'AUTH-PASSWORD-POLICY', reason: 'too_short' } });
    expect(await bad({ password: 'password' })).toMatchObject({ details: { rule: 'AUTH-PASSWORD-POLICY', reason: 'too_common' } });
    const phone = nextPhone();
    expect(await bad({ phone, password: phone })).toMatchObject({ details: { reason: 'contains_identifier' } });
    expect((await bad({ consents: { cgu_confidentialite: { granted: false, text_version: VERSION } } })).fields.consents).toBeDefined();
    expect((await bad({ consents: { cgu_confidentialite: { granted: true, text_version: 'cgu-1999-01' } } })).fields.consents).toBeDefined(); // version inconnue
    expect((await bad({ id: 'pas-un-uuid' })).fields.id).toBeDefined();
    expect((await bad({ extra: 1 })).fields.extra).toBeDefined();
    expect(await redisKeys('sig:*')).toEqual([]);
    expect(await redisKeys('mail:*')).toEqual([]);
    expect((await sql(`SELECT count(*)::int AS n FROM signup_requests`))[0].n).toBe(requestsBefore); // aucune demande creee
  });

  it('202 identique : meme reponse, meme travail (hacheur et compteurs Redis) et meme duree en mediane (numero libre, numero pris, adresse verifiee ailleurs, non verifiee ailleurs)', async () => {
    const hasher = app.get(PasswordHasher) as { hash: (p: string) => Promise<string> };
    const kv = app.get(KvService) as { hit: (k: string, w: number) => Promise<unknown> };
    const hashSpy = jest.spyOn(hasher, 'hash');
    const hitSpy = jest.spyOn(kv, 'hit');
    const names = ['libre', 'numero_pris', 'adresse_verifiee_ailleurs', 'adresse_non_verifiee_ailleurs'] as const;
    const times: Record<string, number[]> = {};
    const work: Record<string, Array<{ hashes: number; hits: number }>> = {};
    const shapes: Record<string, unknown> = {};
    await register(form()).expect(202); // chauffe (connexions, hachage)
    try {
      // Des identifiants NEUFS a chaque tour (les compteurs par numero et par adresse, 3 / 15 min, rendraient le 202 silencieux) ; ordre des cas tire au hasard a chaque tour.
      for (let round = 0; round < 12; round++) {
        const takenPhone = nextPhone();
        await sql(`INSERT INTO users (phone, otp_verified, phone_verified_at) VALUES ($1, true, now())`, [takenPhone]);
        const verifiedMail = nextMail();
        await sql(`INSERT INTO users (phone, email, email_verified_at, otp_verified) VALUES ($1, $2, now(), false)`, [nextPhone(), verifiedMail]);
        const unverifiedMail = nextMail();
        await sql(`INSERT INTO users (phone, email, otp_verified, phone_verified_at) VALUES ($1, $2, true, now())`, [nextPhone(), unverifiedMail]);
        const make: Record<string, () => Record<string, unknown>> = {
          libre: () => form(),
          numero_pris: () => form({ phone: takenPhone }),
          adresse_verifiee_ailleurs: () => form({ email: verifiedMail }),
          adresse_non_verifiee_ailleurs: () => form({ email: unverifiedMail }),
        };
        for (const name of [...names].sort(() => Math.random() - 0.5)) {
          const body = make[name]();
          hashSpy.mockClear();
          hitSpy.mockClear();
          const t0 = process.hrtime.bigint();
          const r = await register(body).expect(202);
          (times[name] ??= []).push(Number(process.hrtime.bigint() - t0) / 1e6);
          (work[name] ??= []).push({ hashes: hashSpy.mock.calls.length, hits: hitSpy.mock.calls.length });
          const { id, dev_link, ...rest } = r.body;
          expect(id).toBe(body.id);
          shapes[name] = rest;
          // Un lien n'est emis que si l'adresse n'est pas verifiee ailleurs (la reponse ne le revele pas : dev_link n'existe qu'hors production).
          if (name === 'adresse_verifiee_ailleurs') expect(dev_link).toBeUndefined();
          else expect(dev_link).toBeDefined();
        }
      }
    } finally {
      hashSpy.mockRestore();
      hitSpy.mockRestore();
    }
    const shapeList = Object.values(shapes);
    for (const s of shapeList) expect(s).toEqual(shapeList[0]);
    expect(shapeList[0]).toEqual({ status: 'lien_envoye', expires_in_s: 86400, retry_after_s: 60 });
    // Egalite structurelle du travail : un hachage et le meme nombre d'acces aux compteurs dans chaque cas.
    for (const name of names) for (const w of work[name]) expect(w).toEqual({ hashes: 1, hits: work.libre[0].hits });
    // Duree : medianes proches (seuil relatif, le bruit de la machine joue sur tous les cas).
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    const medians = names.map((n) => median(times[n]));
    expect(Math.max(...medians) - Math.min(...medians)).toBeLessThan(0.3 * Math.min(...medians));
    await flush();
    expect(await mails('auth_account_exists')).not.toHaveLength(0); // adresse verifiee ailleurs : « vous avez deja un compte » au lieu du lien
  });

  it('idempotence : meme id et meme corps = meme 202 sans renvoi ; meme id et autre corps = 409 SIGNUP-IDEMPOTENCY ; le mot de passe est hors de l empreinte', async () => {
    const body = form();
    await register(body).expect(202);
    await flush();
    const before = (await mails('auth_email_verify')).length;
    const again = await register({ ...body, password: 'un-autre-mot-de-passe-9' }).expect(202);
    expect(again.body).toEqual({ id: body.id, status: 'lien_envoye', expires_in_s: 86400, retry_after_s: 60 }); // aucun lien rendu une seconde fois
    await flush();
    expect((await mails('auth_email_verify')).length).toBe(before);
    const clash = await register({ ...body, full_name: 'Quelqu un d autre' }).expect(409);
    expect(clash.body.error).toMatchObject({ code: 'CONFLICT', details: { rule: 'SIGNUP-IDEMPOTENCY' } });
    expect(await sql(`SELECT 1 FROM signup_requests WHERE id = $1`, [body.id])).toHaveLength(1);
  });

  it('revue A3 : la version d une case doit etre celle de son texte (CGU pour cgu_confidentialite, confidentialite pour les autres) : sinon 422', async () => {
    const ok = { cgu_confidentialite: { granted: true, text_version: VERSION } };
    const bad = async (consents: Record<string, unknown>) => (await register(form({ consents })).expect(422)).body.error.fields.consents as string;
    expect(await bad({ cgu_confidentialite: { granted: true, text_version: PRIVACY } })).toMatch(/cgu_confidentialite/);
    expect(await bad({ ...ok, messages_sms: { granted: true, text_version: VERSION } })).toMatch(/messages_sms/);
    expect(await bad({ ...ok, messages_whatsapp: { granted: false, text_version: VERSION } })).toMatch(/messages_whatsapp/);
    expect(await bad({ ...ok, surveillance_agregats: { granted: true, text_version: VERSION } })).toMatch(/surveillance_agregats/);
    await register(form({ consents: { ...ok, messages_sms: { granted: true, text_version: PRIVACY }, messages_whatsapp: { granted: false, text_version: PRIVACY } } })).expect(202);
  });

  it('revue A4 : rejeu d une demande echue (purge pas encore passee) : la demande ET ses jetons email_verify sont effaces, une demande neuve repart avec son seul lien', async () => {
    const body = form();
    const first = await register(body).expect(202);
    const oldHash = sha(tokenOf(first.body.dev_link));
    await sql(`UPDATE signup_requests SET expires_at = now() - interval '1 minute' WHERE id = $1`, [body.id]);
    const again = await register(body).expect(202);
    expect(again.body.dev_link).toBeDefined();
    expect(await sql(`SELECT 1 FROM auth_link_tokens WHERE token_hash = $1`, [oldHash])).toHaveLength(0);
    const links = await sql(`SELECT token_hash FROM auth_link_tokens WHERE signup_request_id = $1 AND purpose = 'email_verify'`, [body.id]);
    expect(links).toEqual([{ token_hash: sha(tokenOf(again.body.dev_link)) }]);
    expect((await verify(tokenOf(first.body.dev_link)).expect(422)).body.error.details.rule).toBe('AUTH-LINK-INVALID');
  });

  it('limites : par identifiant (SIG-L01 a L07) 202 silencieux sans envoi ; par IP (SIG-L08) 429 SIGNUP-RATE avec retry_after_s', async () => {
    const phone = nextPhone();
    const outcomes: Array<string | undefined> = [];
    for (let i = 0; i < 5; i++) {
      const r = await register(form({ phone }), nextIp()).expect(202); // IP differentes : seule la limite du numero joue (3 / 15 min)
      outcomes.push(r.body.dev_link);
    }
    expect(outcomes.filter(Boolean)).toHaveLength(3); // les 4e et 5e : 202 identique, rien n'est envoye
    expect(await sql(`SELECT 1 FROM signup_requests WHERE phone = $1 AND step = 'email'`, [phone])).toHaveLength(3);
    const email = nextMail();
    const byMail: Array<string | undefined> = [];
    for (let i = 0; i < 4; i++) byMail.push((await register(form({ email }), nextIp()).expect(202)).body.dev_link);
    expect(byMail.filter(Boolean)).toHaveLength(3); // adresse : 3 / 15 min (SIG-L05)

    const ip = nextIp();
    for (let i = 0; i < 10; i++) await register(form(), ip).expect(202);
    const limited = await register(form(), ip).expect(429);
    expect(limited.body.error).toMatchObject({ code: 'RATE_LIMITED', details: { rule: 'SIGNUP-RATE' } });
    expect(limited.body.error.details.retry_after_s).toBeGreaterThan(0);
  });

  it('budget d e-mails du jour (SIG-L12) : au-dela, 429 SIGNUP-RATE pour tous', async () => {
    const r = new Redis(TEST_REDIS as string);
    await r.set('mail:budget:24h', '2000', 'EX', 3600);
    r.disconnect();
    const limited = await register(form()).expect(429);
    expect(limited.body.error).toMatchObject({ code: 'RATE_LIMITED', details: { rule: 'SIGNUP-RATE' } });
    expect(limited.body.error.details.retry_after_s).toBeGreaterThan(0);
    expect(limited.body.error.details.retry_after_s).toBeLessThanOrEqual(3600); // reste de la fenetre du budget (f-2) : la cle est posee avec EX 3600
  });

  it('chaque demande a son propre lien : une nouvelle demande ne revoque jamais celui d une autre, meme pour la meme adresse (A-2)', async () => {
    const email = nextMail();
    const first = await register(form({ email })).expect(202);
    const second = await register(form({ email })).expect(202); // meme adresse
    expect(await sql(`SELECT 1 FROM auth_link_tokens WHERE purpose = 'email_verify' AND revoked_at IS NULL AND signup_request_id = ANY($1)`, [[first.body.id, second.body.id]])).toHaveLength(2);
    await verify(tokenOf(first.body.dev_link)).expect(200);
    await verify(tokenOf(second.body.dev_link)).expect(409); // la boite n'a plus qu'un compte : la seconde creation est refusee, pas le lien
  });

  it('au-dela des limites par adresse (3 / 15 min) : 202 silencieux, aucun lien de plus ; les liens deja emis restent vivants', async () => {
    const email = nextMail();
    const owner = await register(form({ email })).expect(202);
    for (let i = 0; i < 4; i++) await register(form({ email }), nextIp()).expect(202);
    expect(await sql(`SELECT 1 FROM auth_link_tokens WHERE purpose = 'email_verify' AND revoked_at IS NULL AND consumed_at IS NULL AND signup_request_id IN (SELECT id FROM signup_requests WHERE email_norm = $1)`, [email])).toHaveLength(3);
    expect(owner.body.dev_link).toBeDefined();
  });
});

describe('POST /v1/auth/email/verify', () => {
  it('nominal : compte cree (numero non prouve, adresse prouvee), consentements channel web, essai dans la meme transaction, AUCUNE session', async () => {
    const { body, confirmed } = await signedUp();
    expect(confirmed.body).toEqual({ status: 'compte_cree', trial: 'essai_demarre', trial_last_day: LAST_DAY });
    expect(JSON.stringify(confirmed.body)).not.toMatch(/token|jwt/i);
    const [u] = await sql(
      `SELECT id, phone_verified_at, email_verified_at, email, password_hash, country, default_currency, locale, full_name, otp_verified, account_status, account_origin FROM users WHERE phone = $1`,
      [body.phone],
    );
    // ADR-022 (BE-MDP-04bis) : email/verify est le seul ecrivain de account_origin = 'site'.
    expect(u).toMatchObject({ phone_verified_at: null, email: body.email, country: 'CM', default_currency: 'XAF', locale: 'fr', full_name: 'Awa Mballa', otp_verified: false, account_status: 'actif', account_origin: 'site' });
    expect(u.email_verified_at).not.toBeNull();
    expect(u.password_hash).toMatch(/^\$scrypt\$v=1\$/);
    const consents = await sql(`SELECT scope, granted, text_version, channel, revoked_at IS NOT NULL AS revoked FROM consents WHERE user_id = $1 ORDER BY scope`, [u.id]);
    expect(consents).toEqual([
      { scope: 'cgu_confidentialite', granted: true, text_version: VERSION, channel: 'web', revoked: false },
      { scope: 'messages_sms', granted: false, text_version: PRIVACY, channel: 'web', revoked: true },
      { scope: 'surveillance_agregats', granted: true, text_version: PRIVACY, channel: 'web', revoked: false },
    ]);
    // essai_demarre : la ligne de l'essai est dans la transaction du compte ; empreinte de l'ADRESSE seulement (le numero n'est pas prouve).
    const grants = await sql(`SELECT source, phone_hmac, email_hmac IS NOT NULL AS has_email FROM trial_grants WHERE user_id = $1`, [u.id]);
    expect(grants).toEqual([{ source: 'email_verify', phone_hmac: null, has_email: true }]);
    const [req] = await sql(`SELECT step, outcome, user_id, password_hash FROM signup_requests WHERE id = $1`, [body.id]);
    expect(req).toEqual({ step: 'termine', outcome: 'compte_cree', user_id: u.id, password_hash: null });
    expect(await sql(`SELECT 1 FROM refresh_tokens WHERE user_id = $1`, [u.id])).toHaveLength(0);
  });

  it('lien reutilise : 422 AUTH-LINK-INVALID ; forme du jeton invalide : 422 VALIDATION_ERROR ; jeton inconnu : 422 AUTH-LINK-INVALID', async () => {
    const r = await register(form()).expect(202);
    await verify(tokenOf(r.body.dev_link)).expect(200);
    const reused = await verify(tokenOf(r.body.dev_link)).expect(422);
    expect(reused.body.error).toMatchObject({ code: 'BUSINESS_RULE', details: { rule: 'AUTH-LINK-INVALID' } });
    expect(reused.body.error.message).toContain('demandez-en un nouveau');
    expect(JSON.stringify(reused.body)).not.toContain(tokenOf(r.body.dev_link));
    const shape = await verify('trop-court').expect(422);
    expect(shape.body.error).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(shape.body.error.fields.token).toBeDefined();
    const unknown = await verify('A'.repeat(43)).expect(422);
    expect(unknown.body.error.details.rule).toBe('AUTH-LINK-INVALID');
  });

  it('refus par IP : 20 liens invalides / h (AUTH-L09) puis 429', async () => {
    const ip = nextIp();
    for (let i = 0; i < 20; i++) await verify('B'.repeat(43), ip).expect(422);
    const blocked = await verify('B'.repeat(43), ip).expect(429);
    expect(blocked.body.error).toMatchObject({ code: 'RATE_LIMITED', details: { rule: 'AUTH-RATE' } });
  });

  it('deux clics simultanes sur le meme lien : un compte et un 422, une seule ligne d essai', async () => {
    const r = await register(form()).expect(202);
    const token = tokenOf(r.body.dev_link);
    const results = await Promise.all([verify(token), verify(token)]);
    expect(results.map((x) => x.status).sort()).toEqual([200, 422]);
    expect(await sql(`SELECT 1 FROM users WHERE email = (SELECT email FROM signup_requests WHERE id = $1)`, [r.body.id])).toHaveLength(1);
  });

  it('numero deja inscrit : 409 SIGNUP-PHONE-TAKEN au clic, aucun rattachement, jeton consomme, demande terminee sans issue', async () => {
    const phone = nextPhone();
    const [{ id: existingId }] = await sql(`INSERT INTO users (phone, otp_verified, phone_verified_at) VALUES ($1, true, now()) RETURNING id`, [phone]);
    const body = form({ phone });
    const r = await register(body).expect(202);
    const taken = await verify(tokenOf(r.body.dev_link)).expect(409);
    expect(taken.body.error).toMatchObject({ code: 'CONFLICT', details: { rule: 'SIGNUP-PHONE-TAKEN' } });
    expect(taken.body.error.message).toContain('Connectez-vous');
    expect(await sql(`SELECT id, email FROM users WHERE phone = $1`, [phone])).toEqual([{ id: existingId, email: null }]); // le compte existant n'est pas touche
    const [req] = await sql(`SELECT step, outcome, completed_at IS NOT NULL AS done, password_hash FROM signup_requests WHERE id = $1`, [body.id]);
    expect(req).toEqual({ step: 'termine', outcome: null, done: true, password_hash: null });
    await verify(tokenOf(r.body.dev_link)).expect(422); // jeton consomme
    expect(trialCalls.some((c) => c.userId === existingId)).toBe(false);
  });

  it('adresse verifiee entre-temps sur un autre compte : 409 SIGNUP-EMAIL-TAKEN', async () => {
    const body = form();
    const r = await register(body).expect(202);
    await sql(`INSERT INTO users (phone, email, email_verified_at) VALUES ($1, $2, now())`, [nextPhone(), body.email]);
    const taken = await verify(tokenOf(r.body.dev_link)).expect(409);
    expect(taken.body.error).toMatchObject({ code: 'CONFLICT', details: { rule: 'SIGNUP-EMAIL-TAKEN' } });
    expect(await sql(`SELECT 1 FROM users WHERE phone = $1`, [body.phone])).toHaveLength(0);
  });

  it('preuve d adresse prioritaire (Q-SEC01-02) : l adresse posee sans preuve sur un autre compte lui est retiree, journal ecrit', async () => {
    const body = form();
    const [{ id: otherId }] = await sql(`INSERT INTO users (phone, email, otp_verified, phone_verified_at) VALUES ($1, $2, true, now()) RETURNING id`, [nextPhone(), body.email]);
    const r = await register(body).expect(202);
    expect(r.body.dev_link).toBeDefined(); // adresse non verifiee ailleurs : le lien est envoye
    await verify(tokenOf(r.body.dev_link)).expect(200);
    expect(await sql(`SELECT email FROM users WHERE id = $1`, [otherId])).toEqual([{ email: null }]);
    expect((await sql(`SELECT email_verified_at IS NOT NULL AS ev FROM users WHERE phone = $1`, [body.phone]))[0].ev).toBe(true);
    const journal = await sql(`SELECT diff FROM audit_log WHERE entity = 'users' AND entity_id = $1 AND diff->>'event' = 'removed_unproven_address_claimed_by_signup'`, [otherId]);
    expect(journal).toHaveLength(1);
    expect(JSON.stringify(journal)).not.toContain(body.email); // aucune donnee personnelle dans le journal
    // Q-SEC01-02 : le compte qui perd son adresse recoit un message DANS L'APPLICATION (push), ni e-mail ni SMS, sans donnee de l'autre personne.
    await flush();
    const msgs = await sql(`SELECT channel, template_code, body FROM outbound_messages WHERE recipient_user_id = $1`, [otherId]);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ channel: 'push', template_code: 'address_removed' });
    for (const secret of [body.email, body.phone, body.full_name]) expect(msgs[0].body).not.toContain(secret as string);
    expect(msgs[0].body).toContain('retirée');
  });

  it('deux liens de la meme adresse cliques ensemble : un compte (200) et un 409 SIGNUP-EMAIL-TAKEN, essai de la seconde annule', async () => {
    const email = nextMail();
    const a = await register(form({ email })).expect(202);
    const b = await register(form({ email })).expect(202); // deux liens vivants pour la meme adresse
    const results = await Promise.all([verify(tokenOf(a.body.dev_link)), verify(tokenOf(b.body.dev_link))]);
    expect(results.map((x) => x.status).sort()).toEqual([200, 409]);
    const loser = results.find((x) => x.status === 409)!;
    expect(loser.body.error.details.rule).toBe('SIGNUP-EMAIL-TAKEN');
    const users = await sql(`SELECT id FROM users WHERE lower(email) = $1`, [email]);
    expect(users).toHaveLength(1);
    expect(await sql(`SELECT 1 FROM trial_grants WHERE user_id = $1`, [users[0].id])).toHaveLength(1);
    expect(await sql(`SELECT 1 FROM trial_grants WHERE user_id <> $1 AND created_at > now() - interval '1 minute' AND email_hmac = (SELECT email_hmac FROM trial_grants WHERE user_id = $1)`, [users[0].id])).toHaveLength(0);
    // Le consentement de la transaction annulee n'existe pas non plus.
    expect(await sql(`SELECT 1 FROM consents WHERE channel = 'web' AND user_id NOT IN (SELECT id FROM users)`)).toHaveLength(0);
  });

  it('deuxieme identite (meme boite, adresse differente a l ecriture) : essai_deja_utilise, compte cree en lecture seule, trial_last_day null', async () => {
    const email = nextMail();
    await signedUp({ email });
    const second = await signedUp({ email: email.replace('@', '+bis@') });
    expect(second.confirmed.body).toEqual({ status: 'compte_cree', trial: 'essai_deja_utilise', trial_last_day: null });
    expect((await sql(`SELECT outcome FROM signup_requests WHERE id = $1`, [second.body.id]))[0].outcome).toBe('essai_deja_utilise');
  });

  it('essai_indisponible : sans fournisseur d essai le compte est cree (jamais bloque), trial_last_day null', async () => {
    const svc = app.get(SignupService) as unknown as { trial: unknown };
    svc.trial = undefined;
    try {
      const { confirmed } = await signedUp();
      expect(confirmed.body).toEqual({ status: 'compte_cree', trial: 'essai_indisponible', trial_last_day: null });
    } finally {
      svc.trial = fakeTrial;
    }
  });

  it('S-16 : l inscription avec le numero d autrui ne consomme pas son essai (aucune empreinte du numero) ; la victime obtient le sien par code', async () => {
    const victim = nextPhone();
    const { confirmed, body } = await signedUp({ phone: victim }); // le tiers : numero de la victime, sa propre adresse
    expect(confirmed.body.trial).toBe('essai_demarre');
    const [attacker] = await sql(`SELECT id FROM users WHERE phone = $1`, [victim]);
    expect(await sql(`SELECT phone_hmac FROM trial_grants WHERE user_id = $1`, [attacker.id])).toEqual([{ phone_hmac: null }]);
    // E-1 : tant que le compte du tiers existe, ni code ni SMS : otp/request rend un code leurre (aucun SMS vers un numero non prouve), otp/verify 401.
    const smsBefore = (await sql(`SELECT 1 FROM outbound_messages WHERE recipient_phone = $1 AND channel = 'sms'`, [victim])).length;
    const early = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone: victim }).expect(200);
    expect(early.body.dev_code).toBeUndefined();
    await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', nextIp()).send({ phone: victim, code: '000000' }).expect(401);
    await flush();
    expect((await sql(`SELECT 1 FROM outbound_messages WHERE recipient_phone = $1 AND channel = 'sms'`, [victim])).length).toBe(smsBefore);
    // Le support supprime le compte du tiers par la voie reelle (EF-CON-04) : demande de suppression, delai de retractation echu, effacement par la retention.
    const tiers = await login(body.email as string, PW).expect(200);
    await http.delete('/v1/me').set(asUser(tiers.body.access_token)).send({ password: PW }).expect(202);
    await sql(`UPDATE account_requests SET scheduled_for = now() - interval '1 minute' WHERE user_id = $1 AND type = 'suppression'`, [attacker.id]);
    await (app.get(RetentionService) as { purgeExpiredDeletions: () => Promise<number> }).purgeExpiredDeletions();
    expect((await sql(`SELECT phone FROM users WHERE id = $1`, [attacker.id]))[0].phone).not.toBe(victim); // le numero est libere
    const o = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone: victim }).expect(200);
    const session = await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', nextIp()).send({ phone: victim, code: o.body.dev_code }).expect(200);
    const mine = trialCalls.filter((c) => c.userId === session.body.user.id);
    expect(mine).toEqual([{ source: 'otp_verify', userId: session.body.user.id }]);
    const [grant] = await sql(`SELECT phone_hmac IS NOT NULL AS has_phone FROM trial_grants WHERE user_id = $1`, [session.body.user.id]);
    expect(grant).toEqual({ has_phone: true }); // essai_demarre : aucune empreinte du numero ne la bloquait
  });
});

describe('POST /v1/auth/email/resend', () => {
  const aged = (id: string) => sql(`UPDATE signup_requests SET last_sent_at = now() - interval '2 minutes' WHERE id = $1`, [id]);

  it('nominal : nouveau lien, ancien revoque, vie bornee par la demande (un renvoi ne prolonge jamais)', async () => {
    const body = form();
    const first = await register(body).expect(202);
    await aged(body.id);
    await sql(`UPDATE signup_requests SET expires_at = now() + interval '1 hour' WHERE id = $1`, [body.id]);
    const r = await resend(body.email).expect(202);
    expect(r.body).toMatchObject({ sent: true, retry_after_s: 60 });
    expect(r.body.dev_link).toBeDefined();
    const [link] = await sql(`SELECT expires_at = (SELECT expires_at FROM signup_requests WHERE id = $1) AS bounded FROM auth_link_tokens WHERE token_hash = $2`, [body.id, sha(tokenOf(r.body.dev_link))]);
    expect(link.bounded).toBe(true); // min(now + 24 h, expires_at de la demande)
    await verify(tokenOf(first.body.dev_link)).expect(422); // ancien lien revoque
    await verify(tokenOf(r.body.dev_link)).expect(200);
    const byPhone = await resend(body.phone).expect(202); // demande terminee : rien n'est envoye, meme reponse
    expect(byPhone.body).toEqual({ sent: true, retry_after_s: 60 });
  });

  it('202 identique (forme) : identifiant inconnu, demande terminee, attente de 60 s ; rien n est envoye', async () => {
    const body = form();
    await register(body).expect(202);
    const waiting = await resend(body.email).expect(202); // moins de 60 s apres l'envoi
    const unknown = await resend(nextMail()).expect(202);
    const unknownPhone = await resend(nextPhone()).expect(202);
    for (const r of [waiting, unknown, unknownPhone]) expect(r.body).toEqual({ sent: true, retry_after_s: 60 });
  });

  it('par numero : retrouve la demande en attente', async () => {
    const body = form();
    await register(body).expect(202);
    await aged(body.id);
    const r = await resend(body.phone).expect(202);
    expect(r.body.dev_link).toBeDefined();
  });

  it('demande echue : rien n est envoye (202 identique), il faut refaire register', async () => {
    const body = form();
    await register(body).expect(202);
    await aged(body.id);
    await sql(`UPDATE signup_requests SET expires_at = now() - interval '1 minute' WHERE id = $1`, [body.id]);
    const r = await resend(body.email).expect(202);
    expect(r.body).toEqual({ sent: true, retry_after_s: 60 });
  });

  it('validation : identifiant mal forme 422 ; limite par identifiant (3 / h) : 202 silencieux ; par IP (10 / h) : 429', async () => {
    const bad = await resend('pas un identifiant').expect(422);
    expect(bad.body.error.fields.identifier).toBeDefined();
    const body = form();
    await register(body).expect(202);
    const seen: Array<string | undefined> = [];
    for (let i = 0; i < 5; i++) {
      await aged(body.id);
      seen.push((await resend(body.email, nextIp()).expect(202)).body.dev_link);
    }
    expect(seen.filter(Boolean).length).toBeLessThanOrEqual(3);
    const ip = nextIp();
    for (let i = 0; i < 10; i++) await resend(nextMail(), ip).expect(202);
    const limited = await resend(nextMail(), ip).expect(429);
    expect(limited.body.error).toMatchObject({ code: 'RATE_LIMITED', details: { rule: 'AUTH-RATE' } });
  });
});

describe('POST /v1/auth/login : compte du site', () => {
  it('inscription -> lien -> connexion 200 par numero ET par adresse ; numero non prouve, adresse prouvee', async () => {
    const { body } = await signedUp();
    for (const identifier of [body.email, body.phone, (body.email as string).toUpperCase()]) {
      const r = await login(identifier, PW).expect(200);
      expect(Object.keys(r.body).sort()).toEqual(['access_token', 'expires_in', 'refresh_token', 'token_type', 'user']);
      expect(r.body.user).toMatchObject({ phone: body.phone, has_password: true, phone_verified: false, email_verified: true, country: 'CM' });
      const me = await http.get('/v1/me').set(asUser(r.body.access_token)).expect(200);
      expect(me.body).toMatchObject({ phone_verified: false, email_verified: true });
    }
    await login(body.email as string, `${PW}x`).expect(401);
  });

  it('demande en attente : login ne la voit jamais (B2) : 401 identique avec le bon ou un mauvais mot de passe, comme pour un identifiant inconnu, jamais de session', async () => {
    const body = form();
    await register(body).expect(202);
    const [{ n: sessionsBefore }] = await sql(`SELECT count(*)::int AS n FROM refresh_tokens`);
    const right = await login(body.email, PW).expect(401);
    const wrong = await login(body.email, `${PW}x`).expect(401);
    const byPhone = await login(body.phone, PW).expect(401);
    const unknown = await login(nextMail(), PW).expect(401);
    for (const r of [wrong, byPhone, unknown]) expect(r.body).toEqual(right.body);
    expect(right.body.error.details.rule).toBe('AUTH-INVALID-CREDENTIALS');
    expect(await sql(`SELECT 1 FROM users WHERE phone = $1`, [body.phone])).toHaveLength(0);
    expect((await sql(`SELECT count(*)::int AS n FROM refresh_tokens`))[0].n).toBe(sessionsBefore);
  });

  it('login : un seul calcul scrypt dans tous les cas (hache du compte, sinon hache factice), jamais le hache d une demande', async () => {
    const hasher = app.get(PasswordHasher) as { verify: (p: string, stored: string | null) => Promise<unknown> };
    const spy = jest.spyOn(hasher, 'verify');
    try {
      const body = form();
      await register(body).expect(202);
      await login(body.email, PW).expect(401);
      expect(spy.mock.calls).toHaveLength(1);
      expect(spy.mock.calls[0][1]).toBeNull(); // le haché factice sera pris par verify(null) : jamais celui de la demande
    } finally {
      spy.mockRestore();
    }
  });

  it('un compte sans aucune preuve (ni numero ni adresse) : 403 AUTH-EMAIL-UNVERIFIED apres un mot de passe juste', async () => {
    const { body } = await signedUp();
    await sql(`UPDATE users SET email_verified_at = NULL WHERE phone = $1`, [body.phone]);
    const r = await login(body.phone as string, PW).expect(403);
    expect(r.body.error.details.rule).toBe('AUTH-EMAIL-UNVERIFIED');
  });
});

describe('DELETE /v1/me {password}', () => {
  const del = (access: string, payload: Record<string, unknown>) => http.delete('/v1/me').set(asUser(access)).send(payload);
  const siteSession = async () => {
    const { body } = await signedUp();
    const r = await login(body.email as string, PW).expect(200);
    return { access: r.body.access_token as string, userId: r.body.user.id as string };
  };

  it('nominal : un compte du site (numero non prouve, aucun code) supprime son compte avec son mot de passe : 202', async () => {
    const { access, userId } = await siteSession();
    const r = await del(access, { password: PW }).expect(202);
    expect(r.body).toMatchObject({ status: 'recue' });
    expect(await sql(`SELECT type, status FROM account_requests WHERE user_id = $1`, [userId])).toEqual([{ type: 'suppression', status: 'recue' }]);
  });

  it('refus : sans jeton 401 ; mot de passe faux 403 AUTH-CURRENT-PASSWORD ; mot de passe absent 422 ; 6 echecs : 429 AUTH-RATE', async () => {
    await http.delete('/v1/me').send({ password: PW }).expect(401);
    const { access, userId } = await siteSession();
    const missing = await del(access, {}).expect(422);
    expect(missing.body.error.fields.password).toBeDefined();
    const wrong = await del(access, { password: 'pas-le-bon-mot-de-passe' }).expect(403);
    expect(wrong.body.error).toMatchObject({ code: 'FORBIDDEN', details: { rule: 'AUTH-CURRENT-PASSWORD' } });
    for (let i = 0; i < 4; i++) await del(access, { password: 'pas-le-bon-mot-de-passe' }).expect(403);
    const locked = await del(access, { password: 'pas-le-bon-mot-de-passe' }).expect(429);
    expect(locked.body.error).toMatchObject({ code: 'RATE_LIMITED', details: { rule: 'AUTH-RATE' } });
    await del(access, { password: PW }).expect(429); // meme le bon, tant que le verrou tient (AUTH-L06)
    expect(await sql(`SELECT 1 FROM account_requests WHERE user_id = $1`, [userId])).toHaveLength(0);
  });

  it('revue A2 : password null ou vide : 422 (jamais 500), aucun echec compte, aucune demande', async () => {
    const { access, userId } = await siteSession();
    expect((await del(access, { password: null }).expect(422)).body.error.fields.password).toBeDefined();
    expect((await del(access, { password: '' }).expect(422)).body.error.fields.password).toBeDefined();
    expect(await sql(`SELECT 1 FROM account_requests WHERE user_id = $1`, [userId])).toHaveLength(0);
    await del(access, { password: PW }).expect(202); // aucun echec n'a ete compte (AUTH-L06)
  });

  it('validation : champ inconnu 422 ; un compte sans mot de passe garde la preuve par code (otp_code obligatoire)', async () => {
    const { access } = await siteSession();
    await del(access, { password: PW, extra: 1 }).expect(422);
    const phone = nextPhone();
    const o = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone }).expect(200);
    const s = await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', nextIp()).send({ phone, code: o.body.dev_code }).expect(200);
    const noProof = await del(s.body.access_token, {}).expect(422);
    expect(noProof.body.error.fields.otp_code).toBeDefined();
    const o2 = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone }).expect(200);
    await del(s.body.access_token, { otp_code: o2.body.dev_code }).expect(202);
  });
});

describe('GET /v1/countries et GET /v1/legal/texts (BE-08)', () => {
  it('pays : un element par pack pays publie avec le bloc phone, nom resolu par Accept-Language, public, cache', async () => {
    const fr = await http.get('/v1/countries').expect(200);
    expect(fr.headers['cache-control']).toContain('max-age=');
    expect(fr.body.data.length).toBeGreaterThanOrEqual(1);
    const cm = fr.body.data.find((c: { country: string }) => c.country === 'CM');
    expect(cm).toMatchObject({ country: 'CM', name: 'Cameroun', calling_code: '237', national_numbers: [{ prefixes: ['6'], length: 9 }], national_example: '6 90 00 00 01', languages: ['fr', 'en'] });
    const en = await http.get('/v1/countries').set('Accept-Language', 'en-GB,en;q=0.8').expect(200);
    expect(en.body.data.find((c: { country: string }) => c.country === 'CM').name).toBe('Cameroon');
    expect(fr.headers.etag).toBeDefined();
    await http.get('/v1/countries').set('If-None-Match', fr.headers.etag).expect(304);
  });

  it('textes : version en vigueur par type et langue (404 sans texte, 422 pour un type ou une langue hors liste)', async () => {
    const cgu = await http.get('/v1/legal/texts').query({ type: 'cgu' }).expect(200);
    expect(cgu.body).toMatchObject({ type: 'cgu', version: VERSION, lang: 'fr' });
    expect(Object.keys(cgu.body).sort()).toEqual(['body', 'lang', 'published_at', 'summary', 'title', 'type', 'version']);
    const conf = await http.get('/v1/legal/texts').query({ type: 'confidentialite', lang: 'en' }).expect(200);
    expect(conf.body).toMatchObject({ type: 'confidentialite', lang: 'en' });
    await http.get('/v1/legal/texts').query({ type: 'cookies' }).expect(422);
    await http.get('/v1/legal/texts').query({ type: 'cgu', lang: 'wo' }).expect(422);
    await http.get('/v1/legal/texts').expect(422);
    // La version rendue est celle que l'inscription accepte.
    await register(form({ consents: { cgu_confidentialite: { granted: true, text_version: cgu.body.version } } })).expect(202);
  });
});

describe('POST /v1/me/consents : canal web reserve au serveur (BE-04bis, inscription-essai 0.5.0)', () => {
  it('compte du site : channel web refuse (422 fields.channel), app accepte ; canal inconnu 422 ; sans jeton 401', async () => {
    const { body } = await signedUp();
    const s = await login(body.email as string, PW).expect(200);
    const web = await http.post('/v1/me/consents').set(asUser(s.body.access_token)).send({ scope: 'messages_whatsapp', granted: true, text_version: VERSION, channel: 'web' }).expect(422);
    expect(Object.keys(web.body.error.fields)).toEqual(['channel']);
    const ok = await http.post('/v1/me/consents').set(asUser(s.body.access_token)).send({ scope: 'messages_whatsapp', granted: true, text_version: VERSION, channel: 'app' }).expect(201);
    expect(ok.body).toMatchObject({ channel: 'app', scope: 'messages_whatsapp', granted: true });
    await http.post('/v1/me/consents').set(asUser(s.body.access_token)).send({ scope: 'messages_whatsapp', granted: true, text_version: VERSION, channel: 'sms' }).expect(422);
    await http.post('/v1/me/consents').send({ scope: 'messages_whatsapp', granted: true, text_version: VERSION, channel: 'app' }).expect(401);
  });
});

describe('purge des demandes a 24 h (SIG-L28)', () => {
  it('une demande echue est supprimee, une vivante est gardee', async () => {
    const live = form();
    const old = form();
    await register(live).expect(202);
    await register(old).expect(202);
    await sql(`UPDATE signup_requests SET expires_at = now() - interval '1 minute' WHERE id = $1`, [old.id]);
    expect(await sql(`SELECT 1 FROM auth_link_tokens WHERE signup_request_id = $1`, [old.id])).toHaveLength(1);
    const retention = app.get(RetentionService) as { purgeSignupRequests: () => Promise<number> };
    expect(await retention.purgeSignupRequests()).toBeGreaterThanOrEqual(1); // celle-ci, et les echues des autres tests
    expect((await sql(`SELECT id FROM signup_requests WHERE id = ANY($1)`, [[live.id, old.id]])).map((r) => r.id)).toEqual([live.id]);
    // Aucune adresse en clair au-dela de 24 h : le jeton de la demande purgee (colonne email) part avec elle ; celui de la demande vivante reste.
    expect(await sql(`SELECT 1 FROM auth_link_tokens WHERE signup_request_id = $1`, [old.id])).toHaveLength(0);
    expect(await sql(`SELECT 1 FROM auth_link_tokens WHERE signup_request_id = $1`, [live.id])).toHaveLength(1);
  });

  it('apres la purge, aucun numero de la demande ne subsiste nulle part (journal des messages compris, revue globale P1.4-v2)', async () => {
    const old = form();
    await register(old).expect(202);
    await flush();
    // Ligne ecrite avant le correctif (numero en clair sur l'e-mail d'inscription) : la purge doit l'anonymiser aussi.
    await sql(`INSERT INTO outbound_messages (recipient_phone, channel, template_code, status) VALUES ($1, 'email', 'auth_email_verify', 'envoye')`, [old.phone]);
    await sql(`UPDATE signup_requests SET expires_at = now() - interval '1 minute' WHERE id = $1`, [old.id]);
    const retention = app.get(RetentionService) as { purgeSignupRequests: () => Promise<number> };
    expect(await retention.purgeSignupRequests()).toBeGreaterThanOrEqual(1);
    const national = String(old.phone).slice('+237'.length); // trouve aussi la forme E.164 (+237...)
    const cols: Array<{ table_name: string; column_name: string }> = await sql(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND data_type IN ('text', 'character varying', 'jsonb', 'json')`,
    );
    const found: string[] = [];
    for (const c of cols) {
      const hit = await sql(`SELECT 1 FROM "${c.table_name}" WHERE "${c.column_name}"::text LIKE '%' || $1 || '%' LIMIT 1`, [national]);
      if (hit.length) found.push(`${c.table_name}.${c.column_name}`);
    }
    expect(found).toEqual([]);
  });
});

describe('POST /v1/auth/otp/verify : essai du compte cree par code (BE-02)', () => {
  it('compte cree par code : startTrial source otp_verify, empreinte du numero prouve ; compte sans e-mail : aucun 500', async () => {
    const phone = nextPhone();
    const o = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone }).expect(200);
    const s = await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', nextIp()).send({ phone, code: o.body.dev_code }).expect(200);
    const [grant] = await sql(`SELECT source, phone_hmac IS NOT NULL AS has_phone, email_hmac IS NULL AS no_email FROM trial_grants WHERE user_id = $1`, [s.body.user.id]);
    expect(grant).toEqual({ source: 'otp_verify', has_phone: true, no_email: true });
    // Reconnexion : l'essai n'est demande qu'a la creation et a la premiere verification (pas a chaque code).
    const before = trialCalls.length;
    const o2 = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone }).expect(200);
    await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', nextIp()).send({ phone, code: o2.body.dev_code }).expect(200);
    expect(trialCalls.length).toBe(before);
  });

  it('premiere verification d un compte invite ou importe (numero jamais prouve) : essai demande', async () => {
    const phone = nextPhone();
    const [{ id }] = await sql(`INSERT INTO users (phone, account_status, otp_verified) VALUES ($1, 'provisoire', false) RETURNING id`, [phone]);
    const o = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone }).expect(200);
    await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', nextIp()).send({ phone, code: o.body.dev_code }).expect(200);
    expect(trialCalls.filter((c) => c.userId === id)).toEqual([{ source: 'otp_verify', userId: id }]);
  });

  it('validation : code mal forme 422 ; code faux 401 sans essai', async () => {
    const phone = nextPhone();
    await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone }).expect(200);
    await http.post('/v1/auth/otp/verify').send({ phone, code: 'abc' }).expect(422);
    const before = trialCalls.length;
    await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', nextIp()).send({ phone, code: '000000' }).expect(401);
    expect(trialCalls.length).toBe(before);
  });
});

describe('compte du site et numero non prouve (E-1, E-2, Q-MDP-01, Q-BEMDP07-04)', () => {
  it('E-1 : un code valide demande AVANT l inscription ne connecte pas le compte du site : 401, aucune session, code non consomme, phone_verified_at nul', async () => {
    const phone = nextPhone();
    const o = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone }).expect(200);
    expect(o.body.dev_code).toBeDefined(); // numero sans compte : vrai code
    const { body } = await signedUp({ phone }); // un tiers s'inscrit ensuite avec ce numero
    const [{ n: sessions }] = await sql(`SELECT count(*)::int AS n FROM refresh_tokens`);
    const r = await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', nextIp()).send({ phone, code: o.body.dev_code }).expect(401);
    expect(r.body.error).toMatchObject({ code: 'UNAUTHENTICATED', message: 'Code invalide' });
    expect(r.body.access_token).toBeUndefined();
    expect((await sql(`SELECT count(*)::int AS n FROM refresh_tokens`))[0].n).toBe(sessions);
    expect((await sql(`SELECT phone_verified_at, otp_verified FROM users WHERE phone = $1`, [body.phone]))[0]).toEqual({ phone_verified_at: null, otp_verified: false });
    expect(await sql(`SELECT 1 FROM otp_codes WHERE phone = $1 AND consumed_at IS NOT NULL`, [phone])).toHaveLength(0);
    // Meme refus qu'un code faux.
    const wrong = await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', nextIp()).send({ phone, code: '000001' }).expect(401);
    expect(wrong.body).toEqual(r.body);
  });

  it('E-1 : DELETE /me par code (confirmOtp) ne contourne pas non plus : compte du site sans mot de passe = 401', async () => {
    const { body } = await signedUp();
    const s = await login(body.email as string, PW).expect(200);
    await sql(`UPDATE users SET password_hash = NULL WHERE phone = $1`, [body.phone]); // compte du site sans mot de passe (cas limite)
    const o = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone: body.phone }).expect(200);
    expect(o.body.dev_code).toBeUndefined(); // code leurre
    await http.delete('/v1/me').set(asUser(s.body.access_token)).send({ otp_code: '123456' }).expect(401);
    expect(await sql(`SELECT 1 FROM account_requests WHERE user_id = (SELECT id FROM users WHERE phone = $1)`, [body.phone])).toHaveLength(0);
  });

  it('E-2 : aucun SMS ni WhatsApp vers un numero non prouve (journal « ignore » sans numero) ; l e-mail et le code de connexion partent', async () => {
    const { body } = await signedUp();
    const [{ id }] = await sql(`SELECT id FROM users WHERE phone = $1`, [body.phone]);
    const messaging = app.get(MessagingService) as { send: (i: Record<string, unknown>) => Promise<{ status: string; recipient_phone: string }> };
    const base = { phone: body.phone, text: 'Rappel : vaccin', lang: 'fr', user_id: id };
    for (const channel of ['sms', 'whatsapp']) {
      for (const template_code of ['rappel_j0', 'avis_preavis']) {
        const r = await messaging.send({ ...base, channel, template_code });
        expect(r.status).toBe('ignore');
        expect(r.recipient_phone).toBe('-');
      }
    }
    expect(await sql(`SELECT 1 FROM outbound_messages WHERE recipient_phone = $1 AND channel IN ('sms','whatsapp') AND template_code <> 'otp_sms'`, [body.phone])).toHaveLength(0);
    expect((await messaging.send({ ...base, channel: 'sms', template_code: 'otp_sms' })).status).not.toBe('ignore'); // le code de connexion est la preuve
    expect((await messaging.send({ ...base, channel: 'email', email: body.email, subject: 's', template_code: 'auth_password_changed' })).status).not.toBe('ignore');
    // Un numero prouve recoit ses rappels.
    const phone = nextPhone();
    const o = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone }).expect(200);
    const s = await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', nextIp()).send({ phone, code: o.body.dev_code }).expect(200);
    expect((await messaging.send({ phone, text: 'Rappel', lang: 'fr', user_id: s.body.user.id, channel: 'sms', template_code: 'rappel_j0' })).status).not.toBe('ignore');
  });
});

describe('POST /v1/auth/email/verify : actions apercu, confirmer, refuser (M2, A-1)', () => {
  const verifyRaw = (payload: Record<string, unknown>, ip = nextIp()) => http.post('/v1/auth/email/verify').set('X-Forwarded-For', ip).send(payload);

  it('apercu : ne consomme rien, rend le numero masque, l initiale et l heure ; le lien reste confirmable', async () => {
    const body = form({ phone: nextPhone(), full_name: 'awa Mballa' });
    const r = await register(body).expect(202);
    const token = tokenOf(r.body.dev_link);
    const one = await act(token, 'apercu').expect(200);
    const two = await act(token, 'apercu').expect(200);
    expect(two.body).toEqual(one.body);
    expect(Object.keys(one.body).sort()).toEqual(['name_initial', 'phone_masked', 'purpose', 'requested_at']);
    expect(one.body).toMatchObject({ purpose: 'inscription', name_initial: 'A' });
    expect(one.body.phone_masked).toMatch(/^\+[0-9]{1,4} [\u2022 ]*\u2022[\u2022 ]*[0-9]{2}$/);
    expect(one.body.phone_masked.startsWith('+237 ')).toBe(true);
    expect(one.body.phone_masked.endsWith((body.phone as string).slice(-2))).toBe(true);
    const shown = (one.body.phone_masked as string).replace(/\D/g, '');
    expect(shown).toBe(`237${(body.phone as string).slice(-2)}`); // aucun autre chiffre
    expect(Date.parse(one.body.requested_at)).not.toBeNaN();
    expect(JSON.stringify(one.body)).not.toContain(body.email as string);
    expect((await sql(`SELECT consumed_at FROM auth_link_tokens WHERE signup_request_id = $1`, [body.id]))[0].consumed_at).toBeNull();
    await verify(token).expect(200);
    const gone = await act(token, 'apercu').expect(422); // lien consomme
    expect(gone.body.error.details.rule).toBe('AUTH-LINK-INVALID');
  });

  it('forme : l action est obligatoire ; confirmer exige le mot de passe ; apercu et refuser l interdisent (422)', async () => {
    const r = await register(form()).expect(202);
    const token = tokenOf(r.body.dev_link);
    expect((await verifyRaw({ token }).expect(422)).body.error.fields.action).toBeDefined();
    expect((await verifyRaw({ token, action: 'detruire' }).expect(422)).body.error.fields.action).toBeDefined();
    expect((await verifyRaw({ token, action: 'confirmer' }).expect(422)).body.error.fields.password).toBeDefined();
    expect((await verifyRaw({ token, action: 'apercu', password: PW }).expect(422)).body.error.fields.password).toBeDefined();
    expect((await verifyRaw({ token, action: 'refuser', password: PW }).expect(422)).body.error.fields.password).toBeDefined();
    expect((await sql(`SELECT consumed_at FROM auth_link_tokens WHERE signup_request_id = $1`, [r.body.id]))[0].consumed_at).toBeNull();
  });

  it('confirmer avec un mauvais mot de passe : 403 AUTH-SIGNUP-PASSWORD, lien NON consomme, aucun compte ; la 5e erreur revoque le lien', async () => {
    const body = form();
    const r = await register(body).expect(202);
    const token = tokenOf(r.body.dev_link);
    const first = await verify(token, nextIp(), 'pas-le-bon-mot-de-passe').expect(403);
    expect(first.body.error).toMatchObject({ code: 'FORBIDDEN', details: { rule: 'AUTH-SIGNUP-PASSWORD', attempts_left: 4 } });
    expect(first.body.error.message).toContain('mot de passe choisi');
    expect(await sql(`SELECT 1 FROM users WHERE phone = $1`, [body.phone])).toHaveLength(0);
    expect((await sql(`SELECT consumed_at, revoked_at FROM auth_link_tokens WHERE signup_request_id = $1`, [body.id]))[0]).toEqual({ consumed_at: null, revoked_at: null });
    for (let left = 3; left >= 0; left--) {
      const e = await verify(token, nextIp(), 'pas-le-bon-mot-de-passe').expect(403);
      expect(e.body.error.details.attempts_left).toBe(left);
    }
    const dead = await verify(token).expect(422); // revoque : meme le bon mot de passe ne sert plus
    expect(dead.body.error.details.rule).toBe('AUTH-LINK-INVALID');
  });

  it('revue A1 : 5 echecs puis renvoi d un lien neuf : le compteur repart a zero (4 restantes au premier echec), le bon mot de passe confirme', async () => {
    const body = form();
    const r = await register(body).expect(202);
    const token = tokenOf(r.body.dev_link);
    for (let left = 4; left >= 0; left--) expect((await verify(token, nextIp(), 'pas-le-bon-mot-de-passe').expect(403)).body.error.details.attempts_left).toBe(left);
    expect((await verify(token).expect(422)).body.error.details.rule).toBe('AUTH-LINK-INVALID');
    await sql(`UPDATE signup_requests SET last_sent_at = now() - interval '2 minutes' WHERE id = $1`, [body.id]); // attente de 60 s entre deux envois ecoulee
    const again = await resend(body.email as string).expect(202);
    expect(again.body.dev_link).toBeDefined();
    expect((await sql(`SELECT email_attempts FROM signup_requests WHERE id = $1`, [body.id]))[0].email_attempts).toBe(0);
    const fresh = tokenOf(again.body.dev_link);
    expect((await verify(fresh, nextIp(), 'pas-le-bon-mot-de-passe').expect(403)).body.error.details.attempts_left).toBe(4);
    expect((await verify(fresh).expect(200)).body.status).toBe('compte_cree');
  });

  it('securite f-1 : 15 essais faux au plus par demande, tous liens confondus : au 16e (lien neuf) 403 attempts_left 0, demande close, plus aucun lien', async () => {
    const body = form();
    let link = (await register(body).expect(202)).body.dev_link as string;
    // Les limites d'envoi par adresse (3 / 15 min) sont levees entre deux renvois ; le compteur cumule (sig:pwtotal:*) est garde.
    const liftSendLimits = async () => {
      const r = new Redis(TEST_REDIS as string);
      const keys = (await r.keys('*')).filter((k) => !k.startsWith('sig:pwtotal:'));
      if (keys.length) await r.del(...keys);
      r.disconnect();
      await sql(`UPDATE signup_requests SET last_sent_at = now() - interval '2 minutes' WHERE id = $1`, [body.id]);
    };
    for (let round = 0; round < 3; round++) {
      for (let left = 4; left >= 0; left--) expect((await verify(tokenOf(link), nextIp(), 'pas-le-bon-mot-de-passe').expect(403)).body.error.details.attempts_left).toBe(left);
      await liftSendLimits();
      link = (await resend(body.email as string).expect(202)).body.dev_link as string;
      expect(link).toBeDefined();
    }
    // 4e lien, compteur par lien a zero, mais 15 essais deja faits : refus sans calcul, meme avec le bon mot de passe.
    const capped = await verify(tokenOf(link)).expect(403);
    expect(capped.body.error.details).toEqual({ rule: 'AUTH-SIGNUP-PASSWORD', attempts_left: 0 });
    expect((await sql(`SELECT step, password_hash FROM signup_requests WHERE id = $1`, [body.id]))[0]).toEqual({ step: 'expiree', password_hash: null });
    expect((await verify(tokenOf(link)).expect(422)).body.error.details.rule).toBe('AUTH-LINK-INVALID');
    await liftSendLimits();
    expect((await resend(body.email as string).expect(202)).body.dev_link).toBeUndefined(); // demande close : aucun lien neuf
    expect(await sql(`SELECT 1 FROM users WHERE phone = $1`, [body.phone])).toHaveLength(0);
  });

  it('revue A1 : 12 essais faux en parallele ne font jamais plus de 5 calculs scrypt ; compteur borne a 5, lien revoque', async () => {
    const body = form();
    const r = await register(body).expect(202);
    const token = tokenOf(r.body.dev_link);
    const hasher = app.get(PasswordHasher) as { verify: (p: string, h: string) => Promise<unknown> };
    const spy = jest.spyOn(hasher, 'verify');
    try {
      const all = await Promise.all(Array.from({ length: 12 }, () => verify(token, nextIp(), 'pas-le-bon-mot-de-passe')));
      // Chaque reponse est un refus du mot de passe (403, au plus 5 avec des essais restants) ou un lien deja revoque (422) : jamais un compte.
      for (const a of all) expect([403, 422]).toContain(a.status);
      expect(all.filter((a) => a.status === 403 && a.body.error.details.attempts_left > 0).length).toBeLessThanOrEqual(4);
      expect(spy.mock.calls.length).toBeLessThanOrEqual(5);
    } finally {
      spy.mockRestore();
    }
    expect((await sql(`SELECT email_attempts FROM signup_requests WHERE id = $1`, [body.id]))[0].email_attempts).toBe(5);
    expect((await verify(token).expect(422)).body.error.details.rule).toBe('AUTH-LINK-INVALID');
    expect(await sql(`SELECT 1 FROM users WHERE phone = $1`, [body.phone])).toHaveLength(0);
  });

  it('revue A2 : password null ou vide sur confirmer : 422 (jamais 500), lien non consomme ; null sur apercu = absent', async () => {
    const r = await register(form()).expect(202);
    const token = tokenOf(r.body.dev_link);
    expect((await verifyRaw({ token, action: 'confirmer', password: null }).expect(422)).body.error.fields.password).toBeDefined();
    expect((await verifyRaw({ token, action: 'confirmer', password: '' }).expect(422)).body.error.fields.password).toBeDefined();
    expect((await sql(`SELECT consumed_at, revoked_at FROM auth_link_tokens WHERE signup_request_id = $1`, [r.body.id]))[0]).toEqual({ consumed_at: null, revoked_at: null });
    expect((await sql(`SELECT email_attempts FROM signup_requests WHERE id = $1`, [r.body.id]))[0].email_attempts).toBe(0);
    await verifyRaw({ token, action: 'apercu', password: null }).expect(200);
    await verify(token).expect(200);
  });

  it('refuser : consomme le lien sans rien creer, demande_refusee ; la demande passe expiree ; confirmer ensuite : 422', async () => {
    const body = form();
    const r = await register(body).expect(202);
    const token = tokenOf(r.body.dev_link);
    const refused = await act(token, 'refuser').expect(200);
    expect(refused.body).toEqual({ status: 'demande_refusee', trial: null, trial_last_day: null });
    expect(await sql(`SELECT 1 FROM users WHERE phone = $1`, [body.phone])).toHaveLength(0);
    expect((await sql(`SELECT step, outcome, password_hash FROM signup_requests WHERE id = $1`, [body.id]))[0]).toEqual({ step: 'expiree', outcome: null, password_hash: null });
    expect((await verify(token).expect(422)).body.error.details.rule).toBe('AUTH-LINK-INVALID');
    expect((await act(token, 'refuser').expect(422)).body.error.details.rule).toBe('AUTH-LINK-INVALID');
  });

  it('occupation de l adresse par un tiers : la victime recoit son propre lien, refuse celui du tiers, s inscrit ; le tiers ne confirme jamais sans le mot de passe de sa demande', async () => {
    const victimMail = nextMail();
    // Le tiers s'inscrit avec l'adresse de la victime, son propre numero et son propre mot de passe.
    const thief = form({ email: victimMail, password: 'mot-de-passe-du-tiers-1' });
    const t = await register(thief).expect(202);
    // La victime, qui recoit ce lien dans sa boite : l'apercu montre un numero qui n'est pas le sien ; elle le refuse.
    const wrongPw = await verify(tokenOf(t.body.dev_link), nextIp(), PW).expect(403); // elle ne connait pas le mot de passe du tiers
    expect(wrongPw.body.error.details.rule).toBe('AUTH-SIGNUP-PASSWORD');
    expect(await sql(`SELECT 1 FROM users WHERE lower(email) = $1`, [victimMail])).toHaveLength(0);
    await act(tokenOf(t.body.dev_link), 'refuser').expect(200);
    // Puis elle s'inscrit elle-meme : son lien n'a pas ete revoque par le tiers, ni l'inverse.
    const mine = form({ email: victimMail });
    const m = await register(mine).expect(202);
    expect(m.body.dev_link).toBeDefined();
    const ok = await verify(tokenOf(m.body.dev_link)).expect(200);
    expect(ok.body.status).toBe('compte_cree');
  });

  it('un tiers qui connait le numero ne peut pas faire confirmer : sans le jeton ni le mot de passe de la demande, rien', async () => {
    const victim = form();
    const r = await register(victim).expect(202);
    await verify('C'.repeat(43), nextIp(), PW).expect(422); // jeton deviné
    const probe = await sql(`SELECT 1 FROM users WHERE phone = $1`, [victim.phone]);
    expect(probe).toHaveLength(0);
    // Meme avec le jeton, un autre mot de passe (celui d'un tiers qui connait numero et adresse) echoue.
    await verify(tokenOf(r.body.dev_link), nextIp(), 'mot-de-passe-devine-par-un-tiers').expect(403);
    expect(await sql(`SELECT 1 FROM users WHERE phone = $1`, [victim.phone])).toHaveLength(0);
  });
});

describe('POST /v1/auth/email/resend : un lien par demande vivante (A-2)', () => {
  it('deux demandes vivantes pour la meme adresse : un lien neuf pour chacune, les anciens revoques, 3 au plus', async () => {
    const email = nextMail();
    const a = await register(form({ email })).expect(202);
    const b = await register(form({ email })).expect(202);
    await sql(`UPDATE signup_requests SET last_sent_at = now() - interval '2 minutes' WHERE email_norm = $1`, [email]);
    const r = await resend(email).expect(202);
    expect(r.body).toMatchObject({ sent: true, retry_after_s: 60 });
    await flush();
    const live = await sql(`SELECT signup_request_id FROM auth_link_tokens WHERE purpose = 'email_verify' AND revoked_at IS NULL AND consumed_at IS NULL AND signup_request_id = ANY($1) ORDER BY created_at`, [[a.body.id, b.body.id]]);
    expect(live.map((l) => l.signup_request_id).sort()).toEqual([a.body.id, b.body.id].sort()); // un lien vivant par demande
    await verify(tokenOf(a.body.dev_link)).expect(422); // les anciens liens sont revoques
    await verify(tokenOf(b.body.dev_link)).expect(422);
    expect((await mails('auth_email_verify')).length).toBeGreaterThanOrEqual(4); // 2 a l'inscription, 2 au renvoi
    // Chaque nouveau lien exige le mot de passe de SA demande.
    const links = await sql(`SELECT count(*)::int AS n FROM auth_link_tokens WHERE signup_request_id = ANY($1) AND revoked_at IS NULL AND consumed_at IS NULL`, [[a.body.id, b.body.id]]);
    expect(links[0].n).toBe(2);
  });

  it('plus de 3 demandes vivantes : seules les 3 plus recentes recoivent un lien neuf', async () => {
    const phone = nextPhone();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await register(form({ phone, email: nextMail() }), nextIp()).expect(202)).body.id);
    await sql(`INSERT INTO signup_requests (id, body_hash, phone, phone_range, email, email_norm, locale, country, step, expires_at, created_at)
               VALUES ($1, 'x', $2, $3, 'ancienne@ferme-a.cm', 'ancienne@ferme-a.cm', 'fr', 'CM', 'email', now() + interval '1 hour', now() - interval '1 hour')`, [randomUUID(), phone, phone.slice(0, -3)]);
    await sql(`UPDATE signup_requests SET last_sent_at = now() - interval '2 minutes' WHERE phone = $1`, [phone]);
    await resend(phone).expect(202);
    const sent = await sql(`SELECT r.email FROM auth_link_tokens t JOIN signup_requests r ON r.id = t.signup_request_id WHERE r.phone = $1 AND t.revoked_at IS NULL AND t.consumed_at IS NULL`, [phone]);
    expect(sent.map((x) => x.email)).not.toContain('ancienne@ferme-a.cm'); // la plus ancienne n'a pas de lien
    expect(sent).toHaveLength(3);
  });
});

describe('inscription fermee : SIGNUP-CLOSED et signup_open (Q-WEB-MDP-12)', () => {
  /** La fermeture ne vient que de la production (textes non valides, bascule absente ou future) : l'e2e force la fonction commune. */
  const closeSignup = (open: boolean) => jest.spyOn(app.get(SignupService) as { isOpen: () => boolean }, 'isOpen').mockReturnValue(open);
  afterEach(() => jest.restoreAllMocks());

  it('fermee : 422 BUSINESS_RULE SIGNUP-CLOSED, MEME reponse pour un corps valide, invalide ou vide, avant toute validation ; aucune cle Redis, aucune demande', async () => {
    closeSignup(false);
    const [{ n: before }] = await sql(`SELECT count(*)::int AS n FROM signup_requests`);
    const bodies: unknown[] = [form(), { phone: 'pas un numero', email: 'x' }, {}, form({ password: 'court' }), form({ extra: 1 })];
    const answers = [];
    for (const b of bodies) answers.push((await register(b as Record<string, unknown>).expect(422)).body);
    for (const a of answers) expect(a).toEqual(answers[0]);
    expect(answers[0]).toEqual({ error: { code: 'BUSINESS_RULE', message: "L'inscription ouvre bientôt.", details: { rule: 'SIGNUP-CLOSED' } } });
    expect(await redisKeys('sig:*')).toEqual([]);
    expect(await redisKeys('mail:*')).toEqual([]);
    expect((await sql(`SELECT count(*)::int AS n FROM signup_requests`))[0].n).toBe(before);
  });

  it('fermee : email/verify et email/resend ne changent pas (une demande deja faite se confirme)', async () => {
    const body = form();
    const r = await register(body).expect(202);
    closeSignup(false);
    await resend(body.email).expect(202);
    await verify(tokenOf(r.body.dev_link)).expect(200);
  });

  it('GET /countries : signup_open obligatoire, vrai hors production, faux quand l inscription est fermee ; l ETag change ; cache 60 s au plus', async () => {
    const open = await http.get('/v1/countries').expect(200);
    expect(open.body.signup_open).toBe(true);
    expect(open.headers['cache-control']).toContain('max-age=60');
    closeSignup(false);
    const closed = await http.get('/v1/countries').expect(200);
    expect(closed.body.signup_open).toBe(false);
    expect(closed.body.data).toEqual(open.body.data);
    expect(closed.headers.etag).not.toBe(open.headers.etag);
    await http.get('/v1/countries').set('If-None-Match', open.headers.etag).expect(200); // l'ancien ETag ne valide plus la reponse fermee
  });

  it('ouverte : comportement normal (202)', async () => {
    closeSignup(true);
    await register(form()).expect(202);
  });
});

describe('preuve tardive et essai sans poivre (M-2, f-d)', () => {
  afterEach(() => {
    trialMode = 'ok';
  });

  it('M-2 : le numero prouve par un code s ajoute a la ligne d essai du compte ; apres suppression du compte, un second essai est refuse avec le meme numero', async () => {
    const phone = nextPhone();
    // Compte invite (numero jamais prouve) qui a deja un essai fonde sur une autre empreinte.
    const [{ id }] = await sql(`INSERT INTO users (phone, account_status, otp_verified) VALUES ($1, 'provisoire', false) RETURNING id`, [phone]);
    await sql(`INSERT INTO trial_grants (email_hmac, hash_key_id, user_id, trial_code, source) VALUES ($1, 'test', $2, 'essai', 'email_verify')`, [sha(`email:${id}`), id]);
    const o = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone }).expect(200);
    const s = await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', nextIp()).send({ phone, code: o.body.dev_code }).expect(200);
    expect((await sql(`SELECT phone_hmac IS NOT NULL AS has_phone FROM trial_grants WHERE user_id = $1`, [id]))[0].has_phone).toBe(true);
    // Suppression reelle du compte (code, delai de retractation echu, retention), puis nouveau compte par code avec le meme numero.
    const del = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone }).expect(200);
    await http.delete('/v1/me').set(asUser(s.body.access_token)).send({ otp_code: del.body.dev_code }).expect(202);
    await sql(`UPDATE account_requests SET scheduled_for = now() - interval '1 minute' WHERE user_id = $1 AND type = 'suppression'`, [id]);
    await (app.get(RetentionService) as { purgeExpiredDeletions: () => Promise<number> }).purgeExpiredDeletions();
    const o2 = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone }).expect(200);
    const again = await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', nextIp()).send({ phone, code: o2.body.dev_code }).expect(200);
    expect(trialResults.filter((r) => r.userId === again.body.user.id)).toEqual([{ userId: again.body.user.id, outcome: 'essai_deja_utilise' }]);
  });

  it.each(['nopepper', 'sqlerror'] as const)('f-d (%s) : email/verify cree le compte sans essai (essai_indisponible) et otp/verify connecte : jamais de 500', async (mode) => {
    trialMode = mode;
    const { body, confirmed } = await signedUp();
    expect(confirmed.body).toEqual({ status: 'compte_cree', trial: 'essai_indisponible', trial_last_day: null });
    const [u] = await sql(`SELECT id, email_verified_at IS NOT NULL AS ev FROM users WHERE phone = $1`, [body.phone]);
    expect(u.ev).toBe(true);
    expect(await sql(`SELECT 1 FROM trial_grants WHERE user_id = $1`, [u.id])).toHaveLength(0);
    expect(await sql(`SELECT 1 FROM consents WHERE user_id = $1`, [u.id])).not.toHaveLength(0); // le reste de la transaction est valide
    const phone = nextPhone();
    const o = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone }).expect(200);
    const s = await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', nextIp()).send({ phone, code: o.body.dev_code }).expect(200);
    expect(s.body.access_token).toBeDefined();
    expect(await sql(`SELECT 1 FROM trial_grants WHERE user_id = $1`, [s.body.user.id])).toHaveLength(0);
  });
});
