/**
 * Recette MVP automatisee (dossier 11, scenarios T-NN) : exigences que le parcours pilote ne prouvait pas.
 * Chaque test cite les ID du dossier 01 dans son nom, pour la matrice docs/plan/tracabilite-mvp.md.
 * Runs against TEST_DATABASE_URL (schema reset + migrations + seed).
 */
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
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
  KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
  EXPORTS_DIR: mkdtempSync(join(tmpdir(), 'rf-exports-')),
});
delete process.env.REDIS_URL;

/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../src/config');
const { runMigrations } = require('../src/database/data-source');
const { createApp } = require('../src/bootstrap');
const { runSeed } = require('../src/seed/seed');
const { todayIn, addDays } = require('../src/common/dates');
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
const today: string = todayIn('Africa/Douala');
const auth = (t: string) => ({ authorization: `Bearer ${t}` });

async function login(phone: string, provisionalUserId?: string): Promise<{ token: string; user: any }> {
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http
    .post('/v1/auth/otp/verify')
    .send({ phone, code: r1.body.dev_code, ...(provisionalUserId ? { provisional_user_id: provisionalUserId } : {}) })
    .expect(200);
  return { token: r2.body.access_token, user: r2.body.user };
}

async function sql(query: string, params: unknown[] = []): Promise<any[]> {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  try {
    return (await c.query(query, params)).rows;
  } finally {
    await c.end();
  }
}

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
});

afterAll(async () => {
  await app?.close();
});

