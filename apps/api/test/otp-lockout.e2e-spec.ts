/**
 * Force brute OTP repartie (revue securite m-a), de bout en bout sur TEST_DATABASE_URL : les echecs persistent d'un code a l'autre,
 * le verrouillage est progressif, la reponse est identique avec ou sans compte (pas d'oracle), l'IP est limitee.
 * Schema reinitialise + migrations, sans seed.
 */
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
Object.assign(process.env, {
  NODE_ENV: 'test',
  TZ: 'Africa/Douala',
  DATABASE_URL: TEST_DB,
  OTP_DEV_ECHO: 'true',
  SCHEDULER_ENABLED: 'false',
  THROTTLE_LIMIT: '100000',
  OTP_MAX_PER_WINDOW: '100',
  OTP_IP_MAX_FAILS: '1000', // abaisse dans le dernier test
  PAYMENT_WEBHOOK_SECRET: 'e2e-webhook-secret',
  KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
  EXPORTS_DIR: mkdtempSync(join(tmpdir(), 'rf-exports-')),
});
delete process.env.REDIS_URL;

/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../src/config');
const { runMigrations } = require('../src/database/data-source');
const { createApp } = require('../src/bootstrap');
const { runSeed } = require('../src/seed/seed');
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;

const ask = (phone: string) => http.post('/v1/auth/otp/request').send({ phone });
const bad = (phone: string) => http.post('/v1/auth/otp/verify').send({ phone, code: '000000' });
const shape = (r: { status: number; body: any }) => ({ status: r.status, code: r.body?.error?.code });

beforeAll(async () => {
  reloadConfig();
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: TEST_DB, logger: false });
  await app.init();
  await runSeed(app); // packs : le pays d'un numero est deduit de son indicatif
  http = request(app.getHttpServer());
});

afterAll(async () => {
  await app?.close();
});

describe('OTP : verrouillage progressif de bout en bout', () => {
  it('5 echecs REPARTIS SUR 2 CODES verrouillent le numero, meme avec le bon code du dernier code', async () => {
    const phone = '+237690880001';
    const first = await ask(phone).expect(200);
    for (let i = 0; i < 3; i++) await bad(phone).expect(401);
    const second = await ask(phone).expect(200); // nouveau code : le compteur de CE code repart a zero
    expect(second.body.dev_code).toBeDefined();
    for (let i = 0; i < 2; i++) await bad(phone).expect(401);
    const locked = await http.post('/v1/auth/otp/verify').send({ phone, code: second.body.dev_code }).expect(429);
    expect(locked.body.error.code).toBe('RATE_LIMITED');
    expect(first.body.dev_code).toBeDefined();
  });

  it('meme reponse (statut et code) pour un compte existant et un numero inconnu : aucun oracle d\'existence', async () => {
    const existing = '+237690880002';
    await ask(existing).expect(200);
    const login = await http.post('/v1/auth/otp/request').send({ phone: existing });
    await http.post('/v1/auth/otp/verify').send({ phone: existing, code: login.body.dev_code }).expect(200); // le compte existe maintenant
    const unknown = '+237690880003';
    await ask(existing);
    await ask(unknown);
    const rows: Array<[unknown, unknown]> = [];
    for (let i = 0; i < 7; i++) rows.push([shape(await bad(existing)), shape(await bad(unknown))]);
    for (const [a, b] of rows) expect(a).toEqual(b);
    expect(rows.map(([a]) => (a as { status: number }).status)).toEqual([401, 401, 401, 401, 401, 429, 429]);
  });

  it('une IP qui accumule trop d echecs est bloquee pour tous les numeros, meme avec un bon code', async () => {
    process.env.OTP_IP_MAX_FAILS = '25'; // les echecs des tests precedents comptent deja (meme IP de test)
    reloadConfig();
    let blocked = false;
    for (let i = 0; i < 20 && !blocked; i++) {
      const phone = `+23769088${String(100 + i)}`;
      const r = await bad(phone);
      blocked = r.status === 429;
    }
    expect(blocked).toBe(true);
    const phone = '+237690880999';
    const code = (await ask(phone).expect(200)).body.dev_code;
    const r = await http.post('/v1/auth/otp/verify').send({ phone, code });
    expect(r.status).toBe(429);
  });
});

describe('seed de demonstration en production (revue securite m-c)', () => {
  const sql = async (q: string) => {
    const c = new Client({ connectionString: TEST_DB });
    await c.connect();
    try {
      return (await c.query(q)).rows;
    } finally {
      await c.end();
    }
  };
  afterEach(() => {
    process.env.NODE_ENV = 'test';
    delete process.env.DEMO_ADMIN_PHONE;
  });

  it('refuse sans DEMO_ADMIN_PHONE ; avec un numero fourni, il est le seul platform_admin et les comptes prives n ont aucun role ; idempotent', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.DEMO_ADMIN_PHONE;
    await expect(runSeed(app)).rejects.toThrow(/DEMO_ADMIN_PHONE/);
    process.env.DEMO_ADMIN_PHONE = '+33600000099';
    await runSeed(app);
    await runSeed(app); // idempotent : meme resultat, pas de conflit de cle
    const admins = await sql("SELECT phone FROM users WHERE 'platform_admin' = ANY(platform_roles)");
    expect(admins).toEqual([{ phone: '+33600000099' }]);
    expect(await sql("SELECT phone FROM users WHERE platform_roles && ARRAY['param_author','param_reviewer','param_publisher']")).toEqual([]);
    expect(await sql("SELECT 1 FROM users WHERE phone = '+237690000009'")).toEqual([]); // le numero code en dur n'existe plus
  });
});
