#!/usr/bin/env bash
# Preuve du PITR pgBackRest sur une pile jetable : postgis 16 + pgBackRest + MinIO (S3 local, TLS auto-signe).
#   bash infra/scripts/test-pitr.sh        (Docker requis ; ~4 min ; projet compose `rfpitr`, tout est supprime a la fin)
# Deroulement : sauvegarde complete automatique -> ligne A -> instant T -> ligne B -> perte TOTALE du volume de
# donnees -> restauration PITR a T -> A presente, B absente. Mesure aussi le delai reel d'archivage (RPO observe).
set -euo pipefail
export MSYS_NO_PATHCONV=1
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
. "$ROOT/infra/scripts/pg-image.sh"
hostpath() { (cd "$1" && (pwd -W 2>/dev/null || pwd)); }
rnd() { head -c 18 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
T="$(mktemp -d)"; CERTS="$T/certs"; BK="$T/bk"; mkdir -p "$CERTS" "$BK/.metrics"; chmod 1777 "$BK/.metrics"
CREATED_ENV=0; [ -f .env ] || { : > .env; CREATED_ENV=1; }
export PGDATA_VOLUME=rfpitr_pgdata PITR_S3_ENDPOINT=minio:9000 PITR_S3_BUCKET=rf-pitr PITR_S3_KEY="k$(rnd)" PITR_S3_KEY_SECRET="s$(rnd)" PITR_S3_VERIFY_TLS=n \
  POSTGRES_PASSWORD="$(rnd)" RF_OWNER_PASSWORD="$(rnd)" RF_APP_PASSWORD="$(rnd)" REDIS_PASSWORD="$(rnd)" POSTGRES_USER=recallfarm POSTGRES_DB=recallfarm \
  PITR_TEST_CERTS="$(hostpath "$CERTS")" BACKUP_DIR="$(hostpath "$BK")" PITR_FULL_EVERY_DAYS=7
# Secrets du depot dans un FICHIER (comme en production), pas dans l'environnement des conteneurs.
CIPHER_PASS="$(rnd)$(rnd)"
( umask 022; printf '[global]
repo1-s3-key-secret=%s
repo1-cipher-pass=%s
' "$PITR_S3_KEY_SECRET" "$CIPHER_PASS" > "$T/pgbackrest.secrets" )
export PITR_SECRETS_FILE="$(hostpath "$T")/pgbackrest.secrets"
D=(docker compose -p rfpitr -f docker-compose.yml -f docker-compose.pitr.yml -f infra/postgres/pitr-test/docker-compose.test.yml)
cleanup() {
  "${D[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  [ "$CREATED_ENV" = 0 ] || rm -f .env
  rm -rf "$T"
}
trap cleanup EXIT
log() { echo "[test-pitr] $*"; }
ko() { echo "[test-pitr] ECHEC : $*" >&2; exit 1; }
sql() { "${D[@]}" exec -T postgres psql -U recallfarm -d recallfarm -At -v ON_ERROR_STOP=1 -c "$1"; }

log "certificat TLS auto-signe pour MinIO"
docker run --rm -v "$(hostpath "$CERTS"):/c" "$(rf_pg_image)" \
  openssl req -x509 -newkey rsa:2048 -nodes -keyout /c/private.key -out /c/public.crt -days 2 -subj "/CN=minio" -addext "subjectAltName=DNS:minio" >/dev/null 2>&1
chmod 644 "$CERTS"/*

log "construction de l'image postgres+pgBackRest et demarrage"
"${D[@]}" build postgres 2>&1 | tail -2
"${D[@]}" up -d minio >/dev/null
for _ in $(seq 1 30); do "${D[@]}" exec -T minio curl -skf https://localhost:9000/minio/health/live >/dev/null 2>&1 && break; sleep 1; done
"${D[@]}" up -d postgres pgbackrest 2>&1 | tail -3
log "attente de la premiere sauvegarde complete automatique (stanza, check, backup full, verify)"
for _ in $(seq 1 90); do
  n=$("${D[@]}" exec -T pgbackrest sh -c 'pgbackrest --stanza=recallfarm info --output=json 2>/dev/null | jq "[.[0].backup[]?] | length"' 2>/dev/null || echo 0)
  [ "${n:-0}" -ge 1 ] && break; sleep 3
done
[ "${n:-0}" -ge 1 ] || { "${D[@]}" logs pgbackrest | tail -30; ko "aucune sauvegarde complete apres 4,5 min"; }
"${D[@]}" exec -T pgbackrest sh -c 'pgbackrest --stanza=recallfarm info --output=json > /tmp/info.json; jq -c "{cipher: .[0].cipher, status: .[0].status.message, backups: [.[0].backup[] | {type: .type, label: .label}]}" /tmp/info.json'
CIPHER=$("${D[@]}" exec -T pgbackrest jq -r '.[0].cipher' /tmp/info.json)
[ "$CIPHER" = aes-256-cbc ] || ko "depot non chiffre en aes-256-cbc (cipher=$CIPHER)"
# objet brut dans MinIO : un depot chiffre commence par "Salted__" ; un depot en clair contiendrait "[backrest]"
docker cp rfpitr-minio-1:/data/rf-pitr "$(hostpath "$T")/objs" >/dev/null || ko "copie des objets MinIO impossible"
grep -rqa "Salted__" "$T/objs" || ko "aucun objet chiffre (Salted__) dans le depot S3"
if grep -rqa "\[backrest\]" "$T/objs"; then ko "backup.info lisible en clair dans le depot S3"; fi
log "depot S3 verifie : cipher=$CIPHER, objets bruts chiffres (Salted__), aucun fichier de controle en clair"

# metriques ecrites par le sidecar pour node-exporter (alertes PitrArchiveFailing / PitrBackupStale)
for _ in $(seq 1 30); do grep -q '^rf_pitr_backups_count [1-9]' "$BK/.metrics/recallfarm_pitr.prom" 2>/dev/null && break; sleep 2; done
grep -q '^rf_pitr_backups_count [1-9]' "$BK/.metrics/recallfarm_pitr.prom" || ko "metriques PITR absentes"
log "metriques du sidecar : $(grep -v '^#' "$BK/.metrics/recallfarm_pitr.prom" | tr '
' ' ')"
# role applicatif (ADR-012) : l'API ne peut PAS lire le fichier de secrets de pgBackRest (pg_read_file refuse), le superutilisateur d'exploitation le peut
if "${D[@]}" exec -T -e PGPASSWORD="$RF_APP_PASSWORD" postgres psql -X -At -h 127.0.0.1 -U rf_app -d recallfarm -c "SELECT pg_read_file('/etc/pgbackrest/pgbackrest.conf')" >/dev/null 2>&1; then ko "rf_app lit le fichier de secrets de pgBackRest"; fi
"${D[@]}" exec -T postgres psql -X -At -U recallfarm -d recallfarm -c "SELECT length(pg_read_file('/etc/pgbackrest/pgbackrest.conf')) > 0" | grep -q t || ko "contre-epreuve : le superutilisateur doit pouvoir lire le fichier"
log "role applicatif : pg_read_file du fichier de secrets pgBackRest REFUSE a rf_app (permis au superutilisateur d'exploitation)"
log "ecritures : A, instant T, B"
sql "CREATE TABLE pitr_probe (id int PRIMARY KEY, note text, written_at timestamptz DEFAULT clock_timestamp())" >/dev/null
sql "INSERT INTO pitr_probe VALUES (1, 'A avant T')" >/dev/null
sleep 3
TARGET=$(sql "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00'")
sleep 3
sql "INSERT INTO pitr_probe VALUES (2, 'B apres T')" >/dev/null
log "T = $TARGET ; lignes avant sinistre : $(sql "SELECT string_agg(id::text || ':' || note, ' | ' ORDER BY id) FROM pitr_probe")"
sql "SELECT pg_switch_wal()" >/dev/null
for _ in $(seq 1 30); do
  [ "$(sql "SELECT (last_archived_wal >= pg_walfile_name(pg_current_wal_lsn() - 1)) FROM pg_stat_archiver")" = t ] && break; sleep 2
done

log "mesure du RPO reel : ligne C, SANS pg_switch_wal, delai jusqu'a l'archivage du segment qui la contient"
sql "SELECT pg_switch_wal()" >/dev/null; sleep 2     # segment neuf : on mesure le declenchement par archive_timeout seul
COMMIT_EPOCH=$(sql "INSERT INTO pitr_probe VALUES (3, 'C mesure RPO') RETURNING extract(epoch FROM clock_timestamp())")
SEG=$(sql "SELECT pg_walfile_name(pg_current_wal_insert_lsn())")
for _ in $(seq 1 60); do
  [ "$(sql "SELECT (last_archived_wal >= '$SEG')::int FROM pg_stat_archiver")" = 1 ] && break; sleep 2
done
ARCH_EPOCH=$(sql "SELECT extract(epoch FROM last_archived_time) FROM pg_stat_archiver")
RPO=$(python3 -c "print(round($ARCH_EPOCH - $COMMIT_EPOCH, 1))" 2>/dev/null || awk "BEGIN{printf \"%.1f\", $ARCH_EPOCH - $COMMIT_EPOCH}")
log "RPO observe : la ligne C est devenue recuperable $RPO s apres son commit (archive_timeout=60)"

log "SINISTRE : arret et destruction du volume de donnees (perte totale de la base)"
"${D[@]}" rm -sf postgres pgbackrest >/dev/null
docker volume rm "$PGDATA_VOLUME" >/dev/null

log "restauration PITR a T=$TARGET dans un volume vierge"
S=$(date +%s)
"${D[@]}" run --rm --no-deps -T -u postgres --entrypoint pgbackrest postgres --stanza=recallfarm \
  --type=time "--target=$TARGET" --target-action=promote restore 2>&1 | tail -3
"${D[@]}" up -d postgres >/dev/null
for _ in $(seq 1 60); do [ "$(sql "SELECT pg_is_in_recovery()" 2>/dev/null || echo t)" = f ] && break; sleep 2; done
RTO=$(( $(date +%s) - S ))
[ "$(sql "SELECT pg_is_in_recovery()")" = f ] || { "${D[@]}" logs postgres | tail -20; ko "la base n'est pas sortie de la restauration"; }
ROWS=$(sql "SELECT string_agg(id::text || ':' || note, ' | ' ORDER BY id) FROM pitr_probe")
log "apres restauration (RTO mesure ici : $RTO s) : $ROWS"
MARK="$("${D[@]}" exec -T postgres cat /var/lib/postgresql/data/PG_GLIBC)"
[ "$MARK" = "$("${D[@]}" exec -T postgres sh -c 'ldd --version | head -1 | grep -o "[0-9.]*$"')" ] || ko "le marqueur PG_GLIBC doit revenir avec la restauration PITR (recu '$MARK')"
log "marqueur PG_GLIBC restaure par pgBackRest : $MARK (le volume restaure demarre sans RF_COLLATION_MIGRATION)"
[ "$ROWS" = "1:A avant T" ] || ko "attendu uniquement la ligne A ; recu : $ROWS"
[ "$(sql "SELECT count(*) FROM pitr_probe WHERE id = 2")" = 0 ] || ko "la ligne B (posterieure a T) est presente"
log "OK : ligne A presente, lignes B et C absentes (posterieures a T) ; timeline $(sql "SELECT timeline_id FROM pg_control_checkpoint()")"
