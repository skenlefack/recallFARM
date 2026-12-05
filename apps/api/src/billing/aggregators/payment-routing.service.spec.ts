/**
 * ADR-017 D4 (B-04): the routing service on fakes (registry, breaker, packs, database): the decision for a new payment and every refusal
 * before any call, the state re-check after the insertion, the daily cap query, what GET /plans says, and the administration of the table
 * (rights, validation, optimistic concurrency, first-table coverage, halt and resume).
 */
import { DataSource } from 'typeorm';
import * as configModule from '../../config';
import { LoadedConnector, RegistrySnapshot } from './aggregator.registry';
import { BreakerSettings } from './payment-breaker';
import { BreakerOpenRefusal, PaymentRoutingService, sameSettings, sameTable } from './payment-routing.service';
import { RouteRow } from './payment-routing.logic';

const SETTINGS: BreakerSettings & { initiate_budget_s: number } = { breaker_window_s: 300, breaker_min_calls: 5, breaker_failure_ratio_pct: 50, breaker_open_s: 120, initiate_budget_s: 25 };
const admin = { id: 'u-admin', platform_roles: ['platform_admin'] } as never;
const ops = { id: 'u-ops', platform_roles: ['ops'] } as never;
const farmer = { id: 'u-f', platform_roles: [] } as never;

const connector = (code: string, over: { methods?: string[]; limits?: object; timeout?: number; variant?: object; version?: number | null; source?: 'admin' | 'fichier' } = {}): LoadedConnector =>
  ({
    code, version: over.version === undefined ? 3 : over.version, source: over.source ?? 'admin', mode: 'integration', client: {} as never,
    agg: null, timeoutMs: over.timeout,
    methods: over.methods ?? ['mtn_momo'], limits: () => over.limits ?? {}, minIntervalS: 0, keepFields: [], redirectHosts: [],
    methodVariant: () => over.variant ?? { redirect: false, payer_fields: [] },
  }) as unknown as LoadedConnector;

function snapshot(over: Partial<RegistrySnapshot> & { connectors?: LoadedConnector[]; runtime?: Record<string, object> } = {}): RegistrySnapshot {
  const current = new Map((over.connectors ?? [connector('agg')]).map((c) => [c.code, c]));
  return {
    generation: 5, builtAt: 0, current, versions: new Map(), aggregators: new Map(Object.entries(over.runtime ?? {}) as never), shadowed: [], fileRouting: {}, knownCodes: new Set(), halted: null,
    settings: SETTINGS, routes: [{ country: null, method: 'mtn_momo', aggregator: 'agg', priority: 1, weight: 100, enabled: true }] as RouteRow[], ...over,
  } as RegistrySnapshot;
}

function setup(snap: RegistrySnapshot = snapshot(), over: { breaker?: 'ferme' | 'ouvert' | 'demi_ouvert' } = {}) {
  const registry = { current: jest.fn(async () => snap), last: jest.fn(() => snap), invalidate: jest.fn() };
  const breaker = { health: jest.fn(async () => ({ breaker: 'ferme' })), admit: jest.fn(async () => ({ state: over.breaker ?? 'ferme', trial: (over.breaker ?? 'ferme') === 'demi_ouvert' ? 'tok-1' : null })), record: jest.fn(), release: jest.fn() };
  const params = { publishedPacks: jest.fn(async () => [{ doc: { level: 'pays', country: 'CM', objects: [{ kind: 'payment_method', code: 'mtn_momo' }, { kind: 'payment_method', code: 'orange_money' }] } }]) };
  const metrics = { paymentRefusals: { inc: jest.fn() } };
  const ds = { query: jest.fn(async () => []), transaction: jest.fn() };
  const svc = new PaymentRoutingService(ds as unknown as DataSource, registry as never, breaker as never, params as never, metrics as never);
  return { svc, registry, breaker, params, metrics, ds };
}

const input = { country: 'CM', method: 'mtn_momo', amountMinor: 2500, currency: 'XAF', paymentId: '11111111-1111-4111-8111-111111111111' };
const rule = (e: unknown) => (e as { extra?: { details?: { rule?: string } } }).extra?.details;

