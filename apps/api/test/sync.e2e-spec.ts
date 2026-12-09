/**
 * Synchronisation (lot P0.1, perf) : corps gzip (M3), pull sans renvoi des changements propres a l'appareil,
 * champs calcules par le serveur dans l'accuse du push, idempotence et garde client_rev inchangees.
 * Runs against TEST_DATABASE_URL (schema reset + migrations + seed).
 */
import { mkdtempSync } from 'fs';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { gzipSync } from 'zlib';
import { Client } from 'pg';
import { QueryFailedError } from 'typeorm';
import { TxContext } from '../src/common/tx-context';
import { PostgresQueryRunner } from 'typeorm/driver/postgres/PostgresQueryRunner';
import { Logger } from '@nestjs/common';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RESET_SQL, appUrl } from './db-harness';

/** Sends an already encoded body (gzip) as is: superagent types a serializer as returning a string, a Buffer works at runtime. */
const rawBody = ((b: Buffer) => b) as unknown as (obj: unknown) => string;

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
const { createApp, buildOpenApi } = require('../src/bootstrap');
const { JournalService } = require('../src/journal/journal.service');
const { SyncService } = require('../src/sync/sync.service');
const { AccessService } = require('../src/common/access.service');
const { StockSalesService } = require('../src/stock-sales/stock-sales.service');
const { SMS_PROVIDER } = require('../src/notifications/providers');
const { runSeed } = require('../src/seed/seed');
const { todayIn, addDays } = require('../src/common/dates');
/* eslint-enable @typescript-eslint/no-var-requires */

const today: string = todayIn('Africa/Douala');
let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let token = '';
let token2 = '';
const farm2Id = randomUUID();
const auth2 = () => ({ authorization: `Bearer ${token2}` });
const farmId = randomUUID();
const batchId = randomUUID();
const auth = () => ({ authorization: `Bearer ${token}` });

interface Change {
  entity: string;
  op: 'upsert' | 'delete';
  id: string;
  client_rev: number;
  data?: Record<string, unknown>;
}
const push = (device: string, changes: Change[]) => http.post('/v1/sync/push').set(auth()).send({ device_id: device, changes });
const expense = (id: string, rev = 1, amount = 5000): Change => ({
  entity: 'expenses', op: 'upsert', id, client_rev: rev,
  data: { farm_id: farmId, category: 'aliment', amount_minor: amount, currency: 'XAF', expense_date: today },
});
const log = (id: string, date: string, mortality = 1): Change => ({
  entity: 'daily_logs', op: 'upsert', id, client_rev: 1,
  data: { farm_id: farmId, subject_type: 'batch', subject_id: batchId, log_date: date, mortality, feed_kg: 10 },
});
async function cursor(): Promise<number> {
  const r = await http.get('/v1/sync/pull?since=0').set(auth()).expect(200);
  return r.body.server_version as number;
}
async function pull(since: number, device?: string): Promise<{ changes: Array<{ entity: string; id: string; sync_version: number; data: Record<string, any> }> }> {
  const r = await http.get(`/v1/sync/pull?since=${since}&entities=farms,batches,daily_logs,expenses${device ? `&device_id=${device}` : ''}`).set(auth()).expect(200);
  return r.body;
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
  const phone = '+237690008888';
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  token = r2.body.access_token;
  await http.post('/v1/farms').set(auth()).send({ id: farmId, name: 'Ferme sync', speculations: ['volaille'], country: 'CM' }).expect(201);
  await http
    .post(`/v1/farms/${farmId}/batches`)
    .set(auth())
    .send({ id: batchId, name: 'B1', production_type: 'chair', start_date: addDays(today, -30), initial_count: 500, attributes: { strain: 'Cobb 500' } })
    .expect(201);
  // Second user, other farm (isolation tests).
  const phone2 = '+237690009999';
  const q1 = await http.post('/v1/auth/otp/request').send({ phone: phone2 }).expect(200);
  const q2 = await http.post('/v1/auth/otp/verify').send({ phone: phone2, code: q1.body.dev_code }).expect(200);
  token2 = q2.body.access_token;
  await http.post('/v1/farms').set(auth2()).send({ id: farm2Id, name: 'Ferme autre', speculations: ['volaille'], country: 'CM' }).expect(201);
});

afterAll(async () => {
  await app?.close();
});

