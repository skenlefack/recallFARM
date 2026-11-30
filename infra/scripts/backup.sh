#!/bin/sh
# Sauvegarde logique unique de la base (dossier 15 §7, RB-05). Seconde couche : la premiere est pgBackRest (PITR).
#   - pg_dump -Fc dans un repertoire de travail prive (jamais dans BACKUP_DIR en clair)
#   - manifeste dans le MEME snapshot (pg_export_snapshot) : lignes de chaque table + extensions
#   - dump + manifeste regroupes dans UNE archive (tar), chiffree AES-256 (openssl, PBKDF2) : un manifeste
#     altere = empreinte fausse ; il est aussi confidentiel
#   - le chiffrement est OBLIGATOIRE (dossier 15 §7). Sans phrase de passe valide le script refuse, sauf
#     BACKUP_ALLOW_PLAINTEXT=1 hors production (essais locaux)
#   - ecriture atomique (.part puis rename), empreinte SHA-256, rotation, metriques pour Prometheus
# Variables : PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE (libpq), BACKUP_DIR (/backups),
#   BACKUP_RETENTION_DAYS (35), BACKUP_PASSPHRASE_FILE (fichier hors depot), BACKUP_ALLOW_PLAINTEXT, NODE_ENV,
#   BACKUP_METRICS_DIR (defaut $BACKUP_DIR/.metrics, lu par node-exporter : textfile collector).
set -eu
umask 077
DIR="${BACKUP_DIR:-/backups}"
RETENTION="${BACKUP_RETENTION_DAYS:-35}"
METRICS_DIR="${BACKUP_METRICS_DIR:-$DIR/.metrics}"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
BASE="${DIR}/recallfarm-${STAMP}"
WORK=""
SESSION_PID=""
OK=0
START=$(date +%s)

write_metrics() { # $1 = 1 (succes) ou 0 ; fichier lisible par node-exporter (aucune donnee sensible)
  mkdir -p "$METRICS_DIR" 2>/dev/null || return 0
  # Pas de 1777 : le dossier appartient au sidecar PITR (uid 999) et reste 755 ; root (ce script) y ecrit quand meme.
  chown 999:999 "$METRICS_DIR" 2>/dev/null || true
  chmod 755 "$METRICS_DIR" 2>/dev/null || true
  prev=0
  [ -r "$METRICS_DIR/recallfarm_backup.prom" ] && prev=$(sed -n 's/^rf_backup_last_success_timestamp_seconds //p' "$METRICS_DIR/recallfarm_backup.prom" | head -1)
  [ -n "$prev" ] || prev=0
  now=$(date +%s); size="${2:-0}"
  [ "$1" = 1 ] && prev=$now
  {
    echo "# TYPE rf_backup_last_success_timestamp_seconds gauge"
    echo "rf_backup_last_success_timestamp_seconds $prev"
    echo "# TYPE rf_backup_last_attempt_timestamp_seconds gauge"
    echo "rf_backup_last_attempt_timestamp_seconds $now"
    echo "# TYPE rf_backup_last_attempt_success gauge"
    echo "rf_backup_last_attempt_success $1"
    echo "# TYPE rf_backup_last_size_bytes gauge"
    echo "rf_backup_last_size_bytes $size"
    echo "# TYPE rf_backup_last_duration_seconds gauge"
    echo "rf_backup_last_duration_seconds $((now - START))"
  } > "$METRICS_DIR/recallfarm_backup.prom.tmp" && chmod 644 "$METRICS_DIR/recallfarm_backup.prom.tmp" \
    && mv "$METRICS_DIR/recallfarm_backup.prom.tmp" "$METRICS_DIR/recallfarm_backup.prom"
}

cleanup() {
  [ -z "$SESSION_PID" ] || kill "$SESSION_PID" 2>/dev/null || true
  [ -z "$WORK" ] || rm -rf "$WORK"
  rm -f "${BASE}".*.part "${BASE}".part 2>/dev/null || true
  if [ "$OK" != 1 ]; then write_metrics 0 0; echo "[backup] ECHEC" >&2; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
fail() { echo "[backup] ECHEC : $*" >&2; exit 1; }

# ---- controles avant toute ecriture ------------------------------------------------------------------
case "$RETENTION" in ""|*[!0-9]*) fail "BACKUP_RETENTION_DAYS doit etre un entier (recu '$RETENTION')" ;; esac
ENCRYPT=0
if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -f "$BACKUP_PASSPHRASE_FILE" ] && [ -r "$BACKUP_PASSPHRASE_FILE" ] && [ -s "$BACKUP_PASSPHRASE_FILE" ]; then
  ENCRYPT=1
elif [ "${BACKUP_ALLOW_PLAINTEXT:-0}" = 1 ] && [ "${NODE_ENV:-}" != production ]; then
  echo "[backup] ATTENTION : sauvegarde NON chiffree (BACKUP_ALLOW_PLAINTEXT=1, hors production) : ne pas la copier hors machine" >&2
else
  fail "phrase de passe absente, vide ou illisible (BACKUP_PASSPHRASE_FILE='${BACKUP_PASSPHRASE_FILE:-}' ; un repertoire ou un chemin inexistant monte par Docker est refuse). Chiffrement obligatoire : openssl rand -base64 48 > fichier ; chmod 600 ; renseigner BACKUP_PASSPHRASE_HOST_FILE"
