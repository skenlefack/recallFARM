/**
 * Connexion par mot de passe avec un pool de 2 connexions (DB_POOL_MAX=2) : N connexions simultanees repondent toutes 200, sans interblocage
 * du pool (aucune requete sur le pool a l'interieur de la transaction du login ; la reponse est construite apres le COMMIT).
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
  DB_POOL_MAX: '2',
  DB_CONNECT_TIMEOUT_MS: '5000',
  AUTH_SCRYPT_LN: '14',
  AUTH_SCRYPT_P: '1',
  AUTH_HASH_CONCURRENCY: '2',
  AUTH_HASH_QUEUE: '50',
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
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
const PHONE = '+237690991001';
const PW = 'pool-de-deux-connexions-1';

beforeAll(async () => {
  reloadConfig();
  if (TEST_REDIS) {
    const r = new Redis(TEST_REDIS);
    await r.flushdb();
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
  const r = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', '198.51.100.1').send({ phone: PHONE }).expect(200);
  const session = (await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', '198.51.100.1').send({ phone: PHONE, code: r.body.dev_code }).expect(200)).body;
  await http.post('/v1/me/password').set('Authorization', `Bearer ${session.access_token}`).send({ new_password: PW }).expect(200);
});

afterAll(async () => {
  await new Promise((r) => setTimeout(r, 500));
  await app?.close();
});

describe('POST /v1/auth/login avec DB_POOL_MAX=2', () => {
  it('12 connexions simultanees : toutes 200, sans interblocage ni 500', async () => {
    const started = Date.now();
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => http.post('/v1/auth/login').set('X-Forwarded-For', `198.51.100.${10 + i}`).send({ identifier: PHONE, password: PW })),
    );
    expect(results.map((r) => r.status)).toEqual(Array(12).fill(200));
    expect(Date.now() - started).toBeLessThan(60_000);
    expect(new Set(results.map((r) => r.body.refresh_token)).size).toBe(12);
  }, 90_000);
});
