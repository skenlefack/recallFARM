#!/usr/bin/env bash
# Prouve le role applicatif (revue v7-audit M-A2, ADR-012) sur un postgis JETABLE initialise comme la production :
# les scripts de infra/postgres/init (extensions + roles), les migrations jouees par rf_owner (non superutilisateur), puis des essais
# d'attaque avec rf_app : DISABLE TRIGGER, session_replication_role, UPDATE/DELETE/TRUNCATE sur audit_log, lecture de fichiers, COPY PROGRAM...
#   bash infra/scripts/test-app-role.sh            # supprime le conteneur a la fin
#   KEEP=1 APP_ROLE_PORT=54721 bash infra/scripts/test-app-role.sh   # le garde (e2e : voir DEPLOIEMENT) ; a supprimer ensuite : docker rm -f rf-role-pg
# Pre-requis : Docker, et `npm ci` dans apps/api (les migrations sont jouees par le vrai script migrate).
set -euo pipefail
export MSYS_NO_PATHCONV=1
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
hostpath() { (cd "$1" && (pwd -W 2>/dev/null || pwd)); }
rnd() { head -c 18 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
IMAGE="$(sed -n 's/^ *image: \(postgis\/postgis:[^ ]*\)$/\1/p' "$ROOT/docker-compose.yml" | head -1)"
C="rf-role-pg"; PORT="${APP_ROLE_PORT:-54721}"
SU=recallfarm; DB=recallfarm
SUPW=$(rnd); OWNPW=$(rnd); APPPW=$(rnd); MONPW=$(rnd)
cleanup() { [ "${KEEP:-0}" = 1 ] || docker rm -f "$C" >/dev/null 2>&1 || true; }
trap cleanup EXIT
log() { echo "[test-app-role] $*"; }
ko() { echo "[test-app-role] ECHEC : $*" >&2; exit 1; }
n=0; ok() { n=$((n+1)); echo "[test-app-role] ok $n : $*"; }

docker rm -f "$C" >/dev/null 2>&1 || true
docker run -d --name "$C" --memory 1g -p "127.0.0.1:$PORT:5432" \
  -e POSTGRES_USER=$SU -e POSTGRES_DB=$DB -e POSTGRES_PASSWORD="$SUPW" \
  -e RF_OWNER_PASSWORD="$OWNPW" -e RF_APP_PASSWORD="$APPPW" -e RF_MONITOR_PASSWORD="$MONPW" \
  -v "$(hostpath "$ROOT/infra/postgres/init"):/docker-entrypoint-initdb.d:ro" "$IMAGE" >/dev/null
for _ in $(seq 1 90); do docker exec "$C" pg_isready -h 127.0.0.1 -U $SU >/dev/null 2>&1 && break; sleep 1; done
docker exec "$C" pg_isready -h 127.0.0.1 -U $SU >/dev/null || ko "PostgreSQL non demarre"

# psql en tant que ROLE sur TCP (le socket local est en trust : il ne prouverait rien)
as() { local role="$1" pw="$2"; shift 2; docker exec -e PGPASSWORD="$pw" "$C" psql -X -At -h 127.0.0.1 -U "$role" -d $DB -v ON_ERROR_STOP=1 "$@" 2>&1; }
owner() { as rf_owner "$OWNPW" "$@"; }
app() { as rf_app "$APPPW" "$@"; }
refuse() { local motif="$1"; shift; local out; if out=$("$@" 2>&1); then echo "$out" >&2; ko "aurait du echouer ($motif)"; fi
  echo "$out" | grep -qi -- "$motif" || { echo "$out" >&2; ko "echec pour une autre cause que '$motif'"; }; }

log "roles crees par l'init : $(as $SU "$SUPW" -c "SELECT string_agg(rolname || CASE WHEN rolsuper THEN '(SUPER)' ELSE '' END, ' ' ORDER BY rolname) FROM pg_roles WHERE rolname LIKE 'rf_%'")"

# ---- migrations jouees par rf_owner (non superutilisateur) puis droits du role applicatif -----------------------------------------
OWNURL="postgres://rf_owner:$OWNPW@127.0.0.1:$PORT/$DB"; APPURL="postgres://rf_app:$APPPW@127.0.0.1:$PORT/$DB"
( cd "$ROOT/apps/api" && NODE_ENV=development MIGRATION_DATABASE_URL="$OWNURL" DATABASE_URL="$APPURL" DB_APP_ROLE=rf_app npm run -s migration:run 2>&1 | tail -2 ) || ko "migrations par rf_owner"
[ "$(owner -c "SELECT count(*) FROM typeorm_migrations")" -ge 9 ] || ko "migrations non appliquees"
ok "migrations jouees par rf_owner (non superutilisateur), droits de rf_app accordes"

# ---- 1. le role applicatif n'est ni superutilisateur, ni proprietaire, ni BYPASSRLS ---------------------------------------------------
[ "$(app -c "SELECT rolsuper::int + rolbypassrls::int + rolcreaterole::int + rolcreatedb::int FROM pg_roles WHERE rolname = current_user")" = 0 ] || ko "rf_app a des attributs privilegies"
[ "$(app -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user")" = 0 ] || ko "rf_app possede des tables"
[ "$(app -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE 'spatial%' AND tableowner <> 'rf_owner'")" = 0 ] || ko "des tables ne sont pas a rf_owner"
ok "rf_app : ni superutilisateur, ni BYPASSRLS, ni proprietaire ; toutes les tables sont a rf_owner"

# ---- 2. les contournements du trigger et du journal d'audit echouent -----------------------------------------------------------------
refuse "must be owner" app -c "ALTER TABLE users DISABLE TRIGGER ALL"
refuse "must be owner" app -c "ALTER TABLE daily_logs DISABLE TRIGGER daily_logs_sync_version"
refuse "permission denied" app -c "SET session_replication_role = replica"
refuse "permission denied" app -c "UPDATE audit_log SET action = 'x'"
refuse "permission denied" app -c "DELETE FROM audit_log"
refuse "permission denied" app -c "TRUNCATE audit_log"
refuse "must be owner" app -c "ALTER TABLE audit_log DISABLE TRIGGER ALL"
app -c "INSERT INTO audit_log (entity, action) VALUES ('test', 'insert-ok')" >/dev/null || ko "INSERT sur audit_log refuse"
[ "$(app -c "SELECT count(*) FROM audit_log WHERE entity = 'test'")" = 1 ] || ko "SELECT sur audit_log"
refuse "permission denied" app -c "INSERT INTO audit_log (entity, action, at) VALUES ('antidate', 'x', '2001-01-01')"
refuse "permission denied" app -c "INSERT INTO audit_log (id, entity, action) VALUES (1, 'antidate', 'x')"
[ "$(app -c "SELECT count(*) FROM audit_log WHERE entity = 'antidate'")" = 0 ] || ko "une ligne antidatee a ete inseree"
[ "$(app -c "SELECT (at > now() - interval '1 minute')::int FROM audit_log WHERE entity = 'test'")" = 1 ] || ko "at doit etre celui du serveur"
ok "DISABLE TRIGGER, SET session_replication_role, UPDATE/DELETE/TRUNCATE sur audit_log : refuses ; INSERT par colonnes (sans at ni id : pas d'antidatage) et SELECT : permis"

# ---- 3. pas d'acces au serveur ni au DDL ----------------------------------------------------------------------------------------------
refuse "permission denied" app -c "SELECT pg_read_file('/etc/passwd')"
refuse "permission denied" app -c "SELECT pg_read_file('/proc/self/environ')"
refuse "permission denied" app -c "COPY (SELECT 1) TO PROGRAM 'touch /tmp/rf_pwned'"
refuse "permission denied" app -c "CREATE TABLE zz_ddl (id int)"
refuse "must be owner" app -c "DROP TABLE users"
refuse "permission denied" app -c "CREATE EXTENSION hstore"
refuse "permission denied" app -c "ALTER SYSTEM SET work_mem = '1GB'"
refuse "permission denied" app -c "INSERT INTO typeorm_migrations (timestamp, name) VALUES (1, 'x')"
ok "pg_read_file (dont /proc/self/environ), COPY PROGRAM, DDL, DROP, CREATE EXTENSION, ALTER SYSTEM, ecriture de typeorm_migrations : refuses"

# ---- 4. ce dont l'API a besoin fonctionne --------------------------------------------------------------------------------------------
app -c "INSERT INTO users (phone, full_name, country) VALUES ('+33600000001', 'T', 'FR'); UPDATE users SET full_name = 'U' WHERE phone = '+33600000001'; DELETE FROM users WHERE phone = '+33600000001'" >/dev/null || ko "CRUD sur les tables metier"
app -c "SELECT nextval('sync_version_seq') > 0, (SELECT last_value FROM sync_version_seq) > 0" >/dev/null || ko "sequence de synchro"
[ -n "$(app -c "SELECT rf_sync_safe_cursor()")" ] || ko "rf_sync_safe_cursor"
# verrou consultatif de synchro (migration 013) : un verrou PARTAGE pris par une autre session est vu par rf_app dans pg_locks
( owner -c "SELECT pg_advisory_lock_shared(4242); SELECT pg_sleep(8)" >/dev/null & ) ; sleep 3
[ "$(app -c "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND objsubid = 1 AND mode = 'ShareLock' AND granted")" -ge 1 ] || ko "pg_locks : verrou consultatif invisible pour rf_app"
app -c "SELECT pg_advisory_xact_lock(hashtextextended('k', 0))" >/dev/null || ko "verrou consultatif exclusif"
ok "CRUD metier, sequences, rf_sync_safe_cursor, pg_locks (verrous d'autres sessions visibles), verrous consultatifs : OK sans superutilisateur"
sleep 6

# ---- 5. metriques (vague 7 m-6) : rf_app n'a PLUS pg_read_all_stats ; l'age de la transaction qui retient le curseur vient d'une fonction SECURITY DEFINER ----
[ "$(app -c "SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles u ON u.oid = m.member WHERE u.rolname = 'rf_app' AND r.rolname = 'pg_read_all_stats'")" = 0 ] || ko "rf_app est encore membre de pg_read_all_stats"
( owner -c "BEGIN; SELECT pg_advisory_xact_lock_shared(4242); SELECT pg_sleep(9)" >/dev/null & ) ; sleep 4
[ "$(app -c "SELECT count(*) FROM pg_stat_activity WHERE usename = 'rf_owner' AND query <> '<insufficient privilege>' AND query LIKE '%advisory%'")" = 0 ] || ko "rf_app voit la requete d'une autre session"
[ "$(app -c "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND objsubid = 1 AND mode = 'ShareLock' AND granted")" -ge 1 ] || ko "pg_locks illisible"
AGE=$(app -c "SELECT rf_sync_cursor_hold_age() > 2") ; [ "$AGE" = t ] || ko "rf_sync_cursor_hold_age ne voit pas la transaction qui retient le curseur (age > 2 s attendu, recu '$AGE')"
ok "metriques : rf_app sans pg_read_all_stats ne voit ni la requete ni la transaction d'autres sessions, mais rf_sync_cursor_hold_age() (SECURITY DEFINER) renvoie l'age de celle qui retient le curseur"
sleep 6
[ "$(app -c "SELECT rf_sync_cursor_hold_age()")" = 0 ] || ko "age attendu 0 sans transaction"
# fonction SECURITY DEFINER : search_path epingle, EXECUTE retire a PUBLIC (m-1)
[ "$(owner -c "SELECT count(*) FROM pg_proc WHERE proname IN ('rf_purge_audit_log', 'rf_sync_cursor_hold_age') AND prosecdef AND proconfig::text LIKE '%search_path=pg_catalog%pg_temp%'")" = 2 ] || ko "search_path des fonctions SECURITY DEFINER non epingle"
refuse "permission denied" as rf_monitor "$MONPW" -c "SELECT rf_purge_audit_log()"
app -c "SELECT rf_purge_audit_log()" >/dev/null || ko "rf_app doit pouvoir appeler la purge (retention)"
ok "fonctions SECURITY DEFINER : search_path = pg_catalog, public, pg_temp epingle, EXECUTE reserve a rf_app (rf_monitor refuse), purge appelable par rf_app"

# ---- 6. postgres-exporter : rf_monitor (pg_monitor), aucun acces aux donnees ------------------------------------------------------
as rf_monitor "$MONPW" -c "SELECT count(*) FROM pg_stat_database; SELECT count(*) FROM pg_stat_activity; SELECT pg_is_in_recovery()" >/dev/null || ko "rf_monitor : requetes de l'exporter"
refuse "permission denied" as rf_monitor "$MONPW" -c "SELECT * FROM users"
ok "rf_monitor (pg_monitor) : statistiques lisibles, donnees metier refusees"

# ---- 7. tables FUTURES (migrations futures, ex. 015) : ALTER DEFAULT PRIVILEGES + marqueur d'ajout seul -------------------------------
owner -c "CREATE TABLE zz_future (id serial PRIMARY KEY, v text); CREATE TABLE zz_journal (id serial PRIMARY KEY, v text); COMMENT ON TABLE zz_journal IS 'rf:append-only'" >/dev/null
app -c "INSERT INTO zz_future (v) VALUES ('a'); UPDATE zz_future SET v = 'b'; DELETE FROM zz_future" >/dev/null || ko "droits par defaut sur une table future (ALTER DEFAULT PRIVILEGES)"
# rejoue le jeu de droits (comme a chaque demarrage) : la table marquee devient en ajout seul
( cd "$ROOT/apps/api" && node -r ts-node/register/transpile-only -e "process.stdout.write(require('./src/database/app-role').appRoleGrantsSql('rf_app'))" )   | docker exec -i -e PGPASSWORD="$OWNPW" "$C" psql -X -At -h 127.0.0.1 -U rf_owner -d $DB -v ON_ERROR_STOP=1 >/dev/null || ko "rejeu du jeu de droits"
refuse "permission denied" app -c "UPDATE zz_journal SET v = 'x'"
refuse "permission denied" app -c "DELETE FROM zz_journal"
app -c "INSERT INTO zz_journal (v) VALUES ('a')" >/dev/null || ko "INSERT sur une table en ajout seul"
ok "table future : CRUD par defaut (ALTER DEFAULT PRIVILEGES) ; marquee rf:append-only : INSERT/SELECT seulement apres le jeu de droits"

# invariant generique : aucune table n'accorde TRUNCATE/TRIGGER/REFERENCES a rf_app ; UPDATE/DELETE interdits sur audit_log et les tables marquees
BAD=$(owner -c "SELECT string_agg(c.relname || ':' || p, ' ') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, unnest(ARRAY['TRUNCATE','TRIGGER','REFERENCES']) p WHERE n.nspname = 'public' AND c.relkind = 'r' AND has_table_privilege('rf_app', c.oid, p)")
[ -z "$BAD" ] || ko "privileges excessifs : $BAD"
BAD=$(owner -c "SELECT string_agg(c.relname || ':' || p, ' ') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, unnest(ARRAY['UPDATE','DELETE']) p WHERE n.nspname = 'public' AND c.relkind = 'r' AND (c.relname = 'audit_log' OR coalesce(obj_description(c.oid, 'pg_class'), '') LIKE '%rf:append-only%') AND has_table_privilege('rf_app', c.oid, p)")
[ -z "$BAD" ] || ko "tables en ajout seul modifiables : $BAD"
ok "invariant generique : pas de TRUNCATE/TRIGGER/REFERENCES, pas d'UPDATE/DELETE sur les tables en ajout seul"

# ---- 7b. BASE EXISTANTE (ancien compte superutilisateur proprietaire) : migration vers les deux roles, donnees conservees, retour -----------
SUDB() { docker exec -e PGPASSWORD="$SUPW" "$C" psql -X -At -h 127.0.0.1 -U $SU "$@" 2>&1; }
SUDB -d postgres -c "CREATE DATABASE legacy" >/dev/null
SUDB -d legacy -c "CREATE EXTENSION IF NOT EXISTS postgis; CREATE EXTENSION IF NOT EXISTS pgcrypto; CREATE EXTENSION IF NOT EXISTS pg_trgm" >/dev/null
LEGACYSU="postgres://$SU:$SUPW@127.0.0.1:$PORT/legacy"
( cd "$ROOT/apps/api" && NODE_ENV=development DATABASE_URL="$LEGACYSU" npm run -s migration:run >/dev/null 2>&1 ) || ko "migrations de la base existante (ancien compte)"
SUDB -d legacy -c "INSERT INTO users (phone, full_name, country) VALUES ('+33600000042', 'Ancien', 'FR'); INSERT INTO audit_log (entity, action) VALUES ('legacy', 'avant')" >/dev/null
[ "$(SUDB -d legacy -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE 'spatial%' AND tableowner = '$SU'")" -gt 20 ] || ko "la base existante devrait etre possedee par le superutilisateur"
docker exec -e POSTGRES_DB=legacy -e POSTGRES_USER=$SU -e PGPASSWORD="$SUPW" -e PGHOST=127.0.0.1 -e RF_OWNER_PASSWORD="$OWNPW" -e RF_APP_PASSWORD="$APPPW" -e RF_MONITOR_PASSWORD="$MONPW" "$C" sh /docker-entrypoint-initdb.d/02-roles.sh >/dev/null || ko "02-roles.sh sur la base existante"
docker exec -e POSTGRES_DB=$DB -e POSTGRES_USER=$SU -e PGPASSWORD="$SUPW" -e PGHOST=127.0.0.1 -e RF_OWNER_PASSWORD="$OWNPW" -e RF_APP_PASSWORD="$APPPW" "$C" sh /docker-entrypoint-initdb.d/02-roles.sh >/dev/null || ko "02-roles.sh n'est pas idempotent"
[ "$(SUDB -d legacy -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE 'spatial%' AND tableowner <> 'rf_owner'")" = 0 ] || ko "propriete non transferee"
[ "$(SUDB -d legacy -c "SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname LIKE 'rf_%' AND pg_get_userbyid(p.proowner) <> 'rf_owner'")" = 0 ] || ko "fonctions rf_* non transferees"
LEGACYOWN="postgres://rf_owner:$OWNPW@127.0.0.1:$PORT/legacy"
( cd "$ROOT/apps/api" && NODE_ENV=development MIGRATION_DATABASE_URL="$LEGACYOWN" DB_APP_ROLE=rf_app npm run -s migration:run 2>&1 | tail -1 ) | grep -q "No pending" || ko "migration par rf_owner sur la base existante"
LAPP() { docker exec -e PGPASSWORD="$APPPW" "$C" psql -X -At -h 127.0.0.1 -U rf_app -d legacy -v ON_ERROR_STOP=1 "$@" 2>&1; }
[ "$(LAPP -c "SELECT full_name FROM users WHERE phone = '+33600000042'")" = Ancien ] || ko "donnees perdues"
LAPP -c "UPDATE users SET full_name = 'Nouveau' WHERE phone = '+33600000042'" >/dev/null || ko "CRUD de rf_app sur la base existante"
refuse "permission denied" LAPP -c "DELETE FROM audit_log"
refuse "must be owner" LAPP -c "ALTER TABLE users DISABLE TRIGGER ALL"
ok "base existante : propriete transferee a rf_owner (tables, sequences, fonctions), donnees conservees, rf_app restreint ; 02-roles.sh idempotent"
# plan de retour : les objets reviennent au compte d'origine, l'ancien DATABASE_URL (superutilisateur) refonctionne
SUDB -d legacy -c "REASSIGN OWNED BY rf_owner TO $SU" >/dev/null || ko "retour : REASSIGN OWNED"
[ "$(SUDB -d legacy -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE 'spatial%' AND tableowner <> '$SU'")" = 0 ] || ko "retour incomplet"
SUDB -d legacy -c "UPDATE users SET full_name = 'Retour' WHERE phone = '+33600000042'; ALTER TABLE users DISABLE TRIGGER ALL; ALTER TABLE users ENABLE TRIGGER ALL" >/dev/null || ko "l'ancien compte ne fonctionne plus apres le retour"
ok "plan de retour : REASSIGN OWNED BY rf_owner TO <ancien compte> + ancien DATABASE_URL : fonctionne"
# REASSIGN OWNED agit aussi sur les BASES (objets partages) : on remet la base principale dans l'etat "deux roles" pour la suite
docker exec -e POSTGRES_DB=$DB -e POSTGRES_USER=$SU -e PGPASSWORD="$SUPW" -e PGHOST=127.0.0.1 -e RF_OWNER_PASSWORD="$OWNPW" -e RF_APP_PASSWORD="$APPPW" -e RF_MONITOR_PASSWORD="$MONPW" "$C" sh /docker-entrypoint-initdb.d/02-roles.sh >/dev/null || ko "rejeu de 02-roles.sh apres le retour"
owner -c "SELECT 1" >/dev/null || ko "rf_owner ne se connecte plus a la base principale apres le rejeu"

# ---- 7c. garde de demarrage (vague 7 m-3) : le vrai controle contre la base ---------------------------------------------------------
GUARD() { # $1 = url ; $2.. = variables d'environnement supplementaires ; imprime OK ou le message de refus
  ( cd "$ROOT/apps/api" && env "${@:2}" node -r ts-node/register/transpile-only -e "
const { DataSource } = require('typeorm'); const { assertLeastPrivilegeRole } = require('./src/database/app-role');
(async () => { const ds = new DataSource({ type: 'postgres', url: process.argv[1] }); await ds.initialize();
  try { await assertLeastPrivilegeRole(ds, process.env); console.log('OK'); } catch (e) { console.log('REFUS ' + e.message); } finally { await ds.destroy(); } })();" "$1" 2>&1 ) | tail -1
}
[ "$(GUARD "$APPURL")" = OK ] || ko "la garde refuse le role applicatif"
GUARD "$OWNURL" | grep -q "REFUS.*proprietaire" || ko "la garde accepte le proprietaire"
GUARD "postgres://$SU:$SUPW@127.0.0.1:$PORT/$DB" | grep -q "REFUS.*superutilisateur" || ko "la garde accepte le superutilisateur"
# un role membre du proprietaire (herite ou non) : SET ROLE le rendrait proprietaire
owner_su() { docker exec -e PGPASSWORD="$SUPW" "$C" psql -X -At -h 127.0.0.1 -U $SU -d $DB -v ON_ERROR_STOP=1 "$@" 2>&1; }
owner_su -c "CREATE ROLE rf_membre LOGIN PASSWORD 'm$APPPW' NOINHERIT; GRANT rf_owner TO rf_membre; GRANT CONNECT ON DATABASE $DB TO rf_membre" >/dev/null
GUARD "postgres://rf_membre:m$APPPW@127.0.0.1:$PORT/$DB" | grep -q "REFUS.*membre d'un role proprietaire" || ko "la garde accepte un role membre du proprietaire (NOINHERIT)"
# un role proprietaire d'une SEQUENCE ou d'une FONCTION seulement
owner -c "CREATE FUNCTION zz_f() RETURNS int LANGUAGE sql AS 'SELECT 1'" >/dev/null
owner_su -c "ALTER FUNCTION zz_f() OWNER TO rf_membre" >/dev/null || ko "preparation : proprietaire de fonction"
owner_su -c "REVOKE rf_owner FROM rf_membre" >/dev/null
GUARD "postgres://rf_membre:m$APPPW@127.0.0.1:$PORT/$DB" | grep -q "REFUS.*fonction" || ko "la garde accepte un proprietaire de fonction"
# derogation bornee : sans date refusee ; avec une date valide acceptee (journal d'ERREUR)
GUARD "$OWNURL" ALLOW_PRIVILEGED_DB_ROLE=1 | grep -q "REFUS.*derogation refusee" || ko "derogation sans date acceptee"
GUARD "$OWNURL" ALLOW_PRIVILEGED_DB_ROLE=1 "ALLOW_PRIVILEGED_DB_ROLE_UNTIL=$(date -u -d '+10 days' +%F 2>/dev/null || date -u -v+10d +%F)" | grep -q "OK" || ko "derogation bornee refusee"
owner_su -c "DROP OWNED BY rf_membre; DROP ROLE rf_membre" >/dev/null
ok "garde de demarrage contre la vraie base : rf_app accepte ; proprietaire, superutilisateur, membre du proprietaire (NOINHERIT), proprietaire de fonction refuses ; derogation bornee"

# ---- 8. le superutilisateur, lui, contourne (ce que l'API ne peut plus faire) : contre-epreuve --------------------------------------
as $SU "$SUPW" -c "SET session_replication_role = replica" >/dev/null || ko "contre-epreuve"
ok "contre-epreuve : le superutilisateur d'exploitation peut, lui (reserve aux sauvegardes et a l'exploitation, jamais a l'API)"
log "OK : $n groupes de verifications"
[ "${KEEP:-0}" != 1 ] || echo "[test-app-role] conteneur conserve : $C ; OWNER=$OWNURL APP=$APPURL SUPERUSER=postgres://$SU:$SUPW@127.0.0.1:$PORT/$DB"
