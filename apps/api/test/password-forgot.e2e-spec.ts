/**
 * BE-MDP-04ter (Q-MDP-18, TRANCHEE par le PO) : POST /v1/auth/password/forgot n'envoie le lien qu'a l'adresse d'un compte actif dont
 * email_verified_at est non nul, OU d'un compte d'AVANT l'inscription P1.4 (users.created_at < SIGNUP_CUTOVER_AT) tant que personne d'autre n'a prouve
 * l'adresse ; sinon rien, 202 identique. POST /v1/auth/register n'est ouvert que si SIGNUP_CUTOVER_AT est posee et passee.
 * Postgres et Redis jetables (TEST_DATABASE_URL, TEST_REDIS_URL). E-mails : simulateur.
 */
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import Redis from 'ioredis';
import { RESET_SQL, appUrl } from './db-harness';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const TEST_REDIS = process.env.TEST_REDIS_URL;
const CUTOVER = '2026-06-01T00:00:00Z';
Object.assign(process.env, {
  NODE_ENV: 'test',
  TZ: 'Africa/Douala',
  DATABASE_URL: TEST_DB,
  SCHEDULER_ENABLED: 'false',
  THROTTLE_LIMIT: '100000',
  AUTH_SCRYPT_LN: '14',
  AUTH_SCRYPT_P: '1',
  AUTH_DEV_ECHO_LINKS: 'true',
  SIGNUP_CUTOVER_AT: CUTOVER,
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
const { KvService } = require('../src/common/kv.service');
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let ipCounter = 10;
const nextIp = () => `198.51.${100 + Math.floor(ipCounter / 250)}.${ipCounter++ % 250}`;
let counter = 100;
const sql = async (q: string, params: unknown[] = []) => {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  try {
    return (await c.query(q, params)).rows;
  } finally {
    await c.end();
  }
};
const setEnv = (name: string, value: string | undefined) => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  reloadConfig();
};
const forgot = (identifier: string) => http.post('/v1/auth/password/forgot').set('X-Forwarded-For', nextIp()).send({ identifier });
const reset = (token: string, password: string) => http.post('/v1/auth/password/reset').set('X-Forwarded-For', nextIp()).send({ token, password });
const tokenOf = (link: string) => link.split('#t=')[1];
const flush = () => new Promise((r) => setTimeout(r, 400));
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** Compte a numero et adresse neufs ; `before` : cree avant la bascule (d'avant P1.4) ; `verified` : adresse prouvee. */
async function account(opts: { before: boolean; verified: boolean; email?: string }) {
  const n = counter++;
  const phone = `+2376${String(n).padStart(5, '0')}321`;
  const email = opts.email ?? `compte.${n}@ferme${Math.floor(n / 10)}.cm`;
  const created = opts.before ? '2026-01-01T00:00:00Z' : new Date().toISOString();
  await sql(
    `INSERT INTO users (phone, email, email_verified_at, otp_verified, phone_verified_at, created_at) VALUES ($1, $2, $3, true, now(), $4)`,
    [phone, email, opts.verified ? new Date().toISOString() : null, created],
  );
  return { phone, email };
}
const wasMailed = async (phone: string) => (await sql(`SELECT 1 FROM outbound_messages WHERE recipient_phone = $1 AND template_code = 'auth_password_reset'`, [phone])).length > 0;

beforeAll(async () => {
  reloadConfig();
  if (!TEST_REDIS) throw new Error('TEST_REDIS_URL requis (Redis jetable)');
  const r = new Redis(TEST_REDIS);
  await r.flushdb();
  r.disconnect();
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query(RESET_SQL);
  await c.end();
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app.init();
  await runSeed(app);
  http = request(app.getHttpServer());
});

afterAll(async () => {
  await app?.close();
});

beforeEach(async () => {
  setEnv('SIGNUP_CUTOVER_AT', CUTOVER);
  setEnv('AUTH_DEV_ECHO_LINKS', 'true');
  const r = new Redis(TEST_REDIS as string);
  await r.flushdb();
  r.disconnect();
});

describe('POST /v1/auth/password/forgot : regle d envoi (Q-MDP-18)', () => {
  it('compte d avant P1.4 a adresse NON verifiee : le lien part (par numero comme par adresse)', async () => {
    const a = await account({ before: true, verified: false });
    const byMail = await forgot(a.email).expect(202);
    expect(byMail.body).toMatchObject({ sent: true, retry_after_s: 60 });
    expect(byMail.body.dev_link).toBeDefined();
    expect((await forgot(a.phone).expect(202)).body.dev_link).toBeDefined();
  });

  it('compte du site (cree apres la bascule) : adresse non verifiee -> rien ; verifiee -> lien', async () => {
    const unverified = await account({ before: false, verified: false });
    const none = await forgot(unverified.email).expect(202);
    expect(none.body.dev_link).toBeUndefined();
    await flush();
    expect(await wasMailed(unverified.phone)).toBe(false);
    const verified = await account({ before: false, verified: true });
    expect((await forgot(verified.email).expect(202)).body.dev_link).toBeDefined();
  });

  it('adresse non verifiee prouvee par un autre (clic de email/verify) : plus de lien, l ancien lien est revoque (422 AUTH-LINK-INVALID)', async () => {
    const old = await account({ before: true, verified: false });
    const sent = await forgot(old.email).expect(202);
    expect(sent.body.dev_link).toBeDefined();
    // Une autre personne s'inscrit avec cette adresse et clique le lien.
    const body = {
      id: randomUUID(),
      phone: `+2376${String(counter++).padStart(5, '0')}555`,
      email: old.email,
      password: 'ferme-du-lac-2026',
      consents: { cgu_confidentialite: { granted: true, text_version: 'cgu-2026-10' } },
    };
    const reg = await http.post('/v1/auth/register').set('X-Forwarded-For', nextIp()).send(body).expect(202);
    await http.post('/v1/auth/email/verify').set('X-Forwarded-For', nextIp()).send({ token: tokenOf(reg.body.dev_link), action: 'confirmer', password: 'ferme-du-lac-2026' }).expect(200);
    expect((await sql(`SELECT email FROM users WHERE phone = $1`, [old.phone]))[0].email).toBeNull(); // adresse retiree du compte d'avant
    const stale = await reset(tokenOf(sent.body.dev_link), 'un-nouveau-mot-de-passe-9').expect(422);
    expect(stale.body.error).toMatchObject({ code: 'BUSINESS_RULE', details: { rule: 'AUTH-LINK-INVALID' } });
    // Par numero comme par adresse : le compte d'avant n'a plus d'adresse, rien ne part.
    expect((await forgot(old.phone).expect(202)).body.dev_link).toBeUndefined();
    // L'adresse appartient maintenant au compte du site (verifiee) : un lien part, pour LUI seul.
    const mine = await forgot(old.email).expect(202);
    expect(mine.body.dev_link).toBeDefined();
    const owner = await sql(`SELECT u.phone FROM auth_link_tokens t JOIN users u ON u.id = t.user_id WHERE t.purpose = 'password_reset' AND t.revoked_at IS NULL AND t.consumed_at IS NULL AND t.expires_at > now() AND u.phone = ANY($1)`, [[old.phone, body.phone]]);
    expect(owner).toEqual([{ phone: body.phone }]);
  });

  it('SIGNUP_CUTOVER_AT absente ou illisible : aucun compte « d avant » (seules les adresses verifiees recoivent un lien) et register est ferme (404)', async () => {
    const old = await account({ before: true, verified: false });
    const oldVerified = await account({ before: true, verified: true });
    for (const value of [undefined, 'demain', '2026-06-01', '2026-06-01T00:00:00+01:00']) {
      setEnv('SIGNUP_CUTOVER_AT', value);
      expect((await forgot(old.email).expect(202)).body.dev_link).toBeUndefined();
      expect((await forgot(oldVerified.email).expect(202)).body.dev_link).toBeDefined();
      const closed = await http.post('/v1/auth/register').set('X-Forwarded-For', nextIp()).send({ id: randomUUID(), phone: `+2376${String(counter++).padStart(5, '0')}888`, email: `ferme.${counter}@ferme-x.cm`, password: 'ferme-du-lac-2026', consents: { cgu_confidentialite: { granted: true, text_version: 'cgu-2026-10' } } }).expect(404);
      expect(closed.body.error.code).toBe('NOT_FOUND');
      await sql(`DELETE FROM auth_link_tokens`);
      const r = new Redis(TEST_REDIS as string);
      await r.flushdb();
      r.disconnect();
    }
  });

  it('register : ferme tant que la bascule est dans le futur, ouvert une fois passee', async () => {
    const body = () => ({
      id: randomUUID(),
      phone: `+2376${String(counter++).padStart(5, '0')}777`,
      email: `ouvert.${counter}@ferme${counter}.cm`,
      password: 'ferme-du-lac-2026',
      consents: { cgu_confidentialite: { granted: true, text_version: 'cgu-2026-10' } },
    });
    setEnv('SIGNUP_CUTOVER_AT', new Date(Date.now() + 3_600_000).toISOString());
    await http.post('/v1/auth/register').set('X-Forwarded-For', nextIp()).send(body()).expect(404);
    setEnv('SIGNUP_CUTOVER_AT', new Date(Date.now() - 1000).toISOString());
    await http.post('/v1/auth/register').set('X-Forwarded-For', nextIp()).send(body()).expect(202);
  });

  it('202 identique : meme corps, meme travail (aucun hachage, memes acces Redis) et meme duree en mediane (inconnu, non eligible, eligible, inactif)', async () => {
    setEnv('AUTH_DEV_ECHO_LINKS', 'false'); // aucun lien dans le corps : les corps doivent etre strictement egaux
    const kv = app.get(KvService) as { hit: (k: string, w: number) => Promise<unknown> };
    const hitSpy = jest.spyOn(kv, 'hit');
    const names = ['inconnu', 'non_eligible', 'eligible', 'inactif'] as const;
    const times: Record<string, number[]> = {};
    const hits: Record<string, number[]> = {};
    const bodies: Record<string, unknown> = {};
    await forgot('+237600000001').expect(202); // chauffe
    try {
      for (let round = 0; round < 12; round++) {
        const ineligible = await account({ before: false, verified: false });
        const eligible = await account({ before: true, verified: false });
        const suspended = await account({ before: true, verified: true });
        await sql(`UPDATE users SET account_status = 'suspendu' WHERE phone = $1`, [suspended.phone]);
        const cases: Record<string, string> = {
          inconnu: `inconnu.${counter++}@ferme-inconnue.cm`,
          non_eligible: ineligible.email,
          eligible: eligible.email,
          inactif: suspended.phone,
        };
        for (const name of [...names].sort(() => Math.random() - 0.5)) {
          hitSpy.mockClear();
          const t0 = process.hrtime.bigint();
          const r = await forgot(cases[name]).expect(202);
          (times[name] ??= []).push(Number(process.hrtime.bigint() - t0) / 1e6);
          (hits[name] ??= []).push(hitSpy.mock.calls.length);
          bodies[name] = r.body;
        }
      }
    } finally {
      hitSpy.mockRestore();
    }
    for (const b of Object.values(bodies)) expect(b).toEqual({ sent: true, retry_after_s: 60 });
    for (const name of names) for (const n of hits[name]) expect(n).toBe(hits.inconnu[0]); // meme nombre d'acces aux compteurs dans tous les cas
    const medians = names.map((n) => median(times[n]));
    expect(Math.max(...medians) - Math.min(...medians)).toBeLessThan(0.3 * Math.min(...medians));
  });

  it('validation : identifiant mal forme 422 ; limite par IP (10 / h) 429', async () => {
    await forgot('pas un identifiant').expect(422);
    const ip = nextIp();
    for (let i = 0; i < 10; i++) await http.post('/v1/auth/password/forgot').set('X-Forwarded-For', ip).send({ identifier: `x${i}@ferme-x.cm` }).expect(202);
    await http.post('/v1/auth/password/forgot').set('X-Forwarded-For', ip).send({ identifier: 'y@ferme-x.cm' }).expect(429);
  });
});