fi
mkdir -p "$DIR"
# Repertoire de travail dedie : purge au demarrage des restes d'une execution tuee (docker stop = SIGKILL, trap non execute).
WORKROOT="${BACKUP_WORKROOT:-/tmp/rf-backup-work}"
mkdir -p "$WORKROOT"; chmod 700 "$WORKROOT"
rm -rf "$WORKROOT"/* 2>/dev/null || true
WORK=$(mktemp -d "$WORKROOT/w.XXXXXX")
chmod 700 "$WORK"

# ---- snapshot + dump + manifeste ---------------------------------------------------------------------
mkfifo "$WORK/in"
psql -X -At -v ON_ERROR_STOP=1 < "$WORK/in" > "$WORK/out" 2> "$WORK/err" &
SESSION_PID=$!
exec 3> "$WORK/in"
echo "BEGIN ISOLATION LEVEL REPEATABLE READ; SELECT 'snapshot|' || pg_export_snapshot();" >&3
i=0
while ! grep -q '^snapshot|' "$WORK/out" 2>/dev/null; do
  i=$((i+1))
  [ "$i" -le 100 ] || { cat "$WORK/err" >&2; fail "snapshot impossible (connexion ?)"; }
  sleep 0.1
done
SNAP=$(sed -n 's/^snapshot|//p' "$WORK/out" | head -1)

echo "[backup] ${STAMP} dump (snapshot ${SNAP})"
pg_dump -Fc -Z 6 --snapshot="$SNAP" -f "$WORK/db.dump" || fail "pg_dump"
cat >&3 <<'SQL'
SELECT 'table|' || c.relname || '|' ||
       (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', c.relname), false, true, '')))[1]::text
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind = 'r'
   AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
 ORDER BY 1;
SELECT 'ext|' || extname FROM pg_extension WHERE extname <> 'plpgsql' ORDER BY 1;
SQL
echo '\q' >&3
exec 3>&-
wait "$SESSION_PID" || { cat "$WORK/err" >&2; fail "manifeste"; }
SESSION_PID=""
grep -E '^(table|ext)\|' "$WORK/out" > "$WORK/manifest" || true
[ -s "$WORK/manifest" ] || fail "manifeste vide"
# Le manifeste est relu par restore-verify : meme grammaire stricte des deux cotes.
if grep -Evq '^(table\|[A-Za-z0-9_]+\|[0-9]+|ext\|[A-Za-z0-9_]+)$' "$WORK/manifest"; then
  grep -Ev '^(table\|[A-Za-z0-9_]+\|[0-9]+|ext\|[A-Za-z0-9_]+)$' "$WORK/manifest" >&2
  fail "le manifeste contient un nom de table ou d'extension hors [A-Za-z0-9_] (non verifiable)"
fi

# ---- archive (dump + manifeste), chiffrement, ecriture atomique --------------------------------------
tar -cf "$WORK/bundle.tar" -C "$WORK" db.dump manifest
rm -f "$WORK/db.dump"
if [ "$ENCRYPT" = 1 ]; then
  FINAL="${BASE}.bundle.enc"
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass "file:${BACKUP_PASSPHRASE_FILE}" \
    -in "$WORK/bundle.tar" -out "${FINAL}.part" || fail "chiffrement"
  # CHIFFREMENT AUTHENTIFIE (encrypt-then-MAC) : openssl enc n'offre pas GCM ; AES-CBC seul ne detecte pas une alteration
  # ciblee. HMAC-SHA256 du chiffre, cle derivee de la phrase (jamais la phrase elle-meme en argument) : restore-verify
  # le verifie AVANT tout dechiffrement. Le .sha256 seul n'authentifie pas (un attaquant peut le recalculer).
  MACKEY=$( { printf 'rf-backup-mac-v1
'; cat "$BACKUP_PASSPHRASE_FILE"; } | openssl dgst -sha256 -r | cut -d' ' -f1 ) || fail "derivation de la cle MAC"
  openssl dgst -sha256 -mac HMAC -macopt "hexkey:${MACKEY}" -r "${FINAL}.part" | cut -d' ' -f1 > "${FINAL}.hmac.part" || fail "HMAC"
  [ -s "${FINAL}.hmac.part" ] || fail "HMAC vide"
  mv "${FINAL}.hmac.part" "${FINAL}.hmac"
else
  FINAL="${BASE}.bundle"
  cp "$WORK/bundle.tar" "${FINAL}.part" || fail "ecriture"
fi
[ -s "${FINAL}.part" ] || fail "archive vide"
mv "${FINAL}.part" "$FINAL"
( cd "$DIR" && sha256sum "$(basename "$FINAL")" > "$(basename "$FINAL").sha256.part" && mv "$(basename "$FINAL").sha256.part" "$(basename "$FINAL").sha256" ) || fail "empreinte"

# ---- rotation (fichiers de ce repertoire uniquement) -------------------------------------------------
find "$DIR" -maxdepth 1 -type f -name 'recallfarm-*' -mtime "+${RETENTION}" -delete

SIZE=$(wc -c < "$FINAL")
NT=$(grep -c '^table|' "$WORK/manifest")
OK=1
write_metrics 1 "$SIZE"
echo "[backup] OK ${FINAL} (${SIZE} octets, ${NT} tables au manifeste, chiffre=${ENCRYPT})"
