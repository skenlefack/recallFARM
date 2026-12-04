/**
 * ADR-017 D4 (B-04): choice of the route of a NEW payment. Pure rules, every branch: country then "any country", priority, weighted sharing by
 * HMAC of the payment id, removal of what cannot take the payment, PAY-LIMIT vs PAY-SUSPENDED, file routing only without any active route.
 */
import { amountVerdict, CandidateAggregator, chooseRoute, coveredMethods, RouteRow, routesFor, weightedPick } from './payment-routing.logic';

const row = (over: Partial<RouteRow> = {}): RouteRow => ({ country: null, method: 'mtn_momo', aggregator: 'nokash', priority: 1, weight: 100, enabled: true, ...over });
const cand = (over: Partial<CandidateAggregator> = {}): CandidateAggregator => ({ code: 'nokash', usable: true, describes: true, limits: {}, version: 3, ...over });
const input = (over: Partial<Parameters<typeof chooseRoute>[0]> = {}) => ({
  routes: [row()], country: 'CM', method: 'mtn_momo', amountMinor: 5000, currency: 'XAF', paymentId: '11111111-1111-4111-8111-111111111111', salt: 'salt-salt-salt-salt',
  aggregators: new Map([['nokash', cand()]]), ...over,
});

describe('routesFor', () => {
  it('takes the routes of the country first; without one, those of "any country"; never a disabled route nor another method', () => {
    const routes = [row({ country: 'CM', aggregator: 'a' }), row({ country: null, aggregator: 'b' }), row({ country: 'CM', aggregator: 'c', enabled: false }), row({ method: 'orange_money', country: 'CM', aggregator: 'd' })];
    expect(routesFor(routes, 'CM', 'mtn_momo').map((r) => r.aggregator)).toEqual(['a']);
    expect(routesFor(routes, 'SN', 'mtn_momo').map((r) => r.aggregator)).toEqual(['b']);
    expect(routesFor(routes, 'CM', 'wave')).toEqual([]);
  });
});

describe('amountVerdict', () => {
  it('ok, below the minimum, above the maximum, and a currency the limits are not written in', () => {
    const l = { currency: 'XAF', min_amount_minor: 100, max_amount_minor: 1000 };
    expect(amountVerdict(l, 100, 'XAF')).toBe('ok');
    expect(amountVerdict(l, 1000, 'XAF')).toBe('ok');
    expect(amountVerdict(l, 99, 'XAF')).toBe('min');
    expect(amountVerdict(l, 1001, 'XAF')).toBe('max');
    expect(amountVerdict(l, 500, 'EUR')).toBe('currency');
    expect(amountVerdict({}, 10 ** 9, 'EUR')).toBe('ok');
  });
});