describe('decide: the refusals happen BEFORE any row and any call', () => {
  it('chooses the route and gives the connector, its version, the limits and the delay of the single attempt', async () => {
    const t = setup(snapshot({ connectors: [connector('agg', { limits: { daily_payin_minor: 9000 }, timeout: 10_000 })] }));
    const d = await t.svc.decide(input);
    expect(d).toMatchObject({ connector: 'agg', version: 3, limits: { daily_payin_minor: 9000 }, breaker: 'ferme', budgetMs: 10_000 });
    expect(t.breaker.admit).toHaveBeenCalledWith('agg', SETTINGS);
    // The budget caps a longer timeout and defaults to the budget without one.
    expect((await setup(snapshot({ connectors: [connector('agg', { timeout: 60_000 })] })).svc.decide(input)).budgetMs).toBe(25_000);
    expect((await t.svc.decide(input)).budgetMs).toBe(10_000);
    expect((await setup(snapshot({ connectors: [connector('agg')] })).svc.decide(input)).budgetMs).toBe(25_000);
  });

  it('global halt -> PAY-SUSPENDED (cause arret), counted', async () => {
    const t = setup(snapshot({ halted: { at: new Date(), by: 'u', reason: 'stop' } }));
    await expect(t.svc.decide(input)).rejects.toMatchObject({ code: 'BUSINESS_RULE' });
    await t.svc.decide(input).catch((e) => expect(rule(e)).toMatchObject({ rule: 'PAY-SUSPENDED', method: 'mtn_momo' }));
    expect(t.metrics.paymentRefusals.inc).toHaveBeenCalledWith({ rule: 'PAY-SUSPENDED', cause: 'arret' });
    expect(t.breaker.admit).not.toHaveBeenCalled();
  });

  it('suspended, unavailable, unloaded or method-not-described aggregators leave nothing to route to: PAY-SUSPENDED (cause suspendu)', async () => {
    for (const snap of [
      snapshot({ runtime: { agg: { suspended: true, unavailable: null } } }),
      snapshot({ runtime: { agg: { suspended: false, unavailable: { reason: 'integrite_invalide', since: new Date() } } } }),
      snapshot({ connectors: [] }),
      snapshot({ connectors: [connector('agg', { methods: ['orange_money'] })] }),
    ]) {
      const t = setup(snap);
      await t.svc.decide(input).then(
        () => {
          throw new Error('should refuse');
        },
        (e) => expect(rule(e)).toMatchObject({ rule: 'PAY-SUSPENDED' }),
      );
      expect(t.metrics.paymentRefusals.inc).toHaveBeenCalledWith({ rule: 'PAY-SUSPENDED', cause: 'suspendu' });
    }
  });

  it('an amount outside the limits is PAY-LIMIT with the bounds as Money (the currency of the limit)', async () => {
    const t = setup(snapshot({ connectors: [connector('agg', { limits: { currency: 'XAF', min_amount_minor: 100, max_amount_minor: 1000 } })] }));
    await t.svc.decide(input).then(
      () => {
        throw new Error('should refuse');
      },
      (e) => expect(rule(e)).toMatchObject({ rule: 'PAY-LIMIT', method: 'mtn_momo', min: { amount_minor: 100, currency: 'XAF' }, max: { amount_minor: 1000, currency: 'XAF' }, daily_remaining: null }),
    );
    // Limits without bounds on one side or without currency: the missing side is null.
    const u = setup(snapshot({ connectors: [connector('agg', { limits: { max_amount_minor: 10 } })] }));
    await u.svc.decide(input).then(
      () => {
        throw new Error('should refuse');
      },
      (e) => expect(rule(e)).toMatchObject({ rule: 'PAY-LIMIT', min: null, max: { amount_minor: 10, currency: 'XAF' } }),
    );
  });

  it('breaker open -> PAY-SUSPENDED (cause disjoncteur), NO other route is tried; half-open lets this payment through as the trial', async () => {
    const two = snapshot({
      connectors: [connector('agg'), connector('spare')],
      routes: [{ country: null, method: 'mtn_momo', aggregator: 'agg', priority: 1, weight: 100, enabled: true }, { country: null, method: 'mtn_momo', aggregator: 'spare', priority: 2, weight: 100, enabled: true }] as RouteRow[],
    });
    const t = setup(two, { breaker: 'ouvert' });
    await expect(t.svc.decide(input)).rejects.toBeDefined();
    expect(t.breaker.admit).toHaveBeenCalledTimes(1);
    expect(t.breaker.admit).toHaveBeenCalledWith('agg', SETTINGS);
    expect(t.metrics.paymentRefusals.inc).toHaveBeenCalledWith({ rule: 'PAY-SUSPENDED', cause: 'disjoncteur' });
    const half = setup(two, { breaker: 'demi_ouvert' });
    expect(await half.svc.decide(input)).toMatchObject({ connector: 'agg', breaker: 'demi_ouvert' });
  });

  it('with no route in the table the providers file serves', async () => {
    const file = connector('filecon', { methods: ['mtn_momo'], version: null, source: 'fichier' });
    const t = setup(snapshot({ connectors: [file], routes: [], fileRouting: { mtn_momo: 'filecon' } }));
    expect(await t.svc.decide(input)).toMatchObject({ connector: 'filecon', version: null });
  });
});

describe('M-3: a code of the database is never served by the file route', () => {
  it('the file routes a method to a code that also exists in the database (unavailable, so not loaded as a file connector): refused, nothing routed', async () => {
    const t = setup(snapshot({ connectors: [], routes: [], fileRouting: { mtn_momo: 'filecon' }, knownCodes: new Set(['filecon']) }));
    await expect(t.svc.decide(input)).rejects.toMatchObject({ code: 'BUSINESS_RULE' });
    // Even if an admin version of that code is loaded, the FILE route does not reach it (only the table may name it).
    const loaded = setup(snapshot({ connectors: [connector('filecon')], routes: [], fileRouting: { mtn_momo: 'filecon' }, knownCodes: new Set(['filecon']) }));
    await expect(loaded.svc.decide(input)).rejects.toMatchObject({ code: 'BUSINESS_RULE' });
  });
});

describe('m-7: bestFor and methodsFor apply the same rule as decide (GET /plans never offers what decide refuses)', () => {
  it('a file route to a code the database also holds is not a route: no method offered, no best connector', async () => {
    const s = snapshot({ connectors: [connector('filecon', { methods: ['mtn_momo'] })], routes: [], fileRouting: { mtn_momo: 'filecon' }, knownCodes: new Set(['filecon']) });
    const t = setup(s);
    expect(await t.svc.methodsFor('CM')).toEqual([]);
    expect(t.svc.bestFor(s, 'CM', 'mtn_momo')).toBeNull();
    await expect(t.svc.decide(input)).rejects.toMatchObject({ code: 'BUSINESS_RULE' });
    // The same file route without a database homonym is offered and decided.
    const ok = snapshot({ connectors: [connector('filecon', { methods: ['mtn_momo'], version: null, source: 'fichier' })], routes: [], fileRouting: { mtn_momo: 'filecon' } });
    const u = setup(ok);
    expect((await u.svc.methodsFor('CM')).map((m) => m.code)).toEqual(['mtn_momo']);
    await expect(u.svc.decide(input)).resolves.toMatchObject({ connector: 'filecon' });
  });
});

