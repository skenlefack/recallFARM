#!/usr/bin/env bash
# Prouve le verrou B1 (revue chore/P0-v8-pg-debian12) : la bascule EN PLACE d'un volume Debian 11 vers l'image Debian 12 ne passe pas en silence.
#   1. deploy.sh : check-pg-image.sh REFUSE tant qu'un postgres RecallFarm tourne sur postgis/postgis:* (sauf PG_DEB12_MIGRATED=1) ;
#   2. compose reel : sur un volume initialise par l'ancienne image, postgres est « unhealthy » (collation perimee) et migrate (donc api)
#      NE DEMARRE PAS ; apres la procedure (REINDEX + REFRESH COLLATION VERSION sur les trois bases) postgres est healthy et migrate est cree.
#   3. un volume neuf (initdb Debian 12) est healthy.
#   bash infra/scripts/test-collation-guard.sh      (Docker requis ; ~3 min ; tout est supprime a la fin)
set -euo pipefail
export MSYS_NO_PATHCONV=1
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$ROOT"
. "$ROOT/infra/scripts/pg-image.sh"
hostpath() { (cd "$1" && (pwd -W 2>/dev/null || pwd)); }
rnd() { head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
log() { echo "[test-guard] $*"; }
ko() { echo "[test-guard] ECHEC : $*" >&2; exit 1; }
OLD="postgis/postgis:16-3.5@sha256:94146ac37bc61e2322f88016056c5920729cb8c64c8542ed590af8fc2abdac07"
T="$(mktemp -d)"; P=rfguard
cleanup() {
  "${D[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  docker rm -f "$P-seed" >/dev/null 2>&1 || true
  docker volume rm "${P}_old" "${P}_new" >/dev/null 2>&1 || true
  docker rmi "recallfarm/api:guardt" "recallfarm/web:guardt" >/dev/null 2>&1 || true
  rm -rf "$T"
}
D=(true)
trap cleanup EXIT

# ---- 1. garde de deploy.sh (docker remplace par une doublure, aucun serveur reel) -------------------------------------------------
mkdir -p "$T/bin"
cat > "$T/bin/docker" <<'STUB'
#!/bin/sh
case "$1" in
  ps) [ -n "${STUB_IMAGES:-}" ] && echo abc123 || true ;;
  inspect) printf '%s\n' "${STUB_IMAGES:-}" ;;
esac
STUB
chmod +x "$T/bin/docker"
G="$ROOT/infra/deploy/infomaniak/check-pg-image.sh"
run_guard() { PATH="$T/bin:$PATH" STUB_IMAGES="$1" PG_DEB12_MIGRATED="${2:-0}" bash "$G" >"$T/g.out" 2>&1; echo $?; }
[ "$(run_guard "$OLD")" = 3 ] || { cat "$T/g.out" >&2; ko "deploy.sh doit REFUSER une image postgis/postgis:* (code 3)"; }
grep -q "REFUS" "$T/g.out" || ko "message de refus absent"
[ "$(run_guard "$OLD" 1)" = 0 ] || ko "PG_DEB12_MIGRATED=1 doit autoriser"
[ "$(run_guard "recallfarm/postgres:16.16-pg3.5.3-r1")" = 0 ] || ko "l'image Debian 12 doit etre acceptee"
[ "$(run_guard "")" = 0 ] || ko "aucun postgres en cours (premier deploiement) doit etre accepte"
grep -q "check-pg-image.sh" infra/deploy/infomaniak/deploy.sh || ko "deploy.sh n'appelle pas la garde"
log "1. check-pg-image.sh : postgis/postgis REFUSE (code 3), PG_DEB12_MIGRATED=1 accepte, image Debian 12 et premier deploiement acceptes ; deploy.sh l'appelle (etape 0/6)"

# ---- 2. compose reel -------------------------------------------------------------------------------------------------------------
NEW="$(rf_pg_image)" || exit 1
TAG="${NEW##*:}"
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
# images api/web factices (alpine) : le test n'a pas besoin de l'API, seulement de l'ordre de demarrage compose
docker pull -q alpine >/dev/null; docker tag alpine "recallfarm/api:guardt"; docker tag alpine "recallfarm/web:guardt"

# volume initialise par l'ANCIENNE image (glibc 2.31), roles compris, comme un serveur existant
docker volume create "${P}_old" >/dev/null
docker run -d --name "$P-seed" -e POSTGRES_USER=recallfarm -e POSTGRES_DB=recallfarm -e POSTGRES_PASSWORD="$SUPW" -e RF_OWNER_PASSWORD="$OWNW" -e RF_APP_PASSWORD="$APPW" \
  -v "$(hostpath "$ROOT/infra/postgres/init"):/docker-entrypoint-initdb.d:ro" -v "${P}_old:/var/lib/postgresql/data" "$OLD" >/dev/null
