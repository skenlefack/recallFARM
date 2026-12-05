/**
 * EF-ABO-01, RG-PAR-04, ADR-017 D1/D5 (B-03): lifecycle of the payment aggregators through the real API: creation from a template,
 * drafts, submission (secrets, connexion test on the fingerprint, integrity), four eyes, activation with generation, rollback,
 * suspension, journal without any secret value, rights. Runs against TEST_DATABASE_URL (two roles when TEST_APP_DATABASE_URL is set).
 *
 * The integrity key is the sealed box of S-01, not available on this branch: the test binds an HMAC port of its own to the service.
 */
import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { check, OPENAPI } from './openapi-contract';
import { RESET_SQL, appUrl } from './db-harness';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
// A recognisable string placed in the stored envelope (as the sealed value would be): it must never come back in any answer or journal line.
const SECRET_VALUE = 'zz-secret-value-never-in-a-journal-0123456789';
const TEMPLATES = mkdtempSync(join(tmpdir(), 'rf-templates-'));
writeFileSync(
  join(TEMPLATES, 'demo.json'),
  JSON.stringify({
    template: { code: 'demo', version: '1.0.0', label: 'Demo', hosts: ['agg.example'], default_code: 'demo', modes: ['integration', 'production'] },
    fields: [{ name: 'country', kind: 'param', label: 'Pays', required: false }, { name: 'api_key', kind: 'secret', label: 'Cle', required: true }],
    secret_paths: ['payment.initiate.headers.x-key', 'inbound_auth.value'],
    // A descriptor the real validator (I-06) accepts: webhook and result paths are required by the schema.
    descriptor: {
      base_url: 'https://agg.example/api',
      inbound_auth: { type: 'header', name: 'x-agg-key', value: '${secret:api_key}' },
      payment: {
        methods: { orange_money: {}, mtn_momo: {} },
        initiate: { url: '/pay', headers: { 'x-key': '${secret:api_key}' }, body: { amount: '{{amount_minor}}', ref: '{{reference}}' }, result: { ref: 'data.id' }, outcome: { path: 'code', http: { '400': 'refus_sur', '5xx': 'inconnu' }, rules: [{ match: { equals: 'OK' }, class: 'accepte' }], default: 'inconnu' } },
        webhook: { status: 'status', payment_id: 'reference', ref: 'id', status_map: { OK: 'confirme', KO: 'echoue' }, amount_minor: 'amount' },
      },
    },
  }),
);

Object.assign(process.env, {
  NODE_ENV: 'test',
  TZ: 'Africa/Douala',
  DATABASE_URL: TEST_DB,
  OTP_DEV_ECHO: 'true',
  SCHEDULER_ENABLED: 'false',
  THROTTLE_LIMIT: '100000',
  PAYMENT_WEBHOOK_SECRET: 'e2e-webhook-secret',
  PAYMENT_TEMPLATES_DIR: TEMPLATES,
  PAYMENT_ALLOWED_HOSTS: 'agg.example',
  PUBLIC_API_URL: 'https://farm.example',
  KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
  EXPORTS_DIR: mkdtempSync(join(tmpdir(), 'rf-exports-')),
});
delete process.env.REDIS_URL;

/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../src/config');
const { runMigrations } = require('../src/database/data-source');
const { createApp } = require('../src/bootstrap');
const { runSeed } = require('../src/seed/seed');
const { AggregatorService } = require('../src/billing/aggregators/aggregator.service');
const { versionIntegrityPayload: integrityPayload, canonicalJson } = require('../src/billing/aggregators/aggregator.types');
/* eslint-enable @typescript-eslint/no-var-requires */

/** HMAC port standing for the sealed box (S-01): two keys so that a key id can be checked. */
const KEYS: Record<string, string> = { k1: 'test-integrity-key-1' };
const activeKid = 'k1';
const mac = (kid: string, payload: unknown) => createHmac('sha256', KEYS[kid]).update(canonicalJson(payload)).digest('hex');
const fakeIntegrity = {
  sign: (payload: unknown) => ({ integrity: mac(activeKid, payload), integrity_kid: activeKid }),
  verify: (payload: unknown, integrity: string, kid: string) => {
    if (!KEYS[kid]) return false;
    const a = Buffer.from(mac(kid, payload));
    const b = Buffer.from(integrity);
    return a.length === b.length && timingSafeEqual(a, b);
  },
};

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let db: Client;
let svc: { integrity: unknown; validator: { isComplete?: boolean; validate: (d: unknown, c: unknown) => unknown } };
let originalIntegrity: unknown;
let originalValidator: typeof svc.validator;
const tokens: Record<string, { token: string; id: string }> = {};

async function login(phone: string, roles: string[] = []) {
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  const session = { token: r2.body.access_token as string, id: r2.body.user.id as string };
  await db.query(`UPDATE users SET platform_roles = $2 WHERE id = $1`, [session.id, `{${roles.join(',')}}`]);
  tokens[phone] = session;
  return session;
}

