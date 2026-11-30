# PostgreSQL 16 + PostGIS 3.5 + pgBackRest (archivage continu des WAL, sauvegardes, PITR). ADR-012.
# Base Debian 12 (bookworm, glibc 2.36, maintenue) : image officielle postgres:16-bookworm epinglee par CONDENSAT.
# Aucune image postgis/postgis n'existe en bookworm pour PostGIS 3.5 (16-3.5 est bullseye) : PostGIS vient de PGDG.
# PGDG ne sert plus que PostGIS 3.7 sur bookworm ; la 3.5.3 est dans apt-archive.postgresql.org. On l'y prend a
# version exacte (meme version d'extension que la production actuelle : pas de ALTER EXTENSION UPDATE a risque).
# Mise a jour : docker pull postgres:16-bookworm, reporter le condensat ici, dans docker-compose.yml, ephemeral-pg.sh
# et les workflows, puis rejouer infra/scripts/test-image-upgrade.sh (ADR-012).
ARG BASE_IMAGE=postgres:16-bookworm@sha256:cd0e9518bda5f2ea667ff84d22795d089720c883f288e215d97ce57437e8ef37
FROM ${BASE_IMAGE}

ARG POSTGIS_VERSION=3.5.3+dfsg-2.pgdg12+1

# PostGIS (version exacte, depot d'archive PGDG, cle deja approuvee dans l'image de base), pgBackRest (>= 2.46,
# seul a gerer PostgreSQL 16 ; version du depot PGDG courant) et jq. L'archive n'est utilisee QUE pour postgis :
# priorite basse (100) sauf pour ces deux paquets (1001).
RUN set -eux; \
    . /etc/os-release; test "${VERSION_CODENAME}" = bookworm; \
    apt-get update; apt-get -y upgrade; apt-get install -y --no-install-recommends ca-certificates; \
    echo "deb [signed-by=/usr/local/share/keyrings/postgres.gpg.asc] https://apt-archive.postgresql.org/pub/repos/apt bookworm-pgdg-archive main" > /etc/apt/sources.list.d/pgdg-archive.list; \
    { echo "Package: *"; echo "Pin: origin apt-archive.postgresql.org"; echo "Pin-Priority: 100"; echo; \
      echo "Package: postgresql-16-postgis-3 postgresql-16-postgis-3-scripts"; echo "Pin: version ${POSTGIS_VERSION}"; echo "Pin-Priority: 1001"; \
    } > /etc/apt/preferences.d/postgis-archive; \
    apt-get -o Acquire::Check-Valid-Until=false update; \
    apt-get install -y --no-install-recommends "postgresql-16-postgis-3=${POSTGIS_VERSION}" "postgresql-16-postgis-3-scripts=${POSTGIS_VERSION}" pgbackrest jq; \
    apt-mark hold postgresql-16-postgis-3 postgresql-16-postgis-3-scripts; \
    pgbackrest version; \
    rm -rf /var/lib/apt/lists/*; \
    mkdir -p /tmp/pgbackrest /etc/pgbackrest; \
    chown postgres:postgres /tmp/pgbackrest /etc/pgbackrest

# gosu (binaire Go de l'image officielle, bibliotheque standard 1.24.6 : 1 CRITICAL + 25 HIGH au scan Trivy) n'est utilise
# qu'UNE fois, par docker-entrypoint.sh, pour passer de root a l'utilisateur postgres. On le remplace par un script court
# (deux RUN : la suppression doit etre une couche a part, sinon Trivy voit encore le binaire de la couche de base)
# au-dessus de setpriv (util-linux, Debian) : meme interface (`gosu <utilisateur> <commande...>`), aucun binaire a tenir a jour.
RUN rm -f /usr/local/bin/gosu
RUN set -eux; \
    printf '%s\n' '#!/bin/sh' 'set -e' 'u="$1"; shift' \
      'HOME="$(getent passwd "$u" | cut -d: -f6)"; export HOME' \
      'exec setpriv --reuid="$u" --regid="$u" --init-groups -- "$@"' > /usr/local/bin/gosu; \
    chmod 0755 /usr/local/bin/gosu

# Pas de pgbackrest.conf : toute la configuration vient des variables PGBACKREST_* (docker-compose.pitr.yml),
# donc aucun secret dans l'image ni dans le depot. L'utilisateur reste `postgres` (non root) via l'entrypoint de l'image.
