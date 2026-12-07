import { MigrationInterface, QueryRunner } from 'typeorm';
import { emailDuplicatesMessage, findEmailDuplicates } from '../email-duplicates';

/** Schema that keeps what the down of 026 and 027 would otherwise lose (nothing is dropped with its data, as for 021 and 022). */
export const TRIAL_BACKUP_SCHEMA = 'rf_backup_trial';
/** Trigger that puts the proof of the address back to NULL when the address changes (and its function). */
export const EMAIL_PROOF_TRIGGER = 'users_email_proof_reset';
export const EMAIL_PROOF_FUNCTION = 'rf_users_email_proof_reset';

/**
 * DI-01 (D-11, ADR-018, E6, E9): columns of the free sign-up and of the trial.
 *  - `users.email_verified_at`: proof of the address (the code sent by e-mail). Null for every existing account (never proven).
 *  - unique index `users_email_lower_uq` on `lower(email)` among the live accounts with an address, built only AFTER the control of the
 *    duplicates (email-duplicates.ts): if two live accounts share an address up to the case, the migration stops with a message (identifiers
 *    only) and changes nothing. The old case-sensitive UNIQUE of `users.email` stays.
 *  - `subscriptions.trial_code`: code of the pack object `trial` that gave the trial (`essai_standard`); required when `status = 'essai'`.
 *    Partial index `(expires_at) WHERE status = 'essai'`: the scheduler of the end-of-trial notices (BB-04) reads only the trials.
 *
 *  - trigger `users_email_proof_reset` (BEFORE UPDATE OF email): the proof belongs to the ADDRESS, so any change of `lower(email)` puts
 *    `email_verified_at` back to NULL, whichever code path wrote the address (profile, `accounts:set-email`, ...). A path that changes the
 *    address AND proves the new one may do it in the SAME statement (the trigger leaves `email_verified_at` alone when the statement
 *    itself changed it); a path that changes the address and forgets the proof stays protected (NULL). Removing the address with a proof
 *    set in the same statement is refused by `users_email_proof_chk`.
 *  - CHECK `users_email_proof_chk`: `email_verified_at IS NULL OR email IS NOT NULL` (a proof needs an address). No production row can violate
 *    it (the column is new and NULL everywhere; the values put back from a down are put back only where the address exists); a column
 *    left by an older copy of a dev/recette database is checked BEFORE the constraint, and the up refuses with identifiers only.
 *
 * Return (down): the trigger, the two indexes, the CHECK and the two columns are dropped; the values of the columns are first copied to
 * `rf_backup_trial` (`users_email_verified` keeps the ADDRESS with the proof) and the next `up` puts them back (nothing is lost), the proof
 * only where `lower(email)` is unchanged since. A copy left by an earlier down that no `up` took back is never overwritten: the down refuses.
 * Rows with `status = 'essai'` keep that status.
 */
export class TrialAccountColumns1761500000026 implements MigrationInterface {
  name = 'TrialAccountColumns1761500000026';

