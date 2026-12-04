/**
 * GET /v1/metrics (lot P0 v5, ADR-010) : format Prometheus, compteur de sync, histogramme par modele de route,
 * absence de donnees personnelles, jeton. Runs against TEST_DATABASE_URL (schema reset + migrations + seed).
 */
import { mkdtempSync } from 'fs';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { OPENAPI } from './openapi-contract';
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
delete process.env.METRICS_TOKEN;

/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../src/config');
const { runMigrations } = require('../src/database/data-source');
const { createApp } = require('../src/bootstrap');
const { runSeed } = require('../src/seed/seed');
const { todayIn, addDays } = require('../src/common/dates');
const { SMS_PROVIDER } = require('../src/notifications/providers');
const { StudioService } = require('../src/studio/studio.service');
const { RemindersService } = require('../src/health/reminders.service');
const { DataSource } = require('typeorm');
/* eslint-enable @typescript-eslint/no-var-requires */

const today: string = todayIn('Africa/Douala');
const PHONE = '+237690007777';
let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let token = '';
const farmId = randomUUID();
const auth = () => ({ authorization: `Bearer ${token}` });

/** Value of the sample `name{labels}` in a Prometheus text, or null. */
function sample(text: string, name: string, labels: Record<string, string> = {}): number | null {
  for (const line of text.split('\n')) {
    if (line.startsWith('#') || !line.startsWith(name)) continue;
    const m = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+(\S+)$/.exec(line);
    if (!m || m[1] !== name) continue;
    const got = Object.fromEntries([...(m[2] ?? '').matchAll(/(\w+)="([^"]*)"/g)].map((x) => [x[1], x[2]]));
    if (Object.entries(labels).every(([k, v]) => got[k] === v)) return Number(m[3]);
  }
  return null;
}
const scrape = () => http.get('/v1/metrics');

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
  const r1 = await http.post('/v1/auth/otp/request').send({ phone: PHONE }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone: PHONE, code: r1.body.dev_code }).expect(200);
  token = r2.body.access_token;
  await http.post('/v1/farms').set(auth()).send({ id: farmId, name: 'Ferme Metrics Privee', speculations: ['volaille'], country: 'CM' }).expect(201);
});

afterAll(async () => {
  await app?.close();
});