describe('recette MVP — exploitation volaille (stock, ventes, depenses, taches)', () => {
  const farmId = randomUUID();
  const batchId = randomUUID();
  let token = '';

  beforeAll(async () => {
    token = (await login('+237690010001')).token;
    await http.post('/v1/farms').set(auth(token)).send({ id: farmId, name: 'Ferme recette', speculations: ['volaille'], country: 'CM' }).expect(201);
    await http
      .post(`/v1/farms/${farmId}/batches`)
      .set(auth(token))
      .send({ id: batchId, name: 'Ponte 1', production_type: 'ponte', start_date: addDays(today, -120), initial_count: 200 })
      .expect(201);
  });

  it('T-04 RG-STK-01 EF-STK-01: stock = entrees - sorties (500 kg - 24 kg = 476 kg)', async () => {
    const items = await http.get(`/v1/stock-items?farm_id=${farmId}`).set(auth(token)).expect(200);
    const feed = items.body.data.find((i: any) => i.category === 'aliment');
    expect(feed).toBeDefined();
    const move = (direction: string, quantity: number, extra: Record<string, unknown> = {}) =>
      http.post(`/v1/farms/${farmId}/stock-movements`).set(auth(token)).send({ id: randomUUID(), item_id: feed.id, movement_date: today, direction, quantity, ...extra });
    await move('entree', 500, { unit_cost: { amount_minor: 300, currency: 'XAF' }, supplier: 'Provenderie du Centre' }).expect(201);
    await move('sortie', 24).expect(201);
    const s = await http.get(`/v1/farms/${farmId}/stock-summary`).set(auth(token)).expect(200);
    expect(s.body.data.find((r: any) => r.item_id === feed.id)).toMatchObject({ quantity: 476, unit: feed.unit });
    // RG-STK-01 "± ajustements": a negative adjustment lowers the stock
    await move('ajustement', -6).expect(201);
    const s2 = await http.get(`/v1/farms/${farmId}/stock-summary`).set(auth(token)).expect(200);
    expect(s2.body.data.find((r: any) => r.item_id === feed.id).quantity).toBe(470);
  });

  it('EF-STK-01: refuses an unknown input, a zero quantity and a malformed date (422 with field paths)', async () => {
    const post = (body: Record<string, unknown>) =>
      http.post(`/v1/farms/${farmId}/stock-movements`).set(auth(token)).send({ id: randomUUID(), item_id: 'aliment_ponte', movement_date: today, direction: 'entree', quantity: 1, ...body });
    const unknown = await post({ item_id: 'inconnu', quantity: 0 }).expect(422);
    expect(unknown.body.error.code).toBe('VALIDATION_ERROR');
    expect(Object.keys(unknown.body.error.fields).sort()).toEqual(['item_id', 'quantity']);
    const badDate = await post({ movement_date: '10/11/2026' }).expect(422);
    expect(Object.keys(badDate.body.error.fields)).toEqual(['movement_date']);
    await post({ direction: 'vol' }).expect(422);
  });

  it('T-10 RG-VEN-01 EF-VEN-01: 50 plateaux x 2 500 XAF = 125 000 (entier, devise de la ferme)', async () => {
    const id = randomUUID();
    const r = await http
      .post(`/v1/farms/${farmId}/sales`)
      .set(auth(token))
      .send({ id, product: 'oeufs_plateau', quantity: 50, unit: 'plateau', unit_price: { amount_minor: 2500, currency: 'XAF' }, client_name: 'Epicerie Soa', payment: 'orange_money', payment_status: 'paye', sale_date: today })
      .expect(201);
    expect(r.body).toMatchObject({ amount: { amount_minor: 125000, currency: 'XAF' }, unit_price: { amount_minor: 2500, currency: 'XAF' }, payment: 'orange_money' });
    // idempotent POST (same client-generated id): one row only
    await http.post(`/v1/farms/${farmId}/sales`).set(auth(token)).send({ id, product: 'oeufs_plateau', quantity: 50, unit: 'plateau', unit_price: { amount_minor: 2500, currency: 'XAF' }, sale_date: today }).expect(201);
    const list = await http.get(`/v1/farms/${farmId}/sales`).set(auth(token)).expect(200);
    expect(list.body.data.filter((s: any) => s.id === id)).toHaveLength(1);
    // the amount is derived, whatever the client sends; fractional quantities round to a minor unit
    const frac = await http
      .post(`/v1/farms/${farmId}/sales`)
      .set(auth(token))
      .send({ id: randomUUID(), product: 'fumier', quantity: 2.5, unit: 'sac', unit_price: { amount_minor: 1001, currency: 'XAF' }, amount: { amount_minor: 1, currency: 'XAF' }, sale_date: today })
      .expect(201);
    expect(frac.body.amount).toEqual({ amount_minor: 2503, currency: 'XAF' });
  });

  it('EF-VEN-01 RG-MDD-06: a sale in another currency than the farm is refused, as are unknown products and payments', async () => {
    const r = await http
      .post(`/v1/farms/${farmId}/sales`)
      .set(auth(token))
      .send({ id: randomUUID(), product: 'licorne', quantity: 1, unit: 'tonne', unit_price: { amount_minor: 100, currency: 'EUR' }, payment: 'troc', sale_date: today })
      .expect(422);
    expect(Object.keys(r.body.error.fields).sort()).toEqual(['payment', 'product', 'unit', 'unit_price.currency']);
  });

  it('T-20 RG-VEN-02 EF-VAC-05: an egg sale is refused during the withdrawal period, with its end date', async () => {
    const until = addDays(today, 7);
    await http
      .post('/v1/health-events')
      .set(auth(token))
      .send({ id: randomUUID(), subject_type: 'batch', subject_id: batchId, event_type: 'traitement', event_date: today, product: 'Oxytetracycline', withdrawal_eggs_until: until })
      .expect(201);
    const sale = (day: string, product = 'oeufs_plateau') =>
      http
        .post(`/v1/farms/${farmId}/sales`)
        .set(auth(token))
        .send({ id: randomUUID(), product, quantity: 10, unit: 'plateau', unit_price: { amount_minor: 2500, currency: 'XAF' }, sale_date: day, subject_type: 'batch', subject_id: batchId });
    const refused = await sale(addDays(today, 3)).expect(422);
    expect(refused.body.error).toMatchObject({ code: 'BUSINESS_RULE', details: { rule: 'RG-VEN-02', until } });
    expect(refused.body.error.message).toContain(until);
    await sale(addDays(today, 8)).expect(201); // after the withdrawal
    await sale(addDays(today, 3), 'fumier').expect(201); // a product not concerned by eggs
  });

  it('RG-JOU-02 RG-CHE-01: cumulative mortality = sum of deaths / initial count, and the live count follows', async () => {
    const day = (n: number, mortality: number) =>
      http.post(`/v1/farms/${farmId}/daily-logs`).set(auth(token)).send({ id: randomUUID(), subject_type: 'batch', subject_id: batchId, log_date: addDays(today, -n), mortality, eggs: 150 });
    await day(2, 4).expect(201);
    await day(1, 6).expect(201);
    const b = await http.get(`/v1/batches/${batchId}`).set(auth(token)).expect(200);
    expect(b.body).toMatchObject({ initial_count: 200, mortality_total: 10, current_count: 190, mortality_pct: 5 });
  });

  it('T-21 EF-DEP-01 RG-MDD-06: expenses are whole minor units; a foreign currency is refused', async () => {
    const ok = await http
      .post(`/v1/farms/${farmId}/expenses`)
      .set(auth(token))
      .send({ id: randomUUID(), category: 'aliment', amount: { amount_minor: 125050, currency: 'XAF' }, payment_method: 'especes', supplier: 'Provenderie', expense_date: today, subject_type: 'batch', subject_id: batchId })
      .expect(201);
    expect(ok.body.amount).toEqual({ amount_minor: 125050, currency: 'XAF' });
    const cdf = await http
      .post(`/v1/farms/${farmId}/expenses`)
      .set(auth(token))
      .send({ id: randomUUID(), category: 'aliment', amount: { amount_minor: 125050, currency: 'CDF' }, expense_date: today })
      .expect(422);
    expect(cdf.body.error.fields['amount.currency']).toContain('XAF');
    await http.post(`/v1/farms/${farmId}/expenses`).set(auth(token)).send({ id: randomUUID(), category: 'autre', amount: { amount_minor: 12.5, currency: 'XAF' }, expense_date: today }).expect(422);
    const list = await http.get(`/v1/farms/${farmId}/expenses`).set(auth(token)).expect(200);
    expect(list.body.data).toHaveLength(1);
  });

  it('EF-KPI-01: KPIs per batch and the month margin (revenue - expenses) in the farm currency', async () => {
    const k = await http.get(`/v1/farms/${farmId}/kpis?period=30d`).set(auth(token)).expect(200);
    expect(k.body.margin).toMatchObject({ revenue: { currency: 'XAF' }, expenses: { amount_minor: 125050, currency: 'XAF' } });
    expect(k.body.margin.margin.amount_minor).toBe(k.body.margin.revenue.amount_minor - k.body.margin.expenses.amount_minor);
    expect(Array.isArray(k.body.kpis)).toBe(true);
    await http.get(`/v1/farms/${farmId}/kpis?period=1y`).set(auth(token)).expect(422);
  });

  it('T-31 EF-TAC-01: ticking a weekly task creates the next occurrence 7 days later', async () => {
    const id = randomUUID();
    await http.post(`/v1/farms/${farmId}/tasks`).set(auth(token)).send({ id, title: 'Pesee hebdomadaire', category: 'pesee', due_date: today, recurrence: 'FREQ=WEEKLY;INTERVAL=1', subject_type: 'batch', subject_id: batchId }).expect(201);
    const done = await http.post(`/v1/tasks/${id}/done`).set(auth(token)).expect(200);
    expect(done.body.task.status).toBe('fait');
    expect(done.body.next).toMatchObject({ title: 'Pesee hebdomadaire', due_date: addDays(today, 7), status: 'a_faire', recurrence: 'FREQ=WEEKLY;INTERVAL=1' });
    // ticking twice does not multiply the occurrences
    const again = await http.post(`/v1/tasks/${id}/done`).set(auth(token)).expect(200);
    expect(again.body.next).toBeNull();
    const open = await http.get(`/v1/farms/${farmId}/tasks?status=a_faire`).set(auth(token)).expect(200);
    expect(open.body.data).toHaveLength(1);
    await http.post(`/v1/farms/${farmId}/tasks`).set(auth(token)).send({ id: randomUUID(), title: 'x', category: 'danse', due_date: today }).expect(422);
  });

  it('EF-CHE-01: a batch can be read, modified (full body), archived; the archive is a soft delete', async () => {
    const id = randomUUID();
    await http.post(`/v1/farms/${farmId}/batches`).set(auth(token)).send({ id, name: 'Chair 2', production_type: 'chair', start_date: addDays(today, -3), initial_count: 100 }).expect(201);
    const read = await http.get(`/v1/batches/${id}`).set(auth(token)).expect(200);
    const patched = await http
      .patch(`/v1/batches/${id}`)
      .set(auth(token))
      .send({ name: 'Chair 2 (renomme)', start_date: read.body.start_date, initial_count: read.body.initial_count })
      .expect(200);
    expect(patched.body.name).toBe('Chair 2 (renomme)');
    await http.delete(`/v1/batches/${id}`).set(auth(token)).expect(204);
    await http.get(`/v1/batches/${id}`).set(auth(token)).expect(404);
    const list = await http.get(`/v1/farms/${farmId}/batches`).set(auth(token)).expect(200);
    expect(list.body.data.map((b: any) => b.id)).not.toContain(id);
  });

  // Regression D-QA-02 (fixed 2026-11-10): absent DTO fields must not overwrite stored values.
  it('EF-CHE-01: PATCH /batches/:id with only the changed field (partial update) answers 200', async () => {
    const id = randomUUID();
    await http.post(`/v1/farms/${farmId}/batches`).set(auth(token)).send({ id, name: 'Chair 3', production_type: 'chair', start_date: addDays(today, -3), initial_count: 100 }).expect(201);
    const patched = await http.patch(`/v1/batches/${id}`).set(auth(token)).send({ name: 'Chair 3 (renomme)' }).expect(200);
    expect(patched.body).toMatchObject({ name: 'Chair 3 (renomme)', initial_count: 100 });
  });
});

