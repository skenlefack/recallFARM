import type { DataSource } from 'typeorm';

/**
 * Role applicatif a privileges minimaux (revue v7-audit M-A2, ADR-012). Deux roles distincts :
 *  - le PROPRIETAIRE (DDL : migrations, executees au demarrage puis abandonnees par l'entrypoint) ;
 *  - le role APPLICATIF de l'API : ni superutilisateur, ni BYPASSRLS, ni proprietaire des tables. Il peut SELECT/INSERT/UPDATE/DELETE
 *    sur les tables metier, USAGE/SELECT sur les sequences, et seulement INSERT + SELECT sur les tables en ajout seul (audit_log).
 * Sans la propriete d'une table, DISABLE TRIGGER est refuse ; sans superutilisateur, SET session_replication_role, pg_read_file et
 * COPY ... PROGRAM le sont aussi : le trigger et le journal d'audit ne se contournent plus depuis l'API.
 */

/** Tables en AJOUT SEUL : le role applicatif n'y a que INSERT et SELECT. */
export const APPEND_ONLY_TABLES: readonly string[] = ['audit_log'];

/** Une table dont le commentaire contient ce marqueur est en ajout seul, sans modifier ce fichier (migrations futures). */
export const APPEND_ONLY_MARKER = 'rf:append-only';

/** Tables que le role applicatif ne peut que lire. */
export const READ_ONLY_TABLES: readonly string[] = ['typeorm_migrations'];

const ROLE = /^[a-z_][a-z0-9_]{0,62}$/;

export function assertRoleName(role: string): string {
  if (!ROLE.test(role)) throw new Error(`nom de role invalide : "${role}" (minuscules, chiffres et _ ; 63 caracteres au plus)`);
  return role;
}

/**
 * Bloc DO idempotent, execute par le PROPRIETAIRE apres les migrations : accorde les droits sur les objets qu'il possede et
 * ALTER DEFAULT PRIVILEGES pour les tables et sequences que les migrations FUTURES creeront (le role applicatif y a SELECT, INSERT,
 * UPDATE, DELETE ; les tables en ajout seul sont ensuite restreintes ici, a chaque demarrage).
 */
export function appRoleGrantsSql(role: string): string {
  const app = assertRoleName(role);
  return `DO $rf$
DECLARE
  r record;
  app constant text := '${app}';
BEGIN
  EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', app);
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND pg_get_userbyid(c.relowner) = current_user LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO %I', r.relname, app);
  END LOOP;
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind = 'S' AND pg_get_userbyid(c.relowner) = current_user LOOP
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE public.%I TO %I', r.relname, app);
  END LOOP;
  -- Ajout seul : liste connue + marqueur de commentaire (tables creees par des migrations futures).
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND pg_get_userbyid(c.relowner) = current_user
              AND (c.relname = ANY (ARRAY[${APPEND_ONLY_TABLES.map((t) => `'${t}'`).join(', ')}])
                   OR coalesce(obj_description(c.oid, 'pg_class'), '') LIKE '%${APPEND_ONLY_MARKER}%') LOOP
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON public.%I FROM %I', r.relname, app);
  END LOOP;
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND pg_get_userbyid(c.relowner) = current_user
              AND c.relname = ANY (ARRAY[${READ_ONLY_TABLES.map((t) => `'${t}'`).join(', ')}]) LOOP
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.%I FROM %I', r.relname, app);
  END LOOP;
  -- Migrations futures : les nouveaux objets du proprietaire sont accessibles au role applicatif.
  EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', current_user, app);
  EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %I', current_user, app);
END
$rf$`;
}

/** Applies the grants through an initialised DataSource (the OWNER connection). */
export async function applyAppRoleGrants(ds: DataSource, role: string): Promise<void> {
  await ds.query(appRoleGrantsSql(role));
}

/**
 * Au demarrage de l'API en production : refuse un role de connexion superutilisateur, BYPASSRLS ou proprietaire de tables du schema
 * public (ce serait de nouveau le cas que la revue M-A2 interdit). ALLOW_PRIVILEGED_DB_ROLE=1 : periode de migration d'une base existante.
 */
export async function assertLeastPrivilegeRole(ds: DataSource, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const [row] = (await ds.query(
    `SELECT current_user AS who, r.rolsuper, r.rolbypassrls, r.rolcreaterole,
            (SELECT count(*)::int FROM pg_tables t WHERE t.schemaname = 'public' AND t.tableowner = current_user) AS owned_tables
       FROM pg_roles r WHERE r.rolname = current_user`,
  )) as Array<{ who: string; rolsuper: boolean; rolbypassrls: boolean; rolcreaterole: boolean; owned_tables: number }>;
  const problems: string[] = [];
  if (row.rolsuper) problems.push('superutilisateur');
  if (row.rolbypassrls) problems.push('BYPASSRLS');
  if (row.rolcreaterole) problems.push('CREATEROLE');
  if (row.owned_tables > 0) problems.push(`proprietaire de ${row.owned_tables} table(s)`);
  if (!problems.length) return;
  const msg = `le role de connexion de l'API ("${row.who}") est ${problems.join(', ')} : il contournerait le trigger et le journal d'audit (DISABLE TRIGGER, session_replication_role) et lirait les secrets du serveur. Utiliser le role applicatif (DATABASE_URL) et reserver le proprietaire a MIGRATION_DATABASE_URL (docs/DEPLOIEMENT.md, role applicatif)`;
  if (env.ALLOW_PRIVILEGED_DB_ROLE === '1') {
    // eslint-disable-next-line no-console
    console.warn(`[AVERTISSEMENT] ${msg} (tolere par ALLOW_PRIVILEGED_DB_ROLE=1, a retirer apres la migration)`);
    return;
  }
  throw new Error(msg);
}
