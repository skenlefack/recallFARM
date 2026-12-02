/**
 * Expressions of a sensor config checked at WRITE time (Q-PAR-WF-05 (e), Q-PAR-WF-03 : source <= 1 000 UTF-16 units, parsed by the
 * language) on every ORM write of `devices` (seed included), and an already stored invalid sensor that stays readable.
 * Runs against TEST_DATABASE_URL (schema reset + migrations + seed), with the two roles when TEST_APP_DATABASE_URL is set.
 */
import { mkdtempSync } from 'fs';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { EntityManager, Repository } from 'typeorm';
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
const { reloadConfig } = require('../src/config');
const { runMigrations } = require('../src/database/data-source');
const { createApp } = require('../src/bootstrap');
const { runSeed } = require('../src/seed/seed');
const { Device } = require('../src/database/entities');
const { hashKey, AlertsService } = require('../src/alerts/alerts.service');
const { DeviceConfigSubscriber, DEVICE_CONFIG_SQL_MESSAGE } = require('../src/alerts/device-config');
const { DataSource } = require('typeorm');
/* eslint-enable @typescript-eslint/no-var-requires */

type DeviceRow = { id: string; farm_id: string; type: string; name: string; metric: string | null; unit: string | null; config: Record<string, unknown> };

const PHONE = '+237690008811';
const TOO_LONG = 'Expression trop longue (1000 caractères au plus).';
let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let owner: Client;
let repo: Repository<DeviceRow>;
let token = '';
const farmId = randomUUID();
const auth = () => ({ authorization: `Bearer ${token}` });

/** Valid expression of exactly `n` UTF-16 code units (filler may be a surrogate pair). */
function exprOfLength(n: number, filler = 'x'): string {
  const head = "reading.value > 99 || '";
  const tail = "' == ''";
  const room = n - head.length - tail.length;
  const s = head + filler.repeat(Math.floor(room / filler.length)) + 'x'.repeat(room % filler.length) + tail;
  if (s.length !== n) throw new Error(`length ${s.length} != ${n}`);
  return s;
}

const sensor = (config: Record<string, unknown>, extra: Partial<DeviceRow> = {}): DeviceRow => ({
  id: randomUUID(), farm_id: farmId, type: 'sensor', name: 'Sonde', metric: 'temperature', unit: '°C', config, ...extra,
});

/** Response body of the 422 the API renders for this write. */
async function refusal(p: Promise<unknown>): Promise<{ status: number; body: unknown }> {
  try {
    await p;
  } catch (e) {
    const err = e as { getStatus?: () => number; getResponse?: () => unknown };
    if (typeof err.getStatus === 'function' && typeof err.getResponse === 'function') return { status: err.getStatus(), body: err.getResponse() };
    throw e;
  }
  throw new Error('write accepted');
}

const storedConfig = async (id: string) => (await owner.query(`SELECT config FROM devices WHERE id = $1`, [id])).rows[0]?.config;

beforeAll(async () => {
  reloadConfig();
  owner = new Client({ connectionString: TEST_DB });
  await owner.connect();
  await owner.query(RESET_SQL);
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app.init();
  // The seed writes its demo sensors through the ORM: it goes through the guard (its expressions are valid).
  await runSeed(app);
  http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
  const r1 = await http.post('/v1/auth/otp/request').send({ phone: PHONE }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone: PHONE, code: r1.body.dev_code }).expect(200);
  token = r2.body.access_token;
  await http.post('/v1/farms').set(auth()).send({ id: farmId, name: 'Ferme Capteurs', speculations: ['volaille'], country: 'CM' }).expect(201);
  repo = app.get(DataSource).getRepository(Device);
});

afterAll(async () => {
  await owner?.end();
  await app?.close();
});

