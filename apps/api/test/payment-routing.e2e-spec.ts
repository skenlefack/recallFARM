/**
 * EF-ABO-01, ADR-017 D1, D4, D5, D6 (B-02, B-04, B-06, B-08): routing and execution of the payment aggregators through the real API.
 * Registry file UNION database, route choice and its refusals BEFORE any call (halt, suspension, limits, breaker, unavailability), no fallback,
 * a payment stays with the connector and version that initiated it, `keep_fields`, test payments without rights, manual refund, X4, payer
 * fields of the card flow (never kept). Two roles of the database (owner + application role) when TEST_APP_DATABASE_URL is set.
 *
 * The aggregators are fake: the connector builder is replaced by one whose fetch never leaves the process (the egress guard has its own
 * tests, S-02); the stored secrets are REALLY sealed and opened by the sealed box of S-01 with a keyring file.
 */
import { randomBytes, randomUUID } from 'crypto';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ContractCapture } from './contract-capture';
import { RESET_SQL, appUrl } from './db-harness';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const SECRET_VALUE = 'zz-routing-secret-never-in-a-journal-0123456789';
const KEYRING_DIR = mkdtempSync(join(tmpdir(), 'rf-keyring-'));
const KEYRING = join(KEYRING_DIR, 'keyring.json');
// Every active version is validated again when the registry loads it (fail closed): the aggregators carry a template with their secret paths.
const TEMPLATES = mkdtempSync(join(tmpdir(), 'rf-tpl-'));
writeFileSync(
  join(TEMPLATES, 'e2etpl.json'),
  JSON.stringify({
    template: { code: 'e2etpl', version: '1.0.0', label: 'E2E' },
    fields: [{ name: 'api_key', kind: 'secret', label: 'Cle', required: true, min_length: 16 }],
    secret_paths: ['payment.initiate.headers.x-key', 'payment.status.headers.x-key', 'inbound_auth.value'],
    descriptor: {},
  }),
);
writeFileSync(KEYRING, JSON.stringify({ format: 'rf-keyring-v1', active: 'k1', keys: [{ kid: 'k1', key: randomBytes(32).toString('base64') }] }), { mode: 0o400 });

let fileServer: Server;
let filePort = 0;
const fileHits: string[] = [];

/* eslint-disable @typescript-eslint/no-var-requires, @typescript-eslint/no-explicit-any */
let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let db: Client;
let registry: any;
let billing: any;
let box: any;
let providerSpy: jest.SpyInstance;

/* ------------------------------------------------------------------------------------------------ fake aggregators */

interface Hit {
  host: string;
  path: string;
  method: string;
  body?: string;
  headers: Record<string, string>;
}
const hits: Hit[] = [];
const behaviour: Record<string, 'ok' | '503' | '400'> = {};
/** Hosts whose status answers "still pending" (not in the descriptor's status_map). */
const pendingStatus = new Set<string>();
let counter = 0;
const hitsOf = (host: string, path?: string) => hits.filter((h) => h.host === host && (!path || h.path.includes(path)));

