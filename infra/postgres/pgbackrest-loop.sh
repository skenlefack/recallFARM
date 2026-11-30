#!/bin/sh
# Planificateur pgBackRest (sidecar du service postgres, utilisateur postgres, pas root).
#   - cree la stanza au premier demarrage (idempotent), verifie l'archivage (`check`)
#   - sauvegarde COMPLETE au premier demarrage puis tous les PITR_FULL_EVERY_DAYS (7), DIFFERENTIELLE chaque jour
#   - `verify` du DERNIER jeu apres chaque sauvegarde complete et au moins chaque semaine
#   - metriques (textfile node-exporter) : age de la derniere sauvegarde, etat de l'archivage WAL, resultat du verify
# La retention (35 jours, dossier 15 §7) est appliquee par pgBackRest (repo1-retention-full-type=time).
# Configuration : variables PGBACKREST_* ; jamais de secret dans ce script.
set -u
umask 022
STANZA="${PGBACKREST_STANZA:-recallfarm}"
FULL_EVERY=$(( ${PITR_FULL_EVERY_DAYS:-7} * 86400 ))
DIFF_EVERY=86400
VERIFY_EVERY=604800
M="${PITR_METRICS_DIR:-/metrics}"
PROM="$M/recallfarm_pitr.prom"
SOCK="${PGBACKREST_PG1_SOCKET_PATH:-/var/run/postgresql}"
PGU="${PGBACKREST_PG1_USER:-postgres}"
LAST=0; LASTFULL=0; NB=0; LABEL=""
LAST_VERIFY_OK=0; LAST_VERIFY_TRY=0; VERIFY_FAILING=0; OP=1
# le dernier verify reussi survit a un redemarrage du sidecar
[ -r "$PROM" ] && LAST_VERIFY_OK=$(sed -n 's/^rf_pitr_last_verify_timestamp_seconds //p' "$PROM" | head -1)
[ -n "$LAST_VERIFY_OK" ] || LAST_VERIFY_OK=0
log() { echo "[pitr] $(date -u +%FT%TZ) $*"; }
psqlq() { psql -X -At -h "$SOCK" -U "$PGU" -d postgres -c "$1"; }

# Un seul appel `info` (S3) par decision : en cas d'echec transitoire on GARDE les valeurs precedentes et on saute le cycle.
refresh_info() {
  info=$(pgbackrest --stanza="$STANZA" info --output=json 2>/dev/null) || return 1
  echo "$info" | jq -e . >/dev/null 2>&1 || return 1
  LAST=$(echo "$info" | jq -r '[.[0].backup[]?.timestamp.stop] | max // 0')
  LASTFULL=$(echo "$info" | jq -r '[.[0].backup[]? | select(.type=="full") | .timestamp.stop] | max // 0')
  NB=$(echo "$info" | jq -r '[.[0].backup[]?] | length')
  LABEL=$(echo "$info" | jq -r '[.[0].backup[]?.label] | last // ""')
  return 0
}

metrics() { # ecrit le fichier de metriques (etat de l'archivage lu a chaque appel, sauvegardes depuis le dernier info)
  mkdir -p "$M" 2>/dev/null || return 0
  failing=$(psqlq "SELECT CASE WHEN last_failed_time IS NOT NULL AND (last_archived_time IS NULL OR last_failed_time > last_archived_time) THEN 1 ELSE 0 END FROM pg_stat_archiver" 2>/dev/null || echo 1)
  archived=$(psqlq "SELECT archived_count FROM pg_stat_archiver" 2>/dev/null || echo 0)
  {
    echo "# TYPE rf_pitr_last_backup_timestamp_seconds gauge"
    echo "rf_pitr_last_backup_timestamp_seconds ${LAST:-0}"
    echo "# TYPE rf_pitr_last_full_backup_timestamp_seconds gauge"
    echo "rf_pitr_last_full_backup_timestamp_seconds ${LASTFULL:-0}"
    echo "# TYPE rf_pitr_backups_count gauge"
    echo "rf_pitr_backups_count ${NB:-0}"
    echo "# TYPE rf_pitr_archive_failing gauge"
    echo "rf_pitr_archive_failing ${failing:-1}"
    echo "# TYPE rf_pitr_wal_archived_total counter"
    echo "rf_pitr_wal_archived_total ${archived:-0}"
    echo "# TYPE rf_pitr_last_verify_timestamp_seconds gauge"
    echo "rf_pitr_last_verify_timestamp_seconds ${LAST_VERIFY_OK}"
    echo "# TYPE rf_pitr_verify_failing gauge"
    echo "rf_pitr_verify_failing ${VERIFY_FAILING}"
    echo "# TYPE rf_pitr_last_operation_success gauge"
    echo "rf_pitr_last_operation_success ${OP}"
  } > "$PROM.tmp" && mv "$PROM.tmp" "$PROM"
}

log "attente de PostgreSQL"
until pg_isready -q -h "$SOCK"; do sleep 2; done
pgbackrest --stanza="$STANZA" stanza-create || { log "ECHEC stanza-create"; OP=0; }
pgbackrest --stanza="$STANZA" check || { log "ECHEC check (archivage WAL ?)"; OP=0; }

while true; do
  now=$(date +%s)
  if refresh_info; then
    type=""
    if [ "${LASTFULL:-0}" = 0 ] || [ $((now - LASTFULL)) -ge "$FULL_EVERY" ]; then type=full
    elif [ $((now - LAST)) -ge "$DIFF_EVERY" ]; then type=diff; fi
    if [ -n "$type" ]; then
      log "sauvegarde $type"
      if pgbackrest --stanza="$STANZA" --type="$type" backup; then OP=1; else log "ECHEC sauvegarde $type"; OP=0; fi
      refresh_info || true
    fi
    # Un verify en echec n'est relance qu'a distance (6 h) : pas de relecture S3 toutes les 10 min ; une NOUVELLE complete le relance aussitot.
    RETRY_OK=1
    [ "$VERIFY_FAILING" = 1 ] && [ "$type" != full ] && [ $((now - LAST_VERIFY_TRY)) -lt 21600 ] && RETRY_OK=0
    if [ "$RETRY_OK" = 1 ] && { [ "$type" = full ] || [ $((now - LAST_VERIFY_OK)) -ge "$VERIFY_EVERY" ]; }; then
      LAST_VERIFY_TRY=$now
      # verify du DERNIER jeu seulement (pas de relecture de tout le depot depuis S3)
      if [ -n "$LABEL" ] && pgbackrest --stanza="$STANZA" --set="$LABEL" verify; then
        LAST_VERIFY_OK=$(date +%s); VERIFY_FAILING=0
      else
        log "ECHEC verify (jeu '$LABEL')"; VERIFY_FAILING=1
      fi
    fi
  else
    log "pgbackrest info a echoue : cycle saute (pas de decision de sauvegarde sur des donnees absentes)"
  fi
  metrics
  # metriques a la minute (etat de l'archivage, local), decision de sauvegarde toutes les 10 minutes
  i=0; while [ "$i" -lt 10 ]; do sleep 60; metrics; i=$((i+1)); done
done
