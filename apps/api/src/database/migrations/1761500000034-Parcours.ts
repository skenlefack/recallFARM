import { MigrationInterface, QueryRunner } from 'typeorm';

/** Schema that receives the tables when the migration is undone (the down never drops a row: ADR-023, DI-PARC-01). */
export const PARCOURS_BACKUP_SCHEMA = 'rf_backup_parcours';

/** Closed lists of the CHECKs (docs/contracts/parcours.openapi.json: a unit test compares them with the contract). */
export const PARCOURS_LEVELS: readonly string[] = ['global', 'org'];
export const PARCOURS_SUBJECT_TYPES: readonly string[] = ['batch', 'dog', 'animal'];
export const PARCOURS_MODES: readonly string[] = ['nouveau', 'surcharge', 'copie', 'duplication'];
export const PARCOURS_VERSION_STATUSES: readonly string[] = ['brouillon', 'en_revision', 'valide', 'publie', 'archive'];
export const PARCOURS_UPGRADES: readonly string[] = ['nouveaux_lots', 'proposee', 'imposee_sanitaire'];
export const PARCOURS_ACTIONS: readonly string[] = [
  'soumettre', 'valider', 'refuser', 'renvoyer', 'publier', 'archiver', 'suspendre', 'lever_suspension', 'retour_arriere', 'creer', 'editer', 'importer',
];
export const PARCOURS_REVIEW_DECISIONS: readonly string[] = ['valider', 'refuser', 'renvoyer'];
export const ENROLLMENT_STATUSES: readonly string[] = ['en_cours', 'clos', 'abandonne'];
export const ENROLLMENT_CLOSE_REASONS: readonly string[] = [
  'lot_vendu', 'lot_cloture', 'sujet_mort', 'produit_indisponible', 'materiel_indisponible', 'avis_veterinaire', 'meteo', 'deja_fait_ailleurs', 'erreur_de_saisie', 'autre',
];
export const ADJUSTMENT_TYPES: readonly string[] = ['param', 'start_date', 'task_window', 'task_add', 'task_remove', 'reminder_off', 'reminder_on', 'milestone', 'revert'];
export const ADJUSTMENT_OUTCOMES: readonly string[] = ['accepte', 'refuse'];
export const ATTESTATION_QUALITIES: readonly string[] = ['veterinaire', 'zootechnicien'];
export const ATTESTATION_SCOPES: readonly string[] = ['plateforme', 'organisation'];
export const ATTESTATION_STATUSES: readonly string[] = ['active', 'expiree', 'retiree'];
export const OBSERVANCE_CLASSES: readonly string[] = ['faible', 'moyenne', 'forte'];
/** Smallest number of consenting farms behind a published aggregate (CLAUDE.md, k >= 5). */
export const PARCOURS_K_MIN = 5;

/** Tables in creation order (the down moves them in the reverse order). */
export const PARCOURS_TABLES: readonly string[] = [
  'parcours', 'parcours_versions', 'parcours_transitions', 'expert_attestations', 'parcours_reviews', 'parcours_impact_snapshots',
  'parcours_execution_stats', 'parcours_enrollments', 'parcours_adjustments', 'parcours_task_logs', 'farm_baselines',
];

/** Foreign keys towards tables that stay in `public`: dropped when a table is moved to the backup, put back (NOT VALID) when it returns. */
const OUTSIDE_FKS: ReadonlyArray<readonly [table: string, name: string, column: string, target: string]> = [
  ['parcours', 'parcours_organisation_id_fk', 'organisation_id', 'organisations'],
  ['expert_attestations', 'expert_attestations_organisation_id_fk', 'organisation_id', 'organisations'],
  ['parcours_impact_snapshots', 'parcours_impact_snapshots_organisation_id_fk', 'organisation_id', 'organisations'],
  ['parcours_execution_stats', 'parcours_execution_stats_organisation_id_fk', 'organisation_id', 'organisations'],
  ['parcours_enrollments', 'parcours_enrollments_farm_id_fk', 'farm_id', 'farms'],
  ['parcours_adjustments', 'parcours_adjustments_farm_id_fk', 'farm_id', 'farms'],
  ['parcours_task_logs', 'parcours_task_logs_farm_id_fk', 'farm_id', 'farms'],
  ['farm_baselines', 'farm_baselines_farm_id_fk', 'farm_id', 'farms'],
];

/** Tables that carry the synchronisation trigger (BEFORE INSERT only for the journal of adjustments). */
const SYNCED_TABLES: readonly string[] = ['parcours_enrollments', 'parcours_adjustments', 'parcours_task_logs', 'farm_baselines'];

const list = (v: readonly string[]) => v.map((s) => `'${s}'`).join(', ');
const SEMVER = String.raw`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`;
const HASH = '^[a-f0-9]{64}$';
const SLUG = '^[a-z0-9_]{1,50}$';
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

/** Columns shared by every synchronised table (03 section 0.1), as InitSchema. */
const SYNCED = `
  id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  created_by uuid,
  updated_by uuid,
  sync_version bigint NOT NULL DEFAULT nextval('sync_version_seq'),
  client_rev integer NOT NULL DEFAULT 0,
  last_device_id text`;