const fakeFetch = async (input: unknown, init?: { method?: string; body?: unknown; headers?: HeadersInit }): Promise<Response> => {
  const u = new URL(String(input));
  hits.push({ host: u.host, path: u.pathname, method: init?.method ?? 'GET', headers: Object.fromEntries(new Headers(init?.headers).entries()), ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
  const mode = behaviour[u.host] ?? 'ok';
  if (u.pathname.endsWith('/pay')) {
    if (mode === '503') return new Response('{}', { status: 503 });
    if (mode === '400') return new Response('{"e":1}', { status: 400 });
    return new Response(JSON.stringify({ id: `${u.host}-${++counter}`, code: 'OK', url: `https://pay.b.example/p?token=TOK-${counter}-SESSION` }), { status: 200 });
  }
  if (u.pathname.includes('/status/')) return new Response(JSON.stringify({ state: pendingStatus.has(u.host) ? 'PENDING' : 'OK', amount: PRICE }), { status: 200 });
  return new Response('{}', { status: 404 });
};

const descriptor = (host: string, over: { limits?: object; status?: object; methods?: object; redirect?: boolean; inboundName?: string } = {}) => ({
  base_url: `https://${host}/api`,
  inbound_auth: { type: 'header', name: over.inboundName ?? 'x-agg-key', value: '${secret:api_key}' },
  payment: {
    methods: over.methods ?? { mtn_momo: {}, orange_money: {} },
    initiate: { url: '/pay', headers: { 'x-key': '${secret:api_key}' }, body: { amount: '{{amount_minor}}', reference: '{{reference}}' }, result: { ref: 'id', ...(over.redirect ? { redirect_url: 'url' } : {}) },
      // Explicit outcome classes (N3, X3): an answer is never guessed from its HTTP status alone.
      outcome: { path: 'code', http: { '400': 'refus_sur', '5xx': 'inconnu' }, rules: [{ match: { equals: 'OK' }, class: 'accepte' }], default: 'inconnu' } },
    webhook: { payment_id: 'reference', ref: 'id', status: 'status', status_map: { OK: 'confirme', KO: 'echoue' }, amount_minor: 'amount', keep_fields: ['reference', 'status', 'amount'] },
    status: { url: '/status/{{reference}}', headers: { 'x-key': '${secret:api_key}' }, ...(over.status ?? {}), result: { status: 'state', status_map: { OK: 'confirme' }, amount_minor: 'amount' } },
  },
  // Limits of the mode (X10, X12): the registry reads them for the version's mode.
  ...(over.limits ? { modes: { integration: { limits: over.limits } } } : {}),
  ...(over.redirect ? { redirect_hosts: ['pay.b.example'] } : {}),
});


/** An aggregator with an ACTIVE version, signed and sealed by the real box, rows written through the legal transitions of the trigger. */
async function seedAggregator(code: string, host: string, over: Parameters<typeof descriptor>[1] = {}, creator = A.id): Promise<{ id: string; versionId: string }> {
  const { versionIntegrityPayload } = require('../src/billing/aggregators/aggregator.types');
  const id = randomUUID();
  const d = descriptor(host, over);
  await db.query(
    `INSERT INTO payment_aggregators (id, code, label, source, template_code, template_version, params, state, active_version, created_by) VALUES ($1, $2, $3, 'modele', 'e2etpl', '1.0.0', '{}', 'actif', 1, $4)`,
    [id, code, code.toUpperCase(), creator],
  );
  const sealed = box.seal({ aggregatorId: id, name: 'api_key', generation: 1 }, SECRET_VALUE);
  const versionId = await insertVersion(id, 1, d, { api_key: 1 });
  await db.query(
    `INSERT INTO payment_aggregator_secrets (id, aggregator_id, name, generation, version_id, source, envelope, kid, hint, set_by) VALUES ($1, $2, 'api_key', 1, $3, 'magasin', $4, $5, 'cdef', $6)`,
    [randomUUID(), id, versionId, sealed.envelope, sealed.kid, creator],
  );
  void versionIntegrityPayload;
  await submitApproveActivate(id, 1, versionId, d, { api_key: 1 });
  await bump();
  return { id, versionId };
}

async function insertVersion(aggregatorId: string, version: number, d: object, gens: Record<string, number>): Promise<string> {
  const versionId = randomUUID();
  await db.query(
    `INSERT INTO payment_aggregator_versions (id, aggregator_id, version, state, descriptor, mode, params, secret_generations, editors, reviews, created_by)
     VALUES ($1, $2, $3, 'brouillon', $4, 'integration', '{}', $5, $6, '[]', $7)`,
    [versionId, aggregatorId, version, JSON.stringify(d), JSON.stringify(gens), `{${A.id}}`, A.id],
  );
  return versionId;
}

async function submitApproveActivate(aggregatorId: string, version: number, versionId: string, d: object, gens: Record<string, number>): Promise<void> {
  const { versionIntegrityPayload, versionFingerprint } = require('../src/billing/aggregators/aggregator.types');
  const content = { descriptor: d, mode: 'integration', params: {}, secret_generations: gens };
  const signed = box.sign(versionIntegrityPayload(aggregatorId, version, content));
  const fingerprint = versionFingerprint(content);
  await db.query(`UPDATE payment_aggregator_versions SET state = 'soumise', sha256 = $2, integrity = $3, integrity_kid = $4, submitted_at = now() WHERE id = $1`, [versionId, fingerprint, signed.integrity, signed.integrity_kid]);
  await db.query(`UPDATE payment_aggregator_versions SET state = 'approuvee', approved_by = $2, approved_at = now() WHERE id = $1`, [versionId, B.id]);
  await db.query(`UPDATE payment_aggregator_versions SET state = 'active', activated_at = now() WHERE id = $1`, [versionId]);
}

const bump = () => db.query(`UPDATE payment_config_state SET generation = generation + 1`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------------------------------------ users and calls */

const tokens = new Map<string, { token: string; id: string }>();
async function login(phone: string, roles: string[] = []) {
  const cached = tokens.get(phone);
  if (cached) return cached;
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  const s = { token: r2.body.access_token as string, id: r2.body.user.id as string };
  if (roles.length) await db.query(`UPDATE users SET platform_roles = $2 WHERE id = $1`, [s.id, `{${roles.join(',')}}`]);
  tokens.set(phone, s);
  return s;
}
let nextPayer = 100;
const payer = () => login(`+2376905${String(nextPayer++).padStart(5, '0')}`);
const as = (u: { token: string }) => ({ authorization: `Bearer ${u.token}` });
let A: { token: string; id: string };
let B: { token: string; id: string };
let OPS: { token: string; id: string };

const checkout = (p: { token: string; id: string }, over: Record<string, unknown> = {}) =>
  http.post('/v1/subscriptions/checkout').set(as(p)).set('x-rf-client-capabilities', 'payer_fields,redirect').send({ account_type: 'user', account_id: p.id, plan: 'pro', period: 'monthly', method: 'mtn_momo', phone: '+237690000001', ...over });
const R = '/v1/admin/payment-routing';
const AGG = '/v1/admin/payment-aggregators';
const routing = async (routes: object[], extra: Record<string, unknown> = {}) => {
  const g = (await http.get(R).set(as(A)).expect(200)).body.generation;
  return http.put(R).set(as(A)).send({ expected_generation: g, routes, reason: 'test de routage', ...extra });
};
const payment = async (id: string) => (await db.query(`SELECT * FROM payments WHERE id = $1`, [id])).rows[0];
const route = (aggregator: string, method = 'mtn_momo', priority = 1, extra: object = {}) => ({ method, aggregator, priority, ...extra });

let PRICE = 0;

beforeAll(async () => {
  fileServer = createServer((req, res) => {
    fileHits.push(`${req.method} ${req.url}`);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ref: `F-${fileHits.length}` }));
  });
  await new Promise<void>((ok) => fileServer.listen(0, '127.0.0.1', ok));
  filePort = (fileServer.address() as AddressInfo).port;
  Object.assign(process.env, {
    NODE_ENV: 'test',
    TZ: 'Africa/Douala',
    DEFAULT_COUNTRY: 'CM',
    DATABASE_URL: TEST_DB,
    OTP_DEV_ECHO: 'true',
    SCHEDULER_ENABLED: 'false',
    THROTTLE_LIMIT: '100000',
    CHECKOUT_THROTTLE_LIMIT: '100000',
    PAYMENT_RECENT_GUARD_MIN: '0',
    PAYMENT_WEBHOOK_SECRET: 'e2e-webhook-secret',
    PAYMENT_PROVIDER: 'connector',
    PAYMENT_SECRETS_KEYRING_FILE: KEYRING,
    PAYMENT_ALLOWED_HOSTS: 'a.example,b.example,slow.example',
    PAYMENT_TEMPLATES_DIR: TEMPLATES,
    PUBLIC_API_URL: 'https://farm.example',
    KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
    EXPORTS_DIR: mkdtempSync(join(tmpdir(), 'rf-exports-')),
    // A connector of the providers file: serves orange_money while the database has no active route (file UNION database).
    PROVIDERS_CONFIG: JSON.stringify({
      connectors: {
        filecon: {
          base_url: `http://127.0.0.1:${filePort}`,
          inbound_auth: { type: 'header', name: 'x-callback-token', value: 'cb-secret' },
          payment: {
            initiate: { url: '/pay', body: { reference: '{{reference}}' }, result: { ref: 'ref' } },
            webhook: { payment_id: 'reference', status: 'status', status_map: { OK: 'confirme' } },
          },
        },
      },
      routing: { payment: { orange_money: 'filecon' } },
    }),
  });
  delete process.env.REDIS_URL;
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
  await app.init();
  await runSeed(app);
  // Listening already: simultaneous requests (the daily-cap test) must not each try to listen on the same server.
  await app.listen(0, '127.0.0.1');
  http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
  registry = app.get(require('../src/billing/aggregators/aggregator.registry').PaymentRegistry);
  // The clients are the integrations' own (createAggregatorClient: restricted resolver, signature, outcome classes); only the network is fake.
  registry.useFetch(fakeFetch as never);
  billing = app.get(require('../src/billing/billing.service').BillingService);
  box = app.get(require('../src/billing/aggregators/secrets.box').PAYMENT_SECRET_BOX);
  providerSpy = jest.spyOn(app.get(require('../src/billing/payment.providers').PAYMENT_PROVIDER), 'initiate');
  A = await login('+237690011001', ['platform_admin']);
  B = await login('+237690011002', ['platform_admin']);
  OPS = await login('+237690011003', ['ops']);
  const plans = await http.get('/v1/plans?country=CM').expect(200);
  PRICE = plans.body.plans.find((p: { code: string }) => p.code === 'pro').prices.monthly.amount_minor;
}, 180_000);

/** M-1: GET /plans with the capabilities header and the 422 PAY-CLIENT-CAPABILITY are checked against the fragment (test:contract). */
const capture = new ContractCapture('payment-routing');

afterAll(async () => {
  capture.flush();
  providerSpy?.mockRestore();
  await app?.close();
  await db?.end();
  await new Promise((ok) => fileServer?.close(ok));
});

/* ------------------------------------------------------------------------------------------------ the tests */

