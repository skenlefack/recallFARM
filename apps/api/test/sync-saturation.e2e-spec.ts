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

jest.setTimeout(300_000);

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
const batchFor = (k: number, size = 30): Change[] =>
  Array.from({ length: size }, (_, i) => ({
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
  // 30 changes per push as in the review probe; the explicit 300 s timeout (jest.setTimeout above) covers the slowest machines.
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

describe('saturation en cours de push', () => {
  it('RG-SYN-01 : le pool se sature pendant un push de 150 changements : 200 ou 503, aucun rejet ; apres relance tout est applique une seule fois', async () => {
    const changes = batchFor(99, 150);
    const ds = app.get(DataSource);
    // Warm the pool (3 live connections): with a 150 ms connection timeout a cold pool could fail before the push starts.
    await Promise.all(Array.from({ length: 3 }, () => ds.query('SELECT pg_sleep(0.05)')));
    const holdPool = async (ms: number) => {
      const held: Array<ReturnType<DataSource['createQueryRunner']>> = [];
      const failures: string[] = [];
      for (let attempt = 0; attempt < 100 && held.length < 3; attempt++) {
        const qr = ds.createQueryRunner();
        try {
          await qr.connect();
          held.push(qr);
        } catch (e) {
          failures.push((e as Error).message); // the pool is busy: try again
          await qr.release();
        }
      }
      setTimeout(() => void Promise.all(held.map((qr) => qr.release())), ms);
      return held;
    };
    const probe = new Client({ connectionString: TEST_DB });
    await probe.connect();
    const receiptsOf = async (device: string) => (await probe.query(`SELECT count(*)::int AS n FROM sync_receipts WHERE device_id = $1`, [device])).rows[0].n as number;
    // The scenario needs the pool to be saturated while the push is in progress: if the push fails before it really started (cold
    // connection at 150 ms), try again with another device (at most 3 attempts).
    let device = '';
    let first: Awaited<ReturnType<typeof http.post>> | undefined;
    let held: unknown[] = [];
    let partial = 0;
    for (let attempt = 1; attempt <= 3; attempt++) {
      device = `sat-flight-${attempt}`;
      let settled = false;
      const p = http.post('/v1/sync/push').set(auth()).send({ device_id: device, changes }).then((r) => ((settled = true), r));
      for (let k = 0; k < 600 && !settled && (await receiptsOf(device)) < 5; k++) await new Promise((r) => setTimeout(r, 5)); // saturate once changes are acknowledged
      if (!settled) held = await holdPool(700);
      first = await p;
      partial = await receiptsOf(device);
      if (first.status === 503 && partial > 0) break;
      await probe.query(`UPDATE sync_push_locks SET expires_at = now() - interval '1 second' WHERE device_id = $1`, [device]);
    }
    expect(held).toHaveLength(3); // the whole pool really was occupied
    expect(first!.status).toBe(503); // the pool was saturated in the middle of the push
    expect(first!.body.rejected).toBeUndefined();
    expect(partial).toBeGreaterThan(0); // what was applied before the interruption is acknowledged ...
    expect(partial).toBeLessThan(150); // ... and the rest is left to the resend
    await probe.end();
    const run = () => http.post('/v1/sync/push').set(auth()).send({ device_id: device, changes });

    const c = new Client({ connectionString: TEST_DB });
    await c.connect();
    let last = first!;
    for (let attempt = 0; attempt < 15 && last.status !== 200; attempt++) {
      await c.query('UPDATE sync_push_locks SET expires_at = now() - interval \'1 second\' WHERE device_id = $1', [device]);
      last = await run();
      expect([200, 409, 503]).toContain(last.status);
    }
    await c.end();
    expect(last.status).toBe(200);
    expect(last.body.rejected).toEqual([]);
    const pulled = await http.get('/v1/sync/pull?since=0&entities=expenses&limit=1000').set(auth()).expect(200);
    for (const ch of changes) expect(pulled.body.changes.filter((x: { id: string }) => x.id === ch.id)).toHaveLength(1);
  });
});

describe('B1 pool : une transaction par changement ne doit jamais prendre une seconde connexion', () => {
  it('RG-SYN-01 : pool de 3, 4 pushes simultanes d actes sanitaires (4 appareils) : tous repondent 200 sans rejet, vite ; le garde de test interdit toute requete hors transaction', async () => {
    const saved = process.env.SYNC_TX_WAIT_MS;
    process.env.SYNC_TX_WAIT_MS = '10000'; // wait for a transaction slot rather than answer 503: the point is that nobody starves
    reloadConfig();
    try {
      const batchId = randomUUID();
      await http.post(`/v1/farms/${farmId}/batches`).set(auth()).send({ id: batchId, name: 'B-pool', production_type: 'chair', start_date: today, initial_count: 100, attributes: { strain: 'Cobb 500' } }).expect(201);
      const events = (k: number) =>
        Array.from({ length: 3 }, (_, i) => ({
          entity: 'health_events', op: 'upsert', id: randomUUID(), client_rev: 1,
          data: { farm_id: farmId, subject_type: 'batch', subject_id: batchId, event_type: 'traitement', event_date: today, product: `P${k}-${i}` },
        }));
      const t0 = Date.now();
      const rs = await Promise.all(Array.from({ length: 4 }, (_, k) => http.post('/v1/sync/push').set(auth()).send({ device_id: `pool-${k}`, changes: events(k) })));
      const ms = Date.now() - t0;
      for (const r of rs) {
        expect(r.status).toBe(200);
        expect(r.body.rejected).toEqual([]);
        expect(r.body.applied).toHaveLength(3);
      }
      expect(ms).toBeLessThan(60_000);
    } finally {
      if (saved === undefined) delete process.env.SYNC_TX_WAIT_MS;
      else process.env.SYNC_TX_WAIT_MS = saved;
      reloadConfig();
    }
  });
});
