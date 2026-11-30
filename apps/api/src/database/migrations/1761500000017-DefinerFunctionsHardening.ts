import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Durcissement des fonctions SECURITY DEFINER (contre-revue securite vague 7, m-1 et m-6).
 *  - rf_purge_audit_log : `SET search_path = pg_catalog, public, pg_temp` et noms qualifies (`public.audit_log`, `pg_catalog.now()`),
 *    pour qu'un schema ou un operateur injecte via le search_path d'un appelant ne detourne pas une fonction qui s'execute avec
 *    les droits du proprietaire ;
 *  - rf_sync_cursor_hold_age (nouvelle) : age de la transaction qui retient le curseur de synchro, lu dans pg_stat_activity avec les
 *    droits du proprietaire. Le role applicatif n'a plus besoin de `pg_read_all_stats` (qui lui montrait la requete de TOUTES les sessions) :
 *    il n'appelle que cette fonction, qui ne renvoie qu'un nombre de secondes. Si le proprietaire n'a pas pg_read_all_stats, elle echoue
 *    bruyamment (jamais un 0 silencieux : la jauge passe en NaN et rf_metrics_collect_failures_total compte l'echec).
 *  - EXECUTE retire a PUBLIC : le jeu de droits du role applicatif (app-role.ts) l'accorde nommement.
 * Retour (down) : rend la fonction de purge a sa definition de la migration 015 et supprime la fonction d'age ; sans perte de donnees.
 */
export class DefinerFunctionsHardening1761500000017 implements MigrationInterface {
  name = 'DefinerFunctionsHardening1761500000017';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE OR REPLACE FUNCTION rf_purge_audit_log() RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
      DECLARE n bigint;
      BEGIN
        DELETE FROM public.audit_log WHERE at < pg_catalog.now() - interval '5 years';
        GET DIAGNOSTICS n = ROW_COUNT;
        RETURN n;
      END
      $$`);
    await q.query(`CREATE FUNCTION rf_sync_cursor_hold_age() RETURNS double precision LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
      DECLARE age double precision;
      BEGIN
        IF NOT pg_catalog.pg_has_role('pg_read_all_stats', 'USAGE') THEN
          RAISE EXCEPTION 'rf_sync_cursor_hold_age : le proprietaire de la fonction doit etre membre de pg_read_all_stats (infra/postgres/init/02-roles.sh)';
        END IF;
        SELECT EXTRACT(EPOCH FROM (pg_catalog.now() - a.xact_start)) INTO age
          FROM pg_catalog.pg_locks l JOIN pg_catalog.pg_stat_activity a ON a.pid = l.pid
         WHERE l.locktype = 'advisory' AND l.mode = 'ShareLock' AND l.granted AND l.objsubid = 1
           AND l.database = (SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database())
         ORDER BY (l.classid::bigint << 32) | l.objid::bigint LIMIT 1;
        RETURN GREATEST(coalesce(age, 0), 0);
      END
      $$`);
    await q.query(`REVOKE EXECUTE ON FUNCTION rf_purge_audit_log() FROM PUBLIC`);
    await q.query(`REVOKE EXECUTE ON FUNCTION rf_sync_cursor_hold_age() FROM PUBLIC`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP FUNCTION IF EXISTS rf_sync_cursor_hold_age()`);
    await q.query(`CREATE OR REPLACE FUNCTION rf_purge_audit_log() RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
      DECLARE n bigint;
      BEGIN
        DELETE FROM audit_log WHERE at < now() - interval '5 years';
        GET DIAGNOSTICS n = ROW_COUNT;
        RETURN n;
      END
      $$`);
    await q.query(`GRANT EXECUTE ON FUNCTION rf_purge_audit_log() TO PUBLIC`);
  }
}