const as = (who: { token: string }) => ({ authorization: `Bearer ${who.token}` });
const API = '/v1/admin/payment-aggregators';
const generation = async () => Number((await db.query(`SELECT generation FROM payment_config_state`)).rows[0].generation);
const audit = async (id: string) => (await db.query(`SELECT action, actor_id, actor_role, diff FROM audit_log WHERE entity = 'payment_aggregator' AND entity_id = $1 ORDER BY at, id`, [id])).rows;

/** Same shape check as the other e2e files, against the contract fragment of ADR-017 (merged into openapi.json by A-02). */
function conforms(name: string, body: unknown): string[] {
  const schema = OPENAPI.components.schemas[name] as { allOf?: Array<{ $ref?: string; required?: string[]; properties?: Record<string, unknown> }> };
  if (!schema.allOf) return check(body, { $ref: `#/components/schemas/${name}` });
  // The checker reads each `allOf` branch alone and reports the other branch's properties as undocumented: merge the branches first.
  const parts = schema.allOf.map((p) => (p.$ref ? (OPENAPI.components.schemas[p.$ref.split('/').pop() as string] as typeof p) : p));
  const merged = { type: 'object', required: parts.flatMap((p) => p.required ?? []), properties: Object.assign({}, ...parts.map((p) => p.properties ?? {})) };
  return check(body, merged as never);
}

let A: { token: string; id: string }; // author (platform_admin)
let B: { token: string; id: string }; // reviewer (platform_admin)
let C: { token: string; id: string }; // sets the secrets (platform_admin)
let OPS: { token: string; id: string };
let FARMER: { token: string; id: string };

const aggId = randomUUID();
const CODE = 'demo';

beforeAll(async () => {
  const fragment = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'docs', 'contracts', 'paiement-agregateurs.openapi.json'), 'utf8'));
  Object.assign(OPENAPI.components.schemas, fragment.components.schemas);
  // External $ref of the contract: the descriptor schema is checked by the validator (task I-06), here "an object".
  OPENAPI.components.schemas['schemas/agregateur-descripteur.schema.json'] = { type: 'object' };

  reloadConfig();
  db = new Client({ connectionString: TEST_DB });
  await db.connect();
  await db.query(RESET_SQL);
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app.init();
  await runSeed(app);
  http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
  svc = app.get(AggregatorService) as unknown as typeof svc;
  originalIntegrity = svc.integrity;
  // Fail-closed lock (S-04 revue M1): submit/activate need the COMPLETE validator (I-06, not bound yet). This file tests the lifecycle:
  // it marks the bound validator complete, same checks. The lock itself is proved by test/sec-paiement-s03.e2e-spec.ts.
  originalValidator = svc.validator;
  svc.validator = { isComplete: true, validate: (d, c) => originalValidator.validate(d, c) };
  A = await login('+237690011001', ['platform_admin']);
  B = await login('+237690011002', ['platform_admin']);
  C = await login('+237690011003', ['platform_admin']);
  OPS = await login('+237690011004', ['ops']);
  FARMER = await login('+237690011005');
});

afterAll(async () => {
  if (svc) {
    svc.integrity = originalIntegrity;
    svc.validator = originalValidator;
  }
  await app?.close();
  await db?.end();
});

/** Fingerprint a connexion test must record for the draft (read from the API: the draft shows its content's fingerprint now). */
const fingerprint = async (v: number) => (await http.get(`${API}/${CODE}/versions/${v}`).set(as(A)).expect(200)).body.sha256 as string;

async function recordConnexion(version: number, sha256: string, ok = true) {
  const aggregator = (await db.query(`SELECT id FROM payment_aggregators WHERE code = $1`, [CODE])).rows[0].id;
  const v = (await db.query(`SELECT id FROM payment_aggregator_versions WHERE aggregator_id = $1 AND version = $2`, [aggregator, version])).rows[0].id;
  await db.query(
    `INSERT INTO payment_aggregator_tests (aggregator_id, version_id, kind, passed, sha256, ran_by, steps) VALUES ($1, $2, 'connexion', $3, $4, $5, $6)`,
    [aggregator, v, ok, sha256, A.id, JSON.stringify([{ name: 'probe', ok, http_status: ok ? 200 : 401, outcome: ok ? 'accepte' : 'refus_sur' }])],
  );
}

async function setSecret(by: { id: string }, generationNo: number, versionNo: number | null) {
  const aggregator = (await db.query(`SELECT id FROM payment_aggregators WHERE code = $1`, [CODE])).rows[0].id;
  const v = versionNo === null ? null : (await db.query(`SELECT id FROM payment_aggregator_versions WHERE aggregator_id = $1 AND version = $2`, [aggregator, versionNo])).rows[0].id;
  await db.query(
    `INSERT INTO payment_aggregator_secrets (id, aggregator_id, name, generation, version_id, envelope, kid, hint, set_by)
     VALUES ($1, $2, 'api_key', $3, $4, $6, 'k1', 'cdef', $5)`,
    [randomUUID(), aggregator, generationNo, v, by.id, `rfsb1.k1.a.b.c.${SECRET_VALUE}`],
  );
}

