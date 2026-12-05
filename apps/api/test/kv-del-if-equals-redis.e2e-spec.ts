/**
 * R-01 mineur 1: `KvService.delIfEquals` (Lua compare-and-delete) and the OWNED trial lock of the breaker on a REAL Redis (TEST_REDIS_URL).
 * Without TEST_REDIS_URL the tests are skipped locally and FAIL in CI (a lock tested only on the memory fallback proves nothing).
 */
import { randomUUID } from 'crypto';

const REDIS = process.env.TEST_REDIS_URL;
const run = REDIS ? describe : process.env.CI ? describe : describe.skip;
if (!REDIS && process.env.CI) throw new Error('CI : TEST_REDIS_URL est obligatoire (kv-del-if-equals-redis.e2e-spec.ts)');

/* eslint-disable @typescript-eslint/no-var-requires */
let kv: import('../src/common/kv.service').KvService;
let breaker: import('../src/billing/aggregators/payment-breaker').PaymentBreaker;

beforeAll(() => {
  process.env.REDIS_URL = REDIS;
  process.env.NODE_ENV = 'test';
  const { reloadConfig } = require('../src/config');
  reloadConfig();
  const { KvService } = require('../src/common/kv.service');
  const { PaymentBreaker } = require('../src/billing/aggregators/payment-breaker');
  kv = new KvService();
  breaker = new PaymentBreaker(kv);
});
afterAll(async () => {
  await kv?.onModuleDestroy();
});

run('Redis reel : compare-and-delete et verrou d essai possede', () => {
  it('the backend is Redis; delIfEquals deletes only when the value matches, atomically, once', async () => {
    expect(kv.backend).toBe('redis');
    const key = `test:${randomUUID()}`;
    expect(await kv.setNx(key, 'mine', 10_000)).toBe(true);
    expect(await kv.setNx(key, 'other', 10_000)).toBe(false);
    expect(await kv.delIfEquals(key, 'other')).toBe(false);
    expect(await kv.get(key)).toBe('mine');
    expect(await kv.delIfEquals(key, 'mine')).toBe(true);
    expect(await kv.delIfEquals(key, 'mine')).toBe(false);
    expect(await kv.get(key)).toBeNull();
  });

  it('concurrent releases of one lock: exactly one wins, and a lock expired then taken by another is never freed by the first holder', async () => {
    const key = `test:${randomUUID()}`;
    await kv.setNx(key, 'tok', 10_000);
    const results = await Promise.all(Array.from({ length: 20 }, () => kv.delIfEquals(key, 'tok')));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await kv.setNx(key, 'first', 50)).toBe(true);
    await new Promise((r) => setTimeout(r, 120)); // the first holder's lock expires
    expect(await kv.setNx(key, 'second', 10_000)).toBe(true);
    expect(await kv.delIfEquals(key, 'first')).toBe(false); // late release of the first
    expect(await kv.get(key)).toBe('second');
    await kv.del(key);
  });

  it('the breaker trial lock on Redis: one trial at a time, the late release of a slow trial does not free the next one', async () => {
    const code = `brk-${randomUUID().slice(0, 8)}`;
    const S = { breaker_window_s: 300, breaker_min_calls: 2, breaker_failure_ratio_pct: 50, breaker_open_s: 10, initiate_budget_s: 5 };
    await breaker.record(code, 'indisponible', S);
    await breaker.record(code, 'indisponible', S);
    expect((await breaker.admit(code, S)).state).toBe('ouvert');
    // age the open marker to "just ended" so that the first caller takes the trial
    await kv.set(`pay:brk:${code}:open`, String(Date.now() - 1), 60_000);
    const a = await breaker.admit(code, S);
    expect(a.state).toBe('demi_ouvert');
    expect(await breaker.admit(code, S)).toEqual({ state: 'ouvert', trial: null });
    // A's lock is lost (expired) and B takes the trial; A comes back late, twice
    await kv.del(`pay:brk:${code}:trial`);
    const b = await breaker.admit(code, S);
    expect(b.state).toBe('demi_ouvert');
    await breaker.release(code, a.trial);
    await breaker.release(code, a.trial);
    expect(await breaker.admit(code, S)).toEqual({ state: 'ouvert', trial: null }); // B still holds it
    await breaker.release(code, b.trial);
    expect((await breaker.admit(code, S)).state).toBe('demi_ouvert');
    await breaker.reset(code);
  });
});
