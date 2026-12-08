import { MigrationInterface, QueryRunner } from 'typeorm';

/** Drops the backup schema when nothing is left in it (shared with 028). */
export async function dropPasswordBackupSchemaIfEmpty(q: QueryRunner): Promise<void> {
  const left = await q.query(`SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '${PASSWORD_BACKUP_SCHEMA}' LIMIT 1`);
  if (!left.length) await q.query(`DROP SCHEMA IF EXISTS ${PASSWORD_BACKUP_SCHEMA} RESTRICT`);
}

/** Schema that keeps what the down of 025 would otherwise lose (nothing is dropped with its data, as for 021, 022 and 026). */
export const PASSWORD_BACKUP_SCHEMA = 'rf_backup_password';

/**
 * D-13, ADR-020 (« Donnees »), phase console: password sign-in.
 *  - `users.password_hash`: versioned scrypt string (`$scrypt$v=1$ln=15,r=8,p=3$salt$hash`), NULL for every existing account (the migration
 *    touches no password). The CHECK only guards the shape (`$algorithm$...`), the code reads the parameters in the string.
 *  - `users.password_changed_at`: a session (access token) issued before it is refused by the guard.
 *  - `users.phone_verified_at`: proof of the number. Filled with `created_at` for the accounts already proven by a code
 *    (`otp_verified = true`): the real date is unknown, only "not null" matters.
 *  - `auth_link_tokens`: single-use link tokens (hashed SHA-256), server-only table (no sync fields, like `outbound_messages`, 03 section 8).
 *
 * Depends on the schema of `main` only (Q-MDP-08): it needs neither `users.email_verified_at` nor the e-mail index of 026, which run after
 * it (026 and 027 execute after 025: same order in production and on a new base; an older timestamp executed late is forbidden by A-02 point 10).
 *
 * Return (down): the three columns are copied to `rf_backup_password.users_password` and `auth_link_tokens` is MOVED to the same schema
 * (data and indexes kept), then columns and CHECK are dropped. The next `up` puts everything back: nothing is lost.
 */
export class PasswordAuth1761500000025 implements MigrationInterface {
  name = 'PasswordAuth1761500000025';

  async up(q: QueryRunner): Promise<void> {
    // Both presence checks first, before any change: a refusal leaves the schema untouched.
    const kept = await q.query(`SELECT to_regclass('${PASSWORD_BACKUP_SCHEMA}.users_password') AS t`);
    const tokensKept = await q.query(`SELECT to_regclass('${PASSWORD_BACKUP_SCHEMA}.auth_link_tokens') AS t`);
    if (tokensKept[0]?.t) {
      const live = await q.query(`SELECT to_regclass('public.auth_link_tokens') AS t`);
      if (live[0]?.t) {
        throw new Error(`PasswordAuth : ${PASSWORD_BACKUP_SCHEMA}.auth_link_tokens (sauvegarde d'un down precedent) ET public.auth_link_tokens existent : rien n'est change. Comparer les deux tables, garder celle qui convient (DROP de l'autre ou RENAME), puis relancer.`);
      }
    }
    await q.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash text`);
    await q.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at timestamptz`);
    await q.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz`);

    // Values kept by a previous down come back first; the back-fill only fills what is still empty.
    if (kept[0]?.t) {
      await q.query(
        `UPDATE users u SET password_hash = b.password_hash, password_changed_at = b.password_changed_at, phone_verified_at = b.phone_verified_at
           FROM ${PASSWORD_BACKUP_SCHEMA}.users_password b WHERE b.id = u.id`,
      );
      await q.query(`DROP TABLE ${PASSWORD_BACKUP_SCHEMA}.users_password`);
    }
    await q.query(`UPDATE users SET phone_verified_at = created_at WHERE otp_verified = true AND phone_verified_at IS NULL`);
    await q.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS users_password_hash_format_ck`);
    await q.query(`ALTER TABLE users ADD CONSTRAINT users_password_hash_format_ck CHECK (password_hash IS NULL OR password_hash ~ '^\\$[a-z0-9-]+\\$')`);

    if (tokensKept[0]?.t) {
      await q.query(`ALTER TABLE ${PASSWORD_BACKUP_SCHEMA}.auth_link_tokens SET SCHEMA public`);
    } else {
      await q.query(`CREATE TABLE auth_link_tokens (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        purpose text NOT NULL CHECK (purpose IN ('email_verify', 'password_reset')),
        user_id uuid REFERENCES users(id) ON DELETE CASCADE,
        signup_request_id uuid,
        email text,
        token_hash text NOT NULL,
        delivery text NOT NULL DEFAULT 'email' CHECK (delivery IN ('email', 'operator')),
        operator text,
        expires_at timestamptz NOT NULL,
        consumed_at timestamptz,
        revoked_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT auth_link_tokens_hash_uq UNIQUE (token_hash),
        CONSTRAINT auth_link_tokens_reset_user_ck CHECK (purpose <> 'password_reset' OR user_id IS NOT NULL),
        CONSTRAINT auth_link_tokens_verify_owner_ck CHECK (purpose <> 'email_verify' OR user_id IS NOT NULL OR signup_request_id IS NOT NULL),
        CONSTRAINT auth_link_tokens_operator_ck CHECK (delivery <> 'operator' OR (purpose = 'password_reset' AND operator IS NOT NULL))
      )`);
    }
    await q.query(`CREATE INDEX IF NOT EXISTS auth_link_tokens_user_open_idx ON auth_link_tokens (user_id, purpose) WHERE consumed_at IS NULL AND revoked_at IS NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS auth_link_tokens_signup_open_idx ON auth_link_tokens (signup_request_id) WHERE consumed_at IS NULL AND revoked_at IS NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS auth_link_tokens_expires_idx ON auth_link_tokens (expires_at)`);
    await dropPasswordBackupSchemaIfEmpty(q);
  }

  async down(q: QueryRunner): Promise<void> {
    // A copy left by an earlier down that no `up` took back is never overwritten, renamed or dropped: the migration refuses, with a message.
    const stale = await q.query(
      `SELECT to_regclass('${PASSWORD_BACKUP_SCHEMA}.users_password') AS u, to_regclass('${PASSWORD_BACKUP_SCHEMA}.auth_link_tokens') AS t`,
    );
    if (stale[0]?.u || stale[0]?.t) {
      throw new Error(
        `PasswordAuth down : ${PASSWORD_BACKUP_SCHEMA} contient deja une sauvegarde (users_password ou auth_link_tokens) qu'aucun up n'a reprise : rien n'est change. La verifier, puis la deplacer ou la supprimer a la main avant de relancer.`,
      );
    }
    await q.query(`CREATE SCHEMA IF NOT EXISTS ${PASSWORD_BACKUP_SCHEMA}`);
    await q.query(
      `CREATE TABLE ${PASSWORD_BACKUP_SCHEMA}.users_password AS
         SELECT id, password_hash, password_changed_at, phone_verified_at FROM users
          WHERE password_hash IS NOT NULL OR password_changed_at IS NOT NULL OR phone_verified_at IS NOT NULL`,
    );
    await q.query(`ALTER TABLE auth_link_tokens SET SCHEMA ${PASSWORD_BACKUP_SCHEMA}`);
    await q.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS users_password_hash_format_ck`);
    await q.query(`ALTER TABLE users DROP COLUMN IF EXISTS password_hash`);
    await q.query(`ALTER TABLE users DROP COLUMN IF EXISTS password_changed_at`);
    await q.query(`ALTER TABLE users DROP COLUMN IF EXISTS phone_verified_at`);
  }
}
