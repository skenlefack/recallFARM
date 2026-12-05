/**
 * EF-ABO-01, RG-PAR-04, ADR-017 D2/D5 (R-01 M1, I-07): the admin tests of an aggregator through the real API, and the whole cycle of an
 * aggregator WITHOUT any direct INSERT: create -> draft -> secrets -> POST test `connexion` -> submit -> approve (four eyes) -> activate.
 * The aggregator is FAKE (a replaced fetch of the registry: nothing leaves the process, never the real NOKASH). A paid test
 * (`paiement_plafonne`) moves real money: here it is asserted that it only ever reached the fake host.
 * Also R-01 minor 3: two concurrent manual refunds with the same external reference give one refund and one conflict.
 */
import { randomUUID } from 'crypto';
import { API, as, bootSecStack, markValidatorComplete, randomSecret, rule, s03Descriptor, SecStack, Who } from './sec-paiement-boot';

let s: SecStack;
let A: Who;
let B: Who;
let OPS: Who;
let FARMER: Who;
let registry: { useFetch(f: unknown): void; fetchIsFaked(): boolean };
let restoreValidator: () => void;

interface Hit {
  host: string;
  path: string;
}
const hits: Hit[] = [];
let probeAnswer: { status: number; body: unknown } = { status: 200, body: { status: 'OK' } };
/** m-6: holds the probes until `want` of them have arrived, so that two requests are both past the replay check before either records. */
let barrier: { want: number; seen: number; release: () => void; wait: Promise<void> } | null = null;
function holdProbes(want: number): void {
  let release = (): void => undefined;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
    setTimeout(resolve, 10_000); // never hang the suite: the assertions below then say what went wrong
  });
  barrier = { want, seen: 0, release, wait };
}

/** The fake aggregator: answers the probe and the payment request, records every host it was asked. */
const fakeFetch = async (input: unknown): Promise<Response> => {
  const u = new URL(String(input));
  hits.push({ host: u.host, path: u.pathname });
  if (u.pathname.endsWith('/probe') && barrier) {
    const b = barrier;
    if (++b.seen >= b.want) b.release();
    await b.wait;
  }
  if (u.pathname.endsWith('/probe')) return new Response(JSON.stringify(probeAnswer.body), { status: probeAnswer.status });
  if (u.pathname.endsWith('/pay')) return new Response(JSON.stringify({ status: 'OK', data: { id: 'FAKE-TEST-1' } }), { status: 200 });
  return new Response('{}', { status: 404 });
};

const CODE = 'cycle';
const withLimits = (): Record<string, unknown> => ({ ...s03Descriptor(), modes: { integration: { limits: { max_amount_minor: 1000, currency: 'XAF' } } } });
const test = (who: Who, body: Record<string, unknown>, code = CODE) => s.http.post(`${API}/${code}/tests`).set(as(who)).send({ id: randomUUID(), version: 1, ...body });
let phone = 237690071100;
/** 5 tests per minute and per administrator: one administrator per scenario. */
const newAdmin = () => s.login(`+${phone++}`, ['platform_admin']);

beforeAll(async () => {
  s = await bootSecStack({ PAYMENT_PROVIDER: 'connector' });
  /* eslint-disable-next-line @typescript-eslint/no-var-requires */
  const { PaymentRegistry } = require('../src/billing/aggregators/aggregator.registry');
  registry = s.app.get(PaymentRegistry);
  registry.useFetch(fakeFetch);
  A = await s.login('+237690071001', ['platform_admin']);
  B = await s.login('+237690071002', ['platform_admin']);
  OPS = await s.login('+237690071004', ['ops']);
  FARMER = await s.login('+237690071005');
  restoreValidator = markValidatorComplete(s);
}, 180_000);

afterAll(async () => {
  restoreValidator?.();
  await s?.close();
});

