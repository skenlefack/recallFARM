#!/bin/sh
# A lancer apres TOUTE restauration (dump, PITR, retour arriere d'image) AVANT de redemarrer api/worker/gateway (RG-SYN-01).
# Une restauration fait reculer sync_version_seq : un appareil qui a deja tire des versions plus hautes que le point restaure
# sauterait les nouvelles ecritures. On avance donc la sequence d'une marge qui depasse toute version deja distribuee.
#   docker compose exec -T -e PGUSER=recallfarm -e PGDATABASE=recallfarm postgres sh < infra/scripts/post-restore-sync-seq.sh
# SYNC_SEQ_MARGIN (defaut 1000000000 = 10^9, tres au-dessus de tout ce qui a pu etre distribue depuis la derniere
# sauvegarde) ; SYNC_SEQ_MIN : plus haute version connue distribuee (journal, derniere metrique), si on la possede.
# La sequence est un bigint (9,2e18) : la marge ne la menace pas. A defaut de marge sure : forcer un pull complet des appareils.
set -eu
MARGIN="${SYNC_SEQ_MARGIN:-1000000000}"
MIN="${SYNC_SEQ_MIN:-0}"
case "$MARGIN$MIN" in *[!0-9]*|"") echo "SYNC_SEQ_MARGIN et SYNC_SEQ_MIN doivent etre des entiers" >&2; exit 1 ;; esac
[ "$MARGIN" -ge 1 ] 2>/dev/null || { echo "SYNC_SEQ_MARGIN doit etre >= 1 (marge nulle = les appareils sauteraient des ecritures)" >&2; exit 1; }
NEW=$(psql -X -At -v ON_ERROR_STOP=1 -c "SELECT setval('sync_version_seq', GREATEST(last_value, ${MIN}) + ${MARGIN}) FROM sync_version_seq") \
  || { echo "ECHEC : sequence sync_version_seq introuvable ou inaccessible" >&2; exit 1; }
echo "sync_version_seq avancee a ${NEW} (marge ${MARGIN})"
