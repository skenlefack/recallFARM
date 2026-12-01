/**
 * Reglages de ferme d'une forme qui contournerait les politiques pointees (Q-PAR-WF-05 f, RG-PAR-01, ENGINES.md §1) :
 * PUT /v1/farms/{id}/settings resout la pile de la ferme avec les surcharges et refuse (422) toute surcharge rejetee.
 * Runs against TEST_DATABASE_URL (schema reset + migrations, sans seed).
 */
import { randomUUID } from 'crypto';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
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
  THROTTLE_LIMIT: '100000',
  PACKS_DIR: resolve(__dirname, '../../../packages/params/packs'),
  KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
  EXPORTS_DIR: mkdtempSync(join(tmpdir(), 'rf-exports-')),
});
delete process.env.REDIS_URL;

/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../src/config');
const { runMigrations } = require('../src/database/data-source');
const { createApp, prepareRuntime } = require('../src/bootstrap');
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;

async function sql(query: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  try {
    return (await c.query(query, params)).rows;
  } finally {
    await c.end();
  }
}

async function ownerWithFarm(phone: string, speculation: string): Promise<{ h: Record<string, string>; farmId: string }> {
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  const h = { authorization: `Bearer ${r2.body.access_token}` };
  const farmId = randomUUID();
  await http.post('/v1/farms').set(h).send({ id: farmId, name: 'Ferme', speculations: [speculation], country: 'CM' }).expect(201);
  return { h, farmId };
}

beforeAll(async () => {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query(RESET_SQL);
  await c.end();
  await runMigrations(TEST_DB);
  reloadConfig();
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app.init();
  await prepareRuntime(app);
  http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
});

afterAll(async () => {
  await new Promise((r) => setTimeout(r, 300));
  await app?.close();
});

describe('PUT /v1/farms/{id}/settings : forme d un objet gouverne (Q-PAR-WF-05 f, RG-PAR-01)', () => {
  it('refuses {"recurring": null} and {"recurring": 400} on the rabies protocol (422), nothing stored, attempt journaled', async () => {
    const { h, farmId } = await ownerWithFarm('+237690071001', 'chien');
    for (const recurring of [null, 400]) {
      const r = await http.put(`/v1/farms/${farmId}/settings`).set(h).send({ overrides: { 'vaccination_protocol:chien_cm': { recurring } } });
      expect(r.status).toBe(422);
      expect(JSON.stringify(r.body)).toContain('RG-PAR-01');
      expect(JSON.stringify(r.body)).toContain('"property":"recurring"');
    }
    expect((await http.get(`/v1/farms/${farmId}/settings`).set(h).expect(200)).body.overrides).toEqual({});
    const events = await sql(`SELECT object_ref, property, policy, by_pack FROM param_override_events WHERE farm_id = $1 ORDER BY at`, [farmId]);
    expect(events).toEqual([
      { object_ref: 'vaccination_protocol:chien_cm', property: 'recurring', policy: 'verrouillee', by_pack: 'ferme' },
      { object_ref: 'vaccination_protocol:chien_cm', property: 'recurring', policy: 'verrouillee', by_pack: 'ferme' },
    ]);
  });

  it('refuses {"params": 5} on the mortality alert (bounded threshold), accepts a threshold within the bounds', async () => {
    const { h, farmId } = await ownerWithFarm('+237690071002', 'volaille');
    const bad = await http.put(`/v1/farms/${farmId}/settings`).set(h).send({ overrides: { 'alert_rule:mortalite_journaliere': { params: 5 } } });
    expect(bad.status).toBe(422);
    expect(JSON.stringify(bad.body)).toContain('"property":"params"');
    expect(await sql(`SELECT object_ref, property, policy, by_pack FROM param_override_events WHERE farm_id = $1`, [farmId])).toEqual([
      { object_ref: 'alert_rule:mortalite_journaliere', property: 'params', policy: 'verrouillee', by_pack: 'ferme' },
    ]);
    const ok = { 'alert_rule:mortalite_journaliere': { params: { seuil_mortalite_jour_pct: 2 } } };
    await http.put(`/v1/farms/${farmId}/settings`).set(h).send({ overrides: ok }).expect(200);
    expect((await http.get(`/v1/farms/${farmId}/settings`).set(h).expect(200)).body.overrides).toEqual(ok);
  });

  it('refuses a farm `override` (four bypasses of the review, B1): 422, nothing stored, the rabies reminder and the bound stay', async () => {
    const { h: hc, farmId: chien } = await ownerWithFarm('+237690071003', 'chien');
    const { h: hv, farmId: volaille } = await ownerWithFarm('+237690071004', 'volaille');
    const libre = { policy: 'libre' };
    const variants: Array<[Record<string, string>, string, string, Record<string, unknown>]> = [
      [hc, chien, 'vaccination_protocol:chien_cm', { override: { recurring: libre }, recurring: null }],
      [hc, chien, 'vaccination_protocol:chien_cm', { override: { recurring: libre }, recurring: { every_days: 9999 } }],
      [hv, volaille, 'alert_rule:mortalite_journaliere', { override: { params: libre }, params: 5 }],
      [hv, volaille, 'alert_rule:mortalite_journaliere', { override: { 'params.seuil_mortalite_jour_pct': libre }, params: { seuil_mortalite_jour_pct: 999 } }],
    ];
    for (const [h, farmId, ref, partial] of variants) {
      const r = await http.put(`/v1/farms/${farmId}/settings`).set(h).send({ overrides: { [ref]: partial } });
      expect(r.status).toBe(422);
      expect(JSON.stringify(r.body)).toContain('"property":"override"');
    }
    for (const [h, farmId] of [[hc, chien], [hv, volaille]] as const) {
      expect((await http.get(`/v1/farms/${farmId}/settings`).set(h).expect(200)).body.overrides).toEqual({});
    }
    const overrides = await sql(`SELECT count(*)::int AS n FROM param_override_events WHERE farm_id = ANY($1) AND property = 'override'`, [[chien, volaille]]);
    expect(overrides).toEqual([{ n: 4 }]);
  });

  it('accepts a legitimate setting on the rabies protocol (route of an existing step): 200, stored', async () => {
    const { h, farmId } = await ownerWithFarm('+237690071005', 'chien');
    const ok = { 'vaccination_protocol:chien_cm': { steps: [{ code: 'rage_m3', route: 'orale' }] } };
    await http.put(`/v1/farms/${farmId}/settings`).set(h).send({ overrides: ok }).expect(200);
    expect((await http.get(`/v1/farms/${farmId}/settings`).set(h).expect(200)).body.overrides).toEqual(ok);
    expect(await sql(`SELECT 1 FROM param_override_events WHERE farm_id = $1`, [farmId])).toEqual([]);
  });
});