/**
 * DI-PARC-01 (lot P2-parcours, ADR-023, D-17): schema of the breeding journeys ("parcours").
 *  - Server side: `parcours`, `parcours_versions`, `parcours_transitions`, `parcours_reviews`, `expert_attestations`,
 *    `parcours_impact_snapshots`, `parcours_execution_stats` (no sync_version: the farms read the signed envelope, not the rows).
 *  - Synchronised (03 section 0.1, client UUID v4, trigger rf_bump_sync_version): `parcours_enrollments`, `parcours_adjustments`,
 *    `parcours_task_logs`, `farm_baselines`.
 * Guards in the database (they hold for the application role too, which owns nothing and cannot disable a trigger):
 *  - SEC-PARC-13: a version that left `brouillon` keeps its content, identity, authorship; hash, signature, attestation, signed envelope and base_stamp are written
 *    once (NULL -> value) and never changed; the statuses follow the fixed machine of ADR-023 section 3; only a draft can be deleted.
 *  - SEC-PARC-29: `parcours_adjustments` and `parcours_transitions` refuse UPDATE, DELETE and TRUNCATE; the only erasure is
 *    rf_purge_parcours_farm(farm) (SECURITY DEFINER; terminal state only: farm deleted AND owner account closed, EF-CON-04), the application role has no DELETE right;
 *    rf_erase_parcours_farm(farm) scrubs the free texts of such a farm. Same for `parcours_task_logs` and `parcours_reviews` (append only).
 *  - B4 (contract 0.2.0): `parcours_task_logs.entries` is `{entry id: entry}`; an UPDATE can add entries, never replace or remove one
 *    (trigger); one row per (enrollment, day), whose id is the UUID v5 of both (checked by the service).
 *  - k >= 5: CHECK on the aggregate tables (a row is either masked and empty, or backed by at least 5 farms).
 * Return plan (down): triggers and functions dropped, the tables are MOVED to schema rf_backup_parcours (never dropped), outside foreign
 * keys removed so that nothing blocks the purge of a farm; the next up takes them back (outside keys put back NOT VALID).
 */
export class Parcours1761500000034 implements MigrationInterface {
  name = 'Parcours1761500000034';

  async up(q: QueryRunner): Promise<void> {
    await this.functions(q);
    const backed = (await q.query(`SELECT to_regclass($1) AS t`, [`${PARCOURS_BACKUP_SCHEMA}.parcours`]))[0].t;
    if (backed) {
      for (const t of PARCOURS_TABLES) await q.query(`ALTER TABLE ${PARCOURS_BACKUP_SCHEMA}.${t} SET SCHEMA public`);
      for (const [t, name, col, target] of OUTSIDE_FKS) {
        await q.query(`ALTER TABLE ${t} ADD CONSTRAINT ${name} FOREIGN KEY (${col}) REFERENCES ${target}(id) NOT VALID`);
      }
      // VALIDATE CONSTRAINT only when no orphan exists (a farm purged while the tables were away): otherwise the key stays NOT VALID,
      // enforced for new rows, and the operator validates it after cleaning (runbook, apps/api/src/database/README.md).
      for (const [t, name, col, target] of OUTSIDE_FKS) {
        const orphans = await q.query(`SELECT 1 FROM ${t} x WHERE x.${col} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${target} y WHERE y.id = x.${col}) LIMIT 1`);
        if (orphans.length) continue;
        await q.query(`ALTER TABLE ${t} VALIDATE CONSTRAINT ${name}`);
      }
      await q.query(`DROP SCHEMA IF EXISTS ${PARCOURS_BACKUP_SCHEMA}`);
    } else {
      await this.tables(q);
    }
    await this.triggers(q);
  }

  async down(q: QueryRunner): Promise<void> {
    for (const t of SYNCED_TABLES) await q.query(`DROP TRIGGER IF EXISTS ${t}_sync_version ON ${t}`);
    await q.query(`DROP TRIGGER IF EXISTS parcours_versions_guard ON parcours_versions`);
    for (const t of ['parcours_adjustments', 'parcours_transitions', 'parcours_reviews']) {
      await q.query(`DROP TRIGGER IF EXISTS ${t}_append_only ON ${t}`);
      await q.query(`DROP TRIGGER IF EXISTS ${t}_no_truncate ON ${t}`);
    }
    await q.query(`DROP TRIGGER IF EXISTS parcours_task_logs_entries_guard ON parcours_task_logs`);
    await q.query(`DROP TRIGGER IF EXISTS parcours_task_logs_no_truncate ON parcours_task_logs`);
    await q.query(`DROP TRIGGER IF EXISTS parcours_identity_guard ON parcours`);
    await q.query(`DROP TRIGGER IF EXISTS expert_attestations_guard ON expert_attestations`);
    await q.query(`DROP TRIGGER IF EXISTS parcours_reviews_append_only ON parcours_reviews`);
    await q.query(`DROP TRIGGER IF EXISTS parcours_reviews_no_truncate ON parcours_reviews`);
    await q.query(`DROP TRIGGER IF EXISTS parcours_transitions_server_time ON parcours_transitions`);
    await q.query(`DROP TRIGGER IF EXISTS parcours_adjustments_server_time ON parcours_adjustments`);
    await q.query(`DROP FUNCTION IF EXISTS rf_parcours_task_log_guard()`);
    await q.query(`DROP FUNCTION IF EXISTS rf_purge_parcours_farm(uuid)`);
    await q.query(`DROP FUNCTION IF EXISTS rf_parcours_journal_guard()`);
    await q.query(`DROP FUNCTION IF EXISTS rf_parcours_version_guard()`);
    await q.query(`DROP FUNCTION IF EXISTS rf_parcours_strip_markers(jsonb)`);
    await q.query(`DROP FUNCTION IF EXISTS rf_parcours_markers(jsonb, text)`);
    await q.query(`DROP FUNCTION IF EXISTS rf_parcours_terminal(uuid)`);
    await q.query(`DROP FUNCTION IF EXISTS rf_parcours_scrub(jsonb)`);
    await q.query(`DROP FUNCTION IF EXISTS rf_parcours_server_time()`);
    await q.query(`DROP FUNCTION IF EXISTS rf_parcours_identity_guard()`);
    await q.query(`DROP FUNCTION IF EXISTS rf_expert_attestation_guard()`);
    await q.query(`DROP FUNCTION IF EXISTS rf_erase_parcours_farm(uuid)`);
    const stale = await q.query(`SELECT 1 FROM pg_namespace WHERE nspname = $1`, [PARCOURS_BACKUP_SCHEMA]);
    if (stale.length) {
      throw new Error(`Parcours : le schema ${PARCOURS_BACKUP_SCHEMA} existe deja (sauvegarde d'un down precedent) : rien n'est change. Comparer, garder la copie qui convient (DROP SCHEMA ${PARCOURS_BACKUP_SCHEMA} CASCADE ou renommage), puis relancer.`);
    }
    await q.query(`CREATE SCHEMA ${PARCOURS_BACKUP_SCHEMA}`);
    for (const [t, name] of OUTSIDE_FKS) await q.query(`ALTER TABLE ${t} DROP CONSTRAINT IF EXISTS ${name}`);
    for (const t of [...PARCOURS_TABLES].reverse()) await q.query(`ALTER TABLE ${t} SET SCHEMA ${PARCOURS_BACKUP_SCHEMA}`);
  }

