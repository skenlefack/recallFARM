/**
 * B2 (revue de la couture) : premier deploiement en mode connecteur (RB-13). L'agregateur est en base, la table de routes est vide, le
 * fichier des fournisseurs ne route rien : l'API DEMARRE (sinon l'administrateur ne pourrait rien creer), le checkout reste ferme, et
 * l'etat est dit : journal d'erreur, jauge `rf_payment_without_route` (alerte PaymentWithoutRoute), `warnings` de GET /admin/payment-routing.
 */
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RESET_SQL, appUrl } from './db-harness';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';

Object.assign(process.env, {
  NODE_ENV: 'test',
  TZ: 'Africa/Douala',
  DEFAULT_COUNTRY: 'CM',
  DATABASE_URL: TEST_DB,
  OTP_DEV_ECHO: 'true',
  SCHEDULER_ENABLED: 'false',
  THROTTLE_LIMIT: '100000',
  PAYMENT_PROVIDER: 'connector',
  PAYMENT_WEBHOOK_SECRET: 'e2e-webhook-secret',
  PUBLIC_API_URL: 'https://farm.example',
  KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
  EXPORTS_DIR: mkdtempSync(join(tmpdir(), 'rf-exports-')),
});
delete process.env.PROVIDERS_CONFIG;
delete process.env.PROVIDERS_CONFIG_FILE;
delete process.env.REDIS_URL;

/* eslint-disable @typescript-eslint/no-var-requires, @typescript-eslint/no-explicit-any */
let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let db: Client;

beforeAll(async () => {
  const { reloadConfig } = require('../src/config');
  const { runMigrations } = require('../src/database/data-source');
  const { createApp } = require('../src/bootstrap');
  const { runSeed } = require('../src/seed/seed');
  reloadConfig();
  db = new Client({ connectionString: TEST_DB });
  await db.connect();
  await db.query(RESET_SQL);
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  // Connector mode, no file routing, empty table: the start-up must NOT throw.
  await app.init();
  await runSeed(app);
  await app.listen(0, '127.0.0.1');
  http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
}, 180_000);

afterAll(async () => {
  await app?.close();
  await db?.end();
});

async function login(phone: string, roles: string[] = []) {
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  const s = { token: r2.body.access_token as string, id: r2.body.user.id as string };
  if (roles.length) await db.query(`UPDATE users SET platform_roles = $2 WHERE id = $1`, [s.id, `{${roles.join(',')}}`]);
  return s;
}
const as = (u: { token: string }) => ({ authorization: `Bearer ${u.token}` });

describe('B2: connector mode without any route', () => {
  it('the API started; the routing view says there is no route and that the checkout is closed', async () => {
    const admin = await login('+237690088001', ['platform_admin']);
    const view = await http.get('/v1/admin/payment-routing').set(as(admin)).expect(200);
    expect(view.body).toMatchObject({ source: 'aucune', routes: [], halted: null });
    expect(view.body.warnings).toEqual([expect.objectContaining({ code: 'aucune_route', country: null, method: null, aggregator: null, message: expect.stringMatching(/Aucune route.*checkout est fermé/) })]);
    // The administration can still write: the endpoint answers (here a refusal for an unknown aggregator, not an outage).
    const put = await http
      .put('/v1/admin/payment-routing')
      .set(as(admin))
      .send({ expected_generation: view.body.generation, routes: [{ method: 'mtn_momo', aggregator: 'absent', priority: 1 }], reason: 'premiere table' });
    expect(put.status).toBe(422);
  });

  it('the checkout stays closed: no method offered, 422, no payment row; the decision itself answers PAY-SUSPENDED', async () => {
    const payer = await login('+237690088002');
    const plans = await http.get('/v1/plans?country=CM').expect(200);
    expect(plans.body.payment_methods).toEqual([]);
    const co = await http
      .post('/v1/subscriptions/checkout')
      .set(as(payer))
      .send({ account_type: 'user', account_id: payer.id, plan: 'pro', period: 'monthly', method: 'mtn_momo', phone: '+237690000001' });
    expect(co.status).toBe(422);
    expect((await db.query(`SELECT count(*)::int AS n FROM payments WHERE payer_id = $1`, [payer.id])).rows[0].n).toBe(0);
    const routing = app.get(require('../src/billing/aggregators/payment-routing.service').PaymentRoutingService);
    const refused = await routing.decide({ country: 'CM', method: 'mtn_momo', amountMinor: 2500, currency: 'XAF', paymentId: '11111111-1111-4111-8111-111111111111' }).catch((e: any) => e);
    expect(refused.extra.details).toMatchObject({ rule: 'PAY-SUSPENDED', method: 'mtn_momo' });
  });

  it('the gauge rf_payment_without_route is 1 (alert PaymentWithoutRoute)', async () => {
    const m = await http.get('/v1/metrics').expect(200);
    expect(m.text).toMatch(/^rf_payment_without_route 1$/m);
  });
});
