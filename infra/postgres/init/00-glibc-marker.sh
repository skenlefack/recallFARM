#!/bin/sh
# Ecrit la glibc de creation du volume (lu par rf-entrypoint.sh a chaque demarrage). Execute par l'initdb, avant 01 et 02.
set -e
ldd --version | head -1 | grep -o '[0-9.]*$' > "${PGDATA:-/var/lib/postgresql/data}/PG_GLIBC"
