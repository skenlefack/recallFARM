import { AsyncLocalStorage } from 'async_hooks';

/**
 * Memo limited to one logical operation (e.g. one sync push of 200 changes). Outside `run()` nothing is cached,
 * so ordinary requests keep reading fresh data. Used for lookups that are repeated for every change of a batch
 * (farm access check, farm overrides) and that the batch itself cannot change, except through `clear()`.
 */
const als = new AsyncLocalStorage<Map<string, unknown>>();

export const RequestMemo = {
  run<T>(fn: () => Promise<T>): Promise<T> {
    return als.run(new Map(), fn);
  },

  /** Returns the memoised value for `key`, loading it once per operation. Promises are shared (concurrent callers wait once). */
  async get<T>(key: string, load: () => Promise<T>): Promise<T> {
    const store = als.getStore();
    if (!store) return load();
    const hit = store.get(key) as Promise<T> | undefined;
    if (hit) return hit;
    const p = load();
    store.set(key, p);
    p.catch(() => store.delete(key));
    return p;
  },

  /** Drops everything memoised so far (call after a write that can change the memoised data). */
  clear(): void {
    als.getStore()?.clear();
  },
};