describe('weightedPick', () => {
  const items = [{ id: 'a', weight: 70 }, { id: 'b', weight: 30 }];
  it('is deterministic for a payment id and follows the weights over many ids', () => {
    expect(weightedPick(items, 'p1', 's').id).toBe(weightedPick(items, 'p1', 's').id);
    expect(weightedPick(items, 'P1', 's').id).toBe(weightedPick(items, 'p1', 's').id); // ids are case-insensitive (UUID)
    const n = 4000;
    let a = 0;
    for (let i = 0; i < n; i++) if (weightedPick(items, `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, 'salt').id === 'a') a++;
    expect(a / n).toBeGreaterThan(0.65);
    expect(a / n).toBeLessThan(0.75);
  });

  it('the salt decides: another salt moves some payments (the client cannot choose the aggregator)', () => {
    const ids = Array.from({ length: 200 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    const moved = ids.filter((id) => weightedPick(items, id, 'salt-1').id !== weightedPick(items, id, 'salt-2').id);
    expect(moved.length).toBeGreaterThan(20);
  });

  it('a single item is returned as is; weight 0 is never picked unless every weight is 0', () => {
    expect(weightedPick([{ id: 'x', weight: 5 }], 'p', 's').id).toBe('x');
    for (let i = 0; i < 50; i++) expect(weightedPick([{ id: 'zero', weight: 0 }, { id: 'one', weight: 100 }], `p${i}`, 's').id).toBe('one');
    expect(['z1', 'z2']).toContain(weightedPick([{ id: 'z1', weight: 0 }, { id: 'z2', weight: 0 }], 'p', 's').id);
  });
});

describe('chooseRoute', () => {
  it('chooses the aggregator of the only route and carries its version and limits', () => {
    const out = chooseRoute(input({ aggregators: new Map([['nokash', cand({ limits: { daily_payin_minor: 5000 }, version: 7 })]]) }));
    expect(out).toEqual({ ok: true, choice: { aggregator: 'nokash', version: 7, limits: { daily_payin_minor: 5000 } } });
  });

  it('keeps the highest priority (1 beats 2) and shares equal priorities by weight', () => {
    const aggregators = new Map([['a', cand({ code: 'a' })], ['b', cand({ code: 'b' })], ['c', cand({ code: 'c' })]]);
    const routes = [row({ aggregator: 'a', priority: 2 }), row({ aggregator: 'b', priority: 1 }), row({ aggregator: 'c', priority: 1 })];
    const seen = new Set<string>();
    for (let i = 0; i < 60; i++) {
      const out = chooseRoute(input({ routes, aggregators, paymentId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` }));
      if (out.ok) seen.add(out.choice.aggregator);
    }
    expect([...seen].sort()).toEqual(['b', 'c']);
  });

  it('removes a suspended or unavailable aggregator and one that does not describe the method: the next priority takes the payment (manual switch, D4)', () => {
    const routes = [row({ aggregator: 'a', priority: 1 }), row({ aggregator: 'b', priority: 2 })];
    for (const bad of [{ usable: false }, { describes: false }]) {
      const out = chooseRoute(input({ routes, aggregators: new Map([['a', cand({ code: 'a', ...bad })], ['b', cand({ code: 'b' })]]) }));
      expect(out).toMatchObject({ ok: true, choice: { aggregator: 'b' } });
    }
  });

  it('an aggregator named by a route but absent from the registry is ignored', () => {
    expect(chooseRoute(input({ aggregators: new Map() }))).toEqual({ ok: false, rule: 'PAY-SUSPENDED', method: 'mtn_momo' });
  });

  it('PAY-LIMIT when the amount alone excluded every candidate, with the bounds; PAY-SUSPENDED otherwise', () => {
    const limited = cand({ limits: { currency: 'XAF', min_amount_minor: 100, max_amount_minor: 1000 } });
    expect(chooseRoute(input({ amountMinor: 5000, aggregators: new Map([['nokash', limited]]) }))).toEqual({
      ok: false, rule: 'PAY-LIMIT', method: 'mtn_momo', min: 100, max: 1000, currency: 'XAF',
    });
    // One candidate too small, one suspended: the amount did exclude one candidate, so PAY-LIMIT (nothing else could have taken it either).
    const routes = [row({ aggregator: 'nokash' }), row({ aggregator: 'off', priority: 2 })];
    const out = chooseRoute(input({ routes, amountMinor: 5000, aggregators: new Map([['nokash', limited], ['off', cand({ code: 'off', usable: false })]]) }));
    expect(out).toMatchObject({ ok: false, rule: 'PAY-LIMIT' });
    // A limit without bounds on one side keeps the other side null.
    const noMin = cand({ limits: { max_amount_minor: 10 } });
    expect(chooseRoute(input({ aggregators: new Map([['nokash', noMin]]) }))).toMatchObject({ ok: false, rule: 'PAY-LIMIT', min: null, max: 10 });
  });

  it('the bounds of several excluded candidates are merged: a later candidate without a bound keeps the earlier one', () => {
    const routes = [row({ aggregator: 'x', priority: 1 }), row({ aggregator: 'y', priority: 2 })];
    const aggregators = new Map([['x', cand({ code: 'x', limits: { currency: 'XAF', min_amount_minor: 100, max_amount_minor: 1000 } })], ['y', cand({ code: 'y', limits: { max_amount_minor: 2000 } })]]);
    expect(chooseRoute(input({ routes, aggregators, amountMinor: 5000 }))).toMatchObject({ ok: false, rule: 'PAY-LIMIT', min: 100, max: 2000, currency: 'XAF' });
  });

  it('with an amount that fits one of two aggregators, the other is simply removed', () => {
    const routes = [row({ aggregator: 'small', priority: 1 }), row({ aggregator: 'big', priority: 2 })];
    const aggregators = new Map([['small', cand({ code: 'small', limits: { max_amount_minor: 100 } })], ['big', cand({ code: 'big' })]]);
    expect(chooseRoute(input({ routes, aggregators, amountMinor: 5000 }))).toMatchObject({ ok: true, choice: { aggregator: 'big' } });
  });

  it('a halted-by-route table: a disabled route is not a route; with no active route at all the providers file serves, only if it routes the method', () => {
    const disabled = [row({ enabled: false })];
    expect(chooseRoute(input({ routes: disabled, fileRoute: 'fakeagg', aggregators: new Map([['fakeagg', cand({ code: 'fakeagg', version: null })]]) }))).toMatchObject({
      ok: true, choice: { aggregator: 'fakeagg', version: null },
    });
    expect(chooseRoute(input({ routes: [], aggregators: new Map() }))).toEqual({ ok: false, rule: 'PAY-SUSPENDED', method: 'mtn_momo' });
    // An active route in the table: the file is NOT consulted, even when the table has nothing for this method.
    expect(chooseRoute(input({ routes: [row({ method: 'orange_money' })], fileRoute: 'fakeagg', aggregators: new Map([['fakeagg', cand({ code: 'fakeagg' })]]) }))).toMatchObject({ ok: false, rule: 'PAY-SUSPENDED' });
  });
});

describe('coveredMethods', () => {
  it('lists the methods with an active route for the country (or any country), sorted; the file methods when the table has no active route', () => {
    const routes = [row({ method: 'orange_money', country: 'CM' }), row({ method: 'mtn_momo', country: null }), row({ method: 'wave', country: 'SN' }), row({ method: 'carte', country: 'CM', enabled: false })];
    expect(coveredMethods(routes, 'CM', ['file_method'])).toEqual(['mtn_momo', 'orange_money']);
    expect(coveredMethods(routes, 'SN', [])).toEqual(['mtn_momo', 'wave']);
    expect(coveredMethods([row({ enabled: false })], 'CM', ['file_method'])).toEqual(['file_method']);
    expect(coveredMethods([], 'CM', [])).toEqual([]);
  });
});
