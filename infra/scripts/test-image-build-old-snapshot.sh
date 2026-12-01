#!/usr/bin/env bash
# Non-regression CB1 : l'image se construit avec un snapshot Debian VIEUX (defaut : 30 jours). Le Release de bookworm-security expire
# apres ~7 jours : sans `Check-Valid-Until: no` sur les sources snapshot, apt-get update echoue (rc=100). Controle aussi qu'avec un
# snapshot recent la construction passe et que l'option n'est PAS globale (aucun /etc/apt/apt.conf.d ne la porte).
#   bash infra/scripts/test-image-build-old-snapshot.sh [JOURS]
set -euo pipefail
export MSYS_NO_PATHCONV=1
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$ROOT"
DAYS="${1:-30}"; SNAP="$(date -u -d "$DAYS days ago" +%Y%m%dT000000Z)"; IMG="rf-snapshot-test:$$"
trap 'docker rmi "$IMG" >/dev/null 2>&1 || true' EXIT
echo "[test-snapshot] construction avec DEBIAN_SNAPSHOT=$SNAP (il y a $DAYS jours)"
docker build -q --build-arg "DEBIAN_SNAPSHOT=$SNAP" -t "$IMG" infra/postgres >/dev/null || { echo "[test-snapshot] ECHEC : construction impossible avec un snapshot de $DAYS jours" >&2; exit 1; }
docker run --rm --entrypoint sh "$IMG" -c 'grep -q "^Check-Valid-Until: no" /etc/apt/sources.list.d/debian.sources && grep -q "'"$SNAP"'" /etc/apt/sources.list.d/debian.sources && ! grep -rqi "Check-Valid-Until" /etc/apt/apt.conf.d /etc/apt/sources.list.d/pgdg*.list /etc/apt/sources.list.d/pgdg-archive.list 2>/dev/null' \
  || { echo "[test-snapshot] ECHEC : option absente des sources snapshot ou presente ailleurs" >&2; exit 1; }
echo "[test-snapshot] OK : construction reussie avec un snapshot de $DAYS jours ($SNAP) ; Check-Valid-Until: no limite aux sources snapshot"
