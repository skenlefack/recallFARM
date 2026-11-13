/**
 * Pool sature (revue P6) : une panne d'infrastructure n'est JAMAIS un rejet de changement.
 * Pool de 3 connexions et delai de connexion de 150 ms : des pushes simultanes echouent par manque de connexion ;
 * ils doivent repondre 503 (jamais 200 avec `rejected`), et apres relance tout est applique une seule fois.
 */
import { mkdtempSync } from 'fs';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { Client } from 'pg';
import request from 'supertest';
import { DataSource } from 'typeorm';
import type { NestExpressApplication } from '@nestjs/platform-express';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
Object.assign(process.env, {
  NODE_ENV: 'test',
  TZ: 'Africa/Douala',
  DATABASE_URL: TEST_DB,
  OTP_DEV_ECHO: 'true',
  SCHEDULER_ENABLED: 'false',
  PAYMENT_SIM_AUTOCONFIRM_MS: '0',
  THROTTLE_LIMIT: '100000',
  DB_POOL_MAX: '3',
  DB_CONNECT_TIMEOUT_MS: '150',
  KEYS_DIR: mkdtempSync(`${tmpdir()}/rf-keys-`),
  EXPORTS_DIR: mkdtempSync(`${tmpdir()}/rf-exports-`),
});
delete process.env.REDIS_URL;

/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../src/config');
const { runMigrations } = require('../src/database/data-source');
const { createApp } = require('../src/bootstrap');
const { runSeed } = require('../src/seed/seed');
const { todayIn } = require('../src/common/dates');
/* eslint-enable @typescript-eslint/no-var-requires */

const today: string = todayIn('Africa/Douala');
let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let token = '';
const farmId = randomUUID();
const auth = () => ({ authorization: `Bearer ${token}` });

interface Change {
  entity: string;
  op: 'upsert';
  id: string;
  client_rev: number;
  data: Record<string, unknown>;
}
const batchFor = (k: number): Change[] =>
  Array.from({ length: 30 }, (_, i) => ({
    entity: 'expenses', op: 'upsert', id: randomUUID(), client_rev: 1,
    data: { farm_id: farmId, category: 'aliment', amount_minor: 100 + i + k, currency: 'XAF', expense_date: today },
  }));

beforeAll(async () => {
  reloadConfig();
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: TEST_DB, logger: false });
  await app.init();
  await runSeed(app);
  http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
  const phone = '+237690007171';
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  token = r2.body.access_token;
  await http.post('/v1/farms').set(auth()).send({ id: farmId, name: 'Ferme saturee', speculations: ['volaille'], country: 'CM' }).expect(201);
});

afterAll(async () => {
  await app?.close();
});

describe('pool sature (P6)', () => {
  it('RG-SYN-01 : 20 pushes simultanes sur 3 connexions : 200 ou 503, jamais un rejet SERVER_ERROR ; apres relance tout est applique une seule fois', async () => {
    const n = 20;
    const batches = Array.from({ length: n }, (_, k) => batchFor(k));
    const send = (k: number) => http.post('/v1/sync/push').set(auth()).send({ device_id: `sat-${k}`, changes: batches[k] });
    // Saturate for real: every pooled connection is held for 600 ms while the pushes arrive (connection timeout: 150 ms).
    const ds = app.get(DataSource);
    const held = await Promise.all(Array.from({ length: 3 }, async () => {
      const qr = ds.createQueryRunner();
      await qr.connect();
      return qr;
    }));
    const release = new Promise<void>((resolve) => setTimeout(() => resolve(), 600)).then(() => Promise.all(held.map((qr) => qr.release())));
    const first = await Promise.all(Array.from({ length: n }, (_, k) => send(k)));
    await release;
    for (const r of first) {
      expect([200, 503]).toContain(r.status);
      if (r.status === 200) expect(r.body.rejected).toEqual([]);
      else expect(r.headers['retry-after']).toBe('5');
    }
    expect(first.some((r) => r.status === 503)).toBe(true); // the scenario really saturated the pool

    // The device resends what was not acknowledged, until everything is accepted.
    const c = new Client({ connectionString: TEST_DB });
    await c.connect();
    const pending = new Set(first.map((r, k) => (r.status === 200 ? -1 : k)).filter((k) => k >= 0));
    for (let attempt = 0; attempt < 15 && pending.size; attempt++) {
      // A lease left by a push that could not even release it would expire by itself after 2 minutes: simulate that time passing.
      await c.query(`UPDATE sync_push_locks SET expires_at = now() - interval '1 second' WHERE device_id LIKE 'sat-%'`);
      for (const k of [...pending]) {
        const r = await send(k);
        expect([200, 409, 503]).toContain(r.status);
        if (r.status === 200) {
          expect(r.body.rejected).toEqual([]);
          pending.delete(k);
        }
      }
    }
    await c.end();
    expect([...pending]).toEqual([]);

    const pulled = await http.get('/v1/sync/pull?since=0&entities=expenses&limit=1000').set(auth()).expect(200);
    expect(pulled.body.has_more).toBe(false);
    for (const b of batches) for (const ch of b) expect(pulled.body.changes.filter((x: { id: string }) => x.id === ch.id)).toHaveLength(1);
  });
});