describe('recette MVP — authentification, portee, consentements, donnees personnelles', () => {
  it('RG-AUT-01 EF-AUT-01: 5 wrong codes lock the OTP for 15 minutes, even with the right code', async () => {
    const phone = '+237690010002';
    const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
    for (let i = 0; i < 5; i++) {
      const wrong = r1.body.dev_code === '000000' ? '111111' : '000000';
      await http.post('/v1/auth/otp/verify').send({ phone, code: wrong }).expect(401);
    }
    const locked = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(429);
    expect(locked.body.error).toMatchObject({ code: 'RATE_LIMITED' });
  });

  it('RG-AUT-01: an OTP older than 10 minutes is refused', async () => {
    const phone = '+237690010003';
    const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
    const ttl = await sql(`SELECT extract(epoch FROM (expires_at - now()))::float AS left_s FROM otp_codes WHERE phone = $1`, [phone]);
    expect(ttl).toHaveLength(1);
    expect(ttl[0].left_s).toBeGreaterThan(9 * 60);
    expect(ttl[0].left_s).toBeLessThanOrEqual(10 * 60);
    await sql(`UPDATE otp_codes SET expires_at = now() - interval '1 minute' WHERE phone = $1`, [phone]);
    await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(401);
  });

  // Revue securite v5 B1: the former merge (D-QA-01 regression, EF-AUT-02) let anyone take over an account by its id.
  // `provisional_user_id` is now ignored: the account stays where it is, the real account starts empty.
  it('EF-AUT-02: provisional_user_id never merges another account (no proof of possession): its farm stays with it', async () => {
    const provisional = randomUUID();
    const farmId = randomUUID();
    await sql(`INSERT INTO users (id, phone, account_status) VALUES ($1, $2, 'provisoire')`, [provisional, `+2376900${Math.floor(10000 + Math.random() * 89999)}`]);
    await sql(`INSERT INTO farms (id, owner_id, name, speculations, country, currency) VALUES ($1, $2, 'Ferme hors ligne', ARRAY['volaille'], 'CM', 'XAF')`, [farmId, provisional]);
    const s = await login('+237690010004', provisional);
    const farms = await http.get('/v1/farms').set(auth(s.token)).expect(200);
    expect(farms.body.data).toEqual([]);
    const still = await sql(`SELECT account_status, deleted_at FROM users WHERE id = $1`, [provisional]);
    expect(still[0]).toEqual({ account_status: 'provisoire', deleted_at: null });
    expect((await sql(`SELECT owner_id FROM farms WHERE id = $1`, [farmId]))[0].owner_id).toBe(provisional);
  });

  it('EF-AUT-04: a user cannot read, write or list the farm of someone else (scope), and anonymous calls are refused', async () => {
    const owner = await login('+237690010005');
    const intruder = await login('+237690010006');
    const farmId = randomUUID();
    await http.post('/v1/farms').set(auth(owner.token)).send({ id: farmId, name: 'Privee', speculations: ['volaille'], country: 'CM' }).expect(201);
    for (const path of [`/v1/farms/${farmId}`, `/v1/farms/${farmId}/batches`, `/v1/farms/${farmId}/stock-summary`, `/v1/farms/${farmId}/sales`]) {
      const r = await http.get(path).set(auth(intruder.token));
      expect([403, 404]).toContain(r.status);
    }
    const w = await http.post(`/v1/farms/${farmId}/expenses`).set(auth(intruder.token)).send({ id: randomUUID(), category: 'aliment', amount: { amount_minor: 1, currency: 'XAF' }, expense_date: today });
    expect([403, 404]).toContain(w.status);
    expect((await http.get('/v1/farms').set(auth(intruder.token)).expect(200)).body.data).toEqual([]);
    await http.get(`/v1/farms/${farmId}`).expect(401);
  });

  it('EF-CON-01 EF-CON-02 RG-CON-01: consents are versioned, timestamped, separate per scope and revocable', async () => {
    const { token } = await login('+237690010007');
    const post = (scope: string, granted: boolean, version = '2026-10') => http.post('/v1/me/consents').set(auth(token)).send({ scope, granted, text_version: version });
    await post('cgu_confidentialite', true).expect(201);
    await post('surveillance_agregats', true).expect(201);
    const revoked = await post('surveillance_agregats', false, '2026-11').expect(201);
    expect(revoked.body).toMatchObject({ scope: 'surveillance_agregats', granted: false, text_version: '2026-11' });
    expect(revoked.body.revoked_at).toBeTruthy();
    const list = await http.get('/v1/me/consents').set(auth(token)).expect(200);
    expect(list.body.data).toHaveLength(3);
    expect(list.body.data.find((c: any) => c.scope === 'cgu_confidentialite')).toMatchObject({ granted: true, text_version: '2026-10', revoked_at: null });
    expect(list.body.data.every((c: any) => c.granted_at)).toBe(true);
    await post('partage_inconnu', true).expect(422);
    await http.post('/v1/me/consents').set(auth(token)).send({ scope: 'messages_sms', granted: true }).expect(422);
  });

  it('T-25 EF-CON-03: the export contains the user data (JSON), as a request and as a direct download', async () => {
    const { token, user } = await login('+237690010008');
    const farmId = randomUUID();
    await http.post('/v1/farms').set(auth(token)).send({ id: farmId, name: 'Ferme export', speculations: ['volaille'], country: 'CM' }).expect(201);
    const req = await http.post('/v1/me/export').set(auth(token)).expect(202);
    expect(req.body).toMatchObject({ status: 'prete', export_uri: expect.stringContaining('.json') });
    const status = await http.get(`/v1/me/requests/${req.body.request_id}`).set(auth(token)).expect(200);
    expect(status.body).toMatchObject({ type: 'export', status: 'prete' });
    const dump = await http.get('/v1/me/export').set(auth(token)).expect(200);
    expect(dump.body.user).toMatchObject({ id: user.id, phone: '+237690010008' });
    expect(dump.body.farms.map((f: any) => f.id)).toEqual([farmId]);
    expect(dump.body.generated_at).toBeTruthy();
  });

  it('T-25 EF-CON-03: the same export as CSV, one file per table, spreadsheet formulas neutralised', async () => {
    const { token, user } = await login('+237690010018');
    await http.patch('/v1/me').set(auth(token)).send({ name: '=HYPERLINK("http://x","x")' }).expect(200);
    const farmId = randomUUID();
    await http.post('/v1/farms').set(auth(token)).send({ id: farmId, name: 'Ferme CSV', speculations: ['volaille'], country: 'CM' }).expect(201);
    const farms = await http.get('/v1/me/export?format=csv&table=farms').set(auth(token)).expect(200);
    expect(farms.headers['content-type']).toContain('text/csv');
    const [header, line] = farms.text.trim().split('\n');
    expect(header.split(',')).toEqual(expect.arrayContaining(['id', 'name', 'country', 'currency']));
    expect(line).toContain(farmId);
    const me = await http.get('/v1/me/export?format=csv&table=user').set(auth(token)).expect(200);
    expect(me.text).toContain(user.id);
    expect(me.text).toContain(`"'=HYPERLINK(`); // never run by a spreadsheet
    const empty = await http.get('/v1/me/export?format=csv&table=expenses').set(auth(token)).expect(200);
    expect(empty.text.trim().split('\n')).toHaveLength(1); // the header only, columns kept
    await http.get('/v1/me/export?format=csv').set(auth(token)).expect(422);
    await http.get('/v1/me/export?format=csv&table=users').set(auth(token)).expect(422);
    const req = await http.post('/v1/me/export').set(auth(token)).expect(202);
    expect(Object.keys(req.body.csv_uris)).toEqual(expect.arrayContaining(['user', 'consents', 'farms', 'tasks', 'expenses']));
    expect(req.body.csv_uris.farms).toMatch(/farms\.csv$/);
  });

  it('retention: OTP codes expired for more than a day are purged, recent ones kept (revue v9 m-4)', async () => {
    const old = '+237690010031';
    const recent = '+237690010032';
    await sql(`INSERT INTO otp_codes (phone, code_hash, expires_at, created_at) VALUES ($1, 'x', now() - interval '2 days', now() - interval '2 days')`, [old]);
    await sql(`INSERT INTO otp_codes (phone, code_hash, expires_at) VALUES ($1, 'y', now() + interval '5 minutes')`, [recent]);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const purged = await app.get(require('../src/users/retention.service').RetentionService).purgeOtpCodes();
    expect(purged).toBeGreaterThanOrEqual(1);
    expect(await sql(`SELECT phone FROM otp_codes WHERE phone IN ($1, $2)`, [old, recent])).toEqual([{ phone: recent }]);
  });

  it('T-25 EF-CON-04: deletion is scheduled 30 days later and can be cancelled in the meantime', async () => {
    const { token } = await login('+237690010009');
    // The deletion needs a fresh OTP of the account's own number (05 section 3: DELETE /me { otp_code }).
    const otp = async () => (await http.post('/v1/auth/otp/request').send({ phone: '+237690010009' }).expect(200)).body.dev_code as string;
    const del = await http.delete('/v1/me').set(auth(token)).send({ otp_code: await otp() }).expect(202);
    expect(del.body.status).toBe('recue');
    const days = (new Date(del.body.scheduled_for).getTime() - Date.now()) / 86400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThanOrEqual(30);
    const cancelled = await http.post('/v1/me/delete/cancel').set(auth(token)).expect(200);
    expect(cancelled.body.status).toBe('annulee');
    await http.post('/v1/me/delete/cancel').set(auth(token)).expect(404); // nothing left to cancel
    const again = await http.delete('/v1/me').set(auth(token)).send({ otp_code: await otp() }).expect(202);
    await http.post(`/v1/me/requests/${again.body.request_id}/cancel`).set(auth(token)).expect(200);
    const twice = await http.post(`/v1/me/requests/${again.body.request_id}/cancel`).set(auth(token)).expect(422);
    expect(twice.body.error.code).toBe('BUSINESS_RULE');
  });
});

