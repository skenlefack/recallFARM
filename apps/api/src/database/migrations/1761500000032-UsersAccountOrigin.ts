import { MigrationInterface, QueryRunner } from 'typeorm';

/** Backup schema of the down (names are part of the return plan; the up takes the copy back and drops it). */
export const USERS_BACKUP_SCHEMA = 'rf_backup_users';
export const ACCOUNT_ORIGIN_COPY = `${USERS_BACKUP_SCHEMA}.account_origin_site`;
export const ACCOUNT_ORIGIN_CHECK = 'users_account_origin_chk';
export const ACCOUNT_ORIGIN_FUNCTION = 'users_account_origin_immutable';
export const ACCOUNT_ORIGIN_TRIGGER = 'users_account_origin_immutable';

/**
 * DI-06 (ADR-022, `auth-mot-de-passe` 0.3.0 `x-data.migration_032`): stable marker of the origin of an account.
 *  - `users.account_origin text NOT NULL DEFAULT 'hors_site'` and CHECK `users_account_origin_chk` (`site` | `hors_site`). Only `email/verify` writes
 *    `site` (BE-MDP-04bis); every other creation path keeps the default.
 *  - Trigger `users_account_origin_immutable` (BEFORE UPDATE OF account_origin, FOR EACH ROW WHEN the value changes): any change raises. No route and no
 *    command changes it; the return plan below goes through DROP COLUMN, never through an UPDATE.
 *  - Fill = the CURRENT predicate of a site account (`phone_verified_at IS NULL AND email_verified_at IS NOT NULL`, exact now: only `email/verify` sets
 *    `email_verified_at`, migration 026 left it NULL), so that no account gains or loses an SMS when this migration runs. If the copy
 *    `rf_backup_users.account_origin_site` exists (a down took it), exactly its ids that still exist are marked `site` instead (an imported account whose
 *    address was proved after this migration stays `hors_site`), then the copy is dropped (and the schema when empty). The copy carries its date (table comment): a
 *    user created AFTER it by the code of the return and matching the predicate is marked `site` too (the old code writes no marker: otherwise a number
 *    typed on the web by a third party would receive SMS). Complement to the text of x-data.migration_032, to be confirmed at the review A-02.
 * No index: the column is only read on a `users` row already found by primary key or by phone (send, login); no query filters a set of accounts on it.
 * Sync fields unchanged (created_at, updated_at, deleted_at); the column is not synchronised to the mobile.
 *
 * Return (down), all or nothing: refuses (nothing changed) when the copy already exists; copies the ids of the `site` accounts, then drops trigger,
 * function, CHECK and column. WARNING (return order): go back to the code from before BE-MDP-04bis FIRST, then run this down; with the new code
 * live, the accounts would fall back to the predicate of 0.2.0 and an address proved at a reset would turn an imported account into a site account.
 */
export class UsersAccountOrigin1761500000032 implements MigrationInterface {
  name = 'UsersAccountOrigin1761500000032';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS account_origin text NOT NULL DEFAULT 'hors_site'`);
    await q.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS ${ACCOUNT_ORIGIN_CHECK}`);
    await q.query(`ALTER TABLE users ADD CONSTRAINT ${ACCOUNT_ORIGIN_CHECK} CHECK (account_origin IN ('site', 'hors_site'))`);
    // The fill runs BEFORE the trigger exists (it would refuse the only legitimate write of the column after creation).
    if ((await q.query(`SELECT to_regclass('${ACCOUNT_ORIGIN_COPY}') AS t`))[0]?.t) {
      // The copy remembers WHEN it was taken (table comment): an account created since by the code of the return (email/verify, predicate true) is a site
      // account too, an account that existed before the down and proved its address meanwhile is not (its origin is the copy's word).
      const taken = (await q.query(`SELECT obj_description('${ACCOUNT_ORIGIN_COPY}'::regclass, 'pg_class')::timestamptz AS at`))[0]?.at ?? null;
      await q.query(
        `UPDATE users SET account_origin = 'site' WHERE account_origin <> 'site' AND (id IN (SELECT id FROM ${ACCOUNT_ORIGIN_COPY}) OR ` +
          `($1::timestamptz IS NOT NULL AND created_at >= $1::timestamptz AND phone_verified_at IS NULL AND email_verified_at IS NOT NULL))`,
        [taken],
      );
      await q.query(`DROP TABLE ${ACCOUNT_ORIGIN_COPY}`);
    } else {
      await q.query(`UPDATE users SET account_origin = 'site' WHERE phone_verified_at IS NULL AND email_verified_at IS NOT NULL AND account_origin <> 'site'`);
    }
    await q.query(`CREATE OR REPLACE FUNCTION ${ACCOUNT_ORIGIN_FUNCTION}() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        RAISE EXCEPTION 'users.account_origin est immuable (ADR-022)' USING ERRCODE = 'integrity_constraint_violation';
      END
    $fn$`);
    await q.query(`DROP TRIGGER IF EXISTS ${ACCOUNT_ORIGIN_TRIGGER} ON users`);
    await q.query(
      `CREATE TRIGGER ${ACCOUNT_ORIGIN_TRIGGER} BEFORE UPDATE OF account_origin ON users FOR EACH ROW ` +
        `WHEN (OLD.account_origin IS DISTINCT FROM NEW.account_origin) EXECUTE FUNCTION ${ACCOUNT_ORIGIN_FUNCTION}()`,
    );
    const left = await q.query(`SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '${USERS_BACKUP_SCHEMA}' LIMIT 1`);
    if (!left.length) await q.query(`DROP SCHEMA IF EXISTS ${USERS_BACKUP_SCHEMA} RESTRICT`);
  }

  async down(q: QueryRunner): Promise<void> {
    if ((await q.query(`SELECT to_regclass('${ACCOUNT_ORIGIN_COPY}') AS t`))[0]?.t) {
      throw new Error(
        `UsersAccountOrigin down : ${ACCOUNT_ORIGIN_COPY} existe deja (copie d'un retour precedent que aucun up n'a repris). Rien n'est change. ` +
          `La verifier, puis la supprimer (DROP TABLE ${ACCOUNT_ORIGIN_COPY}) ou rejouer l'up, avant de recommencer.`,
      );
    }
    await q.query(`LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE`);
    await q.query(`CREATE SCHEMA IF NOT EXISTS ${USERS_BACKUP_SCHEMA}`);
    await q.query(`CREATE TABLE ${ACCOUNT_ORIGIN_COPY} AS SELECT id FROM users WHERE account_origin = 'site'`);
    const taken: string = (await q.query(`SELECT clock_timestamp()::text AS at`))[0].at; // users is locked: no account can be created between the copy and this date
    await q.query(`COMMENT ON TABLE ${ACCOUNT_ORIGIN_COPY} IS '${taken}'`);
    await q.query(`DROP TRIGGER IF EXISTS ${ACCOUNT_ORIGIN_TRIGGER} ON users`);
    await q.query(`DROP FUNCTION IF EXISTS ${ACCOUNT_ORIGIN_FUNCTION}()`);
    await q.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS ${ACCOUNT_ORIGIN_CHECK}`);
    await q.query(`ALTER TABLE users DROP COLUMN IF EXISTS account_origin`);
  }
}