describe('registry: providers file UNION database (B-02), first table', () => {
  it('without any active route in the database the providers file serves; the payment records its connector (column), no version', async () => {
    expect((await http.get(R).set(as(OPS)).expect(200)).body).toMatchObject({ source: 'fichier', halted: null, routes: [] });
    const p = await payer();
    const co = await checkout(p, { method: 'orange_money' }).expect(201);
    expect(fileHits).toEqual(['POST /pay']);
    expect(await payment(co.body.payment_id)).toMatchObject({ connector: 'filecon', connector_version: null, country: 'CM', status: 'en_attente' });
    expect((await payment(co.body.payment_id)).raw).not.toHaveProperty('connector');
    await db.query(`UPDATE payments SET status = 'echoue' WHERE id = $1`, [co.body.payment_id]);
  });

  it('GET /plans: methods of the file (nothing asked of the payer) before the first table', async () => {
    const plans = await http.get('/v1/plans?country=CM').expect(200);
    expect(plans.body.payment_methods).toEqual([expect.objectContaining({ code: 'orange_money', payer_fields: [], redirect: false, min: null, max: null })]);
  });

  it('the first table must cover what the file served (PAY-ROUTE-COVERAGE) unless accepted; validation and rights of the table', async () => {
    await seedAggregator('agga', 'a.example');
    await seedAggregator('aggb', 'b.example');
    // Rights: one platform_admin writes, ops reads, anonymous and farmers get nothing.
    const g = (await http.get(R).set(as(A)).expect(200)).body.generation;
    const dto = { expected_generation: g, routes: [route('agga')], reason: 'premiere table' };
    await http.put(R).set(as(OPS)).send(dto).expect(403);
    await http.put(R).send(dto).expect(401);
    await http.post(`${R}/halt`).set(as(OPS)).send({ reason: 'essai' }).expect(403);
    // Coverage: orange_money was served by the file.
    const cov = await http.put(R).set(as(A)).send(dto).expect(422);
    expect(cov.body.error.details).toMatchObject({ rule: 'PAY-ROUTE-COVERAGE', uncovered: expect.arrayContaining(['CM:orange_money']) });
    // The other refusals.
    expect((await routing([])).status).toBe(422);
    expect((await routing([route('agga', 'orange_money', 1, { enabled: false })])).body.error.details.rule).toBe('PAY-ROUTE-EMPTY');
    expect((await routing([route('agga', 'inconnu_pack')])).body.error.details.rule).toBe('PAY-ROUTE-METHOD');
    expect((await routing([route('ghost')])).body.error.details.rule).toBe('PAY-ROUTE-AGGREGATOR');
    expect((await routing([route('agga'), route('agga')])).status).toBe(422); // duplicate
    const stale = await http.put(R).set(as(A)).send({ ...dto, expected_generation: g - 1 }).expect(409);
    expect(stale.body.error.details.rule).toBe('PAY-ROUTE-STALE');
    // Accepted: written, audited, generation + 1, source database.
    const before = (await http.get(R).set(as(A)).expect(200)).body.generation;
    const ok = await routing([route('agga', 'mtn_momo', 1), route('aggb', 'mtn_momo', 2), route('agga', 'orange_money', 1)], { accept_uncovered: [] });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ source: 'base', generation: before + 1, halted: null });
    expect(ok.body.routes).toHaveLength(3);
    const audit = (await db.query(`SELECT action, actor_id, diff FROM audit_log WHERE entity = 'payment_routing' ORDER BY at DESC LIMIT 1`)).rows[0];
    expect(audit).toMatchObject({ action: 'routage_remplace', actor_id: A.id });
    expect(JSON.stringify(audit.diff)).not.toContain(SECRET_VALUE);
  });
});

