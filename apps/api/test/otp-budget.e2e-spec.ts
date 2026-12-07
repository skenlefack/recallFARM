/**
 * SEC-01 C01 (BE-07), de bout en bout sur TEST_DATABASE_URL (et TEST_REDIS_URL quand il est fourni : compteurs INCR reels) :
 * budget journalier des SMS d'OTP vers des numeros SANS compte (SIG-L20), limites par IP et prefixe (SIG-L08 a L11).
 * Le SMS est observe dans outbound_messages (journal de MessagingService) : budget atteint, plus aucune ligne n'est ecrite.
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
  OTP_NEW_NUMBER_SMS_DAILY_CAP: '3',
  OTP_REQ_PER_IP_1H: '1000',
  OTP_REQ_PER_IP_24H: '1000',
  OTP_REQ_PER_PREFIX_1H: '1000',
  OTP_REQ_PER_PREFIX_24H: '1000',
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
/** `ip` : ce que le gateway ajoute a droite de X-Forwarded-For (TRUST_PROXY_HOPS = 1). */
const ask = (phone: string, ip = '198.51.100.1') => http.post('/v1/auth/otp/request').set('X-Forwarded-For', ip).send({ phone });
const flushSms = () => new Promise((r) => setTimeout(r, 500));
const smsTo = async (phone: string): Promise<number> => (await sql("SELECT count(*)::int AS n FROM outbound_messages WHERE recipient_phone = $1 AND template_code = 'otp_sms'", [phone]))[0].n;
const metric = async (name: string, labels = ''): Promise<number> => {
  const text = (await http.get('/v1/metrics')).text;
  const line = text.split('\n').find((l) => l.startsWith(`${name}${labels} `));
  return line ? Number(line.slice(name.length + labels.length + 1)) : NaN;
};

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
});

