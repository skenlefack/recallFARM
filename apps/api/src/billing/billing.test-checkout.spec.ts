/**
 * R-01 M1 (I-07, B-06): the capped paid test of an administrator. A real payment `purpose = test` initiated by the provider of the checkout with
 * the connector and version under test; a sure refusal ends `echoue`, an unknown outcome stays pending; idempotent by id; never without the
 * connector mode.
 */
import { DataSource } from 'typeorm';
import * as configModule from '../config';
import { Payment } from '../database/entities';
import { BillingService, TEST_REPORT_GRACE_MS } from './billing.service';
import { PaymentProviderError } from './payment.providers';
import type { PaymentRegistry } from './aggregators/aggregator.registry';
import type { AggregatorTestService } from './aggregators/aggregator-tests.service';

const input = { id: '2f0e4c6a-8b1d-4e3f-9a5c-7b6d8e0f1a2b', code: 'nokash', version: 2, method: 'orange_money', phone: '+237690000001', amount_minor: 200, currency: 'XAF', country: 'CM', actor_id: 'a1' };

function setup(over: { existing?: Partial<Payment> | null; initiate?: jest.Mock; connector?: boolean; cap?: { ok: true } | { ok: false; remaining: number } } = {}) {
  jest.spyOn(configModule, 'config').mockReturnValue({ paymentProvider: over.connector === false ? 'simulator' : 'connector', openapiExport: false } as never);
  const stored: Partial<Payment> = {};
  const repo = {
    findOne: jest.fn(async () => (over.existing !== undefined ? (over.existing as Payment | null) : stored.id ? ({ ...stored } as Payment) : null)),
    insert: jest.fn(async (row: Partial<Payment>) => {
      Object.assign(stored, row);
    }),
  };
  const queries: Array<[string, unknown[]]> = [];
  const query = jest.fn(async (sql: string, p: unknown[]) => (queries.push([sql, p]), []));
  const ds = { getRepository: () => repo, query, transaction: jest.fn(async (fn: (m: unknown) => unknown) => fn({ getRepository: () => repo, query })) };
  const provider = { name: 'x', initiate: over.initiate ?? jest.fn(async () => ({ provider_ref: 'REF-1', ussd_push: true, connector: 'nokash' })) };
  const registry = { reload: jest.fn(async () => ({})) };
  let bound: ((i: typeof input) => Promise<unknown>) | null = null;
  const tests = { bindTestCheckout: (f: (i: typeof input) => Promise<unknown>) => (bound = f) };
  const routing = {
    assertTestAdmissible: jest.fn(async () => undefined),
    limitsOfVersion: jest.fn(async () => ({ daily_payin_minor: 5000, currency: 'XAF' })),
    reserveDaily: jest.fn(async () => over.cap ?? { ok: true }),
    dailyLimitError: jest.fn(() => Object.assign(new Error('limit'), { extra: { details: { rule: 'PAY-LIMIT' } } })),
  };
  const svc = new BillingService(ds as unknown as DataSource, {} as never, {} as never, {} as never, provider as never, routing as never, registry as unknown as PaymentRegistry, null, tests as unknown as AggregatorTestService);
  return { svc, repo, provider, registry, routing, queries, bound: () => bound };
}

afterEach(() => jest.restoreAllMocks());

