import type { Client } from 'pg';
import type { DataSource } from 'typeorm';

/** What the purge needs from a connection: a query (rows back, from a `pg` client, a TypeORM DataSource or an EntityManager). */
export interface Db {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}
/** A connection that can also run a function in ONE transaction (the per-account re-read takes row and advisory locks). */
export interface Transactor extends Db {
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
}

/** Rows of a result, whichever driver produced it (TypeORM returns the array, `pg` an object with `rows`). */
export function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  const rows = (result as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? (rows as T[]) : [];
}

export function fromClient(client: Client): Transactor {
  return {
    query: (sql, params) => client.query(sql, params),
    async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
      await client.query('BEGIN');
      try {
        const out = await fn({ query: (sql, params) => client.query(sql, params) });
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      }
    },
  };
}

export function fromDataSource(ds: DataSource): Transactor {
  return {
    query: (sql, params) => ds.query(sql, params),
    transaction: (fn) => ds.transaction((m) => fn({ query: (sql, params) => m.query(sql, params) })),
  };
}
