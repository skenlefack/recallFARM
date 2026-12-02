/**
 * Contract of GET and PUT /v1/farms/{id}/settings (Q-PAR-WF-06 point 3, ADR-015, RG-PAR-01) against apps/api/openapi.json,
 * both ways (openapi-contract.ts): FarmSettingsView (with `rejected`) and the 422 FarmSettingsErrorView (details.rejected).
 * Written by the architect BEFORE the code: the cases of the route (objet_inconnu, valeur_non_objet, expression,
 * trop_volumineux) and the `rejected` field in reading are red until farms.service.ts implements them.
 * Runs against TEST_DATABASE_URL (schema reset + migrations, sans seed).
 */
import { randomUUID } from 'crypto';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { check, OPENAPI, response } from './openapi-contract';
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

const PATH = '/v1/farms/{id}/settings';
const GET_200 = () => response(PATH, 'get', '200');
const PUT_200 = () => response(PATH, 'put', '200');
const PUT_422 = () => response(PATH, 'put', '422');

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

let phoneSeq = 0;
async function ownerWithFarm(speculation: string): Promise<{ h: Record<string, string>; farmId: string }> {
  const phone = `+2376900730${String(++phoneSeq).padStart(2, '0')}`;
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  const h = { authorization: `Bearer ${r2.body.access_token}` };
  const farmId = randomUUID();
  await http.post('/v1/farms').set(h).send({ id: farmId, name: 'Ferme', speculations: [speculation], country: 'CM' }).expect(201);
  return { h, farmId };
}

/** PUT that must be refused: 422 conforming to the contract, nothing stored; returns details.rejected. */
async function refused(h: Record<string, string>, farmId: string, overrides: unknown): Promise<Array<Record<string, unknown>>> {
  const r = await http.put(`/v1/farms/${farmId}/settings`).set(h).send({ overrides });
  expect(r.status).toBe(422);
  expect(check(r.body, PUT_422())).toEqual([]);
  expect(r.body.error.code).toBe('BUSINESS_RULE');
  expect(r.body.error.details.rule).toBe('RG-PAR-01');
  expect(await sql(`SELECT 1 FROM farm_settings WHERE farm_id = $1 AND overrides <> '{}'::jsonb`, [farmId])).toEqual([]);
  return r.body.error.details.rejected;
}

const events = (farmId: string) =>
  sql(`SELECT object_ref, property, policy, by_pack FROM param_override_events WHERE farm_id = $1 ORDER BY object_ref, property`, [farmId]);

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

describe('contrat openapi.json : /v1/farms/{id}/settings (Q-PAR-WF-06 point 3)', () => {
  it('documents FarmSettingsView (rejected required) for GET and PUT 200, FarmSettingsErrorView for PUT 422, uuid id', () => {
    expect(GET_200()).toEqual({ $ref: '#/components/schemas/FarmSettingsView' });
    expect(PUT_200()).toEqual({ $ref: '#/components/schemas/FarmSettingsView' });
    expect(PUT_422()).toEqual({ $ref: '#/components/schemas/FarmSettingsErrorView' });
    const view = OPENAPI.components.schemas.FarmSettingsView;
    expect(view.required).toEqual(expect.arrayContaining(['farm_id', 'overrides', 'targets', 'dashboard_kpis', 'oncall_default', 'rejected']));
    const reason = OPENAPI.components.schemas.FarmSettingRejectionView.properties!.reason;
    expect(reason.enum).toEqual(['verrouillee', 'bornee', 'ajout_seulement', 'objet_inconnu', 'valeur_non_objet', 'expression', 'trop_volumineux', 'element_invalide']);
    const details = OPENAPI.components.schemas.FarmSettingsRejectedDetailsView;
    expect(details.required).toEqual(['rule', 'rejected']);
    for (const m of ['get', 'put']) {
      const params = (OPENAPI.paths[PATH][m] as unknown as { parameters: Array<{ name: string; schema: { format?: string } }> }).parameters;
      expect(params.find((p) => p.name === 'id')?.schema.format).toBe('uuid');
    }
  });
});

