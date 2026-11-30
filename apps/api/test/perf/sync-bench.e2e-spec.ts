/**
 * Bench reproductible de la synchro (lot P0.1, objectif ENF : 500 changements < 10 s en 2G).
 * Mesure le temps SERVEUR de POST /v1/sync/push (lots de 200, 200, 100) et de GET /v1/sync/pull,
 * sur un melange realiste : journaux, depenses, ventes, evenements sanitaires, taches.
 * Les durees sont affichees ; les plafonds sont volontairement larges pour ne pas etre fragiles en CI.
 * Lancer seul : npx jest --config test/jest-e2e.config.js --runInBand test/perf
 */
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RESET_SQL, appUrl } from '../db-harness';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
Object.assign(process.env, {
  NODE_ENV: 'test',
  TZ: 'Africa/Douala',
  DATABASE_URL: TEST_DB,
  OTP_DEV_ECHO: 'true',
  SCHEDULER_ENABLED: 'false',
  PAYMENT_SIM_AUTOCONFIRM_MS: '0',
  THROTTLE_LIMIT: '100000',
  PAYMENT_WEBHOOK_SECRET: process.env.PAYMENT_WEBHOOK_SECRET || 'e2e-webhook-secret',
  KEYS_DIR: mkdtempSync(`${tmpdir()}/rf-keys-`),
  EXPORTS_DIR: mkdtempSync(`${tmpdir()}/rf-exports-`),
});
delete process.env.REDIS_URL;

/* eslint-disable @typescript-eslint/no-var-requires */
const pg = require('pg');
const { reloadConfig } = require('../../src/config');
const { runMigrations } = require('../../src/database/data-source');
const { createApp } = require('../../src/bootstrap');
const { runSeed } = require('../../src/seed/seed');
const { todayIn, addDays } = require('../../src/common/dates');
/* eslint-enable @typescript-eslint/no-var-requires */

/** Aller-retours SQL (pg Client.query) : metrique independante de la latence de la machine. */
let roundTrips = 0;
let leaseTrips = 0;
const origQuery = pg.Client.prototype.query;
pg.Client.prototype.query = function (...args: unknown[]) {
  // The push lease (sync_push_locks) is a protocol cost measured apart: per-change figures are "without lease".
  const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text ?? '';
  if (text.includes('sync_push_locks')) leaseTrips++;
  else roundTrips++;
  return origQuery.apply(this, args);
};

jest.setTimeout(1_200_000);

const today: string = todayIn('Africa/Douala');
const FIRST = Number(process.env.BENCH_FIRST || 200);
const REST = (process.env.BENCH_REST || '200,200,100').split(',').map(Number);
const ceiling = Number(process.env.SYNC_BENCH_MAX_MS_200 || 0);
/** Measured and documented (README); blocking only when SYNC_BENCH_MAX_RT is set (a CI choice, not a hidden constant). */
const ROUND_TRIPS_PER_CHANGE_MAX = Number(process.env.SYNC_BENCH_MAX_RT || 0);

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let token = '';
const farmId = randomUUID();
const batches = [randomUUID(), randomUUID()];
const auth = () => ({ authorization: `Bearer ${token}` });

type Change = { entity: string; op: 'upsert'; id: string; client_rev: number; data: Record<string, unknown> };

const TYPES = ['daily_logs', 'expenses', 'sales', 'health_events', 'tasks'] as const;

function makeOne(type: (typeof TYPES)[number], i: number): Change {
  const id = randomUUID();
  switch (type) {
    case 'daily_logs':
      return { entity: 'daily_logs', op: 'upsert', id, client_rev: 1, data: { farm_id: farmId, subject_type: 'batch', subject_id: batches[i % 2], log_date: addDays(today, -1 - Math.floor(i / 2)), mortality: 1, feed_kg: 20 } };
    case 'expenses':
      return { entity: 'expenses', op: 'upsert', id, client_rev: 1, data: { farm_id: farmId, category: 'aliment', amount_minor: 10000 + i, currency: 'XAF', expense_date: addDays(today, -(i % 90)) } };
    case 'sales':
      return { entity: 'sales', op: 'upsert', id, client_rev: 1, data: { farm_id: farmId, product: 'poulet_vif', quantity: 3, unit: 'tete', unit_price_minor: 3500, currency: 'XAF', sale_date: addDays(today, -(i % 90)) } };
    case 'health_events':
      return { entity: 'health_events', op: 'upsert', id, client_rev: 1, data: { farm_id: farmId, subject_type: 'batch', subject_id: batches[i % 2], event_type: 'traitement', event_date: addDays(today, -(i % 60)), product: 'Oxytetracycline' } };
    default:
      return { entity: 'tasks', op: 'upsert', id, client_rev: 1, data: { farm_id: farmId, title: `Tache ${i}`, due_date: addDays(today, i % 30) } };
  }
}

/** n changements melanges (50 % journaux, 20 % depenses, 15 % ventes, 10 % evenements, 5 % taches). */
function makeChanges(n: number, offset: number): Change[] {
  const out: Change[] = [];
  for (let i = offset; i < offset + n; i++) {
    const m = i % 20;
    out.push(makeOne(m < 10 ? 'daily_logs' : m < 14 ? 'expenses' : m < 17 ? 'sales' : m < 19 ? 'health_events' : 'tasks', i));
  }
  return out;
}