describe('R-01 M1: the cycle of an aggregator without any direct INSERT', () => {
  it('create -> draft with a mode and a cap -> both secrets by the API: no test yet, so submit is refused (PAY-AGG-TEST-REQUIRED)', async () => {
    await s.http.post(API).set(as(A)).send({ id: randomUUID(), code: CODE, label: 'Cycle', source: 'modele', template_code: 'demo' }).expect(201);
    await s.http.put(`${API}/${CODE}/versions/1`).set(as(A)).send({ descriptor: withLimits(), mode: 'integration' }).expect(200);
    await s.http.put(`${API}/${CODE}/secrets/api_key`).set(as(A)).send({ version: 1, value: randomSecret() }).expect(204);
    await s.http.put(`${API}/${CODE}/secrets/hook_key`).set(as(A)).send({ version: 1, value: randomSecret() }).expect(204);
    expect(rule(await s.http.post(`${API}/${CODE}/versions/1/submit`).set(as(A)).expect(422))).toBe('PAY-AGG-TEST-REQUIRED');
  });

  it('rights and shape of the route: anonymous 401, a farmer 403, an unknown field or kind 422, an unknown aggregator or version 404', async () => {
    await s.http.post(`${API}/${CODE}/tests`).send({ id: randomUUID(), kind: 'connexion', version: 1 }).expect(401);
    await test(FARMER, { kind: 'connexion' }).expect(403);
    await s.http.get(`${API}/${CODE}/tests`).set(as(FARMER)).expect(403);
    await s.http.get(`${API}/${CODE}/tests`).expect(401);
    const admin = await newAdmin();
    await test(admin, { kind: 'connexion', surprise: 1 }).expect(422);
    await test(admin, { kind: 'inconnu' }).expect(422);
    await test(admin, { kind: 'connexion', version: 0 }).expect(422);
    await test(admin, { kind: 'connexion', country: 'cm' }).expect(422);
    await test(admin, { kind: 'connexion', version: 9 }).expect(404);
    await test(admin, { kind: 'connexion' }, 'inconnu').expect(404);
    await s.http.get(`${API}/inconnu/tests`).set(as(OPS)).expect(404);
  });

  it('ops runs `connexion` and `solde`; the report is masked, written to payment_aggregator_tests (sha256 = fingerprint of the version), listed by GET', async () => {
    const before = hits.length;
    const r = await test(OPS, { kind: 'connexion' }).expect(200);
    expect(r.body).toMatchObject({ kind: 'connexion', version: 1, passed: true, ran_by: OPS.id, payment_id: null, steps: [{ name: 'probe', ok: true, http_status: 200, outcome: 'accepte' }] });
    expect(hits.slice(before).map((h) => h.path)).toEqual(['/api/probe']);
    const fingerprint = (await s.http.get(`${API}/${CODE}/versions/1`).set(as(A)).expect(200)).body.sha256 as string;
    expect(r.body.sha256).toBe(fingerprint);
    const rows = (await s.db.query(`SELECT id, kind, passed, sha256, ran_by, ran_at, steps FROM payment_aggregator_tests`)).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'connexion', passed: true, sha256: fingerprint, ran_by: OPS.id });
    expect(rows[0].id).toMatch(/^[0-9a-f-]{36}$/);
    const list = await s.http.get(`${API}/${CODE}/tests`).set(as(OPS)).expect(200);
    expect(list.body.data).toEqual([expect.objectContaining({ kind: 'connexion', version: 1, passed: true, sha256: fingerprint })]);
    // `solde` is not described by this descriptor: a clean 422, nothing recorded, nothing sent.
    const solde = await test(OPS, { kind: 'solde' }).expect(422);
    expect(rule(solde)).toBe('PAY-AGG-TEST-KIND');
    expect(hits.length).toBe(before + 1);
  });

  it('a failed probe is recorded as failed and does NOT unlock the submission', async () => {
    probeAnswer = { status: 503, body: { status: 'KO' } };
    const admin = await newAdmin();
    const r = await test(admin, { kind: 'connexion' }).expect(200);
    probeAnswer = { status: 200, body: { status: 'OK' } };
    expect(r.body.passed).toBe(false);
    expect(JSON.stringify(r.body)).not.toContain('KO');
    expect((await s.db.query(`SELECT count(*)::int AS n FROM payment_aggregator_tests WHERE passed = false`)).rows[0].n).toBe(1);
  });

  it('m-6: two simultaneous tests with the SAME id: both 200 with the same report (the loser gets the replay, not a 500), one row', async () => {
    const admin = await newAdmin();
    const id = randomUUID();
    const body = { id, kind: 'connexion', version: 1 };
    holdProbes(2);
    try {
      const [r1, r2] = await Promise.all([1, 2].map(() => s.http.post(`${API}/${CODE}/tests`).set(as(admin)).send(body)));
      expect(barrier?.seen).toBe(2); // both were past the replay check
      expect([r1.status, r2.status]).toEqual([200, 200]);
      expect(r2.body).toEqual(r1.body);
      expect(r1.body).toMatchObject({ id, kind: 'connexion', version: 1, passed: true });
    } finally {
      barrier = null;
    }
    expect((await s.db.query(`SELECT count(*)::int AS n FROM payment_aggregator_tests WHERE request_id = $1`, [id])).rows[0].n).toBe(1);
  });

  it('`paiement_plafonne`: ops gets 403 (real money), platform_admin on a draft gets 422 PAY-AGG-TEST-UNAPPROVED; no payment, no call', async () => {
    const before = hits.length;
    const body = { kind: 'paiement_plafonne', method: 'orange_money', phone: '+237690000001', country: 'CM', amount: { amount_minor: 200, currency: 'XAF' } };
    await test(OPS, body).expect(403);
    expect(rule(await test(await newAdmin(), body).expect(422))).toBe('PAY-AGG-TEST-UNAPPROVED');
    expect((await s.db.query(`SELECT count(*)::int AS n FROM payments WHERE purpose = 'test'`)).rows[0].n).toBe(0);
    expect(hits.length).toBe(before);
  });

  it('5 tests per minute and per administrator: the sixth is 429 with retry_after_s', async () => {
    const admin = await newAdmin();
    for (let i = 0; i < 5; i++) await test(admin, { kind: 'connexion' }).expect(200);
    const sixth = await test(admin, { kind: 'connexion' }).expect(429);
    expect(sixth.body.error.details.retry_after_s).toBeGreaterThan(0);
    // Another administrator is not affected.
    await test(await newAdmin(), { kind: 'connexion' }).expect(200);
  });

  it('submit (the test of THIS content exists) -> approve by another administrator (four eyes) -> activate: the aggregator is active', async () => {
    await s.http.post(`${API}/${CODE}/versions/1/submit`).set(as(A)).expect(200);
    // A wrote the version: A cannot approve.
    expect(rule(await s.http.post(`${API}/${CODE}/versions/1/approve`).set(as(A)).send({}).expect(422))).toBe('PAY-AGG-4YEUX');
    await s.http.post(`${API}/${CODE}/versions/1/approve`).set(as(B)).send({}).expect(200);
    const view = (await s.http.get(`${API}/${CODE}/versions/1`).set(as(A)).expect(200)).body;
    expect(view.state).toBe('approuvee');
    expect(view.tests.length).toBeGreaterThan(0);
  });

  it('`paiement_plafonne` on the APPROVED version through the fake aggregator: a payment `purpose = test` by the checkout path, no right granted, over the cap 422 PAY-LIMIT', async () => {
    const admin = await newAdmin();
    const body = { kind: 'paiement_plafonne', method: 'orange_money', phone: '+237690000001', country: 'CM' };
    const over = await test(admin, { ...body, amount: { amount_minor: 5000, currency: 'XAF' } }).expect(422);
    expect(rule(over)).toBe('PAY-LIMIT');
    const wrongCurrency = await test(admin, { ...body, amount: { amount_minor: 200, currency: 'EUR' } }).expect(422);
    expect(rule(wrongCurrency)).toBe('PAY-LIMIT');
    expect((await s.db.query(`SELECT count(*)::int AS n FROM payments WHERE purpose = 'test'`)).rows[0].n).toBe(0);
    const before = hits.length;
    const subsBefore = (await s.db.query(`SELECT count(*)::int AS n FROM subscriptions`)).rows[0].n;
    const id = randomUUID();
    const r = await s.http.post(`${API}/${CODE}/tests`).set(as(admin)).send({ id, kind: 'paiement_plafonne', version: 1, ...body, amount: { amount_minor: 200, currency: 'XAF' } }).expect(200);
    expect(r.body).toMatchObject({ kind: 'paiement_plafonne', version: 1, passed: true, steps: [{ name: 'initiate', ok: true, outcome: 'accepte' }] });
    expect(r.body.payment_id).toBe(id);
    const pay = (await s.db.query(`SELECT purpose, status, connector, connector_version, amount_minor, currency, payer_id, created_by, provider_ref, subscription_id FROM payments WHERE id = $1`, [id])).rows[0];
    expect(pay).toMatchObject({ purpose: 'test', status: 'en_attente', connector: CODE, connector_version: 1, amount_minor: 200, currency: 'XAF', payer_id: admin.id, provider_ref: 'FAKE-TEST-1', subscription_id: null });
    expect((await s.db.query(`SELECT count(*)::int AS n FROM subscriptions`)).rows[0].n).toBe(subsBefore);
    // Real money: the only host ever reached is the fake one, and the registry says its fetch is replaced.
    expect(registry.fetchIsFaked()).toBe(true);
    expect(hits.slice(before).map((h) => h.path)).toEqual(['/api/pay']);
    expect([...new Set(hits.map((h) => h.host))]).toEqual(['agg.example']);
    // A retried test (same id) is the same payment: the aggregator is not called again.
    await s.http.post(`${API}/${CODE}/tests`).set(as(admin)).send({ id, kind: 'paiement_plafonne', version: 1, ...body, amount: { amount_minor: 200, currency: 'XAF' } }).expect(200);
    expect(hits.slice(before).map((h) => h.path)).toEqual(['/api/pay']);
    expect((await s.db.query(`SELECT count(*)::int AS n FROM payments WHERE purpose = 'test'`)).rows[0].n).toBe(1);
  });

  it('activate: the aggregator is active and the version in service', async () => {
    await s.http.post(`${API}/${CODE}/versions/1/activate`).set(as(B)).send({ reason: 'mise en service e2e' }).expect(200);
    const fiche = (await s.http.get(`${API}/${CODE}`).set(as(OPS)).expect(200)).body;
    expect(fiche).toMatchObject({ code: CODE, state: 'actif' });
    // Still no direct INSERT anywhere: the three tests above were written by the executor only.
    expect((await s.db.query(`SELECT DISTINCT ran_by FROM payment_aggregator_tests ORDER BY 1`)).rows.length).toBeGreaterThan(1);
  });
});