describe('EF-ABO-01 payment aggregators: rights and creation', () => {
  it('writing is for platform_admin only; ops reads; a farmer and anonymous get 403 / 401', async () => {
    const body = { id: randomUUID(), code: 'nope', label: 'Nope', source: 'vide' };
    await http.post(API).set(as(OPS)).send(body).expect(403);
    await http.post(API).set(as(FARMER)).send(body).expect(403);
    await http.post(API).send(body).expect(401);
    await http.get(API).set(as(FARMER)).expect(403);
    await http.get(API).set(as(OPS)).expect(200);
    await http.post(`${API}/${CODE}/suspend`).set(as(OPS)).send({ reason: 'test' }).expect(403);
    await http.get(`${API}/${CODE}/journal`).set(as(FARMER)).expect(403);
  });

  it('refuses invalid input (422): code, label, source, template, parameters, unknown fields', async () => {
    const post = (b: Record<string, unknown>) => http.post(API).set(as(A)).send({ id: randomUUID(), label: 'Demo', ...b });
    await post({ code: 'Bad Code', source: 'vide' }).expect(422);
    await post({ code: 'ok-code', source: 'vide', label: 'x' }).expect(422);
    await post({ code: 'ok-code', source: 'inconnue' }).expect(422);
    await post({ code: 'ok-code', source: 'modele' }).expect(422); // template_code required
    const unknownTemplate = await post({ code: 'ok-code', source: 'modele', template_code: 'inexistant' }).expect(422);
    expect(unknownTemplate.body.error.fields.template_code).toBeDefined();
    const unknownParam = await post({ code: 'ok-code', source: 'modele', template_code: 'demo', params: { autre: 'x' } }).expect(422);
    expect(unknownParam.body.error.fields.params).toMatch(/autre/);
    await post({ code: 'ok-code', source: 'modele', template_code: 'demo', params: { country: 'x'.repeat(501) } }).expect(422);
    await post({ code: 'ok-code', source: 'modele', template_code: 'demo', extra: 1 }).expect(422);
    await post({ code: 'ok-code', source: 'fichier', file_connector: 'fakeagg' }).expect(422);
    await post({ id: 'not-a-uuid', code: 'ok-code', source: 'vide' }).expect(422);
    expect((await db.query(`SELECT count(*)::int AS n FROM payment_aggregators`)).rows[0].n).toBe(0);
  });

  it('creates from a template (201): draft version 1, no active version, callback URL, no secret defined; replay is 200 and changes nothing', async () => {
    const r = await http.post(API).set(as(A)).send({ id: aggId, code: CODE, label: 'Demo', source: 'modele', template_code: 'demo', params: { country: 'CM' } }).expect(201);
    expect(conforms('AggregatorView', r.body)).toEqual([]);
    expect(r.body).toMatchObject({
      id: aggId, code: CODE, state: 'brouillon', source: 'admin', active_version: null, pending_version: 1, methods: ['mtn_momo', 'orange_money'],
      template: { code: 'demo', version: '1.0.0' }, params: { country: 'CM' },
      callback_urls: { payment: 'https://farm.example/v1/connectors/demo/payment' }, hosts: [{ host: 'agg.example', allowed: true }],
      secrets: [{ name: 'api_key', defined: false, source: 'absent', required: true }],
    });
    expect((await audit(aggId)).map((l) => l.action)).toEqual(['creation']);
    const again = await http.post(API).set(as(A)).send({ id: aggId, code: CODE, label: 'Demo', source: 'modele', template_code: 'demo', params: { country: 'CM' } }).expect(200);
    expect(again.body.id).toBe(aggId);
    expect((await audit(aggId)).length).toBe(1);
    // The same id for another code, and the same code for another id, are conflicts with their own rule.
    const other = await http.post(API).set(as(A)).send({ id: aggId, code: 'autre', label: 'Autre', source: 'vide' }).expect(409);
    expect(other.body.error.details.rule).toBe('PAY-AGG-ID');
    const dup = await http.post(API).set(as(A)).send({ id: randomUUID(), code: CODE, label: 'Autre', source: 'vide' }).expect(409);
    expect(dup.body.error.details.rule).toBe('PAY-AGG-CODE');
  });

  it('GET /admin/payment-templates lists the template files with their fields (platform roles only), no secret, contract PaymentTemplateView', async () => {
    await http.get('/v1/admin/payment-templates').set(as(FARMER)).expect(403);
    await http.get('/v1/admin/payment-templates').expect(401);
    const r = await http.get('/v1/admin/payment-templates').set(as(OPS)).expect(200);
    expect(r.body.data).toHaveLength(1);
    expect(r.body.data[0]).toMatchObject({ code: 'demo', version: '1.0.0', hosts: ['agg.example'], methods: ['mtn_momo', 'orange_money'], modes: ['integration', 'production'] });
    expect(r.body.data[0].fields.map((f: { name: string; kind: string }) => `${f.kind}:${f.name}`)).toEqual(['param:country', 'secret:api_key']);
    expect(conforms('PaymentTemplateView', r.body.data[0])).toEqual([]);
  });

  it('lists and shows (contract), and renames without touching the execution generation', async () => {
    const list = await http.get(API).set(as(OPS)).expect(200);
    expect(list.body.data.map((a: { code: string }) => a.code)).toEqual([CODE]);
    // Health is the live breaker (B-04): closed and empty for an aggregator that has never been called; nothing unavailable.
    expect(list.body.data[0].health).toEqual({ breaker: 'ferme', failures_window: 0, calls_window: 0, last_failure_at: null, last_success_at: null, opened_until: null });
    expect(list.body.data[0].unavailable).toBeNull();
    for (const a of list.body.data) expect(conforms('AggregatorSummaryView', a)).toEqual([]);
    await http.get(`${API}/inconnu`).set(as(OPS)).expect(404);
    const g = await generation();
    const r = await http.patch(`${API}/${CODE}`).set(as(A)).send({ label: 'Demo renomme' }).expect(200);
    expect(r.body.label).toBe('Demo renomme');
    expect(await generation()).toBe(g);
    await http.patch(`${API}/${CODE}`).set(as(OPS)).send({ label: 'x y' }).expect(403);
    await http.patch(`${API}/${CODE}`).set(as(A)).send({ label: 'x' }).expect(422);
  });
});

