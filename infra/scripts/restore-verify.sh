#!/bin/sh
# Restauration PROUVEE (RB-05/RB-06) : restaure une sauvegarde dans une base vierge jetable et verifie.
#   usage : restore-verify.sh <recallfarm-....bundle[.enc]>
# A lancer sur un PostgreSQL JETABLE (voir ephemeral-pg.sh / make restore-verify), jamais sur la production :
# le script refuse de tourner sans RESTORE_TARGET_EPHEMERAL=1 (pose par ephemeral-pg.sh) ou FORCE=1.
# Verifie : SHA-256 de l'archive ; contenu de l'archive (exactement db.dump + manifest) ; manifeste a
# grammaire stricte (jamais interprete comme du SQL) ; pg_restore sans erreur ; extensions du manifeste
# presentes (creees par le dump lui-meme, pas par ce script) ; migrations restaurees ; lignes de CHAQUE table
# identiques au manifeste ; au moins une table non vide. La base jetable est supprimee a la fin.
# Variables : PG* (libpq, role pouvant creer une base), BACKUP_PASSPHRASE_FILE (archive chiffree),
#             MIN_MIGRATIONS (defaut 1 ; make le fixe au nombre de migrations du code), KEEP_DB=1.
# Code retour 0 = restauration prouvee.
set -eu
umask 077
FILE="${1:?usage: restore-verify.sh <fichier.bundle[.enc]>}"
DB="rf_restore_check_$(date -u +%Y%m%d%H%M%S)_$$"
WORK=$(mktemp -d)
DB_CREATED=0
cleanup() {
  rm -rf "$WORK"
  if [ "$DB_CREATED" = 1 ] && [ "${KEEP_DB:-0}" != 1 ]; then
    psql -X -At -d postgres -c "DROP DATABASE IF EXISTS \"$DB\" WITH (FORCE)" >/dev/null 2>&1 \
      || echo "[restore-verify] ATTENTION : base $DB non supprimee, a supprimer a la main" >&2
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
fail() { echo "[restore-verify] ECHEC : $*" >&2; exit 1; }

[ "${RESTORE_TARGET_EPHEMERAL:-0}" = 1 ] || [ "${FORCE:-0}" = 1 ] \
  || fail "refus : cette verification doit tourner sur un PostgreSQL jetable (make restore-verify ; ephemeral-pg.sh), pas sur la production. FORCE=1 pour passer outre"
[ -f "$FILE" ] || fail "fichier introuvable : $FILE"
[ -f "$FILE.sha256" ] || fail "empreinte $FILE.sha256 absente"
# Le hash de CE fichier doit egaler le premier champ du .sha256 (un .sha256 qui nommerait une autre archive saine ne passe pas).
EXPECTED=$(awk 'NR==1 {print $1}' "$FILE.sha256")
ACTUAL=$(sha256sum "$FILE" | awk '{print $1}')
[ -n "$EXPECTED" ] && [ "$EXPECTED" = "$ACTUAL" ] || fail "empreinte SHA-256 differente"
echo "[restore-verify] SHA-256 OK"

case "$FILE" in
  *.enc)
    [ -f "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -s "${BACKUP_PASSPHRASE_FILE:-}" ] || fail "archive chiffree : BACKUP_PASSPHRASE_FILE requis"
    # Authentification AVANT dechiffrement (encrypt-then-MAC) : une archive alteree ou une mauvaise phrase est refusee ici.
    [ -f "$FILE.hmac" ] || fail "authentification (HMAC) absente : $FILE.hmac (archive d'une ancienne version ou alteree)"
    MACKEY=$( { printf 'rf-backup-mac-v1
'; cat "$BACKUP_PASSPHRASE_FILE"; } | openssl dgst -sha256 -r | cut -d' ' -f1 )
    EXPECTED_MAC=$(tr -d ' 
' < "$FILE.hmac")
    ACTUAL_MAC=$(openssl dgst -sha256 -mac HMAC -macopt "hexkey:${MACKEY}" -r "$FILE" | cut -d' ' -f1)
    [ -n "$EXPECTED_MAC" ] && [ "$EXPECTED_MAC" = "$ACTUAL_MAC" ] || fail "authentification (HMAC) invalide : archive alteree ou mauvaise phrase de passe"
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:${BACKUP_PASSPHRASE_FILE}" -in "$FILE" -out "$WORK/bundle.tar" \
      || fail "dechiffrement impossible (mauvaise phrase de passe ?)"
    TAR="$WORK/bundle.tar" ;;
  *) TAR="$FILE" ;;
esac
# Contenu strict : deux fichiers, noms fixes (pas de chemin, pas de lien).
LIST=$(tar -tf "$TAR" 2>/dev/null | sort | tr '\n' ' ') || fail "archive illisible"
[ "$LIST" = "db.dump manifest " ] || fail "contenu d'archive inattendu : $LIST"
tar -xf "$TAR" -C "$WORK" db.dump manifest || fail "extraction de l'archive"
rm -f "$WORK/bundle.tar"

# Manifeste : grammaire stricte. Rien d'autre n'arrive jusqu'a psql.
if grep -Evq '^(table\|[A-Za-z0-9_]+\|[0-9]+|ext\|[A-Za-z0-9_]+)$' "$WORK/manifest"; then
  fail "manifeste invalide (ligne hors grammaire) : archive refusee"
fi
grep -q '^table|' "$WORK/manifest" || fail "manifeste sans table"

psql -X -At -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$DB\"" >/dev/null || fail "creation de la base jetable"
DB_CREATED=1
pg_restore -d "$DB" --no-owner --no-privileges --exit-on-error "$WORK/db.dump" 2> "$WORK/restore.err" \
  || { cat "$WORK/restore.err" >&2; fail "pg_restore"; }
echo "[restore-verify] pg_restore OK dans $DB"

# Requetes : le nom de table passe par une variable psql et :"t" (identifiant quote), jamais par concatenation.
count() { printf 'SELECT count(*) FROM public.:"t"\n' | psql -X -At -d "$DB" -v ON_ERROR_STOP=1 -v t="$1"; }
sql() { printf '%s\n' "$1" | psql -X -At -d "$DB" -v ON_ERROR_STOP=1; }

while IFS='|' read -r kind name _rest; do
  [ "$kind" = ext ] || continue
  [ "$(printf 'SELECT count(*) FROM pg_extension WHERE extname = :'"'"'e'"'"'\n' | psql -X -At -d "$DB" -v ON_ERROR_STOP=1 -v e="$name")" = 1 ] \
    || fail "extension $name absente apres restauration"
  echo "[restore-verify] extension $name presente"
done < "$WORK/manifest"

MIG=$(sql "SELECT count(*) FROM typeorm_migrations")
MIN="${MIN_MIGRATIONS:-1}"
case "$MIN" in ""|*[!0-9]*) fail "MIN_MIGRATIONS doit etre un entier" ;; esac
[ "$MIG" -ge "$MIN" ] || fail "migrations restaurees ($MIG) inferieures a l'attendu ($MIN)"
echo "[restore-verify] migrations restaurees : $MIG (dernier : $(sql "SELECT name FROM typeorm_migrations ORDER BY id DESC LIMIT 1"))"

NONEMPTY=0; TABLES=0; BAD=0
while IFS='|' read -r kind tbl expected; do
  [ "$kind" = table ] || continue
  actual=$(count "$tbl")
  TABLES=$((TABLES+1))
  [ "$actual" -gt 0 ] && NONEMPTY=$((NONEMPTY+1))
  if [ "$actual" != "$expected" ]; then echo "[restore-verify] ecart ${tbl} : attendu ${expected}, restaure ${actual}" >&2; BAD=$((BAD+1)); fi
  case "$tbl" in users|farms|payments|typeorm_migrations) echo "[restore-verify]   ${tbl} = ${actual} (manifeste ${expected})" ;; esac
done < "$WORK/manifest"
[ "$BAD" -eq 0 ] || fail "$BAD table(s) differente(s) du manifeste"
[ "$NONEMPTY" -gt 0 ] || fail "aucune table non vide : sauvegarde vide ?"
echo "[restore-verify] OK : ${TABLES} tables identiques au manifeste (${NONEMPTY} non vides), ${MIG} migrations"