beforeAll(async () => {
  reloadConfig();
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query(RESET_SQL);
  await c.end();
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: process.env.BENCH_LOG ? ["error","warn"] : false });
  await app.init();
  await runSeed(app);
  http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
  const phone = '+237690007777';
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  token = r2.body.access_token;
  await http.post('/v1/farms').set(auth()).send({ id: farmId, name: 'Ferme bench', speculations: ['volaille'], country: 'CM' }).expect(201);
  for (const [i, id] of batches.entries()) {
    await http
      .post(`/v1/farms/${farmId}/batches`)
      .set(auth())
      .send({ id, name: `B${i}`, production_type: 'chair', start_date: addDays(today, -400), initial_count: 100000, attributes: { strain: 'Cobb 500' } })
      .expect(201);
  }
});

afterAll(async () => {
  await app?.close();
});

const PULL_ENTITIES = 'farms,batches,daily_logs,health_events,tasks,sales,expenses';

async function pullAll(from: number, deviceId?: string): Promise<{ status: number; changes: number; bytes: number; ms: number }> {
  const t = Date.now();
  let since = from;
  let changes = 0;
  let bytes = 0;
  for (let page = 0; page < 50; page++) {
    const dev = deviceId ? `&device_id=${deviceId}` : '';
    const p = await http.get(`/v1/sync/pull?since=${since}&entities=${PULL_ENTITIES}&limit=500${dev}`).set(auth());
    if (p.status !== 200) return { status: p.status, changes, bytes, ms: Date.now() - t };
    changes += p.body.changes.length;
    bytes += JSON.stringify(p.body).length;
    since = p.body.server_version;
    if (!p.body.has_more) break;
  }
  return { status: 200, changes, bytes, ms: Date.now() - t };
}

describe('sync bench (P0.1)', () => {
  it('aller-retours SQL par changement et par entite (5 changements de meme type)', async () => {
    const perEntity: Record<string, number> = {};
    for (const type of TYPES) {
      const changes = Array.from({ length: 5 }, (_, k) => makeOne(type, 1000 + k));
      const before = roundTrips;
      const r = await http.post('/v1/sync/push').set(auth()).send({ device_id: 'bench-rt', changes }).expect(200);
      expect(r.body.rejected).toEqual([]);
      perEntity[type] = Math.round(((roundTrips - before) / 5) * 10) / 10;
    }
    // eslint-disable-next-line no-console
    console.log(`SYNC-BENCH-RT ${JSON.stringify(perEntity)}`);
  });

  it('push 200 puis 500 changements (lots de 200) : tout est applique, durees mesurees', async () => {
    const out: Record<string, number> = {};
    const cursor0 = (await http.get('/v1/sync/pull?since=0&entities=farms').set(auth()).expect(200)).body.server_version as number;
    let rt = roundTrips;
    const t200 = Date.now();
    const first = await http.post('/v1/sync/push').set(auth()).send({ device_id: 'bench-A', changes: makeChanges(FIRST, 0) }).expect(200);
    out.push_200_ms = Date.now() - t200;
    out.push_200_roundtrips = roundTrips - rt;
    out.lease_roundtrips_total = leaseTrips;
    expect(first.body.rejected).toEqual([]);
    expect(first.body.applied).toHaveLength(FIRST);

    rt = roundTrips;
    const t500 = Date.now();
    let off = 200;
    for (const s of REST) {
      const r = await http.post('/v1/sync/push').set(auth()).send({ device_id: 'bench-B', changes: makeChanges(s, off) }).expect(200);
      expect(r.body.rejected).toEqual([]);
      expect(r.body.applied).toHaveLength(s);
      off += s;
    }
    out.push_500_ms = Date.now() - t500;
    out.push_500_roundtrips = roundTrips - rt;

    // Pull from the cursor taken before the pushes: as a device that did not push (everything), then as bench-B (its own pushes are skipped).
    const echo = await pullAll(cursor0);
    const own = await pullAll(cursor0, 'bench-B');
    Object.assign(out, { pull_all_ms: echo.ms, pull_all_changes: echo.changes, pull_all_bytes: echo.bytes, pull_as_B_status: own.status, pull_as_B_ms: own.ms, pull_as_B_changes: own.changes, pull_as_B_bytes: own.bytes });
    out.roundtrips_per_change = Math.round((out.push_200_roundtrips / FIRST) * 100) / 100;
    // eslint-disable-next-line no-console
    console.log(`SYNC-BENCH ${JSON.stringify(out)}`);
    // SQL round trips per change (before P0.1 : 15.0) are reported; they only block when SYNC_BENCH_MAX_RT is set (time: SYNC_BENCH_MAX_MS_200).
    if (ROUND_TRIPS_PER_CHANGE_MAX > 0) expect(out.push_200_roundtrips / FIRST).toBeLessThan(ROUND_TRIPS_PER_CHANGE_MAX);
    if (ceiling > 0) expect(out.push_200_ms).toBeLessThan(ceiling);
  });
});
