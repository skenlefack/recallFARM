/**
 * BE-A02-16 (Q-PAY-34, EF-ABO-01, ADR-017 D5): a paid admin test names a version APPROVED but not active.
 *  - the daily cap counts the test itself (under lock, in the insert transaction): over it 422 PAY-LIMIT, payment `echoue`, no call;
 *  - the approved version loaded for the test never serves an ordinary payment: the checkout goes to the ACTIVE version;
 *  - the callback of the test payment is verified by the approved version (its own signature key).
 * The aggregator is FAKE (replaced fetch of the registry): nothing leaves the process.
 */
import { createHmac, randomUUID } from 'crypto';
import { ContractCapture } from './contract-capture';
import { API, as, bootSecStack, markValidatorComplete, randomSecret, s03Descriptor, SecStack, Who } from './sec-paiement-boot';

/** M-1, BE-A02-17: the 409 PAY-AGG-TEST-IN-PROGRESS and the 200 read back from the payment are checked against the fragment (test:contract). */
const capture = new ContractCapture('payment-test-version');

const CODE = 'cycle';
const R = '/v1/admin/payment-routing';
let s: SecStack;
let A: Who;
let B: Who;
let restore: () => void;
const hosts: string[] = [];
let n = 0;

const fakeFetch = async (input: unknown): Promise<Response> => {
  const u = new URL(String(input));
  hosts.push(u.host);
  if (u.pathname.endsWith('/probe')) return new Response('{"status":"OK"}', { status: 200 });
  if (u.pathname.endsWith('/pay') && payDown) return new Response('{"status":"KO"}', { status: 503 });
  if (u.pathname.endsWith('/pay')) return new Response(JSON.stringify({ status: 'OK', data: { id: `FAKE-${++n}` } }), { status: 200 });
  return new Response('{}', { status: 404 });
};
const descriptor = () => ({ ...s03Descriptor(), modes: { integration: { limits: { max_amount_minor: 5000, daily_payin_minor: 3000, currency: 'XAF' } } } });
const sign = (key: string, fields: Array<string | number>) => createHmac('sha256', key).update(fields.map(String).join(':')).digest('hex');
const testRun = (who: Who, v: number, amount = 200) =>
  s.http.post(`${API}/${CODE}/tests`).set(as(who)).send({ id: randomUUID(), kind: 'paiement_plafonne', version: v, method: 'orange_money', phone: '+237690000001', country: 'CM', amount: { amount_minor: amount, currency: 'XAF' } });
const row = async (id: string) => (await s.db.query(`SELECT * FROM payments WHERE id = $1`, [id])).rows[0];

/** The fake aggregator is down for /pay (an initiation that does not succeed). */
let payDown = false;
const HOOK_V1 = randomSecret();
const HOOK_V2 = randomSecret();

beforeAll(async () => {
  s = await bootSecStack({ PAYMENT_PROVIDER: 'connector', DEFAULT_COUNTRY: 'CM', PAYMENT_RECENT_GUARD_MIN: '0', CHECKOUT_THROTTLE_LIMIT: '100000' });
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  (s.app.get(require('../src/billing/aggregators/aggregator.registry').PaymentRegistry) as { useFetch(f: unknown): void }).useFetch(fakeFetch);
  A = await s.login('+237690091001', ['platform_admin']);
  B = await s.login('+237690091002', ['platform_admin']);
  restore = markValidatorComplete(s);
  // v1: created, secrets, connexion test, submitted by A, approved and ACTIVATED by B; routed for orange_money
  await s.http.post(API).set(as(A)).send({ id: randomUUID(), code: CODE, label: 'Cycle', source: 'modele', template_code: 'demo' }).expect(201);
  await s.http.put(`${API}/${CODE}/versions/1`).set(as(A)).send({ descriptor: descriptor(), mode: 'integration' }).expect(200);
  await s.http.put(`${API}/${CODE}/secrets/api_key`).set(as(A)).send({ version: 1, value: randomSecret() }).expect(204);
  await s.http.put(`${API}/${CODE}/secrets/hook_key`).set(as(A)).send({ version: 1, value: HOOK_V1 }).expect(204);
  await s.http.post(`${API}/${CODE}/tests`).set(as(A)).send({ id: randomUUID(), kind: 'connexion', version: 1 }).expect(200);
  await s.http.post(`${API}/${CODE}/versions/1/submit`).set(as(A)).expect(200);
  await s.http.post(`${API}/${CODE}/versions/1/approve`).set(as(B)).send({}).expect(200);
  await s.http.post(`${API}/${CODE}/versions/1/activate`).set(as(B)).send({ reason: 'mise en service' }).expect(200);
  const g = (await s.http.get(R).set(as(A)).expect(200)).body.generation;
  await s.http.put(R).set(as(A)).send({ expected_generation: g, routes: [{ method: 'orange_money', aggregator: CODE, priority: 1 }], reason: 'route' }).expect(200);
  // v2: a draft copy with ANOTHER callback key, submitted and APPROVED, never activated
  await s.http.post(`${API}/${CODE}/versions`).set(as(A)).send({ id: randomUUID(), based_on: 1 }).expect(201);
  await s.http.put(`${API}/${CODE}/versions/2`).set(as(A)).send({ descriptor: descriptor(), mode: 'integration' }).expect(200);
  await s.http.put(`${API}/${CODE}/secrets/hook_key`).set(as(A)).send({ version: 2, value: HOOK_V2 }).expect(204);
  await s.http.post(`${API}/${CODE}/tests`).set(as(A)).send({ id: randomUUID(), kind: 'connexion', version: 2 }).expect(200);
  await s.http.post(`${API}/${CODE}/versions/2/submit`).set(as(A)).expect(200);
  await s.http.post(`${API}/${CODE}/versions/2/approve`).set(as(B)).send({}).expect(200);
}, 240_000);

