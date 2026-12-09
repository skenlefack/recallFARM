/**
 * Codes de connexion par e-mail (decision PO 2026-12-06), de bout en bout sur TEST_DATABASE_URL (TEST_REDIS_URL si fourni) :
 * accounts:set-email (simulation puis ecriture, audit, unicite insensible a la casse) puis POST /auth/otp/request
 * {channel: "email"} : e-mail journalise dans outbound_messages (canal email, telephone du compte, jamais l'adresse), code accepte
 * par /auth/otp/verify ; sans compte ou sans adresse : meme reponse, rien envoye, aucun compte cree. Adaptateur e-mail : simulateur.
 */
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
  OTP_REQ_PER_IP_1H: '1000',
  OTP_REQ_PER_IP_24H: '1000',
  OTP_REQ_PER_PREFIX_1H: '1000',
  OTP_REQ_PER_PREFIX_24H: '1000',
  OTP_EMAIL_PER_1H: '3',
  OTP_EMAIL_PER_24H: '10',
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
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;

const sql = async (q: string, params: unknown[] = []) => {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  try {
    return (await c.query(q, params)).rows;
  } finally {
    await c.end();
  }
};
/** La commande tourne avec le compte applicatif (DATABASE_URL de l'image), comme en production. */
const setEmail = async (phone: string, email: string, execute: boolean) => {
  const c = new Client({ connectionString: appUrl(TEST_DB) });
  await c.connect();
  try {
    return await setAccountEmail(c, { phone, email, execute, operator: 'e2e-ops' });
  } finally {
    await c.end();
  }
};
const ask = (phone: string, channel?: 'sms' | 'email') => http.post('/v1/auth/otp/request').set('X-Forwarded-For', '198.51.100.7').send(channel ? { phone, channel } : { phone });
const flush = () => new Promise((r) => setTimeout(r, 500));
const mails = async (phone: string) =>
  sql("SELECT channel, recipient_phone, template_code, status, provider, error_code FROM outbound_messages WHERE recipient_phone = $1 AND channel = 'email' ORDER BY queued_at", [phone]);

const ADMIN = '+237690880001';
const NO_EMAIL = '+237690880002';
const STRANGER = '+237690880099';
const ADDRESS = 'Admin.RF@Exemple-Ferme.cm';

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
  // Deux comptes crees par SMS (le canal par defaut).
  for (const phone of [ADMIN, NO_EMAIL]) {
    const r = await ask(phone).expect(200);
    await http.post('/v1/auth/otp/verify').send({ phone, code: r.body.dev_code }).expect(200);
  }
});

afterAll(async () => {
  await app?.close();
});

describe('accounts:set-email', () => {
  it('simulation : rien ecrit ; --execute : adresse en minuscules, une ligne d audit sans adresse', async () => {
    expect((await setEmail(ADMIN, ADDRESS, false)).status).toBe('dry_run');
    expect((await sql('SELECT email FROM users WHERE phone = $1', [ADMIN]))[0].email).toBeNull();
    const o = await setEmail(ADMIN, ADDRESS, true);
    expect(o).toMatchObject({ status: 'updated', email_masked: 'a***@e***.cm', previous_masked: null });
    expect((await sql('SELECT email FROM users WHERE phone = $1', [ADMIN]))[0].email).toBe('admin.rf@exemple-ferme.cm');
    const audit = await sql("SELECT action, actor_id, actor_role, diff FROM audit_log WHERE entity = 'users' AND entity_id = $1 AND diff->>'source' = 'accounts:set-email'", [o.user_id]);
    expect(audit).toEqual([{ action: 'update', actor_id: null, actor_role: 'exploitation', diff: { field: 'email', replaced: false, proof_cleared: true, source: 'accounts:set-email', operator: 'e2e-ops' } }]);
  });

  it('C25 (ADR-022) : changer une adresse PROUVEE remet email_verified_at a NULL (la preuve appartenait a l ancienne adresse)', async () => {
    await sql('UPDATE users SET email_verified_at = now() WHERE phone = $1', [ADMIN]);
    const o = await setEmail(ADMIN, 'autre.adresse@exemple-ferme.cm', true);
    expect(o).toMatchObject({ status: 'updated', previous_masked: 'a***@e***.cm' });
    expect(await sql('SELECT email, email_verified_at FROM users WHERE phone = $1', [ADMIN])).toEqual([{ email: 'autre.adresse@exemple-ferme.cm', email_verified_at: null }]);
    // Back to the state of the other tests (ADDRESS, not proven).
    await setEmail(ADMIN, ADDRESS, true);
    expect(await sql('SELECT email, email_verified_at FROM users WHERE phone = $1', [ADMIN])).toEqual([{ email: ADDRESS.toLowerCase(), email_verified_at: null }]);
  });

  it('adresse deja prise (autre casse) : refus email_taken, rien ecrit', async () => {
    await expect(setEmail(NO_EMAIL, ADDRESS.toUpperCase(), true)).rejects.toMatchObject({ code: 'email_taken' });
    expect((await sql('SELECT email FROM users WHERE phone = $1', [NO_EMAIL]))[0].email).toBeNull();
  });
});