describe('GET /v1/metrics', () => {
  it('200, Content-Type text/plain version 0.0.4, sans authentification, noms attendus par les alertes', async () => {
    const r = await scrape().expect(200);
    expect(r.headers['content-type']).toMatch(/^text\/plain; version=0\.0\.4/);
    for (const n of [
      'http_request_duration_seconds',
      'rf_sync_push_changes_total',
      'rf_outbound_queue_depth',
      'rf_outbound_oldest_pending_seconds',
      'rf_sms_sent_total',
      'rf_reminders_recomputed_total',
      'rf_reminders_recompute_failures_total',
      'rf_payments_pending_webhook_oldest_seconds',
      'rf_payment_redirect_refused_total',
      'rf_payment_refusals_total',
      'rf_sync_cursor_lag',
      'rf_sync_cursor_hold_age_seconds',
      'process_cpu_user_seconds_total',
    ]) {
      expect(r.text).toContain(`# TYPE ${n} `);
    }
    // Every non-comment line is a valid exposition sample.
    for (const line of r.text.split('\n').filter((l: string) => l && !l.startsWith('#'))) {
      expect(line).toMatch(/^[a-zA-Z_:][a-zA-Z0-9_:]*(\{[^}]*\})? \S+$/);
    }
    expect(sample(r.text, 'rf_outbound_queue_depth', { channel: 'sms' })).toBe(0);
    expect(sample(r.text, 'rf_payments_pending_webhook_oldest_seconds')).toBe(0);
    expect(sample(r.text, 'rf_payment_refusals_total', { rule: 'PAY-SUSPENDED', cause: 'disjoncteur' })).toBe(0); // the breaker alert sees the first refusal
    expect(sample(r.text, 'rf_sync_cursor_lag')).toBe(0); // initialised: no write transaction in flight
    expect(sample(r.text, 'rf_sync_cursor_hold_age_seconds')).toBe(0);
    expect(sample(r.text, 'rf_metrics_collect_failures_total', { gauge: 'sync_cursor_hold' })).toBe(0);
    expect(sample(r.text, 'rf_metrics_collect_failures_total', { gauge: 'sync_cursor' })).toBe(0);
  });

  it('rf_sync_cursor_lag : une transaction d ecriture ouverte retient le curseur de pull (lag > 0), 0 des qu elle se termine', async () => {
    const db = new Client({ connectionString: TEST_DB });
    await db.connect();
    try {
      await db.query('BEGIN');
      await db.query(`UPDATE farms SET name = name WHERE id = $1`, [farmId]);
      await db.query(`UPDATE farms SET name = name WHERE id = $1`, [farmId]); // second write: no second lock
      const during = await scrape().expect(200);
      expect(sample(during.text, 'rf_sync_cursor_lag')).toBeGreaterThan(0);
      await new Promise((r) => setTimeout(r, 1200));
      // The age of the holder, not the lag in versions, is what to alert on (under continuous traffic the lag is positive without a stuck transaction).
      expect(sample((await scrape().expect(200)).text, 'rf_sync_cursor_hold_age_seconds')).toBeGreaterThanOrEqual(1);
      await db.query('COMMIT');
    } finally {
      await db.end();
    }
    const after = (await scrape().expect(200)).text;
    expect(sample(after, 'rf_sync_cursor_lag')).toBe(0);
    expect(sample(after, 'rf_sync_cursor_hold_age_seconds')).toBe(0);
  });

  it('est decrit dans openapi.json (contrat)', () => {
    const paths = OPENAPI.paths as unknown as Record<string, Record<string, { responses: Record<string, { content?: Record<string, unknown> }> }>>;
    expect(paths['/v1/metrics']?.get?.responses['200'].content).toHaveProperty(['text/plain; version=0.0.4']);
  });

  it('le compteur de sync suit un push : applied, rejected, puis replayed au rejeu', async () => {
    const before = (await scrape()).text;
    const ok = { entity: 'expenses', op: 'upsert', id: randomUUID(), client_rev: 1, data: { farm_id: farmId, category: 'aliment', amount_minor: 5000, currency: 'XAF', expense_date: today } };
    const bad = { entity: 'expenses', op: 'upsert', id: randomUUID(), client_rev: 1, data: { farm_id: randomUUID(), category: 'aliment', amount_minor: 5000, currency: 'XAF', expense_date: today } };
    const r = await http.post('/v1/sync/push').set(auth()).send({ device_id: 'dev-metrics', changes: [ok, bad] }).expect(200);
    expect(r.body.applied).toHaveLength(1);
    expect(r.body.rejected).toHaveLength(1);
    const after = (await scrape()).text;
    const delta = (result: string) => (sample(after, 'rf_sync_push_changes_total', { result }) ?? 0) - (sample(before, 'rf_sync_push_changes_total', { result }) ?? 0);
    expect(delta('applied')).toBe(1);
    expect(delta('rejected')).toBe(1);
    expect(delta('replayed')).toBe(0);
    // The same batch again: both changes are replays (already acknowledged or already rejected), counted apart.
    await http.post('/v1/sync/push').set(auth()).send({ device_id: 'dev-metrics', changes: [ok] }).expect(200);
    const again = (await scrape()).text;
    expect((sample(again, 'rf_sync_push_changes_total', { result: 'replayed' }) ?? 0) - (sample(after, 'rf_sync_push_changes_total', { result: 'replayed' }) ?? 0)).toBe(1);
    expect(sample(again, 'rf_sync_push_changes_total', { result: 'applied' })).toBe(sample(after, 'rf_sync_push_changes_total', { result: 'applied' }));
  });

  it('histogramme : route = modele de route, 404 non routee = unmatched, jamais l URL brute ; une requete = une mesure exacte', async () => {
    const count = async (labels: Record<string, string>, act: () => Promise<unknown>) => {
      const b = sample((await scrape()).text, 'http_request_duration_seconds_count', labels) ?? 0;
      await act();
      return (sample((await scrape()).text, 'http_request_duration_seconds_count', labels) ?? 0) - b;
    };
    expect(await count({ method: 'GET', route: '/v1/farms/:id', status_code: '200' }, () => http.get(`/v1/farms/${farmId}`).set(auth()).expect(200))).toBe(1);
    expect(await count({ method: 'GET', route: '/v1/farms/:id', status_code: '401' }, () => http.get(`/v1/farms/${farmId}`).expect(401))).toBe(1);
    expect(await count({ method: 'GET', route: 'unmatched', status_code: '404' }, () => http.get('/v1/nexiste-pas-123').expect(404))).toBe(1);
    // Outside /v1 (robots, scanners): not measured at all.
    expect(await count({ route: 'unmatched', status_code: '404' }, () => http.get('/robots.txt').expect(404))).toBe(0);
    const t = (await scrape()).text;
    expect(t).not.toContain(farmId);
    expect(t).not.toContain('nexiste-pas');
    expect(t).not.toContain('robots');
    expect(t).toContain('le="0.05"');
    expect(t).toContain('le="10"');
  });

  it('aucune donnee personnelle ni identifiant dans la sortie (telephone, uuid, nom de ferme)', async () => {
    // A queued SMS exists: the gauges are non-zero, the labels stay vocabularies.
    const db = new Client({ connectionString: TEST_DB });
    await db.connect();
    await db.query(
      `INSERT INTO outbound_messages (recipient_phone, channel, template_code, status, queued_at) VALUES ($1, 'sms', 'rappel', 'en_file', now() - interval '90 seconds')`,
      [PHONE],
    );
    await db.end();
    const t = (await scrape()).text;
    expect(sample(t, 'rf_outbound_queue_depth', { channel: 'sms' })).toBe(1);
    expect(sample(t, 'rf_outbound_oldest_pending_seconds', { channel: 'sms' })).toBeGreaterThanOrEqual(90);
    expect(t).not.toContain(PHONE);
    expect(t).not.toContain(PHONE.slice(1));
    expect(t).not.toContain('Ferme Metrics Privee');
    expect(t).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    const labelNames = [...t.matchAll(/\{([^}]*)\}/g)].flatMap((m) => [...m[1].matchAll(/(\w+)="([^"]*)"/g)].map((x) => x[1]));
    expect(labelNames.filter((k) => /phone|farm|user|id$/i.test(k))).toEqual([]);
  });
});

