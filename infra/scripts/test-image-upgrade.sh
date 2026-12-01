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
. "$ROOT/infra/scripts/pg-image.sh"; NEW="${2:-$(rf_pg_image)}" || exit 1
T="$(mktemp -d)"; mkdir -p "$T/bk"; (umask 077; head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$T/pass")
VOL="rf-upgrade-vol-$$"; C="rf-upgrade-$$"
cleanup() { docker rm -f "$C" >/dev/null 2>&1 || true; docker volume rm "$VOL" >/dev/null 2>&1 || true; rm -rf "$T"; }
trap cleanup EXIT
log() { echo "[test-upgrade] $*"; }
ko() { echo "[test-upgrade] ECHEC : $*" >&2; exit 1; }
start() { # $1 image, $2... options docker supplementaires
  docker rm -f "$C" >/dev/null 2>&1 || true
  local img="$1"; shift
  docker run -d --name "$C" "$@" -e POSTGRES_PASSWORD=x -e POSTGRES_USER=recallfarm -e POSTGRES_HOST_AUTH_METHOD=trust -e RF_OWNER_PASSWORD=upg-owner -e RF_APP_PASSWORD=upg-app --memory 768m \
    -v "$VOL:/var/lib/postgresql/data" -v "$(hostpath "$ROOT/infra/scripts"):/scripts:ro" -v "$(hostpath "$ROOT/infra/postgres/init"):/docker-entrypoint-initdb.d:ro" -v "$(hostpath "$T/bk"):/backups" \
    -v "$(hostpath "$T"):/run/p:ro" "$img" >/dev/null
  for _ in $(seq 1 60); do docker exec "$C" pg_isready -h 127.0.0.1 -U recallfarm >/dev/null 2>&1 && return 0; sleep 1; done
  ko "demarrage de $img"
}
# Locale suedoise generee dans le conteneur (le test, pas la production : RecallFarm ne declare aucune collation libc explicite).
# Mesure : sv_SE ordonne autrement sous glibc 2.31 et 2.36 (ex. 'W1' < 'v2' sous 2.31, l'inverse sous 2.36) ; en_US, fr_FR, cs_CZ, tr_TR, da_DK,
# pl_PL, hu_HU et et_EE donnent le MEME ordre sur 1,7 million de chaines : sans cette locale, aucun index libc ne peut etre rendu faux.
ensure_sv() { docker exec -u root "$C" localedef -i sv_SE -f UTF-8 sv_SE.UTF-8; docker restart "$C" >/dev/null
  for _ in $(seq 1 60); do docker exec "$C" pg_isready -h 127.0.0.1 -U recallfarm >/dev/null 2>&1 && return 0; sleep 1; done; ko "redemarrage"; }
amcheck_sv() { local rc=0; docker exec "$C" pg_amcheck -U recallfarm -d recallfarm --install-missing --heapallindexed -i rf_sv_idx 2>&1 || rc=$?
  docker exec "$C" psql -U recallfarm -d recallfarm -At -c "DROP EXTENSION IF EXISTS amcheck" >/dev/null 2>&1   # --install-missing l'installe : ne pas la laisser
  return $rc; }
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
OLDGLIBC=$(docker exec "$C" sh -c 'ldd --version | head -1 | grep -o "[0-9.]*$"')
[ "$(sql "SELECT datcollversion FROM pg_database WHERE datname='recallfarm'")" = "$OLDGLIBC" ] || ko "datcollversion de l'ancien volume devrait etre $OLDGLIBC"
log "M8 : ancien volume, datcollversion = $OLDGLIBC (assertion)"
ensure_sv
sql "CREATE COLLATION rf_sv (provider = libc, locale = 'sv_SE.utf8'); CREATE TABLE sv (s text COLLATE rf_sv NOT NULL);   INSERT INTO sv SELECT chr(a) || chr(b) FROM generate_series(32,126) a, generate_series(32,126) b; CREATE UNIQUE INDEX rf_sv_idx ON sv (s)" >/dev/null
SV_N=$(sql "SELECT count(*) FROM sv"); SV_MD5=$(sql "SELECT md5(string_agg(s, '|' ORDER BY s COLLATE \"C\")) FROM sv")
amcheck_sv >/dev/null || ko "pg_amcheck doit etre propre sur l'ancien volume avant la montee"
log "M8 : index unique libc sv_SE sur $SV_N chaines, pg_amcheck propre sur l'ancienne image"
docker rm -f "$C" >/dev/null   # un seul conteneur lourd a la fois
log "A. restauration verifiee sur la NOUVELLE image"
RESTORE_PG_IMAGE="$NEW" MIN_MIGRATIONS=3 BACKUP_PASSPHRASE_FILE="$T/pass" bash "$ROOT/infra/scripts/ephemeral-pg.sh" verify "$F" || ko "restauration sur la nouvelle image"

log "B. montee en place : meme volume, nouvelle image"
# CM1 : sans migration autorisee, l'image REFUSE de demarrer sur ce volume Debian 11
docker rm -f "$C" >/dev/null 2>&1 || true
docker run -d --name "$C" -e POSTGRES_PASSWORD=x -e POSTGRES_USER=recallfarm -e POSTGRES_HOST_AUTH_METHOD=trust -v "$VOL:/var/lib/postgresql/data" "$NEW" >/dev/null
for _ in $(seq 1 30); do docker logs "$C" 2>&1 | grep -q "REFUS de demarrer" && break; sleep 1; done
docker logs "$C" 2>&1 | grep -q "REFUS de demarrer" || ko "CM1 : rf-entrypoint devrait refuser de demarrer sur le volume Debian 11"
log "CM1 : sans RF_COLLATION_MIGRATION, la nouvelle image REFUSE de demarrer sur le volume Debian 11 (assertion)"
start "$NEW" -e RF_COLLATION_MIGRATION=1
ensure_sv
NEWGLIBC=$(docker exec "$C" sh -c 'ldd --version | head -1 | grep -o "[0-9.]*$"')
[ "$OLDGLIBC" != "$NEWGLIBC" ] || ko "glibc identique ($NEWGLIBC) : ce test suppose un changement de glibc"
DBV="$(sql "SELECT datcollversion || ' ' || pg_database_collation_actual_version(oid) FROM pg_database WHERE datname='recallfarm'")"
[ "$DBV" = "$OLDGLIBC $NEWGLIBC" ] || ko "apres ouverture : datcollversion/actuelle attendues '$OLDGLIBC $NEWGLIBC', recu '$DBV'"
log "M8 : apres ouverture par la nouvelle image : datcollversion $OLDGLIBC, version reelle $NEWGLIBC (assertions)"
docker exec "$C" rf-healthcheck >/dev/null 2>&1 && ko "B1 : la sonde de sante devrait etre en echec (collation perimee)"
log "B1 : rf-healthcheck en echec sur le volume ouvert en place (attendu)"
if AM_OUT=$(amcheck_sv); then ko "M8 : pg_amcheck devrait detecter l'index sv_SE devenu faux apres glibc $OLDGLIBC -> $NEWGLIBC"; fi
log "M8 : pg_amcheck DETECTE l'index perime ($(echo "$AM_OUT" | grep -ciE 'order|violat|ERROR') ligne(s) d'erreur ; ex. : $(echo "$AM_OUT" | grep -iE 'ERROR|order' | head -1 | cut -c1-150))"
MISS=$(sql "SET enable_seqscan=off; SET enable_hashjoin=off; SET enable_mergejoin=off; SET enable_bitmapscan=off; SELECT count(*) FROM sv a WHERE NOT EXISTS (SELECT 1 FROM sv b WHERE b.s = a.s)" | tail -1)
[ "$MISS" -gt 0 ] || ko "M8 : l'index perime devrait faire manquer des lignes (MISS=$MISS)"
log "M8 : lignes introuvables par l'index (recherche par egalite, sans erreur) AVANT REINDEX : $MISS sur $SV_N (assertion > 0)"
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
log "glibc $OLDGLIBC -> $NEWGLIBC : REINDEX DATABASE obligatoire"
sql "REINDEX DATABASE recallfarm" >/dev/null
for d in recallfarm postgres template1; do
  docker exec "$C" psql -U recallfarm -d "$d" -At -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$d\" REFRESH COLLATION VERSION" >/dev/null || ko "REFRESH COLLATION VERSION $d"
done
# Collations explicites (libc ou ICU ; RecallFarm n'en declare aucune) : rafraichir la version APRES le REINDEX.
# (un seul bloc SQL : initdb importe ~800 collations ICU, une commande par collation serait tres lente)
sql "DO \$\$ DECLARE r record; BEGIN FOR r IN SELECT oid::regcollation AS c FROM pg_collation WHERE collprovider IN ('i','c') AND collversion IS NOT NULL AND collversion IS DISTINCT FROM pg_collation_actual_version(oid) LOOP EXECUTE format('ALTER COLLATION %s REFRESH VERSION', r.c); END LOOP; END \$\$" >/dev/null || ko "ALTER COLLATION ... REFRESH VERSION"
amcheck_sv >/dev/null || ko "pg_amcheck en echec APRES REINDEX"
sql "DROP EXTENSION IF EXISTS amcheck" >/dev/null   # installee par pg_amcheck --install-missing : ne pas la laisser
DBV="$(sql "SELECT datcollversion || ' ' || pg_database_collation_actual_version(oid) FROM pg_database WHERE datname='recallfarm'")"
[ "$DBV" = "$NEWGLIBC $NEWGLIBC" ] || ko "apres correction : datcollversion devrait valoir la version reelle ($DBV)"
[ "$(sql "SELECT count(*) FROM pg_collation WHERE collversion IS DISTINCT FROM pg_collation_actual_version(oid) AND collversion IS NOT NULL")" = 0 ] || ko "collation explicite encore perimee"
[ "$(sql "SELECT count(*) FROM pg_index WHERE NOT indisvalid")" = 0 ] || ko "index invalide apres REINDEX"
MISS=$(sql "SET enable_seqscan=off; SET enable_hashjoin=off; SET enable_mergejoin=off; SET enable_bitmapscan=off; SELECT count(*) FROM sv a WHERE NOT EXISTS (SELECT 1 FROM sv b WHERE b.s = a.s)" | tail -1)
[ "$MISS" = 0 ] || ko "lignes introuvables par l'index apres REINDEX : $MISS"
[ "$(sql "SELECT md5(string_agg(s, '|' ORDER BY s COLLATE \"C\")) FROM sv")" = "$SV_MD5" ] || ko "donnees de sv alterees"
docker exec "$C" rf-healthcheck >/dev/null 2>&1 || ko "B1 : la sonde de sante devrait etre OK apres correction"
docker exec -u postgres "$C" rf-mark-glibc >/dev/null || ko "rf-mark-glibc"
docker rm -f "$C" >/dev/null; start "$NEW"   # retour SANS drapeau : doit demarrer
docker exec "$C" rf-healthcheck >/dev/null 2>&1 || ko "redemarrage sans drapeau apres rf-mark-glibc : sonde en echec"
log "CM1 : apres rf-mark-glibc, redemarrage sans RF_COLLATION_MIGRATION : OK"
log "M8 : apres REINDEX + REFRESH : datcollversion $NEWGLIBC = $NEWGLIBC, indisvalid partout, pg_amcheck propre, 0 ligne introuvable, sonde de sante OK (assertions)"
[ "$(sql 'SELECT count(*) FROM farms')" = 200 ] || ko "lignes perdues"
[ "$(sql "SELECT round(ST_Distance((SELECT location FROM farms WHERE id=1),(SELECT location FROM farms WHERE id=2)))")" = "$DIST_OLD" ] || ko "distance differente apres montee"
[ "$(sql "SELECT count(*) FROM farms WHERE name > 'Ferme 5' AND name < 'Ferme 6'")" = "$RANGE_OLD" ] || ko "compte de la plage de noms different apres montee"
[ "$(sql "SELECT md5(string_agg(name, ',' ORDER BY name)) FROM farms")" = "$ORDER_OLD" ] || ko "ordre des noms different apres montee (collation ?)"
log "OK : dump $OLD restaure et verifie sur $NEW ; volume $OLD ouvert par $NEW, PostGIS mis a jour, donnees et requetes spatiales identiques"
