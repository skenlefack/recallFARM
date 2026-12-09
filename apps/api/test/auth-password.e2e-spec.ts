/**
 * D-13, ADR-020 (phase console), de bout en bout sur TEST_DATABASE_URL et TEST_REDIS_URL (bases jetables) :
 * POST /auth/login, /auth/password/forgot, /auth/password/reset, /me/password, la garde (jeton emis avant password_changed_at),
 * les limites AUTH-L01 a L06, GET /me enrichi. Adaptateur e-mail : simulateur (aucun envoi reel). Parametres scrypt abaisses (ln 14, p 1)
 * pour la duree des tests : les parametres du contrat (ln 15, p 3) sont prouves par password-hash.spec.ts et migration/format ci-dessous.
 */
import { spawnSync } from 'child_process';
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
  OTP_NEW_NUMBER_SMS_DAILY_CAP: '100',
  OTP_EMAIL_PER_1H: '50',
  OTP_EMAIL_PER_24H: '100',
  AUTH_SCRYPT_LN: '14',
  AUTH_SCRYPT_P: '1',
  AUTH_DEV_ECHO_LINKS: 'true',
  // Les comptes de ce fichier sont des comptes « d'avant P1.4 » (adresse posee par l'exploitation, jamais verifiee) : created_at < SIGNUP_CUTOVER_AT (Q-MDP-18).
  SIGNUP_CUTOVER_AT: '2999-01-01T00:00:00Z',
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
const { setAccountEmail } = require('../src/users/set-email');
const { TokenService } = require('../src/common/auth');
const { PasswordHasher } = require('../src/users/password-hasher.service');
const { RetentionService } = require('../src/users/retention.service');
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let ipCounter = 10;
const nextIp = () => `198.51.100.${ipCounter++}`;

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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const login = (identifier: string, password: string, ip = nextIp()) => http.post('/v1/auth/login').set('X-Forwarded-For', ip).send({ identifier, password });
const forgot = (identifier: string, ip = nextIp()) => http.post('/v1/auth/password/forgot').set('X-Forwarded-For', ip).send({ identifier });
const reset = (token: string, password: string, ip = nextIp()) => http.post('/v1/auth/password/reset').set('X-Forwarded-For', ip).send({ token, password });
const tokenOf = (link: string) => link.split('#t=')[1];

/** Compte cree par un code (anciennes applications), puis session par code. */
async function codeSession(phone: string) {
  const r = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone }).expect(200);
  return (await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', nextIp()).send({ phone, code: r.body.dev_code }).expect(200)).body;
}
const asUser = (access: string) => ({ Authorization: `Bearer ${access}` });

/** Donne un mot de passe par le parcours complet « oublie » (lien rendu en dev_link). */
async function givePassword(identifier: string, password: string) {
  const f = await forgot(identifier).expect(202);
  expect(f.body.dev_link).toBeDefined();
  await reset(tokenOf(f.body.dev_link), password).expect(200);
}

const ADMIN = '+237690990001';
const ADMIN_MAIL = 'Admin.Pwd@Exemple-Ferme.cm';
const OLD = '+237690990002'; // ancien compte par code, sans adresse
const MAILED = '+237690990003'; // adresse, sans mot de passe
const SUSPENDED = '+237690990004';
const STRANGER = '+237690990099';
const PW = 'ferme-du-lac-2026';
let adminId: string;

beforeAll(async () => {
  reloadConfig();
  if (TEST_REDIS) {
    const r = new Redis(TEST_REDIS);
    await r.flushdb(); // Redis jetable : jamais celui d'un autre projet
    r.disconnect();
  }
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query(RESET_SQL);
  await c.end();
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app.init();
  await runSeed(app);
  http = request(app.getHttpServer());
  for (const phone of [ADMIN, OLD, MAILED, SUSPENDED]) await codeSession(phone);
  const owner = new Client({ connectionString: appUrl(TEST_DB) });
  await owner.connect();
  await setAccountEmail(owner, { phone: ADMIN, email: ADMIN_MAIL, execute: true, operator: 'e2e-ops' });
  await setAccountEmail(owner, { phone: MAILED, email: 'sans.mdp@exemple-ferme.cm', execute: true, operator: 'e2e-ops' });
  await owner.end();
  await sql(`UPDATE users SET platform_roles = '{platform_admin}' WHERE phone = $1`, [ADMIN]);
  adminId = (await sql('SELECT id FROM users WHERE phone = $1', [ADMIN]))[0].id;
});

afterAll(async () => {
  await app?.close();
});

/** Les demandes de lien sont limitees a 3 / h par identifiant (AUTH-L07) : chaque test repart de compteurs vides (Redis jetable). */
beforeEach(async () => {
  if (!TEST_REDIS) throw new Error('TEST_REDIS_URL requis (Redis jetable) : les limites AUTH-L* vivent dans Redis');
  const r = new Redis(TEST_REDIS);
  const keys = await r.keys('auth:fg:*');
  if (keys.length) await r.del(...keys);
  r.disconnect();
});

describe('migration 025 appliquee (comptes existants)', () => {
  it('les comptes prouves par un code ont phone_verified_at, aucun mot de passe', async () => {
    const rows = await sql('SELECT phone_verified_at IS NOT NULL AS pv, password_hash IS NOT NULL AS hp FROM users WHERE phone = $1', [OLD]);
    expect(rows).toEqual([{ pv: true, hp: false }]);
  });
});