describe('recette MVP — integration (speculations, calendrier type)', () => {
  it('EF-ONB-01 EF-ONB-04: the speculations chosen drive the forms and the task calendar offered (nothing hard-coded)', async () => {
    const { token } = await login('+237690010013');
    const poultry = randomUUID();
    const dogs = randomUUID();
    await http.post('/v1/farms').set(auth(token)).send({ id: poultry, name: 'Volailles', speculations: ['volaille'], country: 'CM' }).expect(201);
    // Decouverte plan: one farm per account (quota), so the kennel belongs to another account.
    const second = await login('+237690010014');
    await http.post('/v1/farms').set(auth(token)).send({ id: randomUUID(), name: 'Seconde ferme', speculations: ['volaille'], country: 'CM' }).expect(429);
    await http.post('/v1/farms').set(auth(second.token)).send({ id: dogs, name: 'Chenil', speculations: ['chien'], country: 'CM' }).expect(201);
    const codes = async (farm: string, kind: string) => {
      const r = await http.get(`/v1/params/resolved?farm_id=${farm}&kind=${kind}`).set(auth(farm === dogs ? second.token : token));
      return r.status === 404 ? [] : Object.values(r.body.objects).map((o: any) => o.code);
    };
    const poultryTemplates = await codes(poultry, 'task_template');
    expect(poultryTemplates).toEqual(expect.arrayContaining(['nettoyage_abreuvoirs', 'pesee_hebdo_chair']));
    expect(await codes(dogs, 'task_template')).not.toContain('pesee_hebdo_chair');
    expect(await codes(poultry, 'form')).toContain('batch_volaille');
    expect(await codes(dogs, 'form')).not.toContain('batch_volaille');
    expect(await codes(dogs, 'form')).toContain('dog');
  });
});

describe('recette MVP — analytique, drapeaux, referentiels', () => {
  it('EF-ANA-01: usage events are pseudonymised (device hash, no user text) and refused once the user opted out', async () => {
    const { token, user } = await login('+237690010010');
    const ts = new Date().toISOString();
    const ok = await http
      .post('/v1/analytics/events')
      .set(auth(token))
      .send({ device_id_hash: 'h-abc', events: [{ name: 'screen_view', ts, props: { screen: 'E05' } }, { name: 'reminder_confirmed', ts }] })
      .expect(202);
    expect(ok.body).toEqual({ accepted: 2 });
    // analytique-usage 0.1.0 x-transition.device_id_hash : le champ d'une ancienne application est accepte mais jamais enregistre (pseudonymisation renforcee, BE-13).
    const rows = await sql(`SELECT name, device_id_hash, props FROM analytics_events WHERE user_id = $1 ORDER BY name DESC`, [user.id]);
    expect(rows).toEqual([
      { name: 'screen_view', device_id_hash: null, props: { screen: 'E05' } },
      { name: 'reminder_confirmed', device_id_hash: null, props: {} },
    ]);
    await http.post('/v1/analytics/events').set(auth(token)).send({ events: [{ ts }] }).expect(422);
    await sql(`UPDATE users SET analytics_opt_out = true WHERE id = $1`, [user.id]);
    const refused = await http.post('/v1/analytics/events').set(auth(token)).send({ events: [{ name: 'screen_view', ts }] }).expect(403);
    expect(refused.body.error).toMatchObject({ code: 'FORBIDDEN', details: { rule: 'ANALYTICS-OPT-OUT' } });
    expect(await sql(`SELECT 1 FROM analytics_events WHERE user_id = $1`, [user.id])).toHaveLength(2);
  });

  it('EF-ANA-04: feature flags are resolved per user (country, plan, cohort) and returned as booleans', async () => {
    const { token } = await login('+237690010011');
    const f = await http.get('/v1/feature-flags').set(auth(token)).expect(200);
    expect(Object.keys(f.body.flags).length).toBeGreaterThan(0);
    expect(Object.values(f.body.flags).every((v) => typeof v === 'boolean')).toBe(true);
    await http.get('/v1/feature-flags').expect(401);
  });

  it('T-34 RG-ABO-01 EF-ABO-02: an expired Pro subscription keeps its modules 7 days (grace), then falls back; data stays', async () => {
    const { token, user } = await login('+237690010015');
    const farmId = randomUUID();
    await http.post('/v1/farms').set(auth(token)).send({ id: farmId, name: 'Ferme grace', speculations: ['volaille'], country: 'CM' }).expect(201);
    const setExpiry = (daysAgo: number, graceDays: number) =>
      sql(
        `INSERT INTO subscriptions (account_type, account_id, plan, period, status, started_at, expires_at, grace_until)
         VALUES ('user', $1, 'pro', 'mensuel', 'actif', now() - interval '40 days', now() - ($2 || ' days')::interval, now() - ($2 || ' days')::interval + ($3 || ' days')::interval)
         ON CONFLICT (account_type, account_id) DO UPDATE SET expires_at = EXCLUDED.expires_at, grace_until = EXCLUDED.grace_until`,
        [user.id, String(daysAgo), String(graceDays)],
      );
    await setExpiry(3, 7); // expired 3 days ago, 4 days of grace left
    const inGrace = (await http.get('/v1/me').set(auth(token)).expect(200)).body.entitlements;
    expect(inGrace).toMatchObject({ plan: 'pro', status: 'grace' });
    expect(inGrace.features).toContain('certificat_qr');
    await setExpiry(8, 7); // expired 8 days ago, grace over
    const after = (await http.get('/v1/me').set(auth(token)).expect(200)).body.entitlements;
    expect(after.plan).toBe('decouverte');
    expect(after.features).not.toContain('certificat_qr');
    // the data is never deleted for non payment
    await http.get(`/v1/farms/${farmId}`).set(auth(token)).expect(200);
  });

  it('EF-ABO-02 EF-ABO-01: the catalogue prices are integers in minor units with a currency, never floats', async () => {
    const plans = await http.get('/v1/plans?country=CM').expect(200);
    const pro = plans.body.data.find((p: any) => p.code === 'pro');
    expect(Number.isInteger(pro.price.monthly.amount_minor)).toBe(true);
    expect(pro.price.monthly.currency).toMatch(/^[A-Z]{3}$/);
    const { token } = await login('+237690010012');
    const me = await http.get('/v1/me').set(auth(token)).expect(200);
    expect(me.body.entitlements).toMatchObject({ plan: 'decouverte', token: expect.any(String) });
    expect(me.body.entitlements.features).not.toContain('certificat_qr');
  });
});