describe('routing of a new payment (B-04) and execution on the stored descriptor (B-02)', () => {
  let paidId: string;
  let paidRef: string;
  let paidPayer: { token: string; id: string };

  it('goes to the highest priority, writes connector, version and country WITH the row, calls the descriptor with the decrypted secret', async () => {
    paidPayer = await payer();
    const co = await checkout(paidPayer).expect(201);
    paidId = co.body.payment_id;
    paidRef = co.body.provider_ref;
    const row = await payment(paidId);
    expect(row).toMatchObject({ connector: 'agga', connector_version: 1, country: 'CM', status: 'en_attente', provider_ref: paidRef });
    expect(row.raw).toMatchObject({ outcome: 'accepte', ussd_push: true });
    expect(row.raw).not.toHaveProperty('connector');
    expect(hitsOf('a.example', '/pay')).toHaveLength(1);
    expect(hitsOf('b.example')).toHaveLength(0);
    // The registry decrypted the sealed secret and the client put it in the header the descriptor names.
    expect(hitsOf('a.example', '/pay')[0].headers['x-key']).toBe(SECRET_VALUE);
    // The initiation received the recorded connector and version (N10: no second routing) and the delay budget.
    expect(providerSpy).toHaveBeenLastCalledWith(expect.objectContaining({ id: paidId }), { connector: 'agga', version: 1 }, expect.objectContaining({ budget_ms: expect.any(Number) }));
    // Nothing of the secret anywhere.
    const all = JSON.stringify((await db.query(`SELECT * FROM payments WHERE id = $1`, [paidId])).rows) + JSON.stringify(co.body);
    expect(all).not.toContain(SECRET_VALUE);
  });

  it('a callback of the connector: only keep_fields are kept (N13), the reference is looked up by the connector column, another connector is refused', async () => {
    const applied = await billing.applyResult(
      { provider_ref: paidRef, status: 'confirme' },
      { source: 'webhook', connector: 'agga', amount_minor: PRICE, currency: 'XAF', body: { reference: paidId, status: 'OK', amount: PRICE, name: 'Helene Nguessan', email: 'helene@exemple.com', phone: '+237690000001', nested: { secret: 'x' } } },
    );
    expect(applied.status).toBe('confirme');
    const raw = (await payment(paidId)).raw;
    expect(raw.events).toHaveLength(1);
    expect(raw.events[0].body).toEqual({ reference: paidId, status: 'OK', amount: PRICE });
    const text = JSON.stringify(raw);
    for (const pii of ['Helene', 'helene@exemple.com', '+237690000001', 'nested']) expect(text).not.toContain(pii);
    // The same reference sent by another connector finds nothing (the lookup is bound to the connector).
    await expect(billing.applyResult({ provider_ref: paidRef, status: 'confirme' }, { source: 'webhook', connector: 'aggb', body: {} })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const me = await http.get('/v1/subscriptions/current').set(as(paidPayer)).expect(200);
    expect(me.body.plan).toBe('pro');
  });

  it('a SIGNED callback of a database aggregator, through the integrations route, confirms the payment (and a wrong key or an unavailable aggregator is a 401)', async () => {
    const p = await payer();
    const co = await checkout(p).expect(201);
    const id = co.body.payment_id;
    const body = { reference: id, id: co.body.provider_ref, status: 'OK', amount: PRICE, name: 'Helene', email: 'h@x.y' };
    await http.post('/v1/connectors/agga/payment').set({ 'x-agg-key': 'wrong' }).send(body).expect(401);
    expect((await payment(id)).status).toBe('en_attente');
    await http.post('/v1/connectors/agga/payment').set({ 'x-agg-key': SECRET_VALUE }).send(body).expect(200);
    const row = await payment(id);
    expect(row.status).toBe('confirme');
    expect(row.connector).toBe('agga');
    expect(JSON.stringify(row.raw)).not.toContain('Helene');
    expect((await http.get('/v1/subscriptions/current').set(as(p)).expect(200)).body.plan).toBe('pro');
    // A replay of the same signed callback changes nothing (dedupe) ; an amount that differs is journaled and ignored.
    await http.post('/v1/connectors/agga/payment').set({ 'x-agg-key': SECRET_VALUE }).send(body).expect(200);
    const other = await payer();
    const co2 = await checkout(other).expect(201);
    await http.post('/v1/connectors/agga/payment').set({ 'x-agg-key': SECRET_VALUE }).send({ reference: co2.body.payment_id, id: co2.body.provider_ref, status: 'OK', amount: 1 }).expect(200);
    expect((await payment(co2.body.payment_id)).status).toBe('en_attente');
    // A callback sent to ANOTHER aggregator for this payment is refused (the lookup is bound to the connector).
    await http.post('/v1/connectors/aggb/payment').set({ 'x-agg-key': SECRET_VALUE }).send({ reference: co2.body.payment_id, id: co2.body.provider_ref, status: 'OK', amount: PRICE }).expect(200);
    expect((await payment(co2.body.payment_id)).status).toBe('en_attente'); // acknowledged and ignored: not that connector's payment
  });

  it('a test payment (purpose = test) goes the whole way EXCEPT the rights', async () => {
    const p = await payer();
    const id = randomUUID();
    await db.query(
      `INSERT INTO payments (id, payer_type, payer_id, purpose, amount_minor, currency, method, phone, provider_ref, status, connector, connector_version, country, created_by)
       VALUES ($1, 'user', $2, 'test', 200, 'XAF', 'mtn_momo', '+237690000001', 'TEST-1', 'en_attente', 'agga', 1, 'CM', $2)`,
      [id, p.id],
    );
    const r = await billing.applyResult({ payment_id: id, status: 'confirme' }, { source: 'webhook', connector: 'agga', amount_minor: 200, currency: 'XAF', body: { reference: id, status: 'OK' } });
    expect(r.status).toBe('confirme');
    expect((await db.query(`SELECT count(*)::int AS n FROM subscriptions WHERE account_id = $1`, [p.id])).rows[0].n).toBe(0);
    expect((await http.get('/v1/subscriptions/current').set(as(p)).expect(200)).body.plan).not.toBe('pro');
    // It does not hold PAY-OPEN either: the payer can pay for real.
    await checkout(p).expect(201);
  });

  it('suspending an aggregator sends the NEXT new payment to the next route; a payment already started stays with its aggregator (status, version)', async () => {
    const stays = await payer();
    const co = await checkout(stays).expect(201);
    const suspendedRes = await http.post(`${AGG}/agga/suspend`).set(as(A)).send({ reason: 'bascule de test' }).expect(200);
    expect(suspendedRes.body.state).toBe('suspendu');
    const next = await payer();
    const co2 = await checkout(next).expect(201);
    expect((await payment(co2.body.payment_id)).connector).toBe('aggb');
    expect(hitsOf('b.example', '/pay')).toHaveLength(1);
    // The payment of `a` is queried on `a` (status continues during a suspension), never on `b`.
    const statusHits = hitsOf('b.example', '/status/').length;
    const checked = await http.post(`/v1/admin/payments/${co.body.payment_id}/check`).set(as(A)).expect(200);
    expect(checked.body).toMatchObject({ checked: true, status: 'confirme' });
    expect(hitsOf('a.example', '/status/')).toHaveLength(1);
    expect(hitsOf('b.example', '/status/')).toHaveLength(statusHits);
    await http.post(`${AGG}/agga/resume`).set(as(A)).send({ reason: 'fin de la bascule' }).expect(200);
    const back = await payer();
    expect((await payment((await checkout(back).expect(201)).body.payment_id)).connector).toBe('agga');
  });

  it('global halt: 422 PAY-SUSPENDED BEFORE any call and without a payment row; once resumed the same payer pays (PAY-OPEN never held)', async () => {
    const p = await payer();
    const rowsBefore = (await db.query(`SELECT count(*)::int AS n FROM payments`)).rows[0].n;
    const callsBefore = hits.length;
    const halted = await http.post(`${R}/halt`).set(as(A)).send({ reason: 'arret de test' }).expect(200);
    expect(halted.body.halted).toMatchObject({ by: A.id, reason: 'arret de test' });
    const r = await checkout(p).expect(422);
    expect(r.body.error).toMatchObject({ code: 'BUSINESS_RULE', details: { rule: 'PAY-SUSPENDED', method: 'mtn_momo' } });
    expect((await db.query(`SELECT count(*)::int AS n FROM payments`)).rows[0].n).toBe(rowsBefore);
    expect(hits.length).toBe(callsBefore);
    // Callbacks, statuses and refunds go on during a halt: the status of a payment is still read.
    await http.get(R).set(as(OPS)).expect(200);
    await http.post(`${R}/halt`).set(as(A)).send({ reason: 'deja arrete' }).expect(200); // idempotent
    await http.post(`${R}/resume`).set(as(A)).send({ reason: 'fin de l arret' }).expect(200);
    const ok = await checkout(p).expect(201);
    expect((await payment(ok.body.payment_id)).connector).toBe('agga');
    expect((await db.query(`SELECT action FROM audit_log WHERE entity = 'payment_routing' AND action IN ('arret_global', 'reprise_globale') ORDER BY at`)).rows.map((x) => x.action)).toEqual(['arret_global', 'reprise_globale']);
  });

  it('a halt written by ANOTHER instance (SQL + generation) is effective here within 2 s, and so is its end', async () => {
    const p = await payer();
    await db.query(`UPDATE payment_routing_settings SET halted_at = now(), halted_by = $1, halted_reason = 'autre instance'`, [A.id]);
    await bump();
    let t0 = Date.now();
    let status = 0;
    for (let i = 0; i < 40 && status !== 422; i++) {
      const r = await checkout(p, { id: randomUUID() });
      status = r.status;
      if (status !== 422) await sleep(100);
    }
    expect(status).toBe(422);
    expect(Date.now() - t0).toBeLessThanOrEqual(2500);
    await db.query(`UPDATE payment_routing_settings SET halted_at = NULL, halted_by = NULL, halted_reason = NULL`);
    await bump();
    const q = await payer();
    t0 = Date.now();
    status = 0;
    for (let i = 0; i < 40 && status !== 201; i++) {
      const r = await checkout(q, { id: randomUUID() });
      status = r.status;
      if (status !== 201) await sleep(100);
    }
    expect(status).toBe(201);
    expect(Date.now() - t0).toBeLessThanOrEqual(2500);
  });
});

describe('limits (X12): per transaction before the row, daily cap under the advisory lock', () => {
  it('an amount outside the limits of the only route is PAY-LIMIT with the bounds, before any call and without a row', async () => {
    await seedAggregator('small', 'a.example', { limits: { currency: 'XAF', min_amount_minor: 100, max_amount_minor: PRICE - 1 } });
    expect((await routing([route('small', 'mtn_momo', 1)])).status).toBe(200);
    const p = await payer();
    const rows = (await db.query(`SELECT count(*)::int AS n FROM payments`)).rows[0].n;
    const calls = hits.length;
    const r = await checkout(p).expect(422);
    expect(r.body.error.details).toMatchObject({ rule: 'PAY-LIMIT', method: 'mtn_momo', min: { amount_minor: 100, currency: 'XAF' }, max: { amount_minor: PRICE - 1, currency: 'XAF' } });
    expect((await db.query(`SELECT count(*)::int AS n FROM payments`)).rows[0].n).toBe(rows);
    expect(hits.length).toBe(calls);
    // GET /plans tells the payer the bounds.
    const plans = await http.get('/v1/plans?country=CM').expect(200);
    expect(plans.body.payment_methods.find((m: { code: string }) => m.code === 'mtn_momo')).toMatchObject({ min: { amount_minor: 100, currency: 'XAF' }, max: { amount_minor: PRICE - 1, currency: 'XAF' } });
  });

  it('daily cap: five simultaneous checkouts for room for two give exactly two payments; the others end `echoue` (limit) and never hold PAY-OPEN', async () => {
    await seedAggregator('capped', 'b.example', { limits: { currency: 'XAF', daily_payin_minor: PRICE * 2, day_tz: 'Africa/Douala' } });
    expect((await routing([route('capped', 'mtn_momo', 1)])).status).toBe(200);
    const payers = await Promise.all([payer(), payer(), payer(), payer(), payer()]);
    const ids = payers.map(() => randomUUID());
    const payCalls = hitsOf('b.example', '/pay').length;
    const results = await Promise.all(payers.map((p, i) => checkout(p, { id: ids[i] })));
    const ok = results.filter((r) => r.status === 201);
    const refused = results.filter((r) => r.status === 422);
    expect(ok).toHaveLength(2);
    expect(refused).toHaveLength(3);
    for (const r of refused) expect(r.body.error.details).toMatchObject({ rule: 'PAY-LIMIT', method: 'mtn_momo', daily_remaining: { amount_minor: 0, currency: 'XAF' } });
    const rows = (await db.query(`SELECT status, raw->>'error_code' AS code FROM payments WHERE connector = 'capped' ORDER BY created_at`)).rows;
    expect(rows.filter((r) => r.status === 'en_attente')).toHaveLength(2);
    expect(rows.filter((r) => r.status === 'echoue' && r.code === 'limit')).toHaveLength(3);
    expect(hitsOf('b.example', '/pay')).toHaveLength(payCalls + 2); // the refused ones never reached the aggregator
    // Room again (one of the two paid fails): the SAME payer whose payment was refused pays now, PAY-OPEN does not hold him.
    const lostAt = results.findIndex((r) => r.status === 422);
    await db.query(`UPDATE payments SET status = 'echoue' WHERE id = $1`, [ok[0].body.payment_id]);
    await checkout(payers[lostAt], { id: randomUUID() }).expect(201);
    // The replay of the refused id answers the same refusal (a refused payment is a payment that ended `echoue`), not a new attempt.
    const replayed = await checkout(payers[lostAt], { id: ids[lostAt] }).expect(422);
    expect(replayed.body.error.details).toMatchObject({ rule: 'PAY-LIMIT', method: 'mtn_momo', replayed: true });
  });
});

describe('circuit breaker without fallback (D4, Q-PAY-18)', () => {
  it('opens on the failure ratio and then fails fast (PAY-SUSPENDED) WITHOUT calling the aggregator and WITHOUT sending the payment to the next route', async () => {
    await seedAggregator('flaky', 'a.example');
    await seedAggregator('spare', 'b.example');
    behaviour['a.example'] = '503';
    expect((await routing([route('flaky', 'mtn_momo', 1), route('spare', 'mtn_momo', 2)], { settings: { breaker_min_calls: 2, breaker_failure_ratio_pct: 50, breaker_window_s: 300, breaker_open_s: 60 } })).status).toBe(200);
    const flakyBefore = hitsOf('a.example', '/pay').length;
    const spareBefore = hitsOf('b.example', '/pay').length;
    for (let i = 0; i < 2; i++) {
      const p = await payer();
      const r = await checkout(p).expect(422);
      expect(r.body.error.details).toMatchObject({ rule: 'PAY-PENDING', status: 'en_attente', error_code: 'inconnu' });
      expect((await payment(r.body.error.details.payment_id)).raw).toMatchObject({ outcome: 'inconnu' });
    }
    expect(hitsOf('a.example', '/pay')).toHaveLength(flakyBefore + 2);
    const p3 = await payer();
    const fast = await checkout(p3).expect(422);
    expect(fast.body.error.details).toMatchObject({ rule: 'PAY-SUSPENDED', method: 'mtn_momo' });
    expect(hitsOf('a.example', '/pay')).toHaveLength(flakyBefore + 2); // no call
    expect(hitsOf('b.example', '/pay')).toHaveLength(spareBefore); // no fallback
    expect((await db.query(`SELECT count(*)::int AS n FROM payments WHERE payer_id = $1`, [p3.id])).rows[0].n).toBe(0);
    // The administrator's switch is the way out: suspend the failing aggregator, the next route takes new payments.
    await http.post(`${AGG}/flaky/suspend`).set(as(A)).send({ reason: 'bascule manuelle' }).expect(200);
    const p4 = await payer();
    expect((await payment((await checkout(p4).expect(201)).body.payment_id)).connector).toBe('spare');
    behaviour['a.example'] = 'ok';
  });
});

describe('m-11: an open breaker shows the payer his own open payment (409 PAY-OPEN), not "unavailable"', () => {
  it('the payer who already has an open payment and taps again gets 409 PAY-OPEN; any other payer gets 422 PAY-SUSPENDED', async () => {
    expect((await routing([route('agga', 'mtn_momo', 1)])).status).toBe(200);
    const p = await payer();
    const first = await checkout(p).expect(201);
    const breaker = app.get(require('../src/billing/aggregators/payment-breaker').PaymentBreaker);
    const settings = { breaker_window_s: 300, breaker_min_calls: 2, breaker_failure_ratio_pct: 50, breaker_open_s: 60, initiate_budget_s: 25 };
    await breaker.reset('agga'); // the window holds the successes of the earlier tests: start from zero
    for (let i = 0; i < 3; i++) await breaker.record('agga', 'indisponible', settings);
    try {
      const again = await checkout(p, { id: randomUUID() }).expect(409);
      expect(again.body.error.details).toMatchObject({ rule: 'PAY-OPEN', payment_id: first.body.payment_id });
      const other = await checkout(await payer()).expect(422);
      expect(other.body.error.details).toMatchObject({ rule: 'PAY-SUSPENDED', method: 'mtn_momo' });
    } finally {
      await breaker.reset('agga');
    }
  });
});

describe('aggregator unavailable (D1): integrity, secret', () => {
  it('a tampered version (wrong HMAC) makes the aggregator unavailable: new payments PAY-SUSPENDED, the reason is shown, the other aggregators work', async () => {
    const h = await seedAggregator('tampered', 'a.example');
    const ok = await seedAggregator('healthy', 'b.example');
    expect((await routing([route('tampered', 'mtn_momo', 1), route('healthy', 'orange_money', 1)])).status).toBe(200);
    await checkout(await payer()).expect(201);
    await db.query(`UPDATE payment_aggregator_versions SET integrity = $2 WHERE id = $1`, [h.versionId, '0'.repeat(64)]);
    await bump();
    await sleep(2100);
    const r = await checkout(await payer()).expect(422);
    expect(r.body.error.details.rule).toBe('PAY-SUSPENDED');
    const list = (await http.get(AGG).set(as(OPS)).expect(200)).body.data;
    expect(list.find((x: { code: string }) => x.code === 'tampered').unavailable).toMatchObject({ reason: 'integrite_invalide' });
    expect(list.find((x: { code: string }) => x.code === 'healthy').unavailable).toBeNull();
    expect((await payment((await checkout(await payer(), { method: 'orange_money' }).expect(201)).body.payment_id)).connector).toBe('healthy');
    void ok;
  });

  it('an undecryptable secret makes it unavailable (secret_indechiffrable); a repaired envelope brings it back', async () => {
    const s = await seedAggregator('badsecret', 'a.example');
    expect((await routing([route('badsecret', 'mtn_momo', 1)])).status).toBe(200);
    await checkout(await payer()).expect(201);
    const good = (await db.query(`SELECT envelope FROM payment_aggregator_secrets WHERE aggregator_id = $1`, [s.id])).rows[0].envelope as string;
    const parts = good.split('.');
    parts[2] = Buffer.alloc(12, 7).toString('base64url'); // another IV for the wrapped DEK: authentication fails
    await db.query(`UPDATE payment_aggregator_secrets SET envelope = $2 WHERE aggregator_id = $1`, [s.id, parts.join('.')]);
    await bump();
    await sleep(2100);
    await checkout(await payer()).expect(422);
    const list = (await http.get(AGG).set(as(OPS)).expect(200)).body.data;
    expect(list.find((x: { code: string }) => x.code === 'badsecret').unavailable).toMatchObject({ reason: 'secret_indechiffrable' });
    await db.query(`UPDATE payment_aggregator_secrets SET envelope = $2 WHERE aggregator_id = $1`, [s.id, good]);
    await bump();
    await sleep(2100);
    await checkout(await payer()).expect(201);
    expect((await http.get(AGG).set(as(OPS)).expect(200)).body.data.find((x: { code: string }) => x.code === 'badsecret').unavailable).toBeNull();
  });
});

describe('M3: the daily reconciliation looks at every code of the day, not only the loaded ones', () => {
  it('an archived aggregator with payments of the day and an unavailable one are reported in non_verifies and the report is incomplete', async () => {
    const gone = await seedAggregator('gone', 'a.example');
    const p = await payer();
    await db.query(
      `INSERT INTO payments (id, payer_type, payer_id, purpose, amount_minor, currency, method, phone, provider_ref, status, connector, connector_version, country, created_by)
       VALUES ($1, 'user', $2, 'abonnement', 2500, 'XAF', 'mtn_momo', '+237690000001', 'GONE-1', 'confirme', 'gone', 1, 'CM', $2)`,
      [randomUUID(), p.id],
    );
    await db.query(`UPDATE payment_aggregators SET state = 'archive', active_version = NULL WHERE id = $1`, [gone.id]);
    await bump();
    await sleep(2100);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Douala' }).format(new Date());
    const r = await http.post('/v1/admin/payments/reconciliations').set(as(A)).send({ day: today }).expect(200);
    const codes = r.body.non_verifies.map((x: { connector: string }) => x.connector);
    expect(codes).toContain('gone');
    expect(r.body.non_verifies.find((x: { connector: string }) => x.connector === 'gone').raison).toMatch(/archive/);
    expect(r.body.complet).toBe(false);
    // The aggregator made unavailable by the integrity test is reported with its reason, never checked through the file.
    expect(codes).toContain('tampered');
    expect(r.body.non_verifies.find((x: { connector: string }) => x.connector === 'tampered').raison).toMatch(/indisponible \(integrite_invalide\)/);
  });
});

describe('a payment stays with the version that initiated it (D5)', () => {
  it('a new active version retires the old one; the open payment keeps being served by the RETIRED version, new payments use the new one', async () => {
    const seeded = await seedAggregator('versioned', 'a.example');
    expect((await routing([route('versioned', 'mtn_momo', 1)])).status).toBe(200);
    const old = await payer();
    const co = await checkout(old).expect(201);
    const old2 = await payer();
    const co1b = await checkout(old2).expect(201);
    expect(await payment(co.body.payment_id)).toMatchObject({ connector: 'versioned', connector_version: 1 });
    // Version 2 lives on ANOTHER host and reads the callback key from ANOTHER header: any call that reaches b.example, or any callback that
    // needs the v2 header, would show that version 2 served a payment of version 1. Version 1 is retired.
    const d2 = descriptor('b.example', { inboundName: 'x-agg-key-v2' });
    const v2 = await insertVersion(seeded.id, 2, d2, { api_key: 1 });
    await db.query(`UPDATE payment_aggregator_versions SET state = 'retiree', retired_at = now() WHERE id = $1`, [seeded.versionId]);
    await submitApproveActivate(seeded.id, 2, v2, d2, { api_key: 1 });
    await db.query(`UPDATE payment_aggregators SET active_version = 2 WHERE id = $1`, [seeded.id]);
    await bump();
    await sleep(2100);
    const hitsBeforeV2 = { b: hitsOf('b.example', '/pay').length };
    const fresh = await payer();
    const co2 = await checkout(fresh).expect(201);
    expect(await payment(co2.body.payment_id)).toMatchObject({ connector: 'versioned', connector_version: 2 });
    // A callback for the NEW payment is verified by the active version (its own header).
    const cb2 = { reference: co2.body.payment_id, id: co2.body.provider_ref, status: 'OK', amount: PRICE };
    await http.post('/v1/connectors/versioned/payment').set({ 'x-agg-key-v2': SECRET_VALUE }).send(cb2).expect(200);
    expect((await payment(co2.body.payment_id)).status).toBe('confirme');
    const loaded = await registry.connectorFor('versioned', 1);
    expect(loaded).toMatchObject({ code: 'versioned', version: 1 });
    expect((await registry.current()).versions.has('versioned@1')).toBe(true); // kept: an open payment refers to it
    const verifiers = await registry.verifiers('versioned');
    expect(verifiers.map((v: { version: number }) => v.version)).toEqual([2, 1]); // a callback is verified by the active version, then by the retired one
    expect(hitsOf('b.example', '/pay')).toHaveLength(1 + hitsBeforeV2.b); // the new payment (v2) went to b.example, and only it
    const statusA = hitsOf('a.example', '/status/').length;
    const statusB = hitsOf('b.example', '/status/').length;
    const checked = await http.post(`/v1/admin/payments/${co.body.payment_id}/check`).set(as(A)).expect(200);
    expect(checked.body.status).toBe('confirme');
    // The status of the v1 payment was asked of a.example (+1) and NOT of b.example (the host of the active version): exact version.
    expect(hitsOf('a.example', '/status/')).toHaveLength(statusA + 1);
    expect(hitsOf('b.example', '/status/')).toHaveLength(statusB);
    // A callback of the v1 payment carries the v1 header name: only the RETIRED version (kept for its open payments) can verify it.
    const cb = { reference: co1b.body.payment_id, id: co1b.body.provider_ref, status: 'OK', amount: PRICE };
    await http.post('/v1/connectors/versioned/payment').set({ 'x-agg-key': SECRET_VALUE }).send(cb).expect(200);
    expect((await payment(co1b.body.payment_id)).status).toBe('confirme');
    // A version that no open payment refers to is not kept but is loaded on demand.
    await db.query(`UPDATE payments SET status = 'confirme' WHERE id = $1`, [co.body.payment_id]);
    await bump();
    await sleep(2100);
    expect((await registry.current()).versions.has('versioned@1')).toBe(false);
    expect(await registry.connectorFor('versioned', 1)).toMatchObject({ version: 1 });
  });
});

describe('X4: status requests of one payment keep their minimal interval (check -> 429)', () => {
  it('the second check within min_interval_s gets 429 PAY-STATUS-TOO-SOON with retry_after_s; the first goes through', async () => {
    pendingStatus.add('slow.example');
    await seedAggregator('slowstatus', 'slow.example', { status: { min_interval_s: 30 } });
    expect((await routing([route('slowstatus', 'mtn_momo', 1)])).status).toBe(200);
    const co = await checkout(await payer()).expect(201);
    const calls = hitsOf('slow.example', '/status/').length;
    const first = await http.post(`/v1/admin/payments/${co.body.payment_id}/check`).set(as(A)).expect(200);
    expect(first.body).toMatchObject({ checked: true, outcome: 'still_pending', status: 'en_attente' });
    expect(hitsOf('slow.example', '/status/')).toHaveLength(calls + 1);
    const second = await http.post(`/v1/admin/payments/${co.body.payment_id}/check`).set(as(OPS)).expect(429);
    expect(second.body.error).toMatchObject({ code: 'RATE_LIMITED', details: { rule: 'PAY-STATUS-TOO-SOON', retry_after_s: expect.any(Number) } });
    expect(second.body.error.details.retry_after_s).toBeGreaterThanOrEqual(1);
    expect(second.body.error.details.retry_after_s).toBeLessThanOrEqual(30);
    expect(hitsOf('slow.example', '/status/')).toHaveLength(calls + 1); // not sent
    // The scheduler honours the same interval: nothing is sent for it either.
    const ops = app.get(require('../src/billing/payment-ops.service').PaymentOpsService);
    expect(await ops.checkOne(await db.query(`SELECT * FROM payments WHERE id = $1`, [co.body.payment_id]).then((r) => Object.assign(new (require('../src/database/entities').Payment)(), r.rows[0])))).toBe('still_pending');
    expect(hitsOf('slow.example', '/status/')).toHaveLength(calls + 1);
  });
});

describe('card flow: payer fields are normalised, sent, never kept (X7, X8)', () => {
  it('GET /plans says what the payer must give; the checkout refuses a missing or invalid field and passes the NORMALISED value in memory only', async () => {
    await seedAggregator('carte', 'b.example', {
      redirect: true,
      methods: {
        mtn_momo: {
          redirect: true,
          payer_fields: [{ name: 'payer_name', normalize: 'ascii_alnum_space', format: 'ascii_alnum_space', min_length: 2, max_length: 60 }, { name: 'payer_email', normalize: 'lower_trim', format: 'email' }],
        },
      },
    });
    expect((await routing([route('carte', 'mtn_momo', 1)])).status).toBe(200);
    // Q-PAY-33: a client that does not declare payer_fields and redirect never sees this method, and the checkout refuses it before any insertion.
    const old = await http.get('/v1/plans?country=CM').expect(200);
    expect(old.body.payment_methods.find((m: { code: string }) => m.code === 'mtn_momo')).toBeUndefined();
    expect(String(old.headers.vary).toLowerCase()).toContain('x-rf-client-capabilities');
    const half = await http.get('/v1/plans?country=CM').set('x-rf-client-capabilities', 'REDIRECT').expect(200);
    expect(half.body.payment_methods.find((m: { code: string }) => m.code === 'mtn_momo')).toBeUndefined();
    const caps = 'Payer_Fields, redirect, inconnue';
    const plans = capture.keep('get', '/v1/plans?country=CM', await http.get('/v1/plans?country=CM').set('x-rf-client-capabilities', caps).expect(200), { 'x-rf-client-capabilities': caps });
    expect(plans.body.payment_methods.find((m: { code: string }) => m.code === 'mtn_momo')).toMatchObject({ payer_fields: ['payer_name', 'payer_email'], redirect: true });
    const stranger = await payer();
    const refused = capture.keep('post', '/v1/subscriptions/checkout', await http.post('/v1/subscriptions/checkout').set(as(stranger)).send({ account_type: 'user', account_id: stranger.id, plan: 'pro', period: 'monthly', method: 'mtn_momo', phone: '+237690000001', payer_name: 'Serge K', payer_email: 'serge@exemple.com' }).expect(422));
    expect(refused.body.error).toMatchObject({ code: 'BUSINESS_RULE', details: { rule: 'PAY-CLIENT-CAPABILITY', method: 'mtn_momo', missing: ['payer_fields', 'redirect'] } });
    expect((await db.query(`SELECT count(*)::int AS n FROM payments WHERE payer_id = $1`, [stranger.id])).rows[0].n).toBe(0);
    const p = await payer();
    const missing = await checkout(p).expect(422);
    expect(missing.body.error).toMatchObject({ code: 'VALIDATION_ERROR', fields: { payer_name: expect.any(String), payer_email: expect.any(String) } });
    expect((await db.query(`SELECT count(*)::int AS n FROM payments WHERE payer_id = $1`, [p.id])).rows[0].n).toBe(0);
    const bad = await checkout(p, { payer_name: '!!', payer_email: 'serge@exemple.com' }).expect(422);
    expect(bad.body.error.fields).toHaveProperty('payer_name');
    const ok = await checkout(p, { payer_name: 'Hélène N\'Guessan', payer_email: 'Serge@Exemple.COM' }).expect(201);
    expect(providerSpy).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ payer_name: 'Helene N Guessan', payer_email: 'serge@exemple.com' }));
    // Never kept: not in the payment, not in its journal, not in the answer, not in audit_log.
    const dump =
      JSON.stringify((await db.query(`SELECT * FROM payments WHERE id = $1`, [ok.body.payment_id])).rows) +
      JSON.stringify(ok.body) +
      JSON.stringify((await db.query(`SELECT * FROM audit_log`)).rows);
    for (const pii of ['Helene', 'Guessan', 'serge@exemple.com', 'Serge@Exemple']) expect(dump).not.toContain(pii);
  });

  it('M5: the payment page (its token is in the query) is sealed in the payment, served again ONLY to its creator while it is open, purged when it closes, and the aggregator is never called again', async () => {
    const p = await payer();
    const body = { payer_name: 'Serge K', payer_email: 'serge@exemple.com', id: randomUUID() };
    const first = await checkout(p, body).expect(201);
    const url = first.body.redirect_url as string;
    expect(url).toMatch(/^https:\/\/pay\.b\.example\/p\?token=TOK-\d+-SESSION$/);
    const row = await payment(first.body.payment_id);
    // At rest: sealed with the box (AAD = the payment id), no clear token anywhere in the payment.
    expect(row.raw.redirect_enc).toMatchObject({ kid: 'k1', envelope: expect.stringMatching(/^rfsb1\./) });
    expect(JSON.stringify(row)).not.toContain('TOK-');
    expect(row.raw).not.toHaveProperty('redirect_url');
    const calls = hitsOf('b.example', '/pay').length;
    // Replay by the creator: the FULL page again, no second initiation.
    const replay = await checkout(p, body).expect(201);
    expect(replay.body).toMatchObject({ payment_id: first.body.payment_id, replayed: true, redirect_url: url });
    expect(hitsOf('b.example', '/pay')).toHaveLength(calls);
    // Another user learns nothing (404, no URL), even knowing the id.
    const other = await payer();
    const stolen = await checkout(other, body);
    expect(stolen.status).toBe(404);
    expect(JSON.stringify(stolen.body)).not.toContain('TOK-');
    // The payment closes: the URL is gone from the payment and from the replay.
    await billing.applyResult({ payment_id: first.body.payment_id, status: 'confirme' }, { source: 'webhook', connector: 'carte', amount_minor: PRICE, currency: 'XAF', body: {} });
    const done = await payment(first.body.payment_id);
    expect(done.status).toBe('confirme');
    expect(done.raw).not.toHaveProperty('redirect_enc');
    const closed = await checkout(p, body);
    expect(JSON.stringify(closed.body)).not.toContain('TOK-');
    expect(closed.body).not.toHaveProperty('redirect_url');
  });
});