describe('POST /v1/auth/login', () => {
  it('validation : forme de l identifiant et mot de passe obligatoires (422), jamais la politique', async () => {
    const bad = await login('pas un identifiant', 'x').expect(422);
    expect(bad.body.error).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(bad.body.error.fields.identifier).toBeDefined();
    await http.post('/v1/auth/login').send({ identifier: ADMIN }).expect(422);
    await http.post('/v1/auth/login').send({ identifier: ADMIN, password: 'a', extra: 1 }).expect(422);
    // Un mot de passe trop court n'est pas une erreur de politique a la connexion : 401.
    await login(ADMIN, 'a').expect(401);
  });

  it('refus : compte inconnu, compte sans mot de passe et mot de passe faux rendent la MEME 401', async () => {
    const unknown = await login(STRANGER, 'whatever-123').expect(401);
    const noPassword = await login(OLD, 'whatever-123').expect(401);
    const byMail = await login('sans.mdp@exemple-ferme.cm', 'whatever-123').expect(401);
    expect(unknown.body).toEqual(noPassword.body);
    expect(unknown.body).toEqual(byMail.body);
    expect(unknown.body.error).toMatchObject({ code: 'UNAUTHENTICATED', details: { rule: 'AUTH-INVALID-CREDENTIALS' } });
    expect(unknown.body.error.message).toContain('Mot de passe oublié');
  });

  it('nominal : oubli puis reinitialisation, puis connexion par numero ET par adresse (meme reponse que otp/verify)', async () => {
    await givePassword(ADMIN, PW);
    const viaPhone = await login(ADMIN, PW).expect(200);
    const viaMail = await login(ADMIN_MAIL, PW).expect(200); // casse de l'adresse sans effet
    for (const r of [viaPhone, viaMail]) {
      expect(Object.keys(r.body).sort()).toEqual(['access_token', 'expires_in', 'refresh_token', 'token_type', 'user']);
      expect(r.body).toMatchObject({ token_type: 'Bearer', user: { id: adminId, phone: ADMIN, has_password: true, phone_verified: true } });
      expect(JSON.stringify(r.body)).not.toContain('$scrypt$');
    }
    // Le jeton d'acces sert, et porte auth_time.
    const me = await http.get('/v1/me').set(asUser(viaPhone.body.access_token)).expect(200);
    expect(me.body).toMatchObject({ id: adminId, has_password: true });
    const claims = JSON.parse(Buffer.from(viaPhone.body.access_token.split('.')[1], 'base64url').toString());
    expect(typeof claims.auth_time).toBe('number');
    // Ligne d'audit sans mot de passe ni jeton.
    const audit = await sql("SELECT action, diff FROM audit_log WHERE entity = 'users' AND entity_id = $1 AND diff->>'event' = 'login' LIMIT 1", [adminId]);
    expect(audit).toEqual([{ action: 'access', diff: { field: 'password', event: 'login' } }]);
    // Le haché est au format versionne du contrat.
    const [{ password_hash: stored }] = await sql('SELECT password_hash FROM users WHERE id = $1', [adminId]);
    expect(stored).toMatch(/^\$scrypt\$v=1\$ln=14,r=8,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
  });

  it('mot de passe faux : 401 ; compte suspendu : 401 si faux, 403 AUTH-ACCOUNT-INACTIVE seulement si juste', async () => {
    await login(ADMIN, `${PW}x`).expect(401);
    await sql(`UPDATE users SET email = 'suspendu@exemple-ferme.cm' WHERE phone = $1`, [SUSPENDED]);
    await givePassword(SUSPENDED, 'suspendu-mais-vrai-1');
    await sql(`UPDATE users SET account_status = 'suspendu' WHERE phone = $1`, [SUSPENDED]);
    await login(SUSPENDED, 'faux-faux-faux-1').expect(401);
    const inactive = await login(SUSPENDED, 'suspendu-mais-vrai-1').expect(403);
    expect(inactive.body.error).toMatchObject({ code: 'FORBIDDEN', details: { rule: 'AUTH-ACCOUNT-INACTIVE' } });
  });

  it('numero non prouve (phone_verified_at nul) : 403 AUTH-EMAIL-UNVERIFIED seulement apres un mot de passe juste', async () => {
    await givePassword(MAILED, 'compte-non-prouve-1');
    // Aucune preuve : ni numero ni adresse. Depuis C24 (auth-mot-de-passe 0.4.0, BE-MDP-04bis), un reset par lien e-mail plus haut dans cette suite a
    // prouve l'adresse de MAILED (email_verified_at pose) : elle est retiree aussi pour retrouver l'etat « aucune preuve ».
    const [{ email_verified_at: provenAt }] = await sql('SELECT email_verified_at FROM users WHERE phone = $1', [MAILED]);
    await sql('UPDATE users SET phone_verified_at = NULL, email_verified_at = NULL WHERE phone = $1', [MAILED]);
    await login(MAILED, 'mauvais-mauvais-1').expect(401);
    const r = await login(MAILED, 'compte-non-prouve-1').expect(403);
    expect(r.body.error.details.rule).toBe('AUTH-EMAIL-UNVERIFIED');
    await sql('UPDATE users SET phone_verified_at = now(), email_verified_at = $2 WHERE phone = $1', [MAILED, provenAt]);
    await login(MAILED, 'compte-non-prouve-1').expect(200);
  });

  it('rehachage : un haché aux anciens parametres est refait a la connexion reussie, sans fermer les sessions', async () => {
    const before = (await sql('SELECT password_hash, password_changed_at FROM users WHERE id = $1', [adminId]))[0];
    process.env.AUTH_SCRYPT_LN = '15';
    reloadConfig();
    try {
      await login(ADMIN, PW).expect(200);
    } finally {
      process.env.AUTH_SCRYPT_LN = '14';
      reloadConfig();
    }
    const after = (await sql('SELECT password_hash, password_changed_at FROM users WHERE id = $1', [adminId]))[0];
    expect(before.password_hash).toContain('ln=14');
    expect(after.password_hash).toContain('ln=15');
    expect(after.password_changed_at).toEqual(before.password_changed_at);
    await login(ADMIN, PW).expect(200); // le nouveau haché est relu (ln lu dans la chaine)
  });
});

describe('limites de connexion AUTH-L01 a L04 (429 sans oracle, avant le hachage)', () => {
  it('AUTH-L01 : 5 echecs pour un identifiant et une IP, puis 429 AUTH-RATE ; une autre IP passe ; identique pour un compte inconnu', async () => {
    const ip = nextIp();
    for (let i = 0; i < 5; i++) await login(OLD, 'faux-faux-faux-1', ip).expect(401);
    const blocked = await login(OLD, 'faux-faux-faux-1', ip).expect(429);
    expect(blocked.body.error).toMatchObject({ code: 'RATE_LIMITED', details: { rule: 'AUTH-RATE' } });
    expect(blocked.body.error.details.retry_after_s).toBeGreaterThan(0);
    expect(blocked.body.error.details.retry_after_s).toBeLessThanOrEqual(900);
    // Compte inconnu : exactement la meme reponse apres 5 echecs.
    const ip2 = nextIp();
    for (let i = 0; i < 5; i++) await login(STRANGER, 'faux-faux-faux-1', ip2).expect(401);
    const blockedUnknown = await login(STRANGER, 'faux-faux-faux-1', ip2).expect(429);
    expect(Object.keys(blockedUnknown.body.error.details).sort()).toEqual(Object.keys(blocked.body.error.details).sort());
    expect(blockedUnknown.body.error.message).toBe(blocked.body.error.message);
    // Une autre IP n'est pas touchee par L01.
    await login(OLD, 'faux-faux-faux-1', nextIp()).expect(401);
  });

  it('AUTH-L02 : 10 echecs toutes IP puis verrou ; une reinitialisation efface les compteurs (le titulaire a toujours une sortie)', async () => {
    // Le verrou tombe a la dixieme erreur cumulee (les tests precedents en ont deja compte quelques-unes) : on pousse jusqu'au 429.
    let refused = 0;
    for (let i = 0; i < 12 && !refused; i++) {
      const r = await login(ADMIN, 'faux-faux-faux-1', nextIp());
      if (r.status === 429) refused = i + 1;
      else expect(r.status).toBe(401);
    }
    expect(refused).toBeGreaterThan(0);
    const locked = await login(ADMIN, PW, nextIp()).expect(429); // meme le BON mot de passe : verrou
    expect(locked.body.error.details.rule).toBe('AUTH-RATE');
    expect(locked.body.error.details.retry_after_s).toBeGreaterThan(14 * 60);
    expect(locked.body.error.details.retry_after_s).toBeLessThanOrEqual(15 * 60);
    // Sortie : « Mot de passe oublie » reste ouvert, la reinitialisation efface le verrou.
    const f = await forgot(ADMIN).expect(202);
    await reset(tokenOf(f.body.dev_link), 'apres-le-verrou-2026').expect(200);
    await login(ADMIN, 'apres-le-verrou-2026', nextIp()).expect(200);
  });
});

describe('POST /v1/auth/password/forgot', () => {
  it('202 identique dans tous les cas : compte avec adresse, par numero, sans adresse, inconnu', async () => {
    const withMail = await forgot('sans.mdp@exemple-ferme.cm').expect(202);
    const byPhone = await forgot(MAILED).expect(202);
    const noMail = await forgot(OLD).expect(202);
    const unknown = await forgot(STRANGER).expect(202);
    const unknownMail = await forgot('inconnu@exemple-ferme.cm').expect(202);
    for (const r of [withMail, byPhone]) expect(r.body).toMatchObject({ sent: true, retry_after_s: 60, dev_link: expect.stringContaining('https://app.exemple.test/compte/nouveau-mot-de-passe#t=') });
    for (const r of [noMail, unknown, unknownMail]) expect(r.body).toEqual({ sent: true, retry_after_s: 60 });
    // Le lien n'est jamais journalise ni stocke en clair : seul le haché SHA-256 est en base.
    const token = tokenOf(byPhone.body.dev_link);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const rows = await sql(`SELECT token_hash, delivery, expires_at - created_at AS ttl FROM auth_link_tokens WHERE user_id = (SELECT id FROM users WHERE phone = $1) AND revoked_at IS NULL AND consumed_at IS NULL`, [MAILED]);
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0].token_hash).not.toContain(token);
    expect(rows[0]).toMatchObject({ delivery: 'email', ttl: { hours: 1 } });
    // Rien pour les cas sans compte actif avec adresse.
    expect(await sql(`SELECT 1 FROM auth_link_tokens t JOIN users u ON u.id = t.user_id WHERE u.phone = ANY($1)`, [[OLD, STRANGER]])).toHaveLength(0);
    // Un e-mail part (journal : canal email, jamais l'adresse), le nouveau lien a revoque le precedent.
    await flush();
    const mails = await sql(`SELECT template_code, status, provider FROM outbound_messages WHERE recipient_phone = $1 AND template_code = 'auth_password_reset'`, [MAILED]);
    expect(mails.length).toBeGreaterThanOrEqual(1);
    expect(mails[0]).toEqual({ template_code: 'auth_password_reset', status: 'envoye', provider: 'simulator' });
    expect(JSON.stringify(await sql("SELECT * FROM outbound_messages WHERE template_code = 'auth_password_reset'"))).not.toMatch(/sans\.mdp@/i);
  });

  it('validation : identifiant mal forme 422, champ en trop 422', async () => {
    const r = await forgot('pas un identifiant').expect(422);
    expect(r.body.error.fields.identifier).toBeDefined();
    await http.post('/v1/auth/password/forgot').send({ identifier: ADMIN, channel: 'sms' }).expect(422);
    await http.post('/v1/auth/password/forgot').send({}).expect(422);
  });

  it('AUTH-L07 : au dela de 3 demandes / h pour un identifiant, 202 identique mais rien n est envoye ; 10 / h par IP : 429', async () => {
    const id = 'limite.l07@exemple-ferme.cm';
    await sql(`INSERT INTO users (phone, email, country, account_status, otp_verified, phone_verified_at) VALUES ('+237690990050', $1, 'CM', 'actif', true, now())`, [id]);
    const links: Array<string | undefined> = [];
    for (let i = 0; i < 5; i++) links.push((await forgot(id).expect(202)).body.dev_link);
    expect(links.map((l) => !!l)).toEqual([true, true, true, false, false]);
    // Au dela de la limite, le lien deja envoye (le 3e) n'est PAS revoque : un tiers ne peut pas l'annuler en insistant.
    const open = await sql(`SELECT 1 FROM auth_link_tokens t JOIN users u ON u.id = t.user_id WHERE u.email = $1 AND t.consumed_at IS NULL AND t.revoked_at IS NULL`, [id]);
    expect(open).toHaveLength(1);
    await reset(tokenOf(links[2] as string), 'lien-apres-la-limite-1').expect(200);
    const ip = nextIp();
    for (let i = 0; i < 10; i++) await forgot(`x${i}@exemple-ferme.cm`, ip).expect(202);
    await forgot('x11@exemple-ferme.cm', ip).expect(429);
  });
});