describe('sync push : corps gzip (M3)', () => {
  it('EF-SYN-01 : POST /v1/sync/push accepte Content-Encoding: gzip et rend le meme resultat que le JSON brut', async () => {
    const id = randomUUID();
    const body = JSON.stringify({ device_id: 'dev-gzip', changes: [expense(id)] });
    const r = await http
      .post('/v1/sync/push')
      .set(auth())
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'gzip')
      .serialize(rawBody)
      .send(gzipSync(Buffer.from(body)))
      .expect(200);
    expect(r.body.rejected).toEqual([]);
    expect(r.body.applied.map((a: { id: string }) => a.id)).toEqual([id]);
    // Replay in plain JSON: same recorded outcome.
    const again = await push('dev-gzip', [expense(id)]).expect(200);
    expect(again.body.applied).toEqual(r.body.applied);
  });

  it('un corps gzip corrompu est refuse proprement (422 VALIDATION_ERROR, pas 500)', async () => {
    const r = await http
      .post('/v1/sync/push')
      .set(auth())
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'gzip')
      .serialize(rawBody)
      .send(Buffer.from('pas du gzip'))
      .expect(422);
    expect(r.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('la limite de 2 Mo s applique apres decompression : un corps gzip tres compressible mais trop gros est refuse (413)', async () => {
    const body = JSON.stringify({ device_id: 'dev-gzip', changes: [{ entity: 'expenses', op: 'upsert', id: randomUUID(), client_rev: 1, data: { description: 'a'.repeat(3 * 1024 * 1024) } }] });
    const packed = gzipSync(Buffer.from(body));
    expect(packed.length).toBeLessThan(100 * 1024); // small on the wire, 3 Mo once inflated
    const r = await http
      .post('/v1/sync/push')
      .set(auth())
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'gzip')
      .serialize(rawBody)
      .send(packed)
      .expect(413);
    expect(r.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('une compression inconnue est refusee (415)', async () => {
    const r = await http
      .post('/v1/sync/push')
      .set(auth())
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'br')
      .serialize(rawBody)
      .send(Buffer.from('{}'))
      .expect(415);
    expect(r.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('contrat sync (openapi.json)', () => {
  it('EF-SYN-01 : le contrat versionne documente Content-Encoding: gzip, device_id du pull et server_fields', async () => {
    // Document generated from the running app's decorators, and the committed file (checked for drift by CI too).
    const live = JSON.parse(JSON.stringify(buildOpenApi(app)));
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const committed = require('../openapi.json');
    for (const doc of [live, committed]) {
      const pushParams = doc.paths['/v1/sync/push'].post.parameters as Array<{ in: string; name: string }>;
      expect(pushParams).toEqual(expect.arrayContaining([expect.objectContaining({ in: 'header', name: 'Content-Encoding' })]));
      expect(doc.paths['/v1/sync/push'].post.responses['409'].description).toContain('SYNC-BUSY');
      expect(doc.paths['/v1/sync/push'].post.responses['409'].headers).toHaveProperty('Retry-After');
      const pullParams = doc.paths['/v1/sync/pull'].get.parameters as Array<{ in: string; name: string }>;
      expect(pullParams.map((p) => p.name)).toContain('device_id');
      expect(doc.components.schemas.AppliedDto.properties).toHaveProperty('server_fields');
      expect(doc.components.schemas.AppliedDto.required).toEqual(['id', 'sync_version']);
      // Additive contract: a null column the device did not send is absent (absent reads as null).
      expect(doc.components.schemas.AppliedDto.properties.server_fields.description).toContain('colonne inchangée');
      expect(doc.components.schemas.AppliedDto.properties.server_fields.description).toContain('une colonne ramenée à null est toujours renvoyée');
    }
  });
});

describe('sync pull : pas de renvoi des changements propres a l appareil', () => {
  it('EF-SYN-02 : l appareil ne recoit plus ses changements, un autre appareil si ; since=0 renvoie tout', async () => {
    const since = await cursor();
    const eA = randomUUID();
    const lA = randomUUID();
    const p = await push('dev-A', [expense(eA), log(lA, addDays(today, -3), 2)]).expect(200);
    expect(p.body.rejected).toEqual([]);

    const asA = await pull(since, 'dev-A');
    // The batch recount (server side) is a newer version of a row A did not push: still delivered.
    expect(asA.changes.map((c) => c.id)).not.toContain(eA);
    expect(asA.changes.map((c) => c.id)).not.toContain(lA);
    const batchRow = asA.changes.find((c) => c.id === batchId);
    expect(batchRow?.data.current_count).toBe(498);

    const asB = await pull(since, 'dev-B');
    expect(asB.changes.map((c) => c.id)).toEqual(expect.arrayContaining([eA, lA]));
    const noDevice = await pull(since);
    expect(noDevice.changes.map((c) => c.id)).toEqual(expect.arrayContaining([eA, lA]));
    const full = await pull(0, 'dev-A');
    expect(full.changes.map((c) => c.id)).toEqual(expect.arrayContaining([eA, lA]));
  });

  it('RG-SYN-01 : les champs calcules par le serveur arrivent dans applied[].server_fields avec sync_version', async () => {
    const l = randomUUID();
    const p = await push('dev-A', [log(l, addDays(today, -4), 1)]).expect(200);
    const a = p.body.applied[0];
    expect(a.id).toBe(l);
    expect(a.sync_version).toEqual(expect.any(Number));
    expect(a.server_fields).toBeDefined();
    // Present count and parameter version are computed by the server, not sent by the device.
    expect(a.server_fields.present_count).toEqual(expect.any(Number));
    expect(a.server_fields.param_version).toContain('filiere.volaille');
    expect(a.server_fields).not.toHaveProperty('log_date'); // what the device sent is not echoed
    expect(a.server_fields).not.toHaveProperty('mortality');
    const full = await pull(0);
    const row = full.changes.find((c) => c.id === l)!;
    expect(row.sync_version).toBe(a.sync_version);
    for (const [k, v] of Object.entries(a.server_fields)) expect(JSON.parse(JSON.stringify(row.data[k]))).toEqual(v);
  });

  it('RG-SYN-01 contrat : server_fields ne contient aucune colonne nulle non envoyee (journal : eggs, milk_l, water_l, notes... absents), mais garde les valeurs calculees, y compris au rejeu', async () => {
    const l = randomUUID();
    const p = await push('dev-A-nulls', [log(l, addDays(today, -5), 1)]).expect(200);
    const sf = p.body.applied[0].server_fields;
    expect(Object.entries(sf).filter(([, v]) => v === null)).toEqual([]);
    for (const k of ['eggs', 'milk_l', 'water_l', 'notes']) expect(sf).not.toHaveProperty(k);
    expect(sf.present_count).toEqual(expect.any(Number));
    // the pull of another device still carries the row with its null columns (the full row is unchanged)
    const row = (await pull(0)).changes.find((c) => c.id === l)!;
    expect(row.data).toHaveProperty('eggs', null);
    // a replay answers the same fields
    const again = await push('dev-A-nulls', [log(l, addDays(today, -5), 1)]).expect(200);
    expect(again.body.applied[0].server_fields).toEqual(sf);
    // a null the device sent itself is not echoed either
    const e = randomUUID();
    const r = await push('dev-A-nulls', [{ ...expense(e, 1, 4000), data: { ...expense(e, 1, 4000).data, description: null } }]).expect(200);
    expect(Object.entries(r.body.applied[0].server_fields ?? {}).filter(([, v]) => v === null)).toEqual([]);
  });

  it('EF-SYN-03 : la revision plus recente d un autre appareil (fusion par champ) est livree meme si l appareil a pousse la ligne', async () => {
    const e = randomUUID();
    await push('dev-A', [expense(e, 1, 1000)]).expect(200);
    const since = await cursor();
    await push('dev-B', [expense(e, 2, 2500)]).expect(200); // conflict (rev 2, autre appareil) : fusion par champ, la ligne reste modifiee par B
    const asA = await pull(since, 'dev-A');
    const row = asA.changes.find((c) => c.id === e);
    expect(row).toBeDefined();
    expect(Number(row!.data.amount_minor)).toBe(2500);
  });

  it('device_id invalide (trop long) : 422', async () => {
    await http.get(`/v1/sync/pull?since=1&device_id=${'x'.repeat(101)}`).set(auth()).expect(422);
  });
});

describe('sync push : idempotence, garde client_rev, pas de perte ni de doublon', () => {
  it('EF-SYN-01 : un lot rejoue (meme id, meme client_rev) rend le meme accuse sans doublon', async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const changes = ids.map((id, i) => expense(id, 1, 100 + i));
    const first = await push('dev-C', changes).expect(200);
    const second = await push('dev-C', changes).expect(200);
    expect(second.body.applied).toEqual(first.body.applied);
    const rows = await http.get(`/v1/sync/pull?since=0&entities=expenses`).set(auth()).expect(200);
    for (const id of ids) expect(rows.body.changes.filter((c: { id: string }) => c.id === id)).toHaveLength(1);
  });

  it('EF-SYN-01 : le meme (id, client_rev) deux fois dans un meme lot est applique une fois', async () => {
    const id = randomUUID();
    const r = await push('dev-C', [expense(id, 1, 700), expense(id, 1, 700)]).expect(200);
    expect(r.body.applied).toHaveLength(2);
    expect(r.body.applied[0]).toEqual(r.body.applied[1]);
    const rows = await http.get(`/v1/sync/pull?since=0&entities=expenses`).set(auth()).expect(200);
    expect(rows.body.changes.filter((c: { id: string }) => c.id === id)).toHaveLength(1);
  });

  it('EF-SYN-04 : deux revisions de la meme ligne dans un lot : la derniere gagne, version coherente', async () => {
    const id = randomUUID();
    const r = await push('dev-C', [expense(id, 1, 100), expense(id, 2, 900)]).expect(200);
    expect(r.body.rejected).toEqual([]);
    const rows = await http.get(`/v1/sync/pull?since=0&entities=expenses`).set(auth()).expect(200);
    const row = rows.body.changes.find((c: { id: string }) => c.id === id);
    expect(Number(row.data.amount_minor)).toBe(900);
    // Each change is acknowledged with the version it produced (receipt written right after it): increasing, the last is the row's.
    const versions = r.body.applied.map((a: { sync_version: number }) => a.sync_version);
    expect(versions[0]).toBeLessThan(versions[1]);
    expect(versions[1]).toBe(row.sync_version);
  });

  it('un rejet n est pas enregistre : le changement corrige est rejoue avec le meme client_rev', async () => {
    const id = randomUUID();
    const bad = expense(id, 1);
    bad.data = { ...bad.data, category: 'inconnue' };
    const r1 = await push('dev-C', [bad, expense(randomUUID())]).expect(200);
    expect(r1.body.rejected).toHaveLength(1);
    expect(r1.body.rejected[0].id).toBe(id);
    expect(r1.body.applied).toHaveLength(1);
    const r2 = await push('dev-C', [expense(id, 1)]).expect(200);
    expect(r2.body.rejected).toEqual([]);
    expect(r2.body.applied.map((a: { id: string }) => a.id)).toEqual([id]);
  });

  it('entite inconnue : rejetee sans bloquer le reste du lot', async () => {
    const r = await push('dev-C', [{ entity: 'users', op: 'upsert', id: randomUUID(), client_rev: 1, data: {} }, expense(randomUUID())]).expect(200);
    expect(r.body.rejected).toHaveLength(1);
    expect(r.body.applied).toHaveLength(1);
  });

  it('suppression : ligne existante marquee supprimee, ligne inconnue acquittee', async () => {
    const e = randomUUID();
    await push('dev-C', [expense(e)]).expect(200);
    const r = await push('dev-C', [
      { entity: 'expenses', op: 'delete', id: e, client_rev: 2 },
      { entity: 'expenses', op: 'delete', id: randomUUID(), client_rev: 1 },
    ]).expect(200);
    expect(r.body.rejected).toEqual([]);
    expect(r.body.applied).toHaveLength(2);
    const rows = await http.get(`/v1/sync/pull?since=0&entities=expenses`).set(auth()).expect(200);
    const row = rows.body.changes.find((c: { id: string }) => c.id === e);
    expect(row.op).toBe('delete');
  });

  it('plus de 200 changements : 422', async () => {
    const many = Array.from({ length: 201 }, () => expense(randomUUID()));
    await push('dev-C', many).expect(422);
  });

  it('RG-SYN-01 : lot melange sur deux lots d elevage : effectifs justes, rien de perdu ni de double, rejeu identique', async () => {
    const ids = [randomUUID(), randomUUID()];
    for (const id of ids) {
      await http
        .post(`/v1/farms/${farmId}/batches`)
        .set(auth())
        .send({ id, name: `L-${id.slice(0, 4)}`, production_type: 'chair', start_date: addDays(today, -60), initial_count: 500, attributes: { strain: 'Cobb 500' } })
        .expect(201);
    }
    const changes: Change[] = [];
    for (let d = 1; d <= 25; d++) {
      for (const id of ids) {
        changes.push({ entity: 'daily_logs', op: 'upsert', id: randomUUID(), client_rev: 1, data: { farm_id: farmId, subject_type: 'batch', subject_id: id, log_date: addDays(today, -d), mortality: 2, feed_kg: 12 } });
      }
      changes.push(expense(randomUUID(), 1, 300 + d));
    }
    const r = await push('dev-lanes', changes).expect(200);
    expect(r.body.rejected).toEqual([]);
    expect(r.body.conflicts).toEqual([]);
    expect(r.body.applied.map((a: { id: string }) => a.id)).toEqual(changes.map((c) => c.id));
    for (const id of ids) {
      const b = await http.get(`/v1/batches/${id}`).set(auth()).expect(200);
      expect(b.body.current_count).toBe(450); // 500 - 25 days x 2 dead
    }
    const replay = await push('dev-lanes', changes).expect(200);
    expect(replay.body.applied).toEqual(r.body.applied);
    const logs = await http.get('/v1/sync/pull?since=0&entities=daily_logs&limit=1000').set(auth()).expect(200);
    expect(logs.body.has_more).toBe(false);
    for (const id of ids) expect(logs.body.changes.filter((l: { data: { subject_id: string } }) => l.data.subject_id === id)).toHaveLength(25);
  });

  it('un lot de 120 changements melanges est applique en entier, dans l ordre des accuses', async () => {
    const changes: Change[] = [];
    for (let i = 0; i < 60; i++) changes.push(expense(randomUUID(), 1, 10 + i));
    for (let i = 0; i < 60; i++) changes.push(log(randomUUID(), addDays(today, -10 - i), 0));
    const r = await push('dev-D', changes).expect(200);
    expect(r.body.rejected).toEqual([]);
    expect(r.body.applied.map((a: { id: string }) => a.id)).toEqual(changes.map((c) => c.id));
  });
});

async function newBatch(tok: string, farm: string): Promise<string> {
  const id = randomUUID();
  await http
    .post(`/v1/farms/${farm}/batches`)
    .set({ authorization: `Bearer ${tok}` })
    .send({ id, name: 'Bx', production_type: 'chair', start_date: addDays(today, -30), initial_count: 500, attributes: { strain: 'Cobb 500' } })
    .expect(201);
  return id;
}

describe('B1 RG-VEN-02 : une vente sous delai d attente est refusee', () => {
  it('vente apres traitement dans le meme lot : refusee 3 fois sur 3', async () => {
    for (let k = 0; k < 3; k++) {
      const b = await newBatch(token, farmId);
      const ev: Change = { entity: 'health_events', op: 'upsert', id: randomUUID(), client_rev: 1, data: { farm_id: farmId, subject_type: 'batch', subject_id: b, event_type: 'traitement', event_date: today, product: 'X', withdrawal_meat_until: addDays(today, 10) } };
      const sale: Change = { entity: 'sales', op: 'upsert', id: randomUUID(), client_rev: 1, data: { farm_id: farmId, product: 'poulet_vif', quantity: 10, unit: 'tete', unit_price_minor: 2500, currency: 'XAF', sale_date: today, subject_type: 'batch', subject_id: b } };
      const r = await push('dev-ven', [ev, sale]).expect(200);
      expect(r.body.applied.map((a: { id: string }) => a.id)).toEqual([ev.id]);
      expect(r.body.rejected.map((x: { id: string }) => x.id)).toEqual([sale.id]);
    }
  });
});

describe('B2 isolation entre utilisateurs', () => {
  it('RG-AUT : un autre utilisateur ne rejoue pas l accuse d une ligne qui n est pas la sienne et ne recoit aucune donnee', async () => {
    const id = randomUUID();
    const mine: Change = { entity: 'expenses', op: 'upsert', id, client_rev: 1, data: { farm_id: farmId, category: 'aliment', amount_minor: 123456, currency: 'XAF', expense_date: today, description: 'secret F1', supplier: 'Fournisseur prive' } };
    await push('dev-own', [mine]).expect(200);
    const attempt: Change = { entity: 'expenses', op: 'upsert', id, client_rev: 1, data: { farm_id: farm2Id } };
    const r = await http.post('/v1/sync/push').set(auth2()).send({ device_id: 'attacker', changes: [attempt] }).expect(200);
    expect(r.body.applied).toEqual([]);
    expect(r.body.conflicts).toEqual([]);
    expect(r.body.rejected).toHaveLength(1);
    expect(JSON.stringify(r.body)).not.toMatch(/secret F1|Fournisseur prive|123456/);
    // same id with a higher revision: still refused, nothing leaked
    const r2 = await http.post('/v1/sync/push').set(auth2()).send({ device_id: 'attacker', changes: [{ ...attempt, client_rev: 2 }] }).expect(200);
    expect(r2.body.applied).toEqual([]);
    expect(JSON.stringify(r2.body)).not.toMatch(/secret F1|Fournisseur prive|123456/);
  });

  it('un journal du meme sujet et de la meme date qu un journal d une exploitation inaccessible : rejet sans server_data', async () => {
    const b = await newBatch(token, farmId);
    const logId = randomUUID();
    await push('dev-own', [{ entity: 'daily_logs', op: 'upsert', id: logId, client_rev: 1, data: { farm_id: farmId, subject_type: 'batch', subject_id: b, log_date: addDays(today, -1), mortality: 3, feed_kg: 77 } }]).expect(200);
    const r = await http
      .post('/v1/sync/push')
      .set(auth2())
      .send({ device_id: 'attacker', changes: [{ entity: 'daily_logs', op: 'upsert', id: randomUUID(), client_rev: 1, data: { farm_id: farm2Id, subject_type: 'batch', subject_id: b, log_date: addDays(today, -1), mortality: 1 } }] })
      .expect(200);
    expect(r.body.conflicts).toEqual([]);
    expect(r.body.applied).toEqual([]);
    expect(r.body.rejected).toHaveLength(1);
    expect(JSON.stringify(r.body)).not.toContain(logId);
    // The secret feed_kg is 77: look for it as a value, not as a substring of a random UUID (flaky before).
    expect(JSON.stringify(r.body)).not.toMatch(/(?<![0-9a-f-])77(?![0-9a-f-])|"feed_kg"/);
  });

  it('le pull avec le device_id d un autre utilisateur n exclut rien de ce que cet utilisateur doit recevoir', async () => {
    const e = randomUUID();
    const since = await cursor();
    await push('dev-shared-name', [expense(e, 1, 4242)]).expect(200);
    // user 2 uses the same device name: its own pull (other farm) must not be affected, and user 1 still gets it from another device
    const asOther = await pull(since, 'dev-other');
    expect(asOther.changes.map((c) => c.id)).toContain(e);
  });
});

describe('M1 rejeu concurrent', () => {
  it('M1 N1 : deux envois simultanes du meme lot (renvoi en 2G) : le second recoit 409 SYNC-BUSY tout de suite, puis le rejeu donne les memes accuses (zero rejet, un mouvement de stock par acte)', async () => {
    const b = await newBatch(token, farmId);
    const changes: Change[] = [];
    for (let i = 0; i < 80; i++) changes.push(expense(randomUUID(), 1, 100 + i));
    const evIds: string[] = [];
    for (let i = 0; i < 6; i++) {
      const id = randomUUID();
      evIds.push(id);
      changes.push({ entity: 'health_events', op: 'upsert', id, client_rev: 1, data: { farm_id: farmId, subject_type: 'batch', subject_id: b, event_type: 'traitement', event_date: addDays(today, -i), product: 'P', consume_stock: { item_id: 'vaccin_newcastle', quantity: 1 } } });
    }
    const first = push('dev-retry', changes).then((r) => r);
    const second = new Promise((r) => setTimeout(r, 20)).then(() => push('dev-retry', changes).then((r) => r));
    const results = await Promise.all([first, second]);
    // Whichever arrives first runs, the other is answered at once with 409 SYNC-BUSY.
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const r1 = results.find((r) => r.status === 200)!;
    const r2 = results.find((r) => r.status === 409)!;
    expect(r2.body.error.details.rule).toBe('SYNC-BUSY');
    expect(r2.headers['retry-after']).toBe('5');
    expect(r1.body.rejected).toEqual([]);
    const retry = await push('dev-retry', changes).expect(200);
    expect(retry.body.rejected).toEqual([]);
    expect(retry.body.applied).toEqual(r1.body.applied);
    const c = new Client({ connectionString: TEST_DB });
    await c.connect();
    const mv = await c.query('SELECT health_event_id, count(*)::int AS n FROM stock_movements WHERE health_event_id = ANY($1::uuid[]) GROUP BY 1', [evIds]);
    const locks = await c.query(`SELECT count(*)::int AS n FROM sync_push_locks WHERE device_id = 'dev-retry'`);
    await c.end();
    expect(mv.rows.map((x: { n: number }) => x.n)).toEqual(Array(6).fill(1));
    expect(locks.rows[0].n).toBe(0); // lease released
  });

  it('N1 : plus de pushes simultanes (appareils differents) que de connexions du pool : tous terminent en 200, aucun blocage', async () => {
    const n = 14; // pool of 10 connections by default
    const one = (k: number) => push(`dev-pool-${k}`, Array.from({ length: 30 }, (_, i) => expense(randomUUID(), 1, 500 + i)));
    // The server answers 503 + Retry-After when a change waits more than SYNC_TX_WAIT_MS (2 s) for a transaction slot: right under
    // a loaded machine, not a blockage. This test is about "nobody starves", so it waits for a slot (as sync-pool does) instead of racing the clock.
    const saved = process.env.SYNC_TX_WAIT_MS;
    process.env.SYNC_TX_WAIT_MS = '30000';
    reloadConfig();
    let res: Awaited<ReturnType<typeof one>>[] | 'TIMEOUT';
    let guard: NodeJS.Timeout | undefined;
    try {
      res = await Promise.race([Promise.all(Array.from({ length: n }, (_, k) => one(k))), new Promise<'TIMEOUT'>((r) => (guard = setTimeout(() => r('TIMEOUT'), 60_000)))]);
    } finally {
      clearTimeout(guard); // a pending guard timer keeps Jest from exiting
      if (saved === undefined) delete process.env.SYNC_TX_WAIT_MS;
      else process.env.SYNC_TX_WAIT_MS = saved;
      reloadConfig();
    }
    expect(res).not.toBe('TIMEOUT');
    for (const r of res as Array<{ status: number; body: { rejected: unknown[] } }>) {
      expect(r.status).toBe(200);
      expect(r.body.rejected).toEqual([]);
    }
  });

  it('N1 : un bail expire (processus plante) est repris ; un bail en cours bloque (409) puis se libere', async () => {
    const c = new Client({ connectionString: TEST_DB });
    await c.connect();
    const me = (await c.query(`SELECT id FROM users WHERE phone = '+237690008888'`)).rows[0].id;
    await c.query(`INSERT INTO sync_push_locks (user_id, device_id, owner, expires_at) VALUES ($1, 'dev-lease', gen_random_uuid(), now() + interval '1 minute')`, [me]);
    const busy = await push('dev-lease', [expense(randomUUID())]);
    expect(busy.status).toBe(409);
    await c.query(`UPDATE sync_push_locks SET expires_at = now() - interval '1 second' WHERE device_id = 'dev-lease'`);
    const ok = await push('dev-lease', [expense(randomUUID())]).expect(200);
    expect(ok.body.rejected).toEqual([]);
    expect((await c.query(`SELECT count(*)::int AS n FROM sync_push_locks WHERE device_id = 'dev-lease'`)).rows[0].n).toBe(0);
    await c.end();
  });

  it('RG-SYN-01 : deux appareils poussent les memes nouvelles lignes en meme temps : zero rejet SERVER_ERROR, une seule ligne par id', async () => {
    const changes: Change[] = Array.from({ length: 30 }, (_, i) => expense(randomUUID(), 1, 900 + i));
    const [r1, r2] = await Promise.all([push('dev-race-1', changes), push('dev-race-2', changes)]);
    for (const r of [r1, r2]) {
      expect(r.status).toBe(200);
      expect(r.body.rejected).toEqual([]);
    }
    const all = await http.get('/v1/sync/pull?since=0&entities=expenses&limit=1000').set(auth()).expect(200);
    for (const ch of changes) expect(all.body.changes.filter((c: { id: string }) => c.id === ch.id)).toHaveLength(1);
  });
});

describe('M2 suppression et nouveau journal dans le meme lot', () => {
  it('RG-SYN-01 : supprimer L1 et ajouter L2 du meme lot d elevage : effectif juste', async () => {
    const b = await newBatch(token, farmId);
    const l1 = randomUUID();
    await push('dev-m2', [{ entity: 'daily_logs', op: 'upsert', id: l1, client_rev: 1, data: { farm_id: farmId, subject_type: 'batch', subject_id: b, log_date: addDays(today, -2), mortality: 5, feed_kg: 1 } }]).expect(200);
    const l2 = randomUUID();
    const r = await push('dev-m2', [
      { entity: 'daily_logs', op: 'delete', id: l1, client_rev: 2 },
      { entity: 'daily_logs', op: 'upsert', id: l2, client_rev: 1, data: { farm_id: farmId, subject_type: 'batch', subject_id: b, log_date: addDays(today, -1), mortality: 7, feed_kg: 1 } },
    ]).expect(200);
    expect(r.body.rejected).toEqual([]);
    const batch = await http.get(`/v1/batches/${b}`).set(auth()).expect(200);
    expect(batch.body.current_count).toBe(493);
  });
});

describe('recus (sync_receipts) : pas de donnees de ligne stockees', () => {
  it('l accuse stocke ne contient que id, sync_version et les NOMS des server_fields ; le rejeu recalcule les valeurs', async () => {
    const l = randomUUID();
    const b = await newBatch(token, farmId);
    const change: Change = { entity: 'daily_logs', op: 'upsert', id: l, client_rev: 1, data: { farm_id: farmId, subject_type: 'batch', subject_id: b, log_date: addDays(today, -3), mortality: 1, feed_kg: 9 } };
    const first = await push('dev-rc', [change]).expect(200);
    const c = new Client({ connectionString: TEST_DB });
    await c.connect();
    const rows = await c.query('SELECT outcome FROM sync_receipts WHERE entity_id = $1', [l]);
    await c.end();
    const stored = rows.rows[0].outcome;
    expect(Object.keys(stored.entry).sort()).toEqual(['id', 'server_field_names', 'sync_version']);
    expect(stored.entry.server_field_names).toEqual(expect.arrayContaining(['present_count', 'param_version']));
    const replay = await push('dev-rc', [change]).expect(200);
    expect(replay.body.applied).toEqual(first.body.applied);
  });
});

describe('erreurs de corps', () => {
  it('une compression deflate invalide est refusee en 422 avec un message qui ne parle pas que de gzip', async () => {
    const r = await http
      .post('/v1/sync/push')
      .set(auth())
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'deflate')
      .serialize(rawBody)
      .send(Buffer.from('zz'))
      .expect(422);
    expect(r.body.error.message).not.toMatch(/gzip invalide/);
  });
});

describe('C2 violation d unicite', () => {
  it.each([['daily_logs_subject_date_uq'], ['daily_logs_pkey']])(
    'rev 2 d une ligne EXISTANTE avec 23505 (%s) : rejetee (CONFLICT), ligne et sync_version inchangees, aucune contrainte exposee',
    async (constraint) => {
      const b = await newBatch(token, farmId);
      const id = randomUUID();
      const data = { farm_id: farmId, subject_type: 'batch', subject_id: b, log_date: addDays(today, -9), mortality: 1, feed_kg: 5 };
      await push('dev-c2', [{ entity: 'daily_logs', op: 'upsert', id, client_rev: 1, data }]).expect(200);
      const snapshot = async () => {
        const c = new Client({ connectionString: TEST_DB });
        await c.connect();
        const r = await c.query('SELECT sync_version::text AS sv, mortality FROM daily_logs WHERE id = $1', [id]);
        await c.end();
        return r.rows[0] as { sv: string; mortality: number };
      };
      const before = await snapshot();
      const journal = app.get(JournalService);
      const spy = jest.spyOn(journal, 'saveForSync').mockRejectedValueOnce(
        new QueryFailedError('INSERT', [], Object.assign(new Error('duplicate key'), { code: '23505', constraint })),
      );
      try {
        const r = await push('dev-c2', [{ entity: 'daily_logs', op: 'upsert', id, client_rev: 2, data: { ...data, mortality: 4 } }]).expect(200);
        expect(r.body.applied).toEqual([]);
        expect(r.body.rejected).toHaveLength(1);
        expect(r.body.rejected[0].error).toEqual({ code: 'CONFLICT', message: 'Conflit d’écriture' });
        expect(JSON.stringify(r.body)).not.toContain(constraint);
      } finally {
        spy.mockRestore();
      }
      expect(await snapshot()).toEqual(before);
    },
  );
});

describe('C3 deux appareils, meme (id, client_rev)', () => {
  it('RG-SYN-01 : le second appareil n est pas masque par le recu du premier : fusion par champ, rien de perdu', async () => {
    const id = randomUUID();
    await push('dev-c3-a', [expense(id, 1, 1000)]).expect(200);
    const rA = await push('dev-c3-a', [{ entity: 'expenses', op: 'upsert', id, client_rev: 2, data: { description: 'from A' } }]).expect(200);
    expect(rA.body.rejected).toEqual([]);
    const rB = await push('dev-c3-b', [{ entity: 'expenses', op: 'upsert', id, client_rev: 2, data: { amount_minor: 9999, currency: 'XAF' } }]).expect(200);
    expect(rB.body.rejected).toEqual([]);
    expect(rB.body.conflicts).toHaveLength(1); // same revision from another device: treated, not replayed from A's receipt
    const pulled = await http.get('/v1/sync/pull?since=0&entities=expenses&limit=1000').set(auth()).expect(200);
    const row = pulled.body.changes.find((c: { id: string }) => c.id === id).data;
    expect(Number(row.amount_minor)).toBe(9999);
    expect(row.description).toBe('from A');
  });
});

describe('S4 changement partiel', () => {
  it('EF-SYN-04 : un changement partiel d une depense ({description}) est applique et le montant est conserve', async () => {
    const id = randomUUID();
    await push('dev-s4', [expense(id, 1, 4321)]).expect(200);
    const r = await push('dev-s4', [{ entity: 'expenses', op: 'upsert', id, client_rev: 2, data: { description: 'maj partielle' } }]).expect(200);
    expect(r.body.rejected).toEqual([]);
    expect(r.body.applied).toHaveLength(1);
    const pulled = await http.get('/v1/sync/pull?since=0&entities=expenses&limit=1000').set(auth()).expect(200);
    const row = pulled.body.changes.find((c: { id: string }) => c.id === id).data;
    expect(Number(row.amount_minor)).toBe(4321);
    expect(row.description).toBe('maj partielle');
  });
});

describe('S1 rejeu apres modification', () => {
  it('le rejeu n inclut pas server_fields quand la ligne a change depuis l accuse', async () => {
    const l = randomUUID();
    const b = await newBatch(token, farmId);
    const change: Change = { entity: 'daily_logs', op: 'upsert', id: l, client_rev: 1, data: { farm_id: farmId, subject_type: 'batch', subject_id: b, log_date: addDays(today, -4), mortality: 1, feed_kg: 9 } };
    const first = await push('dev-s1', [change]).expect(200);
    expect(first.body.applied[0].server_fields).toBeDefined();
    const other = await push('dev-s1-other', [{ entity: 'daily_logs', op: 'upsert', id: l, client_rev: 2, data: { farm_id: farmId, subject_type: 'batch', subject_id: b, log_date: addDays(today, -4), mortality: 1, feed_kg: 11 } }]).expect(200);
    expect(other.body.rejected).toEqual([]);
    const replay = await push('dev-s1', [change]).expect(200);
    expect(replay.body.applied[0].sync_version).toBe(first.body.applied[0].sync_version);
    expect(replay.body.applied[0].server_fields).toBeUndefined();
  });
});

describe('A1 bail expire en cours de push', () => {
  it('RG-SYN-01 : le bail est repris par un autre envoi pendant un push : l ancien proprietaire repond 409 tout de suite et n ecrit plus rien, un seul mouvement de stock par acte, aucune erreur 23505', async () => {
    const b = await newBatch(token, farmId);
    const changes: Change[] = [];
    const evIds: string[] = [];
    for (let i = 0; i < 200; i++) {
      if (i % 4 === 0) {
        const id = randomUUID();
        evIds.push(id);
        changes.push({ entity: 'health_events', op: 'upsert', id, client_rev: 1, data: { farm_id: farmId, subject_type: 'batch', subject_id: b, event_type: 'traitement', event_date: addDays(today, -(i % 20)), product: 'P', consume_stock: { item_id: 'vaccin_newcastle', quantity: 1 } } });
      } else changes.push(expense(randomUUID(), 1, 700 + i));
    }
    // Every successful lease check, with the owner and the time, and every warning / error logged by the sync service.
    const service = app.get(SyncService);
    const holds: Array<{ owner: string; at: number }> = [];
    const origHold = service.holdLease.bind(service);
    const holdSpy = jest.spyOn(service, 'holdLease').mockImplementation(async (...args: unknown[]) => {
      const l = args[0] as { owner: string };
      await origHold(l);
      holds.push({ owner: l.owner, at: Date.now() });
    });
    const logs: string[] = [];
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation((m: unknown) => void logs.push(String(m)));
    const errSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation((m: unknown) => void logs.push(String(m)));
    const c = new Client({ connectionString: TEST_DB });
    await c.connect();
    const ownerNow = async () => (await c.query(`SELECT owner FROM sync_push_locks WHERE device_id = 'dev-mid'`)).rows[0]?.owner as string | undefined;
    try {
      const p1 = push('dev-mid', changes).then((r) => r);
      let owner1: string | undefined;
      for (let k = 0; k < 200 && !owner1; k++) {
        owner1 = await ownerNow();
        if (!owner1) await new Promise((r) => setTimeout(r, 10));
      }
      expect(owner1).toBeDefined();
      await new Promise((r) => setTimeout(r, 50));
      // Another push takes the lease over (what happens after an expiry while this push is stalled for longer than the lease).
      // The lease is extended at every change, so an expiry alone would be undone by the running push: simulate the takeover itself.
      await c.query(`UPDATE sync_push_locks SET owner = gen_random_uuid(), expires_at = now() + interval '2 minutes' WHERE device_id = 'dev-mid'`);
      const takenAt = Date.now(); // once the takeover is committed: any later successful check by the old owner would be a defect
      const r1 = await p1;
      // The new owner's lease then ends (expires); the device resends: everything is applied once.
      await c.query(`UPDATE sync_push_locks SET expires_at = now() - interval '1 second' WHERE device_id = 'dev-mid'`);
      const r2 = await push('dev-mid', changes);
      // The previous owner stops at its next change: 409 SYNC-BUSY.
      expect(r1.status).toBe(409);
      expect(r1.body.error.details.rule).toBe('SYNC-BUSY');
      // ... and it does not write any change after the takeover (every change is preceded by a successful lease check).
      expect(holds.filter((h) => h.owner === owner1 && h.at > takenAt)).toEqual([]);
      expect(r2.status).toBe(200);
      expect(r2.body.rejected).toEqual([]);
      expect(r2.body.applied).toHaveLength(200);
      expect(logs.filter((m) => /23505|unique violation|duplicate key/i.test(m))).toEqual([]);
    } finally {
      holdSpy.mockRestore();
      warnSpy.mockRestore();
      errSpy.mockRestore();
    }
    const mv = await c.query('SELECT health_event_id, count(*)::int AS n FROM stock_movements WHERE health_event_id = ANY($1::uuid[]) GROUP BY 1', [evIds]);
    const rc = await c.query(`SELECT count(*)::int AS n FROM sync_receipts WHERE device_id = 'dev-mid'`);
    await c.end();
    expect(mv.rows.map((x: { n: number }) => x.n)).toEqual(Array(evIds.length).fill(1));
    expect(rc.rows[0].n).toBe(200);
    const pulled = await http.get('/v1/sync/pull?since=0&entities=expenses&limit=1000').set(auth()).expect(200);
    for (const ch of changes.filter((x) => x.entity === 'expenses')) expect(pulled.body.changes.filter((x: { id: string }) => x.id === ch.id)).toHaveLength(1);
  });
});

const timeoutError = () => new Error('timeout exceeded when trying to connect');
const asFn = (f: unknown) => f as (...a: unknown[]) => Promise<unknown>;

describe('B-B1 une panne d infrastructure n est jamais un rejet', () => {
  it('rejeu dont le controle d acces tombe en timeout de connexion : 503, aucun rejected, puis rejeu normal', async () => {
    const ch = expense(randomUUID(), 1, 321);
    const first = await push('dev-infra-replay', [ch]).expect(200);
    const access = app.get(AccessService);
    const spy = jest.spyOn(access, 'farm').mockRejectedValueOnce(timeoutError());
    let r;
    try {
      r = await push('dev-infra-replay', [ch]);
    } finally {
      spy.mockRestore();
    }
    expect(r.status).toBe(503);
    expect(r.headers['retry-after']).toBe('5');
    expect(r.body.rejected).toBeUndefined();
    const again = await push('dev-infra-replay', [ch]).expect(200);
    expect(again.body.applied).toEqual(first.body.applied);
  });

  it('23505 sur la cle primaire dont la relecture / controle d acces tombe en panne : 503, pas de rejet', async () => {
    const svc = app.get(StockSalesService);
    const access = app.get(AccessService);
    const origUpsert = asFn(svc.upsertExpenseForSync.bind(svc));
    const origFarm = asFn(access.farm.bind(access));
    let armed = false;
    const upSpy = jest.spyOn(svc, 'upsertExpenseForSync').mockImplementationOnce(async (...a: unknown[]) => {
      // another push "inserted" the row first: on its own connection and committed, i.e. outside this change's transaction
      await TxContext.outside(() => origUpsert(...a) as Promise<unknown>);
      armed = true;
      throw new QueryFailedError('INSERT', [], Object.assign(new Error('duplicate key'), { code: '23505', constraint: 'expenses_pkey' }));
    });
    const farmSpy = jest.spyOn(access, 'farm').mockImplementation((async (...a: unknown[]) => {
      if (armed) {
        armed = false;
        throw timeoutError();
      }
      return origFarm(...a);
    }) as never);
    // the row must look absent when the change is read: use a change whose row does not exist yet
    const ch = expense(randomUUID(), 1, 654);
    let r;
    try {
      r = await push('dev-infra-pk', [ch]);
    } finally {
      upSpy.mockRestore();
      farmSpy.mockRestore();
    }
    expect(r.status).toBe(503);
    expect(r.body.rejected).toBeUndefined();
  });

  it('abandon en milieu de segment (le 3e changement leve 57P01) : 503, exactement 2 recus, puis rejeu en 200 avec tout applique une fois', async () => {
    const svc = app.get(StockSalesService);
    const orig = asFn(svc.upsertExpenseForSync.bind(svc));
    const changes = Array.from({ length: 5 }, (_, i) => expense(randomUUID(), 1, 800 + i));
    let n = 0;
    const spy = jest.spyOn(svc, 'upsertExpenseForSync').mockImplementation((async (...a: unknown[]) => {
      if (++n === 3) throw Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' });
      return orig(...a);
    }) as never);
    let r;
    try {
      r = await push('dev-abort', changes);
    } finally {
      spy.mockRestore();
    }
    expect(r.status).toBe(503);
    expect(r.body.rejected).toBeUndefined();
    const c = new Client({ connectionString: TEST_DB });
    await c.connect();
    const rc = (await c.query(`SELECT count(*)::int AS n FROM sync_receipts WHERE device_id = 'dev-abort'`)).rows[0].n;
    const lk = (await c.query(`SELECT count(*)::int AS n FROM sync_push_locks WHERE device_id = 'dev-abort'`)).rows[0].n;
    await c.end();
    expect(rc).toBe(2);
    expect(lk).toBe(0);
    const replay = await push('dev-abort', changes).expect(200);
    expect(replay.body.rejected).toEqual([]);
    expect(replay.body.applied).toHaveLength(5);
    const pulled = await http.get('/v1/sync/pull?since=0&entities=expenses&limit=1000').set(auth()).expect(200);
    for (const ch of changes) expect(pulled.body.changes.filter((x: { id: string }) => x.id === ch.id)).toHaveLength(1);
  });

  it('panne de la verification du bail au 2e segment (une fois par segment de 50) : 503 et les recus du 1er segment sont ecrits (50)', async () => {
    const service = app.get(SyncService);
    const origHold = asFn(service.holdLease.bind(service));
    const changes = Array.from({ length: 60 }, (_, i) => expense(randomUUID(), 1, 900 + i));
    let n = 0;
    const spy = jest.spyOn(service, 'holdLease').mockImplementation((async (...a: unknown[]) => {
      if (++n === 1) throw timeoutError(); // the first segment follows the acquisition of the lease: its first check is the 2nd segment's
      return origHold(...a);
    }) as never);
    let r;
    try {
      r = await push('dev-abort-hold', changes);
    } finally {
      spy.mockRestore();
    }
    expect(r.status).toBe(503);
    const c = new Client({ connectionString: TEST_DB });
    await c.connect();
    const rc = (await c.query(`SELECT count(*)::int AS n FROM sync_receipts WHERE device_id = 'dev-abort-hold'`)).rows[0].n;
    await c.end();
    expect(rc).toBe(50);
    const replay = await push('dev-abort-hold', changes).expect(200);
    expect(replay.body.applied).toHaveLength(60);
  });

  it('bail verifie une fois par segment de 50, pas avant chaque changement : 120 changements = 2 verifications (segments 2 et 3)', async () => {
    const service = app.get(SyncService);
    const origHold = asFn(service.holdLease.bind(service));
    const spy = jest.spyOn(service, 'holdLease').mockImplementation((async (...a: unknown[]) => origHold(...a)) as never);
    try {
      const r = await push('dev-hold-seg', Array.from({ length: 120 }, (_, i) => expense(randomUUID(), 1, 1300 + i))).expect(200);
      expect(r.body.applied).toHaveLength(120);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('bail perdu EN COURS de segment (repris par un autre envoi apres le 2e changement) : le 3e changement n est jamais valide (annule avant COMMIT, sans recu), 409 SYNC-BUSY, le suivant n est pas tente, le rejeu applique tout une fois', async () => {
    const svc = app.get(StockSalesService);
    const orig = asFn(svc.upsertExpenseForSync.bind(svc));
    const changes = Array.from({ length: 5 }, (_, i) => expense(randomUUID(), 1, 1400 + i));
    let n = 0;
    const attempted: number[] = [];
    const c = new Client({ connectionString: TEST_DB });
    await c.connect();
    const spy = jest.spyOn(svc, 'upsertExpenseForSync').mockImplementation((async (...a: unknown[]) => {
      attempted.push(++n);
      if (n === 3) await c.query(`UPDATE sync_push_locks SET owner = gen_random_uuid(), expires_at = now() + interval '2 minutes' WHERE device_id = 'dev-lost-mid'`);
      return orig(...a);
    }) as never);
    let r;
    try {
      r = await push('dev-lost-mid', changes);
    } finally {
      spy.mockRestore();
    }
    expect(r.status).toBe(409);
    expect(r.body.error.details.rule).toBe('SYNC-BUSY');
    expect(attempted).toEqual([1, 2, 3]); // the write of the 3rd was done, then rolled back with its receipt: the 4th is not tried
    const rc = (await c.query(`SELECT count(*)::int AS n FROM sync_receipts WHERE device_id = 'dev-lost-mid'`)).rows[0].n;
    const rows = (await c.query('SELECT id FROM expenses WHERE id = ANY($1::uuid[])', [changes.map((x) => x.id)])).rows.map((x: { id: string }) => x.id);
    expect(rc).toBe(2);
    expect(rows.sort()).toEqual([changes[0].id, changes[1].id].sort());
    await c.query(`UPDATE sync_push_locks SET expires_at = now() - interval '1 second' WHERE device_id = 'dev-lost-mid'`);
    const replay = await push('dev-lost-mid', changes).expect(200);
    expect(replay.body.rejected).toEqual([]);
    expect(replay.body.applied).toHaveLength(5);
    const count = (await c.query('SELECT count(*)::int AS n FROM expenses WHERE id = ANY($1::uuid[])', [changes.map((x) => x.id)])).rows[0].n;
    await c.end();
    expect(count).toBe(5);
  });

  it('un interblocage (40P01) n est jamais rejoue en interne : 503, le changement deja acquitte reste acquitte, le renvoi applique la suite', async () => {
    const svc = app.get(StockSalesService);
    const orig = asFn(svc.upsertExpenseForSync.bind(svc));
    const changes = Array.from({ length: 3 }, (_, i) => expense(randomUUID(), 1, 950 + i));
    let n = 0;
    const spy = jest.spyOn(svc, 'upsertExpenseForSync').mockImplementation((async (...a: unknown[]) => {
      if (++n === 2) throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
      return orig(...a);
    }) as never);
    let r;
    try {
      r = await push('dev-deadlock', changes);
    } finally {
      spy.mockRestore();
    }
    expect(r.status).toBe(503);
    expect(n).toBe(2); // no retry of the failing change inside the push
    const c = new Client({ connectionString: TEST_DB });
    await c.connect();
    expect((await c.query(`SELECT count(*)::int AS n FROM sync_receipts WHERE device_id = 'dev-deadlock'`)).rows[0].n).toBe(1);
    await c.end();
    const replay = await push('dev-deadlock', changes).expect(200);
    expect(replay.body.rejected).toEqual([]);
    expect(replay.body.applied).toHaveLength(3);
  });

  it('SYNC-STUCK : un changement qui depasse 3 fois le delai de la base (57014) est rejete pour ne pas bloquer la file', async () => {
    const svc = app.get(StockSalesService);
    const orig = asFn(svc.upsertExpenseForSync.bind(svc));
    const okA = expense(randomUUID(), 1, 111);
    const stuck = expense(randomUUID(), 1, 222);
    const okB = expense(randomUUID(), 1, 333);
    const changes = [okA, stuck, okB];
    const spy = jest.spyOn(svc, 'upsertExpenseForSync').mockImplementation((async (...a: unknown[]) => {
      if ((a[2] as { id: string }).id === stuck.id) throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
      return orig(...a);
    }) as never);
    try {
      for (let k = 1; k <= 3; k++) {
        const r = await push('dev-stuck', changes);
        expect(r.status).toBe(503);
        expect(r.headers['retry-after']).toBe('5');
      }
      const last = await push('dev-stuck', changes).expect(200);
      expect(last.body.rejected).toHaveLength(1);
      expect(last.body.rejected[0]).toMatchObject({ id: stuck.id, error: { code: 'SYNC-STUCK' } });
      expect(last.body.applied.map((a: { id: string }) => a.id)).toEqual([okA.id, okB.id]); // the rest of the queue goes on
    } finally {
      spy.mockRestore();
    }
  });

  it('Q-SYNC-01 : panne d infrastructure APRES l ecriture d une fusion de journal : la transaction du changement est annulee, au rejeu la mortalite n est jamais comptee deux fois', async () => {
    const b = await newBatch(token, farmId);
    const d = addDays(today, -1);
    const logOf = (id: string, mortality: number): Change => ({ entity: 'daily_logs', op: 'upsert', id, client_rev: 1, data: { farm_id: farmId, subject_type: 'batch', subject_id: b, log_date: d, mortality, feed_kg: 10 } });
    await push('dev-qa', [logOf(randomUUID(), 3)]).expect(200);
    const incoming = logOf(randomUUID(), 2);
    // At the driver level: every path (DataSource.query, EntityManager.query, transaction) ends there.
    const runner = PostgresQueryRunner.prototype;
    const origQuery = runner.query as unknown as (...a: unknown[]) => Promise<unknown>;
    let armed = true;
    const spy = jest.spyOn(runner, 'query').mockImplementation((async function (this: unknown, ...a: unknown[]) {
      if (armed && typeof a[0] === 'string' && a[0].includes('conflict_merge')) {
        armed = false;
        throw Object.assign(new Error('deadlock detected'), { code: '40P01' }); // after the merge was saved
      }
      return origQuery.apply(this, a);
    }) as never);
    try {
      const r = await push('dev-qb', [incoming]);
      expect(r.status).toBe(503);
    } finally {
      spy.mockRestore();
    }
    await push('dev-qb', [incoming]).expect(200);
    const c = new Client({ connectionString: TEST_DB });
    await c.connect();
    const m = (await c.query('SELECT mortality FROM daily_logs WHERE subject_id = $1 AND log_date = $2', [b, d])).rows[0].mortality;
    await c.end();
    expect(m).toBe(5); // 3 + 2, never 3 + 2 + 2
  });

  it('M1 : alerte critique puis annulation du changement (panne avant le recu) puis renvoi : exactement 1 SMS part chez le fournisseur, 1 alerte, aucun message orphelin', async () => {
    const b = await newBatch(token, farmId);
    const sms = app.get(SMS_PROVIDER) as { send: (...a: unknown[]) => Promise<unknown> };
    const origSend = sms.send.bind(sms);
    const sent: string[] = [];
    const smsSpy = jest.spyOn(sms, 'send').mockImplementation((async (...a: unknown[]) => {
      sent.push(String(a[1]));
      return origSend(...a);
    }) as never);
    const ch: Change = { entity: 'daily_logs', op: 'upsert', id: randomUUID(), client_rev: 1, data: { farm_id: farmId, subject_type: 'batch', subject_id: b, log_date: addDays(today, -2), mortality: 40, feed_kg: 10 } };
    const runner = PostgresQueryRunner.prototype;
    const origQuery = runner.query as unknown as (...a: unknown[]) => Promise<unknown>;
    let armed = true;
    const spy = jest.spyOn(runner, 'query').mockImplementation((async function (this: unknown, ...a: unknown[]) {
      if (armed && typeof a[0] === 'string' && a[0].includes('INSERT INTO sync_receipts')) {
        armed = false;
        throw Object.assign(new Error('deadlock detected'), { code: '40P01' }); // after the alert and its SMS were prepared
      }
      return origQuery.apply(this, a);
    }) as never);
    const c = new Client({ connectionString: TEST_DB });
    await c.connect();
    try {
      const r = await push('dev-m1', [ch]);
      expect(r.status).toBe(503);
      expect(sent).toEqual([]); // nothing left before the COMMIT
      expect((await c.query('SELECT count(*)::int AS n FROM alert_events WHERE subject_id = $1', [b])).rows[0].n).toBe(0);
      await push('dev-m1', [ch]).expect(200);
      expect(sent).toHaveLength(1);
      expect((await c.query('SELECT count(*)::int AS n FROM alert_events WHERE subject_id = $1', [b])).rows[0].n).toBe(1);
      const out = (await c.query(`SELECT o.status, (SELECT count(*)::int FROM alert_events a WHERE a.id = o.alert_event_id) AS alert FROM outbound_messages o WHERE o.alert_event_id IN (SELECT id FROM alert_events WHERE subject_id = $1) AND o.channel = 'sms'`, [b])).rows;
      expect(out).toEqual([{ status: 'envoye', alert: 1 }]);
      expect((await c.query(`SELECT count(*)::int AS n FROM outbound_messages o WHERE o.template_code = 'alerte' AND NOT EXISTS (SELECT 1 FROM alert_events a WHERE a.id = o.alert_event_id)`)).rows[0].n).toBe(0);
    } finally {
      spy.mockRestore();
      smsSpy.mockRestore();
      await c.end();
    }
  });

  it('devise : un montant sans devise prend celle de l exploitation (jamais XAF par defaut) ; sans exploitation connue le changement est rejete', async () => {
    const c = new Client({ connectionString: TEST_DB });
    await c.connect();
    const before = (await c.query('SELECT currency FROM farms WHERE id = $1', [farmId])).rows[0].currency;
    await c.query(`UPDATE farms SET currency = 'XOF' WHERE id = $1`, [farmId]);
    try {
      const ok = randomUUID();
      const noFarm = randomUUID();
      const r = await push('dev-cur', [
        { entity: 'expenses', op: 'upsert', id: ok, client_rev: 1, data: { farm_id: farmId, category: 'aliment', amount_minor: 4200, expense_date: today } },
        { entity: 'expenses', op: 'upsert', id: noFarm, client_rev: 1, data: { category: 'aliment', amount_minor: 100, expense_date: today } },
      ]).expect(200);
      expect(r.body.applied.map((a: { id: string }) => a.id)).toEqual([ok]);
      expect(r.body.rejected).toHaveLength(1);
      expect(r.body.rejected[0]).toMatchObject({ id: noFarm, error: { code: 'VALIDATION_ERROR', fields: { currency: expect.any(String) } } });
      expect((await c.query('SELECT currency, amount_minor FROM expenses WHERE id = $1', [ok])).rows[0]).toMatchObject({ currency: 'XOF', amount_minor: 4200 });
      expect((await c.query('SELECT count(*)::int AS n FROM expenses WHERE id = $1', [noFarm])).rows[0].n).toBe(0);
      // Existing row, flat amount without currency and without farm_id in the change: the farm comes from the stored row.
      const r2 = await push('dev-cur', [{ entity: 'expenses', op: 'upsert', id: ok, client_rev: 2, data: { amount_minor: 77 } }]).expect(200);
      expect(r2.body.rejected).toEqual([]);
      expect((await c.query('SELECT currency, amount_minor FROM expenses WHERE id = $1', [ok])).rows[0]).toMatchObject({ currency: 'XOF', amount_minor: 77 });
    } finally {
      await c.query('UPDATE farms SET currency = $2 WHERE id = $1', [farmId, before]);
      await c.end();
    }
  });
});

describe('bail court : un changement qui cale plus longtemps que le bail', () => {
  /** Short lease (SYNC_LEASE_MS) and database timeouts under half of it, validated by config.ts. */
  /** Polls `cond` until true; fails with `what` after `ms` (a bound for a stuck run, not a timing assumption). */
  async function until(cond: () => Promise<boolean>, what: string, ms = 60_000): Promise<void> {
    const end = Date.now() + ms;
    while (!(await cond())) {
      if (Date.now() > end) throw new Error(`delai depasse : ${what}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  async function withShortLease(fn: () => Promise<void>): Promise<void> {
    const keys = ['DB_STATEMENT_TIMEOUT_MS', 'DB_LOCK_TIMEOUT_MS', 'SYNC_LEASE_MS'];
    const saved = keys.map((k) => process.env[k]);
    Object.assign(process.env, { DB_STATEMENT_TIMEOUT_MS: '1000', DB_LOCK_TIMEOUT_MS: '1000', SYNC_LEASE_MS: '2500' });
    reloadConfig();
    try {
      await fn();
    } finally {
      keys.forEach((k, i) => (saved[i] === undefined ? delete process.env[k] : (process.env[k] = saved[i])));
      reloadConfig();
    }
  }

  it('P12 : le changement qui cale apres la prise du bail ne s ecrit jamais : la revision plus recente d un second envoi est conservee', async () => {
    await withShortLease(async () => {
      const service = app.get(SyncService);
      const id = randomUUID();
      const other = randomUUID();
      const origRow = asFn(service.row.bind(service));
      let stalled = false;
      const spy = jest.spyOn(service, 'row').mockImplementation((async (...a: unknown[]) => {
        if (a[1] === id && !stalled) {
          stalled = true;
          await new Promise((r) => setTimeout(r, 3200)); // longer than the 2.5 s lease
        }
        return origRow(...a);
      }) as never);
      try {
        const p1 = push('dev-stall', [expense(id, 1, 100), expense(other, 1, 5)]).then((r) => r);
        await new Promise((r) => setTimeout(r, 2800));
        const r2 = await push('dev-stall', [expense(id, 2, 999)]); // natural expiry: takes the lease over
        const r1 = await p1;
        expect(r2.status).toBe(200);
        expect(r1.status).toBe(409);
        expect(r1.body.error.details.rule).toBe('SYNC-BUSY');
      } finally {
        spy.mockRestore();
      }
      const c = new Client({ connectionString: TEST_DB });
      await c.connect();
      const row = (await c.query('SELECT amount_minor, client_rev FROM expenses WHERE id = $1', [id])).rows[0];
      const otherRows = (await c.query('SELECT count(*)::int AS n FROM expenses WHERE id = $1', [other])).rows[0].n;
      await c.end();
      expect(Number(row.amount_minor)).toBe(999);
      expect(row.client_rev).toBe(2);
      expect(otherRows).toBe(0); // nothing written by the push that lost the lease
    });
  });

  it('A1 reel : un push cale, son bail expire, un second push le reprend : un 200 et un 409, aucune ecriture ni controle de bail de l ancien proprietaire apres la reprise, un seul mouvement de stock par acte', async () => {
    await withShortLease(async () => {
      const b = await newBatch(token, farmId);
      const changes: Change[] = [];
      const evIds: string[] = [];
      for (let i = 0; i < 100; i++) {
        if (i % 4 === 0) {
          const id = randomUUID();
          evIds.push(id);
          changes.push({ entity: 'health_events', op: 'upsert', id, client_rev: 1, data: { farm_id: farmId, subject_type: 'batch', subject_id: b, event_type: 'traitement', event_date: addDays(today, -(i % 20)), product: 'P', consume_stock: { item_id: 'vaccin_newcastle', quantity: 1 } } });
        } else changes.push(expense(randomUUID(), 1, 1200 + i));
      }
      const service = app.get(SyncService);
      const calls: Array<{ what: string; owner: string; at: number }> = [];
      const origHold = asFn(service.holdLease.bind(service));
      const origOne = asFn(service.one.bind(service));
      const origRow = asFn(service.row.bind(service));
      const holdSpy = jest.spyOn(service, 'holdLease').mockImplementation((async (...a: unknown[]) => {
        await origHold(...a);
        calls.push({ what: 'hold', owner: (a[0] as { owner: string }).owner, at: Date.now() });
      }) as never);
      const oneSpy = jest.spyOn(service, 'one').mockImplementation((async (...a: unknown[]) => {
        calls.push({ what: 'one', owner: (a[3] as { owner: string }).owner, at: Date.now() });
        return origOne(...a);
      }) as never);
      // The first push stalls on its 30th change until the second push has taken its lease over: ordered by
      // events, not by sleeps, so the scenario holds whatever the speed of the machine.
      let rowCalls = 0;
      let markStalled!: () => void;
      const stalled = new Promise<void>((r) => (markStalled = r));
      let release!: () => void;
      const released = new Promise<void>((r) => (release = r));
      const rowSpy = jest.spyOn(service, 'row').mockImplementation((async (...a: unknown[]) => {
        if (++rowCalls === 30) {
          markStalled();
          await released;
        }
        return origRow(...a);
      }) as never);
      const logs: string[] = [];
      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation((m: unknown) => void logs.push(String(m)));
      const errSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation((m: unknown) => void logs.push(String(m)));
      const c = new Client({ connectionString: TEST_DB });
      await c.connect();
      try {
        const lock = async () => (await c.query(`SELECT owner, expires_at < now() AS expired FROM sync_push_locks WHERE device_id = 'dev-real'`)).rows[0] as { owner: string; expired: boolean } | undefined;
        const p1 = push('dev-real', changes).then((r) => r);
        await stalled;
        const owner1 = (await lock())!.owner;
        await until(async () => (await lock())?.expired === true, 'the lease of the stalled push expires by itself (SYNC_LEASE_MS)');
        const p2 = push('dev-real', changes).then((r) => r);
        let takenAt = 0;
        await until(async () => {
          const o = (await lock())?.owner;
          if (o && o !== owner1) takenAt = Date.now();
          return takenAt > 0;
        }, 'the second push takes the lease over');
        release();
        const [r1, r2] = await Promise.all([p1, p2]);
        expect([r1.status, r2.status].sort()).toEqual([200, 409]);
        const loser = r1.status === 409 ? r1 : r2;
        expect(loser.body.error.details.rule).toBe('SYNC-BUSY');
        expect(r1.status === 200 ? r1.body.rejected : r2.body.rejected).toEqual([]);
        expect(calls.filter((x) => x.owner === owner1 && x.at > takenAt)).toEqual([]);
        expect(logs.filter((m) => /23505|unique violation|duplicate key/i.test(m))).toEqual([]);
      } finally {
        release();
        holdSpy.mockRestore();
        oneSpy.mockRestore();
        rowSpy.mockRestore();
        warnSpy.mockRestore();
        errSpy.mockRestore();
      }
      const mv = await c.query('SELECT health_event_id, count(*)::int AS n FROM stock_movements WHERE health_event_id = ANY($1::uuid[]) GROUP BY 1', [evIds]);
      await c.end();
      expect(mv.rows.map((x: { n: number }) => x.n)).toEqual(Array(evIds.length).fill(1));
    });
  });

  it('garde d ecriture perimee : une revision plus ancienne du meme appareil est accusee sans ecrire', async () => {
    const id = randomUUID();
    await push('dev-stale', [expense(id, 2, 999)]).expect(200);
    const r = await push('dev-stale', [expense(id, 1, 100)]).expect(200); // rev 1 never sent before: no receipt
    expect(r.body.rejected).toEqual([]);
    expect(r.body.applied).toHaveLength(1);
    const c = new Client({ connectionString: TEST_DB });
    await c.connect();
    const row = (await c.query('SELECT amount_minor, client_rev FROM expenses WHERE id = $1', [id])).rows[0];
    await c.end();
    expect(Number(row.amount_minor)).toBe(999);
    expect(row.client_rev).toBe(2);
  });
});

describe('RG-SYN-01 curseur de pull : une ecriture encore en cours n est jamais depassee', () => {
  /** A committed expense (through the API): the rows the test writes by SQL, in a transaction or not. */
  async function newExpense(): Promise<string> {
    const id = randomUUID();
    await push('dev-cursor', [expense(id, 1, 100)]).expect(200);
    return id;
  }

  /** The head of the log as the cursor sees it (farms: a handful of rows, one page, so the cursor is the bound itself, not the end of a page). */
  async function head(): Promise<number> {
    const r = await http.get('/v1/sync/pull?since=0&entities=farms').set(auth()).expect(200);
    expect(r.body.has_more).toBe(false);
    return r.body.server_version as number;
  }

  it('transaction A ouverte (version prise, non validee), ecriture B validee apres avec une version plus haute : le pull pendant A ne passe pas A, et apres le commit de A la ligne de A arrive', async () => {
    const fa = await newExpense(); // written by A
    const fb = await newExpense(); // written by B
    const since = await head();
    const a = new Client({ connectionString: TEST_DB });
    const b = new Client({ connectionString: TEST_DB });
    await a.connect();
    await b.connect();
    try {
      await a.query('BEGIN');
      await a.query(`UPDATE expenses SET description = 'ecrit par A' WHERE id = $1`, [fa]); // takes version vA, not committed
      await b.query(`UPDATE expenses SET description = 'ecrit par B' WHERE id = $1`, [fb]); // autocommit, version vB > vA
      const first = await http.get(`/v1/sync/pull?since=${since}&entities=expenses`).set(auth()).expect(200);
      const ids1 = first.body.changes.map((c: { id: string }) => c.id);
      // B committed with a version above A's: it waits for A (the cursor may not pass A), nothing is lost and nothing is skipped
      expect(ids1).not.toContain(fa);
      expect(ids1).not.toContain(fb);
      const vA = Number((await a.query(`SELECT sync_version FROM expenses WHERE id = $1`, [fa])).rows[0].sync_version);
      // the cursor stays strictly below the version held by A (before the fix: the last version handed out, above it)
      expect(first.body.server_version).toBeLessThan(vA);
      await a.query('COMMIT');
      const second = await http.get(`/v1/sync/pull?since=${first.body.server_version}&entities=expenses`).set(auth()).expect(200);
      const rowA = second.body.changes.find((c: { id: string }) => c.id === fa);
      expect(rowA).toBeDefined();
      expect(rowA.data.description).toBe('ecrit par A');
      expect(second.body.changes.map((c: { id: string }) => c.id)).toContain(fb);
      expect(second.body.server_version).toBeGreaterThanOrEqual(vA);
    } finally {
      await a.query('ROLLBACK').catch(() => undefined);
      await a.end();
      await b.end();
    }
  });

  it('transaction annulee (ROLLBACK) : le curseur n est pas bloque ; plusieurs ecritures dans la meme transaction : un seul verrou, le curseur passe quand elle se termine', async () => {
    const f1 = await newExpense();
    const f2 = await newExpense();
    const since = await head();
    const a = new Client({ connectionString: TEST_DB });
    await a.connect();
    try {
      await a.query('BEGIN');
      await a.query(`UPDATE expenses SET description = 'x1' WHERE id = $1`, [f1]);
      await a.query(`UPDATE expenses SET description = 'x2' WHERE id = $1`, [f2]);
      const locks = (await a.query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND mode = 'ShareLock' AND pid = pg_backend_pid()`)).rows[0].n;
      expect(locks).toBe(1); // one lock per transaction, never per row
      const during = await http.get(`/v1/sync/pull?since=${since}&entities=expenses`).set(auth()).expect(200);
      expect(during.body.changes).toEqual([]);
      expect(during.body.server_version).toBe(since); // nothing advances while it is in flight
      await a.query('ROLLBACK');
      const after = await http.get(`/v1/sync/pull?since=${since}&entities=expenses`).set(auth()).expect(200);
      expect(after.body.changes).toEqual([]);
      expect(after.body.server_version).toBeGreaterThan(since); // the cursor is free again
    } finally {
      await a.end();
    }
  });
});

describe('migration 013 : robustesse du curseur (annulation, fenetre, savepoint, charge, autre base)', () => {
  const connect = async (extra: Record<string, unknown> = {}): Promise<Client> => {
    const c = new Client({ connectionString: TEST_DB, ...extra });
    await c.connect();
    return c;
  };
  const lastValue = async (c: Client): Promise<number> => Number((await c.query(`SELECT CASE WHEN is_called THEN last_value ELSE 0 END AS v FROM sync_version_seq`)).rows[0].v);
  const safe = async (c: Client): Promise<number> => Number((await c.query(`SELECT rf_sync_safe_cursor() AS v`)).rows[0].v);
  const ownAdvisory = async (c: Client, pid: number): Promise<number> =>
    (await c.query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND pid = $1`, [pid])).rows[0].n;
  const pidOf = async (c: Client): Promise<number> => (await c.query('SELECT pg_backend_pid() AS p')).rows[0].p;
  async function newExpense(): Promise<string> {
    const id = randomUUID();
    await push('dev-robust', [expense(id, 1, 100)]).expect(200);
    return id;
  }
  const insertExpense = (c: Client, id: string) =>
    c.query(`INSERT INTO expenses (id, farm_id, category, amount_minor, currency, expense_date) VALUES ($1, $2, 'aliment', 1, 'XAF', $3)`, [id, farmId, today]);

  for (const how of ['statement_timeout', 'pg_cancel_backend'] as const) {
    it(`B1 annulation (${how}) pendant la premiere ecriture d une transaction : aucun verrou ne reste, une autre session ecrit et tire normalement`, async () => {
      const e = await newExpense();
      const x = await connect();
      const y = await connect(how === 'statement_timeout' ? { statement_timeout: 600 } : {});
      const z = await connect({ lock_timeout: 2000 });
      const ypid = await pidOf(y);
      try {
        // X holds the exclusive lock on the key the trigger of Y is about to take (the last version handed out): Y waits inside its first write.
        await x.query('BEGIN');
        await x.query(`SELECT pg_advisory_xact_lock($1)`, [await lastValue(x)]);
        const blocked = y.query(`UPDATE expenses SET description = 'annule' WHERE id = $1`, [e]).then(
          () => 'ok',
          (err: { code?: string }) => err.code,
        );
        for (let i = 0; i < 200; i++) {
          const waiting = (await z.query(`SELECT count(*)::int AS n FROM pg_locks WHERE pid = $1 AND NOT granted`, [ypid])).rows[0].n;
          if (waiting) break;
          await new Promise((r) => setTimeout(r, 10));
        }
        if (how === 'pg_cancel_backend') await z.query('SELECT pg_cancel_backend($1)', [ypid]);
        expect(await blocked).toBe('57014');
        expect(await ownAdvisory(z, ypid)).toBe(0); // nothing survives the cancelled statement (no session lock)
        await x.query('ROLLBACK');
        const t0 = Date.now();
        await z.query(`UPDATE expenses SET description = 'ecrit apres annulation' WHERE id = $1`, [e]);
        const r = await http.get('/v1/sync/pull?since=0&entities=farms').set(auth()).expect(200);
        expect(Date.now() - t0).toBeLessThan(2000);
        expect(r.body.server_version).toBe(await lastValue(z));
        expect(await safe(z)).toBe(await lastValue(z));
      } finally {
        await x.query('ROLLBACK').catch(() => undefined);
        await Promise.all([x.end(), y.end(), z.end()]);
      }
    });
  }

  it('fenetre verrou -> nextval : une transaction qui a pris son verrou mais pas encore sa version retient deja le curseur ; une ecriture validee entre les deux attend', async () => {
    const s = await connect();
    const b = await connect();
    try {
      await s.query('BEGIN');
      const k = await lastValue(s);
      await s.query(`SELECT pg_advisory_xact_lock_shared($1)`, [k]); // what the trigger does first
      const f = await newExpense(); // another writer takes its version v > k and commits
      expect(await safe(b)).toBeLessThanOrEqual(k);
      const during = await http.get(`/v1/sync/pull?since=${k}&entities=expenses`).set(auth()).expect(200);
      expect(during.body.changes.map((c: { id: string }) => c.id)).not.toContain(f);
      expect(during.body.server_version).toBeLessThanOrEqual(k);
      await s.query(`SELECT nextval('sync_version_seq')`); // the version of S, above k
      await s.query('COMMIT');
      const after = await http.get(`/v1/sync/pull?since=${during.body.server_version}&entities=expenses`).set(auth()).expect(200);
      expect(after.body.changes.map((c: { id: string }) => c.id)).toContain(f);
    } finally {
      await s.query('ROLLBACK').catch(() => undefined);
      await Promise.all([s.end(), b.end()]);
    }
  });

  it('savepoint : ROLLBACK TO rend le verrou et l indicateur de la transaction (le curseur n est plus retenu), la reecriture reprend un verrou', async () => {
    const e = await newExpense();
    const s = await connect();
    const o = await connect();
    const spid = await pidOf(s);
    try {
      await s.query('BEGIN');
      await s.query('SAVEPOINT a');
      await s.query(`UPDATE expenses SET description = 'sp1' WHERE id = $1`, [e]);
      expect(await ownAdvisory(o, spid)).toBe(1);
      expect(await safe(o)).toBeLessThan(await lastValue(o));
      await s.query('ROLLBACK TO a');
      expect(await ownAdvisory(o, spid)).toBe(0);
      expect((await s.query(`SELECT coalesce(current_setting('rf.sync_locked', true), '') AS g`)).rows[0].g).not.toBe('on');
      expect(await safe(o)).toBe(await lastValue(o)); // nothing in flight any more
      await s.query(`UPDATE expenses SET description = 'sp2' WHERE id = $1`, [e]);
      expect(await ownAdvisory(o, spid)).toBe(1);
      expect(await safe(o)).toBeLessThan(await lastValue(o));
      await s.query('COMMIT');
      expect(await ownAdvisory(o, spid)).toBe(0);
      expect(await safe(o)).toBe(await lastValue(o));
    } finally {
      await s.query('ROLLBACK').catch(() => undefined);
      await Promise.all([s.end(), o.end()]);
    }
  });

  it('M1 un verrou consultatif partage tenu dans une AUTRE base de l instance ne retient pas le curseur', async () => {
    await newExpense();
    const url = new URL(TEST_DB);
    url.pathname = '/postgres';
    const other = new Client({ connectionString: url.toString() });
    await other.connect();
    const me = await connect();
    try {
      await other.query('BEGIN');
      await other.query('SELECT pg_advisory_xact_lock_shared(1)'); // same shape as a version lock, key far below every version
      const last = await lastValue(me);
      expect(last).toBeGreaterThan(1);
      expect(await safe(me)).toBe(last);
      const r = await http.get('/v1/sync/pull?since=0&entities=farms').set(auth()).expect(200);
      expect(r.body.server_version).toBe(last);
    } finally {
      await other.query('ROLLBACK').catch(() => undefined);
      await Promise.all([other.end(), me.end()]);
    }
  });

  it('m4 charge : 5 ecrivains concurrents (delais aleatoires, 20 % de ROLLBACK) et un puller en boucle : l union des pulls est exactement l ensemble des lignes validees', async () => {
    const start = (await http.get('/v1/sync/pull?since=0&entities=farms').set(auth()).expect(200)).body.server_version as number;
    const committed = new Set<string>();
    const rolledBack = new Set<string>();
    const delivered = new Set<string>();
    let running = 5;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const writer = async (): Promise<void> => {
      const c = await connect();
      try {
        for (let i = 0; i < 12; i++) {
          const ids = Array.from({ length: 1 + Math.floor(Math.random() * 3) }, () => randomUUID());
          await c.query('BEGIN');
          for (const id of ids) {
            await insertExpense(c, id);
            await sleep(Math.random() * 8);
          }
          await sleep(Math.random() * 15);
          if (Math.random() < 0.2) {
            await c.query('ROLLBACK');
            ids.forEach((id) => rolledBack.add(id));
          } else {
            await c.query('COMMIT');
            ids.forEach((id) => committed.add(id));
          }
        }
      } finally {
        await c.end();
        running--;
      }
    };
    let cursorNow = start;
    const pullOnce = async (): Promise<boolean> => {
      const r = await http.get(`/v1/sync/pull?since=${cursorNow}&entities=expenses&limit=100`).set(auth()).expect(200);
      for (const ch of r.body.changes as Array<{ id: string }>) delivered.add(ch.id);
      cursorNow = r.body.server_version;
      return r.body.has_more as boolean;
    };
    const writers = Array.from({ length: 5 }, () => writer());
    while (running > 0) {
      while (await pullOnce()) {
        /* next page */
      }
      await sleep(3);
    }
    await Promise.all(writers);
    while (await pullOnce()) {
      /* drain */
    }
    await pullOnce();
    expect([...committed].filter((id) => !delivered.has(id))).toEqual([]); // nothing skipped
    expect([...rolledBack].filter((id) => delivered.has(id))).toEqual([]); // nothing rolled back is delivered
    expect(committed.size).toBeGreaterThan(20);
  }, 120_000);
});