for _ in $(seq 1 90); do docker exec "$P-seed" pg_isready -q -h 127.0.0.1 -U recallfarm && break; sleep 1; done
docker exec "$P-seed" psql -X -U recallfarm -d recallfarm -At -c "SELECT datcollversion FROM pg_database WHERE datname='recallfarm'" | grep -qx "2.31" || ko "le volume d'origine doit etre en collation 2.31"
docker rm -f "$P-seed" >/dev/null   # arret propre : le volume reste en l'etat Debian 11
log "2. volume Debian 11 prepare (datcollversion 2.31) ; demarrage par compose avec l'image Debian 12"

if "${D[@]}" up -d --no-build postgres migrate >"$T/up.out" 2>&1; then cat "$T/up.out" >&2; ko "compose a demarre migrate sur un volume Debian 11 (verrou B1 absent)"; fi
grep -qiE "unhealthy" "$T/up.out" || { cat "$T/up.out" >&2; ko "refus attendu pour cause de postgres unhealthy"; }
MS="$(docker inspect -f '{{.State.Status}}' "$P-migrate-1" 2>/dev/null || echo absent)"
[ "$MS" = created ] || [ "$MS" = absent ] || ko "migrate a demarre (etat $MS) alors que postgres est unhealthy"
[ "$(docker inspect -f '{{.State.Health.Status}}' "$P-postgres-1")" = unhealthy ] || ko "postgres devrait etre unhealthy"
log "   compose : up postgres migrate REFUSE ($(grep -iE 'unhealthy' "$T/up.out" | head -1 | cut -c1-120)) ; migrate jamais demarre (etat $MS) ; postgres unhealthy"
log "   sonde : $(docker exec "$P-postgres-1" rf-healthcheck 2>&1 | head -1)"

# procedure DEPLOIEMENT 6.5 chemin B, etape de correction (les trois bases)
for d in recallfarm postgres template1; do
  docker exec "$P-postgres-1" psql -X -U recallfarm -d "$d" -At -v ON_ERROR_STOP=1 -c "REINDEX DATABASE \"$d\"" >/dev/null
  docker exec "$P-postgres-1" psql -X -U recallfarm -d "$d" -At -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$d\" REFRESH COLLATION VERSION" >/dev/null 2>&1
done
for _ in $(seq 1 30); do [ "$(docker inspect -f '{{.State.Health.Status}}' "$P-postgres-1")" = healthy ] && break; sleep 2; done
[ "$(docker inspect -f '{{.State.Health.Status}}' "$P-postgres-1")" = healthy ] || ko "postgres devrait etre healthy apres REINDEX + REFRESH"
"${D[@]}" up -d --no-build migrate >/dev/null 2>"$T/up2.err" || true
# l'image api est factice (alpine, sans l'entrypoint "migrate") : la preuve est que compose TENTE de demarrer migrate (erreur d'execution), pas qu'il refuse pour cause de dependance
if grep -qi "unhealthy" "$T/up2.err"; then cat "$T/up2.err" >&2; ko "migrate encore bloque par postgres alors qu'il est healthy"; fi
grep -q "executable file not found" "$T/up2.err" || { cat "$T/up2.err" >&2; ko "compose aurait du tenter de demarrer migrate (image factice : erreur d'execution attendue)"; }
MS="demarrage tente"
log "   apres REINDEX + REFRESH COLLATION VERSION (3 bases) : postgres healthy, migrate demarre (etat $MS)"

# ---- 3. volume neuf Debian 12 ------------------------------------------------------------------------------------------------------
"${D[@]}" down -v --remove-orphans >/dev/null 2>&1
sed -i "s/^PGDATA_VOLUME=.*/PGDATA_VOLUME=${P}_new/" "$T/env"
"${D[@]}" up -d --no-build postgres >/dev/null
for _ in $(seq 1 60); do [ "$(docker inspect -f '{{.State.Health.Status}}' "$P-postgres-1")" = healthy ] && break; sleep 2; done
[ "$(docker inspect -f '{{.State.Health.Status}}' "$P-postgres-1")" = healthy ] || ko "un volume neuf doit etre healthy"
log "3. volume neuf (initdb Debian 12) : healthy"
log "OK : bascule en place bloquee par deploy.sh (garde) et par compose (sonde), volume neuf accepte"