describe('POST /v1/auth/password/reset', () => {
  it('validation : jeton mal forme 422 ; politique refusee 422 AUTH-PASSWORD-POLICY et le lien reste utilisable', async () => {
    await http.post('/v1/auth/password/reset').send({ token: 'court', password: PW }).expect(422);
    await http.post('/v1/auth/password/reset').send({ token: 'a'.repeat(43) }).expect(422);
    const f = await forgot(ADMIN).expect(202);
    const token = tokenOf(f.body.dev_link);
    const short = await reset(token, 'abc').expect(422);
    expect(short.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { rule: 'AUTH-PASSWORD-POLICY', reason: 'too_short' } });
    expect(short.body.error.fields.password).toBeDefined();
    const common = await reset(token, 'Motdepasse').expect(422);
    expect(common.body.error.details.reason).toBe('too_common');
    const ident = await reset(token, ADMIN.replace('+', '')).expect(422);
    expect(ident.body.error.details.reason).toBe('contains_identifier');
    const long = await reset(token, 'x'.repeat(129)).expect(422);
    expect(long.body.error.details.reason).toBe('too_long');
    await reset(token, 'le-lien-reste-valable-1').expect(200);
  });

  it('refus : jeton inconnu, usage unique, lien remplace par un plus recent : meme 422 AUTH-LINK-INVALID', async () => {
    const unknown = await reset('A'.repeat(43), PW).expect(422);
    expect(unknown.body.error).toMatchObject({ code: 'BUSINESS_RULE', details: { rule: 'AUTH-LINK-INVALID' } });
    const first = tokenOf((await forgot(ADMIN).expect(202)).body.dev_link);
    const second = tokenOf((await forgot(MAILED).expect(202)).body.dev_link);
    const newest = tokenOf((await forgot(ADMIN).expect(202)).body.dev_link);
    const replaced = await reset(first, PW).expect(422);
    expect(replaced.body).toEqual(unknown.body);
    await reset(newest, 'lien-le-plus-recent-1').expect(200);
    const used = await reset(newest, 'lien-le-plus-recent-2').expect(422);
    expect(used.body).toEqual(unknown.body);
    await reset(second, 'deuxieme-compte-ok-1').expect(200); // le lien d'un AUTRE compte n'est pas touche
  });

  it('expire : 422 ; deux utilisations simultanees : une seule reussit (UPDATE ... RETURNING atomique)', async () => {
    const t = tokenOf((await forgot(ADMIN).expect(202)).body.dev_link);
    await sql(`UPDATE auth_link_tokens SET expires_at = now() - interval '1 second' WHERE user_id = $1 AND consumed_at IS NULL AND revoked_at IS NULL`, [adminId]);
    await reset(t, 'jeton-expire-2026').expect(422);
    const t2 = tokenOf((await forgot(ADMIN).expect(202)).body.dev_link);
    const [a, b] = await Promise.all([reset(t2, 'course-gagnee-aaaa-1'), reset(t2, 'course-gagnee-bbbb-2')]);
    expect([a.status, b.status].sort()).toEqual([200, 422]);
  });

  it('AUTH-L09 : 20 liens invalides par heure et par IP, puis 429', async () => {
    const ip = nextIp();
    for (let i = 0; i < 20; i++) await reset('B'.repeat(43), PW, ip).expect(422);
    const r = await reset('B'.repeat(43), PW, ip).expect(429);
    expect(r.body.error.details.rule).toBe('AUTH-RATE');
  });

  it('effets : sessions fermees (refresh revoques, jeton d acces emis avant refuse), autres liens revoques, e-mail et audit', async () => {
    await givePassword(ADMIN, 'avant-la-reinit-2026');
    const session = (await login(ADMIN, 'avant-la-reinit-2026').expect(200)).body;
    await http.get('/v1/me').set(asUser(session.access_token)).expect(200);
    const pending = await forgot(ADMIN).expect(202);
    const other = await forgot(ADMIN_MAIL).expect(202); // remplace `pending`
    await sleep(1100); // la garde compare des secondes entieres
    await reset(tokenOf(other.body.dev_link), 'apres-la-reinit-2026').expect(200);
    await reset(tokenOf(pending.body.dev_link), 'apres-la-reinit-2027').expect(422);
    await http.get('/v1/me').set(asUser(session.access_token)).expect(401);
    await http.post('/v1/auth/refresh').send({ refresh_token: session.refresh_token }).expect(401);
    expect(await sql('SELECT 1 FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL', [adminId])).toHaveLength(0);
    await login(ADMIN, 'avant-la-reinit-2026').expect(401);
    await login(ADMIN, 'apres-la-reinit-2026').expect(200);
    await flush();
    expect((await sql(`SELECT 1 FROM outbound_messages WHERE recipient_phone = $1 AND template_code = 'auth_password_changed'`, [ADMIN])).length).toBeGreaterThanOrEqual(1);
    const audit = await sql(`SELECT diff FROM audit_log WHERE entity = 'users' AND entity_id = $1 AND diff->>'event' = 'reset' ORDER BY id DESC LIMIT 1`, [adminId]);
    expect(audit[0].diff).toEqual({ field: 'password', event: 'reset', delivery: 'email' });
    expect(JSON.stringify(await sql('SELECT diff FROM audit_log WHERE entity = $1', ['users']))).not.toMatch(/\$scrypt\$|[A-Za-z0-9_-]{43}/);
  });
});

