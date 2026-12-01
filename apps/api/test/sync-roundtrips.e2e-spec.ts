/**
 * Garde-fou de cout SQL du push (lot P0, Q-SYNC-03 : <= 11 ms par changement cote serveur) : borne SUPERIEURE du nombre d'allers-retours
 * SQL (pg Client.query, BEGIN et COMMIT inclus) par changement et par entite, independante de la vitesse de la machine.
 * Les instructions du bail (sync_push_locks, dont le recu) sont comptees a part. Une regression (relecture apres save, SELECT avant save,
 * verification du bail avant chaque changement) fait echouer ce test. Les bornes sont les mesures exactes (le compte est deterministe) ; les abaisser quand le cout baisse.
 * Lancer : npx jest --config test/jest-e2e.config.js --runInBand test/sync-roundtrips
 */
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RESET_SQL, appUrl } from './db-harness';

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
const { reloadConfig } = require('../src/config');
const { runMigrations } = require('../src/database/data-source');
const { createApp } = require('../src/bootstrap');
const { runSeed } = require('../src/seed/seed');
const { todayIn, addDays } = require('../src/common/dates');
const { RemindersService } = require('../src/health/reminders.service');
/* eslint-enable @typescript-eslint/no-var-requires */

/** Aller-retours SQL (pg Client.query) : metrique independante de la latence de la machine. */
let roundTrips = 0;
let leaseTrips = 0;
let trace: string[] | null = null;
const origQuery = pg.Client.prototype.query;
pg.Client.prototype.query = function (...args: unknown[]) {
  // The push lease (sync_push_locks) is a protocol cost measured apart: per-change figures are "without lease".
  const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text ?? '';
  if (trace) trace.push(text.slice(0, 80));
  if (text.includes('sync_push_locks')) leaseTrips++;
  // AuthGuard refreshes users.last_active_at at most once every 5 minutes per user, without waiting: not a cost of the sync protocol, and it
  // made the exact bounds flaky on a slow machine (a measured request falling more than 5 minutes after the previous refresh).
  else if (text.startsWith('UPDATE users SET last_active_at')) return origQuery.apply(this, args);
  else roundTrips++;
  return origQuery.apply(this, args);
};

jest.setTimeout(300_000);

const today: string = todayIn('Africa/Douala');

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let token = '';
const farmId = randomUUID();
const batches = [randomUUID(), randomUUID()];
const vaccBatch = randomUUID();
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
  // Deterministic short codes (no random draw, so no collision lookup): the exact round-trip counts stay reproducible.
  let code = 1000;
  app.get(RemindersService).randomCode = () => code++;
  await http.post('/v1/farms').set(auth()).send({ id: farmId, name: 'Ferme bench', speculations: ['volaille'], country: 'CM' }).expect(201);
  await http
    .post(`/v1/farms/${farmId}/batches`)
    .set(auth())
    .send({ id: vaccBatch, name: 'BV', production_type: 'chair', start_date: addDays(today, -5), initial_count: 1000, attributes: { strain: 'Cobb 500' } })
    .expect(201);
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

/** Upper bounds of SQL round trips per change, lease statements excluded (measured exactly, N = 20: expense 5.2, sale 5.2, daily log 8.25, task 5.2, health event 8.25; mean 6.38 <= 8, Q-SYNC-03). */
const BOUND: Record<(typeof TYPES)[number], number> = { expenses: 5.2, sales: 5.2, daily_logs: 8.25, tasks: 5.2, health_events: 8.25 };
const N = 20;
/** Vaccination with protocol: reminders created then updated (measured exactly, N = 20). */
const VACCINATION_BOUND = 10.4;
const measured: number[] = [];
/** Pull: round trips per request (measured exactly). Revue v8 MAJ-2: the delivered farms and their recording are ONE statement (owned + rf_sync_record_visible) instead of two farmIds queries: full 7 -> 6, incremental 8 -> 7. */
const PULL_BOUND = { full: 6, incremental: 7 };

