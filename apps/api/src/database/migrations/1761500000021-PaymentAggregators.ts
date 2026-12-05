import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Schema where `down` keeps the aggregator tables (same plan as migration 018, but its own schema: 018 drops `rf_backup` with RESTRICT when it
 * takes its history back, which must never meet these tables). No USAGE for the application role.
 */
export const PAYMENT_BACKUP_SCHEMA = 'rf_backup_payment';

/** The seven tables of ADR-017 D1, in creation order (parents first). */
export const PAYMENT_AGGREGATOR_TABLES: readonly string[] = [
  'payment_aggregators',
  'payment_aggregator_versions',
  'payment_aggregator_secrets',
  'payment_routes',
  'payment_routing_settings',
  'payment_aggregator_tests',
  'payment_config_state',
];

/**
 * Legal state changes of a version (dossier 01 section 5). Single source: the trigger below is generated from it, and
 * `aggregator.spec.ts` compares the workflow engine to it. `approuvee -> brouillon` does not exist: an approved version is never edited again.
 */
export const VERSION_STATE_TRANSITIONS: ReadonlyArray<readonly [string, string]> = [
  ['brouillon', 'soumise'],
  ['soumise', 'approuvee'],
  ['soumise', 'brouillon'],
  ['approuvee', 'active'],
  ['active', 'retiree'],
  ['retiree', 'approuvee'],
];
const TRANSITIONS_SQL = VERSION_STATE_TRANSITIONS.map(([a, b]) => `('${a}', '${b}')`).join(', ');

/** Synchronisation columns of every table (03 section 0.1); `sync_version` is set by `rf_bump_sync_version`. */
const SYNC_COLUMNS = `
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz,
      created_by uuid,
      updated_by uuid,
      sync_version bigint NOT NULL DEFAULT nextval('sync_version_seq'),
      client_rev int NOT NULL DEFAULT 0,
      last_device_id text`;

/**
 * Agregateurs de paiement configurables (ADR-017 D1, D6 ; EF-ABO-01). Sept tables, deux index de `payments`.
 *
 *  - `payment_aggregator_versions` est IMMUABLE des la soumission (declencheur) : descripteur, mode, parametres, generations de secrets et
 *    empreinte ne changent plus ; seul l'etat avance selon le graphe du dossier (brouillon -> soumise -> approuvee -> active -> retiree),
 *    et une version ne devient `approuvee` que par quelqu'un qui ne l'a ni creee ni editee (quatre yeux, RG-PAR-04, en defense en
 *    profondeur : le service le controle d'abord). `integrity` et `integrity_kid` sont les deux SEULES colonnes de contenu modifiables
 *    apres soumission (PAY-SEC-02 : `secrets:rewrap` re-signe avec la cle active ; impossible a falsifier sans la cle maitresse).
 *  - `payment_aggregator_secrets` : format de la boite scellee de S-01 (`envelope` texte `rfsb1.<kid>...`, `kid`). Seules `envelope` et `kid`
 *    changent (rewrap : DEK re-enveloppee, chiffre inchange) ; agregateur, nom, generation, source et auteur sont immuables.
 *  - `payment_aggregator_tests` : ajout seul (UPDATE, DELETE, TRUNCATE refuses).
 *  - `payments.connector`, `connector_version`, `country` + deux index (N11 : plus de recherche par `raw->>'connector'` sans index).
 *    Remplissage depuis `raw` et le compte payeur ; `applyResult` les lira (tache B-08).
 *
 * Retour (down) : `payments.connector_version`, `country` (et `connector` si `raw` ne l'a pas) sont recopies dans `raw`, puis les colonnes sont
 * supprimees : aucune perte. Les sept tables sont DEPLACEES dans le schema `rf_backup_payment` (PAYMENT_BACKUP_SCHEMA, distinct de `rf_backup` de la migration 018 ; aucune ligne ni secret perdu) ; le `up` suivant les
 * reprend. Les declencheurs et leurs fonctions sont supprimes puis recrees par `up`.
 * Droits : comme les migrations precedentes, `ALTER DEFAULT PRIVILEGES` (app-role.ts) donne au role applicatif SELECT, INSERT, UPDATE, DELETE
 * sur ces tables ; les declencheurs, eux, ne se contournent pas sans en etre proprietaire.
 */
export class PaymentAggregators1761500000021 implements MigrationInterface {
  name = 'PaymentAggregators1761500000021';