describe('m-11: the refusal of an open breaker is told apart (the checkout shows the payer his open payment)', () => {
  it('BreakerOpenRefusal is a PAY-SUSPENDED with the usual body; the other refusals are not instances of it', async () => {
    const open = setup(snapshot(), { breaker: 'ouvert' });
    const e = await open.svc.decide(input).catch((x) => x);
    expect(e).toBeInstanceOf(BreakerOpenRefusal);
    expect(e.extra.details).toMatchObject({ rule: 'PAY-SUSPENDED', method: 'mtn_momo' });
    expect(e.message).not.toBe('');
    const halted = setup(snapshot({ halted: { at: new Date(), by: null, reason: null } }));
    expect(await halted.svc.decide(input).catch((x) => x)).not.toBeInstanceOf(BreakerOpenRefusal);
  });
});

describe('after the insertion: state re-check, daily cap, outcome', () => {
  it('stillAdmissible: false when halted, suspended, unavailable, replaced by another version or no longer describing the method; always rereads', async () => {
    const t = setup();
    const d = await t.svc.decide(input);
    expect(await t.svc.stillAdmissible(d, 'mtn_momo')).toBe(true);
    expect(t.registry.invalidate).toHaveBeenCalled();
    for (const snap of [
      snapshot({ halted: { at: new Date(), by: null, reason: null } }),
      snapshot({ runtime: { agg: { suspended: true, unavailable: null } } }),
      snapshot({ runtime: { agg: { suspended: false, unavailable: { reason: 'integrite_invalide', since: new Date() } } } }),
      snapshot({ connectors: [connector('agg', { version: 4 })] }),
      snapshot({ connectors: [] }),
      snapshot({ connectors: [connector('agg', { methods: [] })] }),
    ]) {
      t.registry.last.mockReturnValue(snap);
      expect(await t.svc.stillAdmissible(d, 'mtn_momo')).toBe(false);
      expect(t.svc.admissibleNow(d, 'mtn_momo')).toBe(false); // the same verdict with no I/O (inside the transaction)
    }
  });

  it('reserveDaily: no cap -> no lock, no query', async () => {
    const t = setup();
    const d = await t.svc.decide(input);
    const m = { query: jest.fn() };
    expect(await t.svc.reserveDaily(m as never, d, { id: 'p', amountMinor: 2500, currency: 'XAF' })).toEqual({ ok: true });
    expect(m.query).not.toHaveBeenCalled();
  });

  it('reserveDaily: takes the advisory lock (space 1, connector and day in day_tz), sums the other payments, refuses over the cap with what is left', async () => {
    const t = setup(snapshot({ connectors: [connector('agg', { limits: { daily_payin_minor: 5000, day_tz: 'Africa/Douala' } })] }));
    const d = await t.svc.decide(input);
    const m = { query: jest.fn(async (sql: string, _params?: unknown[]) => (/SUM/.test(sql) ? [{ used: '2500' }] : [])) };
    expect(await t.svc.reserveDaily(m as never, d, { id: 'p', amountMinor: 2500, currency: 'XAF' })).toEqual({ ok: true });
    expect(m.query.mock.calls[0][0]).toMatch(/pg_advisory_xact_lock\(\$1, hashtext/);
    expect(m.query.mock.calls[0][1]).toEqual([1, 'limit:agg', 'Africa/Douala']);
    expect(m.query.mock.calls[1][1]).toEqual(['agg', 'XAF', 'p', ['initie', 'en_attente', 'a_verifier', 'confirme', 'remboursement_en_cours', 'rembourse'], 'Africa/Douala']);
    const over = { query: jest.fn(async (sql: string) => (/SUM/.test(sql) ? [{ used: '3000' }] : [])) };
    expect(await t.svc.reserveDaily(over as never, d, { id: 'p', amountMinor: 2500, currency: 'XAF' })).toEqual({ ok: false, remaining: 2000 });
    expect(t.metrics.paymentRefusals.inc).toHaveBeenCalledWith({ rule: 'PAY-LIMIT', cause: 'plafond' });
    const exhausted = { query: jest.fn(async (sql: string) => (/SUM/.test(sql) ? [{ used: '9999' }] : [])) };
    expect(await t.svc.reserveDaily(exhausted as never, d, { id: 'p', amountMinor: 2500, currency: 'XAF' })).toEqual({ ok: false, remaining: 0 });
    const empty = { query: jest.fn(async () => []) };
    expect(await t.svc.reserveDaily(empty as never, d, { id: 'p', amountMinor: 2500, currency: 'XAF' })).toEqual({ ok: true });
  });

  it('an unknown day_tz or none counts the UTC day (and never throws)', async () => {
    for (const tz of [undefined, 'Not/AZone']) {
      const t = setup(snapshot({ connectors: [connector('agg', { limits: { daily_payin_minor: 5000, ...(tz ? { day_tz: tz } : {}) } })] }));
      const d = await t.svc.decide(input);
      const m = { query: jest.fn(async (_sql: string, _params?: unknown[]) => []) };
      await t.svc.reserveDaily(m as never, d, { id: 'p', amountMinor: 1, currency: 'XAF' });
      expect(m.query.mock.calls[0][1]![2]).toBe('UTC');
    }
  });

  it('the answers of a payment refused after its insertion: PAY-LIMIT with what is left, PAY-SUSPENDED', () => {
    const t = setup();
    expect(rule(t.svc.dailyLimitError('mtn_momo', 700, 'XAF', { currency: 'XAF', min_amount_minor: 100 }))).toMatchObject({
      rule: 'PAY-LIMIT', method: 'mtn_momo', min: { amount_minor: 100, currency: 'XAF' }, max: null, daily_remaining: { amount_minor: 700, currency: 'XAF' },
    });
    expect(rule(t.svc.suspendedError('mtn_momo'))).toMatchObject({ rule: 'PAY-SUSPENDED', method: 'mtn_momo' });
  });

  it('record feeds the breaker with the settings of the decision; release only drops a half-open trial', async () => {
    const t = setup();
    const d = await t.svc.decide(input);
    await t.svc.record(d, 'inconnu');
    expect(t.breaker.record).toHaveBeenCalledWith('agg', 'inconnu', SETTINGS, 'ferme', null);
    await t.svc.release(d);
    expect(t.breaker.release).not.toHaveBeenCalled();
    await t.svc.release({ ...d, breaker: 'demi_ouvert' });
    expect(t.breaker.release).toHaveBeenCalledWith('agg', null);
  });
});

describe('what GET /plans says: methods, payer fields, bounds', () => {
  it('lists the methods with an active route for the country, with what the payer must provide', async () => {
    const card = connector('agg', { methods: ['mtn_momo'], limits: { max_amount_minor: 5 }, variant: { redirect: true, payer_fields: [{ name: 'payer_name' }, { name: 'payer_email' }, { name: 'payer_name' }] } });
    const t = setup(snapshot({ connectors: [card] }));
    expect(await t.svc.methodsFor('CM')).toEqual([{ code: 'mtn_momo', payer_fields: ['payer_name', 'payer_email'], redirect: true, limits: { max_amount_minor: 5 } }]);
    expect(await t.svc.methodsFor('SN')).toEqual([{ code: 'mtn_momo', payer_fields: ['payer_name', 'payer_email'], redirect: true, limits: { max_amount_minor: 5 } }]); // route for any country
    expect(await t.svc.payerSpec('CM', 'mtn_momo')).toMatchObject({ redirect: true });
    expect(await t.svc.payerSpec('CM', 'wave')).toBeNull();
  });

  it('a method whose only connector is suspended is still listed (the route exists) but asks nothing; the file methods serve an empty table', async () => {
    const t = setup(snapshot({ runtime: { agg: { suspended: true, unavailable: null } } }));
    expect(await t.svc.methodsFor('CM')).toEqual([{ code: 'mtn_momo', payer_fields: [], redirect: false, limits: {} }]);
    const file = connector('filecon', { methods: ['orange_money'], source: 'fichier' });
    const f = setup(snapshot({ connectors: [file], routes: [], fileRouting: { orange_money: 'filecon' } }));
    expect(await f.svc.methodsFor('CM')).toEqual([{ code: 'orange_money', payer_fields: [], redirect: false, limits: {} }]);
    expect(f.svc.bestFor(await f.registry.current(), 'CM', 'wave')).toBeNull();
    const country = setup(snapshot({ routes: [{ country: 'CM', method: 'mtn_momo', aggregator: 'agg', priority: 2, weight: 100, enabled: true }, { country: null, method: 'mtn_momo', aggregator: 'other', priority: 1, weight: 100, enabled: true }] as RouteRow[] }));
    expect(country.svc.bestFor(await country.registry.current(), 'CM', 'mtn_momo')!.code).toBe('agg'); // the country's routes first
  });
});

/* ------------------------------------------------------------------------------------------------ administration */

function adminSetup(over: { generation?: number; fileRouting?: Record<string, string>; existingEnabled?: number; aggregators?: Array<{ id: string; code: string; state: string }>; halted?: boolean } = {}) {
  const t = setup(snapshot({ fileRouting: over.fileRouting ?? {} }));
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const answer = async (sql: string, params?: unknown[]) => {
    calls.push({ sql, params });
    if (/SELECT generation FROM payment_config_state FOR UPDATE/.test(sql)) return [{ generation: String(over.generation ?? 7) }];
    if (/SELECT generation FROM payment_config_state/.test(sql)) return [{ generation: String(over.generation ?? 7) }];
    if (/FROM payment_routing_settings FOR UPDATE/.test(sql)) return [{ halted_at: over.halted ? new Date() : null }];
    if (/FROM payment_routing_settings/.test(sql)) return [{ ...SETTINGS, halted_at: over.halted ? new Date('2026-12-04T10:00:00Z') : null, halted_by: 'u', halted_reason: 'r' }];
    if (/SELECT count\(\*\)/.test(sql)) return [{ n: String(over.existingEnabled ?? 0) }];
    if (/FROM payment_aggregators WHERE deleted_at IS NULL/.test(sql)) return over.aggregators ?? [{ id: 'id-agg', code: 'agg', state: 'actif' }, { id: 'id-old', code: 'old', state: 'archive' }];
    if (/FROM payment_routes r JOIN/.test(sql)) return [{ country: null, method: 'mtn_momo', aggregator: 'agg', priority: 1, weight: 100, enabled: true }];
    return [];
  };
  t.ds.query.mockImplementation(answer as never);
  t.ds.transaction.mockImplementation((async (fn: (m: unknown) => unknown) => fn({ query: jest.fn(answer) })) as never);
  return { ...t, calls };
}
const dto = (over: object = {}) => ({ expected_generation: 7, routes: [{ method: 'mtn_momo', aggregator: 'agg', priority: 1 }, { method: 'orange_money', aggregator: 'agg', priority: 1 }], reason: 'premiere table', ...over });

describe('administration of the table', () => {
  it('reading is for platform roles; writing for platform_admin only', async () => {
    const t = adminSetup();
    await expect(t.svc.get(farmer)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(t.svc.get(ops)).resolves.toMatchObject({ source: 'base', generation: 7, halted: null });
    for (const call of [() => t.svc.replace(ops, dto()), () => t.svc.halt(ops, 'x'), () => t.svc.resume(ops, 'x')]) await expect(call()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('the view says where the routing comes from and warns of a method with no active route', async () => {
    const t = adminSetup();
    const v = await t.svc.get(admin);
    expect(v).toMatchObject({ source: 'base', routes: [{ aggregator: 'agg', method: 'mtn_momo' }], settings: SETTINGS });
    t.ds.query.mockImplementation((async (sql: string) => {
      if (/payment_config_state/.test(sql)) return [{ generation: '1' }];
      if (/payment_routing_settings/.test(sql)) return [{ ...SETTINGS, halted_at: null }];
      if (/payment_routes/.test(sql)) return [{ country: null, method: 'wave', aggregator: 'agg', priority: 1, weight: 100, enabled: false }];
      return [];
    }) as never);
    const none = await t.svc.get(admin);
    expect(none.source).toBe('aucune');
    expect(none.warnings).toEqual([]); // simulator mode: no `aucune_route`
    t.ds.query.mockImplementation((async (sql: string) => {
      if (/payment_config_state/.test(sql)) return [{ generation: '1' }];
      if (/payment_routing_settings/.test(sql)) return [{ ...SETTINGS, halted_at: null }];
      if (/payment_routes/.test(sql)) return [{ country: null, method: 'mtn_momo', aggregator: 'agg', priority: 1, weight: 100, enabled: true }, { country: null, method: 'wave', aggregator: 'agg', priority: 1, weight: 100, enabled: false }];
      return [];
    }) as never);
    expect((await t.svc.get(admin)).warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'moyen_non_couvert', country: 'CM', method: 'orange_money', aggregator: null })]));
    const file = adminSetup({ fileRouting: { orange_money: 'filecon' } });
    file.registry.last.mockReturnValue(snapshot({ fileRouting: { orange_money: 'filecon' } }));
    file.ds.query.mockImplementation((async (sql: string) => (/payment_routes/.test(sql) ? [] : /payment_config_state/.test(sql) ? [{ generation: '1' }] : [{ ...SETTINGS, halted_at: null }])) as never);
    expect((await file.svc.get(admin)).source).toBe('fichier');
  });

  it('refuses: a duplicate route, a table without an active route, a method outside the packs, an unknown or archived aggregator', async () => {
    const t = adminSetup();
    const code = async (input: object) => rule(await t.svc.replace(admin, input as never).then(() => ({ extra: {} }), (e) => e));
    await expect(t.svc.replace(admin, dto({ routes: [{ method: 'mtn_momo', aggregator: 'agg', priority: 1 }, { method: 'mtn_momo', aggregator: 'agg', priority: 2 }] }) as never)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(await code(dto({ routes: [{ method: 'mtn_momo', aggregator: 'agg', priority: 1, enabled: false }] }))).toMatchObject({ rule: 'PAY-ROUTE-EMPTY' });
    expect(await code(dto({ routes: [{ method: 'wave', aggregator: 'agg', priority: 1 }] }))).toMatchObject({ rule: 'PAY-ROUTE-METHOD', method: 'wave', country: null });
    expect(await code(dto({ routes: [{ country: 'CM', method: 'wave', aggregator: 'agg', priority: 1 }] }))).toMatchObject({ rule: 'PAY-ROUTE-METHOD', country: 'CM' });
    expect(await code(dto({ routes: [{ country: 'SN', method: 'mtn_momo', aggregator: 'agg', priority: 1 }] }))).toMatchObject({ rule: 'PAY-ROUTE-METHOD' });
    expect(await code(dto({ routes: [{ method: 'mtn_momo', aggregator: 'ghost', priority: 1 }] }))).toMatchObject({ rule: 'PAY-ROUTE-AGGREGATOR', aggregator: 'ghost' });
    expect(await code(dto({ routes: [{ method: 'mtn_momo', aggregator: 'old', priority: 1 }] }))).toMatchObject({ rule: 'PAY-ROUTE-AGGREGATOR' });
  });

  it('optimistic concurrency: another generation is a 409 PAY-ROUTE-STALE carrying the current one', async () => {
    const t = adminSetup({ generation: 9 });
    await expect(t.svc.replace(admin, dto() as never)).rejects.toMatchObject({ code: 'CONFLICT', extra: { details: { rule: 'PAY-ROUTE-STALE', generation: 9 } } });
  });

  it('the FIRST table must cover what the providers file served, per country, unless accepted; a table already in the database is not asked again', async () => {
    const uncovered = adminSetup({ fileRouting: { orange_money: 'filecon' } });
    uncovered.registry.last.mockReturnValue(snapshot({ fileRouting: { orange_money: 'filecon' } }));
    await expect(uncovered.svc.replace(admin, dto({ routes: [{ method: 'mtn_momo', aggregator: 'agg', priority: 1 }] }) as never)).rejects.toMatchObject({
      extra: { details: { rule: 'PAY-ROUTE-COVERAGE', uncovered: ['CM:orange_money'] } },
    });
    // Accepted explicitly, covered by a route of the country, covered by an any-country route: written.
    for (const routes of [
      { routes: [{ method: 'mtn_momo', aggregator: 'agg', priority: 1 }], accept_uncovered: ['CM:orange_money'] },
      { routes: [{ method: 'mtn_momo', aggregator: 'agg', priority: 1 }, { country: 'CM', method: 'orange_money', aggregator: 'agg', priority: 1 }] },
      { routes: [{ method: 'orange_money', aggregator: 'agg', priority: 1 }] },
    ]) {
      const ok = adminSetup({ fileRouting: { orange_money: 'filecon' } });
      ok.registry.last.mockReturnValue(snapshot({ fileRouting: { orange_money: 'filecon' } }));
      await expect(ok.svc.replace(admin, dto(routes) as never)).resolves.toMatchObject({ source: 'base' });
    }
    const later = adminSetup({ fileRouting: { orange_money: 'filecon' }, existingEnabled: 2 });
    later.registry.last.mockReturnValue(snapshot({ fileRouting: { orange_money: 'filecon' } }));
    await expect(later.svc.replace(admin, dto({ routes: [{ method: 'mtn_momo', aggregator: 'agg', priority: 1 }] }) as never)).resolves.toBeDefined();
  });

  it('a replacement soft-deletes the old table, inserts the new rows, applies the settings, bumps the generation and is audited (reason, before, after)', async () => {
    const t = adminSetup();
    await t.svc.replace(admin, dto({ settings: { breaker_min_calls: 2 } }) as never);
    const sqls = t.calls.map((c) => c.sql);
    expect(sqls.some((s) => /UPDATE payment_routes SET deleted_at = now\(\)/.test(s))).toBe(true);
    expect(sqls.filter((s) => /INSERT INTO payment_routes/.test(s))).toHaveLength(2);
    expect(sqls.some((s) => /UPDATE payment_routing_settings SET breaker_window_s = COALESCE/.test(s))).toBe(true);
    expect(sqls.some((s) => /UPDATE payment_config_state SET generation = generation \+ 1/.test(s))).toBe(true);
    const audit = t.calls.find((c) => /INSERT INTO audit_log/.test(c.sql))!;
    expect(audit.params!.slice(0, 4)).toEqual(['payment_routing', 'routage_remplace', 'u-admin', 'platform_admin']);
    expect(JSON.parse(audit.params![4] as string)).toMatchObject({ reason: 'premiere table', parametres: { breaker_min_calls: 2 } });
    expect(t.registry.invalidate).toHaveBeenCalled();
    // Without settings the settings row is untouched.
    const u = adminSetup();
    await u.svc.replace(admin, dto() as never);
    expect(u.calls.some((c) => /UPDATE payment_routing_settings SET breaker_window_s/.test(c.sql))).toBe(false);
  });

  it('halt and resume are idempotent, audited with the reason, bump the generation only when they change something', async () => {
    const running = adminSetup();
    await running.svc.halt(admin, '  arret de test ');
    expect(running.calls.some((c) => /SET halted_at = now\(\)/.test(c.sql))).toBe(true);
    expect(running.calls.find((c) => /INSERT INTO audit_log/.test(c.sql))!.params![1]).toBe('arret_global');
    expect(running.registry.invalidate).toHaveBeenCalled();
    await running.svc.resume(admin, 'rien a reprendre');
    expect(running.calls.some((c) => /SET halted_at = NULL/.test(c.sql))).toBe(false);
    const halted = adminSetup({ halted: true });
    await halted.svc.halt(admin, 'deja');
    expect(halted.calls.some((c) => /SET halted_at = now\(\)/.test(c.sql))).toBe(false);
    await halted.svc.resume(admin, 'fin');
    expect(halted.calls.find((c) => /SET halted_at = NULL/.test(c.sql))).toBeDefined();
    expect(halted.calls.filter((c) => /INSERT INTO audit_log/.test(c.sql)).map((c) => c.params![1])).toEqual(['reprise_globale']);
  });
});

describe('the salt of the weighted sharing', () => {
  it('uses PAYMENT_ROUTING_SALT when long enough, else a secret derived from the access-token secret (never empty)', async () => {
    const decide = async (env?: string) => {
      if (env === undefined) delete process.env.PAYMENT_ROUTING_SALT;
      else process.env.PAYMENT_ROUTING_SALT = env;
      const two = snapshot({
        connectors: [connector('agg'), connector('b')],
        routes: [{ country: null, method: 'mtn_momo', aggregator: 'agg', priority: 1, weight: 50, enabled: true }, { country: null, method: 'mtn_momo', aggregator: 'b', priority: 1, weight: 50, enabled: true }] as RouteRow[],
      });
      const t = setup(two);
      const picks: string[] = [];
      for (let i = 0; i < 40; i++) picks.push((await t.svc.decide({ ...input, paymentId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` })).connector);
      return picks.join(',');
    };
    try {
      const derived = await decide();
      expect(await decide()).toBe(derived);
      expect(await decide('short')).toBe(derived); // too short: ignored
      const explicit = await decide('an-explicit-routing-salt-0123456789');
      expect(explicit).not.toBe(derived);
    } finally {
      delete process.env.PAYMENT_ROUTING_SALT;
    }
  });
});

describe('BE-A02-1, BE-A02-2: file routing, countries, structured warnings, coverage without masked routes, journal', () => {
  const live = (over: object = {}) => ({ aggregators: new Map([['agg', { code: 'agg', state: 'actif', activeVersion: 3, suspended: false, unavailable: null }]]), ...over }) as unknown as Partial<RegistrySnapshot>;

  it('file_routing lists routing.payment (country null, shadowed when a database code has that name); countries come from the newest published pack, with its labels', async () => {
    const t = adminSetup({ fileRouting: { orange_money: 'filecon', mtn_momo: 'agg' } });
    t.registry.last.mockReturnValue(snapshot({ fileRouting: { orange_money: 'filecon', mtn_momo: 'agg' }, knownCodes: new Set(['agg']) }));
    const v = await t.svc.get(admin);
    expect(v.file_routing).toEqual([{ country: null, method: 'orange_money', connector: 'filecon', shadowed: false }, { country: null, method: 'mtn_momo', connector: 'agg', shadowed: true }]);
    expect(v.countries).toEqual([{ country: 'CM', pack_version: expect.any(String), methods: [{ code: 'mtn_momo', label: 'mtn_momo' }, { code: 'orange_money', label: 'orange_money' }] }]);
  });

  it('aucune_route in connector mode: nothing in the database, and no file route that a database code does not mask; route_fichier_masquee for the masked ones', async () => {
    jest.spyOn(configModule, 'config').mockReturnValue({ paymentProvider: 'connector' } as never);
    try {
      const none = adminSetup();
      none.registry.last.mockReturnValue(snapshot({ fileRouting: {} }));
      none.ds.query.mockImplementation((async (sql: string) => (/payment_config_state/.test(sql) ? [{ generation: '1' }] : /payment_routing_settings/.test(sql) ? [{ ...SETTINGS, halted_at: null }] : [])) as never);
      expect((await none.svc.get(admin)).warnings).toEqual([expect.objectContaining({ code: 'aucune_route', country: null, method: null, aggregator: null })]);
      const masked = adminSetup({ fileRouting: { orange_money: 'agg' } });
      masked.registry.last.mockReturnValue(snapshot({ fileRouting: { orange_money: 'agg' }, knownCodes: new Set(['agg']) }));
      masked.ds.query.mockImplementation((async (sql: string) => (/payment_config_state/.test(sql) ? [{ generation: '1' }] : /payment_routing_settings/.test(sql) ? [{ ...SETTINGS, halted_at: null }] : [])) as never);
      const w = (await masked.svc.get(admin)).warnings;
      expect(w).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'aucune_route' }), expect.objectContaining({ code: 'route_fichier_masquee', method: 'orange_money', aggregator: 'agg' })]));
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('moyen_non_couvert follows the file (only non masked routes) when the file is the routing; agregateur_inutilisable for an active route to an aggregator that serves nothing', async () => {
    const f = adminSetup({ fileRouting: { orange_money: 'filecon' } });
    f.registry.last.mockReturnValue(snapshot({ fileRouting: { orange_money: 'filecon' } }));
    f.ds.query.mockImplementation((async (sql: string) => (/payment_routes/.test(sql) ? [] : /payment_config_state/.test(sql) ? [{ generation: '1' }] : [{ ...SETTINGS, halted_at: null }])) as never);
    const fw = (await f.svc.get(admin)).warnings;
    expect(fw).toEqual([expect.objectContaining({ code: 'moyen_non_couvert', country: 'CM', method: 'mtn_momo' })]);
    for (const runtime of [undefined, { suspended: true }, { unavailable: { reason: 'integrite_invalide', since: new Date() } }, { activeVersion: null }]) {
      const t = adminSetup();
      t.registry.last.mockReturnValue(snapshot({ runtime: runtime ? { agg: { activeVersion: 3, suspended: false, unavailable: null, ...runtime } } : {} }));
      const w = (await t.svc.get(admin)).warnings;
      expect(w).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'agregateur_inutilisable', method: 'mtn_momo', aggregator: 'agg' })]));
    }
    const ok = adminSetup();
    ok.registry.last.mockReturnValue(snapshot({ ...live() }));
    expect((await ok.svc.get(admin)).warnings.some((x) => x.code === 'agregateur_inutilisable')).toBe(false);
  });

  it('coverage ignores a file route masked by a database code of the same name', async () => {
    const t = adminSetup({ fileRouting: { orange_money: 'agg' } });
    t.registry.last.mockReturnValue(snapshot({ fileRouting: { orange_money: 'agg' }, knownCodes: new Set(['agg']) }));
    await expect(t.svc.replace(admin, dto({ routes: [{ method: 'mtn_momo', aggregator: 'agg', priority: 1 }] }) as never)).resolves.toMatchObject({ source: 'base' });
  });

  it('journal: platform roles only, entries without an entity id, newest first, the reason lifted from the diff, hasMore from limit + 1', async () => {
    const t = adminSetup();
    const at = new Date('2026-12-05T10:00:00Z');
    t.ds.query.mockImplementation((async (sql: string, p: unknown[]) => (/FROM audit_log/.test(sql) ? [{ at, action: 'arret_global', actor_id: 'u', actor_role: 'platform_admin', diff: { reason: 'incident' } }, { at, action: 'reprise_globale', actor_id: 'u', actor_role: null, diff: null }].slice(0, Number(p[1])) : [])) as never);
    await expect(t.svc.journal(farmer, 1, 0)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const r = await t.svc.journal(ops, 1, 0);
    expect(r).toEqual({ data: [{ at: at.toISOString(), action: 'arret_global', actor_id: 'u', actor_role: 'platform_admin', reason: 'incident', diff: { reason: 'incident' } }], hasMore: true });
    const all = await t.svc.journal(ops, 5, 0);
    expect(all.hasMore).toBe(false);
    expect(all.data[1]).toMatchObject({ reason: null, diff: null });
  });

  it('notifications: halt, resume and replace write them in the transaction and count after the commit; a no-op notifies nobody', async () => {
    const notifications = { notify: jest.fn(async () => 2), changed: jest.fn() };
    const t = adminSetup();
    (t.svc as unknown as { notifications: unknown }).notifications = notifications;
    await t.svc.replace(admin, dto() as never);
    expect(notifications.notify).toHaveBeenCalledWith(expect.anything(), admin, expect.objectContaining({ action: 'routage_remplace', entity: 'payment_routing', entityId: null, reason: 'premiere table' }));
    expect(notifications.changed).toHaveBeenCalledWith('routage_remplace');
    const idle = adminSetup({ halted: false });
    (idle.svc as unknown as { notifications: unknown }).notifications = notifications;
    notifications.notify.mockClear();
    await idle.svc.resume(admin, 'rien a reprendre');
    expect(notifications.notify).not.toHaveBeenCalled();
    await idle.svc.halt(admin, 'incident');
    expect(notifications.notify).toHaveBeenCalledWith(expect.anything(), admin, expect.objectContaining({ action: 'arret_global', reason: 'incident' }));
    const halted = adminSetup({ halted: true });
    (halted.svc as unknown as { notifications: unknown }).notifications = notifications;
    notifications.notify.mockClear();
    notifications.changed.mockClear();
    await halted.svc.halt(admin, 'deja arrete');
    expect(notifications.notify).not.toHaveBeenCalled();
    expect(notifications.changed).not.toHaveBeenCalled();
    await halted.svc.resume(admin, 'fin');
    expect(notifications.changed).toHaveBeenCalledWith('reprise_globale');
  });

  it('assertTestAdmissible: the global halt, a suspended or unavailable aggregator and an open breaker refuse a paid test with PAY-SUSPENDED', async () => {
    const ok = setup(snapshot({ ...live() }));
    await expect(ok.svc.assertTestAdmissible('agg')).resolves.toBeUndefined();
    const halted = setup(snapshot({ halted: { at: new Date(), by: null, reason: null } }));
    await expect(halted.svc.assertTestAdmissible('agg')).rejects.toMatchObject({ extra: { details: { rule: 'PAY-SUSPENDED' } } });
    const suspended = setup(snapshot({ runtime: { agg: { suspended: true, unavailable: null } } }));
    await expect(suspended.svc.assertTestAdmissible('agg')).rejects.toMatchObject({ extra: { details: { rule: 'PAY-SUSPENDED' } } });
    const down = setup(snapshot({ runtime: { agg: { suspended: false, unavailable: { reason: 'integrite_invalide', since: new Date() } } } }));
    await expect(down.svc.assertTestAdmissible('agg')).rejects.toMatchObject({ extra: { details: { rule: 'PAY-SUSPENDED' } } });
    const open = setup(snapshot({ ...live() }));
    (open.breaker as unknown as { health: jest.Mock }).health = jest.fn(async () => ({ breaker: 'ouvert' }));
    await expect(open.svc.assertTestAdmissible('agg')).rejects.toMatchObject({ extra: { details: { rule: 'PAY-SUSPENDED' } } });
  });
});

describe('m-3: an identical table is a no-op', () => {
  const cur = [
    { country: null, method: 'orange_money', aggregator: 'nok', priority: 1, weight: 100, enabled: true },
    { country: 'CM', method: 'mtn_momo', aggregator: 'nok', priority: 2, weight: 70, enabled: false },
  ];
  it('sameTable: the same routes in any order, defaults as written (weight 100, enabled); any difference is a change', () => {
    expect(sameTable(cur, [{ country: 'CM', method: 'mtn_momo', aggregator: 'nok', priority: 2, weight: 70, enabled: false }, { method: 'orange_money', aggregator: 'nok', priority: 1 }])).toBe(true);
    expect(sameTable(cur, [cur[0]])).toBe(false);
    expect(sameTable(cur, [cur[0], { ...cur[1], weight: 71 }])).toBe(false);
    expect(sameTable(cur, [cur[0], { ...cur[1], enabled: true }])).toBe(false);
    expect(sameTable(cur, [cur[0], { ...cur[1], country: null }])).toBe(false);
    expect(sameTable([], [])).toBe(true);
  });
  it('sameSettings: none given, or every given value equal to the current one', () => {
    expect(sameSettings(SETTINGS, undefined)).toBe(true);
    expect(sameSettings(SETTINGS, { breaker_open_s: 120, initiate_budget_s: undefined })).toBe(true);
    expect(sameSettings(SETTINGS, { breaker_open_s: 121 })).toBe(false);
    // the DTO lets null through (IsOptional) and replace() keeps the current value for it (COALESCE): not a change
    expect(sameSettings(SETTINGS, { breaker_open_s: null, breaker_window_s: 300 })).toBe(true);
    expect(sameSettings(SETTINGS, { breaker_open_s: null, breaker_window_s: 301 })).toBe(false);
  });
});
