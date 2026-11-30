/**
 * Harnais e2e : les memes tests tournent avec UN compte (comportement historique) ou avec les DEUX roles de la production
 * (revue v7-audit M-A2) :
 *   TEST_DATABASE_URL      = compte proprietaire (DDL) : remise a zero du schema, migrations, SQL de verification des tests ;
 *   TEST_APP_DATABASE_URL  = role applicatif (rf_app) : c'est lui que l'API utilise (CRUD, INSERT+SELECT sur audit_log, sans DDL).
 *   DB_APP_ROLE=rf_app     : les migrations rejouent le jeu de droits du role applicatif apres chaque remise a zero.
 * Avec TEST_APP_DATABASE_URL, la remise a zero NE detruit PAS le schema (les extensions PostGIS y vivent et seul un superutilisateur
 * peut les recreer) : elle supprime les objets que le proprietaire possede.
 */
const OWNER_RESET_SQL = `DO $rf$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user LOOP
    EXECUTE format('DROP TABLE IF EXISTS public.%I CASCADE', r.tablename);
  END LOOP;
  FOR r IN SELECT sequencename FROM pg_sequences WHERE schemaname = 'public' AND sequenceowner = current_user LOOP
    EXECUTE format('DROP SEQUENCE IF EXISTS public.%I CASCADE', r.sequencename);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND pg_get_userbyid(p.proowner) = current_user
              AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e') LOOP
    EXECUTE 'DROP FUNCTION IF EXISTS ' || r.sig || ' CASCADE';
  END LOOP;
END
$rf$;`;

export const RESET_SQL: string = process.env.TEST_APP_DATABASE_URL ? OWNER_RESET_SQL : 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;';

/** URL du role applicatif si fournie, sinon l'URL de test habituelle. */
export function appUrl(testDb: string): string {
  return process.env.TEST_APP_DATABASE_URL || testDb;
}
