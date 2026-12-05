/**
 * ADR-017 D4 (B-04): circuit breaker per aggregator, on the in-memory KvService (the Redis path is the same calls). Opens on failure RATIO
 * with a minimum of calls in the window, fails fast while open, lets ONE trial through when the open period ends, closes on its success.
 */
import { KvService } from '../../common/kv.service';
import { BreakerSettings, PaymentBreaker } from './payment-breaker';

const S: BreakerSettings = { breaker_window_s: 300, breaker_min_calls: 4, breaker_failure_ratio_pct: 50, breaker_open_s: 120 };

describe('PaymentBreaker', () => {
  let now: number;
  let breaker: PaymentBreaker;
  beforeEach(() => {
    now = 1_800_000_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    breaker = new PaymentBreaker(new KvService());
  });
  afterEach(() => jest.restoreAllMocks());

  it('stays closed while calls succeed or are refused for sure (refus_sur is not a failure)', async () => {
    for (let i = 0; i < 10; i++) await breaker.record('nokash', i % 2 ? 'accepte' : 'refus_sur', S);
    expect((await breaker.admit('nokash', S)).state).toBe('ferme');
    expect(await breaker.health('nokash')).toMatchObject({ breaker: 'ferme', calls_window: 10, failures_window: 0, opened_until: null });
  });

  it('does not open below the minimum of calls, opens at the ratio (indisponible and inconnu count), and fails fast', async () => {
    await breaker.record('nokash', 'indisponible', S);
    await breaker.record('nokash', 'inconnu', S);
    await breaker.record('nokash', 'indisponible', S);
    expect((await breaker.admit('nokash', S)).state).toBe('ferme'); // 3 calls < 4
    await breaker.record('nokash', 'accepte', S); // 4 calls, 3 failures = 75 %
    await breaker.record('nokash', 'indisponible', S);
    expect((await breaker.admit('nokash', S)).state).toBe('ouvert');
    const h = await breaker.health('nokash');
    expect(h.breaker).toBe('ouvert');
    expect(h.opened_until).toBe(new Date(now + 120_000).toISOString());
  });

  it('does not open when failures stay under the ratio', async () => {
    for (let i = 0; i < 8; i++) await breaker.record('nokash', 'accepte', S);
    await breaker.record('nokash', 'indisponible', S); // 1 / 9
    expect((await breaker.admit('nokash', S)).state).toBe('ferme');
  });

  it('is per aggregator: another one is not affected', async () => {
    for (let i = 0; i < 5; i++) await breaker.record('nokash', 'indisponible', S);
    expect((await breaker.admit('nokash', S)).state).toBe('ouvert');
    expect((await breaker.admit('autre', S)).state).toBe('ferme');
  });

  it('half-open: after the open period ONE payment is the trial, the others still fail fast; its success closes the breaker', async () => {
    for (let i = 0; i < 5; i++) await breaker.record('nokash', 'indisponible', S);
    now += 121_000;
    expect(await breaker.health('nokash')).toMatchObject({ breaker: 'demi_ouvert' });
    const first = await breaker.admit('nokash', S);
    expect(first.state).toBe('demi_ouvert');
    expect(first.trial).toEqual(expect.any(String));
    expect(await breaker.admit('nokash', S)).toEqual({ state: 'ouvert', trial: null }); // the trial is taken
    await breaker.record('nokash', 'accepte', S, 'demi_ouvert', first.trial);
    expect((await breaker.admit('nokash', S)).state).toBe('ferme');
    expect(await breaker.health('nokash')).toMatchObject({ breaker: 'ferme', calls_window: 0 });
  });

  it('half-open: a failed trial opens it again for a full period', async () => {
    for (let i = 0; i < 5; i++) await breaker.record('nokash', 'indisponible', S);
    now += 121_000;
    const trial = await breaker.admit('nokash', S);
    expect(trial.state).toBe('demi_ouvert');
    await breaker.record('nokash', 'inconnu', S, 'demi_ouvert', trial.trial);
    expect((await breaker.admit('nokash', S)).state).toBe('ouvert');
    now += 119_000;
    expect((await breaker.admit('nokash', S)).state).toBe('ouvert');
    now += 2_000;
    expect((await breaker.admit('nokash', S)).state).toBe('demi_ouvert');
  });

  it('a trial that never reached the aggregator releases its lock; reset closes everything', async () => {
    for (let i = 0; i < 5; i++) await breaker.record('nokash', 'indisponible', S);
    now += 121_000;
    const t = await breaker.admit('nokash', S);
    expect(t.state).toBe('demi_ouvert');
    await breaker.release('nokash', t.trial);
    expect((await breaker.admit('nokash', S)).state).toBe('demi_ouvert');
    await breaker.reset('nokash');
    expect((await breaker.admit('nokash', S)).state).toBe('ferme');
  });

  it('R-01 minor 1: the trial lock is owned; a trial that outlived its lock never frees the next trial (concurrent release)', async () => {
    for (let i = 0; i < 5; i++) await breaker.record('nokash', 'indisponible', S);
    now += 121_000;
    const a = await breaker.admit('nokash', S);
    expect(a.state).toBe('demi_ouvert');
    now += 9_000;
    for (let i = 0; i < 4; i++) await breaker.record('nokash', 'indisponible', S); // other traffic opens it again while A runs
    now += 121_000; // A's lock (120 s) has expired, the new open period is over
    const b = await breaker.admit('nokash', S);
    expect(b.state).toBe('demi_ouvert');
    expect(b.trial).not.toBe(a.trial);
    // A comes back late (release, a duplicate release, its verdict): none of them frees B's lock
    await breaker.release('nokash', a.trial);
    await breaker.release('nokash', a.trial);
    await breaker.record('nokash', 'accepte', S, 'demi_ouvert', a.trial);
    expect((await breaker.admit('nokash', S)).state).not.toBe('demi_ouvert'); // never a third concurrent trial
    // B's own release frees it, once; the duplicate does nothing
    await breaker.release('nokash', b.trial);
    await breaker.release('nokash', b.trial);
  });

  it('a release without a token frees nothing (no unowned delete)', async () => {
    for (let i = 0; i < 5; i++) await breaker.record('nokash', 'indisponible', S);
    now += 121_000;
    const a = await breaker.admit('nokash', S);
    await breaker.release('nokash', null);
    expect(await breaker.admit('nokash', S)).toEqual({ state: 'ouvert', trial: null });
    await breaker.release('nokash', a.trial);
    expect((await breaker.admit('nokash', S)).state).toBe('demi_ouvert');
  });

  it('opening starts from zero counters; the trial lock outlasts one initiation (budget + 5 s) even with a short open period', async () => {
    const short: BreakerSettings = { ...S, breaker_open_s: 10, initiate_budget_s: 25 };
    for (let i = 0; i < 4; i++) await breaker.record('nokash', 'indisponible', short);
    expect(await breaker.health('nokash')).toMatchObject({ calls_window: 0, failures_window: 0 });
    now += 11_000;
    expect((await breaker.admit('nokash', short)).state).toBe('demi_ouvert');
    now += 20_000; // the first trial may still be running (25 s budget)
    expect((await breaker.admit('nokash', short)).state).toBe('ouvert');
  });

  it('the window is fixed: counts of an old window are forgotten', async () => {
    for (let i = 0; i < 3; i++) await breaker.record('nokash', 'indisponible', S);
    now += 301_000;
    await breaker.record('nokash', 'indisponible', S);
    expect((await breaker.admit('nokash', S)).state).toBe('ferme'); // 1 call in the new window
  });
});
