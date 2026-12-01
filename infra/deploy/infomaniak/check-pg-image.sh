#!/usr/bin/env bash
# Garde de deploiement (ADR-012, revue B1 + contre-revue CM1) : refuse de poursuivre tant que le VOLUME de donnees postgres a ete cree
# sous une autre glibc que celle de la nouvelle image (marqueur PG_GLIBC), ou n'a pas de marqueur (cree avant le verrou = Debian 11).
# Se fonde sur le volume et la glibc, PAS sur le nom de l'image ni sur les conteneurs en marche : couvre une pile arretee, une image
# renommee (postgres-pitr:16-3.5...), un volume sans conteneur. A executer SUR LE SERVEUR apres le transfert de l'image :
#   PGDATA_VOLUME=<volume> [PGDATA_VOLUME_EXPLICIT=1 si defini dans le .env] [RF_MIGRATION_IN_PROGRESS=1 si dans le .env] PG_DEB12_MIGRATED=0|1 bash check-pg-image.sh <image-postgres-a-deployer>
# PG_DEB12_MIGRATED=1 : la procedure DEPLOIEMENT 6.5 est faite ou maitrisee. rf-entrypoint (image) est le dernier verrou.
set -euo pipefail
NEW="${1:?image postgres a deployer}"; VOL="${PGDATA_VOLUME:-recallfarm_pgdata}"
# RF_MIGRATION_IN_PROGRESS=1 dans le .env (pose en A.1 / B.0 de DEPLOIEMENT 6.5, retire en A.11 / B.6) : migration en cours, aucun deploiement normal.
# Jamais contournable par PG_DEB12_MIGRATED ; --files-only (qui ne lance pas cette garde) reste possible.
if [ "${RF_MIGRATION_IN_PROGRESS:-0}" = 1 ]; then
  echo "[check-pg-image] REFUS : RF_MIGRATION_IN_PROGRESS=1 dans le .env : migration en cours (DEPLOIEMENT 6.5). Terminer la migration et retirer la variable ; --files-only reste possible." >&2
  exit 4
fi
if ! docker volume inspect "$VOL" >/dev/null 2>&1; then
  # PGDATA_VOLUME defini dans le .env mais volume absent : une migration (chemin A) est EN COURS, pas un premier deploiement. Un deploy.sh normal
  # ferait demarrer migrate et l'api sur une base VIDE avant le pg_restore. Jamais contournable par PG_DEB12_MIGRATED.
  if [ "${PGDATA_VOLUME_EXPLICIT:-0}" = 1 ]; then
    echo "[check-pg-image] REFUS : PGDATA_VOLUME=$VOL est defini dans le .env mais ce volume n'existe pas : migration en cours (DEPLOIEMENT 6.5). Ne pas lancer deploy.sh normal avant la fin de la migration ; utiliser --files-only pour livrer les fichiers." >&2
    exit 4
  fi
  echo "[check-pg-image] volume $VOL absent : premier deploiement, rien a proteger."; exit 0
fi
HAS="$(docker run --rm -v "$VOL:/d:ro" --entrypoint sh "$NEW" -c 'test -s /d/PG_VERSION && echo oui || echo non')"
if [ "$HAS" = non ]; then echo "[check-pg-image] volume $VOL vide : rien a proteger."; exit 0; fi
GL="$(docker run --rm --entrypoint sh "$NEW" -c 'ldd --version | head -1 | grep -o "[0-9.]*$"')"
M="$(docker run --rm -v "$VOL:/d:ro" --entrypoint sh "$NEW" -c 'cat /d/PG_GLIBC 2>/dev/null || true')"
if [ "$M" = "$GL" ]; then echo "[check-pg-image] ok : volume $VOL cree sous glibc $M, image en glibc $GL."; exit 0; fi
if [ "${PG_DEB12_MIGRATED:-0}" = 1 ]; then
  echo "[check-pg-image] volume $VOL en glibc '${M:-inconnue}', image en $GL, PG_DEB12_MIGRATED=1 fourni : on poursuit sous votre responsabilite." >&2; exit 0
fi
echo "[check-pg-image] REFUS : le volume $VOL a ete cree sous glibc '${M:-inconnue (marqueur absent : Debian 11)}', la nouvelle image est en glibc $GL (index de texte a refaire)." >&2
echo "[check-pg-image] Suivre docs/DEPLOIEMENT.md 6.5 (chemin A : volume neuf), puis relancer avec PG_DEB12_MIGRATED=1." >&2
exit 3