  private async functions(q: QueryRunner): Promise<void> {
    // R-MP04-02: the markers `a_valider` (provenance flags set by the server, SEC-PARC-23) are the only thing an expert may erase while validating.
    // strip = the document without any `a_valider` key (at any depth, inside lists too); count = how many there are.
    await q.query(`CREATE OR REPLACE FUNCTION rf_parcours_strip_markers(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
      SELECT CASE jsonb_typeof(j)
        WHEN 'object' THEN COALESCE((SELECT jsonb_object_agg(e.key, rf_parcours_strip_markers(e.value)) FROM jsonb_each(j) e WHERE e.key <> 'a_valider'), '{}'::jsonb)
        WHEN 'array' THEN COALESCE((SELECT jsonb_agg(rf_parcours_strip_markers(e.value) ORDER BY e.ord) FROM jsonb_array_elements(j) WITH ORDINALITY e(value, ord)), '[]'::jsonb)
        ELSE j END
      $$`);
    // The set of the markers as (path, value): erasing may only REMOVE pairs, never add or change one (R-MP04-02, review point 4).
    await q.query(`CREATE OR REPLACE FUNCTION rf_parcours_markers(j jsonb, p text DEFAULT '') RETURNS TABLE(path text, value jsonb) LANGUAGE plpgsql IMMUTABLE AS $$
      DECLARE r record;
      BEGIN
        IF jsonb_typeof(j) = 'object' THEN
          FOR r IN SELECT e.key AS k, e.value AS v FROM jsonb_each(j) e LOOP
            IF r.k = 'a_valider' THEN
              path := p || '/a_valider'; value := r.v; RETURN NEXT;
            ELSE
              RETURN QUERY SELECT * FROM rf_parcours_markers(r.v, p || '/' || r.k);
            END IF;
          END LOOP;
        ELSIF jsonb_typeof(j) = 'array' THEN
          FOR r IN SELECT a.ord AS o, a.value AS v FROM jsonb_array_elements(j) WITH ORDINALITY a(value, ord) LOOP
            RETURN QUERY SELECT * FROM rf_parcours_markers(r.v, p || '/' || r.o);
          END LOOP;
        END IF;
      END
      $$`);
    // Terminal state of a farm (EF-CON-04): the farm is deleted AND its owner's account is closed AND anonymised, the condition of migration 018 (a deleted_at alone is also set by the cancellation of an import). Only then may a journal be erased.
    // Free text of the journals (contract AdjustmentDto, TaskEntryDto): removed at any depth. `label` is the text of a personal task
    // (task.label), `value` is dropped when it is a string (a number or a boolean is not personal).
    await q.query(`CREATE OR REPLACE FUNCTION rf_parcours_scrub(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
      SELECT CASE jsonb_typeof(j)
        WHEN 'object' THEN COALESCE((SELECT jsonb_object_agg(e.key, rf_parcours_scrub(e.value)) FROM jsonb_each(j) e
                                      WHERE e.key NOT IN ('note', 'title', 'comment', 'text', 'name', 'label', 'proof_ref') AND NOT (e.key = 'value' AND jsonb_typeof(e.value) = 'string')), '{}'::jsonb)
        WHEN 'array' THEN COALESCE((SELECT jsonb_agg(rf_parcours_scrub(e.value) ORDER BY e.ord) FROM jsonb_array_elements(j) WITH ORDINALITY e(value, ord)), '[]'::jsonb)
        ELSE j END
      $$`);
    await q.query(`CREATE OR REPLACE FUNCTION rf_parcours_terminal(p_farm uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
      SELECT EXISTS (SELECT 1 FROM public.farms f JOIN public.users u ON u.id = f.owner_id
                      WHERE f.id = p_farm AND f.deleted_at IS NOT NULL
                        AND (u.account_status = 'cloture' AND u.deleted_at IS NOT NULL AND u.phone = 'supprime:' || u.id::text))
      $$`);
    await q.query(`CREATE OR REPLACE FUNCTION rf_parcours_server_time() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_TABLE_NAME = 'parcours_transitions' THEN NEW.at := now(); ELSE NEW.received_at := now(); END IF;
        RETURN NEW;
      END
      $$`);
    // The code, level, Structure, subject type and speculation of a journey do not change once a version left the draft (review point 1).
    await q.query(`CREATE OR REPLACE FUNCTION rf_parcours_identity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (NEW.code IS DISTINCT FROM OLD.code OR NEW.level IS DISTINCT FROM OLD.level OR NEW.organisation_id IS DISTINCT FROM OLD.organisation_id
            OR NEW.subject_type IS DISTINCT FROM OLD.subject_type OR NEW.speculation IS DISTINCT FROM OLD.speculation OR NEW.id IS DISTINCT FROM OLD.id)
           AND EXISTS (SELECT 1 FROM public.parcours_versions v WHERE v.parcours_id = OLD.id AND v.status <> 'brouillon') THEN
          RAISE EXCEPTION 'parcours : identite d''un parcours dont une version a quitte le brouillon immuable' USING ERRCODE = 'insufficient_privilege';
        END IF;
        RETURN NEW;
      END
      $$`);
    // retiree is terminal; revoked_at / revoked_by are written once; fraud can be added to a withdrawal, never removed (review point 6, M4).
    await q.query(`CREATE OR REPLACE FUNCTION rf_expert_attestation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          IF OLD.status = 'retiree' THEN
            RAISE EXCEPTION 'expert_attestations : une attestation retiree ne se supprime pas' USING ERRCODE = 'insufficient_privilege';
          END IF;
          RETURN OLD;
        END IF;
        IF (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
           OR (OLD.revoked_by IS NOT NULL AND NEW.revoked_by IS DISTINCT FROM OLD.revoked_by)
           OR (OLD.revoked_fraud AND NOT NEW.revoked_fraud) THEN
          RAISE EXCEPTION 'expert_attestations : retrait ecrit une seule fois, la fraude ne se retire pas' USING ERRCODE = 'insufficient_privilege';
        END IF;
        IF OLD.status = 'retiree' THEN
          IF NEW.status <> 'retiree' OR NEW.user_id <> OLD.user_id OR NEW.quality <> OLD.quality OR NEW.country <> OLD.country OR NEW.scope <> OLD.scope
             OR NEW.organisation_id IS DISTINCT FROM OLD.organisation_id OR NEW.proof_ref <> OLD.proof_ref OR NEW.verified_by <> OLD.verified_by
             OR NEW.verified_at <> OLD.verified_at OR NEW.expires_on <> OLD.expires_on
             OR (NEW.revoked_reason IS DISTINCT FROM OLD.revoked_reason AND NOT (NEW.revoked_fraud AND NOT OLD.revoked_fraud)) THEN
            RAISE EXCEPTION 'expert_attestations : une attestation retiree est terminale (seule la requalification en fraude est permise)' USING ERRCODE = 'insufficient_privilege';
          END IF;
        END IF;
        RETURN NEW;
      END
      $$`);
    // SEC-PARC-13. SQLSTATE 42501 (insufficient_privilege) like audit_log: the services map it, a test reads the message.
    await q.query(`CREATE OR REPLACE FUNCTION rf_parcours_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          IF OLD.status <> 'brouillon' THEN
            RAISE EXCEPTION 'parcours_versions : une version % est immuable, suppression refusee', OLD.status USING ERRCODE = 'insufficient_privilege';
          END IF;
          RETURN OLD;
        END IF;
        IF OLD.deleted_at IS NOT NULL AND (NEW.deleted_at IS NULL OR NEW.status IS DISTINCT FROM OLD.status) THEN
          RAISE EXCEPTION 'parcours_versions : un brouillon supprime ne revient pas' USING ERRCODE = 'insufficient_privilege';
        END IF;
        IF OLD.status = 'brouillon' THEN
          IF NEW.status NOT IN ('brouillon', 'en_revision') THEN
            RAISE EXCEPTION 'parcours_versions : transition % -> % refusee', OLD.status, NEW.status USING ERRCODE = 'insufficient_privilege';
          END IF;
          RETURN NEW;
        END IF;
        IF NOT ((OLD.status = NEW.status)
             OR (OLD.status = 'en_revision' AND NEW.status IN ('valide', 'brouillon'))
             OR (OLD.status = 'valide' AND NEW.status = 'brouillon')
             OR (OLD.status = 'valide' AND NEW.status = 'publie')
             OR (OLD.status = 'publie' AND NEW.status = 'archive')
             OR (OLD.status = 'archive' AND NEW.status = 'publie')) THEN
          RAISE EXCEPTION 'parcours_versions : transition % -> % refusee', OLD.status, NEW.status USING ERRCODE = 'insufficient_privilege';
        END IF;
        IF NEW.id IS DISTINCT FROM OLD.id OR NEW.parcours_id IS DISTINCT FROM OLD.parcours_id OR NEW.version IS DISTINCT FROM OLD.version
           OR NEW.author_id IS DISTINCT FROM OLD.author_id OR NEW.editors IS DISTINCT FROM OLD.editors OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
          RAISE EXCEPTION 'parcours_versions : identite et auteurs d''une version % immuables', OLD.status USING ERRCODE = 'insufficient_privilege';
        END IF;
        IF NEW.status = 'brouillon' THEN
          -- refuser / renvoyer (R-MP04-01): the draft is editable again, the marks of the review are cleared by the guard itself
          NEW.content_hash := NULL; NEW.signature := NULL; NEW.attestation := NULL; NEW.envelope := NULL; NEW.base_stamp := NULL;
          RETURN NEW;
        END IF;
        IF NEW.content IS DISTINCT FROM OLD.content
           AND NOT (OLD.status = 'en_revision' AND NEW.status = 'valide'
                    AND rf_parcours_strip_markers(NEW.content) = rf_parcours_strip_markers(OLD.content)
                    AND NOT EXISTS (SELECT m.path, m.value FROM rf_parcours_markers(NEW.content) m
                                    EXCEPT SELECT o.path, o.value FROM rf_parcours_markers(OLD.content) o)) THEN
          RAISE EXCEPTION 'parcours_versions : contenu d''une version % immuable', OLD.status USING ERRCODE = 'insufficient_privilege';
        END IF;
        IF (OLD.content_hash IS NOT NULL AND NEW.content_hash IS DISTINCT FROM OLD.content_hash)
           OR (OLD.signature IS NOT NULL AND NEW.signature IS DISTINCT FROM OLD.signature)
           OR (OLD.attestation IS NOT NULL AND NEW.attestation IS DISTINCT FROM OLD.attestation)
           OR (OLD.envelope IS NOT NULL AND NEW.envelope IS DISTINCT FROM OLD.envelope)
           OR (OLD.base_stamp IS NOT NULL AND NEW.base_stamp IS DISTINCT FROM OLD.base_stamp) THEN
          RAISE EXCEPTION 'parcours_versions : empreinte, signature et attestation d''une version % immuables', OLD.status USING ERRCODE = 'insufficient_privilege';
        END IF;
        -- what the publication sets is then frozen (review point 2): the notes of the version, its origin, who published and when
        IF OLD.status IN ('publie', 'archive') AND (NEW.upgrade IS DISTINCT FROM OLD.upgrade OR NEW.changelog IS DISTINCT FROM OLD.changelog
           OR NEW.source_version_id IS DISTINCT FROM OLD.source_version_id) THEN
          RAISE EXCEPTION 'parcours_versions : notes, origine et mode de mise a niveau d''une version % immuables', OLD.status USING ERRCODE = 'insufficient_privilege';
        END IF;
        IF (NEW.published_at IS DISTINCT FROM OLD.published_at OR NEW.published_by IS DISTINCT FROM OLD.published_by)
           AND NOT (NEW.status = 'publie' AND OLD.status <> 'publie') THEN
          RAISE EXCEPTION 'parcours_versions : publication (date, auteur) ecrite par la transition qui publie seulement' USING ERRCODE = 'insufficient_privilege';
        END IF;
        IF NEW.archived_at IS DISTINCT FROM OLD.archived_at AND NEW.status = OLD.status THEN
          RAISE EXCEPTION 'parcours_versions : date d''archivage ecrite par la transition seulement' USING ERRCODE = 'insufficient_privilege';
        END IF;
        RETURN NEW;
      END
      $$`);
    // SEC-PARC-29 (and the journal of transitions, SEC-PARC-16): append only. DELETE passes only inside the erasure function and
    // only for a farm that is no longer active (a transition has no farm: never deleted).
    await q.query(`CREATE OR REPLACE FUNCTION rf_parcours_journal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        -- only the journal of adjustments has a farm: the other tables never reach the exceptions (OLD.farm_id would not exist there)
        IF TG_TABLE_NAME = 'parcours_adjustments' AND current_setting('rf.parcours_purge', true) = 'on' THEN
          IF TG_OP = 'DELETE' THEN
            IF rf_parcours_terminal(OLD.farm_id) THEN RETURN OLD; END IF;
          ELSIF TG_OP = 'UPDATE' THEN
            -- erasure of the texts of a closed farm: only the payload of an adjustment may change (its reason is an engine code, kept)
            IF rf_parcours_terminal(OLD.farm_id) AND (to_jsonb(NEW) - 'payload') = (to_jsonb(OLD) - 'payload') THEN RETURN NEW; END IF;
          END IF;
        END IF;
        RAISE EXCEPTION '% est en ajout seul : % refuse', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
      END
      $$`);
    // B4 (contract 0.2.0, x-task-log): the entries of a day are immutable and keyed by their id (UUID v4 of the client); the server only
    // UNIONS them. An UPDATE may add entries, never remove or change one (a later invalid entry must not erase a realisation).
    // The row identity (UUID v5 of enrollment_id + log_date) is recomputed and checked by the service (422 PARC-ID-LIGNE), not here.
    await q.query(`CREATE OR REPLACE FUNCTION rf_parcours_task_log_guard() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'TRUNCATE' THEN
          RAISE EXCEPTION 'parcours_task_logs : TRUNCATE refuse' USING ERRCODE = 'insufficient_privilege';
        END IF;
        IF TG_OP = 'DELETE' THEN
          IF current_setting('rf.parcours_purge', true) = 'on' AND rf_parcours_terminal(OLD.farm_id) THEN RETURN OLD; END IF;
          RAISE EXCEPTION 'parcours_task_logs : une ligne ne se supprime pas (effacement : ferme supprimee avec compte clos seulement)' USING ERRCODE = 'insufficient_privilege';
        END IF;
        IF NEW.id IS DISTINCT FROM OLD.id OR NEW.enrollment_id IS DISTINCT FROM OLD.enrollment_id OR NEW.log_date IS DISTINCT FROM OLD.log_date
           OR NEW.farm_id IS DISTINCT FROM OLD.farm_id OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
          RAISE EXCEPTION 'parcours_task_logs : identite d''une ligne immuable (ferme, inscription, jour, id, suppression)' USING ERRCODE = 'insufficient_privilege';
        END IF;
        IF EXISTS (SELECT 1 FROM jsonb_each(OLD.entries) o WHERE NEW.entries -> o.key IS DISTINCT FROM o.value)
           AND NOT (current_setting('rf.parcours_purge', true) = 'on' AND rf_parcours_terminal(OLD.farm_id)) THEN
          RAISE EXCEPTION 'parcours_task_logs : une entree enregistree ne se remplace ni ne se supprime' USING ERRCODE = 'insufficient_privilege';
        END IF;
        -- an UPDATE that changes nothing is skipped: it must not bump sync_version (the other farms' phones would pull it for nothing)
        IF (to_jsonb(NEW) - 'updated_at') = (to_jsonb(OLD) - 'updated_at') THEN
          RETURN NULL;
        END IF;
        RETURN NEW;
      END
      $$`);
    // Erasure of a closed farm (EF-CON-04): owned by the migration account, EXECUTE granted by name to the application role (app-role.ts).
    await q.query(`CREATE OR REPLACE FUNCTION rf_purge_parcours_farm(p_farm uuid) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
      DECLARE n bigint;
      BEGIN
        IF NOT rf_parcours_terminal(p_farm) THEN
          RAISE EXCEPTION 'parcours : effacement refuse, la ferme n''est pas supprimee avec un compte clos' USING ERRCODE = 'insufficient_privilege';
        END IF;
        PERFORM set_config('rf.parcours_purge', 'on', true);
        DELETE FROM public.parcours_adjustments WHERE farm_id = p_farm;
        GET DIAGNOSTICS n = ROW_COUNT;
        DELETE FROM public.parcours_task_logs WHERE farm_id = p_farm;
        PERFORM set_config('rf.parcours_purge', 'off', true);
        RETURN n;
      END
      $$`);
    // Erasure of the free text of a closed farm (EF-CON-04, retention.service): enrollments and baselines are deleted logically, the journals
    // keep their structure and lose their texts (notes, proofs, labels of personal tasks, reasons). Terminal state required.
    await q.query(`CREATE OR REPLACE FUNCTION rf_erase_parcours_farm(p_farm uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
      BEGIN
        IF NOT rf_parcours_terminal(p_farm) THEN
          RAISE EXCEPTION 'parcours : effacement refuse, la ferme n''est pas supprimee avec un compte clos' USING ERRCODE = 'insufficient_privilege';
        END IF;
        PERFORM set_config('rf.parcours_purge', 'on', true);
        UPDATE public.parcours_adjustments SET payload = rf_parcours_scrub(payload) WHERE farm_id = p_farm;
        UPDATE public.parcours_task_logs SET entries = rf_parcours_scrub(entries) WHERE farm_id = p_farm;
        UPDATE public.parcours_enrollments SET deleted_at = COALESCE(deleted_at, now()) WHERE farm_id = p_farm;
        UPDATE public.farm_baselines SET deleted_at = COALESCE(deleted_at, now()), attributes = '{}'::jsonb WHERE farm_id = p_farm;
        PERFORM set_config('rf.parcours_purge', 'off', true);
      END
      $$`);
  }