describe('POST /auth/otp/request channel email', () => {
  it('compte avec adresse : e-mail journalise (canal email, telephone du compte), code accepte par verify', async () => {
    const r = await ask(ADMIN, 'email').expect(200);
    expect(r.body).toMatchObject({ sent: true, retry_after_s: 60 });
    await flush();
    expect(await mails(ADMIN)).toEqual([{ channel: 'email', recipient_phone: ADMIN, template_code: 'otp_email', status: 'envoye', provider: 'simulator', error_code: null }]);
    expect(JSON.stringify(await sql("SELECT * FROM outbound_messages WHERE channel = 'email'"))).not.toMatch(/admin\.rf@/i);
    await http.post('/v1/auth/otp/verify').send({ phone: ADMIN, code: r.body.dev_code }).expect(200);
  });

  it('compte sans adresse et numero sans compte : meme reponse, rien envoye, aucun compte cree, le leurre est refuse', async () => {
    const real = await ask(ADMIN, 'email').expect(200);
    for (const phone of [NO_EMAIL, STRANGER]) {
      const r = await ask(phone, 'email').expect(200);
      expect(Object.keys(r.body).filter((k) => k !== 'dev_code').sort()).toEqual(Object.keys(real.body).filter((k) => k !== 'dev_code').sort());
      expect(r.body).toMatchObject({ sent: true, retry_after_s: 60 });
      expect(r.body.dev_code).toBeUndefined();
      await http.post('/v1/auth/otp/verify').send({ phone, code: '123456' }).expect(401);
    }
    await flush();
    expect(await mails(NO_EMAIL)).toEqual([]);
    expect(await mails(STRANGER)).toEqual([]);
    expect(await sql("SELECT 1 FROM outbound_messages WHERE recipient_phone = $1", [STRANGER])).toEqual([]);
    expect(await sql('SELECT 1 FROM users WHERE phone = $1', [STRANGER])).toEqual([]);
  });

  it('canal inconnu : 422 de validation', async () => {
    await ask(ADMIN, 'fax' as 'email').expect(422);
  });

  it('limite par adresse (3/h ici) : au-dela, meme 200, plus aucun e-mail, metriques', async () => {
    await flush();
    const before = (await mails(ADMIN)).length; // 2 e-mails deja partis dans les tests precedents
    for (let i = 0; i < 3; i++) await ask(ADMIN, 'email').expect(200);
    await flush();
    expect((await mails(ADMIN)).length).toBe(3);
    expect(before).toBe(2);
    const text = (await http.get('/v1/metrics')).text;
    expect(text).toMatch(/rf_otp_request_refusals_total\{reason="email_1h"\} 2/);
    expect(text).toMatch(/rf_email_sent_total\{provider="simulator",status="sent"\} 3/);
    expect(text).toMatch(/rf_otp_codes_total\{channel="email",outcome="sent"\} 3/);
  });
});
