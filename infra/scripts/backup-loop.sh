#!/bin/sh
# Sauvegarde logique quotidienne (profil docker compose "backup") : backup.sh toutes les 24 h.
# Un echec est journalise ET expose en metrique (rf_backup_last_attempt_success, alerte BackupStale).
# Restauration et preuve : make restore-verify ; procedure : docs/DEPLOIEMENT.md §6.
set -u
while true; do
  /bin/sh /scripts/backup.sh || echo "[backup] ECHEC (voir ci-dessus) : nouvelle tentative dans 24 h" >&2
  sleep 86400
done
