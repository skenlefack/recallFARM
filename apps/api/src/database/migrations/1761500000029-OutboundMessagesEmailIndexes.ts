import { MigrationInterface, QueryRunner } from 'typeorm';

export const OUTBOUND_RECIPIENT_USER_INDEX = 'outbound_recipient_user_idx';
export const OUTBOUND_ALERT_INDEX = 'outbound_alert_channel_idx';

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
 * Down: DROP INDEX IF EXISTS (no data touched).
 */
export class OutboundMessagesEmailIndexes1761500000029 implements MigrationInterface {
  name = 'OutboundMessagesEmailIndexes1761500000029';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE INDEX IF NOT EXISTS ${OUTBOUND_RECIPIENT_USER_INDEX} ON outbound_messages (recipient_user_id, channel, queued_at) WHERE recipient_user_id IS NOT NULL`,
    );
    await q.query(`CREATE INDEX IF NOT EXISTS ${OUTBOUND_ALERT_INDEX} ON outbound_messages (alert_event_id, channel) WHERE alert_event_id IS NOT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS ${OUTBOUND_ALERT_INDEX}`);
    await q.query(`DROP INDEX IF EXISTS ${OUTBOUND_RECIPIENT_USER_INDEX}`);
  }
}
