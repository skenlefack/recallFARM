#!/bin/sh
# Sauvegarde logique quotidienne (profil docker compose "backup") : backup.sh toutes les 24 h.
# Un echec est journalise ET expose en metrique (rf_backup_last_attempt_success, alerte BackupStale).
# Restauration et preuve : make restore-verify ; procedure : docs/DEPLOIEMENT.md §6.
set -u
# docker stop envoie TERM au PID 1 : on le relaie a la sauvegarde en cours pour que son nettoyage s'execute.
CHILD=""
trap '[ -z "$CHILD" ] || kill -TERM "$CHILD" 2>/dev/null; wait; exit 143' TERM INT
while true; do
  /bin/sh /scripts/backup.sh & CHILD=$!
  wait "$CHILD" || echo "[backup] ECHEC (voir ci-dessus) : nouvelle tentative dans 24 h" >&2
  CHILD=""
  sleep 86400 & wait $!
done
