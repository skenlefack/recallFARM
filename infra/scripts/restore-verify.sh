#!/bin/sh
# Restauration PROUVEE (RB-05/RB-06) : restaure une sauvegarde dans une base vierge jetable et verifie.
#   usage : restore-verify.sh <fichier .dump | .dump.enc>
# Verifie : SHA-256 ; restauration sans erreur ; PostGIS present ; migrations restaurees (= manifeste,
# >= MIN_MIGRATIONS si defini) ; nombre de lignes IDENTIQUE au manifeste pour chaque table publique ;
# au moins une table non vide. La base jetable est supprimee a la fin (KEEP_DB=1 pour la garder).
# Variables : PGHOST PGPORT PGUSER PGPASSWORD (libpq, role pouvant creer une base),
#             BACKUP_PASSPHRASE_FILE (si le fichier est chiffre), MIN_MIGRATIONS (defaut 1).
# Code retour 0 = restauration prouvee ; autre = echec (a brancher sur l'alerte mensuelle).
set -eu
FILE="${1:?usage: restore-verify.sh <fichier.dump[.enc]>}"
STEM="${FILE%.enc}"; STEM="${STEM%.dump}"
MANIFEST="${STEM}.manifest"
DB="rf_restore_check_$(date -u +%Y%m%d%H%M%S)_$$"
WORK=$(mktemp -d); DUMP="$WORK/restore.dump"
fail() { echo "[restore-verify] ECHEC : $*" >&2; exit 1; }
cleanup() {
  rm -rf "$WORK"
  [ "${KEEP_DB:-0}" = 1 ] || psql -X -At -d postgres -c "DROP DATABASE IF EXISTS \"$DB\"" >/dev/null 2>&1 || true
}
trap cleanup EXIT

[ -f "$FILE" ] || fail "fichier introuvable : $FILE"
[ -f "$MANIFEST" ] || fail "manifeste introuvable : $MANIFEST"
if [ -f "$FILE.sha256" ]; then
  ( cd "$(dirname "$FILE")" && sha256sum -c "$(basename "$FILE").sha256" ) >/dev/null || fail "empreinte SHA-256 differente"
  echo "[restore-verify] SHA-256 OK"
else fail "empreinte $FILE.sha256 absente"; fi

case "$FILE" in
  *.enc) [ -n "${BACKUP_PASSPHRASE_FILE:-}" ] || fail "fichier chiffre : BACKUP_PASSPHRASE_FILE requis"
         openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:${BACKUP_PASSPHRASE_FILE}" -in "$FILE" -out "$DUMP" \
           || fail "dechiffrement impossible (mauvaise phrase de passe ?)" ;;
  *) cp "$FILE" "$DUMP" ;;
esac

psql -X -At -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$DB\"" >/dev/null || fail "creation de la base jetable"
psql -X -At -d "$DB" -c "CREATE EXTENSION IF NOT EXISTS postgis" >/dev/null 2>&1 || true
pg_restore -d "$DB" --no-owner --exit-on-error "$DUMP" 2>"$WORK/restore.err" || { cat "$WORK/restore.err" >&2; fail "pg_restore"; }
echo "[restore-verify] pg_restore OK dans $DB"

q() { psql -X -At -d "$DB" -v ON_ERROR_STOP=1 -c "$1"; }
[ "$(q "SELECT count(*) FROM pg_extension WHERE extname='postgis'")" = 1 ] || fail "PostGIS absent apres restauration"
MIG=$(q "SELECT count(*) FROM typeorm_migrations")
MIN="${MIN_MIGRATIONS:-1}"
[ "$MIG" -ge "$MIN" ] || fail "migrations restaurees ($MIG) < attendu ($MIN)"
echo "[restore-verify] migrations restaurees : $MIG (dernier : $(q "SELECT name FROM typeorm_migrations ORDER BY id DESC LIMIT 1"))"

NONEMPTY=0; TABLES=0; BAD=0
while IFS='|' read -r kind tbl expected; do
  [ "$kind" = table ] || continue
  actual=$(q "SELECT count(*) FROM public.${tbl}")
  TABLES=$((TABLES+1))
  [ "$actual" -gt 0 ] && NONEMPTY=$((NONEMPTY+1))
  if [ "$actual" != "$expected" ]; then echo "[restore-verify] ecart ${tbl} : attendu ${expected}, restaure ${actual}" >&2; BAD=$((BAD+1)); fi
  case "$tbl" in users|farms|payments|dogs|animals|reminders|typeorm_migrations|outbound_messages) echo "[restore-verify]   ${tbl} = ${actual} (manifeste ${expected})" ;; esac
done < "$MANIFEST"
[ "$TABLES" -gt 0 ] || fail "manifeste vide"
[ "$BAD" -eq 0 ] || fail "$BAD table(s) differente(s) du manifeste"
[ "$NONEMPTY" -gt 0 ] || fail "aucune table non vide : sauvegarde vide ?"
echo "[restore-verify] OK : ${TABLES} tables identiques au manifeste (${NONEMPTY} non vides), ${MIG} migrations"