describe('compteurs metier (delta mesure par ecart)', () => {
  const delta = async (name: string, labels: Record<string, string>, act: () => Promise<unknown>) => {
    const b = sample((await scrape()).text, name, labels) ?? 0;
    await act();
    return (sample((await scrape()).text, name, labels) ?? 0) - b;
  };
  // The OTP SMS is sent after the answer: wait (3 s at most) until the counter moves.
  const otp = async (phone: string) => {
    await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
    await new Promise((r) => setTimeout(r, 1500));
  };

  it('rf_sms_sent_total : sent (fournisseur simulateur) puis failed (fournisseur en echec), canal sms seulement', async () => {
    const sms = app.get(SMS_PROVIDER) as { name: string; send: (...a: unknown[]) => Promise<unknown> };
    expect(await delta('rf_sms_sent_total', { provider: sms.name, status: 'sent' }, () => otp('+237690007701'))).toBe(1);
    const spy = jest.spyOn(sms, 'send').mockResolvedValueOnce({ status: 'echoue', error_code: 'http_500' });
    try {
      expect(await delta('rf_sms_sent_total', { provider: sms.name, status: 'failed' }, () => otp('+237690007702'))).toBe(1);
    } finally {
      spy.mockRestore();
    }
    expect(await delta('rf_sms_sent_total', { provider: sms.name, status: 'sent' }, () => http.get('/v1/ready'))).toBe(0);
  });

  it('rf_reminders_recomputed_total{trigger=pack_publish} et rf_reminders_recompute_failures_total : succes, echec par sujet, echec avant la boucle', async () => {
    await http
      .post(`/v1/farms/${farmId}/batches`)
      .set(auth())
      .send({ id: randomUUID(), name: 'B-metrics', production_type: 'chair', start_date: addDays(today, -10), initial_count: 100, attributes: { strain: 'Cobb 500' } })
      .expect(201);
    const db = new Client({ connectionString: TEST_DB });
    await db.connect();
    const rows = (await db.query(`SELECT DISTINCT protocol_code FROM reminders WHERE protocol_code IS NOT NULL AND status IN ('a_venir', 'envoye') AND deleted_at IS NULL`)).rows;
    await db.end();
    expect(rows.length).toBeGreaterThan(0);
    const codes = rows.map((r: { protocol_code: string }) => r.protocol_code);
    const studio = app.get(StudioService);
    const ok = await delta('rf_reminders_recomputed_total', { trigger: 'pack_publish' }, async () => {
      expect((await studio.recomputeAffectedReminders(codes)).failed).toEqual([]);
    });
    expect(ok).toBeGreaterThanOrEqual(1);
    const reminders = app.get(RemindersService);
    const spy = jest.spyOn(reminders, 'recompute').mockRejectedValue(new Error('boom'));
    try {
      const failed = await delta('rf_reminders_recompute_failures_total', {}, async () => {
        expect((await studio.recomputeAffectedReminders(codes)).failed.length).toBeGreaterThanOrEqual(1);
      });
      expect(failed).toBeGreaterThanOrEqual(1);
    } finally {
      spy.mockRestore();
    }
    // The spy is armed inside the action: the scrapes around it also query the database.
    const failedBefore = await delta('rf_reminders_recompute_failures_total', {}, async () => {
      const query = jest.spyOn(app.get(DataSource), 'query').mockRejectedValueOnce(new Error('db down'));
      try {
        await expect(studio.recomputeAffectedReminders(codes)).rejects.toThrow('db down');
      } finally {
        query.mockRestore();
      }
    });
    expect(failedBefore).toBe(1);
  });

  it('un corps JSON invalide (422, refuse par le parseur avant les routes) est observe', async () => {
    const d = await delta('http_request_duration_seconds_count', { method: 'POST', status_code: '422' }, () =>
      http.post('/v1/sync/push').set(auth()).set('Content-Type', 'application/json').send('{pas du json').expect(422),
    );
    expect(d).toBeGreaterThanOrEqual(1);
  });
});

