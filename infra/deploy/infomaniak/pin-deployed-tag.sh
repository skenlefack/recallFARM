#!/usr/bin/env bash
# Ecrit dans le .env du serveur la version deployee et les fichiers compose du deploiement (OPS-TAG-01).
#   bash infra/deploy/infomaniak/pin-deployed-tag.sh <fichier .env> <tag>
# Sans cela, un `docker compose up -d api` fait a la main relancait l'image du TAG reste dans .env (ancienne version) et sans
# docker-compose.infomaniak.yml (pas de limites de memoire sur le serveur partage) : incident du 2026-12-08.
# TAG et COMPOSE_FILE sont des variables de compose (interpolation, choix des fichiers) : l'API ne charge pas .env, rien ne lui est transmis.
# Lignes existantes remplacees (une seule gardee), sinon ajoutees ; droits et proprietaire du fichier conserves (reecriture sur place).
# Codes : 0 fait, 2 usage (tag invalide, fichier absent).
set -euo pipefail
ENV_FILE="${1:-}"; TAG="${2:-}"
COMPOSE_FILES="docker-compose.yml:infra/deploy/infomaniak/docker-compose.infomaniak.yml"
[ -f "$ENV_FILE" ] || { echo "pin-deployed-tag : fichier .env absent : $ENV_FILE" >&2; exit 2; }
[[ "$TAG" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || { echo "pin-deployed-tag : tag invalide : '$TAG'" >&2; exit 2; }

tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT
grep -vE '^(TAG|COMPOSE_FILE)=' "$ENV_FILE" > "$tmp" || true
# Fichier sans saut de ligne final : en ajouter un avant les nouvelles lignes.
[ ! -s "$tmp" ] || [ -z "$(tail -c 1 "$tmp")" ] || echo >> "$tmp"
printf 'TAG=%s\nCOMPOSE_FILE=%s\n' "$TAG" "$COMPOSE_FILES" >> "$tmp"
cat "$tmp" > "$ENV_FILE"
echo "pin-deployed-tag : .env -> TAG=$TAG, COMPOSE_FILE=$COMPOSE_FILES"