describe('GET /v1/farms/{id}/settings : champ rejected (reglages enregistres que la pile en vigueur rejette)', () => {
  it('farm without settings: 200 conforming, rejected = []', async () => {
    const { h, farmId } = await ownerWithFarm('chien');
    const r = await http.get(`/v1/farms/${farmId}/settings`).set(h).expect(200);
    expect(check(r.body, GET_200())).toEqual([]);
    expect(r.body.rejected).toEqual([]);
  });

  it('stored settings rejected by the stack are returned unchanged (never rewritten) and listed in rejected', async () => {
    const { h, farmId } = await ownerWithFarm('chien');
    const stored = { 'vaccination_protocol:chien_cm': { override: { recurring: { policy: 'libre' } } } };
    await sql(`INSERT INTO farm_settings (farm_id, overrides) VALUES ($1, $2::jsonb)`, [farmId, JSON.stringify(stored)]);
    const r = await http.get(`/v1/farms/${farmId}/settings`).set(h).expect(200);
    expect(check(r.body, GET_200())).toEqual([]);
    expect(r.body.overrides).toEqual(stored);
    expect(r.body.rejected).toEqual([{ kind: 'vaccination_protocol', code: 'chien_cm', property: 'override', by_pack: 'ferme', reason: 'verrouillee' }]);
  });

  it('a stored key absent from the stack is visible (objet_inconnu) instead of ignored silently', async () => {
    const { h, farmId } = await ownerWithFarm('chien');
    const stored = { 'vaccination_protocol:inexistant': { mandatory: false } };
    await sql(`INSERT INTO farm_settings (farm_id, overrides) VALUES ($1, $2::jsonb)`, [farmId, JSON.stringify(stored)]);
    const r = await http.get(`/v1/farms/${farmId}/settings`).set(h).expect(200);
    expect(check(r.body, GET_200())).toEqual([]);
    expect(r.body.overrides).toEqual(stored);
    expect(r.body.rejected).toEqual([{ kind: 'vaccination_protocol', code: 'inexistant', property: null, by_pack: 'ferme', reason: 'objet_inconnu' }]);
  });
});