  private async triggers(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TRIGGER parcours_versions_guard BEFORE UPDATE OR DELETE ON parcours_versions FOR EACH ROW EXECUTE FUNCTION rf_parcours_version_guard()`);
    for (const t of ['parcours_adjustments', 'parcours_transitions', 'parcours_reviews']) {
      await q.query(`CREATE TRIGGER ${t}_append_only BEFORE UPDATE OR DELETE ON ${t} FOR EACH ROW EXECUTE FUNCTION rf_parcours_journal_guard()`);
      await q.query(`CREATE TRIGGER ${t}_no_truncate BEFORE TRUNCATE ON ${t} FOR EACH STATEMENT EXECUTE FUNCTION rf_parcours_journal_guard()`);
    }
    await q.query(`CREATE TRIGGER parcours_task_logs_entries_guard BEFORE UPDATE OR DELETE ON parcours_task_logs FOR EACH ROW EXECUTE FUNCTION rf_parcours_task_log_guard()`);
    await q.query(`CREATE TRIGGER parcours_task_logs_no_truncate BEFORE TRUNCATE ON parcours_task_logs FOR EACH STATEMENT EXECUTE FUNCTION rf_parcours_task_log_guard()`);
    await q.query(`CREATE TRIGGER parcours_identity_guard BEFORE UPDATE ON parcours FOR EACH ROW EXECUTE FUNCTION rf_parcours_identity_guard()`);
    await q.query(`CREATE TRIGGER expert_attestations_guard BEFORE UPDATE OR DELETE ON expert_attestations FOR EACH ROW EXECUTE FUNCTION rf_expert_attestation_guard()`);
    await q.query(`CREATE TRIGGER parcours_transitions_server_time BEFORE INSERT ON parcours_transitions FOR EACH ROW EXECUTE FUNCTION rf_parcours_server_time()`);
    await q.query(`CREATE TRIGGER parcours_adjustments_server_time BEFORE INSERT ON parcours_adjustments FOR EACH ROW EXECUTE FUNCTION rf_parcours_server_time()`);
    for (const t of SYNCED_TABLES) {
      const when = t === 'parcours_adjustments' ? 'INSERT' : 'INSERT OR UPDATE';
      await q.query(`CREATE TRIGGER ${t}_sync_version BEFORE ${when} ON ${t} FOR EACH ROW EXECUTE FUNCTION rf_bump_sync_version()`);
    }
  }

  private async tables(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE parcours (
      id uuid PRIMARY KEY,
      code text NOT NULL CHECK (code ~ '${SLUG}'),
      level text NOT NULL CHECK (level IN (${list(PARCOURS_LEVELS)})),
      organisation_id uuid CONSTRAINT parcours_organisation_id_fk REFERENCES organisations(id),
      speculation text CHECK (speculation ~ '${SLUG}'),
      subject_type text NOT NULL CHECK (subject_type IN (${list(PARCOURS_SUBJECT_TYPES)})),
      mode text NOT NULL CHECK (mode IN (${list(PARCOURS_MODES)})),
      title text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 200),
      derived_from jsonb,
      created_by uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT parcours_level_org_chk CHECK ((level = 'global' AND organisation_id IS NULL) OR (level = 'org' AND organisation_id IS NOT NULL))
    )`);
    // One code per level and Structure; the global level has no organisation (the nil uuid stands for NULL in the key).
    await q.query(`CREATE UNIQUE INDEX parcours_code_uq ON parcours (level, COALESCE(organisation_id, '${NIL_UUID}'::uuid), code)`);
    await q.query(`CREATE INDEX parcours_org_idx ON parcours (organisation_id) WHERE organisation_id IS NOT NULL`);
    await q.query(`CREATE INDEX parcours_speculation_idx ON parcours (speculation, level)`);

