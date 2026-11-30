#!/bin/sh
# Source par les scripts d'exploitation et de test : nom de l'image PostgreSQL de production (Debian 12, ADR-012) et
# construction locale si elle est absente. Usage : . infra/scripts/pg-image.sh ; rf_pg_image  -> affiche le nom.
RF_PG_IMAGE_DEFAULT="recallfarm/postgres:16-3.5-bookworm"
rf_pg_image() {
  _img="${RESTORE_PG_IMAGE:-$RF_PG_IMAGE_DEFAULT}"
  if [ "$_img" = "$RF_PG_IMAGE_DEFAULT" ] && ! docker image inspect "$_img" >/dev/null 2>&1; then
    _root="$(cd "$(dirname "${BASH_SOURCE:-$0}")/../.." && pwd)"
    docker build -q -t "$_img" "$_root/infra/postgres" >&2
  fi
  echo "$_img"
}
