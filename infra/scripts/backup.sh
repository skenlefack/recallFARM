#!/bin/sh
# Sauvegarde unique de la base (dossier 15 §7, RB-05).
#   - pg_dump format custom (restaurable avec pg_restore)
#   - manifeste : nombre de lignes de CHAQUE table publique, lu dans le MEME snapshot que le dump
#     (pg_export_snapshot) : il reste exact sur une base en ecriture et sert de reference a restore-verify.sh
#   - chiffrement AES-256 (openssl, PBKDF2) si BACKUP_PASSPHRASE_FILE est defini (copie hors machine)
#   - empreinte SHA-256 du fichier final, rotation BACKUP_RETENTION_DAYS (35 j, dossier 15 §7)
# Variables : PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE (libpq), BACKUP_DIR (defaut /backups),
#             BACKUP_RETENTION_DAYS (35), BACKUP_PASSPHRASE_FILE (facultatif, fichier hors depot).
# Le PITR (RPO 1 h, archivage WAL) n'est pas couvert par ce script : voir docs/DEPLOIEMENT.md §6.
set -eu
DIR="${BACKUP_DIR:-/backups}"
RETENTION="${BACKUP_RETENTION_DAYS:-35}"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
BASE="${DIR}/recallfarm-${STAMP}"
mkdir -p "$DIR"
WORK=$(mktemp -d)
SESSION_PID=""
cleanup() { [ -z "$SESSION_PID" ] || kill "$SESSION_PID" 2>/dev/null || true; rm -rf "$WORK"; }
trap cleanup EXIT

# Session SQL ouverte pendant tout le dump : elle exporte le snapshot puis compte les lignes.
mkfifo "$WORK/in"
psql -X -At -v ON_ERROR_STOP=1 < "$WORK/in" > "$WORK/out" 2> "$WORK/err" &
SESSION_PID=$!
exec 3> "$WORK/in"
echo "BEGIN ISOLATION LEVEL REPEATABLE READ; SELECT 'snapshot|' || pg_export_snapshot();" >&3
i=0
while ! grep -q '^snapshot|' "$WORK/out" 2>/dev/null; do
  i=$((i+1))
  [ "$i" -le 100 ] || { cat "$WORK/err" >&2; echo "[backup] ECHEC snapshot" >&2; exit 1; }
  sleep 0.1
done
SNAP=$(sed -n 's/^snapshot|//p' "$WORK/out" | head -1)

echo "[backup] ${STAMP} dump -> ${BASE}.dump"
if ! pg_dump -Fc -Z 6 --snapshot="$SNAP" -f "${BASE}.dump.part"; then
  echo "[backup] ECHEC pg_dump" >&2; rm -f "${BASE}.dump.part"; exit 1
fi
cat >&3 <<'SQL'
SELECT 'table|' || quote_ident(c.relname) || '|' ||
       (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', c.relname), false, true, '')))[1]::text
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind = 'r'
   AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
 ORDER BY 1;
SQL
echo '\q' >&3
exec 3>&-
wait "$SESSION_PID" || { cat "$WORK/err" >&2; echo "[backup] ECHEC manifeste" >&2; exit 1; }
SESSION_PID=""
grep '^table|' "$WORK/out" > "${BASE}.manifest.part" || true
[ -s "${BASE}.manifest.part" ] || { echo "[backup] ECHEC : manifeste vide" >&2; exit 1; }
mv "${BASE}.dump.part" "${BASE}.dump"
mv "${BASE}.manifest.part" "${BASE}.manifest"

FINAL="${BASE}.dump"
if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -s "${BACKUP_PASSPHRASE_FILE}" ]; then
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass "file:${BACKUP_PASSPHRASE_FILE}" \
    -in "${BASE}.dump" -out "${BASE}.dump.enc"
  rm -f "${BASE}.dump"
  FINAL="${BASE}.dump.enc"
  echo "[backup] chiffre (AES-256) -> ${FINAL}"
else
  echo "[backup] ATTENTION : sauvegarde NON chiffree (BACKUP_PASSPHRASE_FILE absent ou vide) : ne pas la copier hors machine" >&2
fi
( cd "$DIR" && sha256sum "$(basename "$FINAL")" > "$(basename "$FINAL").sha256" )
find "$DIR" -name 'recallfarm-*' -mtime "+${RETENTION}" -delete
echo "[backup] OK ${FINAL} ($(wc -c < "$FINAL") octets, $(wc -l < "${BASE}.manifest") tables au manifeste)"
