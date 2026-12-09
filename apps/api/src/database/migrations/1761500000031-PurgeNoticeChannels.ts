import { MigrationInterface, QueryRunner } from 'typeorm';
import { TRIAL_BACKUP_SCHEMA } from './1761500000026-TrialAccountColumns';

/** Copy of the per-channel notice timestamps taken by the down (name is part of the return plan; the up takes it back and drops it). */
export const PURGE_NOTICE_COPY = `${TRIAL_BACKUP_SCHEMA}.account_purge_items_notice`;
export const PURGE_NOTICE_COLUMNS = ['notice_sms_at', 'notice_email_at', 'notice_app_at'] as const;

/**
 * DI-04 (D-11 point 10, Q-D14-02; `purge-decouverte` criteria `notice.per_channel`): one timestamp per channel of the purge notice on
 * `account_purge_items` (`notice_sms_at`, `notice_email_at`, `notice_app_at`, timestamptz NULL): the resumption of a pass sends only the eligible
 * channels WITHOUT a timestamp. `notice_sent_at` (and its index) is unchanged: it stays the oldest timestamp of a DELIVERED channel (BB-04/DI-02).
 * No new index (read per item through `run_id`/`user_id`, already indexed by 027).
 *
 * Return (down), all or nothing: refuses (nothing changed) when `rf_backup_trial.account_purge_items_notice` is already there (copy of an earlier
 * down that no up took back); otherwise copies (id, the three timestamps) of the items holding at least one of them, then drops the three columns (no copy, and no schema, when no item holds a timestamp).
 * The next up adds the columns back, gives their timestamps back to the ids of the copy that still exist (an item deleted meanwhile is not
 * recreated, a timestamp already written is kept), then drops the copy (and `rf_backup_trial` when it is empty).
 */
export class PurgeNoticeChannels1761500000031 implements MigrationInterface {
  name = 'PurgeNoticeChannels1761500000031';

  async up(q: QueryRunner): Promise<void> {
    for (const c of PURGE_NOTICE_COLUMNS) await q.query(`ALTER TABLE account_purge_items ADD COLUMN IF NOT EXISTS ${c} timestamptz NULL`);
    if ((await q.query(`SELECT to_regclass('${PURGE_NOTICE_COPY}') AS t`))[0]?.t) {
      await q.query(
        `UPDATE account_purge_items i SET notice_sms_at = COALESCE(i.notice_sms_at, b.notice_sms_at), notice_email_at = COALESCE(i.notice_email_at, b.notice_email_at), ` +
          `notice_app_at = COALESCE(i.notice_app_at, b.notice_app_at) FROM ${PURGE_NOTICE_COPY} b WHERE b.id = i.id`,
      );
      await q.query(`DROP TABLE ${PURGE_NOTICE_COPY}`);
    }
    const left = await q.query(`SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '${TRIAL_BACKUP_SCHEMA}' LIMIT 1`);
    if (!left.length) await q.query(`DROP SCHEMA IF EXISTS ${TRIAL_BACKUP_SCHEMA} RESTRICT`);
  }

  async down(q: QueryRunner): Promise<void> {
    if ((await q.query(`SELECT to_regclass('${PURGE_NOTICE_COPY}') AS t`))[0]?.t) {
      throw new Error(
        `PurgeNoticeChannels down : ${PURGE_NOTICE_COPY} existe deja (copie d'un retour precedent que aucun up n'a repris). Rien n'est change. ` +
          `La verifier, puis la supprimer (DROP TABLE ${PURGE_NOTICE_COPY}) ou rejouer l'up, avant de recommencer.`,
      );
    }
    await q.query(`LOCK TABLE account_purge_items IN SHARE ROW EXCLUSIVE MODE`);
    const stamped = `account_purge_items WHERE notice_sms_at IS NOT NULL OR notice_email_at IS NOT NULL OR notice_app_at IS NOT NULL`;
    // Nothing to keep, nothing created: the shared schema `rf_backup_trial` is not touched by a down that loses nothing.
    if ((await q.query(`SELECT 1 FROM ${stamped} LIMIT 1`)).length) {
      await q.query(`CREATE SCHEMA IF NOT EXISTS ${TRIAL_BACKUP_SCHEMA}`);
      await q.query(`CREATE TABLE ${PURGE_NOTICE_COPY} AS SELECT id, notice_sms_at, notice_email_at, notice_app_at FROM ${stamped}`);
    }
    for (const c of PURGE_NOTICE_COLUMNS) await q.query(`ALTER TABLE account_purge_items DROP COLUMN IF EXISTS ${c}`);
  }
}
