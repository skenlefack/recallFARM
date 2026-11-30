/**
 * B1 (revue v4) : une transaction de push par changement ne prend jamais une seconde connexion du pool.
 * Pool de 3 connexions, separe de la suite de saturation (delai de connexion court) pour ne pas dependre de la charge.
 */
import { mkdtempSync } from 'fs';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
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
  DB_POOL_MAX: '3',
  // As many transaction slots as connections (production keeps 2 spare): if a change's transaction asked the
  // pool for a second connection, 3 simultaneous transactions would really deadlock, hang until the
  // connection wait below, then answer 503 (test red) - independently of the TX-GUARD test guard.
  SYNC_TX_SLOTS: '3',
  // Long connection wait: machine load alone can no longer turn a legitimate wait into a 503
  // (the saturation suite keeps 150 ms on purpose).
  DB_CONNECT_TIMEOUT_MS: '20000',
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

beforeAll(async () => {
  reloadConfig();
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query(RESET_SQL);
  await c.end();
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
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