  async up(q: QueryRunner): Promise<void> {
    // 1. Control BEFORE any change (a failure leaves the schema untouched). The lock keeps a concurrent writer from creating a duplicate
    //    between the control and the index (the index build would then fail halfway).
    await q.query(`LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE`);
    // A copy made by the FIRST version of this migration (code of 5 December) has no `email` column: the restore below would fail halfway (42703).
    const kept = await q.query(`SELECT to_regclass('${TRIAL_BACKUP_SCHEMA}.users_email_verified') AS t`);
    if (kept[0]?.t) {
      const hasEmail = await q.query(`SELECT 1 FROM information_schema.columns WHERE table_schema = '${TRIAL_BACKUP_SCHEMA}' AND table_name = 'users_email_verified' AND column_name = 'email'`);
      if (!hasEmail.length) {
        throw new Error(
          `TrialAccountColumns : ${TRIAL_BACKUP_SCHEMA}.users_email_verified sans colonne email (code du 5/12) : la supprimer (preuve d'adresse de dev jetable), puis relancer. Rien n'est change.`,
        );
      }
    }
    const groups = await findEmailDuplicates(q);
    if (groups.length) throw new Error(emailDuplicatesMessage(groups));

    // 2. Columns.
    await q.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at timestamptz`);
    await q.query(`ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS trial_code text`);

    // 3. Values kept by a previous down.
    const usersKept = await q.query(`SELECT to_regclass('${TRIAL_BACKUP_SCHEMA}.users_email_verified') AS t`);
    if (usersKept[0]?.t) {
      await q.query(`UPDATE users u SET email_verified_at = b.email_verified_at FROM ${TRIAL_BACKUP_SCHEMA}.users_email_verified b
          WHERE b.id = u.id AND lower(u.email) = lower(b.email)`); // the proof of an address is not given to another address
      await q.query(`DROP TABLE ${TRIAL_BACKUP_SCHEMA}.users_email_verified`);
    }
    const subsKept = await q.query(`SELECT to_regclass('${TRIAL_BACKUP_SCHEMA}.subscriptions_trial_code') AS t`);
    if (subsKept[0]?.t) {
      await q.query(`UPDATE subscriptions s SET trial_code = b.trial_code FROM ${TRIAL_BACKUP_SCHEMA}.subscriptions_trial_code b WHERE b.id = s.id`);
      await q.query(`DROP TABLE ${TRIAL_BACKUP_SCHEMA}.subscriptions_trial_code`);
    }
    await dropTrialBackupSchemaIfEmpty(q);

    // 3b. A proof without an address (a column kept by an older copy of a dev/recette database) would make the CHECK fail halfway:
    //     refuse cleanly, identifiers only (the transaction of the migration leaves the schema untouched).
    const orphan = await q.query(`SELECT id FROM users WHERE email_verified_at IS NOT NULL AND email IS NULL ORDER BY id LIMIT 20`);
    if (orphan.length) {
      throw new Error(
        `TrialAccountColumns : ${orphan.length} compte(s) avec une preuve d'adresse (email_verified_at) mais sans adresse : ${orphan.map((r: { id: string }) => r.id).join(', ')} (20 premiers). ` +
          `Rien n'est change. Remettre email_verified_at a NULL pour ces comptes, puis relancer.`,
      );
    }

    // 3c. A trial without its code (the copy of `subscriptions_trial_code` was lost) would make the CHECK fail with a raw 23514: refuse, identifiers only.
    const noCode = await q.query(`SELECT id FROM subscriptions WHERE status = 'essai' AND trial_code IS NULL ORDER BY id LIMIT 20`);
    if (noCode.length) {
      throw new Error(
        `TrialAccountColumns : ${noCode.length} abonnement(s) en essai sans trial_code : ${noCode.map((r: { id: string }) => r.id).join(', ')} (20 premiers). Rien n'est change. ` +
          `Renseigner trial_code (code de l'objet trial du pack) ou repasser ces lignes hors essai, puis relancer.`,
      );
    }

    // 4. Constraint and indexes (after the control; pre-existing rows cannot violate the CHECK: no 'essai' status exists yet).
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_uq ON users (lower(email)) WHERE email IS NOT NULL AND deleted_at IS NULL`);
    await q.query(`ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_trial_code_chk`);
    await q.query(`ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_trial_code_chk CHECK (status <> 'essai' OR trial_code IS NOT NULL)`);
    await q.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_proof_chk`);
    await q.query(`ALTER TABLE users ADD CONSTRAINT users_email_proof_chk CHECK (email_verified_at IS NULL OR email IS NOT NULL)`);
    await q.query(`CREATE INDEX IF NOT EXISTS subscriptions_trial_expires_idx ON subscriptions (expires_at) WHERE status = 'essai'`);

    // 5. The proof follows the address.
    await q.query(`CREATE OR REPLACE FUNCTION ${EMAIL_PROOF_FUNCTION}() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        IF lower(NEW.email) IS DISTINCT FROM lower(OLD.email) AND NEW.email_verified_at IS NOT DISTINCT FROM OLD.email_verified_at THEN
          NEW.email_verified_at := NULL;
        END IF;
        RETURN NEW;
      END
    $fn$`);
    await q.query(`DROP TRIGGER IF EXISTS ${EMAIL_PROOF_TRIGGER} ON users`);
    await q.query(`CREATE TRIGGER ${EMAIL_PROOF_TRIGGER} BEFORE UPDATE OF email ON users FOR EACH ROW EXECUTE FUNCTION ${EMAIL_PROOF_FUNCTION}()`);
  }

  async down(q: QueryRunner): Promise<void> {
    // A copy left by an earlier down that no `up` took back is never overwritten or dropped: refuse, nothing is changed.
    const stale = await q.query(
      `SELECT to_regclass('${TRIAL_BACKUP_SCHEMA}.users_email_verified') AS u, to_regclass('${TRIAL_BACKUP_SCHEMA}.subscriptions_trial_code') AS s`,
    );
    if (stale[0]?.u || stale[0]?.s) {
      throw new Error(
        `TrialAccountColumns down : ${TRIAL_BACKUP_SCHEMA} contient deja une sauvegarde (users_email_verified ou subscriptions_trial_code) qu'aucun up n'a reprise : rien n'est change. La verifier, puis la deplacer ou la supprimer a la main avant de relancer.`,
      );
    }
    await q.query(`DROP TRIGGER IF EXISTS ${EMAIL_PROOF_TRIGGER} ON users`);
    await q.query(`DROP FUNCTION IF EXISTS ${EMAIL_PROOF_FUNCTION}()`);
    await q.query(`DROP INDEX IF EXISTS subscriptions_trial_expires_idx`);
    await q.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_proof_chk`);
    await q.query(`ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_trial_code_chk`);
    await q.query(`DROP INDEX IF EXISTS users_email_lower_uq`);
    await q.query(`CREATE SCHEMA IF NOT EXISTS ${TRIAL_BACKUP_SCHEMA}`);
    await q.query(`CREATE TABLE ${TRIAL_BACKUP_SCHEMA}.users_email_verified AS SELECT id, email, email_verified_at FROM users WHERE email_verified_at IS NOT NULL`);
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
