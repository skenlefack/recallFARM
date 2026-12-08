#!/usr/bin/env bash
# Test de rf_build (deploy.sh) : la lecture de docker-compose.yml au build passe SANS .env ni variable du poste
# (deploiement du 2026-12-08 arrete a l'etape 1 : RF_OWNER_PASSWORD manquait). Docker requis ; rien n'est construit.
#   bash infra/deploy/infomaniak/test-build-env.sh
set -uo pipefail
R="$(cd "$(dirname "$0")/../../.." && pwd)"; T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
ko() { echo "[test] ECHEC : $*" >&2; exit 1; }
command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1 || { echo "[test] saute : docker compose absent"; exit 0; }
cp "$R/docker-compose.yml" "$T/" || ko "copie impossible"   # compose seul : config -q n'a besoin d'aucun autre fichier (pas de secrets copies)
# Toutes les variables obligatoires du compose (${X:?}) retirees de l'environnement, plus COMPOSE_FILE : le poste ne masque rien.
UNSET=(-u COMPOSE_FILE); for v in $(grep -oE '\$\{[A-Z_][A-Z0-9_]*:\?' "$R/docker-compose.yml" | sed -E 's/^\$\{([A-Z0-9_]+):\?$/\1/' | sort -u); do UNSET+=(-u "$v"); done
for v in POSTGRES_PASSWORD REDIS_PASSWORD RF_OWNER_PASSWORD RF_APP_PASSWORD; do [[ " ${UNSET[*]} " == *" $v "* ]] || ko "variable obligatoire $v introuvable dans le compose (lecture du grep ?)"; done
# deploy.sh est SOURCE (aucune execution) ; docker remplace : `compose -f docker-compose.yml build ...` devient `compose config -q`.
# shellcheck source=deploy.sh
source "$R/infra/deploy/infomaniak/deploy.sh"
docker() { [ "$1 $2 $3 $4" = "compose -f docker-compose.yml build" ] || ko "appel inattendu : docker $*"; command docker compose -f docker-compose.yml config -q; }
run() { (cd "$T" && env "${UNSET[@]}" bash -c "$(declare -f docker ko); $1" 2>&1); }
out=$(run "$(declare -f rf_build); TAG=t rf_build") || ko "rf_build ne lit pas le compose sans .env : $out"
echo "[test] ok 1 : toutes les variables obligatoires du compose ont une valeur au build"
# Temoin : rf_build prive d'une valeur factice (RF_OWNER_PASSWORD, cas du 2026-12-08) doit echouer.
broken="$(declare -f rf_build | sed -E 's/RF_OWNER_PASSWORD="[^"]*" ?//')"; [ "$broken" != "$(declare -f rf_build)" ] || ko "temoin : rien retire"
out=$(run "$broken; TAG=t rf_build") && ko "temoin : la lecture aurait du echouer sans RF_OWNER_PASSWORD"
echo "$out" | grep -q "RF_OWNER_PASSWORD" || ko "temoin : message inattendu : $out"
echo "[test] ok 2 : temoin, rf_build sans la valeur de RF_OWNER_PASSWORD echoue"
echo "[test] OK"