describe('BillingService.testCheckout', () => {
  it('binds itself to the executor of the admin tests at construction', () => {
    const t = setup();
    expect(t.bound()).toEqual(expect.any(Function));
  });

  it('inserts a payment purpose=test (no plan, no period) for the actor, reloads the registry, initiates with the version under test, stays pending', async () => {
    const t = setup();
    const r = await t.svc.testCheckout(input);
    expect(t.repo.insert).toHaveBeenCalledWith(expect.objectContaining({
      id: input.id, payer_type: 'user', payer_id: 'a1', purpose: 'test', plan: null, period: null, amount_minor: 200, currency: 'XAF', status: 'initie', connector: 'nokash', connector_version: 2, country: 'CM', created_by: 'a1',
    }));
    expect(t.registry.reload).toHaveBeenCalledTimes(2); // before the gates, and after the insert (the open payment's version stays loaded)
    expect(t.provider.initiate).toHaveBeenCalledWith(expect.objectContaining({ id: input.id }), { connector: 'nokash', version: 2 }, {});
    expect(r).toMatchObject({ payment_id: input.id, status: 'en_attente', step: { name: 'initiate', ok: true, outcome: 'accepte' } });
    const update = t.queries.find(([sql]) => /UPDATE payments/.test(sql))!;
    expect(update[1][0]).toBe(input.id);
    expect(update[1][1]).toBe('en_attente');
    expect(update[1][2]).toBe('REF-1');
  });

  it('a sure refusal of the aggregator: the payment ends echoue, the report says refus_sur', async () => {
    const t = setup({ initiate: jest.fn(async () => { throw new PaymentProviderError('http_400', 'refus', true, 'nokash'); }) });
    const r = await t.svc.testCheckout(input);
    expect(r.status).toBe('echoue');
    expect(r.step).toMatchObject({ name: 'initiate', ok: false, outcome: 'refus_sur', http_status: 400 });
    const update = t.queries.find(([sql]) => /UPDATE payments/.test(sql))!;
    expect(update[1][1]).toBe('echoue');
  });

  it('an unknown outcome (timeout): the payment stays pending, the status poll decides; an untyped error is a network error', async () => {
    const timeout = setup({ initiate: jest.fn(async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); }) });
    expect((await timeout.svc.testCheckout(input)).status).toBe('en_attente');
    const net = setup({ initiate: jest.fn(async () => { throw new Error('boom'); }) });
    const r = await net.svc.testCheckout(input);
    expect(r).toMatchObject({ status: 'en_attente', step: { ok: false } });
    const update = net.queries.find(([sql]) => /UPDATE payments/.test(sql))!;
    expect(JSON.parse(update[1][3] as string)).toMatchObject({ error_code: 'network' });
  });

  it('idempotent by id: the same test again never calls the aggregator and never rebuilds a step from the payment (409 PAY-AGG-TEST-IN-PROGRESS; the executor answers the stored report)', async () => {
    for (const status of ['en_attente', 'echoue', 'confirme']) {
      const t = setup({ existing: { id: input.id, purpose: 'test', created_by: 'a1', status, created_at: new Date(Date.now() - 60_000) } });
      await expect(t.svc.testCheckout(input)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-AGG-TEST-IN-PROGRESS', payment_id: input.id } } });
      expect(t.provider.initiate).not.toHaveBeenCalled();
      expect(t.repo.insert).not.toHaveBeenCalled();
    }
  });

  it('an id that belongs to another payment (a subscription, another administrator) is a conflict, nothing is called', async () => {
    for (const existing of [{ id: input.id, purpose: 'abonnement', created_by: 'a1', status: 'confirme' }, { id: input.id, purpose: 'test', created_by: 'other', status: 'en_attente' }]) {
      const t = setup({ existing });
      await expect(t.svc.testCheckout(input)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-IDEMPOTENCY' } } });
      expect(t.provider.initiate).not.toHaveBeenCalled();
    }
  });

  it('m-6: the payment row is the reservation: still initie (the winner is calling) or inserted first by a simultaneous request -> 409 PAY-AGG-TEST-IN-PROGRESS, never a second call', async () => {
    const busy = setup({ existing: { id: input.id, purpose: 'test', created_by: 'a1', status: 'initie' } });
    await expect(busy.svc.testCheckout(input)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-AGG-TEST-IN-PROGRESS', payment_id: input.id } } });
    expect(busy.provider.initiate).not.toHaveBeenCalled();
    // the race: nothing found at first, then the insert loses on the primary key to the winner's committed row
    const race = setup();
    race.repo.findOne.mockResolvedValueOnce(null).mockResolvedValue({ id: input.id, purpose: 'test', created_by: 'a1', status: 'initie' } as Payment);
    race.repo.insert.mockRejectedValueOnce(Object.assign(new Error('duplicate key'), { code: '23505', constraint: 'payments_pkey' }));
    await expect(race.svc.testCheckout(input)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-AGG-TEST-IN-PROGRESS' } } });
    expect(race.provider.initiate).not.toHaveBeenCalled();
    expect(race.routing.reserveDaily).not.toHaveBeenCalled(); // the loser's transaction never reached the cap
    // the same race won by ANOTHER payment (another administrator): PAY-IDEMPOTENCY; any other error is left as is
    const other = setup();
    other.repo.findOne.mockResolvedValueOnce(null).mockResolvedValue({ id: input.id, purpose: 'abonnement', created_by: 'x' } as Payment);
    other.repo.insert.mockRejectedValueOnce(Object.assign(new Error('duplicate key'), { code: '23505', constraint: 'payments_pkey' }));
    await expect(other.svc.testCheckout(input)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-IDEMPOTENCY' } } });
    const gone = setup();
    gone.repo.findOne.mockResolvedValue(null);
    gone.repo.insert.mockRejectedValueOnce(Object.assign(new Error('duplicate key'), { code: '23505', constraint: 'payments_pkey' }));
    await expect(gone.svc.testCheckout(input)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-IDEMPOTENCY' } } });
    const broken = setup();
    broken.repo.insert.mockRejectedValueOnce(Object.assign(new Error('panne'), { code: '57014' }));
    await expect(broken.svc.testCheckout(input)).rejects.toThrow('panne');
  });

  it('a paid test long gone (beyond the grace) and out of initie, without a report: its step read back from the payment, flagged replayed (never recorded); still initie: 409', async () => {
    const old = new Date(Date.now() - TEST_REPORT_GRACE_MS - 1000);
    const t = setup({ existing: { id: input.id, purpose: 'test', created_by: 'a1', status: 'a_verifier', created_at: old, raw: { outcome: 'inconnu', error_code: 'timeout' } } });
    expect(await t.svc.testCheckout(input)).toEqual({ payment_id: input.id, status: 'a_verifier', replayed: true, ran_at: old, step: { name: 'initiate', ok: false, outcome: 'inconnu', latency_ms: 0, rule_index: null, error: 'delai' } });
    expect(t.provider.initiate).not.toHaveBeenCalled();
    const stuck = setup({ existing: { id: input.id, purpose: 'test', created_by: 'a1', status: 'initie', created_at: old } });
    await expect(stuck.svc.testCheckout(input)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-AGG-TEST-IN-PROGRESS' } } });
  });

  it('without the connector mode (simulator): refused, no payment', async () => {
    const t = setup({ connector: false });
    await expect(t.svc.testCheckout(input)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-AGG-TEST-KIND' } } });
    expect(t.repo.insert).not.toHaveBeenCalled();
  });

  it('BE-A02-16: the daily cap counts the test ITSELF, in the insert transaction (same payment id, limits of the exact version); over it: PAY-LIMIT, echoue, no call', async () => {
    const t = setup();
    await t.svc.testCheckout(input);
    expect(t.routing.limitsOfVersion).toHaveBeenCalledWith('nokash', 2, 'orange_money');
    expect(t.routing.reserveDaily).toHaveBeenCalledWith(expect.anything(), { connector: 'nokash', limits: { daily_payin_minor: 5000, currency: 'XAF' } }, { id: input.id, amountMinor: 200, currency: 'XAF' });
    const over = setup({ cap: { ok: false, remaining: 100 } });
    await expect(over.svc.testCheckout(input)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-LIMIT' } } });
    expect(over.routing.dailyLimitError).toHaveBeenCalledWith('orange_money', 100, 'XAF', { daily_payin_minor: 5000, currency: 'XAF' });
    expect(over.provider.initiate).not.toHaveBeenCalled();
    const ended = over.queries.find(([sql]) => /UPDATE payments SET status = 'echoue'/.test(sql))!;
    expect(JSON.parse(ended[1][1] as string)).toMatchObject({ error_code: 'limit' });
  });
});
