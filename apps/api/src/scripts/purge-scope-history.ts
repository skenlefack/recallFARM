import { Client } from 'pg';
import { purgeScopeHistory } from '../common/security/scope-history-purge';

/**
 * Purge nocturne de `membership_scope_history` avec le compte PROPRIETAIRE (MIGRATION_DATABASE_URL) : `docker compose run --rm migrate
 * purge-scope-history` (make purge-scope-history), lancee par le cron de l'hote (docs/DEPLOIEMENT.md). L'API ne peut pas la lancer (MAJ-1).
 */
async function main() {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error('MIGRATION_DATABASE_URL requis : la purge de membership_scope_history se lance avec le compte proprietaire');
  // Plain client: no application configuration needed (only the owner's URL), no statement timeout on a large purge.
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    const n = await purgeScopeHistory(db);
    // eslint-disable-next-line no-console
    console.log(`purge-scope-history : ${n} ligne(s) supprimee(s), journalisees dans audit_log`);
  } finally {
    await db.end();
  }
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e);
  process.exit(1);
});
