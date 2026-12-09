import { MigrationInterface, QueryRunner } from 'typeorm';

export const OUTBOUND_EMAIL_RETENTION_INDEX = 'outbound_email_retention_idx';
export const USERS_DELETED_INDEX = 'users_deleted_at_idx';

interface Expected {
  table: string;
  /** What pg_get_indexdef must contain after the table name (columns), then the words the predicate must hold. */
  columns: string;
  predicate: RegExp[];
}
const EXPECTED: Readonly<Record<string, Expected>> = {
  [OUTBOUND_EMAIL_RETENTION_INDEX]: { table: 'outbound_messages', columns: '(queued_at)', predicate: [/channel/, /'email'/, /recipient_user_id IS NOT NULL/] },
  [USERS_DELETED_INDEX]: { table: 'users', columns: '(deleted_at)', predicate: [/deleted_at IS NOT NULL/] },
};

/**
 * `CREATE INDEX IF NOT EXISTS` keeps an object of the same name WITHOUT looking at it: an invalid index (a CONCURRENTLY build that failed) or an
 * index with another definition would be taken for ours. After the statement, the index must be on the expected table, valid, not UNIQUE, with exactly
 * the expected column and a predicate holding the expected conditions; otherwise the migration stops with a message naming the index (the transaction
 * of the migration is rolled back), as 029 does.
 */
async function assertIndex(q: QueryRunner, name: string): Promise<void> {
  const want = EXPECTED[name];
  const rows: Array<{ valid: boolean; def: string }> = await q.query(
    `SELECT i.indisvalid AS valid, pg_get_indexdef(i.indexrelid) AS def FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relname = $1 AND i.indrelid = $2::regclass`,
    [name, want.table],
  );
  const row = rows[0];
  if (!row) throw new Error(`RetentionIndexes : l'index ${name} n'existe pas apres sa creation (un objet de meme nom appartient a une autre table ?)`);
  if (!row.valid) throw new Error(`RetentionIndexes : l'index ${name} existe mais est invalide (construction CONCURRENTLY interrompue ?) : le supprimer (DROP INDEX ${name}) puis relancer`);
  const [head, predicate = ''] = row.def.split(/ WHERE /i);
  if (/CREATE UNIQUE/i.test(row.def) || !head.endsWith(want.columns) || !want.predicate.every((re) => re.test(predicate))) {
    throw new Error(`RetentionIndexes : l'index ${name} existe avec une autre definition (${row.def}) : attendu ${want.columns} avec le predicat de la migration 033. Le supprimer (DROP INDEX ${name}) puis relancer`);
  }
}

/**
 * DI-07 (BE-12, retention of P1.4; Q-ESSAI-10, Q-ESSAI-22): the two filters of the daily retention, additive only.
 *  - `outbound_email_retention_idx ON outbound_messages (queued_at) WHERE channel = 'email' AND recipient_user_id IS NOT NULL`: the e-mail rows
 *    still attached to an account and older than 90 days (`recipient_phone` '***', `body` NULL, `recipient_user_id` NULL). The anonymisation
 *    clears `recipient_user_id`, so a row LEAVES the index once treated: it only holds the 90 days still to come (~1 M e-mails a quarter at
 *    projection) and the daily pass reads its oldest end only. The existing `outbound_recipient_user_idx` leads with `recipient_user_id`
 *    (an equality), unusable for a range on `queued_at` alone.
 *  - `users_deleted_at_idx ON users (deleted_at) WHERE deleted_at IS NOT NULL`: the trial fingerprints (`trial_grants`) of accounts deleted more
 *    than 24 months ago. Only the deleted accounts are indexed (the large majority of `users` has `deleted_at` NULL): a few entries.
 * Plain CREATE INDEX, not CONCURRENTLY (TypeORM runs each migration in a transaction; the tables hold a few hundred to a few thousand rows at
 * deployment; a rebuild on a big table is done by hand, docs/DEPLOIEMENT.md). Each e-mail insert maintains one more index entry.
 * Return (down): DROP INDEX IF EXISTS, no data touched; nothing to copy. The retention code (BE-12) works without the indexes (slower), so the
 * order of return is free.
 */
export class RetentionIndexes1761500000033 implements MigrationInterface {
  name = 'RetentionIndexes1761500000033';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE INDEX IF NOT EXISTS ${OUTBOUND_EMAIL_RETENTION_INDEX} ON outbound_messages (queued_at) WHERE channel = 'email' AND recipient_user_id IS NOT NULL`,
    );
    await assertIndex(q, OUTBOUND_EMAIL_RETENTION_INDEX);
    await q.query(`CREATE INDEX IF NOT EXISTS ${USERS_DELETED_INDEX} ON users (deleted_at) WHERE deleted_at IS NOT NULL`);
    await assertIndex(q, USERS_DELETED_INDEX);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS ${USERS_DELETED_INDEX}`);
    await q.query(`DROP INDEX IF EXISTS ${OUTBOUND_EMAIL_RETENTION_INDEX}`);
  }
}
