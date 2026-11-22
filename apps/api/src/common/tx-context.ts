import { AsyncLocalStorage } from 'async_hooks';
import { DataSource, EntityManager } from 'typeorm';

/**
 * Transaction shared by every write of one logical operation (Q-SYNC-01: one sync change = one transaction, receipt included).
 * Inside `TxContext.run(manager, fn)` the services read and write through `manager` (see `dbOf`); outside, through the
 * DataSource's own manager, exactly as before. Scoped by AsyncLocalStorage so that the signature of the services is unchanged.
 */
const als = new AsyncLocalStorage<EntityManager>();

export const TxContext = {
  run<T>(manager: EntityManager, fn: () => Promise<T>): Promise<T> {
    return als.run(manager, fn);
  },
  current(): EntityManager | undefined {
    return als.getStore();
  },
};

/** The manager to use now: the transaction of the current operation when there is one, otherwise the default manager. */
export function dbOf(ds: DataSource): EntityManager {
  return TxContext.current() ?? ds.manager;
}