describe('audit des reglages de ferme enregistres (Q-PAR-WF-06 points 1-3, revue (f) M3/n1) : vrai moteur, lecture seule', () => {
  it('replays stackFor + the route function on the stored rows: forms now refused are listed, legitimate ones are not', async () => {
    /* eslint-disable @typescript-eslint/no-var-requires */
    const { auditFarmSettings } = require('../src/params/farm-settings-audit');
    const { ParamsService } = require('../src/params/params.service');
    const { loadPacksFromDir } = require('../src/params/engine/packs-loader');
    /* eslint-enable @typescript-eslint/no-var-requires */
    const { farmId: ok } = await ownerWithFarm('+237690071101', 'chien');
    const { farmId: bad } = await ownerWithFarm('+237690071102', 'chien');
    const { farmId: poule } = await ownerWithFarm('+237690071103', 'volaille');
    // Rows written before the new stack (the route refuses them now): inserted directly, as an older version stored them.
    const store = (farmId: string, overrides: unknown) =>
      sql(`INSERT INTO farm_settings (farm_id, overrides) VALUES ($1, $2::jsonb) ON CONFLICT (farm_id) DO UPDATE SET overrides = EXCLUDED.overrides`, [farmId, JSON.stringify(overrides)]);
    await store(ok, { 'vaccination_protocol:chien_cm': { steps: [{ code: 'rage_m3', route: 'orale' }] } });
    await store(bad, { 'vaccination_protocol:chien_cm': { override: { recurring: { policy: 'libre' } }, recurring: { after_step: 'x' } }, 'disease:inconnue': {} });
    await store(poule, { 'alert_rule:mortalite_journaliere': { params: { seuil_mortalite_jour_pct: 2 }, severity: 'info' } });
    const farms = await sql(
      `SELECT f.id, f.country, f.speculations, f.organisation_id, s.overrides FROM farm_settings s JOIN farms f ON f.id = s.farm_id WHERE f.id = ANY($1) ORDER BY f.id`,
      [[ok, bad, poule]],
    );
    const params = app.get(ParamsService);
    const before = (await sql(`SELECT count(*)::int AS n FROM farm_settings`))[0].n;
    const rows = await auditFarmSettings(farms, async (farm: unknown) => (await params.stackFor(farm)).map((p: { doc: unknown }) => p.doc), loadPacksFromDir());
    const sorted = rows.filter((r: { farm_id: string }) => r.farm_id !== ok);
    expect(sorted).toEqual(
      expect.arrayContaining([
        { farm_id: bad, object: 'disease:inconnue', property: null, reason: 'objet_inconnu' },
        { farm_id: poule, object: 'alert_rule:mortalite_journaliere', property: 'severity', reason: 'verrouillee' },
      ]),
    );
    expect(rows.filter((r: { farm_id: string }) => r.farm_id === ok)).toEqual([]);
    expect(rows).toHaveLength(2);
    // Without the unknown key, the engine lists the farm override and the locked recurrence (B1, M1).
    await store(bad, { 'vaccination_protocol:chien_cm': { override: { recurring: { policy: 'libre' } }, recurring: { after_step: 'x' } } });
    const again = await auditFarmSettings(
      await sql(`SELECT f.id, f.country, f.speculations, f.organisation_id, s.overrides FROM farm_settings s JOIN farms f ON f.id = s.farm_id WHERE f.id = $1`, [bad]),
      async (farm: unknown) => (await params.stackFor(farm)).map((p: { doc: unknown }) => p.doc),
    );
    expect(again).toEqual([
      { farm_id: bad, object: 'vaccination_protocol:chien_cm', property: 'override', reason: 'verrouillee' },
      { farm_id: bad, object: 'vaccination_protocol:chien_cm', property: 'recurring', reason: 'verrouillee' },
    ]);
    // Read only: nothing written by the audit.
    expect((await sql(`SELECT count(*)::int AS n FROM farm_settings`))[0].n).toBe(before);
  });
});
