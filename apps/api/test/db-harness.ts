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
  -- History kept by the down of migration 018 (MembershipScopeHistory): a stale copy must not be taken back by the next up.
  DROP SCHEMA IF EXISTS rf_backup CASCADE;
  DROP SCHEMA IF EXISTS rf_backup_password CASCADE;
  DROP SCHEMA IF EXISTS rf_backup_trial CASCADE;
  DROP SCHEMA IF EXISTS rf_backup_outbound CASCADE;
  DROP SCHEMA IF EXISTS rf_backup_parcours CASCADE;
  DROP SCHEMA IF EXISTS rf_backup_parcours_freeze CASCADE;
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

export const RESET_SQL: string = process.env.TEST_APP_DATABASE_URL ? OWNER_RESET_SQL : 'DROP SCHEMA IF EXISTS rf_backup CASCADE; DROP SCHEMA IF EXISTS rf_backup_password CASCADE; DROP SCHEMA IF EXISTS rf_backup_trial CASCADE; DROP SCHEMA IF EXISTS rf_backup_outbound CASCADE; DROP SCHEMA IF EXISTS rf_backup_parcours CASCADE; DROP SCHEMA IF EXISTS rf_backup_parcours_freeze CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;';

/** URL du role applicatif si fournie, sinon l'URL de test habituelle. */
export function appUrl(testDb: string): string {
  return process.env.TEST_APP_DATABASE_URL || testDb;
}

/** Harnais a deux roles (proprietaire + role applicatif) : seul mode ou les tests de droits du role applicatif ont un sens. */
export const TWO_ROLES: boolean = !!process.env.TEST_APP_DATABASE_URL && !!process.env.DB_APP_ROLE;

/**
 * En CI, les tests de securite du role applicatif ne sont JAMAIS sautes (revue v8 MAJ-3) : sans les deux roles, ils echouent. En local,
 * un harnais a un seul compte les saute (le « role applicatif » y serait le proprietaire, les assertions n'auraient pas de sens).
 */
export function requireTwoRoles(): boolean {
  if (TWO_ROLES) return true;
  if (process.env.CI) throw new Error('CI : TEST_APP_DATABASE_URL et DB_APP_ROLE sont obligatoires (tests de securite du role applicatif, .github/workflows/ci.yml)');
  return false;
}

/** `it` des tests de droits du role applicatif : execute avec deux roles, echoue en CI sans eux, saute en local a un seul compte. */
export function itTwoRoles(name: string, fn: () => Promise<void>, timeout?: number): void {
  if (TWO_ROLES) it(name, fn, timeout);
  else if (process.env.CI) it(name, () => void requireTwoRoles());
  else it.skip(name, fn);
}