describe('POST /v1/me/password', () => {
  let session: { access_token: string; refresh_token: string };

  it('autorisation : sans jeton 401', async () => {
    await http.post('/v1/me/password').send({ current_password: 'a', new_password: 'un-nouveau-mot-2026' }).expect(401);
  });

  it('validation : nouveau mot de passe absent 422 ; champ en trop 422 ; politique 422 ; ancien obligatoire 422', async () => {
    session = (await login(ADMIN, 'apres-la-reinit-2026').expect(200)).body;
    const h = asUser(session.access_token);
    await http.post('/v1/me/password').set(h).send({ current_password: 'apres-la-reinit-2026' }).expect(422);
    await http.post('/v1/me/password').set(h).send({ new_password: 'un-nouveau-mot-2026', extra: true }).expect(422);
    const policy = await http.post('/v1/me/password').set(h).send({ current_password: 'apres-la-reinit-2026', new_password: 'azertyuiop' }).expect(422);
    expect(policy.body.error).toMatchObject({ details: { rule: 'AUTH-PASSWORD-POLICY', reason: 'too_common' } });
    expect(policy.body.error.fields.new_password).toBeDefined();
    const noCurrent = await http.post('/v1/me/password').set(h).send({ new_password: 'un-nouveau-mot-2026' }).expect(422);
    expect(noCurrent.body.error.fields.current_password).toBeDefined();
  });

  it('refus : ancien mot de passe faux 403 AUTH-CURRENT-PASSWORD (session intacte), puis AUTH-L06 : 5 echecs et 429', async () => {
    const h = asUser(session.access_token);
    for (let i = 0; i < 5; i++) {
      const r = await http.post('/v1/me/password').set(h).send({ current_password: 'faux-faux-faux-1', new_password: 'un-nouveau-mot-2026' }).expect(403);
      expect(r.body.error).toMatchObject({ code: 'FORBIDDEN', details: { rule: 'AUTH-CURRENT-PASSWORD' } });
    }
    await http.get('/v1/me').set(h).expect(200);
    const blocked = await http.post('/v1/me/password').set(h).send({ current_password: 'apres-la-reinit-2026', new_password: 'un-nouveau-mot-2026' }).expect(429);
    expect(blocked.body.error.details.rule).toBe('AUTH-RATE');
  });

  it('nominal : un compte reinitialise (limite effacee), nouvelle paire, autres sessions fermees', async () => {
    // Les limites du compte se levent par la reinitialisation : on rejoue sur un autre compte pour ne pas attendre 15 min.
    await givePassword(MAILED, 'mailed-mot-de-passe-1');
    const a = (await login(MAILED, 'mailed-mot-de-passe-1').expect(200)).body;
    const b = (await login(MAILED, 'mailed-mot-de-passe-1').expect(200)).body; // un autre appareil
    await sleep(1100);
    const changed = await http
      .post('/v1/me/password')
      .set(asUser(a.access_token))
      .send({ current_password: 'mailed-mot-de-passe-1', new_password: 'mailed-mot-de-passe-2' })
      .expect(200);
    expect(Object.keys(changed.body).sort()).toEqual(['access_token', 'expires_in', 'refresh_token', 'token_type', 'user']);
    await http.get('/v1/me').set(asUser(changed.body.access_token)).expect(200); // la nouvelle paire sert tout de suite
    await http.get('/v1/me').set(asUser(a.access_token)).expect(401);
    await http.get('/v1/me').set(asUser(b.access_token)).expect(401);
    await http.post('/v1/auth/refresh').send({ refresh_token: b.refresh_token }).expect(401);
    await http.post('/v1/auth/refresh').send({ refresh_token: changed.body.refresh_token }).expect(200);
    await login(MAILED, 'mailed-mot-de-passe-1').expect(401);
    await login(MAILED, 'mailed-mot-de-passe-2').expect(200);
  });

  it('premier mot de passe d un ancien compte par code : sans ancien, session de moins de 15 min ; AUTH-NO-PASSWORD, AUTH-REAUTH-REQUIRED', async () => {
    const s = await codeSession(OLD);
    const h = asUser(s.access_token);
    const noPw = await http.post('/v1/me/password').set(h).send({ current_password: 'inutile-1234', new_password: 'premier-mot-de-passe-1' }).expect(422);
    expect(noPw.body.error).toMatchObject({ code: 'BUSINESS_RULE', details: { rule: 'AUTH-NO-PASSWORD' } });
    // Session ancienne (auth_time il y a 20 min) ou issue d'un rafraichissement (pas d'auth_time) : reconnexion exigee.
    const tokens = app.get(TokenService);
    const old = await tokens.signAccess({ id: s.user.id, phone: OLD, platform_roles: [] }, Math.floor(Date.now() / 1000) - 20 * 60);
    const stale = await http.post('/v1/me/password').set(asUser(old)).send({ new_password: 'premier-mot-de-passe-1' }).expect(403);
    expect(stale.body.error).toMatchObject({ code: 'FORBIDDEN', details: { rule: 'AUTH-REAUTH-REQUIRED' } });
    const refreshed = (await http.post('/v1/auth/refresh').send({ refresh_token: s.refresh_token }).expect(200)).body;
    await http.post('/v1/me/password').set(asUser(refreshed.access_token)).send({ new_password: 'premier-mot-de-passe-1' }).expect(403);
    const ok = await http.post('/v1/me/password').set(h).send({ new_password: 'premier-mot-de-passe-1' }).expect(200);
    expect(ok.body.user).toMatchObject({ has_password: true, phone_verified: true });
    await login(OLD, 'premier-mot-de-passe-1').expect(200);
  });
});