describe('PUT /v1/farms/{id}/settings : 422 RG-PAR-01 avec details.rejected (ADR-015)', () => {
  it('override posed by a farm (engine): verrouillee on property override', async () => {
    const { h, farmId } = await ownerWithFarm('chien');
    const rejected = await refused(h, farmId, { 'vaccination_protocol:chien_cm': { override: { recurring: { policy: 'libre' } }, recurring: null } });
    expect(rejected).toContainEqual({ kind: 'vaccination_protocol', code: 'chien_cm', property: 'override', by_pack: 'ferme', reason: 'verrouillee' });
  });

  it('key absent from the stack of the farm: objet_inconnu, property null, journaled with object_ref = key and property ""', async () => {
    const { h, farmId } = await ownerWithFarm('chien');
    const rejected = await refused(h, farmId, { 'vaccination_protocol:inexistant': { mandatory: false }, sanspoint: {} });
    expect(rejected).toEqual(
      expect.arrayContaining([
        { kind: 'vaccination_protocol', code: 'inexistant', property: null, by_pack: 'ferme', reason: 'objet_inconnu' },
        { kind: 'sanspoint', code: '', property: null, by_pack: 'ferme', reason: 'objet_inconnu' },
      ]),
    );
    expect(rejected).toHaveLength(2);
    expect(await events(farmId)).toEqual([
      { object_ref: 'sanspoint', property: '', policy: 'objet_inconnu', by_pack: 'ferme' },
      { object_ref: 'vaccination_protocol:inexistant', property: '', policy: 'objet_inconnu', by_pack: 'ferme' },
    ]);
  });

  it('value that is not an object (number, text, list, null): valeur_non_objet', async () => {
    const { h, farmId } = await ownerWithFarm('chien');
    for (const v of [5, 'x', [], null]) {
      const rejected = await refused(h, farmId, { 'vaccination_protocol:chien_cm': v });
      expect(rejected).toEqual([{ kind: 'vaccination_protocol', code: 'chien_cm', property: null, by_pack: 'ferme', reason: 'valeur_non_objet' }]);
    }
  });

  it('expression property at any depth, whatever the policy: expression, path of the key', async () => {
    const { h, farmId } = await ownerWithFarm('chien');
    expect(await refused(h, farmId, { 'kpi:statut_rage': { expr: "'a_jour'" } })).toEqual([
      { kind: 'kpi', code: 'statut_rage', property: 'expr', by_pack: 'ferme', reason: 'expression' },
    ]);
    expect(await refused(h, farmId, { 'workflow:boarding_admission': { guard: { admis: 'true' } } })).toEqual([
      { kind: 'workflow', code: 'boarding_admission', property: 'guard', by_pack: 'ferme', reason: 'expression' },
    ]);
    const { h: hv, farmId: volaille } = await ownerWithFarm('volaille');
    expect(await refused(hv, volaille, { 'alert_rule:mortalite_journaliere': { when: 'false' } })).toEqual([
      { kind: 'alert_rule', code: 'mortalite_journaliere', property: 'when', by_pack: 'ferme', reason: 'expression' },
    ]);
  });

  it('overrides serialised above 32768 bytes: trop_volumineux alone (kind, code, property null), journaled as "overrides"', async () => {
    const { h, farmId } = await ownerWithFarm('chien');
    const big = { 'vaccination_protocol:chien_cm': { steps: [{ code: 'rage_m3', note: 'x'.repeat(33000) }] }, 'vaccination_protocol:inexistant': {} };
    expect(await refused(h, farmId, big)).toEqual([{ kind: null, code: null, property: null, by_pack: 'ferme', reason: 'trop_volumineux' }]);
    expect(await events(farmId)).toEqual([{ object_ref: 'overrides', property: '', policy: 'trop_volumineux', by_pack: 'ferme' }]);
  });

  it('element added by the farm that the reminder engine would ignore: element_invalide, one rejection per issue in the order of protocolIssues, nothing stored', async () => {
    const { h, farmId } = await ownerWithFarm('chien');
    const rejected = await refused(h, farmId, { 'vaccination_protocol:chien_cm': { steps: [{ code: 's9', route: 'orale' }] } });
    expect(rejected).toEqual([
      { kind: 'vaccination_protocol', code: 'chien_cm', property: 'steps.s9.offset_days', by_pack: 'ferme', reason: 'element_invalide' },
      { kind: 'vaccination_protocol', code: 'chien_cm', property: 'steps.s9.disease', by_pack: 'ferme', reason: 'element_invalide' },
    ]);
    expect(await events(farmId)).toEqual([
      { object_ref: 'vaccination_protocol:chien_cm', property: 'steps.s9.disease', policy: 'element_invalide', by_pack: 'ferme' },
      { object_ref: 'vaccination_protocol:chien_cm', property: 'steps.s9.offset_days', policy: 'element_invalide', by_pack: 'ferme' },
    ]);
    const got = await http.get(`/v1/farms/${farmId}/settings`).set(h).expect(200);
    expect(check(got.body, GET_200())).toEqual([]);
    expect(got.body.overrides).toEqual({});
    expect(got.body.rejected).toEqual([]);
  });

  it('accepted setting: 200 conforming to FarmSettingsView, rejected = [], same shape as GET', async () => {
    const { h, farmId } = await ownerWithFarm('chien');
    const ok = { 'vaccination_protocol:chien_cm': { steps: [{ code: 'rage_m3', route: 'orale' }] } };
    const r = await http.put(`/v1/farms/${farmId}/settings`).set(h).send({ overrides: ok }).expect(200);
    expect(check(r.body, PUT_200())).toEqual([]);
    expect(r.body.rejected).toEqual([]);
    expect(r.body.overrides).toEqual(ok);
  });

  it('body not valid (overrides not an object): 422 VALIDATION_ERROR conforming to the same schema', async () => {
    const { h, farmId } = await ownerWithFarm('chien');
    const r = await http.put(`/v1/farms/${farmId}/settings`).set(h).send({ overrides: 'x' });
    expect(r.status).toBe(422);
    expect(check(r.body, PUT_422())).toEqual([]);
    expect(r.body.error.code).toBe('VALIDATION_ERROR');
  });
});
