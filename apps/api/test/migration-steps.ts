import type { DataSource } from 'typeorm';

/** Names of the executed migrations, in execution order. */
export async function executedMigrations(ds: DataSource): Promise<string[]> {
  return (await ds.query(`SELECT name FROM typeorm_migrations ORDER BY id`)).map((r: { name: string }) => r.name);
}

/**
 * Undoes `name` and every migration executed after it (a migration under test is not necessarily the
 * last one once later lots add theirs). Returns the undone names in execution order: a following
 * `runMigrations` must replay exactly these.
 */
export async function undoThrough(ds: DataSource, name: string): Promise<string[]> {
  const names = await executedMigrations(ds);
  const at = names.indexOf(name);
  if (at < 0) throw new Error(`migration ${name} non executee`);
  const after = names.slice(at);
  for (let i = 0; i < after.length; i++) await ds.undoLastMigration({ transaction: 'each' });
  return after;
}
