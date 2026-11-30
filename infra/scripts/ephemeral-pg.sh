#!/usr/bin/env bash
# Execute une verification de restauration dans un PostgreSQL/PostGIS EPHEMERE et ISOLE (docker run --rm,
# --network none, memoire bornee), jamais sur la base de production (dossier 15 §7, RB-05/RB-06).
#   ephemeral-pg.sh verify <recallfarm-....bundle[.enc]>   # restore-verify.sh dans le conteneur jetable
#   ephemeral-pg.sh selftest                               # test-backup-restore.sh (cas nominal + echecs)
# Variables : BACKUP_PASSPHRASE_FILE (chemin HOTE, archive chiffree), MIN_MIGRATIONS, RESTORE_PG_IMAGE
#   (defaut : image de production, epinglee par condensat, meme version majeure que la production), RESTORE_MEM (1g),
#   BACKUP_METRICS_DIR (chemin hote ; defaut <dossier de l'archive>/.metrics) pour la metrique de drill.
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash sous Windows : ne pas convertir les chemins passes a docker
umask 077
HERE="$(cd "$(dirname "$0")" && pwd)"
hostpath() { (cd "$1" && (pwd -W 2>/dev/null || pwd)); }
IMAGE="${RESTORE_PG_IMAGE:-postgis/postgis:16-3.5@sha256:94146ac37bc61e2322f88016056c5920729cb8c64c8542ed590af8fc2abdac07}"
NAME="rf-restore-eph-$$"
MODE="${1:?usage: ephemeral-pg.sh verify <fichier> | selftest}"
ARGS=(-v "$(hostpath "$HERE"):/scripts:ro")
INNER=()
case "$MODE" in
  verify)
    FILE="${2:?fichier archive requis}"
    [ -f "$FILE" ] || { echo "fichier introuvable : $FILE" >&2; exit 1; }
    BDIR="$(hostpath "$(dirname "$FILE")")"
    ARGS+=(-v "$BDIR:/backups:ro")
    INNER=(sh /scripts/restore-verify.sh "/backups/$(basename "$FILE")")
    if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ]; then
      PDIR="$(hostpath "$(dirname "$BACKUP_PASSPHRASE_FILE")")"
      ARGS+=(-v "$PDIR/$(basename "$BACKUP_PASSPHRASE_FILE"):/run/backup.pass:ro" -e BACKUP_PASSPHRASE_FILE=/run/backup.pass)
    fi ;;
  selftest) INNER=(sh /scripts/test-backup-restore.sh) ;;
  *) echo "mode inconnu : $MODE" >&2; exit 1 ;;
esac

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

PW=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
docker run -d --name "$NAME" --network none --memory "${RESTORE_MEM:-1g}" \
  -e POSTGRES_PASSWORD="$PW" -e POSTGRES_HOST_AUTH_METHOD=trust \
  "${ARGS[@]}" "$IMAGE" >/dev/null
# pg_isready en TCP : vrai seulement apres l'initialisation (le serveur temporaire n'ecoute que sur socket)
for _ in $(seq 1 90); do
  docker exec "$NAME" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$NAME" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 || { echo "PostgreSQL jetable non demarre" >&2; exit 1; }
START=$(date +%s)
RC=0
docker exec -e PGUSER=postgres -e PGHOST=127.0.0.1 -e RESTORE_TARGET_EPHEMERAL=1 \
  -e MIN_MIGRATIONS="${MIN_MIGRATIONS:-1}" "$NAME" "${INNER[@]}" || RC=$?
# Metrique de drill (alerte RestoreDrillStale). Ecrite par un conteneur ROOT sur le montage : .metrics appartient a l'uid du
# sidecar (999, 755) et l'operateur qui lance ce script n'y a pas le droit d'ecrire. Un echec d'ECRITURE de la metrique n'est
# jamais fatal (avertissement) ; un echec de la VERIFICATION, lui, reste fatal (RC).
write_drill_metric() {
  local mdir="${BACKUP_METRICS_DIR:-$(dirname "$FILE")/.metrics}"
  mkdir -p "$mdir" 2>/dev/null || true
  [ -d "$mdir" ] || return 1
  docker run --rm --network none --entrypoint sh -v "$(hostpath "$mdir"):/m"     -e TS="$(date +%s)" -e DUR="$(( $(date +%s) - START ))" "$IMAGE" -c     'umask 022; printf "# TYPE rf_restore_verify_last_success_timestamp_seconds gauge
rf_restore_verify_last_success_timestamp_seconds %s
# TYPE rf_restore_verify_last_duration_seconds gauge
rf_restore_verify_last_duration_seconds %s
" "$TS" "$DUR" > /m/recallfarm_restore_verify.prom.tmp && mv /m/recallfarm_restore_verify.prom.tmp /m/recallfarm_restore_verify.prom'
}
if [ "$MODE" = verify ] && [ "$RC" = 0 ]; then
  write_drill_metric >/dev/null 2>&1 || echo "ATTENTION : metrique de drill non ecrite (RestoreDrillStale pourrait se declencher a tort)" >&2
fi
exit "$RC"