afterAll(async () => {
  capture.flush();
  restore?.();
  await s?.close();
});

describe('BE-A02-16: a paid test on an approved version', () => {
  let testPayment = '';
  let testRef = '';
  let v1Payment = '';

  it('the test runs on version 2 (approved, not active); its payment records connector and version 2', async () => {
    const r = await testRun(A, 2).expect(200);
    testPayment = r.body.payment_id;
    const p = await row(testPayment);
    expect(p).toMatchObject({ purpose: 'test', connector: CODE, connector_version: 2, status: 'en_attente' });
    testRef = p.provider_ref;
    expect(testRef).toMatch(/^FAKE-/);
    expect((await s.db.query(`SELECT state FROM payment_aggregator_versions WHERE version = 2`)).rows[0].state).toBe('approuvee');
  });

  it('an ordinary checkout of the same method goes to the ACTIVE version, never to the approved one loaded for the test', async () => {
    const payer = await s.login('+237690092001');
    const r = await s.http.post('/v1/subscriptions/checkout').set(as(payer)).send({ account_type: 'user', account_id: payer.id, plan: 'pro', period: 'monthly', method: 'orange_money', phone: '+237690000001' }).expect(201);
    expect(await row(r.body.payment_id)).toMatchObject({ purpose: 'abonnement', connector: CODE, connector_version: 1 });
    v1Payment = r.body.payment_id;
    // the registry knows version 2 (loaded for the test and its open payment) and still routes to version 1
    const second = await s.login('+237690092002');
    const r2 = await s.http.post('/v1/subscriptions/checkout').set(as(second)).send({ account_type: 'user', account_id: second.id, plan: 'pro', period: 'monthly', method: 'orange_money', phone: '+237690000002' });
    // 200 + 2500 + 2500 exceeds the daily cap of 3000: refused by the cap, in no case served by version 2
    expect(r2.status).toBe(422);
    expect((await s.db.query(`SELECT count(*)::int AS n FROM payments WHERE purpose = 'abonnement' AND connector_version = 2`)).rows[0].n).toBe(0);
  });

  it('the callback of the test payment is verified by the APPROVED version: its own key accepted, a stranger key refused, nothing activated', async () => {
    const body = JSON.stringify({ id: testRef, amount: 200, status: 'SUCCESS' });
    const post = (key: string) => s.http.post(`/v1/connectors/${CODE}/payment`).set('content-type', 'application/json').set('x-sig', sign(key, [testRef, 200, 'SUCCESS'])).send(body);
    expect((await post(randomSecret())).status).toBe(401);
    expect((await row(testPayment)).status).toBe('en_attente');
    const ok = await post(HOOK_V2);
    expect(ok.status).toBeLessThan(300);
    expect(await row(testPayment)).toMatchObject({ status: 'confirme', purpose: 'test', subscription_id: null });
  });

  it('m-9: the APPROVED version-2 key does not confirm a payment of version 1 (401, the payment stays en_attente); the active key does', async () => {
    const p = await row(v1Payment);
    expect(p).toMatchObject({ connector_version: 1, status: 'en_attente' });
    const body = JSON.stringify({ id: p.provider_ref, amount: 2500, status: 'SUCCESS' });
    const post = (key: string) => s.http.post(`/v1/connectors/${CODE}/payment`).set('content-type', 'application/json').set('x-sig', sign(key, [p.provider_ref, 2500, 'SUCCESS'])).send(body);
    expect((await post(HOOK_V2)).status).toBe(401);
    expect((await row(v1Payment)).status).toBe('en_attente');
    expect((await post(HOOK_V1)).status).toBeLessThan(300);
    expect((await row(v1Payment)).status).toBe('confirme');
  });

  it('the daily cap counts the test ITSELF: the one that would pass it is 422 PAY-LIMIT with what is left, ends echoue (limit), calls nothing', async () => {
    // so far today: 200 (test, confirmed) + 2500 (checkout) = 2700 of 3000; one more test of 200 fits (2900), the next does not
    await testRun(A, 2).expect(200);
    const calls = hosts.length;
    const over = await testRun(A, 2);
    expect(over.status).toBe(422);
    expect(over.body.error.details).toMatchObject({ rule: 'PAY-LIMIT', method: 'orange_money', daily_remaining: { amount_minor: 100, currency: 'XAF' } });
    expect(hosts.length).toBe(calls);
    const failed = (await s.db.query(`SELECT status, raw FROM payments WHERE purpose = 'test' AND status = 'echoue'`)).rows;
    expect(failed).toHaveLength(1);
    expect(failed[0].raw).toMatchObject({ error_code: 'limit' });
    expect(hosts.every((h) => h === 'agg.example')).toBe(true);
  });

  it('m-6: two SIMULTANEOUS paid tests with the same id: ONE call to the aggregator, the loser 409 PAY-AGG-TEST-IN-PROGRESS (or the replay), never a 500; the cap counts it once', async () => {
    // Both requests are held right after the "already known?" check of the test checkout (its first registry reload), so that both insert.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const registry = s.app.get(require('../src/billing/aggregators/aggregator.registry').PaymentRegistry) as { reload: () => Promise<unknown> };
    const reload = registry.reload;
    let arrived = 0;
    let release = (): void => undefined;
    const both = new Promise<void>((ok) => {
      release = ok;
      setTimeout(ok, 10_000); // never hang the suite: the assertions then say what went wrong
    });
    registry.reload = async function (this: unknown) {
      if (arrived < 2 && ++arrived === 2) release();
      if (arrived <= 2) await both;
      return reload.call(this);
    };
    const C = await s.login('+237690091003', ['platform_admin']); // 5 tests per minute and per administrator: a fresh one
    const id = randomUUID();
    const body = { id, kind: 'paiement_plafonne', version: 2, method: 'orange_money', phone: '+237690000001', country: 'CM', amount: { amount_minor: 50, currency: 'XAF' } };
    const calls = hosts.length;
    let r1: { status: number; body: Record<string, any> };
    let r2: { status: number; body: Record<string, any> };
    try {
      [r1, r2] = await Promise.all([1, 2].map(() => s.http.post(`${API}/${CODE}/tests`).set(as(C)).send(body)));
    } finally {
      registry.reload = reload;
    }
    expect(arrived).toBeGreaterThanOrEqual(2); // both were past the check
    expect(hosts.length).toBe(calls + 1); // exactly one call to the fake aggregator
    const [won, lost] = r1.status === 200 && r1.body.payment_id === id && r2.status !== 200 ? [r1, r2] : [r2, r1];
    expect(won.status).toBe(200);
    expect(won.body).toMatchObject({ id, kind: 'paiement_plafonne', version: 2, payment_id: id });
    if (lost.status === 409) expect(lost.body.error.details).toEqual({ rule: 'PAY-AGG-TEST-IN-PROGRESS', payment_id: id });
    else expect([lost.status, lost.body]).toEqual([200, won.body]);
    // asked again once both are done: the replay of the winner's report, still no call
    const again = await s.http.post(`${API}/${CODE}/tests`).set(as(C)).send(body);
    expect([again.status, again.body]).toEqual([200, won.body]);
    expect(hosts.length).toBe(calls + 1);
    expect((await s.db.query(`SELECT count(*)::int AS n FROM payments WHERE id = $1`, [id])).rows[0].n).toBe(1);
    expect((await s.db.query(`SELECT count(*)::int AS n FROM payment_aggregator_tests WHERE request_id = $1`, [id])).rows[0].n).toBe(1);
    // the cap counted it ONCE: 2900 + 50 = 2950 of 3000, so 50 are left
    const over = await testRun(C, 2, 60);
    expect(over.status).toBe(422);
    expect(over.body.error.details).toMatchObject({ rule: 'PAY-LIMIT', daily_remaining: { amount_minor: 50, currency: 'XAF' } });
  });

  it('m-6 (review of f0b8c7f): a retry between the outcome of the payment and the report is 409, never a report rebuilt from the payment; the stored report says what the initiation really said', async () => {
    // The winner's report is held right before it is written (after the payment outcome is settled), while the retry is sent.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const tests = s.app.get(require('../src/billing/aggregators/aggregator-tests.service').AggregatorTestService) as { record: (row: unknown) => Promise<unknown> };
    const record = tests.record;
    let reached = (): void => undefined;
    const atRecord = new Promise<void>((ok) => (reached = ok));
    let go = (): void => undefined;
    const proceed = new Promise<void>((ok) => {
      go = ok;
      setTimeout(ok, 10_000); // never hang the suite
    });
    tests.record = async function (this: unknown, row: unknown) {
      reached();
      await proceed;
      return record.call(this, row);
    };
    const D = await s.login('+237690091004', ['platform_admin']);
    const id = randomUUID();
    const body = { id, kind: 'paiement_plafonne', version: 2, method: 'orange_money', phone: '+237690000001', country: 'CM', amount: { amount_minor: 10, currency: 'XAF' } };
    const post = () => s.http.post(`${API}/${CODE}/tests`).set(as(D)).send(body);
    payDown = true;
    const calls = hosts.length;
    let winner: Awaited<ReturnType<typeof post>>;
    let retry: Awaited<ReturnType<typeof post>>;
    try {
      const first = post().then((r) => r);
      await atRecord;
      expect((await row(id)).status).not.toBe('initie'); // the outcome is settled, the report not written yet
      retry = capture.keep('post', `${API}/${CODE}/tests`, await post());
      go();
      winner = await first;
    } finally {
      go();
      tests.record = record;
      payDown = false;
    }
    expect(hosts.length).toBe(calls + 1);
    expect(retry.status).toBe(409);
    expect(retry.body.error.details).toEqual({ rule: 'PAY-AGG-TEST-IN-PROGRESS', payment_id: id });
    expect(winner.status).toBe(200);
    expect(winner.body).toMatchObject({ id, payment_id: id, passed: false, steps: [expect.objectContaining({ name: 'initiate', ok: false })] });
    // afterwards: the stored report, the real one
    const again = capture.keep('post', `${API}/${CODE}/tests`, await post());
    expect([again.status, again.body]).toEqual([200, winner.body]);
    expect(again.body).not.toHaveProperty('replayed'); // a recorded report
    expect(hosts.length).toBe(calls + 1);
  });

  it('BE-A02-17: a paid test long gone (beyond the grace, out of initie) without a report: 200 read back from the payment with replayed: true, never recorded, no call', async () => {
    const E = await s.login('+237690091005', ['platform_admin']);
    const id = randomUUID();
    // what a crash between the outcome and the report leaves, taken over by the status poll: a_verifier, outcome and error code recorded
    await s.db.query(
      `INSERT INTO payments (id, payer_type, payer_id, purpose, amount_minor, currency, method, phone, status, created_by, connector, connector_version, country, raw, created_at)
       VALUES ($1, 'user', $2, 'test', 1, 'XAF', 'orange_money', '+237690000001', 'a_verifier', $2, $3, 2, 'CM', $4::jsonb, now() - interval '10 minutes')`,
      [id, E.id, CODE, JSON.stringify({ outcome: 'inconnu', error_code: 'timeout' })],
    );
    const calls = hosts.length;
    const body = { id, kind: 'paiement_plafonne', version: 2, method: 'orange_money', phone: '+237690000001', country: 'CM', amount: { amount_minor: 1, currency: 'XAF' } };
    const r = capture.keep('post', `${API}/${CODE}/tests`, await s.http.post(`${API}/${CODE}/tests`).set(as(E)).send(body));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id, kind: 'paiement_plafonne', version: 2, passed: false, ran_by: E.id, payment_id: id, replayed: true, steps: [{ name: 'initiate', ok: false, outcome: 'inconnu', latency_ms: 0, error: 'delai' }] });
    expect(hosts.length).toBe(calls);
    expect((await s.db.query(`SELECT count(*)::int AS n FROM payment_aggregator_tests WHERE request_id = $1`, [id])).rows[0].n).toBe(0);
    const list = (await s.http.get(`${API}/${CODE}/tests`).set(as(E)).expect(200)).body.data as Array<{ id: string; replayed?: boolean }>;
    expect(list.find((t) => t.id === id)).toBeUndefined();
    expect(list.every((t) => t.replayed === undefined)).toBe(true);
  });
});
