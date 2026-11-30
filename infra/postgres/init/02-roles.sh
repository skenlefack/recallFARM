#!/bin/sh
# Roles de la base (revue v7-audit M-A2, ADR-012). Idempotent : s'execute a la creation du volume (docker-entrypoint-initdb.d) ET se
# rejoue sur une base existante (docs/DEPLOIEMENT.md, role applicatif) :
#   docker compose exec -T postgres sh /docker-entrypoint-initdb.d/02-roles.sh
#
#   rf_owner   : proprietaire de la base et des objets, LOGIN, NI superutilisateur. Sert aux seules migrations (DDL), au demarrage.
#   rf_app     : role de l'API : ni superutilisateur, ni BYPASSRLS, ni proprietaire. Ses droits sont accordes par les migrations
#                (apps/api/src/database/app-role.ts : CRUD sur les tables metier, INSERT+SELECT sur audit_log, USAGE sur les sequences,
#                ALTER DEFAULT PRIVILEGES pour les tables futures). SANS pg_read_all_stats (l'age de la transaction qui retient le curseur est lu par une fonction SECURITY DEFINER du proprietaire).
#   rf_monitor : (facultatif, RF_MONITOR_PASSWORD) role de postgres-exporter, membre de pg_monitor.
# Les mots de passe viennent de l'environnement (RF_OWNER_PASSWORD, RF_APP_PASSWORD) lu par psql (\getenv) : jamais en argument.
# Le superutilisateur POSTGRES_USER n'est plus utilise que par l'exploitation (sauvegardes, pgBackRest), jamais par l'API.
set -eu
: "${RF_OWNER_PASSWORD:?RF_OWNER_PASSWORD requis}"
: "${RF_APP_PASSWORD:?RF_APP_PASSWORD requis}"
[ "$RF_OWNER_PASSWORD" != "$RF_APP_PASSWORD" ] || { echo "[roles] REFUS : RF_OWNER_PASSWORD et RF_APP_PASSWORD doivent etre differents" >&2; exit 1; }
export RF_OWNER_PASSWORD RF_APP_PASSWORD
if [ -n "${RF_MONITOR_PASSWORD:-}" ]; then export RF_MONITOR_PASSWORD; else unset RF_MONITOR_PASSWORD; fi

psql -X -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-recallfarm}" -d "${POSTGRES_DB:-recallfarm}" <<'SQL'
\getenv owner_pw RF_OWNER_PASSWORD
\getenv app_pw RF_APP_PASSWORD
\getenv mon_pw RF_MONITOR_PASSWORD
SET client_min_messages = warning;
SELECT current_database() AS db \gset

-- Roles (crees une fois, mots de passe et attributs rappliques a chaque execution)
SELECT 'CREATE ROLE rf_owner LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rf_owner') \gexec
SELECT 'CREATE ROLE rf_app LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rf_app') \gexec
ALTER ROLE rf_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'owner_pw';
ALTER ROLE rf_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'app_pw';
-- pg_read_all_stats : au PROPRIETAIRE seulement (fonction SECURITY DEFINER rf_sync_cursor_hold_age, migration 017). rf_app ne voit plus la requete
-- ni la transaction des autres sessions (retire aussi sur une base existante).
REVOKE pg_read_all_stats FROM rf_app;
GRANT pg_read_all_stats TO rf_owner;
\if :{?mon_pw}
SELECT 'CREATE ROLE rf_monitor LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rf_monitor') \gexec
ALTER ROLE rf_monitor LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'mon_pw';
GRANT pg_monitor TO rf_monitor;
\endif

-- Propriete de la base et du schema, connexion reservee aux roles de la pile
ALTER DATABASE :"db" OWNER TO rf_owner;
REVOKE CONNECT ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO rf_owner, rf_app;
\if :{?mon_pw}
GRANT CONNECT ON DATABASE :"db" TO rf_monitor;
\endif
ALTER SCHEMA public OWNER TO rf_owner;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO rf_owner;
GRANT USAGE ON SCHEMA public TO rf_app;

-- Base existante : les objets crees par l'ancien compte (superutilisateur) passent au proprietaire (hors objets d'extension : PostGIS...)
DO $rf$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.oid::regclass AS obj FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND pg_get_userbyid(c.relowner) <> 'rf_owner' AND c.relkind IN ('r', 'p', 'v', 'm')
              AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.classid = 'pg_class'::regclass AND d.deptype = 'e') LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO rf_owner', r.obj);   -- les sequences liees aux colonnes suivent la table
  END LOOP;
  FOR r IN SELECT c.oid::regclass AS obj FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND pg_get_userbyid(c.relowner) <> 'rf_owner' AND c.relkind = 'S'
              AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.classid = 'pg_class'::regclass AND d.deptype IN ('a', 'i', 'e')) LOOP
    EXECUTE format('ALTER SEQUENCE %s OWNER TO rf_owner', r.obj);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND pg_get_userbyid(p.proowner) <> 'rf_owner' AND p.prokind IN ('f', 'p')
              AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.classid = 'pg_proc'::regclass AND d.deptype = 'e') LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO rf_owner', r.sig);
  END LOOP;
END
$rf$;

-- Objets que le proprietaire creera (migrations futures, premier demarrage compris) : accessibles au role applicatif. Les tables en
-- ajout seul (audit_log, marqueur rf:append-only) sont restreintes par le jeu de droits des migrations (app-role.ts), a chaque demarrage.
ALTER DEFAULT PRIVILEGES FOR ROLE rf_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO rf_app;
ALTER DEFAULT PRIVILEGES FOR ROLE rf_owner IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO rf_app;
SQL
if [ -n "${RF_MONITOR_PASSWORD:-}" ]; then mon=actif; else mon=absent; fi
echo "[roles] rf_owner (DDL), rf_app (API), rf_monitor ($mon) configures"
