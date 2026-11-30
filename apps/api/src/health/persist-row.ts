import { DeepPartial, Repository } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';

/**
 * Writes one row with the fewest round trips: INSERT for a new id, UPDATE for a known one (no SELECT-before-save, no re-read).
 * `existing` is the row as it is now (or null); `patch` the columns to set; `create` the columns only a new row gets.
 * Same helper as the economy services (stock-sales), kept here because that module is not ours.
 */
export async function persistRow<T extends { id: string }>(
  repo: Repository<T>,
  existing: unknown,
  id: string,
  create: Record<string, unknown>,
  patch: Record<string, unknown>,
): Promise<void> {
  if (existing) await repo.update(id, patch as QueryDeepPartialEntity<T>);
  else await repo.insert(repo.create({ id, ...create, ...patch } as DeepPartial<T>) as QueryDeepPartialEntity<T>);
}