afterAll(async () => {
  // Les envois de SMS partent apres la reponse (setImmediate) : attendre qu'ils soient journalises avant de fermer la base, sinon
  // TypeORM logue apres la fin des tests ("Cannot log after tests are done") et jest sort en code 1.
  for (let i = 0; i < 50; i++) {
    if (!(await sql("SELECT 1 FROM outbound_messages WHERE status = 'en_file' LIMIT 1")).length) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await flushSms();
  await app?.close();
});

describe('POST /auth/otp/request : budget des numeros sans compte (SIG-L20)', () => {
  it('nominal : plafond expose, series a zero, budget consomme par chaque SMS envoye', async () => {
    expect(await metric('rf_otp_new_number_budget_cap')).toBe(3);
    expect(await metric('rf_otp_request_refusals_total', '{reason="new_number_budget"}')).toBe(0);
    const phone = '+237690990001';
    const r = await ask(phone).expect(200);
    expect(r.body).toMatchObject({ sent: true, retry_after_s: 60 });
    expect(r.body.dev_code).toMatch(/^\d{6}$/);
    await flushSms();
    expect(await smsTo(phone)).toBe(1);
    expect(await metric('rf_otp_new_number_sms_total')).toBe(1);
  });

  it('un compte existant ne consomme pas le budget et recoit toujours son code, meme budget epuise', async () => {
    const account = '+237690990050';
    const first = await ask(account).expect(200); // sans compte : 2e unite du budget
    await http.post('/v1/auth/otp/verify').send({ phone: account, code: first.body.dev_code }).expect(200); // le compte existe
    await ask('+237690990002').expect(200); // 3e unite : budget atteint
    await flushSms();
    const before = await metric('rf_otp_new_number_sms_total');
    expect(before).toBe(3);
    const again = await ask(account).expect(200);
    expect(again.body.dev_code).toMatch(/^\d{6}$/);
    await flushSms();
    expect(await smsTo(account)).toBe(2);
    expect(await metric('rf_otp_new_number_sms_total')).toBe(before);
  });

  it('budget atteint : MEME reponse, aucun SMS, aucun compte cree, le code leurre est refuse comme un code faux', async () => {
    const unknown = '+237690990003';
    const real = await ask('+237690990050').expect(200);
    const decoy = await ask(unknown).expect(200);
    await flushSms();
    expect(await smsTo(unknown)).toBe(0);
    expect(decoy.status).toBe(real.status);
    expect(Object.keys(decoy.body).filter((k) => k !== 'dev_code')).toEqual(Object.keys(real.body).filter((k) => k !== 'dev_code'));
    expect(decoy.body).toMatchObject({ sent: true, retry_after_s: 60 });
    expect(decoy.body.dev_code).toBeUndefined(); // OTP_DEV_ECHO (jamais en production) : pas de code reel a rendre
    await http.post('/v1/auth/otp/verify').send({ phone: unknown, code: '123456' }).expect(401);
    expect(await metric('rf_otp_request_refusals_total', '{reason="new_number_budget"}')).toBeGreaterThanOrEqual(1);
    expect(await sql('SELECT 1 FROM users WHERE phone = $1', [unknown])).toHaveLength(0);
  });

  it('configurable : un plafond releve rend les SMS aux numeros inconnus', async () => {
    process.env.OTP_NEW_NUMBER_SMS_DAILY_CAP = '1000';
    reloadConfig();
    const phone = '+237690990004';
    const r = await ask(phone).expect(200);
    expect(r.body.dev_code).toMatch(/^\d{6}$/);
    await flushSms();
    expect(await smsTo(phone)).toBe(1);
    process.env.OTP_NEW_NUMBER_SMS_DAILY_CAP = '3';
    reloadConfig();
  });
});

describe('POST /auth/otp/request : limites par IP et par prefixe (SIG-L08 a L11)', () => {
  afterEach(() => {
    process.env.OTP_REQ_PER_IP_1H = '1000';
    process.env.OTP_REQ_PER_PREFIX_1H = '1000';
    process.env.OTP_NEW_NUMBER_SMS_DAILY_CAP = '3';
    reloadConfig();
  });

  it('par IP : au-dela du plafond, 429 RATE_LIMITED identique pour un compte et un inconnu ; une autre IP passe', async () => {
    process.env.OTP_REQ_PER_IP_1H = '2';
    process.env.OTP_NEW_NUMBER_SMS_DAILY_CAP = '1000';
    reloadConfig();
    const ip = '198.51.100.20';
    await ask('+237690991001', ip).expect(200);
    await ask('+237690991002', ip).expect(200);
    const known = await ask('+237690990050', ip);
    const unknown = await ask('+237690991003', ip);
    expect(known.status).toBe(429);
    expect(unknown.status).toBe(429);
    expect(known.body.error.code).toBe('RATE_LIMITED');
    expect(unknown.body.error.code).toBe('RATE_LIMITED');
    await ask('+237690991004', '198.51.100.21').expect(200);
    expect(await metric('rf_otp_request_refusals_total', '{reason="ip_1h"}')).toBeGreaterThanOrEqual(2);
  });

  it('par prefixe /24 : des adresses differentes du meme /24 partagent le plafond ; un autre /24 passe', async () => {
    process.env.OTP_REQ_PER_PREFIX_1H = '3';
    process.env.OTP_NEW_NUMBER_SMS_DAILY_CAP = '1000';
    reloadConfig();
    for (let i = 1; i <= 3; i++) await ask(`+23769099200${i}`, `203.0.113.${i}`).expect(200);
    const r = await ask('+237690992004', '203.0.113.200');
    expect(r.status).toBe(429);
    expect(await metric('rf_otp_request_refusals_total', '{reason="prefix_1h"}')).toBeGreaterThanOrEqual(1);
    await ask('+237690992005', '203.0.114.1').expect(200);
  });

  it('une IP bloquee ne consomme pas le quota par numero d un eleveur : sa connexion reste possible depuis une autre IP', async () => {
    process.env.OTP_REQ_PER_IP_1H = '1';
    process.env.OTP_MAX_PER_WINDOW = '3';
    process.env.OTP_NEW_NUMBER_SMS_DAILY_CAP = '1000';
    reloadConfig();
    const victim = '+237690994001';
    const ip = '198.51.100.90';
    await ask('+237690994002', ip).expect(200);
    for (let i = 0; i < 6; i++) await ask(victim, ip).expect(429); // 6 demandes de l'attaquant (> 3 par 15 min)
    const r = await ask(victim, '198.51.100.91').expect(200); // l'eleveur, depuis son IP : son quota est intact
    expect(r.body.dev_code).toMatch(/^\d{6}$/);
    process.env.OTP_MAX_PER_WINDOW = '100';
  });

  it('IPv6 : deux adresses du meme /64 comptent ensemble', async () => {
    process.env.OTP_REQ_PER_IP_1H = '1';
    process.env.OTP_NEW_NUMBER_SMS_DAILY_CAP = '1000';
    reloadConfig();
    await ask('+237690993001', '2001:db8:aa:1::1').expect(200);
    await ask('+237690993002', '2001:db8:aa:1::2').expect(429);
    await ask('+237690993003', '2001:db8:aa:2::1').expect(200);
  });
});

describe('validation', () => {
  it('numero invalide : refuse sans consommer le budget ni les compteurs', async () => {
    const before = await metric('rf_otp_new_number_sms_total');
    const r = await ask('abc');
    expect([400, 422]).toContain(r.status);
    expect(await metric('rf_otp_new_number_sms_total')).toBe(before);
  });
});