    await q.query(`CREATE TABLE parcours_versions (
      id uuid PRIMARY KEY,
      parcours_id uuid NOT NULL REFERENCES parcours(id),
      version text NOT NULL CHECK (version ~ '${SEMVER}'),
      status text NOT NULL DEFAULT 'brouillon' CHECK (status IN (${list(PARCOURS_VERSION_STATUSES)})),
      suspended boolean NOT NULL DEFAULT false,
      content jsonb NOT NULL,
      content_hash text CHECK (content_hash ~ '${HASH}'),
      signature text,
      attestation jsonb,
      envelope jsonb CHECK (envelope IS NULL OR jsonb_typeof(envelope) = 'object'),
      base_stamp text,
      upgrade text NOT NULL DEFAULT 'nouveaux_lots' CHECK (upgrade IN (${list(PARCOURS_UPGRADES)})),
      changelog text CHECK (char_length(changelog) <= 2000),
      source_version_id uuid REFERENCES parcours_versions(id),
      author_id uuid,
      editors uuid[] NOT NULL DEFAULT '{}',
      published_at timestamptz,
      published_by uuid,
      archived_at timestamptz,
      deleted_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT parcours_versions_deleted_chk CHECK (deleted_at IS NULL OR status = 'brouillon'),
      CONSTRAINT parcours_versions_open_unsigned_chk CHECK (status NOT IN ('brouillon', 'en_revision')
        OR (content_hash IS NULL AND signature IS NULL AND attestation IS NULL AND envelope IS NULL AND base_stamp IS NULL)),
      CONSTRAINT parcours_versions_unique_version UNIQUE (parcours_id, version),
      CONSTRAINT parcours_versions_signed_chk CHECK (status NOT IN ('publie', 'archive') OR (content_hash IS NOT NULL AND attestation IS NOT NULL)),
      CONSTRAINT parcours_versions_published_chk CHECK (status <> 'publie' OR published_at IS NOT NULL)
    )`);
    await q.query(`CREATE UNIQUE INDEX parcours_versions_one_published_uq ON parcours_versions (parcours_id) WHERE status = 'publie'`);
    await q.query(`CREATE INDEX parcours_versions_status_idx ON parcours_versions (status, parcours_id) WHERE status IN ('en_revision', 'valide')`);
    await q.query(`CREATE INDEX parcours_versions_live_idx ON parcours_versions (parcours_id, status) WHERE deleted_at IS NULL`);
    await q.query(`CREATE INDEX parcours_versions_source_idx ON parcours_versions (source_version_id) WHERE source_version_id IS NOT NULL`);

