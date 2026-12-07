import { MigrationInterface, QueryRunner } from 'typeorm';
import { dropTrialBackupSchemaIfEmpty, TRIAL_BACKUP_SCHEMA } from './1761500000026-TrialAccountColumns';

/** Tables created by 027, in the order of creation (the down moves them in the reverse order). */
export const SIGNUP_TRIAL_TABLES: readonly string[] = ['trial_grants', 'signup_requests', 'outbound_emails', 'account_purge_runs', 'account_purge_items'];

/** Steps of a sign-up request (contract: e-mail code, then SMS code, then done; `expiree` set by the purge of the requests at 24 h). */
export const SIGNUP_STEPS: readonly string[] = ['email', 'sms', 'termine', 'expiree'];
/** Outcomes of a finished request (contract `SignupVerifiedView.outcome`). */
export const SIGNUP_OUTCOMES: readonly string[] = ['compte_cree', 'compte_existant', 'essai_deja_utilise'];
/** Statuses of a purge run and of a purge item (docs/contracts/purge-decouverte.criteria.json). */
export const PURGE_RUN_STATUSES: readonly string[] = ['dry_run', 'preavis', 'attente', 'execution', 'termine', 'interrompu'];
export const PURGE_ITEM_STATUSES: readonly string[] = ['a_traiter', 'efface', 'exclu', 'reporte'];
/**
 * Reasons of an exclusion, as in docs/contracts/purge-decouverte.criteria.json (`exclusions[].reason`; a test compares the two lists).
 * A deferred item (`reporte`, checkout lock busy) carries no reason: NULL.
 */
export const PURGE_ITEM_REASONS: readonly string[] = [
  'paiement_au_nom', 'payeur_organisation', 'abonnement_paye', 'formule_non_retiree', 'trace_facturation', 'essai_accorde', 'adhesion',
  'compte_plateforme', 'ferme_organisation', 'ferme_partagee', 'suppression_demandee', 'cree_apres_mise_en_ligne', 'actif_pendant_preavis',
  // account restored by the return plan (EF-CON-04 erasure undone): excluded from every later pass (X-RESTORED, Q-ESSAI-23), never `a_traiter`
  'restaure',
];
/**
 * Statuses of an e-mail of the journal (the words of `outbound_messages`) and its languages (the app is French, English through i18n keys).
 * `inconnu`: the provider answered a code declared in `unknown_http` (the mail may have left; Postmark has no idempotency key, ADR-018): it
 * must be storable so that the retry logic can tell it from a failure and never resend blindly. A unit test (email-statuses.spec.ts) fails
 * when a status produced by the code (SendResult.status, DeliveryStatus, DEFERRED_STATUS) is missing here.
 */
export const EMAIL_STATUSES: readonly string[] = ['en_file', 'envoye', 'delivre', 'echoue', 'rebondi', 'reporte', 'inconnu'];
export const EMAIL_LANGS: readonly string[] = ['fr', 'en'];
/** Name of the CHECK tying an exclusion to its reason (ADR-018: `exclu` with a reason; `reporte`, `a_traiter`, `efface` without). */
export const PURGE_ITEM_REASON_CHECK = 'account_purge_items_exclu_reason_chk';
/**
 * What the CHECKs of a table taken back from `rf_backup_trial` must contain (substrings of `pg_get_constraintdef`): a copy made by an
 * earlier version of 027 (dev/recette databases only: 027 was never in production) lacks the newer CHECKs and `CREATE TABLE IF NOT EXISTS`
 * would not add them, so the up refuses such a copy instead of silently keeping a weaker table.
 */
export const EXPECTED_CHECKS: Readonly<Record<string, readonly string[]>> = {
  trial_grants: ['phone_hmac ~', 'email_hmac ~'],
  account_purge_items: ["status = 'exclu'"],
};
/**
 * The closed lists of the CHECKs, compared as COMPLETE sets with the values read from the constraint of a taken-back table (a copy that
 * lacks an old value or holds an extra one is refused, not only one that lacks the newest): table -> column -> allowed values.
 */
