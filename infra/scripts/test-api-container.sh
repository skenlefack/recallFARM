#!/usr/bin/env bash
# Controle dans le conteneur REEL (revue securite vague 7, F1) : construit l'image, demarre postgres + redis + migrate + api dans un projet compose
# JETABLE (production : secrets valides, role applicatif) et verifie que le processus API, son PID 1 (tini) et tous les processus du conteneur ne
# contiennent dans /proc/*/environ ni identifiant du proprietaire (rf_owner), ni mot de passe du superutilisateur, ni aucun mot de passe
# d'exploitation ; que le service migrate (execution unique) a termine avec succes ; que l'API repond sur /v1/health.
#   bash infra/scripts/test-api-container.sh      (Docker requis ; ~5 min : construction de l'image ; tout est supprime a la fin)
set -euo pipefail
export MSYS_NO_PATHCONV=1
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$ROOT"
rnd() { head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
P=rfmigtest; REG=rfmigtest; TAG=t$$
T="$(mktemp -d)"
SUPW=$(rnd); OWNW=$(rnd); APPW=$(rnd); REDW=$(rnd); GRAW=$(rnd); MONW=$(rnd); SMTW=$(rnd)
# Poivre des empreintes d'essai (ADR-018, OPS-V2-01) : obligatoire en production, aleatoire a chaque passage ; doit arriver a l'API
PEPPER=$(head -c 48 /dev/urandom | base64 | tr -d '[:space:]')
cat > "$T/env" <<EOF
REGISTRY=$REG
PGDATA_VOLUME=${P}_pgdata
TAG=$TAG
NODE_ENV=production
TZ=Africa/Douala
PUBLIC_VERIFY_URL=https://test.invalid/verifier
POSTGRES_USER=recallfarm
POSTGRES_DB=recallfarm
POSTGRES_PASSWORD=$SUPW
RF_OWNER_PASSWORD=$OWNW
RF_APP_PASSWORD=$APPW
RF_MONITOR_PASSWORD=$MONW
REDIS_PASSWORD=$REDW
GRAFANA_ADMIN_PASSWORD=$GRAW
SMTP_PASSWORD=$SMTW
JWT_ACCESS_SECRET=$(rnd)$(rnd)
JWT_REFRESH_SECRET=$(rnd)$(rnd)
PAYMENT_WEBHOOK_SECRET=$(rnd)$(rnd)
METRICS_TOKEN=$(rnd)
TRIAL_HASH_PEPPER=$PEPPER
TRIAL_HASH_KEY_ID=k1
OTP_DEV_ECHO=false
SEED_ON_START=false
CORS_ORIGINS=https://exemple.org
EOF
ENVF="$(cygpath -m "$T/env" 2>/dev/null || echo "$T/env")"   # chemin natif pour docker.exe sous Git Bash
D=(docker compose -p $P --env-file "$ENVF" -f docker-compose.yml)
cleanup() {
  "${D[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  docker rmi "$REG/api:$TAG" "$REG/web:$TAG" $(docker images "$REG/postgres" -q) >/dev/null 2>&1 || true
  rm -rf "$T"
}
trap cleanup EXIT
ko() { echo "[test-api-container] ECHEC : $*" >&2; exit 1; }
ok() { echo "[test-api-container] ok : $*"; }

echo "[test-api-container] construction de l'image et demarrage (postgres, redis, migrate, api)..."
"${D[@]}" build api 2>&1 | tail -2
"${D[@]}" up -d postgres redis migrate api >/dev/null 2>"$T/up.err" || { cat "$T/up.err" >&2; "${D[@]}" logs migrate 2>&1 | tail -20 >&2; ko "demarrage"; }
for _ in $(seq 1 120); do
  st=$(docker inspect -f '{{.State.Health.Status}}' "$P-api-1" 2>/dev/null || echo none)
  [ "$st" = healthy ] && break
  [ "$(docker inspect -f '{{.State.Status}}' "$P-migrate-1" 2>/dev/null)" = exited ] && [ "$(docker inspect -f '{{.State.ExitCode}}' "$P-migrate-1")" != 0 ] && { "${D[@]}" logs migrate | tail -20 >&2; ko "migrate a echoue"; }
  sleep 3
done
[ "$st" = healthy ] || { "${D[@]}" logs api migrate 2>&1 | tail -30 >&2; ko "l'API n'est pas healthy (etat $st)"; }

# 1. le service migrate a termine avec succes AVANT l'API ; il est le seul a avoir recu le proprietaire
[ "$(docker inspect -f '{{.State.ExitCode}}' "$P-migrate-1")" = 0 ] || ko "migrate : code de sortie non nul"
"${D[@]}" logs migrate 2>&1 | grep -q "migrate : termine" || ko "migrate : fin attendue dans les journaux"
docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$P-migrate-1" | grep -q '^MIGRATION_DATABASE_URL=' || ko "migrate devrait recevoir MIGRATION_DATABASE_URL"
ok "migrate : execution unique terminee avec succes (migrations + droits), seul service a recevoir le proprietaire"

# 2. l'API ne contient aucun secret d'exploitation : config du conteneur, PID 1, processus courant, TOUS les processus
docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$P-api-1" > "$T/inspect.env"
docker exec "$P-api-1" sh -c 'for p in /proc/[0-9]*; do echo "## $p $(tr "\0" " " < $p/cmdline 2>/dev/null)"; tr "\0" "\n" < $p/environ 2>/dev/null; done' > "$T/procs.env" 2>/dev/null || ko "lecture de /proc dans le conteneur"
docker exec "$P-api-1" sh -c 'echo "PID1: $(tr "\0" " " < /proc/1/cmdline)"; echo "uid: $(id -u)"' | tee "$T/pid1.txt" | sed 's/^/[test-api-container]   /'
grep -q "tini" "$T/pid1.txt" || echo "[test-api-container] note : PID 1 n'est pas tini"
NPROC=$(grep -c '^## ' "$T/procs.env")
for secret in "$SUPW" "$OWNW" "$MONW" "$GRAW" "$SMTW" "$REDW"; do
  if grep -qF "$secret" "$T/procs.env" "$T/inspect.env" && [ "$secret" != "$REDW" ]; then ko "un mot de passe d'exploitation est present dans l'API (/proc/*/environ ou config du conteneur)"; fi
done
grep -qE 'rf_owner|POSTGRES_PASSWORD|MIGRATION_DATABASE_URL|RF_OWNER_PASSWORD|DB_APP_ROLE|GRAFANA_|SMTP_|PITR_|BACKUP_' "$T/procs.env" "$T/inspect.env" && ko "nom de variable d'exploitation ou rf_owner present dans l'environnement de l'API"
grep -q 'rf_app' "$T/procs.env" || ko "DATABASE_URL (role applicatif) attendu dans l'API"
# le poivre des essais arrive a l'API (config du conteneur ET environnement du processus), sans etre affiche
grep -qxF "TRIAL_HASH_PEPPER=$PEPPER" "$T/inspect.env" || ko "TRIAL_HASH_PEPPER absent de la config du conteneur api"
grep -qxF "TRIAL_HASH_PEPPER=$PEPPER" "$T/procs.env" || ko "TRIAL_HASH_PEPPER absent de l'environnement des processus de l'API"
grep -qxF "TRIAL_HASH_KEY_ID=k1" "$T/inspect.env" || ko "TRIAL_HASH_KEY_ID absent de la config du conteneur api"
ok "TRIAL_HASH_PEPPER (aleatoire) et TRIAL_HASH_KEY_ID transmis a l'API (config et /proc/*/environ)"
# le mot de passe Redis n'apparait QUE dans REDIS_URL (dont l'API a besoin), jamais comme REDIS_PASSWORD
grep -q '^REDIS_PASSWORD=' "$T/procs.env" "$T/inspect.env" && ko "REDIS_PASSWORD present"
ok "/proc/1/environ, /proc/self/environ et les $NPROC processus du conteneur API, ainsi que sa config : ni rf_owner, ni POSTGRES_PASSWORD, ni MIGRATION_*, ni mot de passe d'exploitation (Grafana, SMTP, monitor)"

# 3. l'API repond
H=$(docker exec "$P-api-1" wget -qO- http://127.0.0.1:3000/v1/health) || ko "/v1/health"
echo "$H" | grep -q '"status":"ok"' || ko "/v1/health : $H"
ok "/v1/health : $H"
# 4. contre-epreuve : demarrer l'API avec une variable du proprietaire est REFUSE par l'entrypoint (conteneur jetable, meme image)
if docker run --rm --network "${P}_backend" -e MIGRATION_DATABASE_URL=x "$REG/api:$TAG" >"$T/refus.out" 2>&1; then ko "l'image demarre avec MIGRATION_DATABASE_URL"; fi
grep -q "REFUS" "$T/refus.out" || ko "message de refus absent"
ok "contre-epreuve : le mode API refuse de demarrer si MIGRATION_DATABASE_URL lui est transmise"
echo "[test-api-container] OK"
