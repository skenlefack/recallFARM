import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Historique de portee des appareils, hors de audit_log (revue securite finale m-7 ; EF-CON-02, RG-CON-01).
 *
 * Avant : `revoked_farm_ids` (pull de synchro) se fiait a `audit_log.diff.removed_farm_ids`, que le role applicatif peut inserer (une ferme
 * jamais vue pouvait etre nommee) ou omettre (une portee changee hors de patchMember n'etait pas vue), et ne voyait un veterinaire qu'avec
 * son role ACTUEL (un veterinaire repasse « membre » n'etait pas invite a purger).
 *
 * Maintenant : `membership_scope_history` dit quelles fermes d'autrui un compte a pu recevoir, par quelle adhesion et quel role. Une ligne
 * n'est ecrite que par `rf_sync_revoked_farm_ids` (SECURITY DEFINER, appelee a chaque pull), qui calcule ELLE-MEME ce que le compte voit
 * (`rf_scope_visible_farms`, miroir de AccessService.farmIds, parite prouvee en e2e) : le role applicatif ne fournit que l'identifiant du
 * compte, jamais une ferme. Il n'a que SELECT sur la table (app-role.ts, READ_ONLY_TABLES) ; un trigger refuse UPDATE, TRUNCATE et DELETE,
 * sauf la purge de conservation (compte cloture, ferme disparue ou supprimee depuis plus de 5 ans) faite par `rf_purge_membership_scope_history`.
 * Pourquoi au pull et non par trigger sur memberships/consents/farms : (1) c'est au pull que le telephone recoit une ferme, la table nomme donc
 * exactement ce qu'il a pu detenir (F2 par construction) ; (2) aucune course entre deux transactions concurrentes (consentement et portee
 * changes en meme temps ne se voient pas l'une l'autre dans un trigger) ; (3) la visibilite n'est ecrite qu'une fois en SQL, pas dans trois
 * triggers ; (4) aucun cout ajoute aux ecritures (push, imports). Cout : le pull complet fait un aller-retour de plus (7 -> 8), l'incremental
 * aucun (8 -> 8 : la fonction remplace la requete d'avant).
 *
 * Donnees existantes (up) : la table est amorcee avec (a) ce que chaque compte voit maintenant et (b) ce que l'ancienne requete pouvait nommer
 * (portee courante, ligne d'audit removed_farm_ids, consentement veterinaire en vigueur pendant l'adhesion) : un telephone qui detient une
 * ferme deja revoquee reste invite a la purger. (b) se fie une derniere fois a audit_log, au moment de la migration (residu documente).
 * Retour (down) : supprime les fonctions, les triggers et la table (donnee derivee, reconstruite par `up` comme ci-dessus) ; le code d'avant
 * relit audit_log, que patchMember continue d'alimenter. Aucune donnee metier n'est modifiee ni dans up ni dans down.
 */
export class MembershipScopeHistory1761500000018 implements MigrationInterface {
  name = 'MembershipScopeHistory1761500000018';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE membership_scope_history (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      farm_id uuid NOT NULL,
      organisation_id uuid NOT NULL,
      membership_id uuid,
      role text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
    // No foreign key on purpose: a membership or a farm deleted outright must not take the trace with it (nor be blocked by it).
    await q.query(`CREATE UNIQUE INDEX membership_scope_history_uq ON membership_scope_history (user_id, farm_id, organisation_id)`);
    await q.query(`CREATE INDEX membership_scope_history_farm_idx ON membership_scope_history (farm_id)`);

    // Farms of OTHER owners that `p_user` sees through an organisation, as AccessService.farmIds (includeOrgManaged = false, finance = false):
    // agent with the farm in his scope, or vétérinaire; membership and owner's membership active; owner's latest consent for the role granted.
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

    // Called at EVERY pull: records what the caller sees now (computed here, never taken from the caller), then, for an incremental pull
    // (p_since > 0), returns the farms recorded once and no longer visible. p_visible (the farms the API delivered in this pull) can only
    // NARROW the answer. Same farm-state rules as before: still in the organisation it was seen in (named at every pull), deleted or moved
    // away since the last pull (named once). Never a farm the caller owns. Bounded to 1000.
    await q.query(`CREATE FUNCTION rf_sync_revoked_farm_ids(p_user uuid, p_visible uuid[], p_since bigint) RETURNS SETOF uuid
      LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
      DECLARE seen uuid[];
      BEGIN
        WITH v AS (SELECT * FROM public.rf_scope_visible_farms(p_user)),
             ins AS (INSERT INTO public.membership_scope_history (user_id, farm_id, organisation_id, membership_id, role)
                     SELECT p_user, v.farm_id, v.organisation_id, v.membership_id, v.role FROM v
                     ON CONFLICT (user_id, farm_id, organisation_id) DO NOTHING)
        SELECT coalesce(pg_catalog.array_agg(v.farm_id), '{}') INTO seen FROM v;
        IF p_since IS NULL OR p_since <= 0 THEN
          RETURN;
        END IF;
        RETURN QUERY
          SELECT DISTINCT f.id FROM public.membership_scope_history h JOIN public.farms f ON f.id = h.farm_id
           WHERE h.user_id = p_user AND f.owner_id <> p_user
             AND f.id <> ALL (seen) AND f.id <> ALL (coalesce(p_visible, '{}'))
             AND ((f.organisation_id = h.organisation_id AND f.deleted_at IS NULL)
               OR (f.organisation_id = h.organisation_id AND f.deleted_at IS NOT NULL AND f.sync_version > p_since)
               OR (f.organisation_id IS DISTINCT FROM h.organisation_id AND f.deleted_at IS NULL AND f.sync_version > p_since))
           ORDER BY f.id
           LIMIT 1000;
      END
      $$`);

    // Append only: UPDATE and TRUNCATE refused; DELETE only for what retention allows (the purge function below is its only caller).
    await q.query(`CREATE FUNCTION rf_scope_history_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
      BEGIN
        IF TG_OP = 'DELETE' AND (
             NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = OLD.user_id AND u.deleted_at IS NULL)
          OR NOT EXISTS (SELECT 1 FROM public.farms f WHERE f.id = OLD.farm_id
                           AND (f.deleted_at IS NULL OR f.deleted_at >= pg_catalog.now() - interval '5 years'))) THEN
          RETURN OLD;
        END IF;
        RAISE EXCEPTION 'membership_scope_history est en ajout seul : % refuse', TG_OP USING ERRCODE = 'insufficient_privilege';
      END
      $$`);
    await q.query(`CREATE FUNCTION rf_purge_membership_scope_history() RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
      DECLARE n bigint;
      BEGIN
        DELETE FROM public.membership_scope_history h
         WHERE NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = h.user_id AND u.deleted_at IS NULL)
            OR NOT EXISTS (SELECT 1 FROM public.farms f WHERE f.id = h.farm_id
                             AND (f.deleted_at IS NULL OR f.deleted_at >= pg_catalog.now() - interval '5 years'));
        GET DIAGNOSTICS n = ROW_COUNT;
        RETURN n;
      END
      $$`);
    await q.query(`CREATE TRIGGER membership_scope_history_append_only BEFORE UPDATE OR DELETE ON membership_scope_history FOR EACH ROW EXECUTE FUNCTION rf_scope_history_guard()`);
    await q.query(`CREATE TRIGGER membership_scope_history_no_truncate BEFORE TRUNCATE ON membership_scope_history FOR EACH STATEMENT EXECUTE FUNCTION rf_scope_history_guard()`);
    await q.query(`COMMENT ON TABLE membership_scope_history IS 'rf:append-only (rf_app : SELECT seulement, ecrite par rf_sync_revoked_farm_ids)'`);
    for (const fn of ['rf_scope_visible_farms(uuid)', 'rf_sync_revoked_farm_ids(uuid, uuid[], bigint)', 'rf_purge_membership_scope_history()', 'rf_scope_history_guard()']) {
      await q.query(`REVOKE EXECUTE ON FUNCTION ${fn} FROM PUBLIC`);
    }

    // Existing data. (a) What every member sees now.
    await q.query(`INSERT INTO membership_scope_history (user_id, farm_id, organisation_id, membership_id, role)
      SELECT u.user_id, v.farm_id, v.organisation_id, v.membership_id, v.role
        FROM (SELECT DISTINCT user_id FROM memberships WHERE deleted_at IS NULL AND status = 'actif' AND role IN ('agent', 'veterinaire')) u
        CROSS JOIN LATERAL rf_scope_visible_farms(u.user_id) v
      ON CONFLICT (user_id, farm_id, organisation_id) DO NOTHING`);
    // (b) What the former query could name (migration 017 era, sync.service revokedFarmIds), so that a phone holding a farm revoked before
    // this migration is still told to purge it. The audit trail is trusted here one last time, by the owner account, at migration time.
    await q.query(`INSERT INTO membership_scope_history (user_id, farm_id, organisation_id, membership_id, role)
      SELECT DISTINCT ON (m.user_id, f.id, m.organisation_id) m.user_id, f.id, m.organisation_id, m.id, m.role
        FROM memberships m JOIN farms f ON f.owner_id <> m.user_id
       WHERE ((m.farmer_scope ? f.id::text
                OR EXISTS (SELECT 1 FROM audit_log a WHERE a.entity = 'memberships' AND a.entity_id = m.id AND a.diff->'removed_farm_ids' ? f.id::text))
              AND EXISTS (SELECT 1 FROM consents c WHERE c.user_id = f.owner_id AND c.organisation_id = m.organisation_id
                            AND c.scope = 'partage_organisation' AND c.granted))
          OR (m.role = 'veterinaire' AND EXISTS (
                SELECT 1 FROM consents c WHERE c.user_id = f.owner_id AND c.organisation_id = m.organisation_id
                   AND c.scope = 'partage_veterinaire' AND c.granted
                   AND (c.created_at >= m.created_at
                        OR COALESCE((SELECT c2.granted FROM consents c2 WHERE c2.user_id = c.user_id AND c2.organisation_id = c.organisation_id
                                        AND c2.scope = c.scope AND c2.created_at <= m.created_at
                                      ORDER BY c2.created_at DESC, c2.granted ASC, c2.id DESC LIMIT 1), false))))
       ORDER BY m.user_id, f.id, m.organisation_id, m.created_at
      ON CONFLICT (user_id, farm_id, organisation_id) DO NOTHING`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP FUNCTION IF EXISTS rf_sync_revoked_farm_ids(uuid, uuid[], bigint)`);
    await q.query(`DROP FUNCTION IF EXISTS rf_purge_membership_scope_history()`);
    await q.query(`DROP FUNCTION IF EXISTS rf_scope_visible_farms(uuid)`);
    await q.query(`DROP TABLE IF EXISTS membership_scope_history`);
    await q.query(`DROP FUNCTION IF EXISTS rf_scope_history_guard()`);
  }
}
