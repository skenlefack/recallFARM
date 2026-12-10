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

/**
 * Colonnes que le role applicatif ne peut PAS fournir a l'insertion d'une table en ajout seul (INSERT par colonnes) : l'identifiant et la
 * date viennent des valeurs par defaut du serveur, une ligne d'audit ne peut donc pas etre antidatee ni reordonnee (contre-revue vague 7, m-2).
 */
/** `ran_at` : date d'un test d'agregateur (migration 021), posee par le serveur seul. */
export const APPEND_ONLY_SERVER_COLUMNS: readonly string[] = ['id', 'at', 'created_at', 'ran_at'];

/**
 * Tables que le role applicatif ne peut que LIRE. `membership_scope_history` (migration 018, m-7) n'est ecrite que par la fonction SECURITY
 * DEFINER du pull : une table en ajout seul ecrite par le role applicatif ne suffit pas quand une decision d'acces en depend.
 * Une table de cette liste n'est pas traitee comme « ajout seul » (aucun INSERT par colonnes), meme si elle porte le marqueur.
 */
export const READ_ONLY_TABLES: readonly string[] = ['typeorm_migrations', 'membership_scope_history', 'scope_history_retention_proofs'];

/**
 * Fonctions SECURITY DEFINER (migrations 017, 018) : EXECUTE retire a PUBLIC, accorde nommement au role applicatif. La purge de
 * `membership_scope_history` n'y est PAS (revue v8 MAJ-1) : elle est lancee par le proprietaire (mode `purge-scope-history` du service migrate).
 */
export const DEFINER_FUNCTIONS: readonly string[] = ['rf_purge_audit_log', 'rf_sync_cursor_hold_age', 'rf_sync_record_visible', 'rf_sync_revoked_farm_ids', 'rf_purge_parcours_farm', 'rf_erase_parcours_farm'];

/**
 * Tables dont le role applicatif ne peut PAS supprimer de ligne (migration 021, ADR-017 : versions et secrets d'agregateurs ne se suppriment
 * pas ; la desactivation passe par l'etat).
 */
export const NO_DELETE_TABLES: readonly string[] = ['payment_aggregator_secrets', 'payment_aggregator_versions', 'parcours_adjustments', 'parcours_transitions', 'parcours_reviews', 'parcours_task_logs', 'expert_attestations'];

/**
 * Colonnes qu'il ne peut PAS mettre a jour (UPDATE accorde colonne par colonne pour le reste) : le re-enveloppement des secrets
 * (`kid`, `envelope`) tourne sous le proprietaire (`secrets-rewrap`), jamais sous le role de l'API.
 */
export const NO_UPDATE_COLUMNS: Readonly<Record<string, readonly string[]>> = { payment_aggregator_secrets: ['kid', 'envelope'] };

const ROLE = /^[a-z_][a-z0-9_]{0,62}$/;

export function assertRoleName(role: string): string {
  if (!ROLE.test(role)) throw new Error(`nom de role invalide : "${role}" (minuscules, chiffres et _ ; 63 caracteres au plus)`);
  return role;
}

const list = (names: readonly string[]) => names.map((t) => `'${t}'`).join(', ');

/**
 * Bloc DO idempotent, execute par le PROPRIETAIRE apres les migrations : accorde les droits sur les objets qu'il possede et
 * ALTER DEFAULT PRIVILEGES pour les tables et sequences que les migrations FUTURES creeront (le role applicatif y a SELECT, INSERT,
 * UPDATE, DELETE ; les tables en ajout seul sont ensuite restreintes ici, a chaque demarrage : INSERT par colonnes, sans id ni date).
 */