describe('canal e-mail des codes (OTP_EMAIL_ENABLED)', () => {
  it('coupe : la reponse est la meme, aucun code n est envoye par e-mail (leurre)', async () => {
    const before = (await sql(`SELECT count(*)::int AS n FROM outbound_messages WHERE channel = 'email' AND template_code = 'otp_email'`))[0].n;
    process.env.OTP_EMAIL_ENABLED = 'false';
    reloadConfig();
    try {
      const r = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone: ADMIN, channel: 'email' }).expect(200);
      expect(r.body).toMatchObject({ sent: true, retry_after_s: 60 });
      expect(r.body.dev_code).toBeUndefined();
      await flush();
    } finally {
      delete process.env.OTP_EMAIL_ENABLED;
      reloadConfig();
    }
    expect((await sql(`SELECT count(*)::int AS n FROM outbound_messages WHERE channel = 'email' AND template_code = 'otp_email'`))[0].n).toBe(before);
    const on = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone: ADMIN, channel: 'email' }).expect(200);
    expect(on.body.dev_code).toBeDefined();
  });
});

describe('accounts:password-link (la vraie commande, sur la base jetable)', () => {
  const run = (args: string[], env: Record<string, string | undefined> = {}) =>
    spawnSync(process.execPath, ['-r', 'ts-node/register/transpile-only', 'src/scripts/password-link.ts', ...args], {
      cwd: join(__dirname, '..'),
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: appUrl(TEST_DB), PUBLIC_APP_URL: 'https://app.exemple.test', ...env },
      timeout: 60_000,
    });
  const COMMAND_ADMIN = '+237690990020';

  beforeAll(async () => {
    await codeSession(COMMAND_ADMIN);
    await sql(`UPDATE users SET platform_roles = '{platform_admin}' WHERE phone = $1`, [COMMAND_ADMIN]);
  });

  it('simulation par defaut : exit 0, aucun jeton cree, aucun lien', async () => {
    const r = run(['--phone', COMMAND_ADMIN]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('SIMULATION');
    expect(r.stdout).toContain('platform_admin');
    expect(r.stdout).toContain('sans adresse');
    expect(r.stdout).not.toContain('#t=');
    expect(await sql(`SELECT 1 FROM auth_link_tokens t JOIN users u ON u.id = t.user_id WHERE u.phone = $1`, [COMMAND_ADMIN])).toHaveLength(0);
  });

  it('--execute : lien affiche une seule fois ; jeton hache a 30 min (operator) ; audit sans jeton ; le lien sert une fois pour choisir le mot de passe', async () => {
    const r = run(['--phone', COMMAND_ADMIN, '--execute', '--operator', 'Ops E2E']);
    expect(r.status).toBe(0);
    const link = r.stdout.split('\n').find((l) => l.startsWith('https://app.exemple.test/compte/nouveau-mot-de-passe#t=')) as string;
    expect(link).toBeDefined();
    const token = tokenOf(link);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.stdout.split(token).length - 1).toBe(1); // une seule fois sur la sortie
    expect(r.stderr).not.toContain(token);
    const rows = await sql(
      `SELECT t.delivery, t.operator, t.token_hash, t.expires_at - t.created_at AS ttl FROM auth_link_tokens t JOIN users u ON u.id = t.user_id WHERE u.phone = $1 AND t.consumed_at IS NULL AND t.revoked_at IS NULL`,
      [COMMAND_ADMIN],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ delivery: 'operator', operator: 'Ops E2E', ttl: { minutes: 30 } });
    expect(rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    const audit = await sql(`SELECT actor_id, actor_role, diff FROM audit_log WHERE diff->>'source' = 'accounts:password-link'`);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_id: null, actor_role: 'exploitation', diff: { field: 'password', action: 'reset_link_issued', operator: 'Ops E2E', ttl_min: 30 } });
    expect(JSON.stringify(await sql('SELECT * FROM audit_log'))).not.toContain(token);
    // Un second lien revoque le premier (un seul lien ouvert).
    const second = run(['--phone', COMMAND_ADMIN, '--execute', '--operator', 'Ops E2E', '--ttl-min', '5']);
    expect(second.status).toBe(0);
    const newer = tokenOf(second.stdout.split('\n').find((l) => l.startsWith('https://')) as string);
    await reset(token, 'mot-de-passe-via-la-commande').expect(422); // revoque
    await reset(newer, 'mot-de-passe-via-la-commande').expect(200);
    await reset(newer, 'mot-de-passe-via-la-commande').expect(422); // usage unique
    await login(COMMAND_ADMIN, 'mot-de-passe-via-la-commande').expect(200);
  });

  it('--attest-phone : un administrateur jamais prouve par un code (otp_verified faux) ne se connecte qu apres attestation, tracee dans l audit', async () => {
    const PROD_LIKE = '+237690990030';
    await sql(`INSERT INTO users (phone, country, account_status, otp_verified, platform_roles) VALUES ($1, 'CM', 'actif', false, '{platform_admin}')`, [PROD_LIKE]);
    const sim = run(['--phone', PROD_LIKE]);
    expect(sim.stdout).toContain('numero jamais prouve');
    expect(run(['--phone', PROD_LIKE, '--attest-phone']).status).toBe(64); // sans --execute
    const without = run(['--phone', PROD_LIKE, '--execute', '--operator', 'Ops E2E']);
    expect(without.stdout).toContain('403');
    await reset(tokenOf(without.stdout.split('\n').find((l) => l.startsWith('https://')) as string), 'admin-sans-attestation-1').expect(200);
    const refused = await login(PROD_LIKE, 'admin-sans-attestation-1').expect(403);
    expect(refused.body.error.details.rule).toBe('AUTH-EMAIL-UNVERIFIED');
    const attested = run(['--phone', PROD_LIKE, '--execute', '--operator', 'Ops E2E', '--attest-phone']);
    expect(attested.status).toBe(0);
    expect(attested.stdout).toContain('ATTESTE');
    expect((await sql('SELECT phone_verified_at IS NOT NULL AS pv FROM users WHERE phone = $1', [PROD_LIKE]))[0].pv).toBe(true);
    const audit = await sql(`SELECT diff FROM audit_log WHERE diff->>'source' = 'accounts:password-link' AND diff->>'attested_phone' = 'true'`);
    expect(audit).toHaveLength(1);
    expect(audit[0].diff).toMatchObject({ operator: 'Ops E2E', attested_phone: true });
    await login(PROD_LIKE, 'admin-sans-attestation-1').expect(200);
  });

  it('refus (exit 2) : compte sans role de plateforme, inconnu, suspendu ; usage (exit 64) : options, duree, PUBLIC_APP_URL ; erreur inattendue (exit 1)', async () => {
    const farmer = run(['--phone', OLD, '--execute', '--operator', 'Ops E2E']);
    expect(farmer.status).toBe(2);
    expect(farmer.stderr).toContain('not_platform_account');
    expect(run(['--phone', STRANGER]).status).toBe(2);
    expect(run(['--phone', '0690']).status).toBe(2);
    expect(run(['--email', 'inconnu@exemple-ferme.cm']).status).toBe(2);
    await sql(`UPDATE users SET account_status = 'suspendu' WHERE phone = $1`, [COMMAND_ADMIN]);
    expect(run(['--phone', COMMAND_ADMIN]).status).toBe(2);
    await sql(`UPDATE users SET account_status = 'actif' WHERE phone = $1`, [COMMAND_ADMIN]);
    expect(run([]).status).toBe(64);
    expect(run(['--phone', COMMAND_ADMIN, '--execute']).status).toBe(64);
    expect(run(['--phone', COMMAND_ADMIN, '--ttl-min', '4']).status).toBe(64);
    expect(run(['--phone', COMMAND_ADMIN, '--ttl-min', '61']).status).toBe(64);
    expect(run(['--phone', COMMAND_ADMIN, '--bogus']).status).toBe(64);
    expect(run(['--phone', COMMAND_ADMIN], { PUBLIC_APP_URL: '' }).status).toBe(64);
    expect(run(['--phone', COMMAND_ADMIN], { DATABASE_URL: '' }).status).toBe(64);
    const down = run(['--phone', COMMAND_ADMIN], { DATABASE_URL: 'postgres://recallfarm:secret-db-password@127.0.0.1:1/none' });
    expect(down.status).toBe(1);
    expect(down.stderr).toContain('erreur inattendue');
    expect(down.stderr).not.toContain('secret-db-password');
  });
});

