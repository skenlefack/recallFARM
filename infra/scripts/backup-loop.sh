#!/bin/sh
# Sauvegarde quotidienne de la base (profil docker compose "backup") : appelle backup.sh toutes les 24 h.
# Restauration et preuve : restore-verify.sh ; procedure : docs/DEPLOIEMENT.md §6.
set -u
while true; do
  /bin/sh /scripts/backup.sh || echo "[backup] ECHEC (voir ci-dessus)" >&2
  sleep 86400
done
