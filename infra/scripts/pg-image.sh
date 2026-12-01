#!/bin/sh
# Source par les scripts d'exploitation et de test : image PostgreSQL de production (Debian 12, ADR-012).
#   . infra/scripts/pg-image.sh ; IMAGE="$(rf_pg_image)" || exit 1
# Reconstruit TOUJOURS depuis infra/postgres/Dockerfile (cache de couches : quasi instantane si rien n'a change) : jamais une
# image perimee portant le meme tag (revue M7). Le tag est celui par defaut de docker-compose.yml (PG_IMAGE_TAG) : un seul
# endroit. RESTORE_PG_IMAGE force une autre image (aucune construction). En cas d'echec de construction : code 1.
rf_pg_image() {
  if [ -n "${RESTORE_PG_IMAGE:-}" ]; then echo "$RESTORE_PG_IMAGE"; return 0; fi
  _root="$(cd "$(dirname "${BASH_SOURCE:-$0}")/../.." && pwd)" || return 1
  _tag="$(sed -n 's/.*PG_IMAGE_TAG:-\([^}]*\)}.*/\1/p' "$_root/docker-compose.yml" | head -1)"
  [ -n "$_tag" ] || { echo "pg-image : PG_IMAGE_TAG introuvable dans docker-compose.yml" >&2; return 1; }
  _img="${REGISTRY:-recallfarm}/postgres:$_tag"
  (cd "$_root" && docker build -q -t "$_img" infra/postgres) >&2 || { echo "pg-image : la construction de $_img a echoue" >&2; return 1; }
  echo "$_img"
}
