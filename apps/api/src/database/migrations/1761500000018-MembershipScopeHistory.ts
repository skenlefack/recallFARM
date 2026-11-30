import { MigrationInterface, QueryRunner } from 'typeorm';

/** Schema where `down` keeps the history (no USAGE for the application role, outside the grants loop on `public`). */
export const SCOPE_HISTORY_BACKUP_SCHEMA = 'rf_backup';

/** Functions of this migration, EXECUTE withdrawn from PUBLIC. Only the two pull functions are granted to the application role (app-role.ts). */
export const SCOPE_HISTORY_FUNCTIONS: readonly string[] = [
  'rf_scope_visible_farms(uuid)',
  'rf_sync_record_visible(uuid)',
  'rf_sync_revoked_farm_ids(uuid, uuid[], bigint)',
  'rf_scope_history_purgeable(uuid, uuid)',
  'rf_scope_history_guard()',
  'rf_purge_membership_scope_history()',
];

/**
 * Historique de portee des appareils, hors de audit_log (revue securite finale m-7, revue adverse v8 ; EF-CON-02, RG-CON-01).
 * Modele de menace : docs/security/modele-menace-revocation.md.
 *
 * Avant : `revoked_farm_ids` se fiait a `audit_log.diff.removed_farm_ids`, que le role applicatif peut inserer ou omettre, et ne voyait un
 * veterinaire qu'avec son role ACTUEL.
 *
 * Maintenant : `membership_scope_history` garde les fermes d'autrui qu'un compte voyait AU MOMENT D'UN PULL (ou de cette migration), avec la
 * premiere adhesion et le premier role par lesquels il les a vues. Une seule source pour livrer et pour enregistrer (revue v8 MAJ-2) :
 *  - `rf_sync_record_visible(user)` (SECURITY DEFINER) calcule les fermes d'autrui visibles, les enregistre et les renvoie DANS LA MEME
 *    instruction ; le pull livre « fermes possedees + ce resultat ». Tout ce qui est livre est donc enregistre, par construction ;
 *  - `rf_sync_revoked_farm_ids(user, livrees, since)` (SECURITY DEFINER, pull incremental) renvoie les fermes enregistrees que le compte ne
 *    voit plus et que ce pull ne livre pas.
 * Le role applicatif n'a que SELECT sur la table (app-role.ts READ_ONLY_TABLES, et REVOKE ici meme) ; un trigger refuse UPDATE, TRUNCATE et
 * DELETE, sauf la purge de conservation. La purge (`rf_purge_membership_scope_history`) n'est PAS executable par le role applicatif : elle est
 * lancee par le proprietaire (service `migrate`, mode `purge-scope-history`), n'efface que les lignes d'un compte clos depuis plus de 35 jours
 * ou d'une ferme supprimee depuis plus de 5 ans, preuve a l'appui dans audit_log (dont la date ne s'antidate pas), et journalise chaque couple purge.
 * Residu (documente) : le role applicatif ecrit memberships, consents et farms ; il peut donc faire enregistrer une visibilite REELLE mais
 * passagere (et faire nommer ensuite une ferme), ou supprimer physiquement une ferme (qui ne peut alors plus etre nommee). Il ne peut ni forger
 * une ligne, ni en effacer une.
 *
 * Donnees existantes (up) : (a) ce que chaque agent et veterinaire voit maintenant ; (b) ce que l'ancienne requete pouvait nommer, restreint a
 * une ferme de la MEME organisation que l'adhesion et a un consentement en vigueur PENDANT l'adhesion (revue v8 MIN-2). (b) se fie une derniere
 * fois a audit_log, au moment de la migration, par le compte proprietaire.
 * Retour (down) : supprime triggers et fonctions et DEPLACE la table dans le schema `rf_backup` (aucune ligne perdue) ; le `up` suivant la
 * reprend telle quelle puis complete l'amorce. Le code d'avant relit audit_log, que patchMember continue d'alimenter.
 */
export class MembershipScopeHistory1761500000018 implements MigrationInterface {
  name = 'MembershipScopeHistory1761500000018';