describe('EF-ABO-01 payment aggregators: drafts, submission, four eyes, activation, rollback, suspension', () => {
  it('a draft is editable by an admin who then counts as an editor; the descriptor is validated; the mode belongs to the version', async () => {
    const v = (await http.get(`${API}/${CODE}/versions/1`).set(as(OPS)).expect(200)).body;
    expect(conforms('AggregatorVersionView', v)).toEqual([]);
    expect(v).toMatchObject({ version: 1, state: 'brouillon', integrity_ok: false, secret_generations: {}, editors: [A.id], validation_errors: [] });
    expect(v.mode).toBeUndefined();
    expect(v.sha256).toMatch(/^[0-9a-f]{64}$/);
    const bad = await http.put(`${API}/${CODE}/versions/1`).set(as(B)).send({ descriptor: { base_url: 'http://x.example' } }).expect(422);
    expect(bad.body.error.details.rule).toBe('PAY-AGG-INVALID');
    expect(Object.keys(bad.body.error.fields)).toEqual(expect.arrayContaining(['base_url', 'inbound_auth', 'payment']));
    await http.put(`${API}/${CODE}/versions/1`).set(as(B)).send({ descriptor: v.descriptor, mode: 'sandbox' }).expect(422);
    await http.put(`${API}/${CODE}/versions/1`).set(as(OPS)).send({ descriptor: v.descriptor, mode: 'integration' }).expect(403);
    const ok = await http.put(`${API}/${CODE}/versions/1`).set(as(B)).send({ descriptor: v.descriptor, mode: 'integration' }).expect(200);
    expect(ok.body.mode).toBe('integration');
    expect(ok.body.editors).toEqual([A.id, B.id]);
    await http.get(`${API}/${CODE}/versions/9`).set(as(OPS)).expect(404);
  });

  it('submission refuses, in order, a missing mode, missing secrets, a missing connexion test, and an absent keyring', async () => {
    // No mode: a draft created with a descriptor and no mode (second aggregator, same checks).
    const id2 = randomUUID();
    await http.post(API).set(as(A)).send({ id: id2, code: 'nomode', label: 'Sans mode', source: 'modele', template_code: 'demo' }).expect(201);
    const noMode = await http.post(`${API}/nomode/versions/1/submit`).set(as(A)).expect(422);
    expect(noMode.body.error.details).toMatchObject({ rule: 'PAY-AGG-INVALID', field: 'mode' });

    const noSecret = await http.post(`${API}/${CODE}/versions/1/submit`).set(as(A)).expect(422);
    expect(noSecret.body.error.details).toEqual({ rule: 'PAY-AGG-SECRET-MISSING', missing: ['api_key'] });

    await setSecret(C, 1, 1); // set by C, attached to the draft
    const noTest = await http.post(`${API}/${CODE}/versions/1/submit`).set(as(A)).expect(422);
    expect(noTest.body.error.details.rule).toBe('PAY-AGG-TEST-REQUIRED');

    // A passing test recorded on ANOTHER fingerprint does not count; neither does a failed one.
    await recordConnexion(1, 'a'.repeat(64));
    const fp = await fingerprint(1);
    await recordConnexion(1, fp, false);
    expect((await http.post(`${API}/${CODE}/versions/1/submit`).set(as(A)).expect(422)).body.error.details.rule).toBe('PAY-AGG-TEST-REQUIRED');
    await recordConnexion(1, fp);

    // Keyring absent (the real binding until S-01 lands): refused, nothing is recorded as submitted.
    const refused = await http.post(`${API}/${CODE}/versions/1/submit`).set(as(A)).expect(422);
    expect(refused.body.error.details.rule).toBe('PAY-AGG-KEYRING');
    expect((await db.query(`SELECT state FROM payment_aggregator_versions WHERE version = 1 AND aggregator_id = $1`, [aggId])).rows[0].state).toBe('brouillon');
  });

  it('submits: content frozen with its fingerprint, integrity and key id; frozen content cannot be edited; state conflicts are 409', async () => {
    svc.integrity = fakeIntegrity;
    const fp = await fingerprint(1);
    const r = await http.post(`${API}/${CODE}/versions/1/submit`).set(as(A)).expect(200);
    expect(conforms('AggregatorVersionView', r.body)).toEqual([]);
    expect(r.body).toMatchObject({ state: 'soumise', sha256: fp, integrity_kid: 'k1', integrity_ok: true, secret_generations: { api_key: 1 } });
    expect(r.body.tests.length).toBe(3);
    const stored = (await db.query(`SELECT integrity FROM payment_aggregator_versions WHERE aggregator_id = $1 AND version = 1`, [aggId])).rows[0].integrity as string;
    expect(stored).toMatch(/^[0-9a-f]{64}$/);
    expect(r.body.descriptor).not.toHaveProperty('integrity');
    await http.post(`${API}/${CODE}/versions/1/submit`).set(as(A)).expect(409);
    const put = await http.put(`${API}/${CODE}/versions/1`).set(as(A)).send({ descriptor: r.body.descriptor }).expect(409);
    expect(put.body.error.details).toMatchObject({ rule: 'PAY-AGG-STATE', state: 'soumise' });
    await http.post(`${API}/${CODE}/versions/1/activate`).set(as(B)).send({ reason: 'trop tot' }).expect(409);
    // The mode of the version is part of what the integrity covers: the trigger refuses to change it even for the owner.
    await expect(db.query(`UPDATE payment_aggregator_versions SET mode = 'production' WHERE aggregator_id = $1 AND version = 1`, [aggId])).rejects.toThrow(/immuable/);
  });

  it('four eyes (RG-PAR-04): the author, an editor and the person who set a secret cannot approve; an independent admin can', async () => {
    for (const who of [A, B, C]) {
      const r = await http.post(`${API}/${CODE}/versions/1/approve`).set(as(who)).send({}).expect(422);
      expect(r.body.error.details.rule).toBe('PAY-AGG-4YEUX');
    }
    await http.post(`${API}/${CODE}/versions/1/approve`).set(as(OPS)).send({}).expect(403);
    // D is a fourth platform admin who touched nothing.
    const D = await login('+237690011006', ['platform_admin']);
    const ok = await http.post(`${API}/${CODE}/versions/1/approve`).set(as(D)).send({ comment: 'Relu, secrets verifies' }).expect(200);
    expect(ok.body).toMatchObject({ state: 'approuvee', approved_by: D.id });
    expect(ok.body.reviews).toEqual([expect.objectContaining({ reviewer_id: D.id, decision: 'approuve', comment: 'Relu, secrets verifies' })]);
    await http.post(`${API}/${CODE}/versions/1/approve`).set(as(D)).send({}).expect(409);
  });

  it('activation needs a reason, a valid integrity and every frozen secret; success bumps the generation and activates the aggregator', async () => {
    await http.post(`${API}/${CODE}/versions/1/activate`).set(as(A)).send({}).expect(422);
    // Integrity altered in the table (SQL access): refused, nothing changes.
    const g0 = await generation();
    await db.query(`UPDATE payment_aggregator_versions SET integrity = $2 WHERE aggregator_id = $1 AND version = 1`, [aggId, '0'.repeat(64)]);
    const tampered = await http.post(`${API}/${CODE}/versions/1/activate`).set(as(A)).send({ reason: 'mise en service' }).expect(422);
    expect(tampered.body.error.details.rule).toBe('PAY-AGG-INTEGRITY');
    expect(await generation()).toBe(g0);
    const view = (await http.get(`${API}/${CODE}/versions/1`).set(as(OPS))).body;
    expect(view.integrity_ok).toBe(false);
    // Restore the genuine HMAC (the one `submit` wrote), then activate.
    const genuine = mac('k1', integrityPayload(aggId, 1, { descriptor: view.descriptor, mode: view.mode, params: view.params, secret_generations: view.secret_generations }));
    await db.query(`UPDATE payment_aggregator_versions SET integrity = $2 WHERE aggregator_id = $1 AND version = 1`, [aggId, genuine]);

    const ok = await http.post(`${API}/${CODE}/versions/1/activate`).set(as(A)).send({ reason: 'mise en service' }).expect(200);
    expect(ok.body).toMatchObject({ state: 'active', integrity_ok: true });
    expect(await generation()).toBe(g0 + 1);
    const a = (await http.get(`${API}/${CODE}`).set(as(OPS)).expect(200)).body;
    expect(a).toMatchObject({ state: 'actif', mode: 'integration', active_version: 1, pending_version: null });
    expect(a.secrets).toEqual([expect.objectContaining({ name: 'api_key', defined: true, source: 'magasin', generation: 1, pending_generation: null, kid: 'k1', hint: 'cdef', set_by: C.id })]);
    expect(JSON.stringify(a)).not.toContain(SECRET_VALUE);
  });

  it('a new draft copies the active version; one open version at a time (409, idempotent replay); edit, test, submit, approve, activate retire the old one', async () => {
    const id = randomUUID();
    const draft = await http.post(`${API}/${CODE}/versions`).set(as(B)).send({ id }).expect(201);
    expect(draft.body).toMatchObject({ version: 2, state: 'brouillon', mode: 'integration', editors: [B.id] });
    expect(draft.body.diff_from_active).toEqual([]);
    const replay = await http.post(`${API}/${CODE}/versions`).set(as(B)).send({ id }).expect(201);
    expect(replay.body.version).toBe(2);
    const second = await http.post(`${API}/${CODE}/versions`).set(as(B)).send({ id: randomUUID() }).expect(409);
    expect(second.body.error.details).toMatchObject({ rule: 'PAY-AGG-DRAFT-OPEN', version: 2 });
    // An unknown `based_on` is a 404 once nothing is open (see the suspension scenario below); here the open version answers first.
    await http.post(`${API}/${CODE}/versions`).set(as(B)).send({ id: randomUUID(), based_on: 99 }).expect(409);

    // Edit: the diff with the active version shows the change; the test must be re-run on the new fingerprint.
    const d = { ...draft.body.descriptor, base_url: 'https://agg.example/api/v2' };
    const edited = await http.put(`${API}/${CODE}/versions/2`).set(as(B)).send({ descriptor: d }).expect(200);
    expect(edited.body.diff_from_active).toEqual([{ path: 'base_url', op: 'modif', before: 'https://agg.example/api', after: 'https://agg.example/api/v2' }]);
    expect(edited.body.sha256).not.toBe(draft.body.sha256);
    expect((await http.post(`${API}/${CODE}/versions/2/submit`).set(as(B)).expect(422)).body.error.details.rule).toBe('PAY-AGG-TEST-REQUIRED');
    await recordConnexion(2, edited.body.sha256);
    await http.post(`${API}/${CODE}/versions/2/submit`).set(as(B)).expect(200);

    // Rejected with a comment: back to draft, editable, resubmittable on a new fingerprint.
    await http.post(`${API}/${CODE}/versions/2/reject`).set(as(C)).send({ comment: 'x' }).expect(422);
    const rejected = await http.post(`${API}/${CODE}/versions/2/reject`).set(as(C)).send({ comment: 'URL de test a corriger' }).expect(200);
    expect(rejected.body).toMatchObject({ state: 'brouillon', approved_by: null });
    expect(rejected.body.reviews).toEqual([expect.objectContaining({ reviewer_id: C.id, decision: 'renvoye', comment: 'URL de test a corriger' })]);
    await http.post(`${API}/${CODE}/versions/2/reject`).set(as(C)).send({ comment: 'encore' }).expect(409);
    const fixed = await http.put(`${API}/${CODE}/versions/2`).set(as(B)).send({ descriptor: { ...d, base_url: 'https://agg.example/api/v3' } }).expect(200);
    expect(fixed.body.integrity_ok).toBe(false);
    await recordConnexion(2, fixed.body.sha256);
    await http.post(`${API}/${CODE}/versions/2/submit`).set(as(B)).expect(200);

    // B created and edited v2, so B cannot approve it; A wrote v1 but not v2 (the secret was set by C), so A can.
    await http.post(`${API}/${CODE}/versions/2/approve`).set(as(B)).send({}).expect(422);
    await http.post(`${API}/${CODE}/versions/2/approve`).set(as(A)).send({}).expect(200);
    const g = await generation();
    const act = await http.post(`${API}/${CODE}/versions/2/activate`).set(as(A)).send({ reason: 'URL v3' }).expect(200);
    expect(act.body.state).toBe('active');
    expect(await generation()).toBe(g + 1);
    const versions = (await http.get(`${API}/${CODE}/versions`).set(as(OPS)).expect(200)).body.data;
    expect(versions.map((v: { version: number; state: string }) => [v.version, v.state])).toEqual([[2, 'active'], [1, 'retiree']]);
    for (const v of versions) expect(conforms('AggregatorVersionSummaryView', v)).toEqual([]);
    expect(versions[1].retired_at).not.toBeNull();
  });

  it('rollback: the retired version comes back through a NEW approval, then activation (never directly)', async () => {
    await http.post(`${API}/${CODE}/versions/1/activate`).set(as(B)).send({ reason: 'retour arriere' }).expect(409);
    // Author of v1 (A) and its editor (B) and its secret setter (C) cannot re-approve it.
    for (const who of [A, B, C]) expect((await http.post(`${API}/${CODE}/versions/1/approve`).set(as(who)).send({}).expect(422)).body.error.details.rule).toBe('PAY-AGG-4YEUX');
    const D = tokens['+237690011006'];
    // D approved v1 the first time: a rollback needs somebody new (E).
    expect((await http.post(`${API}/${CODE}/versions/1/approve`).set(as(D)).send({}).expect(422)).body.error.details.rule).toBe('PAY-AGG-4YEUX');
    const E = await login('+237690011007', ['platform_admin']);
    const re = await http.post(`${API}/${CODE}/versions/1/approve`).set(as(E)).send({ comment: 'retour a la v1' }).expect(200);
    expect(re.body.state).toBe('approuvee');
    // The open (approuvee) v1 blocks any new draft.
    await http.post(`${API}/${CODE}/versions`).set(as(B)).send({ id: randomUUID() }).expect(409);
    const g = await generation();
    await http.post(`${API}/${CODE}/versions/1/activate`).set(as(A)).send({ reason: 'retour arriere' }).expect(200);
    expect(await generation()).toBe(g + 1);
    const states = (await http.get(`${API}/${CODE}/versions`).set(as(OPS))).body.data.map((v: { version: number; state: string }) => [v.version, v.state]);
    expect(states).toEqual([[2, 'retiree'], [1, 'active']]);
    expect((await db.query(`SELECT active_version FROM payment_aggregators WHERE code = $1`, [CODE])).rows[0].active_version).toBe(1);
  });

  it('suspension: stops new payments (generation + 1), idempotent, resumes on the active version; refused where there is nothing to suspend', async () => {
    await http.post(`${API}/${CODE}/suspend`).set(as(A)).send({ reason: 'x' }).expect(422);
    const g = await generation();
    const s = await http.post(`${API}/${CODE}/suspend`).set(as(A)).send({ reason: 'Incident chez l’agregateur' }).expect(200);
    expect(s.body).toMatchObject({ state: 'suspendu', suspended: { by: A.id, reason: 'Incident chez l’agregateur' } });
    expect(conforms('AggregatorView', s.body)).toEqual([]);
    expect(await generation()).toBe(g + 1);
    await http.post(`${API}/${CODE}/suspend`).set(as(B)).send({ reason: 'encore' }).expect(200);
    expect(await generation()).toBe(g + 1); // no second increment, no second journal line
    expect((await audit(aggId)).filter((l) => l.action === 'suspension').length).toBe(1);
    const r = await http.post(`${API}/${CODE}/resume`).set(as(A)).send({ reason: 'Incident clos' }).expect(200);
    expect(r.body).toMatchObject({ state: 'actif', suspended: null });
    expect(await generation()).toBe(g + 2);
    expect((await http.post(`${API}/${CODE}/resume`).set(as(A)).send({ reason: 'deja actif' }).expect(409)).body.error.details.rule).toBe('PAY-AGG-STATE');
    // A draft aggregator (no active version) cannot be suspended or resumed.
    expect((await http.post(`${API}/nomode/suspend`).set(as(A)).send({ reason: 'rien' }).expect(409)).body.error.details.rule).toBe('PAY-AGG-STATE');
    expect((await http.post(`${API}/nomode/resume`).set(as(A)).send({ reason: 'rien' }).expect(409)).body.error.details.rule).toBe('PAY-AGG-STATE');
    await http.post(`${API}/${CODE}/suspend`).set(as(OPS)).send({ reason: 'ops' }).expect(403);
  });

  it('activating a version while the aggregator is suspended keeps it suspended', async () => {
    await http.post(`${API}/${CODE}/suspend`).set(as(A)).send({ reason: 'Maintenance' }).expect(200);
    await http.post(`${API}/${CODE}/versions`).set(as(B)).send({ id: randomUUID(), based_on: 99 }).expect(404);
    const draft = await http.post(`${API}/${CODE}/versions`).set(as(B)).send({ id: randomUUID() }).expect(201);
    await recordConnexion(draft.body.version, draft.body.sha256);
    await http.post(`${API}/${CODE}/versions/${draft.body.version}/submit`).set(as(B)).expect(200);
    await http.post(`${API}/${CODE}/versions/${draft.body.version}/approve`).set(as(A)).send({}).expect(200);
    await http.post(`${API}/${CODE}/versions/${draft.body.version}/activate`).set(as(A)).send({ reason: 'Pendant la maintenance' }).expect(200);
    expect((await http.get(`${API}/${CODE}`).set(as(OPS))).body).toMatchObject({ state: 'suspendu', active_version: draft.body.version });
    await http.post(`${API}/${CODE}/resume`).set(as(A)).send({ reason: 'Fin de maintenance' }).expect(200);
  });
});

