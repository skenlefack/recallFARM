import { MigrationInterface, QueryRunner } from 'typeorm';

export const OUTBOUND_RECIPIENT_USER_INDEX = 'outbound_recipient_user_idx';
export const OUTBOUND_ALERT_INDEX = 'outbound_alert_channel_idx';
const RECIPIENT_USER_DEF = '(recipient_user_id, channel, queued_at) WHERE (recipient_user_id IS NOT NULL)';
const ALERT_DEF = '(alert_event_id, channel) WHERE (alert_event_id IS NOT NULL)';

/**
 * `CREATE INDEX IF NOT EXISTS` keeps an object of the same name WITHOUT looking at it: an invalid index (a CONCURRENTLY build that failed) or an
 * index with another definition would be taken for ours. After the statement, the index must be valid, not UNIQUE, and have exactly the
 * expected columns and predicate; otherwise the migration stops with a message naming the index (the transaction of the migration is rolled back).
 */
async function assertIndex(q: QueryRunner, name: string, definition: string): Promise<void> {
  const rows: Array<{ valid: boolean; def: string }> = await q.query(
    `SELECT i.indisvalid AS valid, pg_get_indexdef(i.indexrelid) AS def FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relname = $1 AND i.indrelid = 'outbound_messages'::regclass`,
    [name],
  );
  const row = rows[0];
  if (!row) throw new Error(`OutboundMessagesEmailIndexes : l'index ${name} n'existe pas apres sa creation (un objet de meme nom appartient a une autre table ?)`);
  if (!row.valid) throw new Error(`OutboundMessagesEmailIndexes : l'index ${name} existe mais est invalide (construction CONCURRENTLY interrompue ?) : le supprimer (DROP INDEX ${name}) puis relancer`);
  if (/CREATE UNIQUE/i.test(row.def) || !row.def.endsWith(definition)) {
    throw new Error(`OutboundMessagesEmailIndexes : l'index ${name} existe avec une autre definition (${row.def}) : attendu ${definition}. Le supprimer (DROP INDEX ${name}) puis relancer`);
  }
}

/**
 * DI-EM-01 (D-14, `rappels-email` contact.usable_email and idempotence): two partial indexes on `outbound_messages`, additive only.
 *  - `outbound_recipient_user_idx (recipient_user_id, channel, queued_at) WHERE recipient_user_id IS NOT NULL`: "last bounced e-mail of this
 *    account in the last 30 days" (one probe per account at every pass of the scheduler). Without it the only index by recipient is
 *    `outbound_recipient_idx (recipient_phone, queued_at)`, useless for an e-mail row: a full scan at ~1 M reminders a year.
 *  - `outbound_alert_channel_idx (alert_event_id, channel) WHERE alert_event_id IS NOT NULL`: idempotence of the alerts, one row per
 *    (alert_event_id, channel). The reminders already have `outbound_reminder_idx (reminder_id, plan_offset, channel)` (InitSchema): no
 *    third index for them. The alert escalation (alerts.service) reads by (alert_event_id, plan_offset): same index.
 * Not UNIQUE on purpose: rows written before this migration may hold duplicates and a failed unique insert would break a pass; the
 * guard stays the read under the lock of the pass (spec `idempotence`).
 *
 * Plain CREATE INDEX, not CONCURRENTLY: TypeORM runs each migration in a transaction ('each') and CONCURRENTLY is refused there. The table
 * holds a few hundred rows in production, so the build takes milliseconds and the share lock (writes wait, reads go on) is not felt. The
 * projection (~330 000 e-mails a month) is reached after the index exists: it then costs one more entry per insert. A rebuild on a big
 * table would be done by hand with CONCURRENTLY (docs/DEPLOIEMENT.md section 5), as for 011.
 * Each insert now maintains TWO more indexes (one per index above, only for the rows where the predicate holds).
 * Down: DROP INDEX IF EXISTS (no data touched).
 */
export class OutboundMessagesEmailIndexes1761500000029 implements MigrationInterface {
  name = 'OutboundMessagesEmailIndexes1761500000029';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE INDEX IF NOT EXISTS ${OUTBOUND_RECIPIENT_USER_INDEX} ON outbound_messages (recipient_user_id, channel, queued_at) WHERE recipient_user_id IS NOT NULL`,
    );
    await assertIndex(q, OUTBOUND_RECIPIENT_USER_INDEX, RECIPIENT_USER_DEF);
    await q.query(`CREATE INDEX IF NOT EXISTS ${OUTBOUND_ALERT_INDEX} ON outbound_messages (alert_event_id, channel) WHERE alert_event_id IS NOT NULL`);
    await assertIndex(q, OUTBOUND_ALERT_INDEX, ALERT_DEF);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS ${OUTBOUND_ALERT_INDEX}`);
    await q.query(`DROP INDEX IF EXISTS ${OUTBOUND_RECIPIENT_USER_INDEX}`);
  }
}