describe('m-10: the sealed payment page is purged on echoue and on a_verifier, and never written back after a fast callback', () => {
  const sealed = async (id: string) => (await payment(id)).raw.redirect_enc;

  it('webhook failure (echoue) removes it; the status poll flagging a_verifier removes it; a replay then shows no URL', async () => {
    // The card aggregator of the M5 test is still routed for mtn_momo.
    const failed = await checkout(await payer(), { payer_name: 'Serge K', payer_email: 'serge@exemple.com' }).expect(201);
    expect(await sealed(failed.body.payment_id)).toBeDefined();
    await billing.applyResult({ payment_id: failed.body.payment_id, status: 'echoue' }, { source: 'webhook', connector: 'carte', body: {} });
    expect((await payment(failed.body.payment_id)).status).toBe('echoue');
    expect(await sealed(failed.body.payment_id)).toBeUndefined();

    const flagged = await checkout(await payer(), { payer_name: 'Serge K', payer_email: 'serge@exemple.com' }).expect(201);
    expect(await sealed(flagged.body.payment_id)).toBeDefined();
    // A payment without a recorded version for a code the database holds can never be served: the poll flags it a_verifier at once.
    await db.query(`UPDATE payments SET connector_version = NULL WHERE id = $1`, [flagged.body.payment_id]);
    const ops = app.get(require('../src/billing/payment-ops.service').PaymentOpsService);
    const row = await db.query(`SELECT * FROM payments WHERE id = $1`, [flagged.body.payment_id]).then((r) => Object.assign(new (require('../src/database/entities').Payment)(), r.rows[0]));
    expect(await ops.checkOne(row)).toBe('flagged');
    const after = await payment(flagged.body.payment_id);
    expect(after.status).toBe('a_verifier');
    expect(after.raw.redirect_enc).toBeUndefined();
  });

  it('a callback that closes the payment BEFORE the initiation is recorded: the page is not written back (conditional merge on the row)', async () => {
    const id = randomUUID();
    const p = await payer();
    await db.query(
      `INSERT INTO payments (id, payer_type, payer_id, purpose, plan, period, amount_minor, currency, method, phone, status, connector, connector_version, country, created_by)
       VALUES ($1, 'user', $2, 'abonnement', 'pro', 'mensuel', $3, 'XAF', 'mtn_momo', '+237690000001', 'confirme', 'carte', 1, 'CM', $2)`,
      [id, p.id, PRICE],
    );
    const settle = (billing as unknown as { settle: (i: string, set: object, raw: object, c?: string) => Promise<void> }).settle.bind(billing);
    await settle(id, { status: 'en_attente', provider_ref: 'late' }, { outcome: 'accepte', redirect_enc: { kid: 'k1', envelope: 'rfsb1.x.y.z.t.u' } }, 'carte');
    const row = await payment(id);
    expect(row.status).toBe('confirme');
    expect(row.raw.redirect_enc).toBeUndefined();
    expect(row.raw.outcome).toBe('accepte');
  });
});

