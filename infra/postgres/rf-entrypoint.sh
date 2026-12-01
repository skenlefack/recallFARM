#!/bin/sh
# Verrou de collation au niveau de l'IMAGE (ADR-012, contre-revue CM1) : refuse de demarrer PostgreSQL sur un volume dont la glibc
# d'origine (marqueur PG_GLIBC dans PGDATA, ecrit par init/00-glibc-marker.sh a l'initdb) differe de celle de cette image, ou dont le
# marqueur est absent (volume cree avant ce verrou, donc Debian 11). Vaut quelle que soit la facon de lancer la pile (deploy.sh, make up,
# docker compose). Migration volontaire : RF_COLLATION_MIGRATION=1 (DEPLOIEMENT 6.5, chemin B), puis `rf-mark-glibc` une fois REINDEX fait.
set -e
case "${1:-}" in postgres|-*) ;; *) exec docker-entrypoint.sh "$@" ;; esac   # seules les demarrages du serveur sont controles
PGDATA="${PGDATA:-/var/lib/postgresql/data}"
GL="$(ldd --version | head -1 | grep -o '[0-9.]*$')"
if [ -s "$PGDATA/PG_VERSION" ]; then
  M="$(cat "$PGDATA/PG_GLIBC" 2>/dev/null || true)"
  if [ "$M" != "$GL" ]; then
    if [ "${RF_COLLATION_MIGRATION:-0}" = 1 ]; then
      echo "rf-entrypoint : AVERTISSEMENT volume cree sous glibc '${M:-inconnue}', image en glibc $GL : migration de collation autorisee (RF_COLLATION_MIGRATION=1)." >&2
    else
      echo "rf-entrypoint : REFUS de demarrer : le volume a ete cree sous glibc '${M:-inconnue (marqueur absent)}' et cette image est en glibc $GL (index de texte a refaire)." >&2
      echo "rf-entrypoint : voir docs/DEPLOIEMENT.md 6.5 (chemin A : volume neuf ; chemin B : RF_COLLATION_MIGRATION=1, REINDEX, rf-mark-glibc)." >&2
      echo "rf-entrypoint : SORTIE DE SECOURS (marqueur seulement manquant, glibc du volume = $GL, ex. volume cree par docker run avant ce verrou) : RF_COLLATION_MIGRATION=1, demarrer, rf-mark-glibc (en utilisateur postgres), retirer la variable : AUCUN REINDEX." >&2
      echo "rf-entrypoint : si la glibc du volume differe de $GL : REINDEX DATABASE + REFRESH COLLATION VERSION sur recallfarm, postgres, template1 AVANT rf-mark-glibc." >&2
      exit 78
    fi
  fi
fi
exec docker-entrypoint.sh "$@"
