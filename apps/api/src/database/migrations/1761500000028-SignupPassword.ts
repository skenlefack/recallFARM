import { MigrationInterface, QueryRunner } from 'typeorm';
import { dropPasswordBackupSchemaIfEmpty, PASSWORD_BACKUP_SCHEMA } from './1761500000025-PasswordAuth';
import { dropTrialBackupSchemaIfEmpty, TRIAL_BACKUP_SCHEMA } from './1761500000026-TrialAccountColumns';

/** Copies made by the down (names are part of the return plan; the up takes them back and drops them). */
export const SIGNUP_PASSWORD_COPY = `${PASSWORD_BACKUP_SCHEMA}.signup_requests_password`;
export const TRIAL_PARTIAL_COPY = `${TRIAL_BACKUP_SCHEMA}.trial_grants_partial`;
export const SIGNUP_PASSWORD_CHECK = 'signup_requests_password_hash_chk';
export const TRIAL_ONE_FINGERPRINT_CHECK = 'trial_grants_one_fingerprint_chk';
/** Same shape as `users_password_hash_format_ck` (025): `$algorithm$...`. */
const PASSWORD_HASH_SHAPE = `'^\\$[a-z0-9-]+\\$'`;
/** One fresh fingerprint per row (64 lower-case hex, matches HMAC_HEX_RE; `gen_random_uuid` is volatile, evaluated for each row). */
const RANDOM_FINGERPRINT = `encode(sha256(gen_random_uuid()::text::bytea), 'hex')`;

/**
 * DI-03 (D-13, ADR-018; `auth-mot-de-passe` x-data.migration_028): sign-up by e-mail link with a password.
 *  - `signup_requests.password_hash` (NULL allowed): the hash of the password chosen at sign-up, kept for the life of the request (24 h).
 *    The CHECK only guards the shape, like `users_password_hash_format_ck`. The code columns of 027 stay (I-10: nothing destructive).
 *  - `trial_grants.phone_hmac` and `email_hmac` become NULLABLE: a fingerprint is written only for a PROVEN identifier (S-16, never a
 *    sentinel). CHECK `num_nonnulls(phone_hmac, email_hmac) >= 1`. The format CHECKs and the UNIQUE constraints of 027 are kept (NULLs never
 *    clash). No new index: `password_hash` is never a filter key.
 *
 * Return (down), all or nothing: refuses (nothing changed) when a copy of an earlier down is still there; copies (id, password_hash) of the
 * LIVE requests only to `rf_backup_password.signup_requests_password` (the expired ones are purged at 24 h anyway) and the partial rows of
 * `trial_grants` to `rf_backup_trial.trial_grants_partial` (id, phone_was_null, email_was_null, phone_random, email_random); the missing
 * fingerprint gets a random fingerprint of its own (kept in the copy) (no shared value: no UNIQUE collision, no trial blocked), then NOT NULL is set again. The next up puts the NULLs
 * back for the ids that still exist, only where the column still holds the random value (a real fingerprint written since is kept), and drops the copies.
 *
 * WARNING: after this down, the code of BB-01 (`startTrial`) would insert NULL fingerprints and fail: a down of 028 is safe only together
 * with the return of the code from before BB-01.
 */
