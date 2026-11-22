import { AsyncLocalStorage } from 'async_hooks';
import { Logger } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';

/**
 * Transaction shared by every write of one logical operation (Q-SYNC-01: one sync change = one transaction, receipt included).
 * Inside `TxContext.transaction(ds, fn)` the services read and write through the transaction's manager (see `dbOf`); outside,
 * through the DataSource's own manager, exactly as before. Scoped by AsyncLocalStorage so that the signature of the services is unchanged.
 *
 * External effects (an SMS to the provider) must never run inside the transaction: they are registered with `defer` and run
 * after the COMMIT (`after()`), or never when the transaction rolls back.
 */
interface Store {
  manager?: EntityManager;
  hooks: Array<() => Promise<void>>;
}
const als = new AsyncLocalStorage<Store>();
const logger = new Logger('TxContext');

export const TxContext = {
  /** Runs `fn` in a transaction. `after()` must be called once the connection is released: it runs the deferred effects (errors are logged). */
  async transaction<T>(ds: DataSource, fn: () => Promise<T>): Promise<{ result: T; after: () => Promise<void> }> {
    const hooks: Store['hooks'] = [];
    const result = await ds.transaction((manager) => als.run({ manager, hooks }, fn));
    return {
      result,
      after: async () => {
        for (const h of hooks) {
          try {
            await h();
          } catch (e) {
            logger.error(`effet differe en echec apres COMMIT : ${(e as Error).message}`);
          }
        }
      },
    };
  },
  /** Runs `fn` as if no transaction were open (another connection: a concurrent request, another push). */
  outside<T>(fn: () => Promise<T>): Promise<T> {
    return als.run({ hooks: [] }, fn);
  },
  current(): EntityManager | undefined {
    return als.getStore()?.manager;
  },
  /** Inside a transaction: registers `fn` for after the COMMIT and returns true. Outside: returns false (the caller runs it now). */
  defer(fn: () => Promise<void>): boolean {
    const s = als.getStore();
    if (!s?.manager) return false;
    s.hooks.push(fn);
    return true;
  },
};

/** The manager to use now: the transaction of the current operation when there is one, otherwise the default manager. */
export function dbOf(ds: DataSource): EntityManager {
  return TxContext.current() ?? ds.manager;
}

/**
 * Test-only guard (NODE_ENV=test): any query that asks the DataSource for ANOTHER connection while a transaction is open
 * (a service that still reads `this.ds` instead of `dbOf(this.ds)`) would hold two connections and can exhaust the pool.
 * It fails loudly instead.
 */
if (process.env.NODE_ENV === 'test') {
  const original = DataSource.prototype.createQueryRunner;
  DataSource.prototype.createQueryRunner = function (this: DataSource, ...args: Parameters<DataSource['createQueryRunner']>) {
    if (TxContext.current()) throw new Error('TX-GUARD : requete hors de la transaction courante (utiliser dbOf(this.ds)) ; une seconde connexion peut epuiser le pool');
    return original.apply(this, args);
  };
}