    await q.query(`CREATE TABLE parcours_transitions (
      id uuid PRIMARY KEY,
      parcours_id uuid NOT NULL REFERENCES parcours(id),
      version_id uuid NOT NULL REFERENCES parcours_versions(id),
      action text NOT NULL CHECK (action IN (${list(PARCOURS_ACTIONS)})),
      from_status text CHECK (from_status IN (${list(PARCOURS_VERSION_STATUSES)})),
      to_status text NOT NULL CHECK (to_status IN (${list(PARCOURS_VERSION_STATUSES)})),
      actor_id uuid NOT NULL,
      actor_roles text[] NOT NULL DEFAULT '{}',
      organisation_id uuid,
      reason text,
      content_hash_before text CHECK (content_hash_before ~ '${HASH}'),
      content_hash_after text NOT NULL CHECK (content_hash_after ~ '${HASH}'),
      diff jsonb CHECK (diff IS NULL OR jsonb_typeof(diff) = 'array'),
      at timestamptz NOT NULL DEFAULT now()
    )`);
    await q.query(`CREATE INDEX parcours_transitions_version_idx ON parcours_transitions (version_id, at)`);
    await q.query(`CREATE INDEX parcours_transitions_parcours_idx ON parcours_transitions (parcours_id, at)`);
    await q.query(`CREATE INDEX parcours_transitions_actor_idx ON parcours_transitions (actor_id, at)`);

