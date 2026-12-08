#!/usr/bin/env bash
# Test de rf_build (deploy.sh) : la lecture de docker-compose.yml au build passe SANS .env ni variable du poste
# (deploiement du 2026-12-08 arrete a l'etape 1 : RF_OWNER_PASSWORD manquait). Docker requis ; rien n'est construit.
#   bash infra/deploy/infomaniak/test-build-env.sh
set -uo pipefail
R="$(cd "$(dirname "$0")/../../.." && pwd)"; T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
ko() { echo "[test] ECHEC : $*" >&2; exit 1; }
command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1 || { echo "[test] saute : docker compose absent"; exit 0; }
cp "$R/docker-compose.yml" "$T/" && cp -r "$R/infra" "$T/" || ko "copie impossible"
[ ! -e "$T/.env" ] || ko ".env present dans le dossier de test"
# deploy.sh est SOURCE (aucune execution) ; docker remplace : `compose build ...` devient `compose config -q` (meme interpolation, rien construit).
# shellcheck source=deploy.sh
source "$R/infra/deploy/infomaniak/deploy.sh"
docker() { [ "$1 $2" = "compose build" ] || ko "appel inattendu : docker $*"; command docker compose config -q; }
out=$(cd "$T" && env -u POSTGRES_PASSWORD -u REDIS_PASSWORD -u RF_OWNER_PASSWORD -u RF_APP_PASSWORD -u COMPOSE_FILE \
  bash -c "$(declare -f rf_build docker ko); TAG=t rf_build" 2>&1) || ko "rf_build ne lit pas le compose sans .env : $out"
echo "[test] ok 1 : toutes les variables obligatoires du compose ont une valeur au build"
# Temoin : sans les valeurs factices, la meme lecture echoue (le test detecte bien une variable manquante).
out=$(cd "$T" && env -u POSTGRES_PASSWORD -u REDIS_PASSWORD -u RF_OWNER_PASSWORD -u RF_APP_PASSWORD -u COMPOSE_FILE \
  bash -c 'TAG=t docker compose config -q' 2>&1) && ko "temoin : la lecture aurait du echouer sans valeurs"
echo "$out" | grep -q "required variable" || ko "temoin : message inattendu : $out"
echo "[test] ok 2 : temoin, sans valeurs factices la lecture echoue (required variable)"
echo "[test] OK"