describe('devices.config : expressions controlees a l’ecriture (Q-PAR-WF-05 (e))', () => {
  it('la garde est enregistree une seule fois sur la DataSource de l’API (celle du seed)', () => {
    const subs = app.get(DataSource).subscribers.filter((s: unknown) => s instanceof DeviceConfigSubscriber);
    expect(subs).toHaveLength(1);
  });

  it('insert d’un tableau [valide, invalide] : 422, aucune ligne ecrite', async () => {
    const a = sensor({ warn_when: 'reading.value > 31' });
    const b = sensor({ warn_when: exprOfLength(1001) });
    expect((await refusal(repo.insert([a, b]))).status).toBe(422);
    expect(await storedConfig(a.id)).toBeUndefined();
    expect(await storedConfig(b.id)).toBeUndefined();
  });

  it('upsert, QueryBuilder update et transaction : refuses ; la transaction est annulee', async () => {
    const d = sensor({ warn_when: 'reading.value > 31' });
    await repo.insert(d);
    expect((await refusal(repo.upsert({ ...d, config: { warn_when: 'reading.value >' } }, ['id']))).status).toBe(422);
    const qb = repo.createQueryBuilder().update().set({ config: { alert: { when: exprOfLength(1001) } } }).where('id = :id', { id: d.id });
    expect((await refusal(qb.execute())).status).toBe(422);
    const t = sensor({ warn_when: 'reading.value > 1' });
    const tx = app.get(DataSource).transaction(async (em: EntityManager) => {
      await em.insert(Device, t);
      await em.save(Device, { ...d, config: { warn_when: 'frobnicate(1)' } });
    });
    const r = await refusal(tx);
    expect(r.body).toMatchObject({ error: { fields: { 'config.warn_when': 'Fonction inconnue : frobnicate.' } } });
    expect(await storedConfig(t.id)).toBeUndefined();
    expect(await storedConfig(d.id)).toEqual({ warn_when: 'reading.value > 31' });
  });

  it('config ecrite par une expression SQL : refusee avec un message dedie', async () => {
    const d = sensor({ warn_when: 'reading.value > 31' });
    await repo.insert(d);
    const qb = repo.createQueryBuilder().update().set({ config: () => `config || '{"threshold": 3}'::jsonb` }).where('id = :id', { id: d.id });
    expect(await refusal(qb.execute())).toEqual({
      status: 422,
      body: { error: { code: 'VALIDATION_ERROR', message: 'Règle du capteur invalide', fields: { config: DEVICE_CONFIG_SQL_MESSAGE } } },
    });
    expect(await storedConfig(d.id)).toEqual({ warn_when: 'reading.value > 31' });
  });

  it('1 000 unites acceptees (warn_when et alert.when), stockees telles quelles', async () => {
    const d = sensor({ warn_when: exprOfLength(1000), alert: { when: exprOfLength(1000), for: '0m', severity: 'critique' } });
    await repo.insert(d);
    const cfg = await storedConfig(d.id);
    expect(cfg.warn_when).toHaveLength(1000);
    expect(cfg.alert.when).toHaveLength(1000);
  });

  it('1 001 unites refusees : 422 VALIDATION_ERROR, rien n’est ecrit', async () => {
    const d = sensor({ alert: { when: exprOfLength(1001) } });
    const r = await refusal(repo.insert(d));
    expect(r).toEqual({
      status: 422,
      body: { error: { code: 'VALIDATION_ERROR', message: 'Règle du capteur invalide', fields: { 'config.alert.when': TOO_LONG } } },
    });
    expect(await storedConfig(d.id)).toBeUndefined();
  });

  it('un emoji compte 2 unites (UTF-16) : 1 000 unites acceptees, 1 001 refusees meme a 1 000 points de code', async () => {
    const ok = exprOfLength(1000, '\u{1F414}');
    expect([...ok].length).toBeLessThan(1000);
    await repo.insert(sensor({ warn_when: ok }));
    const over = exprOfLength(999).replace("' == ''", "\u{1F414}' == ''");
    expect(over.length).toBe(1001);
    expect([...over].length).toBe(1000);
    const r = await refusal(repo.insert(sensor({ warn_when: over })));
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ error: { fields: { 'config.warn_when': TOO_LONG } } });
  });

  it('syntaxe invalide, fonction inconnue ou valeur non textuelle refusees', async () => {
    for (const [cfg, field, msg] of [
      [{ warn_when: 'reading.value >' }, 'config.warn_when', 'Expression invalide.'],
      [{ alert: { when: 'frobnicate(reading.value) > 1' } }, 'config.alert.when', 'Fonction inconnue : frobnicate.'],
      [{ alert: { when: 31 } }, 'config.alert.when', 'Expression attendue (texte).'],
      [{ alert: 'reading.value > 1' }, 'config.alert', 'Règle d’alerte attendue (objet).'],
    ] as Array<[Record<string, unknown>, string, string]>) {
      const r = await refusal(repo.insert(sensor(cfg)));
      expect(r.status).toBe(422);
      expect(r.body).toMatchObject({ error: { code: 'VALIDATION_ERROR', fields: { [field]: msg } } });
    }
  });

  it('modification (update et save) refusee si la config devient invalide ; la config stockee ne change pas', async () => {
    const d = sensor({ warn_when: 'reading.value > 31' });
    await repo.insert(d);
    expect((await refusal(repo.update(d.id, { config: { warn_when: exprOfLength(1001) } }))).status).toBe(422);
    expect((await refusal(repo.save({ ...d, config: { alert: { when: 'reading.value <' } } }))).status).toBe(422);
    expect(await storedConfig(d.id)).toEqual({ warn_when: 'reading.value > 31' });
    await repo.update(d.id, { config: { warn_when: 'reading.value > 33' } });
    expect(await storedConfig(d.id)).toEqual({ warn_when: 'reading.value > 33' });
  });

  it('capteur deja enregistre invalide (ecrit avant la garde) : reste lisible, recoit ses mesures, modifiable hors config', async () => {
    const id = randomUUID();
    const bad = { alert: { when: exprOfLength(1001), for: '0m' }, warn_when: 'reading.value >' };
    await owner.query(
      `INSERT INTO devices (id, farm_id, type, name, metric, unit, config, key_hash, status, last_seen_at, last_value)
       VALUES ($1, $2, 'sensor', 'Sonde ancienne', 'temperature', '°C', $3, $4, 'en_ligne', now(), 35)`,
      [id, farmId, JSON.stringify(bad), hashKey('rf-e2e-ancienne')],
    );
    const live = await http.get(`/v1/farms/${farmId}/live`).set(auth()).expect(200);
    const tile = live.body.tiles.find((t: { device_id: string }) => t.device_id === id);
    expect(tile).toMatchObject({ name: 'Sonde ancienne', value: 35, status: 'normal' });
    await http.post('/v1/ingest/telemetry').set('x-device-key', 'rf-e2e-ancienne').send({ device_id: id, metric: 'temperature', value: 36 }).expect(202);
    expect((await owner.query(`SELECT last_value, config FROM devices WHERE id = $1`, [id])).rows[0]).toEqual({ last_value: 36, config: bad });
    // A write without config is not checked: the old sensor stays updatable (name, last value...).
    await repo.update(id, { name: 'Sonde ancienne (renommee)' });
    expect((await owner.query(`SELECT name, config FROM devices WHERE id = $1`, [id])).rows[0]).toEqual({ name: 'Sonde ancienne (renommee)', config: bad });
    // save with the stored row known: other keys change (or an undefined key, which jsonb does not store); the old rule is untouched.
    const loaded = (await repo.findOneByOrFail({ id })) as DeviceRow;
    await repo.save({ ...loaded, config: { ...bad, threshold: 40, note: undefined } });
    expect(await storedConfig(id)).toEqual({ ...bad, threshold: 40 });
    // Correcting its rule goes through the guard.
    expect((await refusal(repo.update(id, { config: bad }))).status).toBe(422);
    await repo.update(id, { config: { alert: { when: 'reading.value > 34', for: '0m' } } });
    const after = await http.get(`/v1/farms/${farmId}/live`).set(auth()).expect(200);
    expect(after.body.tiles.find((t: { device_id: string }) => t.device_id === id).status).toBe('critique');
  });

  it('ingestion : une config modifiee entre le chargement et l’ecriture survit, sans 422 (mise a jour ciblee, revue M1)', async () => {
    const id = randomUUID();
    await owner.query(
      `INSERT INTO devices (id, farm_id, type, name, metric, unit, config, key_hash, status, last_seen_at, last_value)
       VALUES ($1, $2, 'sensor', 'Sonde concurrente', 'temperature', '°C', $3, $4, 'en_ligne', now(), 20)`,
      [id, farmId, JSON.stringify({ warn_when: 'reading.value >' }), hashKey('rf-e2e-concurrente')],
    );
    const fixed = { warn_when: 'reading.value > 30', alert: { when: 'reading.value > 40', for: '0m' } };
    const alerts = app.get(AlertsService);
    const original = alerts.deviceRule.bind(alerts);
    // deviceRule runs after the device is loaded and before it is written: the rule is corrected meanwhile.
    const spy = jest.spyOn(alerts, 'deviceRule').mockImplementationOnce(async (farm: unknown, d: unknown) => {
      await owner.query(`UPDATE devices SET config = $2 WHERE id = $1`, [id, JSON.stringify(fixed)]);
      return original(farm, d);
    });
    try {
      await http.post('/v1/ingest/telemetry').set('x-device-key', 'rf-e2e-concurrente').send({ device_id: id, metric: 'temperature', value: 25 }).expect(202);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
    const row = (await owner.query(`SELECT last_value, status, config FROM devices WHERE id = $1`, [id])).rows[0];
    expect(row).toEqual({ last_value: 25, status: 'en_ligne', config: fixed });
  });

  it('ingestion : capteur supprime entre le chargement et l’ecriture -> 401 comme un capteur inconnu, ligne supprimee intacte (n2)', async () => {
    const id = randomUUID();
    await owner.query(
      `INSERT INTO devices (id, farm_id, type, name, metric, unit, config, key_hash, status, last_seen_at, last_value)
       VALUES ($1, $2, 'sensor', 'Sonde retiree', 'temperature', '°C', '{}', $3, 'en_ligne', now() - interval '1 hour', 20)`,
      [id, farmId, hashKey('rf-e2e-retiree')],
    );
    const alerts = app.get(AlertsService);
    const original = alerts.deviceRule.bind(alerts);
    const spy = jest.spyOn(alerts, 'deviceRule').mockImplementationOnce(async (farm: unknown, d: unknown) => {
      await owner.query(`UPDATE devices SET deleted_at = now() WHERE id = $1`, [id]);
      return original(farm, d);
    });
    try {
      const r = await http.post('/v1/ingest/telemetry').set('x-device-key', 'rf-e2e-retiree').send({ device_id: id, metric: 'temperature', value: 27 }).expect(401);
      expect(r.body).toEqual({ error: { code: 'UNAUTHENTICATED', message: 'Appareil inconnu ou clé invalide' } });
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
    const row = (await owner.query(`SELECT last_value, deleted_at IS NOT NULL AS deleted FROM devices WHERE id = $1`, [id])).rows[0];
    expect(row).toEqual({ last_value: 20, deleted: true });
    // Already deleted before loading: the same 401.
    await http.post('/v1/ingest/telemetry').set('x-device-key', 'rf-e2e-retiree').send({ device_id: id, metric: 'temperature', value: 28 }).expect(401);
  });

  it('ingestion : depassement plus court que `for` sans alerte, puis alerte ouverte, puis retour sous le seuil (n3, RG-IOT)', async () => {
    const id = randomUUID();
    const config = { alert: { when: 'reading.value > 40', for: '15m', severity: 'critique' }, warn_when: 'reading.value > 35' };
    await owner.query(
      `INSERT INTO devices (id, farm_id, type, name, metric, unit, config, key_hash, status, last_seen_at, last_value)
       VALUES ($1, $2, 'sensor', 'Sonde seuil', 'temperature', '°C', $3, $4, 'en_ligne', now(), 30)`,
      [id, farmId, JSON.stringify(config), hashKey('rf-e2e-seuil')],
    );
    const send = (value: number, ts: Date) =>
      http.post('/v1/ingest/telemetry').set('x-device-key', 'rf-e2e-seuil').send({ device_id: id, metric: 'temperature', value, ts: ts.toISOString() }).expect(202);
    const state = async () => (await owner.query(`SELECT last_value, status, breach_since, config FROM devices WHERE id = $1`, [id])).rows[0];
    const openAlerts = async () =>
      (await owner.query(`SELECT severity, status, device_id FROM alert_events WHERE device_id = $1 AND status IN ('ouverte', 'escaladee', 'acquittee')`, [id])).rows;
    const start = new Date(Date.now() - 20 * 60_000);

    // First breach: breach_since = its timestamp, held 0 min < 15 min -> no alert.
    const r1 = await send(45, start);
    expect(r1.body).toEqual({ accepted: true, device_id: id, alert_id: null });
    expect(await state()).toEqual({ last_value: 45, status: 'en_ligne', breach_since: start, config });
    expect(await openAlerts()).toEqual([]);

    // Still above 10 min later: 10 min < 15 min, breach_since kept, no alert.
    const r2 = await send(46, new Date(start.getTime() + 10 * 60_000));
    expect(r2.body.alert_id).toBeNull();
    expect((await state()).breach_since).toEqual(start);

    // 20 min after the first breach: >= 15 min -> critical alert opened, breach_since kept.
    const r3 = await send(47, new Date(start.getTime() + 20 * 60_000 - 1000));
    expect(r3.body.alert_id).toEqual(expect.any(String));
    expect(await openAlerts()).toEqual([{ severity: 'critique', status: 'ouverte', device_id: id }]);
    expect(await state()).toMatchObject({ last_value: 47, breach_since: start, config });

    // Back under the threshold: breach_since cleared, config untouched.
    const r4 = await send(30, new Date());
    expect(r4.body.alert_id).toBeNull();
    expect(await state()).toEqual({ last_value: 30, status: 'en_ligne', breach_since: null, config });
  });
});