    await q.query(`CREATE TABLE expert_attestations (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL,
      quality text NOT NULL CHECK (quality IN (${list(ATTESTATION_QUALITIES)})),
      country text NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
      scope text NOT NULL CHECK (scope IN (${list(ATTESTATION_SCOPES)})),
      organisation_id uuid CONSTRAINT expert_attestations_organisation_id_fk REFERENCES organisations(id),
      proof_ref text NOT NULL,
      verified_by uuid NOT NULL,
      verified_at timestamptz NOT NULL,
      expires_on date NOT NULL,
      status text NOT NULL DEFAULT 'active' CHECK (status IN (${list(ATTESTATION_STATUSES)})),
      revoked_reason text,
      display_consent boolean NOT NULL DEFAULT false,
      revoked_fraud boolean NOT NULL DEFAULT false,
      revoked_at timestamptz,
      revoked_by uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT expert_attestations_other_verifier_chk CHECK (verified_by <> user_id),
      CONSTRAINT expert_attestations_scope_chk CHECK ((scope = 'plateforme' AND organisation_id IS NULL) OR (scope = 'organisation' AND organisation_id IS NOT NULL)),
      CONSTRAINT expert_attestations_revoked_chk CHECK (status <> 'retiree' OR revoked_reason IS NOT NULL),
      CONSTRAINT expert_attestations_fraud_chk CHECK (NOT revoked_fraud OR (status = 'retiree' AND revoked_at IS NOT NULL AND revoked_by IS NOT NULL))
    )`);
    await q.query(`CREATE INDEX expert_attestations_user_idx ON expert_attestations (user_id, status)`);
    await q.query(`CREATE INDEX expert_attestations_expiry_idx ON expert_attestations (expires_on) WHERE status = 'active'`);

    await q.query(`CREATE TABLE parcours_reviews (
      id uuid PRIMARY KEY,
      version_id uuid NOT NULL REFERENCES parcours_versions(id),
      reviewer_id uuid NOT NULL,
      decision text NOT NULL CHECK (decision IN (${list(PARCOURS_REVIEW_DECISIONS)})),
      content_hash text NOT NULL CHECK (content_hash ~ '${HASH}'),
      attestation_id uuid REFERENCES expert_attestations(id),
      comment text CHECK (char_length(comment) <= 2000),
      markers_cleared jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(markers_cleared) = 'array'),
      at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT parcours_reviews_valider_attestation_chk CHECK (decision <> 'valider' OR attestation_id IS NOT NULL)
    )`);
    await q.query(`CREATE INDEX parcours_reviews_version_idx ON parcours_reviews (version_id, at)`);

    // Aggregates: a row is either masked and empty, or backed by at least k = 5 consenting farms (SEC-PARC-31, 32).
    await q.query(`CREATE TABLE parcours_impact_snapshots (
      id uuid PRIMARY KEY,
      organisation_id uuid NOT NULL CONSTRAINT parcours_impact_snapshots_organisation_id_fk REFERENCES organisations(id),
      period text NOT NULL CHECK (period ~ '^[0-9]{4}-(Q[1-4]|S[12])$'),
      speculation text NOT NULL CHECK (speculation ~ '${SLUG}'),
      parcours text CHECK (parcours ~ '${SLUG}'),
      observance_class text CHECK (observance_class IN (${list(OBSERVANCE_CLASSES)})),
      masked boolean NOT NULL,
      farms integer,
      indicators jsonb,
      on_time_bp integer CHECK (on_time_bp BETWEEN 0 AND 10000),
      computed_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT parcours_impact_snapshots_k_chk CHECK (
        (masked AND farms IS NULL AND indicators IS NULL AND on_time_bp IS NULL) OR (NOT masked AND farms IS NOT NULL AND farms >= ${PARCOURS_K_MIN}))
    )`);
    await q.query(`CREATE UNIQUE INDEX parcours_impact_snapshots_key_uq ON parcours_impact_snapshots
      (organisation_id, period, speculation, COALESCE(parcours, ''), COALESCE(observance_class, ''))`);
    await q.query(`CREATE TABLE parcours_execution_stats (
      id uuid PRIMARY KEY,
      organisation_id uuid NOT NULL CONSTRAINT parcours_execution_stats_organisation_id_fk REFERENCES organisations(id),
      period text NOT NULL CHECK (period ~ '^[0-9]{4}-(Q[1-4]|S[12])$'),
      speculation text NOT NULL CHECK (speculation ~ '${SLUG}'),
      parcours text CHECK (parcours ~ '${SLUG}'),
      masked boolean NOT NULL,
      farms integer,
      stats jsonb,
      computed_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT parcours_execution_stats_k_chk CHECK ((masked AND farms IS NULL AND stats IS NULL) OR (NOT masked AND farms IS NOT NULL AND farms >= ${PARCOURS_K_MIN}))
    )`);
    await q.query(`CREATE UNIQUE INDEX parcours_execution_stats_key_uq ON parcours_execution_stats
      (organisation_id, period, speculation, COALESCE(parcours, ''))`);

