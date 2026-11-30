#!/usr/bin/env bash
# Garde de deploiement (ADR-012, revue B1) : refuse de poursuivre tant que le service postgres de RecallFarm tourne sur une image
# postgis/postgis:* (Debian 11, glibc 2.31) : la remplacer en place par l'image Debian 12 (glibc 2.36) fausserait les index de texte
# sans erreur. A executer SUR LE SERVEUR (deploy.sh l'envoie par SSH) ; PG_DEB12_MIGRATED=1 declare que la procedure
# DEPLOIEMENT 6.5 (chemin A ou B) est faite ou en cours de maitrise. Le healthcheck de l'image est le second verrou.
set -euo pipefail
ids="$(docker ps -q --filter label=com.docker.compose.project=recallfarm --filter label=com.docker.compose.service=postgres)"
[ -n "$ids" ] || { echo "[check-pg-image] aucun postgres RecallFarm en cours : premier deploiement ou arret, rien a proteger."; exit 0; }
# shellcheck disable=SC2086
imgs="$(docker inspect -f '{{.Config.Image}}' $ids)"
if printf '%s\n' "$imgs" | grep -q '^postgis/postgis:'; then
  if [ "${PG_DEB12_MIGRATED:-0}" = 1 ]; then
    echo "[check-pg-image] image postgis/postgis (Debian 11) en cours, PG_DEB12_MIGRATED=1 fourni : on poursuit sous votre responsabilite." >&2
    exit 0
  fi
  echo "[check-pg-image] REFUS : postgres tourne sur $(printf '%s' "$imgs" | head -1) (Debian 11). Le remplacer en place fausse les index de texte (glibc 2.31 -> 2.36)." >&2
  echo "[check-pg-image] Suivre docs/DEPLOIEMENT.md 6.5 (chemin A : volume neuf), puis relancer avec PG_DEB12_MIGRATED=1." >&2
  exit 3
fi
echo "[check-pg-image] ok : image postgres actuelle $(printf '%s' "$imgs" | head -1)."