describe('sync : allers-retours SQL par changement (borne superieure)', () => {
  for (const type of TYPES) {
    it(`${type} : au plus ${BOUND[type]} allers-retours SQL par changement (hors bail)`, async () => {
      const changes = Array.from({ length: N }, (_, k) => makeOne(type, k));
      const before = roundTrips;
      const r = await http.post('/v1/sync/push').set(auth()).send({ device_id: `rt-${type}`, changes }).expect(200);
      expect(r.body.rejected).toEqual([]);
      expect(r.body.applied).toHaveLength(N);
      const per = (roundTrips - before) / N;
      // eslint-disable-next-line no-console
      console.log(`SYNC-RT ${type} ${per}`);
      expect(per).toBeLessThanOrEqual(BOUND[type]);
      measured.push(per);
    });
  }

  it('acte de vaccination avec protocole (cree et met a jour des rappels) : au plus 10,4 allers-retours par changement (hors bail)', async () => {
    const changes: Change[] = Array.from({ length: N }, (_, k) => ({
      entity: 'health_events', op: 'upsert', id: randomUUID(), client_rev: 1,
      data: { farm_id: farmId, subject_type: 'batch', subject_id: vaccBatch, event_type: 'vaccination', protocol_step: 'marek_j1', event_date: addDays(today, -(k % 3)) },
    }));
    const before = roundTrips;
    const r = await http.post('/v1/sync/push').set(auth()).send({ device_id: 'rt-vacc', changes }).expect(200);
    expect(r.body.rejected).toEqual([]);
    expect(r.body.applied).toHaveLength(N);
    const per = (roundTrips - before) / N;
    // eslint-disable-next-line no-console
    console.log(`SYNC-RT vaccination ${per}`);
    const rem = await http.get(`/v1/reminders?farm_id=${farmId}`).set(auth()).expect(200);
    expect(rem.body.data.some((x: { subject_id: string }) => x.subject_id === vaccBatch)).toBe(true);
    expect(per).toBeLessThanOrEqual(VACCINATION_BOUND);
  });

  it('moyenne des cinq types : au plus 8 allers-retours par changement (Q-SYNC-03, budget 10,6 ms)', () => {
    expect(measured).toHaveLength(TYPES.length);
    expect(measured.reduce((a, b) => a + b, 0) / measured.length).toBeLessThanOrEqual(8);
  });

  it('bail : au plus 1,2 instruction de bail par changement pour 120 changements (verification par segment de 50, un recu par changement)', async () => {
    const changes = Array.from({ length: 120 }, (_, k) => makeOne('expenses', 4000 + k));
    const before = leaseTrips;
    const r = await http.post('/v1/sync/push').set(auth()).send({ device_id: 'rt-lease', changes }).expect(200);
    expect(r.body.applied).toHaveLength(120);
    // 120 receipts + acquire + 2 checks (segments 2 and 3) + release = 124
    expect(leaseTrips - before).toBeLessThanOrEqual(124);
  });

  it('pull : allers-retours SQL d un pull complet et d un pull incremental (revoked_farm_ids compris, m-7)', async () => {
    const trips = async (since: number) => {
      const before = roundTrips;
      const r = await http.get(`/v1/sync/pull?since=${since}&entities=farms,batches,expenses`).set(auth()).expect(200);
      return { n: roundTrips - before, sv: r.body.server_version as number };
    };
    const full = await trips(0);
    const incr = await trips(full.sv);
    // eslint-disable-next-line no-console
    console.log(`SYNC-RT pull full ${full.n} incremental ${incr.n}`);
    expect(full.n).toBeLessThanOrEqual(PULL_BOUND.full);
    expect(incr.n).toBeLessThanOrEqual(PULL_BOUND.incremental);
  });

  it('rejeu : un lot deja acquitte coute au plus 2 allers-retours par changement et n ouvre aucune transaction', async () => {
    const changes = Array.from({ length: N }, (_, k) => makeOne('expenses', 5000 + k));
    await http.post('/v1/sync/push').set(auth()).send({ device_id: 'rt-replay', changes }).expect(200);
    trace = [];
    const before = roundTrips;
    await http.post('/v1/sync/push').set(auth()).send({ device_id: 'rt-replay', changes }).expect(200);
    const used = trace;
    trace = null;
    expect(used.some((q) => /START TRANSACTION|BEGIN/i.test(q))).toBe(false);
    expect((roundTrips - before) / N).toBeLessThanOrEqual(2);
  });
});
