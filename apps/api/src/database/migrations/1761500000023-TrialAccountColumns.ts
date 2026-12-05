import { MigrationInterface, QueryRunner } from 'typeorm';
import { emailDuplicatesMessage, findEmailDuplicates } from '../email-duplicates';

/** Schema that keeps what the down of 023 and 024 would otherwise lose (nothing is dropped with its data, as for 021 and 022). */
export const TRIAL_BACKUP_SCHEMA = 'rf_backup_trial';

/**
 * DI-01 (D-11, ADR-018, E6, E9): columns of the free sign-up and of the trial.
 *  - `users.email_verified_at`: proof of the address (the code sent by e-mail). Null for every existing account (never proven).
 *  - unique index `users_email_lower_uq` on `lower(email)` among the live accounts with an address, built only AFTER the control of the
 *    duplicates (email-duplicates.ts): if two live accounts share an address up to the case, the migration stops with a message (identifiers
 *    only) and changes nothing. The old case-sensitive UNIQUE of `users.email` stays.
 *  - `subscriptions.trial_code`: code of the pack object `trial` that gave the trial (`essai_standard`); required when `status = 'essai'`.
 *    Partial index `(expires_at) WHERE status = 'essai'`: the scheduler of the end-of-trial notices (BB-04) reads only the trials.
 *
 * Return (down): the two indexes, the CHECK and the two columns are dropped; the values of the columns are first copied to
 * `rf_backup_trial` and the next `up` puts them back (nothing is lost). Rows with `status = 'essai'` keep that status.
 */
export class TrialAccountColumns1761500000023 implements MigrationInterface {
  name = 'TrialAccountColumns1761500000023';

  async up(q: QueryRunner): Promise<void> {
    // 1. Control BEFORE any change (a failure leaves the schema untouched).
    const groups = await findEmailDuplicates(q);
    if (groups.length) throw new Error(emailDuplicatesMessage(groups));

    // 2. Columns.
    await q.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at timestamptz`);
    await q.query(`ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS trial_code text`);

    // 3. Values kept by a previous down.
    const usersKept = await q.query(`SELECT to_regclass('${TRIAL_BACKUP_SCHEMA}.users_email_verified') AS t`);
    if (usersKept[0]?.t) {
      await q.query(`UPDATE users u SET email_verified_at = b.email_verified_at FROM ${TRIAL_BACKUP_SCHEMA}.users_email_verified b WHERE b.id = u.id`);
      await q.query(`DROP TABLE ${TRIAL_BACKUP_SCHEMA}.users_email_verified`);
    }
    const subsKept = await q.query(`SELECT to_regclass('${TRIAL_BACKUP_SCHEMA}.subscriptions_trial_code') AS t`);
    if (subsKept[0]?.t) {
      await q.query(`UPDATE subscriptions s SET trial_code = b.trial_code FROM ${TRIAL_BACKUP_SCHEMA}.subscriptions_trial_code b WHERE b.id = s.id`);
      await q.query(`DROP TABLE ${TRIAL_BACKUP_SCHEMA}.subscriptions_trial_code`);
    }
    await dropTrialBackupSchemaIfEmpty(q);

    // 4. Constraint and indexes (after the control; pre-existing rows cannot violate the CHECK: no 'essai' status exists yet).
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_uq ON users (lower(email)) WHERE email IS NOT NULL AND deleted_at IS NULL`);
    await q.query(`ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_trial_code_chk`);
    await q.query(`ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_trial_code_chk CHECK (status <> 'essai' OR trial_code IS NOT NULL)`);
    await q.query(`CREATE INDEX IF NOT EXISTS subscriptions_trial_expires_idx ON subscriptions (expires_at) WHERE status = 'essai'`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS subscriptions_trial_expires_idx`);
    await q.query(`ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_trial_code_chk`);
    await q.query(`DROP INDEX IF EXISTS users_email_lower_uq`);
    await q.query(`CREATE SCHEMA IF NOT EXISTS ${TRIAL_BACKUP_SCHEMA}`);
    await q.query(`DROP TABLE IF EXISTS ${TRIAL_BACKUP_SCHEMA}.users_email_verified`);
    await q.query(`CREATE TABLE ${TRIAL_BACKUP_SCHEMA}.users_email_verified AS SELECT id, email_verified_at FROM users WHERE email_verified_at IS NOT NULL`);
    await q.query(`DROP TABLE IF EXISTS ${TRIAL_BACKUP_SCHEMA}.subscriptions_trial_code`);
    await q.query(`CREATE TABLE ${TRIAL_BACKUP_SCHEMA}.subscriptions_trial_code AS SELECT id, trial_code FROM subscriptions WHERE trial_code IS NOT NULL`);
    await q.query(`ALTER TABLE users DROP COLUMN IF EXISTS email_verified_at`);
    await q.query(`ALTER TABLE subscriptions DROP COLUMN IF EXISTS trial_code`);
  }
}

/** Drops the backup schema once nothing is left in it. */
export async function dropTrialBackupSchemaIfEmpty(q: QueryRunner): Promise<void> {
  const left = await q.query(`SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '${TRIAL_BACKUP_SCHEMA}' LIMIT 1`);
  if (!left.length) await q.query(`DROP SCHEMA IF EXISTS ${TRIAL_BACKUP_SCHEMA} RESTRICT`);
}