describe('course login / reinitialisation (relecteur M1)', () => {
  const RACE = '+237690990040';
  const RACE_MAIL = 'course@exemple-ferme.cm';

  beforeAll(async () => {
    await sql(`INSERT INTO users (phone, email, country, account_status, otp_verified, phone_verified_at) VALUES ($1, $2, 'CM', 'actif', true, now())`, [RACE, RACE_MAIL]);
    await givePassword(RACE, 'avant-la-course-2026');
  });

  it('un mot de passe remplace pendant le hachage du login n ouvre aucune session : 401, aucun refresh token vivant', async () => {
    const hasher = app.get(PasswordHasher);
    const real = hasher.scrypt;
    let entered!: () => void;
    const inside = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let first = true;
    hasher.scrypt = async (pw, salt, len, o) => {
      if (first) {
        first = false;
        entered();
        await gate; // le login est « au milieu » de la verification scrypt
      }
      return real(pw, salt, len, o);
    };
    try {
      const pending = login(RACE, 'avant-la-course-2026');
      const settled = pending.then((r) => r);
      await inside;
      const f = await forgot(RACE).expect(202);
      await reset(tokenOf(f.body.dev_link), 'apres-la-course-2026').expect(200);
      release();
      const r = await settled;
      expect(r.status).toBe(401);
      expect(r.body.error.details.rule).toBe('AUTH-INVALID-CREDENTIALS');
    } finally {
      hasher.scrypt = real;
    }
    expect(await sql(`SELECT 1 FROM refresh_tokens WHERE user_id = (SELECT id FROM users WHERE phone = $1) AND revoked_at IS NULL`, [RACE])).toHaveLength(0);
    await login(RACE, 'apres-la-course-2026').expect(200);
  });

  it('/auth/refresh refuse un refresh token emis avant password_changed_at, meme non revoque', async () => {
    const [{ id }] = await sql('SELECT id FROM users WHERE phone = $1', [RACE]);
    const tokens = app.get(TokenService);
    const stale = await tokens.signRefresh(id);
    await sql(`INSERT INTO refresh_tokens (id, user_id, expires_at) VALUES ($1, $2, $3)`, [stale.jti, id, stale.expiresAt]);
    await sleep(1100);
    const f = await forgot(RACE).expect(202);
    await reset(tokenOf(f.body.dev_link), 'encore-un-autre-2026').expect(200);
    await sql('UPDATE refresh_tokens SET revoked_at = NULL WHERE id = $1', [stale.jti]); // la ligne n'est PAS revoquee : seule la date compte
    await http.post('/v1/auth/refresh').send({ refresh_token: stale.token }).expect(401);
    const fresh = (await login(RACE, 'encore-un-autre-2026').expect(200)).body;
    await http.post('/v1/auth/refresh').send({ refresh_token: fresh.refresh_token }).expect(200);
  });
});