  async up(q: QueryRunner): Promise<void> {
    await this.createTables(q);
    await this.createTriggers(q);

    await q.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS connector text`);
    await q.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS connector_version int`);
    await q.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS country text`);
    // Fill from `raw` and the payer's account, in ONE pass (idempotent: only empty cells are written).
    // Runbook: on a large `payments` table run the two CREATE INDEX below by hand with CONCURRENTLY (outside a transaction), as for 011.
    await q.query(
      `UPDATE payments p SET
         connector = COALESCE(p.connector, NULLIF(p.raw->>'connector', '')),
         connector_version = COALESCE(p.connector_version, CASE WHEN (p.raw->>'connector_version') ~ '^[0-9]{1,9}$' THEN (p.raw->>'connector_version')::int END),
         country = COALESCE(p.country, NULLIF(p.raw->>'country', ''), u.country, o.country)
       FROM payments q
       LEFT JOIN users u ON q.payer_type = 'user' AND u.id = q.payer_id
       LEFT JOIN organisations o ON q.payer_type = 'organisation' AND o.id = q.payer_id
       WHERE q.id = p.id AND (p.connector IS NULL OR p.connector_version IS NULL OR p.country IS NULL)`,
    );
    await q.query(`CREATE INDEX IF NOT EXISTS payments_connector_ref_idx ON payments (connector, provider_ref) WHERE provider_ref IS NOT NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS payments_connector_created_idx ON payments (connector, created_at)`);
    // One external reference designates ONE manual refund (BE-A02-7): the filter key of `manualRefund` on ~600 000 payments a year, and the last
    // word under a race (two administrators at once: 23505 -> 409 PAY-REFUND-REF-USED).
    await q.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS payments_manual_refund_ref_uq ON payments ((raw->'refund'->>'external_ref')) WHERE raw->'refund'->>'manual' = 'true'`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS payments_manual_refund_ref_uq`);
    await q.query(`DROP INDEX IF EXISTS payments_connector_created_idx`);
    await q.query(`DROP INDEX IF EXISTS payments_connector_ref_idx`);
    // Nothing is lost: what the columns know goes back where the previous code reads it.
    await q.query(
      `UPDATE payments SET raw = raw || jsonb_strip_nulls(jsonb_build_object(
          'connector', connector,
          'connector_version', connector_version,
          'country', country))
        WHERE connector_version IS NOT NULL OR country IS NOT NULL OR connector IS NOT NULL`,
    );
    await q.query(`ALTER TABLE payments DROP COLUMN IF EXISTS country`);
    await q.query(`ALTER TABLE payments DROP COLUMN IF EXISTS connector_version`);
    await q.query(`ALTER TABLE payments DROP COLUMN IF EXISTS connector`);

    await this.dropTriggers(q);
    await q.query(`CREATE SCHEMA IF NOT EXISTS ${PAYMENT_BACKUP_SCHEMA}`);
    for (const t of [...PAYMENT_AGGREGATOR_TABLES].reverse()) {
      // A copy left by an earlier down that nobody restored would be replaced (the newest state is the one to keep).
      await q.query(`DROP TABLE IF EXISTS ${PAYMENT_BACKUP_SCHEMA}.${t} CASCADE`);
      await q.query(`ALTER TABLE ${t} SET SCHEMA ${PAYMENT_BACKUP_SCHEMA}`);
    }
  }

  /** Creates every table, or takes back, unchanged, the copy kept by `down`. */
  private async createTables(q: QueryRunner): Promise<void> {
    for (const [name, ddl] of Object.entries(this.ddl())) {
      const kept = await q.query(`SELECT to_regclass('${PAYMENT_BACKUP_SCHEMA}.${name}') AS t`);
      if (!kept[0]?.t) {
        await q.query(ddl);
        continue;
      }
      await q.query(`ALTER TABLE ${PAYMENT_BACKUP_SCHEMA}.${name} SET SCHEMA public`);
    }
    // m-1: `request_id` came into this migration after the fact (4964c99, merged by d2ace22). A copy kept by the down of the OLD version has
    // no such column: added here, idempotent. The index takes the name of the inline UNIQUE constraint, so a database created by the new
    // version (which already has it) gets no second index.
    await q.query(`ALTER TABLE payment_aggregator_tests ADD COLUMN IF NOT EXISTS request_id uuid NOT NULL DEFAULT gen_random_uuid()`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS payment_aggregator_tests_request_id_key ON payment_aggregator_tests (request_id)`);
    const left = await q.query(`SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '${PAYMENT_BACKUP_SCHEMA}' LIMIT 1`);
    if (!left.length) await q.query(`DROP SCHEMA IF EXISTS ${PAYMENT_BACKUP_SCHEMA} RESTRICT`);
    // Singletons: one row each, created once.
    await q.query(`INSERT INTO payment_config_state (generation) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM payment_config_state)`);
    await q.query(`INSERT INTO payment_routing_settings (singleton) SELECT true WHERE NOT EXISTS (SELECT 1 FROM payment_routing_settings)`);
  }

  private ddl(): Record<string, string> {
    return {
      payment_aggregators: `CREATE TABLE payment_aggregators (
      id uuid PRIMARY KEY,
      code text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9][a-z0-9_-]{1,40}$'),
      label text NOT NULL CHECK (char_length(label) BETWEEN 2 AND 80),
      source text NOT NULL CHECK (source IN ('modele', 'fichier', 'vide')),
      template_code text,
      template_version text,
      file_connector text,
      params jsonb NOT NULL DEFAULT '{}'::jsonb,
      state text NOT NULL DEFAULT 'brouillon' CHECK (state IN ('brouillon', 'actif', 'suspendu', 'archive')),
      active_version int,
      suspended_at timestamptz,
      suspended_by uuid,
      suspended_reason text,
      balance jsonb,${SYNC_COLUMNS}
    )`,
      payment_aggregator_versions: `CREATE TABLE payment_aggregator_versions (
      id uuid PRIMARY KEY,
      aggregator_id uuid NOT NULL REFERENCES payment_aggregators(id),
      version int NOT NULL CHECK (version >= 1),
      state text NOT NULL DEFAULT 'brouillon' CHECK (state IN ('brouillon', 'soumise', 'approuvee', 'active', 'retiree')),
      descriptor jsonb NOT NULL,
      mode text CHECK (mode IN ('integration', 'production')),
      params jsonb NOT NULL DEFAULT '{}'::jsonb,
      secret_generations jsonb NOT NULL DEFAULT '{}'::jsonb,
      sha256 text CHECK (sha256 ~ '^[0-9a-f]{64}$'),
      integrity text,
      integrity_kid text,
      editors uuid[] NOT NULL DEFAULT '{}',
      reviews jsonb NOT NULL DEFAULT '[]'::jsonb,
      submitted_at timestamptz,
      approved_by uuid,
      approved_at timestamptz,
      activated_at timestamptz,
      retired_at timestamptz,${SYNC_COLUMNS},
      CONSTRAINT payment_aggregator_versions_uq UNIQUE (aggregator_id, version),
      CONSTRAINT payment_aggregator_versions_author_ck CHECK (created_by IS NOT NULL AND created_by = ANY (editors)),
      -- No unsigned version beyond the draft (ADR-017 D1): the integrity is written at submission.
      CONSTRAINT payment_aggregator_versions_signed_ck CHECK (state = 'brouillon' OR (integrity IS NOT NULL AND integrity_kid IS NOT NULL))
    )`,
      payment_aggregator_secrets: `CREATE TABLE payment_aggregator_secrets (
      id uuid PRIMARY KEY,
      aggregator_id uuid NOT NULL REFERENCES payment_aggregators(id),
      name text NOT NULL CHECK (name ~ '^[a-z0-9_]{1,40}$'),
      generation int NOT NULL CHECK (generation >= 1),
      version_id uuid REFERENCES payment_aggregator_versions(id),
      source text NOT NULL DEFAULT 'magasin' CHECK (source IN ('magasin', 'env')),
      envelope text NOT NULL CHECK (char_length(envelope) <= 6144 AND envelope ~ '^rfsb1(\\.[A-Za-z0-9_-]+){5}$'),
      kid text NOT NULL CHECK (kid ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'),
      hint text CHECK (hint IS NULL OR char_length(hint) = 4),
      set_by uuid,
      set_at timestamptz NOT NULL DEFAULT now(),${SYNC_COLUMNS},
      CONSTRAINT payment_aggregator_secrets_uq UNIQUE (aggregator_id, name, generation),
      CONSTRAINT payment_aggregator_secrets_kid_ck CHECK (split_part(envelope, '.', 2) = kid)
    )`,
      payment_routes: `CREATE TABLE payment_routes (
      id uuid PRIMARY KEY,
      country text CHECK (country IS NULL OR country ~ '^[A-Z]{2}$'),
      method text NOT NULL CHECK (method ~ '^[a-z0-9_]{2,30}$'),
      aggregator_id uuid NOT NULL REFERENCES payment_aggregators(id),
      priority int NOT NULL CHECK (priority BETWEEN 1 AND 9),
      weight int NOT NULL DEFAULT 100 CHECK (weight BETWEEN 0 AND 100),
      enabled boolean NOT NULL DEFAULT true,${SYNC_COLUMNS}
    )`,
      payment_routing_settings: `CREATE TABLE payment_routing_settings (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      singleton boolean NOT NULL DEFAULT true UNIQUE CHECK (singleton),
      breaker_window_s int NOT NULL DEFAULT 300 CHECK (breaker_window_s BETWEEN 30 AND 3600),
      breaker_min_calls int NOT NULL DEFAULT 5 CHECK (breaker_min_calls BETWEEN 1 AND 100),
      breaker_failure_ratio_pct int NOT NULL DEFAULT 50 CHECK (breaker_failure_ratio_pct BETWEEN 10 AND 100),
      breaker_open_s int NOT NULL DEFAULT 120 CHECK (breaker_open_s BETWEEN 10 AND 3600),
      initiate_budget_s int NOT NULL DEFAULT 25 CHECK (initiate_budget_s BETWEEN 5 AND 25),
      halted_at timestamptz,
      halted_by uuid,
      halted_reason text,${SYNC_COLUMNS}
    )`,
      payment_aggregator_tests: `CREATE TABLE payment_aggregator_tests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      -- Idempotency key of the admin test (contract: same id = same report). The application role cannot supply \`id\` (append-only, server column).
      request_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
      aggregator_id uuid NOT NULL REFERENCES payment_aggregators(id),
      version_id uuid NOT NULL REFERENCES payment_aggregator_versions(id),
      kind text NOT NULL CHECK (kind IN ('connexion', 'solde', 'paiement_plafonne')),
      passed boolean NOT NULL,
      sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
      payment_id uuid,
      steps jsonb NOT NULL DEFAULT '[]'::jsonb,
      ran_by uuid NOT NULL,
      ran_at timestamptz NOT NULL DEFAULT now(),${SYNC_COLUMNS}
    )`,
      payment_config_state: `CREATE TABLE payment_config_state (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      singleton boolean NOT NULL DEFAULT true UNIQUE CHECK (singleton),
      generation bigint NOT NULL DEFAULT 0 CHECK (generation >= 0),${SYNC_COLUMNS}
    )`,
    };
  }

  private async createTriggers(q: QueryRunner): Promise<void> {
    // Indexes: kept with the table when it comes back from the backup schema (IF NOT EXISTS).
    await q.query(`CREATE INDEX IF NOT EXISTS payment_routes_lookup_idx ON payment_routes (country, method) WHERE enabled AND deleted_at IS NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS payment_aggregator_tests_ran_idx ON payment_aggregator_tests (aggregator_id, ran_at)`);
    await q.query(`CREATE INDEX IF NOT EXISTS payment_aggregator_secrets_kid_idx ON payment_aggregator_secrets (kid)`);
    await q.query(`CREATE INDEX IF NOT EXISTS payment_aggregator_versions_kid_idx ON payment_aggregator_versions (integrity_kid)`);
    // At most one open draft per aggregator (ADR-017 / contract: "un seul brouillon ouvert par agregateur").
    await q.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS payment_aggregator_versions_open_uq ON payment_aggregator_versions (aggregator_id) WHERE state IN ('brouillon', 'soumise', 'approuvee') AND deleted_at IS NULL`,
    );
    for (const t of PAYMENT_AGGREGATOR_TABLES) {
      await q.query(`CREATE INDEX IF NOT EXISTS ${t}_sync_version_idx ON ${t} (sync_version)`);
      await q.query(`DROP TRIGGER IF EXISTS ${t}_sync_version ON ${t}`);
      await q.query(`CREATE TRIGGER ${t}_sync_version BEFORE INSERT OR UPDATE ON ${t} FOR EACH ROW EXECUTE FUNCTION rf_bump_sync_version()`);
    }

    await q.query(`CREATE OR REPLACE FUNCTION rf_payment_version_guard() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'INSERT' THEN
          IF NEW.state <> 'brouillon' THEN
            RAISE EXCEPTION 'payment_aggregator_versions: une version nait en brouillon (etat % refuse)', NEW.state USING ERRCODE = '23514';
          END IF;
          RETURN NEW;
        END IF;
        IF TG_OP = 'DELETE' THEN
          IF OLD.state <> 'brouillon' THEN
            RAISE EXCEPTION 'payment_aggregator_versions: une version soumise est immuable (suppression refusee)' USING ERRCODE = '23514';
          END IF;
          RETURN OLD;
        END IF;
        IF OLD.state <> 'brouillon' THEN
          -- Frozen from submission: the content, the authors, the soft delete. Only integrity / integrity_kid (rewrap, PAY-SEC-02) and the
          -- state with its review trail may move.
          IF (NEW.aggregator_id, NEW.version, NEW.descriptor, NEW.mode, NEW.params, NEW.secret_generations, NEW.sha256, NEW.created_at, NEW.created_by,
              NEW.editors, NEW.submitted_at, NEW.deleted_at)
             IS DISTINCT FROM
             (OLD.aggregator_id, OLD.version, OLD.descriptor, OLD.mode, OLD.params, OLD.secret_generations, OLD.sha256, OLD.created_at, OLD.created_by,
              OLD.editors, OLD.submitted_at, OLD.deleted_at) THEN
            RAISE EXCEPTION 'payment_aggregator_versions: une version soumise est immuable (contenu, auteurs et suppression figes a la soumission)' USING ERRCODE = '23514';
          END IF;
          IF NEW.reviews IS DISTINCT FROM OLD.reviews AND NEW.state IS NOT DISTINCT FROM OLD.state THEN
            RAISE EXCEPTION 'payment_aggregator_versions: les revues ne changent qu''avec une transition d''etat' USING ERRCODE = '23514';
          END IF;
        END IF;
        IF (NEW.approved_by, NEW.approved_at) IS DISTINCT FROM (OLD.approved_by, OLD.approved_at) THEN
          IF NEW.state <> 'approuvee' OR OLD.state = 'approuvee' OR NEW.approved_by IS NOT DISTINCT FROM OLD.approved_by THEN
            RAISE EXCEPTION 'payment_aggregator_versions: l''approbation ne s''ecrit que par la transition vers approuvee, par une autre personne' USING ERRCODE = '23514';
          END IF;
        END IF;
        IF NEW.state IS DISTINCT FROM OLD.state THEN
          IF NOT ((OLD.state, NEW.state) IN (${TRANSITIONS_SQL})) THEN
            RAISE EXCEPTION 'payment_aggregator_versions: transition % -> % refusee', OLD.state, NEW.state USING ERRCODE = '23514';
          END IF;
          IF NEW.state = 'soumise' AND (NEW.sha256 IS NULL OR NEW.integrity IS NULL OR NEW.integrity_kid IS NULL) THEN
            RAISE EXCEPTION 'payment_aggregator_versions: soumission sans empreinte ni integrite' USING ERRCODE = '23514';
          END IF;
          IF NEW.state = 'approuvee' THEN
            IF NEW.approved_by IS NULL OR NEW.approved_by = NEW.created_by OR NEW.approved_by = ANY (NEW.editors) THEN
              RAISE EXCEPTION 'payment_aggregator_versions: quatre yeux (approbation par l''auteur ou un editeur refusee)' USING ERRCODE = '23514';
            END IF;
          END IF;
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await q.query(`DROP TRIGGER IF EXISTS payment_aggregator_versions_guard ON payment_aggregator_versions`);
    await q.query(
      `CREATE TRIGGER payment_aggregator_versions_guard BEFORE INSERT OR UPDATE OR DELETE ON payment_aggregator_versions FOR EACH ROW EXECUTE FUNCTION rf_payment_version_guard()`,
    );
    await q.query(`DROP TRIGGER IF EXISTS payment_aggregator_versions_truncate ON payment_aggregator_versions`);
    await q.query(`CREATE OR REPLACE FUNCTION rf_payment_refuse_truncate() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION '%: TRUNCATE refuse', TG_TABLE_NAME USING ERRCODE = '23514';
      END $$ LANGUAGE plpgsql`);
    await q.query(`CREATE TRIGGER payment_aggregator_versions_truncate BEFORE TRUNCATE ON payment_aggregator_versions FOR EACH STATEMENT EXECUTE FUNCTION rf_payment_refuse_truncate()`);

    await q.query(`CREATE OR REPLACE FUNCTION rf_payment_secret_guard() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'payment_aggregator_secrets: un secret ne se supprime pas (nouvelle generation)' USING ERRCODE = '23514';
        END IF;
        -- Rewrap re-wraps the DEK only: the value's IV and ciphertext (parts 5 and 6 of the envelope) stay.
        IF (NEW.aggregator_id, NEW.name, NEW.generation, NEW.source, NEW.set_by, NEW.set_at, NEW.version_id, NEW.hint, NEW.deleted_at,
            split_part(NEW.envelope, '.', 5), split_part(NEW.envelope, '.', 6))
           IS DISTINCT FROM
           (OLD.aggregator_id, OLD.name, OLD.generation, OLD.source, OLD.set_by, OLD.set_at, OLD.version_id, OLD.hint, OLD.deleted_at,
            split_part(OLD.envelope, '.', 5), split_part(OLD.envelope, '.', 6)) THEN
          RAISE EXCEPTION 'payment_aggregator_secrets: seuls envelope et kid changent (rewrap) ; une valeur se remplace par une nouvelle generation' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await q.query(`DROP TRIGGER IF EXISTS payment_aggregator_secrets_guard ON payment_aggregator_secrets`);
    await q.query(`CREATE TRIGGER payment_aggregator_secrets_guard BEFORE UPDATE OR DELETE ON payment_aggregator_secrets FOR EACH ROW EXECUTE FUNCTION rf_payment_secret_guard()`);
    await q.query(`DROP TRIGGER IF EXISTS payment_aggregator_secrets_truncate ON payment_aggregator_secrets`);
    await q.query(`CREATE TRIGGER payment_aggregator_secrets_truncate BEFORE TRUNCATE ON payment_aggregator_secrets FOR EACH STATEMENT EXECUTE FUNCTION rf_payment_refuse_truncate()`);

    await q.query(`CREATE OR REPLACE FUNCTION rf_payment_append_only() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION '%: ajout seul (% refuse)', TG_TABLE_NAME, TG_OP USING ERRCODE = '23514';
      END $$ LANGUAGE plpgsql`);
    await q.query(`COMMENT ON TABLE payment_aggregator_tests IS 'rf:append-only'`);
    await q.query(`DROP TRIGGER IF EXISTS payment_aggregator_tests_guard ON payment_aggregator_tests`);
    await q.query(`CREATE TRIGGER payment_aggregator_tests_guard BEFORE UPDATE OR DELETE ON payment_aggregator_tests FOR EACH ROW EXECUTE FUNCTION rf_payment_append_only()`);
    await q.query(`DROP TRIGGER IF EXISTS payment_aggregator_tests_truncate ON payment_aggregator_tests`);
    await q.query(`CREATE TRIGGER payment_aggregator_tests_truncate BEFORE TRUNCATE ON payment_aggregator_tests FOR EACH STATEMENT EXECUTE FUNCTION rf_payment_refuse_truncate()`);
  }

  private async dropTriggers(q: QueryRunner): Promise<void> {
    for (const [t, trg] of [
      ['payment_aggregator_versions', 'payment_aggregator_versions_guard'],
      ['payment_aggregator_versions', 'payment_aggregator_versions_truncate'],
      ['payment_aggregator_secrets', 'payment_aggregator_secrets_guard'],
      ['payment_aggregator_secrets', 'payment_aggregator_secrets_truncate'],
      ['payment_aggregator_tests', 'payment_aggregator_tests_guard'],
      ['payment_aggregator_tests', 'payment_aggregator_tests_truncate'],
    ]) {
      await q.query(`DROP TRIGGER IF EXISTS ${trg} ON ${t}`);
    }
    for (const t of PAYMENT_AGGREGATOR_TABLES) await q.query(`DROP TRIGGER IF EXISTS ${t}_sync_version ON ${t}`);
    for (const f of ['rf_payment_version_guard', 'rf_payment_secret_guard', 'rf_payment_append_only', 'rf_payment_refuse_truncate']) {
      await q.query(`DROP FUNCTION IF EXISTS ${f}()`);
    }
  }
}
