import 'reflect-metadata';
import { runMigrations } from '../database/data-source';

/** Applies pending TypeORM migrations (`npm run migration:run`, container entrypoint). */
async function main() {
  // Compte PROPRIETAIRE (DDL) : MIGRATION_DATABASE_URL ; l'API, elle, se connecte avec DATABASE_URL (role applicatif sans droit de DDL).
  const url = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  const done = await runMigrations(url);
  // eslint-disable-next-line no-console
  console.log(done.length ? `Applied migrations: ${done.join(', ')}` : 'No pending migration');
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e);
  process.exit(1);
});
