/**
 * withLock releases only its own lock (compare-and-delete on the token): a run that outlives its TTL
 * must not free the lock taken by the next run (revue P1.3 B1 (4)). Memory fallback and Redis path.
 */
import { reloadConfig } from '../config';

/** Minimal Redis double: SET NX PX, GET, EVAL of the compare-and-delete script (semantics replayed in JS). */
class FakeRedis {
  static instance: FakeRedis;
  readonly store = new Map<string, string>();
  readonly evals: Array<{ script: string; key: string; arg: string }> = [];
  constructor() {
    FakeRedis.instance = this;
  }
  on(): this {
    return this;
  }
  async set(key: string, value: string, ...args: Array<string | number>): Promise<'OK' | null> {
    if (args.includes('NX') && this.store.has(key)) return null;
    this.store.set(key, value);
    return 'OK';
  }
  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }
  async eval(script: string, _n: number, key: string, arg: string): Promise<number> {
    this.evals.push({ script, key, arg });
    if (this.store.get(key) !== arg) return 0;
    this.store.delete(key);
    return 1;
  }
  disconnect(): void {
    /* nothing to close */
  }
}

jest.mock('ioredis', () => ({ __esModule: true, default: FakeRedis }));

// Imported after the mock so that KvService builds a FakeRedis.
import { KvService } from './kv.service';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('KvService.withLock: compare-and-delete', () => {
  const env = process.env;
  afterEach(() => {
    process.env = env;
    reloadConfig();
  });

  it('memory: a run that outlived its TTL does not release the lock of the next run', async () => {
    process.env = { ...env, REDIS_URL: '' };
    reloadConfig();
    const kv = new KvService();
    expect(kv.backend).toBe('memory');
    let second: Promise<string | undefined> | undefined;
    const first = kv.withLock('job', 20, async () => {
      await wait(40); // lock expired meanwhile
      second = kv.withLock('job', 10_000, async () => {
        await wait(30);
        return 'second';
      });
      await wait(5);
      return 'first';
    });
    expect(await first).toBe('first');
    // The second run still holds its lock: a third run is refused.
    expect(await kv.withLock('job', 10_000, async () => 'third')).toBeUndefined();
    expect(await second).toBe('second');
    // Released by its owner: the lock can be taken again.
    expect(await kv.withLock('job', 10_000, async () => 'fourth')).toBe('fourth');
  });

  it('memory: delIfEquals deletes only the matching value', async () => {
    process.env = { ...env, REDIS_URL: '' };
    reloadConfig();
    const kv = new KvService();
    await kv.set('k', 'a', 10_000);
    expect(await kv.delIfEquals('k', 'b')).toBe(false);
    expect(await kv.get('k')).toBe('a');
    expect(await kv.delIfEquals('k', 'a')).toBe(true);
    expect(await kv.get('k')).toBeNull();
  });

  it('redis: releases through one atomic script carrying the token, never a bare DEL', async () => {
    process.env = { ...env, REDIS_URL: 'redis://test.invalid:6379' };
    reloadConfig();
    const kv = new KvService();
    expect(kv.backend).toBe('redis');
    const redis = FakeRedis.instance;
    const result = await kv.withLock('job', 10_000, async () => {
      const token = redis.store.get('lock:job');
      expect(token).toMatch(/^\d+-[0-9a-f-]{36}$/);
      // Another run took the lock after our TTL: our release must leave it in place.
      redis.store.set('lock:job', 'other-run');
      return token;
    });
    expect(redis.evals).toEqual([{ script: expect.stringContaining("redis.call('get', KEYS[1]) == ARGV[1]"), key: 'lock:job', arg: result }]);
    expect(redis.store.get('lock:job')).toBe('other-run');
    // Our own lock is released.
    redis.store.clear();
    await kv.withLock('job2', 10_000, async () => 'ok');
    expect(redis.store.has('lock:job2')).toBe(false);
    await kv.onModuleDestroy();
  });
});