export class SignupPassword1761500000028 implements MigrationInterface {
  name = 'SignupPassword1761500000028';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE signup_requests ADD COLUMN IF NOT EXISTS password_hash text`);
    await q.query(`ALTER TABLE signup_requests DROP CONSTRAINT IF EXISTS ${SIGNUP_PASSWORD_CHECK}`);
    await q.query(`ALTER TABLE signup_requests ADD CONSTRAINT ${SIGNUP_PASSWORD_CHECK} CHECK (password_hash IS NULL OR password_hash ~ ${PASSWORD_HASH_SHAPE})`);

    await q.query(`ALTER TABLE trial_grants ALTER COLUMN phone_hmac DROP NOT NULL`);
    await q.query(`ALTER TABLE trial_grants ALTER COLUMN email_hmac DROP NOT NULL`);
    await q.query(`ALTER TABLE trial_grants DROP CONSTRAINT IF EXISTS ${TRIAL_ONE_FINGERPRINT_CHECK}`);

    // Takes back what the down kept, for the ids that still exist only (a request purged or a grant deleted since is not recreated).
    if ((await q.query(`SELECT to_regclass('${SIGNUP_PASSWORD_COPY}') AS t`))[0]?.t) {
      await q.query(
        `UPDATE signup_requests s SET password_hash = b.password_hash FROM ${SIGNUP_PASSWORD_COPY} b WHERE b.id = s.id AND s.password_hash IS NULL`,
      );
      await q.query(`DROP TABLE ${SIGNUP_PASSWORD_COPY}`);
    }
    if ((await q.query(`SELECT to_regclass('${TRIAL_PARTIAL_COPY}') AS t`))[0]?.t) {
      await q.query(
        // NULL is put back only while the column still holds the random value the down wrote: a real fingerprint written since is kept.
        `UPDATE trial_grants g SET phone_hmac = CASE WHEN b.phone_was_null AND g.phone_hmac = b.phone_random THEN NULL ELSE g.phone_hmac END,
                                   email_hmac = CASE WHEN b.email_was_null AND g.email_hmac = b.email_random THEN NULL ELSE g.email_hmac END
           FROM ${TRIAL_PARTIAL_COPY} b WHERE b.id = g.id`,
      );
      await q.query(`DROP TABLE ${TRIAL_PARTIAL_COPY}`);
    }
    await q.query(`ALTER TABLE trial_grants ADD CONSTRAINT ${TRIAL_ONE_FINGERPRINT_CHECK} CHECK (num_nonnulls(phone_hmac, email_hmac) >= 1)`);

    await dropPasswordBackupSchemaIfEmpty(q);
    await dropTrialBackupSchemaIfEmpty(q);
  }

  async down(q: QueryRunner): Promise<void> {
    // A copy left by an earlier down that no up took back is never overwritten: refuse before any change.
    const stale = await q.query(`SELECT to_regclass('${SIGNUP_PASSWORD_COPY}') AS p, to_regclass('${TRIAL_PARTIAL_COPY}') AS t`);
    if (stale[0]?.p || stale[0]?.t) {
      throw new Error(
        `SignupPassword down : ${stale[0].p ? SIGNUP_PASSWORD_COPY : ''}${stale[0].p && stale[0].t ? ' et ' : ''}${stale[0].t ? TRIAL_PARTIAL_COPY : ''} existe deja ` +
          `(sauvegarde qu'aucun up n'a reprise) : rien n'est change. La verifier, puis la deplacer ou la supprimer a la main avant de relancer.`,
      );
    }
    await q.query(`LOCK TABLE signup_requests, trial_grants IN SHARE ROW EXCLUSIVE MODE`);

    await q.query(`CREATE SCHEMA IF NOT EXISTS ${PASSWORD_BACKUP_SCHEMA}`);
    await q.query(
      `CREATE TABLE ${SIGNUP_PASSWORD_COPY} AS SELECT id, password_hash FROM signup_requests WHERE expires_at > now() AND password_hash IS NOT NULL`,
    );
    await q.query(`ALTER TABLE signup_requests DROP CONSTRAINT IF EXISTS ${SIGNUP_PASSWORD_CHECK}`);
    await q.query(`ALTER TABLE signup_requests DROP COLUMN IF EXISTS password_hash`);

    await q.query(`CREATE SCHEMA IF NOT EXISTS ${TRIAL_BACKUP_SCHEMA}`);
    // The random fingerprint of each missing column is drawn once, kept in the copy, then written to the row.
    await q.query(
      `CREATE TABLE ${TRIAL_PARTIAL_COPY} AS
         SELECT id, phone_hmac IS NULL AS phone_was_null, email_hmac IS NULL AS email_was_null,
                CASE WHEN phone_hmac IS NULL THEN ${RANDOM_FINGERPRINT} END AS phone_random,
                CASE WHEN email_hmac IS NULL THEN ${RANDOM_FINGERPRINT} END AS email_random
           FROM trial_grants WHERE phone_hmac IS NULL OR email_hmac IS NULL`,
    );
    await q.query(
      `UPDATE trial_grants g SET phone_hmac = COALESCE(g.phone_hmac, b.phone_random), email_hmac = COALESCE(g.email_hmac, b.email_random)
         FROM ${TRIAL_PARTIAL_COPY} b WHERE b.id = g.id`,
    );
    await q.query(`ALTER TABLE trial_grants DROP CONSTRAINT IF EXISTS ${TRIAL_ONE_FINGERPRINT_CHECK}`);
    await q.query(`ALTER TABLE trial_grants ALTER COLUMN phone_hmac SET NOT NULL`);
    await q.query(`ALTER TABLE trial_grants ALTER COLUMN email_hmac SET NOT NULL`);
  }
}