describe('purge des jetons de lien echus (relecteur M3)', () => {
  it('RetentionService.purgeLinkTokens supprime les jetons echus depuis plus de 7 jours (consommes ou non), garde les autres', async () => {
    const [{ id }] = await sql('SELECT id FROM users WHERE phone = $1', [ADMIN]);
    const add = (hash: string, expires: string, consumed = false) =>
      sql(`INSERT INTO auth_link_tokens (purpose, user_id, token_hash, expires_at, consumed_at) VALUES ('password_reset', $1, $2, now() + $3::interval, ${consumed ? 'now()' : 'NULL'})`, [id, hash, expires]);
    await add('purge-vieux-1', '-8 days');
    await add('purge-vieux-2', '-30 days', true);
    await add('purge-recent', '-6 days');
    await add('purge-futur', '1 hour');
    const purged = await app.get(RetentionService).purgeLinkTokens();
    expect(purged).toBeGreaterThanOrEqual(2);
    const left = (await sql(`SELECT token_hash FROM auth_link_tokens WHERE token_hash LIKE 'purge-%' ORDER BY 1`)).map((r) => r.token_hash);
    expect(left).toEqual(['purge-futur', 'purge-recent']);
  });
});

describe('lien envoye a une ancienne adresse (relecteur m5)', () => {
  const PHONE = '+237690990051';
  const run = (args: string[]) =>
    spawnSync(process.execPath, ['-r', 'ts-node/register/transpile-only', 'src/scripts/password-link.ts', ...args], {
      cwd: join(__dirname, '..'),
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: appUrl(TEST_DB), PUBLIC_APP_URL: 'https://app.exemple.test' },
      timeout: 60_000,
    });
  beforeAll(async () => {
    await sql(`INSERT INTO users (phone, email, country, account_status, otp_verified, phone_verified_at, platform_roles) VALUES ($1, 'ancienne@exemple-ferme.cm', 'CM', 'actif', true, now(), '{ops}')`, [PHONE]);
  });

  it('accounts:set-email revoque les liens e-mail ouverts ; un changement d adresse hors commande rend le lien inutilisable ; un lien d exploitation reste valable', async () => {
    const owner = new Client({ connectionString: appUrl(TEST_DB) });
    await owner.connect();
    try {
      const old = tokenOf((await forgot(PHONE).expect(202)).body.dev_link);
      await setAccountEmail(owner, { phone: PHONE, email: 'nouvelle@exemple-ferme.cm', execute: true, operator: 'e2e-ops' });
      expect(await sql(`SELECT 1 FROM auth_link_tokens t JOIN users u ON u.id = t.user_id WHERE u.phone = $1 AND t.revoked_at IS NULL AND t.consumed_at IS NULL`, [PHONE])).toHaveLength(0);
      await reset(old, 'ancienne-adresse-2026').expect(422);
      // Changement d'adresse par SQL (la commande n'a pas servi) : le jeton garde l'ancienne adresse, il est refuse quand meme.
      const second = tokenOf((await forgot(PHONE).expect(202)).body.dev_link);
      await sql(`UPDATE users SET email = 'encore-une-autre@exemple-ferme.cm' WHERE phone = $1`, [PHONE]);
      await reset(second, 'ancienne-adresse-2026').expect(422);
      // Un lien d'exploitation n'est lie a aucune adresse.
      const op = run(['--phone', PHONE, '--execute', '--operator', 'Ops E2E']);
      expect(op.status).toBe(0);
      await sql(`UPDATE users SET email = 'derniere@exemple-ferme.cm' WHERE phone = $1`, [PHONE]);
      await reset(tokenOf(op.stdout.split('\n').find((l) => l.startsWith('https://')) as string), 'lien-exploitation-2026').expect(200);
    } finally {
      await owner.end();
    }
  });

  it('le jeton garde l adresse telle qu en base : une adresse qui ne differe que par la casse n est plus la meme (lien refuse)', async () => {
    const token = tokenOf((await forgot(PHONE).expect(202)).body.dev_link);
    expect((await sql(`SELECT t.email = u.email AS same FROM auth_link_tokens t JOIN users u ON u.id = t.user_id WHERE u.phone = $1 AND t.consumed_at IS NULL AND t.revoked_at IS NULL`, [PHONE]))[0].same).toBe(true);
    await sql(`UPDATE users SET email = upper(email) WHERE phone = $1`, [PHONE]);
    await reset(token, 'adresse-changee-2026').expect(422);
  });
});