describe('recette MVP — aucun pays ni devise code en dur', () => {
  it('EF-ONB-02: a country without a published country pack has no currency: the farm is refused, never XAF', async () => {
    const { token } = await login('+237690004501');
    const r = await http.post('/v1/farms').set(auth(token)).send({ id: randomUUID(), name: 'Ferme sans pack', speculations: ['volaille'], country: 'ZZ' }).expect(422);
    expect(r.body.error).toMatchObject({ code: 'VALIDATION_ERROR', fields: { country: expect.stringContaining('ZZ') } });
  });

  /** Publishes a minimal country pack (the repository only ships pays.CM). */
  async function publishCountryPack(country: string, currency: string, objects: unknown[] = [], phone?: unknown): Promise<void> {
    const [pack] = await sql(`INSERT INTO param_packs (code, level, scope_ref, title) VALUES ($1, 'pays', $2, $1) RETURNING id`, [`pays.${country}`, country]);
    const doc = { pack: `pays.${country}`, version: '1.0.0', level: 'pays', requires: { 'global.core': '^1.0.0' }, country, currency, languages: ['fr'], objects, ...(phone ? { phone } : {}) };
    await sql(`INSERT INTO param_pack_versions (pack_id, version, status, content, published_at) VALUES ($1, '1.0.0', 'publie', $2, now())`, [pack.id, doc]);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    app.get(require('../src/params/params.service').ParamsService).invalidate();
  }

  async function cooperative(phone: string, country: string, currency: string): Promise<{ token: string; orgId: string }> {
    const manager = await login(phone);
    const orgId = randomUUID();
    await sql(`INSERT INTO organisations (id, name, type, country, currency) VALUES ($1, 'Cooperative', 'cooperative', $2, $3)`, [orgId, country, currency]);
    await sql(`INSERT INTO memberships (user_id, organisation_id, role, status) VALUES ($1, $2, 'admin', 'actif')`, [manager.user.id, orgId]);
    return { token: manager.token, orgId };
  }

  const importOne = async (token: string, orgId: string, phone: string) =>
    (
      await http
        .post('/v1/imports')
        .set(auth(token))
        .send({ kind: 'farmers', organisation_id: orgId, csv: `phone,name,farm_name,region,speculations
${phone},Awa Diop,Ferme ${phone},Thies,volaille
` })
        .expect(201)
    ).body;

  it("P1.5 EF-ONB-02: imported farms take the cooperative's country and the currency of its country pack (not CM / XAF)", async () => {
    await publishCountryPack('SN', 'XOF', [
      { kind: 'plan_price', code: 'pro', currency: 'XOF', monthly_minor: 1500, yearly_minor: 15000 },
      { kind: 'payment_method', code: 'wave', label: 'Wave' },
    // The phone block lets +221 numbers sign in by OTP (calling code of a published pack, revue v6 M2).
    ], { calling_code: '221', national_numbers: [{ prefixes: ['7'], length: 9 }], national_example: '77 000 00 01' });
    const coop = await cooperative('+237690004502', 'SN', 'XOF');
    const imp = await importOne(coop.token, coop.orgId, '+221770004503');
    expect(imp.valid_rows).toBe(1);
    await http.post(`/v1/imports/${imp.job_id}/commit`).set(auth(coop.token)).expect(200);
    const farms = await sql(`SELECT f.country, f.currency FROM farms f JOIN users u ON u.id = f.owner_id WHERE u.phone = '+221770004503'`);
    expect(farms).toEqual([{ country: 'SN', currency: 'XOF' }]);
  });

  it('EF-ABO-01 EF-ABO-03: the checkout uses the catalogue of the payer country, never the Cameroon one', async () => {
    const { token, user } = await login('+237690004508');
    await sql(`UPDATE users SET country = 'ZZ' WHERE id = $1`, [user.id]); // a country without a country pack
    const r = await http
      .post('/v1/subscriptions/checkout')
      .set(auth(token))
      .send({ account_type: 'user', account_id: user.id, plan: 'pro', period: 'monthly', method: 'orange_money', phone: '+237690004508' })
      .expect(422);
    expect(r.body.error).toMatchObject({ code: 'BUSINESS_RULE', details: expect.objectContaining({ country: 'ZZ' }) });
    expect(await sql(`SELECT 1 FROM payments WHERE payer_id = $1`, [user.id])).toEqual([]);
  });

  it('GET /plans without ?country= and without DEFAULT_COUNTRY: 422, no coded country', async () => {
    const saved = process.env.DEFAULT_COUNTRY;
    delete process.env.DEFAULT_COUNTRY;
    reloadConfig();
    try {
      const r = await http.get('/v1/plans').expect(422);
      expect(r.body.error.fields).toMatchObject({ country: expect.any(String) });
    } finally {
      if (saved !== undefined) process.env.DEFAULT_COUNTRY = saved;
      reloadConfig();
    }
    process.env.DEFAULT_COUNTRY = 'CM';
    reloadConfig();
    try {
      expect((await http.get('/v1/plans').expect(200)).body.country).toBe('CM');
    } finally {
      if (saved === undefined) delete process.env.DEFAULT_COUNTRY;
      else process.env.DEFAULT_COUNTRY = saved;
      reloadConfig();
    }
  });

  it('EF-ABO-01 EF-ABO-03 P1.5: an imported SN farmer has an SN account: SN catalogue and payment method at checkout (end to end)', async () => {
    const coop = await cooperative('+237690004509', 'SN', 'XOF');
    const imp = await importOne(coop.token, coop.orgId, '+221770004510');
    await http.post(`/v1/imports/${imp.job_id}/commit`).set(auth(coop.token)).expect(200);
    const farmer = await login('+221770004510');
    expect((await http.get('/v1/me').set(auth(farmer.token)).expect(200)).body.country).toBe('SN');
    const co = await http
      .post('/v1/subscriptions/checkout')
      .set(auth(farmer.token))
      .send({ account_type: 'user', account_id: farmer.user.id, plan: 'pro', period: 'monthly', method: 'wave', phone: '+221770004510' })
      .expect(201);
    expect(co.body.amount).toEqual({ amount_minor: 1500, currency: 'XOF' });
    // A member invited by the cooperative is also created in its country.
    await http.post(`/v1/organisations/${coop.orgId}/members`).set(auth(coop.token)).send({ phone: '+221770004511', name: 'Agent SN', role: 'agent' }).expect(201);
    expect(await sql(`SELECT country FROM users WHERE phone = '+221770004511'`)).toEqual([{ country: 'SN' }]);
  });

  it('PATCH /me country: only a served country pack; the account currency follows; refused during a paid subscription', async () => {
    const { token, user } = await login('+237690004512');
    await http.patch('/v1/me').set(auth(token)).send({ country: 'ZZ' }).expect(422);
    // A currency sent with the country change cannot contradict the country pack (revue v7 m-d).
    const clash = await http.patch('/v1/me').set(auth(token)).send({ country: 'SN', default_currency: 'XAF' }).expect(422);
    expect(clash.body.error.fields).toMatchObject({ default_currency: expect.stringContaining('XOF') });
    const me = (await http.patch('/v1/me').set(auth(token)).send({ country: 'SN' }).expect(200)).body;
    expect(me).toMatchObject({ country: 'SN', default_currency: 'XOF' });
    await sql(
      `INSERT INTO subscriptions (account_type, account_id, plan, period, price_minor, currency, status, expires_at) VALUES ('user', $1, 'pro', 'mensuel', 1500, 'XOF', 'actif', now() + interval '20 days')`,
      [user.id],
    );
    const r = await http.patch('/v1/me').set(auth(token)).send({ country: 'CM' }).expect(422);
    expect(r.body.error.details.rule).toBe('ACCOUNT-COUNTRY');
    expect((await http.get('/v1/me').set(auth(token)).expect(200)).body.country).toBe('SN');
  });

  it('PATCH /me country: a country whose only version is in progressive rollout is not served', async () => {
    const [pack] = await sql(`INSERT INTO param_packs (code, level, scope_ref, title) VALUES ('pays.ZY', 'pays', 'ZY', 'pays.ZY') RETURNING id`);
    const doc = { pack: 'pays.ZY', version: '1.0.0', level: 'pays', requires: { 'global.core': '^1.0.0' }, country: 'ZY', currency: 'ZYZ', languages: ['fr'], objects: [] };
    await sql(`INSERT INTO param_pack_versions (pack_id, version, status, content, published_at, rollout) VALUES ($1, '1.0.0', 'publie', $2, now(), '{"percent": 10}')`, [pack.id, doc]);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    app.get(require('../src/params/params.service').ParamsService).invalidate();
    const { token } = await login('+237690004513');
    await http.patch('/v1/me').set(auth(token)).send({ country: 'ZY' }).expect(422);
  });

  it('P1.5: an import is refused when the cooperative currency differs from its country pack, or the country has no pack', async () => {
    const wrong = await cooperative('+237690004504', 'SN', 'XAF'); // organisations.currency DEFAULT 'XAF'
    const imp = await importOne(wrong.token, wrong.orgId, '+221770004505');
    const r = await http.post(`/v1/imports/${imp.job_id}/commit`).set(auth(wrong.token)).expect(422);
    expect(r.body.error.fields).toMatchObject({ currency: expect.stringContaining('XOF') });
    const none = await cooperative('+237690004506', 'ZZ', 'ZZZ');
    const imp2 = await importOne(none.token, none.orgId, '+221770004507');
    const r2 = await http.post(`/v1/imports/${imp2.job_id}/commit`).set(auth(none.token)).expect(422);
    expect(r2.body.error.fields).toMatchObject({ country: expect.stringContaining('ZZ') });
    expect(await sql(`SELECT 1 FROM users u JOIN farms f ON f.owner_id = u.id WHERE u.phone IN ('+221770004505', '+221770004507')`)).toEqual([]);
  });

  it("Q-MOB-CTRY-01: a national number is completed with the calling code of the cooperative's country pack, never a coded one", async () => {
    // pays.CM ships a phone block (calling_code 237, national_numbers [{ prefixes: ['6'], length: 9 }]).
    const cm = await cooperative('+237690004510', 'CM', 'XAF');
    const ok = await importOne(cm.token, cm.orgId, '6 90 00 45 11');
    expect(ok).toMatchObject({ valid_rows: 1, errors: [] });
    expect(ok.preview[0].phone).toBe('+237690004511');
    await http.post(`/v1/imports/${ok.job_id}/commit`).set(auth(cm.token)).expect(200);
    expect(await sql(`SELECT f.country FROM farms f JOIN users u ON u.id = f.owner_id WHERE u.phone = '+237690004511'`)).toEqual([{ country: 'CM' }]);

    // Not the national shape of the country: refused with the calling code in the message.
    const bad = await importOne(cm.token, cm.orgId, '770004512');
    expect(bad.valid_rows).toBe(0);
    expect(bad.errors).toEqual([{ row: 2, field: 'phone', message: expect.stringContaining('+237') }]);

    // A country without phone block (ZY: no country pack at all): E.164 only, clear message,
    // and above all no "+237" invented for a cooperative of another country.
    const sn = await cooperative('+237690004513', 'ZY', 'ZZZ');
    const national = await importOne(sn.token, sn.orgId, '690004514');
    expect(national.valid_rows).toBe(0);
    expect(national.errors).toEqual([{ row: 2, field: 'phone', message: expect.stringContaining('aucun format national') }]);
    expect((await importOne(sn.token, sn.orgId, '+221770004515')).valid_rows).toBe(1);
    // pays.SN has a phone block: its national numbers are completed with +221.
    const snCoop = await cooperative('+237690004516', 'SN', 'XOF');
    expect((await importOne(snCoop.token, snCoop.orgId, '77 000 45 17')).preview[0].phone).toBe('+221770004517');
  });

  it('Q-MOB-CTRY-01: adding a member by national number follows the organisation country pack', async () => {
    const cm = await cooperative('+237690004520', 'CM', 'XAF');
    const r = await http.post(`/v1/organisations/${cm.orgId}/members`).set(auth(cm.token)).send({ phone: '690004521', name: 'Agent', role: 'agent' }).expect(201);
    expect(r.body.phone).toBe('+237690004521');
    const sn = await cooperative('+237690004522', 'ZY', 'ZZZ');
    const refused = await http.post(`/v1/organisations/${sn.orgId}/members`).set(auth(sn.token)).send({ phone: '690004523', role: 'agent' }).expect(422);
    expect(refused.body.error.fields.phone).toContain('aucun format national');
  });

  it('Q-MOB-CTRY-01: the OTP request carries no country, so a national number is refused (E.164 only)', async () => {
    const r = await http.post('/v1/auth/otp/request').send({ phone: '690004530' }).expect(422);
    expect(r.body.error.fields.phone).toContain('format E.164 attendu');
    expect(r.body.error.fields.phone).not.toContain('237');
    await http.post('/v1/auth/otp/request').send({ phone: '+237690004530' }).expect(200);
  });

  it('Q-MOB-CTRY-01: a new account takes the country whose pack owns the calling code', async () => {
    const u = await login('+237690004531');
    expect((await sql(`SELECT country FROM users WHERE id = $1`, [u.user.id]))[0].country).toBe('CM');
  });

  it('Q-MOB-CTRY-01: a new +221 account is created in SN, whose published pack owns calling code 221 (not in CM)', async () => {
    const u = await login('+221770004540');
    expect((await sql(`SELECT country FROM users WHERE id = $1`, [u.user.id]))[0].country).toBe('SN');
  });

  /** OTP answers compared with OTP_DEV_ECHO off (the dev echo returns the code by design, never in production). */
  async function withoutDevEcho<T>(fn: () => Promise<T>): Promise<T> {
    const saved = process.env.OTP_DEV_ECHO;
    process.env.OTP_DEV_ECHO = 'false';
    reloadConfig();
    try {
      return await fn();
    } finally {
      if (saved === undefined) delete process.env.OTP_DEV_ECHO;
      else process.env.OTP_DEV_ECHO = saved;
      reloadConfig();
    }
  }
  const otpSent = async (phone: string) => sql(`SELECT 1 FROM outbound_messages WHERE recipient_phone = $1 AND template_code = 'otp_sms'`, [phone]);
  /** The OTP SMS leaves outside the answer path (contre-revue v8 M-1): wait for its journal row, or for its absence. */
  async function otpSentEventually(phone: string, count: number): Promise<number> {
    let n = 0;
    for (let i = 0; i < 50; i++) {
      n = (await otpSent(phone)).length;
      if (n >= count) return n;
      await new Promise((r) => setTimeout(r, 20));
    }
    return n;
  }

  it('contre-revue v7 B1/M2, v8 M-1: OTP request always answers { sent: true }; no account and no pack for the calling code: no SMS (decoy code only)', async () => {
    await withoutDevEcho(async () => {
      const r = await http.post('/v1/auth/otp/request').send({ phone: '+33612345678' }).expect(200);
      expect(r.body).toEqual({ sent: true, retry_after_s: 60 });
    });
    expect(await otpSentEventually('+33612345678', 1)).toBe(0);
    // verify checks the code first: the decoy code is never right, so 401 (no account is created).
    await http.post('/v1/auth/otp/verify').send({ phone: '+33612345678', code: '123456' }).expect(401);
    expect(await sql(`SELECT 1 FROM users WHERE phone = '+33612345678'`)).toEqual([]);
  });

  it('contre-revue v8 M-1: request then 6 wrong codes give the same statuses AND bodies with and without account', async () => {
    // +33 account created by the import of a CM cooperative (any E.164 is accepted there); +33 has no country pack.
    const coop = await cooperative('+237690004590', 'CM', 'XAF');
    const imp = await importOne(coop.token, coop.orgId, '+33612349001');
    await http.post(`/v1/imports/${imp.job_id}/commit`).set(auth(coop.token)).expect(200);
    expect(await sql(`SELECT country FROM users WHERE phone = '+33612349001'`)).toEqual([{ country: 'CM' }]);
    const shape = (r: { status: number; body: any }) => ({ status: r.status, body: r.body });
    await withoutDevEcho(async () => {
      const steps: Array<[unknown, unknown]> = [];
      const ask = (phone: string) => http.post('/v1/auth/otp/request').send({ phone });
      steps.push([shape(await ask('+33612349001')), shape(await ask('+33612349002'))]);
      for (let i = 0; i < 6; i++) {
        const bad = (phone: string) => http.post('/v1/auth/otp/verify').send({ phone, code: '000000' });
        steps.push([shape(await bad('+33612349001')), shape(await bad('+33612349002'))]);
      }
      for (const [withAccount, without] of steps) expect(withAccount).toEqual(without);
      expect(steps.map(([a]) => (a as { status: number }).status)).toEqual([200, 401, 401, 401, 401, 401, 429]);
      expect((steps[1][0] as { body: any }).body.error.message).toBe('Code invalide');
    });
    // The account got its SMS (outside the answer path); the number without account never gets one.
    expect(await otpSentEventually('+33612349001', 1)).toBe(1);
    expect(await otpSentEventually('+33612349002', 1)).toBe(0);
  });

  it('revue v6 M2 / v7: OTP answers never reveal whether an account exists (same status and body, request and verify)', async () => {
    // An existing account with a foreign number (invited or imported in E.164) and a number without account,
    // same calling code (+33, owned by no published country pack).
    await sql(`INSERT INTO users (phone, full_name, account_status, country) VALUES ('+33612340001', 'Existant', 'provisoire', 'CM')`);
    const ask = (phone: string) => http.post('/v1/auth/otp/request').send({ phone });
    const check = (phone: string) => http.post('/v1/auth/otp/verify').send({ phone, code: '000000' });
    const shape = (r: { status: number; body: unknown }) => ({ status: r.status, body: r.body });
    await withoutDevEcho(async () => {
      const [withAccount, without] = [await ask('+33612340001'), await ask('+33612340002')];
      expect(shape(withAccount)).toEqual({ status: 200, body: { sent: true, retry_after_s: 60 } });
      expect(shape(withAccount)).toEqual(shape(without));
      // The existing account gets its code (its country is users.country); the unknown number gets no SMS.
      expect(await otpSentEventually('+33612340001', 1)).toBe(1);
      expect(await otpSentEventually('+33612340002', 1)).toBe(0);

      // The per-number counter applies first, whatever the answer would be (3 requests per window: the 4th is 429).
      for (let i = 0; i < 2; i++) {
        await ask('+33612340001');
        await ask('+33612340002');
      }
      const [limitedWith, limitedWithout] = [await ask('+33612340001'), await ask('+33612340002')];
      expect(limitedWith.status).toBe(429);
      // Same answer; retry_after_s counts down from each number's own window start (a second apart at most).
      const sansDelay = (r: { status: number; body: any }) => ({ ...shape(r), body: { ...r.body, error: { ...r.body.error, details: {} } } });
      expect(sansDelay(limitedWith)).toEqual(sansDelay(limitedWithout));
      expect(Math.abs(limitedWith.body.error.details.retry_after_s - limitedWithout.body.error.details.retry_after_s)).toBeLessThanOrEqual(2);
    });
    // verify: a number without issued code, with or without account: identical 401.
    await sql(`INSERT INTO users (phone, full_name, account_status, country) VALUES ('+33612340009', 'Existant', 'actif', 'CM')`);
    const [v1, v2] = [await check('+33612340009'), await check('+33612340008')];
    expect(v1.status).toBe(401);
    expect(shape(v1)).toEqual(shape(v2));
  });

  it('contre-revue v7 B1: a served country pack without phone block never blocks existing accounts; new numbers fall back to the latest version with one', async () => {
    const existing = await login('+237690004580');
    expect(existing.user.id).toEqual(expect.any(String));
    // Serve a pays.CM version without phone block (as after a rollback to 1.0.0, or a publication without the block).
    const [pack] = await sql(`SELECT id FROM param_packs WHERE code = 'pays.CM'`);
    const [served] = await sql(`SELECT content FROM param_pack_versions WHERE pack_id = $1 AND status = 'publie' ORDER BY published_at DESC LIMIT 1`, [pack.id]);
    const noPhone = { ...served.content, version: '9.0.0' };
    delete noPhone.phone;
    await sql(`INSERT INTO param_pack_versions (pack_id, version, status, content, signature, published_at) VALUES ($1, '9.0.0', 'publie', $2, 'test', now())`, [pack.id, noPhone]);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const params = app.get(require('../src/params/params.service').ParamsService);
    params.invalidate();
    try {
      expect((await params.countryPack('CM')).version).toBe('9.0.0');
      // Existing +237 account: 200 and the SMS goes out (country = users.country).
      const before = (await otpSent('+237690004580')).length;
      await withoutDevEcho(async () => {
        expect((await http.post('/v1/auth/otp/request').send({ phone: '+237690004580' }).expect(200)).body).toEqual({ sent: true, retry_after_s: 60 });
      });
      expect(await otpSentEventually('+237690004580', before + 1)).toBe(before + 1);
      // A new +237 number: the calling code still comes from the latest pays.CM version that has a phone block.
      expect(await params.countryOfPhone('+237690004581')).toBe('CM');
      // Same fallback for national numbers (imports, members, generic inbound entries; contre-revue v8 m-1).
      expect(await params.countryPhone('CM')).toMatchObject({ calling_code: '237' });
      const fresh = await login('+237690004581');
      expect((await sql(`SELECT country FROM users WHERE id = $1`, [fresh.user.id]))[0].country).toBe('CM');
    } finally {
      await sql(`DELETE FROM param_pack_versions WHERE pack_id = $1 AND version = '9.0.0'`, [pack.id]);
      params.invalidate();
    }
  });

  it('contre-revue v7 B1: the studio refuses to roll a country pack back to a version without phone block when the served one has one', async () => {
    const pub = await login('+237690004582');
    await sql(`UPDATE users SET platform_roles = '{param_publisher,param_reviewer}' WHERE id = $1`, [pub.user.id]);
    const publisher = await login('+237690004582');
    const [pack] = await sql(`SELECT id FROM param_packs WHERE code = 'pays.CM'`);
    const [served] = await sql(`SELECT content FROM param_pack_versions WHERE pack_id = $1 AND status = 'publie' ORDER BY published_at DESC LIMIT 1`, [pack.id]);
    const old = { ...served.content, version: '0.9.0' };
    delete old.phone;
    await sql(`INSERT INTO param_pack_versions (pack_id, version, status, content, signature, published_at, retired_at) VALUES ($1, '0.9.0', 'retire', $2, 'test', now(), now())`, [pack.id, old]);
    try {
      const r = await http.post('/v1/studio/packs/pays.CM/rollback').set(auth(publisher.token)).send({ to_version: '0.9.0', reason: 'test' }).expect(422);
      expect(JSON.stringify(r.body.error)).toContain('bloc phone');
      expect((await sql(`SELECT status FROM param_pack_versions WHERE pack_id = $1 AND version = '0.9.0'`, [pack.id]))[0].status).toBe('retire');
    } finally {
      await sql(`DELETE FROM param_pack_versions WHERE pack_id = $1 AND version = '0.9.0'`, [pack.id]);
    }
  });

  it('Q-PAR-PHONE-03: without farm, parameters come from the account country and EVERY published filiere (never CM nor a coded species)', async () => {
    const { token } = await login('+237690004560');
    await http.patch('/v1/me').set(auth(token)).send({ country: 'SN' }).expect(200);
    const packsOf = (pv: string) => pv.split('+').map((x) => x.split('@')[0]);
    const filieres = (await sql(`SELECT DISTINCT p.code FROM param_packs p JOIN param_pack_versions v ON v.pack_id = p.id WHERE p.level = 'filiere' AND v.status = 'publie' ORDER BY p.code`)).map((r: any) => r.code);
    expect(filieres.length).toBeGreaterThanOrEqual(2);

    const resolved = await http.get('/v1/params/resolved').set(auth(token)).expect(200);
    expect(packsOf(resolved.body.param_version)).toEqual(['global.core', ...filieres, 'pays.SN']);
    const explicit = await http.get('/v1/params/resolved?country=CM').set(auth(token)).expect(200);
    expect(packsOf(explicit.body.param_version)).toEqual(['global.core', ...filieres, 'pays.CM']);

    const protocols = await http.get('/v1/protocols').set(auth(token)).expect(200);
    expect(packsOf(protocols.body.param_version)).toContain('pays.SN');
    expect(packsOf(protocols.body.param_version)).not.toContain('pays.CM');

    const manifest = await http.get('/v1/params/manifest').set(auth(token)).expect(200);
    expect(manifest.body.map((m: any) => m.pack)).toEqual(['global.core', ...filieres, 'pays.SN']);
    const pull = await http.get('/v1/sync/pull?since=0&entities=params').set(auth(token)).expect(200);
    expect(pull.body.params_manifest.map((m: any) => m.pack)).toEqual(['global.core', ...filieres, 'pays.SN']);
  });

  it('revue v6 m3: generic /inbound/sms and /inbound/ussd normalise a national number with DEFAULT_COUNTRY, else a 200 that handles nothing (logged), never a reply to it (v7 m-b)', async () => {
    const saved = process.env.DEFAULT_COUNTRY;
    const sent = async (phone: string) => sql(`SELECT 1 FROM outbound_messages WHERE recipient_phone = $1`, [phone]);
    try {
      process.env.DEFAULT_COUNTRY = 'CM'; // pays.CM ships a phone block
      reloadConfig();
      const known = await login('+237690004570');
      const r = await http.post('/v1/inbound/sms').send({ from: '6 90 00 45 70', text: 'bonjour' }).expect(200);
      expect(r.body.reply).toMatch(/non compris/); // recognised as +237690004570 (an account), not "numéro inconnu"
      expect(await sent('+237690004570')).not.toEqual([]);
      expect(await sent('690004570')).toEqual([]);
      const u = await http.post('/v1/inbound/ussd').send({ session_id: 'm3-cm', phone: '690004570', text: '' }).expect(200);
      expect(u.body.response).not.toMatch(/inconnu/i);
      expect(known.user.id).toEqual(expect.any(String));

      delete process.env.DEFAULT_COUNTRY; // no country: national numbers are refused
      reloadConfig();
      // No 4xx: an aggregator would retry forever. SMS: handled nothing; USSD: a short closing screen.
      const ignored = await http.post('/v1/inbound/sms').send({ from: '690004571', text: 'bonjour' }).expect(200);
      expect(ignored.body).toEqual({ handled: false, reminder_id: null, reply: null });
      const end = await http.post('/v1/inbound/ussd').send({ session_id: 'm3-none', phone: '690004571', text: '' }).expect(200);
      expect(end.body.response).toMatch(/^END /);
      expect(await sent('690004571')).toEqual([]);
      // Contract: only 200 is declared in openapi.json (regenerated by npm run openapi).
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const spec = require('../openapi.json');
      for (const path of ['/v1/inbound/sms', '/v1/inbound/ussd']) expect(Object.keys(spec.paths[path].post.responses).sort()).toEqual(['200']);
    } finally {
      if (saved === undefined) delete process.env.DEFAULT_COUNTRY;
      else process.env.DEFAULT_COUNTRY = saved;
      reloadConfig();
    }
  });
});
