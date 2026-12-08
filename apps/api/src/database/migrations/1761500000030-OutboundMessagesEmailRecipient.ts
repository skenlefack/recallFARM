import { MigrationInterface, QueryRunner } from 'typeorm';

/** Backup schema of the down (names are part of the return plan; the up takes the copy back and drops it). */
export const OUTBOUND_BACKUP_SCHEMA = 'rf_backup_outbound';
export const OUTBOUND_EMAIL_PHONE_COPY = `${OUTBOUND_BACKUP_SCHEMA}.email_phone_filled`;
export const OUTBOUND_PHONE_CHECK = 'outbound_messages_phone_chk';
/** Anonymisation marker already written by the retention (retention.service.ts): the down never joins `users.phone`, a number is never written back into the journal. */
const MARKER = '***';

/**
 * DI-EM-03 (D-14, data minimisation; `rappels-email` migration_030): an e-mail row of the journal carries no phone number.
 *  - `outbound_messages.recipient_phone` becomes NULLABLE and `outbound_messages_phone_chk` CHECK (channel = 'email' OR recipient_phone IS NOT NULL):
 *    every other channel (sms, whatsapp, voice, push...) still needs its number (23514 otherwise). Existing rows are untouched (old e-mail rows
 *    keep their number). No new index: `outbound_recipient_idx (recipient_phone, queued_at)` keeps its role, NULLs only add entries that never match.
 *
 * Return (down), all or nothing: refuses (nothing changed) when `rf_backup_outbound.email_phone_filled` is still there (a copy of an earlier down
 * that no up took back); copies the ids of the rows with a NULL number to it, writes '***' in their number (no join on `users.phone`), drops the
 * CHECK and sets NOT NULL again. The next up puts NULL back for the ids of the copy that still exist, still holding '***' and on the e-mail channel
 * (a row rewritten meanwhile is kept), then drops the copy.
 *
 * WARNING (return order, docs/DEPLOIEMENT.md): go back to the code from before IN-EM-01bis FIRST (it writes NULL for e-mail rows), THEN run this down;
 * the other way round, every e-mail send would fail on a NOT NULL column. To deploy: 030 first, IN-EM-01bis after.
 */
export class OutboundMessagesEmailRecipient1761500000030 implements MigrationInterface {
  name = 'OutboundMessagesEmailRecipient1761500000030';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE outbound_messages ALTER COLUMN recipient_phone DROP NOT NULL`);
    await q.query(`ALTER TABLE outbound_messages DROP CONSTRAINT IF EXISTS ${OUTBOUND_PHONE_CHECK}`);
    await q.query(`ALTER TABLE outbound_messages ADD CONSTRAINT ${OUTBOUND_PHONE_CHECK} CHECK (channel = 'email' OR recipient_phone IS NOT NULL)`);
    if ((await q.query(`SELECT to_regclass('${OUTBOUND_EMAIL_PHONE_COPY}') AS t`))[0]?.t) {
      await q.query(
        `UPDATE outbound_messages o SET recipient_phone = NULL FROM ${OUTBOUND_EMAIL_PHONE_COPY} b WHERE b.id = o.id AND o.channel = 'email' AND o.recipient_phone = '${MARKER}'`,
      );
      await q.query(`DROP TABLE ${OUTBOUND_EMAIL_PHONE_COPY}`);
    }
    const left = await q.query(`SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '${OUTBOUND_BACKUP_SCHEMA}' LIMIT 1`);
    if (!left.length) await q.query(`DROP SCHEMA IF EXISTS ${OUTBOUND_BACKUP_SCHEMA} RESTRICT`);
  }

  async down(q: QueryRunner): Promise<void> {
    if ((await q.query(`SELECT to_regclass('${OUTBOUND_EMAIL_PHONE_COPY}') AS t`))[0]?.t) {
      throw new Error(
        `OutboundMessagesEmailRecipient down : ${OUTBOUND_EMAIL_PHONE_COPY} existe deja (copie d'un retour precedent que aucun up n'a repris). Rien n'est change. ` +
          `La verifier, puis la supprimer (DROP TABLE ${OUTBOUND_EMAIL_PHONE_COPY}) ou rejouer l'up, avant de recommencer.`,
      );
    }
    await q.query(`LOCK TABLE outbound_messages IN SHARE ROW EXCLUSIVE MODE`);
    await q.query(`CREATE SCHEMA IF NOT EXISTS ${OUTBOUND_BACKUP_SCHEMA}`);
    await q.query(`CREATE TABLE ${OUTBOUND_EMAIL_PHONE_COPY} AS SELECT id FROM outbound_messages WHERE recipient_phone IS NULL`);
    await q.query(`UPDATE outbound_messages SET recipient_phone = '${MARKER}' WHERE recipient_phone IS NULL`);
    await q.query(`ALTER TABLE outbound_messages DROP CONSTRAINT IF EXISTS ${OUTBOUND_PHONE_CHECK}`);
    await q.query(`ALTER TABLE outbound_messages ALTER COLUMN recipient_phone SET NOT NULL`);
  }
}