    // ---- Synchronised tables ---------------------------------------------------------------------------------------------
    await q.query(`CREATE TABLE parcours_enrollments (${SYNCED},
      farm_id uuid NOT NULL CONSTRAINT parcours_enrollments_farm_id_fk REFERENCES farms(id),
      subject_type text NOT NULL CHECK (subject_type IN (${list(PARCOURS_SUBJECT_TYPES)})),
      subject_id uuid NOT NULL,
      version_id uuid NOT NULL REFERENCES parcours_versions(id),
      org_version_id uuid REFERENCES parcours_versions(id),
      stamp text NOT NULL,
      start_date date NOT NULL,
      start_day integer NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'en_cours' CHECK (status IN (${list(ENROLLMENT_STATUSES)})),
      closed_on date,
      close_reason text CHECK (close_reason IN (${list(ENROLLMENT_CLOSE_REASONS)})),
      parent_enrollment_id uuid REFERENCES parcours_enrollments(id),
      upgrade_offer jsonb,
      first_realisation_at timestamptz,
      switched_from_version_id uuid REFERENCES parcours_versions(id),
      switched_from_org_version_id uuid REFERENCES parcours_versions(id),
      switched_at timestamptz,
      kpi_finals jsonb CHECK (kpi_finals IS NULL OR jsonb_typeof(kpi_finals) = 'object'),
      CONSTRAINT parcours_enrollments_closed_chk CHECK (status = 'en_cours' OR closed_on IS NOT NULL),
      CONSTRAINT parcours_enrollments_open_chk CHECK (status <> 'en_cours' OR (closed_on IS NULL AND close_reason IS NULL))
    )`);
    await q.query(`CREATE INDEX parcours_enrollments_farm_sync_idx ON parcours_enrollments (farm_id, sync_version)`);
    await q.query(`CREATE INDEX parcours_enrollments_subject_idx ON parcours_enrollments (subject_type, subject_id) WHERE deleted_at IS NULL`);
    await q.query(`CREATE INDEX parcours_enrollments_farm_status_idx ON parcours_enrollments (farm_id, status) WHERE deleted_at IS NULL`);
    await q.query(`CREATE INDEX parcours_enrollments_version_idx ON parcours_enrollments (version_id)`);
    await q.query(`CREATE INDEX parcours_enrollments_org_version_idx ON parcours_enrollments (org_version_id) WHERE org_version_id IS NOT NULL`);
    await q.query(`CREATE INDEX parcours_enrollments_switched_idx ON parcours_enrollments (switched_from_version_id) WHERE switched_from_version_id IS NOT NULL`);
    await q.query(`CREATE INDEX parcours_enrollments_switched_org_idx ON parcours_enrollments (switched_from_org_version_id) WHERE switched_from_org_version_id IS NOT NULL`);
    await q.query(`CREATE INDEX parcours_enrollments_parent_idx ON parcours_enrollments (parent_enrollment_id) WHERE parent_enrollment_id IS NOT NULL`);

    await q.query(`CREATE TABLE parcours_adjustments (${SYNCED},
      farm_id uuid NOT NULL CONSTRAINT parcours_adjustments_farm_id_fk REFERENCES farms(id),
      enrollment_id uuid NOT NULL REFERENCES parcours_enrollments(id),
      type text NOT NULL CHECK (type IN (${list(ADJUSTMENT_TYPES)})),
      payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
      at timestamptz NOT NULL,
      received_at timestamptz NOT NULL DEFAULT now(),
      actor_id uuid NOT NULL,
      device_id text,
      outcome text NOT NULL CHECK (outcome IN (${list(ADJUSTMENT_OUTCOMES)})),
      reason text,
      version_hash text CHECK (version_hash ~ '${HASH}'),
      CONSTRAINT parcours_adjustments_refused_reason_chk CHECK (outcome = 'accepte' OR reason IS NOT NULL)
    )`);
    await q.query(`CREATE INDEX parcours_adjustments_enrollment_idx ON parcours_adjustments (enrollment_id, at, id)`);
    await q.query(`CREATE INDEX parcours_adjustments_farm_sync_idx ON parcours_adjustments (farm_id, sync_version)`);

    await q.query(`CREATE TABLE parcours_task_logs (${SYNCED},
      farm_id uuid NOT NULL CONSTRAINT parcours_task_logs_farm_id_fk REFERENCES farms(id),
      enrollment_id uuid NOT NULL REFERENCES parcours_enrollments(id),
      log_date date NOT NULL,
      entries jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(entries) = 'object'),
      CONSTRAINT parcours_task_logs_day_uq UNIQUE (enrollment_id, log_date)
    )`);
    await q.query(`CREATE INDEX parcours_task_logs_farm_sync_idx ON parcours_task_logs (farm_id, sync_version)`);

    await q.query(`CREATE TABLE farm_baselines (${SYNCED},
      farm_id uuid NOT NULL CONSTRAINT farm_baselines_farm_id_fk REFERENCES farms(id),
      speculation text NOT NULL CHECK (speculation ~ '${SLUG}'),
      production_type text,
      attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
      period_months integer NOT NULL DEFAULT 12 CHECK (period_months BETWEEN 1 AND 120),
      param_version text NOT NULL
    )`);
    await q.query(`CREATE INDEX farm_baselines_farm_speculation_idx ON farm_baselines (farm_id, speculation) WHERE deleted_at IS NULL`);
    await q.query(`CREATE INDEX farm_baselines_farm_sync_idx ON farm_baselines (farm_id, sync_version)`);
  }
}