describe('manual refund (B-06, pilot decision of the PO)', () => {
  let confirmedId: string;
  let openId: string;
  beforeAll(async () => {
    expect((await routing([route('agga', 'mtn_momo', 1)])).status).toBe(200);
    const p = await payer();
    const co = await checkout(p).expect(201);
    confirmedId = co.body.payment_id;
    await billing.applyResult({ payment_id: confirmedId, status: 'confirme' }, { source: 'webhook', connector: 'agga', amount_minor: PRICE, currency: 'XAF', body: { reference: confirmedId, status: 'OK', amount: PRICE } });
    openId = (await checkout(await payer()).expect(201)).body.payment_id;
  });
  const url = (id: string) => `/v1/admin/payments/${id}/manual-refund`;
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Douala' }).format(new Date());

  it('is for platform_admin only, validates the body, refuses a payment that is not confirmed (PAY-REFUND-STATUS)', async () => {
    const dto = { reason: 'Rembourse dans la console', external_ref: 'NK-REF-1', refunded_on: today() };
    await http.post(url(confirmedId)).set(as(OPS)).send(dto).expect(403);
    await http.post(url(confirmedId)).send(dto).expect(401);
    await http.post(url(confirmedId)).set(as(A)).send({ ...dto, reason: 'x' }).expect(422);
    await http.post(url(confirmedId)).set(as(A)).send({ ...dto, refunded_on: '2026-02-30' }).expect(422);
    await http.post(url(confirmedId)).set(as(A)).send({ ...dto, refunded_on: '2999-01-01' }).expect(422);
    await http.post(url(randomUUID())).set(as(A)).send(dto).expect(404);
    const open = await http.post(url(openId)).set(as(A)).send(dto).expect(422);
    expect(open.body.error.details).toMatchObject({ rule: 'PAY-REFUND-STATUS', status: 'en_attente' });
  });

  it('records confirme -> rembourse with its reference, journals it, is idempotent by external_ref and refuses another reference (409)', async () => {
    const dto = { reason: 'Rembourse dans la console', external_ref: 'NK-REF-1', refunded_on: today() };
    const r = await http.post(url(confirmedId)).set(as(A)).send(dto).expect(200);
    expect(r.body).toMatchObject({ id: confirmedId, status: 'rembourse', refund: { status: 'rembourse', manual: true, external_ref: 'NK-REF-1', refunded_on: today() } });
    const audit = (await db.query(`SELECT action, actor_id, diff FROM audit_log WHERE entity = 'payments' AND entity_id = $1 AND action = 'manual_refund'`, [confirmedId])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_id: A.id, diff: { reason: 'Rembourse dans la console', external_ref: 'NK-REF-1', amount_minor: PRICE } });
    // No call to the aggregator (nothing automatic in the pilot).
    expect(hitsOf('a.example', '/refund')).toHaveLength(0);
    const again = await http.post(url(confirmedId)).set(as(A)).send(dto).expect(200);
    expect(again.body.refund.external_ref).toBe('NK-REF-1');
    expect((await db.query(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id = $1 AND action = 'manual_refund'`, [confirmedId])).rows[0].n).toBe(1);
    const conflict = await http.post(url(confirmedId)).set(as(A)).send({ ...dto, external_ref: 'NK-REF-2' }).expect(409);
    expect(conflict.body.error.details.rule).toBe('PAY-REFUND-MANUAL-CONFLICT');
  });
});