export const EXPECTED_LISTS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  signup_requests: { locale: EMAIL_LANGS, step: SIGNUP_STEPS, outcome: SIGNUP_OUTCOMES },
  outbound_emails: { lang: EMAIL_LANGS, status: EMAIL_STATUSES },
  account_purge_runs: { status: PURGE_RUN_STATUSES },
  account_purge_items: { status: PURGE_ITEM_STATUSES, reason: PURGE_ITEM_REASONS },
};
/**
 * Values of the closed list a CHECK of the table puts on `column` (`col = ANY (ARRAY['a'::text, ...])`), or null when there is no such CHECK.
 * Refuses (throws) when several CHECKs bear on the same column: which one is authoritative would be a guess.
 * Limits of this reading (the columns of these tables are `text` and the values are plain words): a value that contains an apostrophe
 * (`'it''s'`) would be cut, and a `varchar` column would be rendered `(col)::text = ANY (ARRAY[... ::character varying])` and not be found.
 */
export function listOfColumn(defs: readonly string[], column: string): string[] | null {
  const found = defs.filter((d) => new RegExp(`\\b${column} = ANY`).test(d));
  if (found.length > 1) throw new Error(`plusieurs CHECK sur ${column}`);
  return found.length ? [...found[0].matchAll(/'([^']*)'::text/g)].map((m) => m[1]) : null;
}
/** Columns that must stay NULLABLE on a table taken back from the backup (a secret is never stored: `body` must accept NULL). */
export const EXPECTED_NULLABLE: Readonly<Record<string, readonly string[]>> = { outbound_emails: ['body'] };
/** A fingerprint is a lower-case hex HMAC-SHA256 (64 characters): never a number or an address in clear. */
export const HMAC_HEX_RE = '^[0-9a-f]{64}$';

const list = (v: readonly string[]) => v.map((s) => `'${s}'`).join(', ');

/**
 * DI-01 (D-11, ADR-018): the server-only tables of the free sign-up, the trial, the e-mail journal and the purge of the free accounts.
 * None is synchronised to the mobile app (like `outbound_messages`, 03 section 8): no `sync_version`, `created_at` and `updated_at` only,
 * and NO foreign key to `users` (a trace must survive the erasure of the account, EF-CON-04; and the tables can be moved to the backup
 * schema by the down without depending on `users`).
 *
 *  - `trial_grants`: one row per trial given (`source` is free text: `web`, `app`, ... set by BB-01), keyed by HMAC-SHA256 fingerprints (`phone_hmac`, `email_hmac`) computed with a pepper kept
 *    outside the repository; `hash_key_id` names the key (rotation: read with every active key, write with the current one). Unique per
 *    (key, fingerprint): one trial per number AND per address, even after the account is deleted. No number, no address in clear.
 *  - `signup_requests`: a request identified by the client UUID (idempotence, 409 SIGNUP-IDEMPOTENCY when the body differs: `body_hash`);
 *    hashed codes, 10 minutes, counters of attempts and sends per step; purged at 24 h (`expires_at`). The phone and the address are kept in
 *    clear only for the life of the request (they must receive the codes and create the account), hence the 24 h purge.
 *  - `outbound_emails`: journal of the e-mails (IN-01), parallel to `outbound_messages` but with `recipient_email` and no `recipient_phone`.
 *    `body` is NULLABLE and MUST stay NULL for every template that carries a secret (sign-up code, reset or sign-in link): a secret is never
 *    stored, even hashed. Only templates without secret (notices, receipts) may keep their body. Retention: to be fixed by the product
 *    owner (docs/plan/requests.md, IN-01); the purge reads `queued_at` (index `outbound_emails_queued_idx`).
 *  - `account_purge_runs`, `account_purge_items`: audit of the purge of the free accounts (DI-02). Identifiers and reasons only, never a
 *    phone number, an address or a name.
 *
 *  - `account_purge_items`: an `exclu` item always carries its reason and only an `exclu` item does (`reporte`, lock busy, stays NULL and is
 *    passed on to DI-02; ADR-018).
 *
 * `CREATE TABLE IF NOT EXISTS` skips a table taken back from the backup schema: that table keeps the constraints of the copy. The up
 * therefore checks them (EXPECTED_CHECKS) and refuses a copy made by an older version of this migration (dev/recette databases only).
 * Known and transient: while the down is in effect, `rf_backup_trial.signup_requests` (non-expired rows) and `outbound_emails` keep
 * addresses in clear outside the purge of EF-CON-04; the next up takes them back, and an erasure run during that time must also empty them.
 *
 * Return (down): the EXPIRED sign-up requests are deleted first (they hold a phone number and an address in clear and have no reason to
 * outlive their 24 h), then the tables are MOVED to the schema `rf_backup_trial` (nothing else is lost; the trial fingerprints are an
 * anti-abuse memory that must not disappear with a rollback) and the next `up` takes them back unchanged. As for 025, a copy left by an
 * earlier down that no `up` took back is never overwritten: the down refuses, and the up refuses when a live table exists too.
 */