describe('garde brute des mots de passe et adresse normalisee (relecteur m3, m4)', () => {
  it('meme garde partout : 4096 caracteres bruts (login : 401, jamais 422) ; 4097 : 422 ; la politique juge 128 apres NFKC', async () => {
    await login(ADMIN, 'x'.repeat(4096)).expect(401);
    await login(ADMIN, 'x'.repeat(4097)).expect(422);
    await http.post('/v1/auth/password/reset').send({ token: 'A'.repeat(43), password: 'x'.repeat(4097) }).expect(422);
  });

  it('la politique juge 128 apres NFKC, sur un vrai lien : 129 pleine chasse refuse (too_long), plus de 128 bruts mais 70 apres NFKC admis', async () => {
    const token = tokenOf((await forgot(ADMIN).expect(202)).body.dev_link);
    const long = await reset(token, '\uFF41'.repeat(129)).expect(422); // 129 a pleine chasse = 129 apres NFKC
    expect(long.body.error.details).toMatchObject({ rule: 'AUTH-PASSWORD-POLICY', reason: 'too_long' });
    const composed = 'e\u0301'.repeat(70); // 140 points de code bruts, 70 apres NFKC
    expect([...composed].length).toBeGreaterThan(128);
    await reset(token, composed).expect(200); // le lien est reste utilisable apres le refus
    await login(ADMIN, composed.normalize('NFKC')).expect(200);
  });

  it('une adresse stockee avec des majuscules : la reinitialisation efface bien le verrou pose sur l identifiant en minuscules', async () => {
    const PHONE = '+237690990060';
    await sql(`INSERT INTO users (phone, email, country, account_status, otp_verified, phone_verified_at) VALUES ($1, 'Mixte.Casse@Exemple-Ferme.cm', 'CM', 'actif', true, now())`, [PHONE]);
    let locked = false;
    for (let i = 0; i < 12 && !locked; i++) locked = (await login('mixte.casse@exemple-ferme.cm', 'faux-faux-faux-1')).status === 429;
    expect(locked).toBe(true);
    const f = await forgot('mixte.casse@exemple-ferme.cm').expect(202);
    await reset(tokenOf(f.body.dev_link), 'apres-le-verrou-casse-1').expect(200);
    await login('MIXTE.casse@exemple-ferme.cm', 'apres-le-verrou-casse-1').expect(200);
  });
});
