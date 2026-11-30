# PostgreSQL 16 + PostGIS 3.5 + pgBackRest (archivage continu des WAL, sauvegardes, PITR). ADR-012.
# Base epinglee par CONDENSAT (reproductible, aucune derive silencieuse) : meme image que docker-compose.yml.
# Pour la mettre a jour : docker pull postgis/postgis:16-3.5 puis reporter le nouveau condensat ici, dans
# docker-compose.yml, ephemeral-pg.sh et les workflows (ADR-012 : plan de mise a jour et de retour).
ARG BASE_IMAGE=postgis/postgis:16-3.5@sha256:94146ac37bc61e2322f88016056c5920729cb8c64c8542ed590af8fc2abdac07
FROM ${BASE_IMAGE}

# pgBackRest >= 2.46 (seul a gerer PostgreSQL 16) et jq. Le script suit la distribution REELLE de la base :
#  - bullseye (Debian 11, fin de vie : cas de postgis 16-3.5 aujourd'hui) : les depots standard ne sont plus servis, on
#    pointe sur archive.debian.org et apt-archive.postgresql.org (cle PGDG verifiee par son empreinte) ;
#  - toute distribution maintenue : depots deja configures dans l'image, rien d'a-cote.
# curl et gnupg ne restent pas dans l'image.
RUN set -eux; \
    . /etc/os-release; \
    if [ "${VERSION_CODENAME}" = bullseye ]; then \
      rm -f /etc/apt/sources.list.d/pgdg.list; \
      printf 'deb http://archive.debian.org/debian bullseye main\ndeb http://archive.debian.org/debian-security bullseye-security main\n' > /etc/apt/sources.list; \
      apt-get -o Acquire::Check-Valid-Until=false update; \
      apt-get install -y --no-install-recommends ca-certificates curl gnupg; \
      curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /tmp/pgdg.asc; \
      gpg --show-keys --with-colons /tmp/pgdg.asc | grep -q '^fpr:::::::::B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8:'; \
      gpg --dearmor < /tmp/pgdg.asc > /usr/share/keyrings/pgdg.gpg; rm -f /tmp/pgdg.asc; \
      echo "deb [signed-by=/usr/share/keyrings/pgdg.gpg] https://apt-archive.postgresql.org/pub/repos/apt bullseye-pgdg main" > /etc/apt/sources.list.d/pgdg.list; \
      apt-get -o Acquire::Check-Valid-Until=false update; \
      apt-get install -y --no-install-recommends pgbackrest jq; \
      apt-get purge -y --auto-remove curl gnupg; \
    else \
      apt-get update; \
      apt-get install -y --no-install-recommends pgbackrest jq; \
    fi; \
    pgbackrest version; \
    rm -rf /var/lib/apt/lists/*; \
    mkdir -p /tmp/pgbackrest /etc/pgbackrest; \
    chown postgres:postgres /tmp/pgbackrest /etc/pgbackrest

# Pas de pgbackrest.conf : toute la configuration vient des variables PGBACKREST_* (docker-compose.pitr.yml),
# donc aucun secret dans l'image ni dans le depot. L'utilisateur reste `postgres` (non root) via l'entrypoint de l'image.
