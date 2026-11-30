#!/usr/bin/env bash
# Prouve la montee de version de l'image PostgreSQL/PostGIS (ADR-012, Q-OBS-05), un seul conteneur lourd a la fois :
#   A. un dump chiffre fait sur l'ANCIENNE image est restaure et verifie sur la NOUVELLE (ephemeral-pg.sh verify)
#   B. montee EN PLACE : le meme volume de donnees est ouvert par la nouvelle image, puis
#      ALTER EXTENSION postgis UPDATE, controle de version de glibc et de collation, requete spatiale
#   usage : bash infra/scripts/test-image-upgrade.sh [ANCIENNE_IMAGE] [NOUVELLE_IMAGE]
# Defauts : ancienne production (postgis 16-3.5, Debian 11, condensat) -> image de production Debian 12 (infra/postgres/Dockerfile).
set -euo pipefail
export MSYS_NO_PATHCONV=1
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$ROOT"
hostpath() { (cd "$1" && (pwd -W 2>/dev/null || pwd)); }
OLD="${1:-postgis/postgis:16-3.5@sha256:94146ac37bc61e2322f88016056c5920729cb8c64c8542ed590af8fc2abdac07}"
. "$ROOT/infra/scripts/pg-image.sh"; NEW="${2:-$(rf_pg_image)}"
T="$(mktemp -d)"; mkdir -p "$T/bk"; (umask 077; head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$T/pass")
VOL="rf-upgrade-vol-$$"; C="rf-upgrade-$$"
cleanup() { docker rm -f "$C" >/dev/null 2>&1 || true; docker volume rm "$VOL" >/dev/null 2>&1 || true; rm -rf "$T"; }
trap cleanup EXIT
log() { echo "[test-upgrade] $*"; }
ko() { echo "[test-upgrade] ECHEC : $*" >&2; exit 1; }
start() { # $1 image
  docker rm -f "$C" >/dev/null 2>&1 || true
  docker run -d --name "$C" -e POSTGRES_PASSWORD=x -e POSTGRES_USER=recallfarm -e POSTGRES_HOST_AUTH_METHOD=trust -e RF_OWNER_PASSWORD=upg-owner -e RF_APP_PASSWORD=upg-app --memory 768m \
    -v "$VOL:/var/lib/postgresql/data" -v "$(hostpath "$ROOT/infra/scripts"):/scripts:ro" -v "$(hostpath "$ROOT/infra/postgres/init"):/docker-entrypoint-initdb.d:ro" -v "$(hostpath "$T/bk"):/backups" \
    -v "$(hostpath "$T"):/run/p:ro" "$1" >/dev/null
  for _ in $(seq 1 60); do docker exec "$C" pg_isready -h 127.0.0.1 -U recallfarm >/dev/null 2>&1 && return 0; sleep 1; done
  ko "demarrage de $1"
}
sql() { docker exec "$C" psql -U recallfarm -d recallfarm -At -v ON_ERROR_STOP=1 -c "$1"; }
info() { echo "$(docker exec "$C" postgres --version) | $(docker exec "$C" sh -c 'ldd --version | head -1') | postgis ext $(sql "SELECT extversion FROM pg_extension WHERE extname='postgis'")"; }

log "ancienne image : $OLD ; nouvelle image : $NEW"
start "$OLD"
sql "CREATE EXTENSION IF NOT EXISTS postgis" >/dev/null
sql "CREATE TABLE typeorm_migrations (id serial PRIMARY KEY, timestamp bigint, name varchar); INSERT INTO typeorm_migrations (timestamp,name) VALUES (1,'Init'),(2,'Second'),(3,'Third')" >/dev/null
sql "CREATE TABLE farms (id serial PRIMARY KEY, name text COLLATE \"fr-x-icu\", location geography(Point,4326)); CREATE INDEX farms_name_idx ON farms(name); CREATE INDEX farms_geo_idx ON farms USING gist(location)" >/dev/null 2>&1 \
  || sql "CREATE TABLE farms (id serial PRIMARY KEY, name text, location geography(Point,4326)); CREATE INDEX farms_name_idx ON farms(name); CREATE INDEX farms_geo_idx ON farms USING gist(location)" >/dev/null
sql "INSERT INTO farms (name, location) SELECT 'Ferme ' || g || chr(233), ST_SetSRID(ST_MakePoint(9.7 + g/100.0, 4.05), 4326)::geography FROM generate_series(1,200) g" >/dev/null
log "AVANT : $(info)"
log "lignes : farms=$(sql 'SELECT count(*) FROM farms'), distance Ferme 1 -> 2 = $(sql "SELECT round(ST_Distance((SELECT location FROM farms WHERE id=1),(SELECT location FROM farms WHERE id=2)))") m"
ORDER_OLD=$(sql "SELECT md5(string_agg(name, ',' ORDER BY name)) FROM farms")
RANGE_OLD=$(sql "SELECT count(*) FROM farms WHERE name > 'Ferme 5' AND name < 'Ferme 6'")
EXT_OLD=$(sql "SELECT string_agg(extname, ',' ORDER BY extname) FROM pg_extension")
DIST_OLD=$(sql "SELECT round(ST_Distance((SELECT location FROM farms WHERE id=1),(SELECT location FROM farms WHERE id=2)))")

log "A. dump chiffre fait sur l'ancienne image"
docker exec -e PGUSER=recallfarm -e PGHOST=127.0.0.1 -e PGDATABASE=recallfarm -e BACKUP_DIR=/backups -e BACKUP_PASSPHRASE_FILE=/run/p/pass "$C" sh /scripts/backup.sh
F=$(ls "$T/bk"/*.bundle.enc)
docker rm -f "$C" >/dev/null   # un seul conteneur lourd a la fois
log "A. restauration verifiee sur la NOUVELLE image"
RESTORE_PG_IMAGE="$NEW" MIN_MIGRATIONS=3 BACKUP_PASSPHRASE_FILE="$T/pass" bash "$ROOT/infra/scripts/ephemeral-pg.sh" verify "$F" || ko "restauration sur la nouvelle image"

log "B. montee en place : meme volume, nouvelle image"
start "$NEW"
log "APRES ouverture : $(info)"
sql "SELECT extversion FROM pg_extension WHERE extname='postgis'" | grep -q . || ko "extension absente"
# NE PAS lancer update-postgis.sh de l'image : on met a jour explicitement CHAQUE extension installee (ALTER EXTENSION ... UPDATE).
for ext in $(sql "SELECT extname FROM pg_extension WHERE extname <> 'plpgsql' ORDER BY extname"); do
  sql "ALTER EXTENSION \"$ext\" UPDATE" >/dev/null || ko "ALTER EXTENSION $ext UPDATE"
done
BADEXT=$(sql "SELECT string_agg(e.extname || ' ' || e.extversion || ' <> ' || a.default_version, ', ') FROM pg_extension e JOIN pg_available_extensions a ON a.name = e.extname WHERE e.extversion <> a.default_version")
[ -z "$BADEXT" ] || ko "extensions pas a la version par defaut apres mise a jour : $BADEXT"
[ "$(sql "SELECT string_agg(extname, ',' ORDER BY extname) FROM pg_extension")" = "$EXT_OLD" ] || ko "liste d'extensions differente"
log "extversion = default_version pour toutes les extensions : $(sql "SELECT string_agg(extname || ' ' || extversion, ', ' ORDER BY extname) FROM pg_extension")"
log "APRES ALTER EXTENSION postgis UPDATE : $(info)"
log "collation : $(sql "SELECT datname || ' ' || coalesce(datcollversion,'-') || ' -> ' || coalesce(pg_database_collation_actual_version(oid),'-') FROM pg_database WHERE datname='recallfarm'")"
OLDGLIBC=$(docker run --rm --entrypoint sh "$OLD" -c 'ldd --version | head -1 | grep -o "[0-9.]*$"'); NEWGLIBC=$(docker exec "$C" sh -c 'ldd --version | head -1 | grep -o "[0-9.]*$"')
if [ "$OLDGLIBC" != "$NEWGLIBC" ]; then
  log "glibc $OLDGLIBC -> $NEWGLIBC : REINDEX DATABASE obligatoire"
  # Controle AVANT reindexation (informatif : un index trie avec l'ancienne glibc peut etre faux sans que rien ne le signale) :
  AM=$(docker exec -e PGUSER=recallfarm "$C" pg_amcheck -d recallfarm --install-missing --heapallindexed 2>&1 | grep -c -iE "^(btree|heap) index|ERROR|corrupt" || true)
  log "pg_amcheck avant REINDEX : $AM anomalie(s) signalee(s) (0 = les donnees de ce test ne depassent pas les cas ou la glibc change l'ordre)"
  sql "REINDEX DATABASE recallfarm" >/dev/null; sql "ALTER DATABASE recallfarm REFRESH COLLATION VERSION" >/dev/null
  # Collations ICU explicites (cas general ; RecallFarm n'en declare pas) : rafraichir la version APRES le REINDEX.
  sql "SELECT format('ALTER COLLATION %s REFRESH VERSION', oid::regcollation) FROM pg_collation WHERE collprovider = 'i' AND collversion IS DISTINCT FROM pg_collation_actual_version(oid)" | while read -r q; do [ -z "$q" ] || sql "$q" >/dev/null 2>&1; done
  docker exec -e PGUSER=recallfarm "$C" pg_amcheck -d recallfarm --heapallindexed >/dev/null 2>&1 || ko "pg_amcheck en echec APRES REINDEX"
  log "pg_amcheck apres REINDEX : propre ; collation : $(sql "SELECT coalesce(datcollversion,'-') || ' = ' || coalesce(pg_database_collation_actual_version(oid),'-') FROM pg_database WHERE datname='recallfarm'")"
else
  log "glibc inchangee ($NEWGLIBC) : pas de REINDEX necessaire"
fi
[ "$(sql 'SELECT count(*) FROM farms')" = 200 ] || ko "lignes perdues"
[ "$(sql "SELECT round(ST_Distance((SELECT location FROM farms WHERE id=1),(SELECT location FROM farms WHERE id=2)))")" = "$DIST_OLD" ] || ko "distance differente apres montee"
[ "$(sql "SELECT count(*) FROM farms WHERE name > 'Ferme 5' AND name < 'Ferme 6'")" = "$RANGE_OLD" ] || ko "compte de la plage de noms different apres montee"
[ "$(sql "SELECT md5(string_agg(name, ',' ORDER BY name)) FROM farms")" = "$ORDER_OLD" ] || ko "ordre des noms different apres montee (collation ?)"
log "OK : dump $OLD restaure et verifie sur $NEW ; volume $OLD ouvert par $NEW, PostGIS mis a jour, donnees et requetes spatiales identiques"
