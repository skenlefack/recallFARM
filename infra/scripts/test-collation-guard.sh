#!/usr/bin/env bash
# Prouve les verrous de collation (revue B1, contre-revue CM1/CM3) : la bascule EN PLACE d'un volume Debian 11 vers l'image Debian 12 ne
# passe pas en silence, quelle que soit la facon de lancer la pile.
#   1. deploy.sh : check-pg-image.sh juge le VOLUME (marqueur PG_GLIBC) et la glibc de la nouvelle image, pas le nom de l'image ni les conteneurs
#      en marche : volume Debian 11, volume sans marqueur, pile arretee, volume vide/absent, PG_DEB12_MIGRATED=1.
#   2. deploy.sh : stop-api-if-pg-changes.sh arrete api et gateway quand l'image postgres change (et pas sinon).
#   3. image : rf-entrypoint REFUSE de demarrer sur un volume d'une autre glibc (avec ou sans marqueur), sauf RF_COLLATION_MIGRATION=1.
#   4. compose reel : avec la migration autorisee, postgres est « unhealthy » et migrate NE DEMARRE PAS ; apres REINDEX + REFRESH + rf-mark-glibc,
#      retour sans drapeau : healthy, migrate demarre. Un volume neuf est healthy et marque.
#   5. deux projets compose ne partagent pas le volume postgres (CM3).
#   bash infra/scripts/test-collation-guard.sh      (Docker requis ; ~4 min ; tout est supprime a la fin)
set -euo pipefail
export MSYS_NO_PATHCONV=1
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$ROOT"
. "$ROOT/infra/scripts/pg-image.sh"
hostpath() { (cd "$1" && (pwd -W 2>/dev/null || pwd)); }
rnd() { head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
log() { echo "[test-guard] $*"; }
ko() { echo "[test-guard] ECHEC : $*" >&2; exit 1; }
OLD="postgis/postgis:16-3.5@sha256:94146ac37bc61e2322f88016056c5920729cb8c64c8542ed590af8fc2abdac07"
T="$(mktemp -d)"; P=rfguard; D=(true)
cleanup() {
  "${D[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  docker rm -f "$P-seed" >/dev/null 2>&1 || true
  docker volume ls -q --filter "name=^${P}" | xargs -r docker volume rm >/dev/null 2>&1 || true
  docker rmi "recallfarm/api:guardt" "recallfarm/web:guardt" "recallfarm/api:guardfo" "recallfarm/web:guardfo" >/dev/null 2>&1 || true
  rm -rf "$T"
}
trap cleanup EXIT
NEW="$(rf_pg_image)" || exit 1
TAG="${NEW##*:}"
GL="$(docker run --rm --entrypoint sh "$NEW" -c 'ldd --version | head -1 | grep -o "[0-9.]*$"')"

# ---- 1. check-pg-image.sh : volumes reels ---------------------------------------------------------------------------------------
G="$ROOT/infra/deploy/infomaniak/check-pg-image.sh"
mkvol() { docker volume create "$1" >/dev/null; docker run --rm -v "$1:/d" alpine sh -c "$2"; }
guard() { PGDATA_VOLUME="$1" PG_DEB12_MIGRATED="${2:-0}" bash "$G" "$NEW" >"$T/g.out" 2>&1; echo $?; }
mkvol "${P}_g231" 'echo 16 > /d/PG_VERSION; echo 2.31 > /d/PG_GLIBC'
mkvol "${P}_gnomark" 'echo 16 > /d/PG_VERSION'
mkvol "${P}_g236" "echo 16 > /d/PG_VERSION; echo $GL > /d/PG_GLIBC"
mkvol "${P}_gempty" 'true'
[ "$(guard ${P}_g231)" = 3 ] && grep -q REFUS "$T/g.out" || { cat "$T/g.out" >&2; ko "volume glibc 2.31 : REFUS (code 3) attendu"; }
[ "$(guard ${P}_gnomark)" = 3 ] || { cat "$T/g.out" >&2; ko "volume sans marqueur (cree avant le verrou) : REFUS attendu"; }
[ "$(guard ${P}_g231 1)" = 0 ] || ko "PG_DEB12_MIGRATED=1 doit autoriser"
[ "$(guard ${P}_g236)" = 0 ] || ko "volume en glibc $GL doit etre accepte"
[ "$(guard ${P}_gempty)" = 0 ] || ko "volume vide doit etre accepte"
[ "$(guard ${P}_gabsent)" = 0 ] || ko "volume absent (premier deploiement) doit etre accepte"
explicit() { PGDATA_VOLUME="$1" PGDATA_VOLUME_EXPLICIT=1 PG_DEB12_MIGRATED="${2:-0}" bash "$G" "$NEW" >"$T/g.out" 2>&1; echo $?; }
[ "$(explicit ${P}_gabsent)" = 4 ] && grep -q "migration en cours" "$T/g.out" || { cat "$T/g.out" >&2; ko "L1 : PGDATA_VOLUME defini dans le .env mais volume absent : REFUS (code 4)"; }
[ "$(explicit ${P}_gabsent 1)" = 4 ] || ko "L1 : PG_DEB12_MIGRATED=1 ne doit PAS contourner ce refus"
[ "$(explicit ${P}_g236)" = 0 ] || ko "L1 : PGDATA_VOLUME defini et volume present en bonne glibc : accepte"
grep -q "check-pg-image.sh" infra/deploy/infomaniak/deploy.sh || ko "deploy.sh n'appelle pas la garde"
log "1. garde deploy.sh sur le VOLUME (pile arretee, aucun conteneur) : glibc 2.31 REFUSE, sans marqueur REFUSE, PG_DEB12_MIGRATED=1 accepte, glibc $GL / vide / absent acceptes"

# ---- 2. api et gateway arretes avant de recreer postgres (VRAI docker compose, projet jetable SANS pgbackrest ni backup : V1) ---------
docker pull -q alpine >/dev/null; docker pull -q busybox >/dev/null
cat > "$T/stop.yml" <<'YML'
services:
  postgres: { image: alpine, command: ["sleep", "300"] }
  api: { image: alpine, command: ["sleep", "300"] }
  gateway: { image: alpine, command: ["sleep", "300"] }
YML
SC="docker compose -p ${P}stop -f $(cygpath -m "$T/stop.yml" 2>/dev/null || echo "$T/stop.yml")"
trap 'cleanup; $SC down -v >/dev/null 2>&1 || true' EXIT
$SC up -d >/dev/null 2>&1
S="$ROOT/infra/deploy/infomaniak/stop-api-if-pg-changes.sh"
run() { PG_PROJECT="${P}stop" COMPOSE="$SC" bash "$S" "$1" 2>&1; echo "rc=$?"; }
running() { docker ps --format '{{.Names}}' | grep -c "^${P}stop-$1-1$" || true; }
OUT="$(run alpine)"
echo "$OUT" | grep -q "rc=0" && [ "$(running api)" = 1 ] && [ "$(running gateway)" = 1 ] || ko "image inchangee : rien ne doit etre arrete : $OUT"
OUT="$(run busybox)"
echo "$OUT" | grep -q "rc=0" || ko "le compose sans pgbackrest/backup/iot-simulator ne doit pas faire echouer l'arret (V1) : $OUT"
[ "$(running api)" = 0 ] && [ "$(running gateway)" = 0 ] && [ "$(running postgres)" = 1 ] || ko "image modifiee : api et gateway doivent etre arretes, postgres intact : $OUT"
grep -q "stop-api-if-pg-changes.sh" infra/deploy/infomaniak/deploy.sh || ko "deploy.sh n'appelle pas stop-api-if-pg-changes.sh"
log "2. vrai compose (sans pgbackrest) : image inchangee => api et gateway restent ; image modifiee => api et gateway arretes (rc=0), postgres intact"
$SC down -v >/dev/null 2>&1

# ---- 2b. deploy.sh --files-only et refus d'une migration en cours (L1), vrai docker, SSH remplace par une execution locale ------------------
docker tag alpine recallfarm/api:guardfo; docker tag alpine recallfarm/web:guardfo
RD="$T/remote"; mkdir -p "$RD"
# deploy.sh est SOURCE (il n'execute rien) ; on redefinit rf_ssh (execution locale, sur un projet compose jetable), rf_build et rf_check_clean.
# Ce test porte sur la garde de collation : les controles prealables P1.4 (2b, test-preflight.sh) sont desactives ici (un volume sans conteneur y est refuse par conception).
dep() { ( source "$ROOT/infra/deploy/infomaniak/deploy.sh"
    rf_ssh() { PG_PROJECT="${P}stop" bash -c "$1"; }; rf_build() { :; }; rf_check_clean() { :; }
    CHECK_EMAIL_DUPLICATES=0 SSH_KEY=x REMOTE_DIR="$RD" TAG=guardfo DOMAIN=exemple.org main "$@" ) >"$T/dep.out" 2>&1; echo $?; }
snap() { docker ps -a --format '{{.Names}} {{.ID}} {{.Status}}' | grep -v "^${P}" | sed 's/ Up .*/ Up/' | sort | md5sum; }
BEFORE="$(snap)"
[ "$(dep --files-only)" = 0 ] || { cat "$T/dep.out" >&2; ko "deploy.sh --files-only doit reussir"; }
[ -f "$RD/docker-compose.yml" ] && [ -d "$RD/infra/postgres" ] || ko "--files-only doit livrer docker-compose.yml et infra/postgres"
[ ! -e "$RD/.env" ] || ko "--files-only ne doit pas creer le .env"
grep -q "aucun service demarre" "$T/dep.out" || ko "message --files-only attendu"
[ "$(snap)" = "$BEFORE" ] || ko "--files-only a modifie des conteneurs"
log "2b. deploy.sh --files-only : images et fichiers livres (docker-compose.yml, infra/postgres), pas de .env, AUCUN conteneur touche"
RC="$(dep --bogus)"
{ [ "$RC" = 2 ] && grep -q "usage : deploy.sh" "$T/dep.out"; } || { cat "$T/dep.out" >&2; ko "N2 : un argument inconnu doit etre refuse (rc=2, usage) : rc=$RC"; }
log "2b'. N2 : deploy.sh --bogus : REFUS (rc=$RC, message d'usage)"
rm -rf "$RD"; mkdir -p "$RD"; echo "PGDATA_VOLUME=${P}_volume_absent" > "$RD/.env"
RC="$(dep)"
{ [ "$RC" != 0 ] && grep -q "migration en cours" "$T/dep.out"; } || { cat "$T/dep.out" >&2; ko "deploy.sh normal doit REFUSER (PGDATA_VOLUME defini, volume absent)"; }
[ ! -e "$RD/docker-compose.yml" ] || ko "un refus ne doit rien envoyer sur le serveur"
[ "$(snap)" = "$BEFORE" ] || ko "le refus a modifie des conteneurs"
log "2c. deploy.sh normal avec PGDATA_VOLUME defini et volume absent : REFUS (rc=$RC), rien envoye, aucun conteneur touche"
# N3 : RF_MIGRATION_IN_PROGRESS=1 dans le .env : deploy.sh normal refuse (meme avec PG_DEB12_MIGRATED=1 et un volume sain), --files-only passe
rm -rf "$RD"; mkdir -p "$RD"; printf 'PGDATA_VOLUME=%s
RF_MIGRATION_IN_PROGRESS=1
' "${P}_g236" > "$RD/.env"
RC="$(PG_DEB12_MIGRATED=1 dep)"
{ [ "$RC" != 0 ] && grep -q "RF_MIGRATION_IN_PROGRESS=1" "$T/dep.out"; } || { cat "$T/dep.out" >&2; ko "N3 : deploy.sh normal doit refuser RF_MIGRATION_IN_PROGRESS=1 (rc=$RC)"; }
[ ! -e "$RD/docker-compose.yml" ] || ko "N3 : un refus ne doit rien envoyer"
[ "$(dep --files-only)" = 0 ] && [ -f "$RD/docker-compose.yml" ] || { cat "$T/dep.out" >&2; ko "N3 : --files-only doit rester possible"; }
[ "$(snap)" = "$BEFORE" ] || ko "N3 : conteneurs modifies"
log "2d. N3 : RF_MIGRATION_IN_PROGRESS=1 : deploy.sh normal REFUSE (meme avec PG_DEB12_MIGRATED=1, volume sain) ; --files-only accepte ; aucun conteneur touche"
rm -rf "$RD"
[ "$(PGDATA_VOLUME=${P}_g236 RF_MIGRATION_IN_PROGRESS=1 PG_DEB12_MIGRATED=1 bash "$G" "$NEW" >/dev/null 2>&1; echo $?)" = 4 ] || ko "N3 : check-pg-image doit refuser (code 4)"

# ---- 3 et 4. image et compose reel -----------------------------------------------------------------------------------------------------
SUPW=$(rnd); OWNW=$(rnd); APPW=$(rnd)
cat > "$T/env" <<EOF
REGISTRY=recallfarm
TAG=guardt
PG_IMAGE_TAG=$TAG
PGDATA_VOLUME=${P}_old
NODE_ENV=production
POSTGRES_USER=recallfarm
POSTGRES_DB=recallfarm
POSTGRES_PASSWORD=$SUPW
RF_OWNER_PASSWORD=$OWNW
RF_APP_PASSWORD=$APPW
REDIS_PASSWORD=$(rnd)
JWT_ACCESS_SECRET=$(rnd)$(rnd)
JWT_REFRESH_SECRET=$(rnd)$(rnd)
PAYMENT_WEBHOOK_SECRET=$(rnd)$(rnd)
METRICS_TOKEN=$(rnd)
OTP_DEV_ECHO=false
SEED_ON_START=false
CORS_ORIGINS=https://exemple.org
EOF
ENVF="$(cygpath -m "$T/env" 2>/dev/null || echo "$T/env")"
D=(docker compose -p $P --env-file "$ENVF" -f docker-compose.yml)
docker pull -q alpine >/dev/null; docker tag alpine "recallfarm/api:guardt"; docker tag alpine "recallfarm/web:guardt"
st() { docker inspect -f '{{.State.Health.Status}}' "$P-postgres-1" 2>/dev/null || echo none; }
waitfor() { for _ in $(seq 1 "${2:-45}"); do [ "$(st)" = "$1" ] && return 0; sleep 2; done; return 1; }

# volume initialise par l'ANCIENNE image (glibc 2.31), init (marqueur PG_GLIBC et roles) comme un serveur recent
docker volume create "${P}_old" >/dev/null
docker run -d --name "$P-seed" -e POSTGRES_USER=recallfarm -e POSTGRES_DB=recallfarm -e POSTGRES_PASSWORD="$SUPW" -e RF_OWNER_PASSWORD="$OWNW" -e RF_APP_PASSWORD="$APPW" \
  -v "$(hostpath "$ROOT/infra/postgres/init"):/docker-entrypoint-initdb.d:ro" -v "${P}_old:/var/lib/postgresql/data" "$OLD" >/dev/null
for _ in $(seq 1 90); do docker exec "$P-seed" pg_isready -q -h 127.0.0.1 -U recallfarm && break; sleep 1; done
docker exec "$P-seed" psql -X -U recallfarm -d recallfarm -At -c "SELECT datcollversion FROM pg_database WHERE datname='recallfarm'" | grep -qx "2.31" || ko "le volume d'origine doit etre en collation 2.31"
docker exec "$P-seed" cat /var/lib/postgresql/data/PG_GLIBC | grep -qx 2.31 || ko "le marqueur PG_GLIBC de l'ancien volume doit valoir 2.31"
docker rm -f "$P-seed" >/dev/null   # arret propre : le volume reste en l'etat Debian 11

# 3a. avec marqueur 2.31 : l'image REFUSE de demarrer (code 78), migrate ne demarre pas
"${D[@]}" up -d --no-build postgres >/dev/null 2>&1 || true
for _ in $(seq 1 30); do docker logs "$P-postgres-1" 2>&1 | grep -q "REFUS de demarrer" && break; sleep 2; done
docker logs "$P-postgres-1" 2>&1 | grep -q "REFUS de demarrer" || ko "rf-entrypoint devrait REFUSER de demarrer sur un volume glibc 2.31"
[ "$(st)" != healthy ] || ko "postgres ne doit pas etre healthy"
if "${D[@]}" up -d --no-build migrate >"$T/up.out" 2>&1; then cat "$T/up.out" >&2; ko "compose a demarre migrate sur un volume Debian 11"; fi
MS="$(docker inspect -f '{{.State.Status}}' "$P-migrate-1" 2>/dev/null || echo absent)"
{ [ "$MS" = created ] || [ "$MS" = absent ]; } || ko "migrate a demarre (etat $MS)"
log "3a. image : volume glibc 2.31 => rf-entrypoint REFUS de demarrer ; compose up migrate refuse ($(grep -iE 'unhealthy|exited|restarting|dependency' "$T/up.out" | head -1 | cut -c1-110)) ; migrate etat $MS"
"${D[@]}" rm -sf postgres >/dev/null 2>&1 || true

# 3b. sans marqueur (volume cree avant le verrou) : meme refus
docker run --rm -v "${P}_old:/d" alpine rm -f /d/PG_GLIBC
"${D[@]}" up -d --no-build postgres >/dev/null 2>&1 || true
for _ in $(seq 1 30); do docker logs "$P-postgres-1" 2>&1 | grep -q "marqueur absent" && break; sleep 2; done
docker logs "$P-postgres-1" 2>&1 | grep -q "marqueur absent" || ko "volume sans marqueur : refus attendu"
"${D[@]}" rm -sf postgres >/dev/null 2>&1 || true
log "3b. image : volume sans marqueur PG_GLIBC => REFUS de demarrer"

# 4. migration volontaire : demarre mais unhealthy, migrate bloque ; correction ; rf-mark-glibc ; retour sans drapeau
echo "RF_COLLATION_MIGRATION=1" >> "$T/env"
"${D[@]}" up -d --no-build postgres >/dev/null 2>&1
for _ in $(seq 1 30); do docker exec "$P-postgres-1" pg_isready -q -h 127.0.0.1 -U recallfarm 2>/dev/null && break; sleep 2; done
if docker exec "$P-postgres-1" rf-healthcheck >/dev/null 2>&1; then ko "rf-healthcheck devrait echouer (collation perimee, migration autorisee)"; fi
[ "$(st)" != healthy ] || ko "postgres ne doit pas etre healthy (migration autorisee mais collation perimee)"
if "${D[@]}" up -d --no-build migrate >"$T/up.out" 2>&1; then cat "$T/up.out" >&2; ko "compose a demarre migrate alors que postgres est unhealthy"; fi
grep -qi unhealthy "$T/up.out" || { cat "$T/up.out" >&2; ko "refus attendu pour cause de postgres unhealthy"; }
log "4a. RF_COLLATION_MIGRATION=1 : postgres demarre mais UNHEALTHY ; migrate refuse (dependency failed to start: ... is unhealthy)"
for d in recallfarm postgres template1; do
  docker exec "$P-postgres-1" psql -X -U recallfarm -d "$d" -At -v ON_ERROR_STOP=1 -c "REINDEX DATABASE \"$d\"" >/dev/null
  docker exec "$P-postgres-1" psql -X -U recallfarm -d "$d" -At -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$d\" REFRESH COLLATION VERSION" >/dev/null 2>"$T/refresh.err" || { cat "$T/refresh.err" >&2; ko "REFRESH COLLATION VERSION $d"; }
done
waitfor healthy 30 || ko "postgres devrait etre healthy apres REINDEX + REFRESH"
docker exec -u postgres "$P-postgres-1" rf-mark-glibc | grep -qx "PG_GLIBC = $GL" || ko "rf-mark-glibc"
sed -i '/^RF_COLLATION_MIGRATION=1$/d' "$T/env"
"${D[@]}" up -d --no-build --force-recreate postgres >/dev/null 2>&1
waitfor healthy 45 || { docker logs "$P-postgres-1" 2>&1 | tail -5 >&2; ko "retour sans drapeau : postgres devrait demarrer et etre healthy"; }
"${D[@]}" up -d --no-build migrate >/dev/null 2>"$T/up2.err" || true
if grep -qi unhealthy "$T/up2.err"; then cat "$T/up2.err" >&2; ko "migrate encore bloque"; fi
grep -q "executable file not found" "$T/up2.err" || { cat "$T/up2.err" >&2; ko "compose aurait du TENTER de demarrer migrate (image factice : erreur d'execution attendue)"; }
log "4b. apres REINDEX + REFRESH (3 bases) + rf-mark-glibc, redemarrage SANS drapeau : healthy ; compose tente de demarrer migrate"
"${D[@]}" down -v --remove-orphans >/dev/null 2>&1

# 4c. volume neuf
sed -i "s/^PGDATA_VOLUME=.*/PGDATA_VOLUME=${P}_new/" "$T/env"
"${D[@]}" up -d --no-build postgres >/dev/null 2>&1
waitfor healthy 60 || ko "un volume neuf doit etre healthy"
[ "$(docker exec "$P-postgres-1" cat /var/lib/postgresql/data/PG_GLIBC)" = "$GL" ] || ko "marqueur PG_GLIBC d'un volume neuf"
"${D[@]}" up -d --no-build --force-recreate postgres >/dev/null 2>&1; waitfor healthy 60 || ko "redemarrage d'un volume neuf"
log "4c. volume neuf : healthy, PG_GLIBC = $GL, redemarrage sans drapeau accepte"
"${D[@]}" down -v --remove-orphans >/dev/null 2>&1

# ---- 5. deux projets ne partagent pas le volume -------------------------------------------------------------------------------------
vname() { env -u PGDATA_VOLUME POSTGRES_PASSWORD=a RF_OWNER_PASSWORD=b RF_APP_PASSWORD=c REDIS_PASSWORD=d docker compose "$@" -f docker-compose.yml config | awk '/^  pgdata:/{f=1} f&&/name:/{print $2; exit}'; }
A="$(vname -p ${P}a)"; B="$(vname -p ${P}b)"; DEF="$(vname)"
{ [ "$A" = "${P}a_pgdata" ] && [ "$B" = "${P}b_pgdata" ] && [ "$A" != "$B" ]; } || ko "les projets ${P}a et ${P}b ne doivent pas partager le volume ($A, $B)"
[ "$DEF" = recallfarm_pgdata ] || ko "defaut inchange attendu : recallfarm_pgdata (recu $DEF)"
log "5. volume par projet : -p ${P}a => $A ; -p ${P}b => $B ; defaut => $DEF (inchange pour l'existant)"
log "OK : verrous de collation (garde deploy.sh sur le volume, arret d'api, rf-entrypoint, sonde de sante, volume par projet)"