  async up(q: QueryRunner): Promise<void> {
    const kept = await q.query(`SELECT to_regclass('${SCOPE_HISTORY_BACKUP_SCHEMA}.membership_scope_history') AS t`);
    if (kept[0]?.t) {
      await q.query(`ALTER TABLE ${SCOPE_HISTORY_BACKUP_SCHEMA}.membership_scope_history SET SCHEMA public`);
      await q.query(`DROP SCHEMA IF EXISTS ${SCOPE_HISTORY_BACKUP_SCHEMA} RESTRICT`);
    } else {
      await q.query(`CREATE TABLE membership_scope_history (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        farm_id uuid NOT NULL,
        organisation_id uuid NOT NULL,
        first_membership_id uuid,
        first_role text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
      // No foreign key on purpose: a membership or a farm deleted outright must not take the trace with it (nor be blocked by it).
      await q.query(`CREATE UNIQUE INDEX membership_scope_history_uq ON membership_scope_history (user_id, farm_id, organisation_id)`);
      await q.query(`CREATE INDEX membership_scope_history_farm_idx ON membership_scope_history (farm_id)`);
    }
    // ALTER DEFAULT PRIVILEGES gave the application role INSERT, UPDATE, DELETE at CREATE TABLE: withdrawn here at once, without waiting for
    // the grants block run after the migrations (which needs DB_APP_ROLE). SELECT stays.
    await q.query(`DO $rf$
      DECLARE r record;
      BEGIN
        FOR r IN SELECT DISTINCT a.grantee FROM pg_class c, aclexplode(c.relacl) a
                  WHERE c.oid = 'public.membership_scope_history'::regclass AND a.grantee <> c.relowner LOOP
          IF r.grantee = 0 THEN
            EXECUTE 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.membership_scope_history FROM PUBLIC';
          ELSE
            EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.membership_scope_history FROM %I', pg_get_userbyid(r.grantee));
          END IF;
        END LOOP;
      END
      $rf$`);

    // Farms of OTHER owners that `p_user` sees through an organisation, as AccessService.farmIds (includeOrgManaged = false): agent with the
    // farm in his scope, or vétérinaire; caller's and owner's memberships active; owner's latest consent for the role granted and not revoked.
    await q.query(`CREATE FUNCTION rf_scope_visible_farms(p_user uuid) RETURNS TABLE (farm_id uuid, organisation_id uuid, membership_id uuid, role text)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
      SELECT DISTINCT ON (f.id) f.id, f.organisation_id, m.id, m.role
        FROM public.farms f
        JOIN public.memberships m ON m.organisation_id = f.organisation_id
       WHERE f.deleted_at IS NULL AND f.owner_id <> p_user
         AND m.user_id = p_user AND m.deleted_at IS NULL AND m.status = 'actif'
         AND ((m.role = 'agent' AND m.farmer_scope OPERATOR(pg_catalog.?) f.id::text) OR m.role = 'veterinaire')
         AND EXISTS (SELECT 1 FROM (SELECT DISTINCT ON (c.user_id, c.scope, c.organisation_id) c.granted, c.revoked_at FROM public.consents c
                       WHERE c.user_id = f.owner_id AND c.organisation_id = f.organisation_id
                         AND c.scope = CASE WHEN m.role = 'veterinaire' THEN 'partage_veterinaire' ELSE 'partage_organisation' END
                       ORDER BY c.user_id, c.scope, c.organisation_id, c.created_at DESC, c.granted ASC, c.id DESC) l
                      WHERE l.granted AND l.revoked_at IS NULL)
         AND EXISTS (SELECT 1 FROM public.memberships om WHERE om.user_id = f.owner_id AND om.organisation_id = f.organisation_id
                        AND om.status = 'actif' AND om.deleted_at IS NULL)
       ORDER BY f.id, m.id
      $$`);

    // Pull, FIRST call: the farms of other owners the pull will deliver (with the role, for the finance filter), recorded in the same statement.
    await q.query(`CREATE FUNCTION rf_sync_record_visible(p_user uuid) RETURNS TABLE (farm_id uuid, role text)
      LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
      #variable_conflict use_column
      BEGIN
        RETURN QUERY
          WITH v AS (SELECT * FROM public.rf_scope_visible_farms(p_user)),
               ins AS (INSERT INTO public.membership_scope_history (user_id, farm_id, organisation_id, first_membership_id, first_role)
                       SELECT p_user, v.farm_id, v.organisation_id, v.membership_id, v.role FROM v
                       ON CONFLICT (user_id, farm_id, organisation_id) DO NOTHING)
          SELECT v.farm_id, v.role FROM v;
      END
      $$`);

    // Pull, incremental (p_since > 0): recorded farms no longer visible and not delivered by this pull (p_delivered can only narrow).
    // Still in the organisation it was seen in: named at every pull while the cause holds; deleted or moved away since the last pull: once.
    // Never a farm the caller owns. Bounded: farms changed since the last pull first, then an order that changes with the cursor, so that past
    // 1000 every farm is named in turn (no starvation); 1001 rows at most, the API logs the truncation.
    await q.query(`CREATE FUNCTION rf_sync_revoked_farm_ids(p_user uuid, p_delivered uuid[], p_since bigint) RETURNS SETOF uuid
      LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
      BEGIN
        IF p_since IS NULL OR p_since <= 0 THEN
          RETURN;
        END IF;
        RETURN QUERY
          WITH cur AS (SELECT v.farm_id FROM public.rf_scope_visible_farms(p_user) v),
               del AS (SELECT d AS farm_id FROM pg_catalog.unnest(coalesce(p_delivered, '{}'::uuid[])) d)
          SELECT f.id FROM public.membership_scope_history h JOIN public.farms f ON f.id = h.farm_id
           WHERE h.user_id = p_user AND f.owner_id <> p_user
             AND NOT EXISTS (SELECT 1 FROM cur WHERE cur.farm_id = f.id)
             AND NOT EXISTS (SELECT 1 FROM del WHERE del.farm_id = f.id)
             AND ((f.organisation_id = h.organisation_id AND f.deleted_at IS NULL)
               OR (f.organisation_id = h.organisation_id AND f.deleted_at IS NOT NULL AND f.sync_version > p_since)
               OR (f.organisation_id IS DISTINCT FROM h.organisation_id AND f.deleted_at IS NULL AND f.sync_version > p_since))
           GROUP BY f.id
           ORDER BY (f.sync_version > p_since) DESC, pg_catalog.md5(f.id::text || p_since::text)
           LIMIT 1001;
      END
      $$`);

    // Retention, read by the guard AND by the purge. Proof by dates the application role cannot set: account closed (status AND date) more than
    // 35 days ago (past the backups) with its deletion line in audit_log older than that (audit_log.at is a server default, never supplied by
    // the application role); or farm deleted more than 5 years ago, its deletion (or its owner's account deletion) in audit_log just as old.
    await q.query(`CREATE FUNCTION rf_scope_history_purgeable(p_user uuid, p_farm uuid) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
      SELECT EXISTS (SELECT 1 FROM public.users u
                      WHERE u.id = p_user AND u.account_status = 'cloture' AND u.deleted_at < pg_catalog.now() - interval '35 days'
                        AND EXISTS (SELECT 1 FROM public.audit_log a WHERE a.entity = 'users' AND a.entity_id = u.id AND a.action = 'delete'
                                      AND a.at < pg_catalog.now() - interval '35 days'))
          OR EXISTS (SELECT 1 FROM public.farms f
                      WHERE f.id = p_farm AND f.deleted_at < pg_catalog.now() - interval '5 years'
                        AND EXISTS (SELECT 1 FROM public.audit_log a WHERE a.action = 'delete' AND a.at < pg_catalog.now() - interval '5 years'
                                      AND ((a.entity = 'farms' AND a.entity_id = f.id) OR (a.entity = 'users' AND a.entity_id = f.owner_id))))
      $$`);
    await q.query(`CREATE FUNCTION rf_scope_history_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
      BEGIN
        IF TG_OP = 'DELETE' AND public.rf_scope_history_purgeable(OLD.user_id, OLD.farm_id) THEN
          RETURN OLD;
        END IF;
        RAISE EXCEPTION 'membership_scope_history est en ajout seul : % refuse', TG_OP USING ERRCODE = 'insufficient_privilege';
      END
      $$`);
    // Each purged pair is written to audit_log (ids only): a purge that should not have happened stays visible.
    await q.query(`CREATE FUNCTION rf_purge_membership_scope_history() RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
      DECLARE n bigint;
      BEGIN
        WITH gone AS (DELETE FROM public.membership_scope_history h WHERE public.rf_scope_history_purgeable(h.user_id, h.farm_id)
                      RETURNING h.id, h.user_id, h.farm_id, h.organisation_id),
             logged AS (INSERT INTO public.audit_log (entity, entity_id, action, actor_role, diff)
                        SELECT 'membership_scope_history', g.id, 'purge', 'systeme',
                               pg_catalog.jsonb_build_object('user_id', g.user_id, 'farm_id', g.farm_id, 'organisation_id', g.organisation_id)
                          FROM gone g RETURNING 1)
        SELECT count(*) INTO n FROM logged;
        RETURN n;
      END
      $$`);
    await q.query(`CREATE TRIGGER membership_scope_history_append_only BEFORE UPDATE OR DELETE ON membership_scope_history FOR EACH ROW EXECUTE FUNCTION rf_scope_history_guard()`);
    await q.query(`CREATE TRIGGER membership_scope_history_no_truncate BEFORE TRUNCATE ON membership_scope_history FOR EACH STATEMENT EXECUTE FUNCTION rf_scope_history_guard()`);
    await q.query(`COMMENT ON TABLE membership_scope_history IS 'rf:append-only (rf_app : SELECT seulement ; ecrite par rf_sync_record_visible, purgee par le proprietaire)'`);
    for (const fn of SCOPE_HISTORY_FUNCTIONS) await q.query(`REVOKE EXECUTE ON FUNCTION ${fn} FROM PUBLIC`);

    // Existing data. (a) What every agent and vétérinaire sees now.
    await q.query(`INSERT INTO membership_scope_history (user_id, farm_id, organisation_id, first_membership_id, first_role)
      SELECT u.user_id, v.farm_id, v.organisation_id, v.membership_id, v.role
        FROM (SELECT DISTINCT user_id FROM memberships WHERE deleted_at IS NULL AND status = 'actif' AND role IN ('agent', 'veterinaire')) u
        CROSS JOIN LATERAL rf_scope_visible_farms(u.user_id) v
      ON CONFLICT (user_id, farm_id, organisation_id) DO NOTHING`);
    // (b) What the former query could name, restricted to a farm of the membership's organisation and to a consent in force while the membership
    // existed (granted during it, or in force when it began), so that no farm id from elsewhere is engraved in an append-only table.
    const inForce = (scope: string) => `EXISTS (
          SELECT 1 FROM consents c WHERE c.user_id = f.owner_id AND c.organisation_id = m.organisation_id AND c.scope = '${scope}' AND c.granted
             AND c.created_at <= COALESCE(m.deleted_at, now())
             AND (c.created_at >= m.created_at
                  OR COALESCE((SELECT c2.granted FROM consents c2 WHERE c2.user_id = c.user_id AND c2.organisation_id = c.organisation_id
                                  AND c2.scope = c.scope AND c2.created_at <= m.created_at
                                ORDER BY c2.created_at DESC, c2.granted ASC, c2.id DESC LIMIT 1), false)))`;
    await q.query(`INSERT INTO membership_scope_history (user_id, farm_id, organisation_id, first_membership_id, first_role)
      SELECT DISTINCT ON (m.user_id, f.id, m.organisation_id) m.user_id, f.id, m.organisation_id, m.id, m.role
        FROM memberships m JOIN farms f ON f.organisation_id = m.organisation_id AND f.owner_id <> m.user_id
       WHERE ((m.farmer_scope ? f.id::text
                OR EXISTS (SELECT 1 FROM audit_log a WHERE a.entity = 'memberships' AND a.entity_id = m.id AND a.diff->'removed_farm_ids' ? f.id::text))
              AND ${inForce('partage_organisation')})
          OR (m.role = 'veterinaire' AND ${inForce('partage_veterinaire')})
       ORDER BY m.user_id, f.id, m.organisation_id, m.created_at
      ON CONFLICT (user_id, farm_id, organisation_id) DO NOTHING`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP FUNCTION IF EXISTS rf_sync_record_visible(uuid)`);
    await q.query(`DROP FUNCTION IF EXISTS rf_sync_revoked_farm_ids(uuid, uuid[], bigint)`);
    await q.query(`DROP FUNCTION IF EXISTS rf_purge_membership_scope_history()`);
    await q.query(`DROP FUNCTION IF EXISTS rf_scope_visible_farms(uuid)`);
    await q.query(`DROP TRIGGER IF EXISTS membership_scope_history_no_truncate ON membership_scope_history`);
    await q.query(`DROP TRIGGER IF EXISTS membership_scope_history_append_only ON membership_scope_history`);
    await q.query(`DROP FUNCTION IF EXISTS rf_scope_history_guard()`);
    await q.query(`DROP FUNCTION IF EXISTS rf_scope_history_purgeable(uuid, uuid)`);
    // The table is kept, out of reach of the application role (no USAGE on the schema, outside the grants loop on `public`): the next `up` takes it back.
    await q.query(`CREATE SCHEMA IF NOT EXISTS ${SCOPE_HISTORY_BACKUP_SCHEMA}`);
    await q.query(`REVOKE ALL ON SCHEMA ${SCOPE_HISTORY_BACKUP_SCHEMA} FROM PUBLIC`);
    await q.query(`ALTER TABLE IF EXISTS membership_scope_history SET SCHEMA ${SCOPE_HISTORY_BACKUP_SCHEMA}`);
  }
}
