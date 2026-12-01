#!/usr/bin/env bash
# Contre-revue CM1(b) : quand l'image postgres change, arreter api et gateway AVANT de recreer postgres (sinon l'ancienne api reste en marche,
# se reconnecte au nouveau postgres et ecrit sur des index perimes si le volume est migre). A executer dans le dossier du compose :
#   COMPOSE="docker compose -f ..." bash stop-api-if-pg-changes.sh <image-postgres-a-deployer>
set -euo pipefail
NEW="${1:?image postgres a deployer}"; : "${COMPOSE:?COMPOSE}"
ids="$(docker ps -aq --filter label=com.docker.compose.project=recallfarm --filter label=com.docker.compose.service=postgres)"
[ -n "$ids" ] || { echo "[stop-api] aucun conteneur postgres : rien a arreter."; exit 0; }
# shellcheck disable=SC2086
cur="$(docker inspect -f '{{.Image}}' $ids | head -1)"; new="$(docker image inspect -f '{{.Id}}' "$NEW")"
if [ "$cur" = "$new" ]; then echo "[stop-api] image postgres inchangee : api et gateway restent en marche."; exit 0; fi
echo "[stop-api] image postgres modifiee : arret de api, gateway, iot-simulator, backup, pgbackrest avant de recreer postgres."
$COMPOSE --profile backup stop gateway api iot-simulator backup pgbackrest