describe('R-01 minor 3: external_ref of a manual refund is unique under concurrency', () => {
  it('two concurrent refunds with the same reference on two confirmed payments: ONE is recorded, the other is a conflict', async () => {
    const payer = await s.login('+237690071050');
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const id = randomUUID();
      ids.push(id);
      await s.db.query(
        `INSERT INTO payments (id, payer_type, payer_id, amount_minor, currency, method, status, paid_at, purpose, country) VALUES ($1, 'user', $2, 2500, 'XAF', 'orange_money', 'confirme', now(), 'abonnement', 'CM')`,
        [id, payer.id],
      );
    }
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Douala' }).format(new Date()); // the business day of the country, not the UTC day
    const refund = (id: string) => s.http.post(`/v1/admin/payments/${id}/manual-refund`).set(as(A)).send({ reason: 'Rembourse dans la console', external_ref: 'NK-CONCURRENT-1', refunded_on: day });
    const results = await Promise.all(ids.map((id) => refund(id)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(rule(results.find((r) => r.status === 409)!)).toBe('PAY-REFUND-REF-USED'); // BE-A02-7: the other payment's reference is used
    const used = (await s.db.query(`SELECT count(*)::int AS n FROM payments WHERE raw->'refund'->>'external_ref' = 'NK-CONCURRENT-1'`)).rows[0].n;
    expect(used).toBe(1);
  });
});