export class SignupTrialTables1761500000027 implements MigrationInterface {
  name = 'SignupTrialTables1761500000027';

  async up(q: QueryRunner): Promise<void> {
    // Presence checks first, before any change: a refusal leaves the schema untouched.
    for (const t of SIGNUP_TRIAL_TABLES) {
      const live = await q.query(`SELECT to_regclass('public.${t}') AS t`);
      if (live[0]?.t) {
        const kept = await q.query(`SELECT to_regclass('${TRIAL_BACKUP_SCHEMA}.${t}') AS t`);
        throw new Error(
          `SignupTrialTables : public.${t} existe deja${kept[0]?.t ? ` ET ${TRIAL_BACKUP_SCHEMA}.${t} (sauvegarde d'un down precedent) existe` : ''} : rien n'est change. ` +
            `Comparer, garder la table qui convient (DROP de l'autre ou RENAME), puis relancer.`,
        );
      }
    }
    for (const t of SIGNUP_TRIAL_TABLES) {
      const kept = await q.query(`SELECT to_regclass('${TRIAL_BACKUP_SCHEMA}.${t}') AS t`);
      if (kept[0]?.t) await q.query(`ALTER TABLE ${TRIAL_BACKUP_SCHEMA}.${t} SET SCHEMA public`);
    }
    await dropTrialBackupSchemaIfEmpty(q);
    // A table taken back from the backup keeps ITS constraints (the `CREATE TABLE IF NOT EXISTS` below skips it): refuse when they are
    // older than this migration (the transaction of the migration rolls the moves back; dev/recette only, 027 is not in production).
    for (const t of SIGNUP_TRIAL_TABLES) {
      const present = (await q.query(`SELECT to_regclass('public.${t}') AS t`))[0]?.t;
      const defs = await q.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid = to_regclass('public.${t}') AND contype = 'c' ORDER BY oid`);
      const text = defs.map((r: { d: string }) => r.d).join(' ');
      const defTexts: string[] = defs.map((r: { d: string }) => r.d);
      const lacking = (EXPECTED_CHECKS[t] ?? []).filter((frag) => !text.includes(frag));
      for (const [col, expected] of Object.entries(EXPECTED_LISTS[t] ?? {})) {
        const found = listOfColumn(defTexts, col);
        const missing = found === null ? expected : expected.filter((v) => !found.includes(v));
        const extra = found === null ? [] : found.filter((v) => !expected.includes(v));
        if (missing.length) lacking.push(`${col} : manque ${missing.join(', ')}`);
        if (extra.length) lacking.push(`${col} : en trop ${extra.join(', ')}`);
      }
      const notNull: string[] = [];
      for (const c of EXPECTED_NULLABLE[t] ?? []) {
        const col = await q.query(`SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${t}' AND column_name = '${c}'`);
        if (present && col[0]?.is_nullable !== 'YES') notNull.push(`${c} doit accepter NULL`);
      }
      if (present && notNull.length) {
        throw new Error(`SignupTrialTables : la copie reprise de ${TRIAL_BACKUP_SCHEMA}.${t} n'a pas les colonnes attendues (${notNull.join(', ')}) : rien n'est change. Recreer la table ou corriger la colonne a la main.`);
      }
      // A table that is absent is created below with every CHECK: only a taken-back table is compared.
      if (present && lacking.length) {
        throw new Error(
          `SignupTrialTables : la copie reprise de ${TRIAL_BACKUP_SCHEMA}.${t} n'a pas les CHECK attendus (${lacking.join(', ')}) : rien n'est change. ` +
            `Recreer la table (DROP, puis relancer) ou ajouter les CHECK a la main.`,
        );
      }
    }

    await q.query(`CREATE TABLE IF NOT EXISTS trial_grants (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      phone_hmac text NOT NULL CHECK (phone_hmac ~ '${HMAC_HEX_RE}'),
      email_hmac text NOT NULL CHECK (email_hmac ~ '${HMAC_HEX_RE}'),
      hash_key_id text NOT NULL,
      user_id uuid,
      trial_code text NOT NULL,
      source text NOT NULL,
      granted_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT trial_grants_phone_uq UNIQUE (hash_key_id, phone_hmac),
      CONSTRAINT trial_grants_email_uq UNIQUE (hash_key_id, email_hmac)
    )`);
    await q.query(`CREATE INDEX IF NOT EXISTS trial_grants_user_idx ON trial_grants (user_id) WHERE user_id IS NOT NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS trial_grants_granted_idx ON trial_grants (granted_at)`);

    await q.query(`CREATE TABLE IF NOT EXISTS signup_requests (
      id uuid PRIMARY KEY,
      body_hash text NOT NULL,
      phone text NOT NULL,
      phone_range text NOT NULL,
      email text NOT NULL,
      email_norm text NOT NULL,
      full_name text,
      locale text NOT NULL DEFAULT 'fr' CHECK (locale IN ('fr', 'en')),
      country text,
      consents jsonb NOT NULL DEFAULT '{}'::jsonb,
      ip_hash text,
      ip_prefix_hash text,
      step text NOT NULL DEFAULT 'email' CHECK (step IN (${list(SIGNUP_STEPS)})),
      email_code_hash text,
      email_code_expires_at timestamptz,
      email_attempts int NOT NULL DEFAULT 0 CHECK (email_attempts >= 0),
      email_sends int NOT NULL DEFAULT 0 CHECK (email_sends >= 0),
      email_verified_at timestamptz,
      sms_code_hash text,
      sms_code_expires_at timestamptz,
      sms_attempts int NOT NULL DEFAULT 0 CHECK (sms_attempts >= 0),
      sms_sends int NOT NULL DEFAULT 0 CHECK (sms_sends >= 0),
      sms_verified_at timestamptz,
      last_sent_at timestamptz,
      outcome text CHECK (outcome IS NULL OR outcome IN (${list(SIGNUP_OUTCOMES)})),
      user_id uuid,
      completed_at timestamptz,
      expires_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await q.query(`CREATE INDEX IF NOT EXISTS signup_requests_phone_idx ON signup_requests (phone, created_at)`);
    await q.query(`CREATE INDEX IF NOT EXISTS signup_requests_email_idx ON signup_requests (email_norm, created_at)`);
    await q.query(`CREATE INDEX IF NOT EXISTS signup_requests_range_idx ON signup_requests (phone_range, created_at)`);
    await q.query(`CREATE INDEX IF NOT EXISTS signup_requests_ip_idx ON signup_requests (ip_hash, created_at) WHERE ip_hash IS NOT NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS signup_requests_ip_prefix_idx ON signup_requests (ip_prefix_hash, created_at) WHERE ip_prefix_hash IS NOT NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS signup_requests_expires_idx ON signup_requests (expires_at)`);

    await q.query(`CREATE TABLE IF NOT EXISTS outbound_emails (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      recipient_user_id uuid,
      organisation_id uuid,
      signup_request_id uuid,
      recipient_email text NOT NULL,
      template_code text NOT NULL,
      lang text NOT NULL DEFAULT 'fr' CHECK (lang IN (${list(EMAIL_LANGS)})),
      subject text,
      body text,
      status text NOT NULL DEFAULT 'en_file' CHECK (status IN (${list(EMAIL_STATUSES)})),
      provider text,
      provider_ref text,
      attempts int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      error_code text,
      queued_at timestamptz NOT NULL DEFAULT now(),
      sent_at timestamptz,
      delivered_at timestamptz,
      bounced_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await q.query(`CREATE INDEX IF NOT EXISTS outbound_emails_status_idx ON outbound_emails (status, queued_at)`);
    await q.query(`CREATE INDEX IF NOT EXISTS outbound_emails_recipient_user_idx ON outbound_emails (recipient_user_id, queued_at) WHERE recipient_user_id IS NOT NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS outbound_emails_signup_idx ON outbound_emails (signup_request_id) WHERE signup_request_id IS NOT NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS outbound_emails_provider_ref_idx ON outbound_emails (provider_ref) WHERE provider_ref IS NOT NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS outbound_emails_queued_idx ON outbound_emails (queued_at)`);

    await q.query(`CREATE TABLE IF NOT EXISTS account_purge_runs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      status text NOT NULL DEFAULT 'dry_run' CHECK (status IN (${list(PURGE_RUN_STATUSES)})),
      criteria_version text NOT NULL,
      po_approval_ref text,
      backup_label text,
      backup_at timestamptz,
      report jsonb NOT NULL DEFAULT '{}'::jsonb,
      notice_sent_at timestamptz,
      executed_at timestamptz,
      finished_at timestamptz,
      created_by uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await q.query(`CREATE INDEX IF NOT EXISTS account_purge_runs_status_idx ON account_purge_runs (status, created_at)`);

    await q.query(`CREATE TABLE IF NOT EXISTS account_purge_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      run_id uuid NOT NULL REFERENCES account_purge_runs(id),
      user_id uuid NOT NULL,
      status text NOT NULL DEFAULT 'a_traiter' CHECK (status IN (${list(PURGE_ITEM_STATUSES)})),
      reason text CHECK (reason IS NULL OR reason IN (${list(PURGE_ITEM_REASONS)})),
      notice_sent_at timestamptz,
      processed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT account_purge_items_run_user_uq UNIQUE (run_id, user_id),
      CONSTRAINT ${PURGE_ITEM_REASON_CHECK} CHECK ((status = 'exclu') = (reason IS NOT NULL))
    )`);
    await q.query(`CREATE INDEX IF NOT EXISTS account_purge_items_run_status_idx ON account_purge_items (run_id, status)`);
    await q.query(`CREATE INDEX IF NOT EXISTS account_purge_items_user_idx ON account_purge_items (user_id)`);
    await q.query(`CREATE INDEX IF NOT EXISTS account_purge_items_due_idx ON account_purge_items (notice_sent_at) WHERE status IN ('a_traiter', 'reporte') AND notice_sent_at IS NOT NULL`);
  }

  async down(q: QueryRunner): Promise<void> {
    // A copy left by an earlier down that no `up` took back is never overwritten or dropped: refuse, nothing is changed.
    for (const t of SIGNUP_TRIAL_TABLES) {
      const stale = await q.query(`SELECT to_regclass('${TRIAL_BACKUP_SCHEMA}.${t}') AS t`);
      if (stale[0]?.t) {
        throw new Error(
          `SignupTrialTables down : ${TRIAL_BACKUP_SCHEMA}.${t} existe deja (sauvegarde qu'aucun up n'a reprise) : rien n'est change. La verifier, puis la deplacer ou la supprimer a la main avant de relancer.`,
        );
      }
    }
    // Requests past their 24 h hold a phone number and an address in clear: they are deleted, not kept in the backup.
    await q.query(`DELETE FROM signup_requests WHERE expires_at < now()`);
    await q.query(`CREATE SCHEMA IF NOT EXISTS ${TRIAL_BACKUP_SCHEMA}`);
    for (const t of [...SIGNUP_TRIAL_TABLES].reverse()) await q.query(`ALTER TABLE ${t} SET SCHEMA ${TRIAL_BACKUP_SCHEMA}`);
  }
}
