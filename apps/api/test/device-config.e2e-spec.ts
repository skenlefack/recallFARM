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
import type { Repository } from 'typeorm';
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
const { hashKey } = require('../src/alerts/alerts.service');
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
  it('le seed a ecrit ses capteurs (expressions valides, garde traversee)', async () => {
    const { rows } = await owner.query(`SELECT count(*)::int AS n FROM devices WHERE config ? 'warn_when'`);
    expect(rows[0].n).toBeGreaterThan(0);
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
    // A write without config is not checked: the old sensor stays updatable (name, last value...).
    await repo.update(id, { name: 'Sonde ancienne (renommee)' });
    expect((await owner.query(`SELECT name, config FROM devices WHERE id = $1`, [id])).rows[0]).toEqual({ name: 'Sonde ancienne (renommee)', config: bad });
    // Correcting its rule goes through the guard.
    expect((await refusal(repo.update(id, { config: bad }))).status).toBe(422);
    await repo.update(id, { config: { alert: { when: 'reading.value > 34', for: '0m' } } });
    const after = await http.get(`/v1/farms/${farmId}/live`).set(auth()).expect(200);
    expect(after.body.tiles.find((t: { device_id: string }) => t.device_id === id).status).toBe('critique');
  });
});
