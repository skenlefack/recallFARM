/**
 * KvService.withLock against a REAL Redis (contre-revue P1.3 m-6): the compare-and-delete Lua script really runs.
 * Two runs, the first outlives its TTL, the second takes the lock; when the first ends, its release must not delete
 * the second run's lock.
 *
 * Needs TEST_REDIS_URL (a throwaway Redis, e.g. `docker run --rm -p 127.0.0.1:56379:6379 redis:7-alpine`). In CI the
 * variable is mandatory (request to devops in docs/plan/requests.md); locally without it the test is skipped.
 */
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { reloadConfig } from '../src/config';
import { KvService } from '../src/common/kv.service';

const url = process.env.TEST_REDIS_URL;
const itRedis = url ? it : process.env.CI ? (name: string) => it(name, () => { throw new Error('CI : TEST_REDIS_URL obligatoire (Redis jetable)'); }) : it.skip;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('KvService.withLock on a real Redis (Lua compare-and-delete)', () => {
  const env = process.env;
  let raw: Redis | undefined;
  beforeAll(() => {
    if (!url) return;
    process.env = { ...env, REDIS_URL: url };
    reloadConfig();
    raw = new Redis(url);
  });
  afterAll(async () => {
    process.env = env;
    reloadConfig();
    raw?.disconnect();
  });

  itRedis('a run that outlived its TTL does not release the lock taken by the next run', async () => {
    const first = new KvService();
    const second = new KvService();
    expect(first.backend).toBe('redis');
    const key = `e2e-${randomUUID()}`;
    let secondToken: string | null = null;
    let secondRun: Promise<string | undefined> | undefined;
    const firstRun = first.withLock(key, 300, async () => {
      await wait(450); // the 300 ms lock expires meanwhile
      secondRun = second.withLock(key, 10_000, async () => {
        secondToken = await raw!.get(`lock:${key}`);
        await wait(400);
        return 'second';
      });
      await wait(100);
      return 'first';
    });
    expect(await firstRun).toBe('first');
    // The first run's release ran the script with ITS token: the second run's lock is still there.
    expect(secondToken).toMatch(/^\d+-[0-9a-f-]{36}$/);
    expect(await raw!.get(`lock:${key}`)).toBe(secondToken);
    expect(await first.withLock(key, 10_000, async () => 'third')).toBeUndefined();
    expect(await secondRun).toBe('second');
    // Released by its owner.
    expect(await raw!.get(`lock:${key}`)).toBeNull();
    expect(await first.withLock(key, 10_000, async () => 'fourth')).toBe('fourth');
    expect(await first.delIfEquals(`lock:${key}`, 'x')).toBe(false);
    await first.onModuleDestroy();
    await second.onModuleDestroy();
  });
});