describe('EF-ABO-01 payment aggregators: submitter, races', () => {
  it('the submitter cannot approve what he submitted, and two approvals (or two activations) at once give one winner and one 409', async () => {
    const E = tokens['+237690011007'];
    const D = tokens['+237690011006'];
    const F = await login('+237690011008', ['platform_admin']);
    const draft = await http.post(`${API}/${CODE}/versions`).set(as(B)).send({ id: randomUUID() }).expect(201);
    await recordConnexion(draft.body.version, draft.body.sha256);
    // E submits a draft written by B: E now counts among the authors.
    const sub = await http.post(`${API}/${CODE}/versions/${draft.body.version}/submit`).set(as(E)).expect(200);
    expect(sub.body.editors).toEqual(expect.arrayContaining([B.id, E.id]));
    expect((await http.post(`${API}/${CODE}/versions/${draft.body.version}/approve`).set(as(E)).send({}).expect(422)).body.error.details.rule).toBe('PAY-AGG-4YEUX');
    const approvals = await Promise.all([D, F].map((who) => http.post(`${API}/${CODE}/versions/${draft.body.version}/approve`).set(as(who)).send({})));
    expect(approvals.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(approvals.find((r) => r.status === 409)?.body.error.details.rule).toBe('PAY-AGG-STATE');
    const g = await generation();
    const acts = await Promise.all([A, B].map((who) => http.post(`${API}/${CODE}/versions/${draft.body.version}/activate`).set(as(who)).send({ reason: 'course' })));
    expect(acts.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await generation()).toBe(g + 1);
    const states = (await http.get(`${API}/${CODE}/versions`).set(as(OPS))).body.data.map((v: { state: string }) => v.state);
    expect(states.filter((x: string) => x === 'active').length).toBe(1);
  });
});

describe('EF-ABO-01 payment aggregators: journal (audit_log), no secret value anywhere', () => {
  it('journals every action with actor and role, paginated, newest first, and no descriptor nor secret in any diff', async () => {
    const all = await audit(aggId);
    const actions = all.map((l) => l.action);
    expect(actions).toEqual(expect.arrayContaining(['creation', 'brouillon_modifie', 'soumission', 'approbation', 'renvoi', 'activation', 'retrait', 'suspension', 'reprise']));
    expect(all.every((l) => l.actor_id && l.actor_role === 'platform_admin')).toBe(true);
    expect(JSON.stringify(all)).not.toContain(SECRET_VALUE);
    expect(JSON.stringify(all.map((l) => l.diff))).not.toContain('base_url');
    const act = all.find((l) => l.action === 'activation');
    expect(act.diff).toMatchObject({ code: CODE, version: 1, reason: 'mise en service', mode: 'integration', kid: 'k1' });

    const p1 = await http.get(`${API}/${CODE}/journal?limit=3`).set(as(OPS)).expect(200);
    expect(p1.body.data.length).toBe(3);
    expect(p1.body.next_cursor).toEqual(expect.any(String));
    for (const e of p1.body.data) expect(conforms('AggregatorJournalEntryView', e)).toEqual([]);
    const p2 = await http.get(`${API}/${CODE}/journal?limit=3&cursor=${p1.body.next_cursor}`).set(as(OPS)).expect(200);
    expect(p2.body.data[0].at <= p1.body.data[2].at).toBe(true);
    let cursor: string | null = null;
    let n = 0;
    do {
      const r: { body: { data: unknown[]; next_cursor: string | null } } = await http.get(`${API}/${CODE}/journal?limit=5${cursor ? `&cursor=${cursor}` : ''}`).set(as(OPS)).expect(200);
      n += r.body.data.length;
      cursor = r.body.next_cursor;
    } while (cursor);
    expect(n).toBe(all.length);
    await http.get(`${API}/${CODE}/journal?cursor=abc`).set(as(OPS)).expect(422);
    await http.get(`${API}/${CODE}/journal?limit=0`).set(as(OPS)).expect(422);
    // The service was given a test HMAC port: the bound default is the refusing one (no key, nothing signed).
    expect((originalIntegrity as object).constructor.name).toBe('NoKeyringIntegrity');
    expect(JSON.stringify([p1.body, p2.body])).not.toContain(SECRET_VALUE);
    expect(JSON.stringify((await http.get(`${API}/${CODE}`).set(as(OPS))).body)).not.toContain(SECRET_VALUE);
  });
});
