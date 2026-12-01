#!/usr/bin/env bash
# Prouve le CHEMIN A de DEPLOIEMENT 6.5 (migration Debian 11 -> Debian 12 par restauration logique sur un volume neuf) :
#   M2 : apres pg_restore --no-owner (en superutilisateur), les objets appartiennent au superutilisateur ; 02-roles.sh rejoue APRES la
#        restauration les rend a rf_owner (relowner, proowner) : aucune fonction SECURITY DEFINER n'appartient au superutilisateur.
#   M3 : PITR du nouveau cluster : stanza-create sous l'ancien nom ECHOUE (system-id different), une NOUVELLE stanza
#        (recallfarm-deb12) fonctionne (check + sauvegarde complete), l'ancienne stanza reste lisible par la nouvelle version de
#        pgBackRest (info) et une restauration PITR ANTERIEURE a la bascule, faite avec la nouvelle image, redonne les donnees de l'ancien cluster.
#   M8e : depot ecrit par l'ANCIENNE image (pgBackRest 2.59.1, Debian 11) relu et etendu par la nouvelle (info, restore, check, sauvegarde incrementale).
#   B1 : un volume restaure physiquement depuis Debian 11 rend la sonde de sante de l'image « unhealthy » (collation perimee) ;
#        le correctif de DEPLOIEMENT 6.5 (REINDEX + REFRESH COLLATION VERSION sur les 3 bases) la guerit.
#   bash infra/scripts/test-migration-path-a.sh      (Docker requis ; ~6 min ; tout est supprime a la fin)
set -euo pipefail
export MSYS_NO_PATHCONV=1
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$ROOT"
. "$ROOT/infra/scripts/pg-image.sh"
hostpath() { (cd "$1" && (pwd -W 2>/dev/null || pwd)); }
rnd() { head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
log() { echo "[test-path-a] $*"; }
ko() { echo "[test-path-a] ECHEC : $*" >&2; exit 1; }
NEW="$(rf_pg_image)" || exit 1
# Dockerfile GELE de l'ancienne production (postgis 16-3.5 Debian 11 + pgBackRest 2.59.1), versionne dans le depot (CM2) :
# ne depend ni de l'historique git ni d'un checkout complet.
OLD_DOCKERFILE="$ROOT/infra/postgres/legacy/Dockerfile.bullseye"
P="rf-mig-$$"; T="$(mktemp -d)"
INIT="$(hostpath "$ROOT/infra/postgres/init")"
SU=recallfarm; DB=recallfarm; PASS="$(rnd)"; OWNPW="$(rnd)"; APPPW="$(rnd)"; CIPHER="$(rnd)$(rnd)"
ENVS=(-e POSTGRES_USER=$SU -e POSTGRES_DB=$DB -e POSTGRES_PASSWORD="$PASS" -e RF_OWNER_PASSWORD="$OWNPW" -e RF_APP_PASSWORD="$APPPW")
PGB=(-e PGBACKREST_REPO1_TYPE=posix -e PGBACKREST_REPO1_PATH=/repo -e PGBACKREST_REPO1_CIPHER_TYPE=aes-256-cbc -e PGBACKREST_REPO1_CIPHER_PASS="$CIPHER"
     -e PGBACKREST_PG1_PATH=/var/lib/postgresql/data -e PGBACKREST_PG1_SOCKET_PATH=/var/run/postgresql -e PGBACKREST_PG1_USER=$SU
     -e PGBACKREST_LOG_PATH=/tmp/pgbackrest -e PGBACKREST_LOCK_PATH=/tmp/pgbackrest -e PGBACKREST_COMPRESS_TYPE=zst -e PGBACKREST_ARCHIVE_ASYNC=n)
cleanup() {
  docker ps -aq --filter "name=^${P}-" | xargs -r docker rm -f >/dev/null 2>&1 || true
  docker volume ls -q --filter "name=^${P}-" | xargs -r docker volume rm >/dev/null 2>&1 || true
  docker rmi "${P}-oldpitr" >/dev/null 2>&1 || true
  rm -rf "$T"
}
trap cleanup EXIT
sqlc() { docker exec "$1" psql -X -U $SU -d "${3:-$DB}" -At -v ON_ERROR_STOP=1 -c "$2"; }
jqc() { docker run --rm -i --entrypoint jq "$NEW" "$@"; }
ready() { for _ in $(seq 1 90); do docker exec "$1" pg_isready -q -h 127.0.0.1 -U $SU && return 0; sleep 1; done; ko "demarrage de $1"; }
health() { if docker exec "$1" rf-healthcheck >/dev/null 2>&1; then echo healthy; else echo unhealthy; fi; }
ARCH=(-c wal_level=replica -c archive_mode=on -c archive_timeout=60)

log "construction de l'ancienne image pgBackRest (infra/postgres/legacy/Dockerfile.bullseye)"
mkdir -p "$T/oldctx"; cp "$OLD_DOCKERFILE" "$T/oldctx/Dockerfile" || ko "ancien Dockerfile introuvable"
docker build -q -t "${P}-oldpitr" "$(hostpath "$T/oldctx")" >/dev/null || ko "construction de l'ancienne image"
OLDVER="$(docker run --rm --entrypoint pgbackrest "${P}-oldpitr" version)"
NEWVER="$(docker run --rm --entrypoint pgbackrest "$NEW" version)"
log "pgBackRest ancien : $OLDVER ; nouveau : $NEWVER"

docker volume create "${P}-repo" >/dev/null; docker volume create "${P}-v1" >/dev/null
docker run --rm -v "${P}-repo:/repo" alpine chown 999:999 /repo

log "1. ANCIEN cluster (Debian 11) : roles, objets du proprietaire, stanza recallfarm, sauvegarde complete, donnees, instant T0"
docker run -d --name "${P}-old" "${ENVS[@]}" "${PGB[@]}" -v "$INIT:/docker-entrypoint-initdb.d:ro" -v "${P}-v1:/var/lib/postgresql/data" -v "${P}-repo:/repo" "${P}-oldpitr" \
  postgres "${ARCH[@]}" -c "archive_command=pgbackrest --stanza=recallfarm archive-push %p" >/dev/null
ready "${P}-old"
sqlc "${P}-old" "CREATE TABLE farms (id serial PRIMARY KEY, name text); INSERT INTO farms (name) VALUES ('avant bascule');
  CREATE FUNCTION rf_probe_definer() RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS 'SELECT count(*)::int FROM farms';
  ALTER TABLE farms OWNER TO rf_owner; ALTER SEQUENCE farms_id_seq OWNER TO rf_owner; ALTER FUNCTION rf_probe_definer() OWNER TO rf_owner;
  GRANT SELECT, INSERT ON farms TO rf_app; GRANT USAGE ON SEQUENCE farms_id_seq TO rf_app" >/dev/null
docker exec -u postgres "${P}-old" pgbackrest --stanza=recallfarm stanza-create >/dev/null
docker exec -u postgres "${P}-old" pgbackrest --stanza=recallfarm check >/dev/null
docker exec -u postgres "${P}-old" pgbackrest --stanza=recallfarm --type=full backup >/dev/null
sleep 2
T0="$(sqlc "${P}-old" "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US')||'+00'")"
sleep 2
sqlc "${P}-old" "INSERT INTO farms (name) VALUES ('apres T0, sur Debian 11')" >/dev/null
sqlc "${P}-old" "SELECT pg_switch_wal()" >/dev/null
for _ in $(seq 1 30); do
  [ "$(sqlc "${P}-old" "SELECT (last_archived_wal >= pg_walfile_name(pg_current_wal_lsn() - 1))::int FROM pg_stat_archiver")" = 1 ] && break; sleep 2
done
docker exec -u postgres "${P}-old" pg_dump -Fc -U $SU -d $DB -f /tmp/db.dump
docker cp "${P}-old:/tmp/db.dump" "$(hostpath "$T")/db.dump"
[ "$(docker exec "${P}-old" cat /var/lib/postgresql/data/PG_GLIBC)" = 2.31 ] || ko "marqueur PG_GLIBC de l'ancien cluster"
log "   ancien cluster : $(sqlc "${P}-old" "show server_version") glibc $(docker exec "${P}-old" sh -c 'ldd --version | head -1 | grep -o "[0-9.]*$"'), T0=$T0, dump pris"
docker rm -f "${P}-old" >/dev/null

log "2. NOUVEAU cluster (Debian 12), volume NEUF : roles par l'init, restauration du dump comme DEPLOIEMENT 6.4 (superutilisateur, --no-owner)"
docker volume create "${P}-v2" >/dev/null
docker run -d --name "${P}-new" "${ENVS[@]}" "${PGB[@]}" -v "$INIT:/docker-entrypoint-initdb.d:ro" -v "${P}-v2:/var/lib/postgresql/data" -v "${P}-repo:/repo" "$NEW" \
  postgres "${ARCH[@]}" -c "archive_command=pgbackrest --stanza=recallfarm archive-push %p" >/dev/null
ready "${P}-new"
[ "$(health "${P}-new")" = healthy ] || ko "un cluster neuf doit etre healthy"
[ "$(docker exec "${P}-new" cat /var/lib/postgresql/data/PG_GLIBC)" = "$(docker exec "${P}-new" sh -c 'ldd --version | head -1 | grep -o "[0-9.]*$"')" ] || ko "marqueur PG_GLIBC d'un cluster neuf"
docker cp "$(hostpath "$T")/db.dump" "${P}-new:/tmp/db.dump"
docker exec "${P}-new" pg_restore -U $SU -d $DB --no-owner --single-transaction --exit-on-error /tmp/db.dump
NOWN=$(sqlc "${P}-new" "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','S') AND pg_get_userbyid(c.relowner)='$SU' AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')")
SDEF=$(sqlc "${P}-new" "SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prosecdef AND pg_get_userbyid(p.proowner)='$SU' AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')")
{ [ "$NOWN" -gt 0 ] && [ "$SDEF" -gt 0 ]; } || ko "le test doit d'abord constater le probleme (objets du superutilisateur : $NOWN tables/sequences, $SDEF SECURITY DEFINER)"
log "   AVANT 02-roles.sh : $NOWN table(s)/sequence(s) et $SDEF fonction(s) SECURITY DEFINER appartiennent au superutilisateur (le probleme de M2)"
docker exec "${P}-new" sh /docker-entrypoint-initdb.d/02-roles.sh >/dev/null
NOWN=$(sqlc "${P}-new" "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','S') AND pg_get_userbyid(c.relowner)<>'rf_owner' AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')")
SDEF=$(sqlc "${P}-new" "SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND pg_get_userbyid(p.proowner)<>'rf_owner' AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')")
SDEFSU=$(sqlc "${P}-new" "SELECT count(*) FROM pg_proc p WHERE p.prosecdef AND p.pronamespace = 'public'::regnamespace AND p.proowner IN (SELECT oid FROM pg_roles WHERE rolsuper) AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')")
{ [ "$NOWN" = 0 ] && [ "$SDEF" = 0 ] && [ "$SDEFSU" = 0 ]; } || ko "apres 02-roles.sh : $NOWN objets et $SDEF fonctions pas a rf_owner, $SDEFSU SECURITY DEFINER au superutilisateur"
log "   APRES 02-roles.sh : relowner et proowner = rf_owner partout, aucune fonction SECURITY DEFINER au superutilisateur"
docker exec -e PGPASSWORD="$APPPW" "${P}-new" psql -X -h 127.0.0.1 -U rf_app -d $DB -At -c "INSERT INTO farms (name) VALUES ('ecrit par rf_app')" >/dev/null || ko "rf_app ne peut plus ecrire (droits perdus par la restauration)"
log "   rf_app ecrit dans la base restauree (GRANT conserves)"

log "3. PITR du nouveau cluster : l'ancienne stanza est refusee, la nouvelle fonctionne"
if docker exec -u postgres "${P}-new" pgbackrest --stanza=recallfarm stanza-create >"$T/sc.out" 2>&1; then ko "stanza-create sous l'ancien nom aurait du echouer (system-id different)"; fi
grep -qiE "does not match|stanza-upgrade" "$T/sc.out" || { cat "$T/sc.out" >&2; ko "refus attendu pour system-id different"; }
log "   stanza-create recallfarm sur le nouveau cluster : REFUSE ($(grep -iE 'ERROR' "$T/sc.out" | head -1 | cut -c1-150))"
docker rm -f "${P}-new" >/dev/null
docker run -d --name "${P}-new" "${ENVS[@]}" "${PGB[@]}" -v "$INIT:/docker-entrypoint-initdb.d:ro" -v "${P}-v2:/var/lib/postgresql/data" -v "${P}-repo:/repo" "$NEW" \
  postgres "${ARCH[@]}" -c "archive_command=pgbackrest --stanza=recallfarm-deb12 archive-push %p" >/dev/null
ready "${P}-new"
docker exec -u postgres "${P}-new" pgbackrest --stanza=recallfarm-deb12 stanza-create >/dev/null
sqlc "${P}-new" "SELECT pg_switch_wal()" >/dev/null
docker exec -u postgres "${P}-new" pgbackrest --stanza=recallfarm-deb12 check >/dev/null || ko "check de la nouvelle stanza"
docker exec -u postgres "${P}-new" pgbackrest --stanza=recallfarm-deb12 --type=full backup >/dev/null || ko "sauvegarde complete de la nouvelle stanza"
INFO="$(docker exec -u postgres "${P}-new" pgbackrest info --output=json)"
echo "$INFO" | jqc -e '[.[].name] | sort == ["recallfarm","recallfarm-deb12"]' >/dev/null || ko "info : les deux stanzas attendues ($INFO)"
echo "$INFO" | jqc -e '.[] | select(.name=="recallfarm") | (.backup | length) >= 1' >/dev/null || ko "ancienne stanza illisible par la nouvelle version"
log "   nouvelle stanza recallfarm-deb12 : check OK, sauvegarde complete OK ; ancienne lisible : $(echo "$INFO" | jqc -c '[.[] | {name, status: .status.message, backups: (.backup|length)}]')"

log "4. PITR anterieur a la bascule, avec la NOUVELLE image, depuis le depot ecrit par l'ANCIENNE (T0=$T0)"
docker volume create "${P}-v3" >/dev/null
docker run --rm -u root -v "${P}-v3:/var/lib/postgresql/data" alpine chown 999:999 /var/lib/postgresql/data
docker run --rm -u postgres "${PGB[@]}" -v "${P}-v3:/var/lib/postgresql/data" -v "${P}-repo:/repo" --entrypoint pgbackrest "$NEW" --stanza=recallfarm \
  --type=time "--target=$T0" --target-action=promote restore || ko "restauration PITR de l'ancienne stanza"
docker run -d --name "${P}-refus" "${ENVS[@]}" "${PGB[@]}" -v "${P}-v3:/var/lib/postgresql/data" -v "${P}-repo:/repo" "$NEW" postgres >/dev/null
for _ in $(seq 1 30); do docker logs "${P}-refus" 2>&1 | grep -q "REFUS de demarrer" && break; sleep 1; done
docker logs "${P}-refus" 2>&1 | grep -q "REFUS de demarrer" || ko "CM1 : le volume restaure depuis Debian 11 doit etre refuse sans RF_COLLATION_MIGRATION"
docker rm -f "${P}-refus" >/dev/null
log "   CM1 : volume restaure depuis Debian 11 : rf-entrypoint REFUS de demarrer (marqueur PG_GLIBC 2.31)"
docker run -d --name "${P}-rest" "${ENVS[@]}" "${PGB[@]}" -e RF_COLLATION_MIGRATION=1 -v "${P}-v3:/var/lib/postgresql/data" -v "${P}-repo:/repo" "$NEW" \
  postgres "${ARCH[@]}" -c "archive_command=pgbackrest --stanza=recallfarm archive-push %p" >/dev/null
ready "${P}-rest"
for _ in $(seq 1 60); do [ "$(sqlc "${P}-rest" "SELECT pg_is_in_recovery()")" = f ] && break; sleep 2; done
ROWS="$(sqlc "${P}-rest" "SELECT string_agg(name, ' | ' ORDER BY id) FROM farms")"
[ "$ROWS" = "avant bascule" ] || ko "PITR a T0 : attendu 'avant bascule', recu '$ROWS'"
log "   restaure a T0 par $(docker exec "${P}-rest" pgbackrest version) : '$ROWS' (la ligne posterieure a T0 est absente)"
ST="$(health "${P}-rest")"
[ "$ST" = unhealthy ] || ko "un volume restaure depuis Debian 11 doit etre unhealthy (collation 2.31 -> 2.36), recu $ST"
log "   B1 : sonde de sante = $ST ($(docker exec "${P}-rest" rf-healthcheck 2>&1 | head -1))"
for d in $DB postgres template1; do
  sqlc "${P}-rest" "REINDEX DATABASE \"$d\"" "$d" >/dev/null || ko "REINDEX DATABASE $d"
  sqlc "${P}-rest" "ALTER DATABASE \"$d\" REFRESH COLLATION VERSION" "$d" >/dev/null || ko "REFRESH COLLATION VERSION $d"
done
sqlc "${P}-rest" "SELECT datname, datcollversion, pg_database_collation_actual_version(oid) FROM pg_database WHERE datallowconn" postgres | sed 's/^/[test-path-a]   /'
[ "$(sqlc "${P}-rest" "SELECT count(*) FROM pg_database WHERE datallowconn AND datcollversion IS DISTINCT FROM pg_database_collation_actual_version(oid)" postgres)" = 0 ] || ko "REFRESH : une base a encore une collation perimee"
[ "$(health "${P}-rest")" = healthy ] || ko "apres REINDEX + REFRESH la sonde doit etre healthy"
docker exec -u postgres "${P}-rest" rf-mark-glibc >/dev/null || ko "rf-mark-glibc"
log "   apres REINDEX + REFRESH COLLATION VERSION (recallfarm, postgres, template1) : healthy"
docker exec -u postgres "${P}-rest" pgbackrest --stanza=recallfarm check >/dev/null || ko "check de l'ancienne stanza avec la nouvelle version"
docker exec -u postgres "${P}-rest" pgbackrest --stanza=recallfarm --type=incr backup >/dev/null || ko "sauvegarde incrementale (nouvelle version sur depot ancien)"
log "   M8e : check + sauvegarde incrementale de l'ancienne stanza par la nouvelle version : OK ; $(docker exec -u postgres "${P}-rest" pgbackrest --stanza=recallfarm info --output=json | jqc -c '[.[0].backup[] | .type]')"

log "5. CM4 : RETOUR avant le point de non-retour : ancienne image et ancienne stanza sur l'ANCIEN volume, intact"
docker rm -f "${P}-new" "${P}-rest" >/dev/null 2>&1 || true
docker run -d --name "${P}-back" "${ENVS[@]}" "${PGB[@]}" -v "${P}-v1:/var/lib/postgresql/data" -v "${P}-repo:/repo" "${P}-oldpitr" \
  postgres "${ARCH[@]}" -c "archive_command=pgbackrest --stanza=recallfarm archive-push %p" >/dev/null
ready "${P}-back"
BACK="$(sqlc "${P}-back" "SELECT string_agg(name, ' | ' ORDER BY id) FROM farms")"
[ "$BACK" = "avant bascule | apres T0, sur Debian 11" ] || ko "retour : l'ancien volume devrait etre intact, recu '$BACK'"
docker exec -u postgres "${P}-back" pgbackrest --stanza=recallfarm check >/dev/null || ko "retour : check de l'ancienne stanza avec l'ancienne image"
log "   ancien volume rouvert par l'ancienne image : '$BACK' ; archivage de l'ancienne stanza OK (les ecritures faites sur le nouveau volume apres le point de non-retour seraient perdues : DEPLOIEMENT 6.5)"
if sed -n '/Plan de retour/,/Preuves rejouables/p' "$ROOT/docs/DEPLOIEMENT.md" | grep -qi "condensat"; then ko "la variante 'condensat seul' ne doit plus figurer dans le plan de retour"; fi
log "OK : chemin A (roles rejoues apres restauration, nouvelle stanza, ancienne stanza lisible et restaurable, sonde de collation)"