describe('GET /v1/metrics avec METRICS_TOKEN', () => {
  let secured: NestExpressApplication;
  let h: ReturnType<typeof request>;
  beforeAll(async () => {
    process.env.METRICS_TOKEN = 'e2e-metrics-token';
    reloadConfig();
    secured = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
    await secured.init();
    h = request(secured.getHttpServer()) as unknown as ReturnType<typeof request>;
  });
  afterAll(async () => {
    await secured?.close();
    delete process.env.METRICS_TOKEN;
    reloadConfig();
  });

  it('401 sans jeton ou avec un faux jeton, 200 avec le bon', async () => {
    await h.get('/v1/metrics').expect(401);
    await h.get('/v1/metrics').set('authorization', 'Bearer faux').expect(401);
    await h.get('/v1/metrics').set('authorization', `Bearer ${token}`).expect(401); // un JWT utilisateur n'ouvre pas les metriques
    // Express is not strict and case-insensitive: the same control applies to every spelling that reaches the route.
    for (const url of ['/v1/metrics/', '/V1/Metrics', '/v1/METRICS/']) {
      await h.get(url).expect(401);
      await h.get(url).set('authorization', 'Bearer faux').expect(401);
      await h.get(url).set('authorization', 'Bearer e2e-metrics-token').expect(200);
    }
    const r = await h.get('/v1/metrics').set('authorization', 'Bearer e2e-metrics-token').expect(200);
    expect(r.headers['content-type']).toMatch(/^text\/plain; version=0\.0\.4/);
  });
});
