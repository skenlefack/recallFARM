#!/usr/bin/env bash
# Ecrit dans le .env du serveur la version deployee et les fichiers compose du deploiement (OPS-TAG-01).
#   bash infra/deploy/infomaniak/pin-deployed-tag.sh <fichier .env> <tag>
# Sans cela, un `docker compose up -d api` fait a la main relancait l'image du TAG reste dans .env (ancienne version) et sans
# docker-compose.infomaniak.yml (pas de limites de memoire sur le serveur partage) : incident du 2026-12-08.
# TAG et COMPOSE_FILE sont des variables de compose (interpolation, choix des fichiers) : l'API ne charge pas .env, rien ne lui est transmis.
# Lignes existantes remplacees (une seule gardee), sinon ajoutees ; droits et proprietaire conserves (reecriture sur place) ;
# copie .env.bak-pin (mode d'origine) avant d'ecrire. Le .env porte des secrets : toute anomalie arrete SANS ecrire.
# Codes : 0 fait, 1 refus (octet NUL, controle de taille faux, outil en erreur), 2 usage (tag invalide, fichier absent).
set -euo pipefail
export LC_ALL=C   # octets bruts : un commentaire en latin-1 n'est ni binaire ni perdu
ENV_FILE="${1:-}"; TAG="${2:-}"
COMPOSE_FILES="docker-compose.yml:infra/deploy/infomaniak/docker-compose.infomaniak.yml"
PINNED='^[[:space:]]*(export[[:space:]]+)?(TAG|COMPOSE_FILE)='
[ -f "$ENV_FILE" ] || { echo "pin-deployed-tag : fichier .env absent : $ENV_FILE" >&2; exit 2; }
[[ "$TAG" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || { echo "pin-deployed-tag : tag invalide : '$TAG'" >&2; exit 2; }
refuse() { echo "pin-deployed-tag : $* ; .env NON modifie" >&2; exit 1; }

tr -d '\000' < "$ENV_FILE" | cmp -s - "$ENV_FILE" || refuse "octet NUL dans $ENV_FILE (fichier UTF-16 ou abime ?)"
dir="$(dirname "$ENV_FILE")"
keep="$(mktemp "$dir/.env.pin.XXXXXX")"; drop="$(mktemp "$dir/.env.pin.XXXXXX")"; trap 'rm -f "$keep" "$drop"' EXIT
awk -v re="$PINNED" '$0 !~ re' "$ENV_FILE" > "$keep" || refuse "awk en erreur"
awk -v re="$PINNED" '$0 ~ re' "$ENV_FILE" > "$drop" || refuse "awk en erreur"
# Controle : lignes gardees + lignes retirees = fichier d'origine a l'octet pres (awk termine la derniere ligne par un saut).
size=$(wc -c < "$ENV_FILE"); [ "$size" = 0 ] || [ -z "$(tail -c 1 "$ENV_FILE")" ] || size=$((size + 1))
[ $(( $(wc -c < "$keep") + $(wc -c < "$drop") )) -eq "$size" ] || refuse "controle de taille faux (lignes perdues)"
printf 'TAG=%s\nCOMPOSE_FILE=%s\n' "$TAG" "$COMPOSE_FILES" >> "$keep"
cp -p "$ENV_FILE" "$ENV_FILE.bak-pin"
cat "$keep" > "$ENV_FILE"
echo "pin-deployed-tag : .env -> TAG=$TAG, COMPOSE_FILE=$COMPOSE_FILES (copie precedente : $ENV_FILE.bak-pin)"