export function appRoleGrantsSql(role: string): string {
  const app = assertRoleName(role);
  return `DO $rf$
DECLARE
  r record;
  cols text;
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
  -- Ajout seul : liste connue + marqueur de commentaire (tables creees par des migrations futures). UPDATE/DELETE/TRUNCATE retires ;
  -- INSERT accorde COLONNE PAR COLONNE sans id ni date : une ligne ne peut pas etre antidatee.
  FOR r IN SELECT c.oid, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND pg_get_userbyid(c.relowner) = current_user
              AND c.relname <> ALL (ARRAY[${list(READ_ONLY_TABLES)}])
              AND (c.relname = ANY (ARRAY[${list(APPEND_ONLY_TABLES)}])
                   OR coalesce(obj_description(c.oid, 'pg_class'), '') LIKE '%${APPEND_ONLY_MARKER}%') LOOP
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON public.%I FROM %I', r.relname, app);
    EXECUTE format('REVOKE INSERT ON public.%I FROM %I', r.relname, app);
    SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) INTO cols FROM pg_attribute a
     WHERE a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '' AND a.attname <> ALL (ARRAY[${list(APPEND_ONLY_SERVER_COLUMNS)}]);
    IF cols IS NOT NULL THEN EXECUTE format('GRANT INSERT (%s) ON public.%I TO %I', cols, r.relname, app); END IF;
  END LOOP;
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND pg_get_userbyid(c.relowner) = current_user
              AND c.relname = ANY (ARRAY[${list(READ_ONLY_TABLES)}]) LOOP
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.%I FROM %I', r.relname, app);
  END LOOP;
  -- Pas de suppression (versions et secrets d'agregateurs) ; colonnes non modifiables (rewrap sous le proprietaire).
  FOR r IN SELECT c.oid, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND pg_get_userbyid(c.relowner) = current_user
              AND c.relname = ANY (ARRAY[${list(NO_DELETE_TABLES)}]) LOOP
    EXECUTE format('REVOKE DELETE, TRUNCATE ON public.%I FROM %I', r.relname, app);
  END LOOP;
  FOR r IN SELECT c.oid, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND pg_get_userbyid(c.relowner) = current_user
              AND c.relname = ANY (ARRAY[${list(Object.keys(NO_UPDATE_COLUMNS))}]) LOOP
    EXECUTE format('REVOKE UPDATE ON public.%I FROM %I', r.relname, app);
    SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) INTO cols FROM pg_attribute a
     WHERE a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
       AND a.attname <> ALL (CASE r.relname ${Object.entries(NO_UPDATE_COLUMNS).map(([t, c]) => `WHEN '${t}' THEN ARRAY[${list(c)}]`).join(' ')} ELSE ARRAY[]::text[] END);
    IF cols IS NOT NULL THEN EXECUTE format('GRANT UPDATE (%s) ON public.%I TO %I', cols, r.relname, app); END IF;
  END LOOP;
  -- Fonctions SECURITY DEFINER : EXECUTE nominatif (retire a PUBLIC).
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname = ANY (ARRAY[${list(DEFINER_FUNCTIONS)}]) AND pg_get_userbyid(p.proowner) = current_user LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', r.sig, app);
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

/** Duree maximale (jours) d'une derogation ALLOW_PRIVILEGED_DB_ROLE : au-dela, la date est refusee. */
export const PRIVILEGED_WINDOW_MAX_DAYS = 30;

/**
 * Derogation de migration d'une base existante (API encore connectee en compte privilegie). CHOIX : refusee par defaut, et jamais
 * permanente. Elle exige ALLOW_PRIVILEGED_DB_ROLE=1 ET ALLOW_PRIVILEGED_DB_ROLE_UNTIL=AAAA-MM-JJ (aujourd'hui ou plus tard, a 30 jours
 * au plus) ; elle expire seule a cette date (l'API refuse alors de demarrer) et chaque demarrage journalise une ERREUR avec les jours restants.
 * Un drapeau booleen oublie rouvrirait silencieusement le contournement du journal d'audit pour toujours.
 */
export function privilegedWindow(env: NodeJS.ProcessEnv, now: Date = new Date()): { ok: true; daysLeft: number } | { ok: false; reason: string } {
  if (env.ALLOW_PRIVILEGED_DB_ROLE !== '1') return { ok: false, reason: 'aucune derogation' };
  const until = env.ALLOW_PRIVILEGED_DB_ROLE_UNTIL ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || Number.isNaN(Date.parse(`${until}T00:00:00Z`))) {
    return { ok: false, reason: 'ALLOW_PRIVILEGED_DB_ROLE=1 exige ALLOW_PRIVILEGED_DB_ROLE_UNTIL=AAAA-MM-JJ (derogation bornee)' };
  }
  const today = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
  const daysLeft = Math.round((Date.parse(`${until}T00:00:00Z`) - today) / 86_400_000);
  if (daysLeft < 0) return { ok: false, reason: `la derogation a expire le ${until}` };
  if (daysLeft > PRIVILEGED_WINDOW_MAX_DAYS) return { ok: false, reason: `la derogation ne peut pas depasser ${PRIVILEGED_WINDOW_MAX_DAYS} jours (${until} est dans ${daysLeft} jours)` };
  return { ok: true, daysLeft };
}

/**
 * Au demarrage de l'API en production : refuse un role de connexion qui contournerait le journal d'audit ou lirait les secrets du serveur :
 * superutilisateur, BYPASSRLS, CREATEROLE, proprietaire de tables, VUES, SEQUENCES ou FONCTIONS du schema public, ou MEMBRE (herite ou non :
 * SET ROLE) d'un role qui en possede, du proprietaire de la base ou du schema (contre-revue vague 7, m-3).
 */
export async function assertLeastPrivilegeRole(ds: DataSource, env: NodeJS.ProcessEnv = process.env, now: Date = new Date()): Promise<void> {
  const [row] = (await ds.query(
    `SELECT current_user AS who, r.rolsuper, r.rolbypassrls, r.rolcreaterole,
            (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S') AND c.relowner = r.oid) AS owned_objects,
            (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND p.proowner = r.oid
                AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')) AS owned_functions,
            (SELECT string_agg(DISTINCT o.rolname, ', ') FROM (
                SELECT c.relowner AS oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'
                UNION SELECT p.proowner FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'
                UNION SELECT datdba FROM pg_database WHERE datname = current_database()
                UNION SELECT nspowner FROM pg_namespace WHERE nspname = 'public') own
              JOIN pg_roles o ON o.oid = own.oid WHERE o.oid <> r.oid AND pg_has_role(current_user, o.oid, 'MEMBER')) AS member_of_owners,
            (SELECT string_agg(t.relname, ', ' ORDER BY t.relname) FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
              WHERE n.nspname = 'public' AND t.relname = ANY (ARRAY[${list(READ_ONLY_TABLES)}])
                AND (has_table_privilege(current_user, t.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')
                     OR has_any_column_privilege(current_user, t.oid, 'INSERT, UPDATE'))) AS writable_read_only
       FROM pg_roles r WHERE r.rolname = current_user`,
  )) as Array<{
    who: string;
    rolsuper: boolean;
    rolbypassrls: boolean;
    rolcreaterole: boolean;
    owned_objects: number;
    owned_functions: number;
    member_of_owners: string | null;
    writable_read_only?: string | null;
  }>;
  const problems: string[] = [];
  if (row.rolsuper) problems.push('superutilisateur');
  if (row.rolbypassrls) problems.push('BYPASSRLS');
  if (row.rolcreaterole) problems.push('CREATEROLE');
  if (row.owned_objects > 0) problems.push(`proprietaire de ${row.owned_objects} table(s), vue(s) ou sequence(s)`);
  if (row.owned_functions > 0) problems.push(`proprietaire de ${row.owned_functions} fonction(s)`);
  if (row.writable_read_only) problems.push(`autorise a ecrire dans une table en lecture seule (${row.writable_read_only})`);
  if (row.member_of_owners) problems.push(`membre d'un role proprietaire (${row.member_of_owners}) : SET ROLE le rendrait proprietaire`);
  if (!problems.length) return;
  const msg = `le role de connexion de l'API ("${row.who}") est ${problems.join(', ')} : il contournerait le trigger et le journal d'audit (DISABLE TRIGGER, session_replication_role) et lirait les secrets du serveur. Utiliser le role applicatif (DATABASE_URL) et reserver le proprietaire a MIGRATION_DATABASE_URL (docs/DEPLOIEMENT.md, role applicatif)`;
  const window = privilegedWindow(env, now);
  if (window.ok) {
    // eslint-disable-next-line no-console
    console.error(`[ERREUR SECURITE] ${msg} -- DEROGATION TEMPORAIRE ALLOW_PRIVILEGED_DB_ROLE jusqu'au ${env.ALLOW_PRIVILEGED_DB_ROLE_UNTIL} (${window.daysLeft} jour(s) restant(s)), puis l'API refusera de demarrer`);
    return;
  }
  throw new Error(`${msg}${window.reason === 'aucune derogation' ? '' : ` (derogation refusee : ${window.reason})`}`);
}
