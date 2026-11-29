#!/bin/sh
# Planificateur pgBackRest (sidecar du service postgres, utilisateur postgres, pas root).
#   - cree la stanza au premier demarrage (idempotent), verifie l'archivage (`check`)
#   - sauvegarde COMPLETE au premier demarrage puis tous les PITR_FULL_EVERY_DAYS (7), DIFFERENTIELLE chaque jour
#   - `verify` du depot apres chaque sauvegarde complete et au moins chaque semaine
#   - metriques (textfile node-exporter) : age de la derniere sauvegarde, etat de l'archivage WAL
# La retention (35 jours, dossier 15 §7) est appliquee par pgBackRest (repo1-retention-full-type=time).
# Configuration : variables PGBACKREST_* ; jamais de secret dans ce script.
set -u
umask 022
STANZA="${PGBACKREST_STANZA:-recallfarm}"
FULL_EVERY=$(( ${PITR_FULL_EVERY_DAYS:-7} * 86400 ))
DIFF_EVERY=86400
VERIFY_EVERY=604800
M="${PITR_METRICS_DIR:-/metrics}"
SOCK="${PGBACKREST_PG1_SOCKET_PATH:-/var/run/postgresql}"
PGU="${PGBACKREST_PG1_USER:-postgres}"
LAST_VERIFY=0
log() { echo "[pitr] $(date -u +%FT%TZ) $*"; }
psqlq() { psql -X -At -h "$SOCK" -U "$PGU" -d postgres -c "$1"; }

metrics() { # ecrit le fichier de metriques ; $1 = succes de la derniere operation (1/0)
  mkdir -p "$M" 2>/dev/null || return 0
  info=$(pgbackrest --stanza="$STANZA" info --output=json 2>/dev/null || echo '[]')
  last=$(echo "$info" | jq -r '[.[0].backup[]?.timestamp.stop] | max // 0')
  lastfull=$(echo "$info" | jq -r '[.[0].backup[]? | select(.type=="full") | .timestamp.stop] | max // 0')
  nb=$(echo "$info" | jq -r '[.[0].backup[]?] | length')
  failing=$(psqlq "SELECT CASE WHEN last_failed_time IS NOT NULL AND (last_archived_time IS NULL OR last_failed_time > last_archived_time) THEN 1 ELSE 0 END FROM pg_stat_archiver" 2>/dev/null || echo 1)
  archived=$(psqlq "SELECT archived_count FROM pg_stat_archiver" 2>/dev/null || echo 0)
  {
    echo "# TYPE rf_pitr_last_backup_timestamp_seconds gauge"
    echo "rf_pitr_last_backup_timestamp_seconds ${last:-0}"
    echo "# TYPE rf_pitr_last_full_backup_timestamp_seconds gauge"
    echo "rf_pitr_last_full_backup_timestamp_seconds ${lastfull:-0}"
    echo "# TYPE rf_pitr_backups_count gauge"
    echo "rf_pitr_backups_count ${nb:-0}"
    echo "# TYPE rf_pitr_archive_failing gauge"
    echo "rf_pitr_archive_failing ${failing:-1}"
    echo "# TYPE rf_pitr_wal_archived_total counter"
    echo "rf_pitr_wal_archived_total ${archived:-0}"
    echo "# TYPE rf_pitr_last_verify_timestamp_seconds gauge"
    echo "rf_pitr_last_verify_timestamp_seconds ${LAST_VERIFY}"
    echo "# TYPE rf_pitr_last_operation_success gauge"
    echo "rf_pitr_last_operation_success ${1:-1}"
  } > "$M/recallfarm_pitr.prom.tmp" && mv "$M/recallfarm_pitr.prom.tmp" "$M/recallfarm_pitr.prom"
}

log "attente de PostgreSQL"
until pg_isready -q -h "$SOCK"; do sleep 2; done
OP=1
pgbackrest --stanza="$STANZA" stanza-create || { log "ECHEC stanza-create"; OP=0; }
pgbackrest --stanza="$STANZA" check || { log "ECHEC check (archivage WAL ?)"; OP=0; }

while true; do
  now=$(date +%s)
  info=$(pgbackrest --stanza="$STANZA" info --output=json 2>/dev/null || echo '[]')
  last=$(echo "$info" | jq -r '[.[0].backup[]?.timestamp.stop] | max // 0')
  lastfull=$(echo "$info" | jq -r '[.[0].backup[]? | select(.type=="full") | .timestamp.stop] | max // 0')
  type=""
  if [ "${lastfull:-0}" = 0 ] || [ $((now - lastfull)) -ge "$FULL_EVERY" ]; then type=full
  elif [ $((now - last)) -ge "$DIFF_EVERY" ]; then type=diff; fi
  if [ -n "$type" ]; then
    log "sauvegarde $type"
    if pgbackrest --stanza="$STANZA" --type="$type" backup; then OP=1; else log "ECHEC sauvegarde $type"; OP=0; fi
  fi
  if [ "$type" = full ] || [ $((now - LAST_VERIFY)) -ge "$VERIFY_EVERY" ]; then
    if pgbackrest --stanza="$STANZA" verify; then LAST_VERIFY=$(date +%s); else log "ECHEC verify"; OP=0; fi
  fi
  metrics "$OP"
  # metriques a la minute (etat de l'archivage), decision de sauvegarde toutes les 10 minutes
  i=0; while [ "$i" -lt 10 ]; do sleep 60; metrics "$OP"; i=$((i+1)); done
done
