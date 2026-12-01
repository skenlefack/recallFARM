#!/bin/sh
# Enregistre la glibc de CETTE image comme glibc de validation du volume (a lancer, en utilisateur postgres, une fois REINDEX et
# REFRESH COLLATION VERSION termines : DEPLOIEMENT 6.5 chemin B), puis retirer RF_COLLATION_MIGRATION.
set -e
PGDATA="${PGDATA:-/var/lib/postgresql/data}"
ldd --version | head -1 | grep -o '[0-9.]*$' > "$PGDATA/PG_GLIBC"
echo "PG_GLIBC = $(cat "$PGDATA/PG_GLIBC")"
