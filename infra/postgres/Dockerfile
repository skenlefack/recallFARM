# PostgreSQL 16 + PostGIS 3.5 + pgBackRest (archivage continu des WAL, sauvegardes, PITR). ADR-012.
# Base Debian 12 (bookworm, glibc 2.36, maintenue) : image officielle postgres:16-bookworm epinglee par CONDENSAT.
# Aucune image postgis/postgis n'existe en bookworm pour PostGIS 3.5 (16-3.5 est bullseye) : PostGIS vient de PGDG.
# PGDG ne sert plus que PostGIS 3.7 sur bookworm ; la 3.5.3 est dans apt-archive.postgresql.org, prise a version exacte.
#
# REPRODUCTIBILITE : le condensat de base, la date du snapshot Debian (correctifs de securite) et les versions de PostGIS et de
# pgBackRest sont des ARG epingles ci-dessous : deux constructions donnent le meme contenu. Mise a jour (au plus chaque mois,
# le drill mensuel reconstruit avec --pull --no-cache) : changer BASE_IMAGE et/ou DEBIAN_SNAPSHOT, rescanner (Trivy), incrementer
# le tag PG_IMAGE_TAG de docker-compose.yml (-r1 -> -r2), rejouer infra/scripts/test-image-upgrade.sh. Le tag change a chaque
# modification : l'image precedente reste sur le serveur (retour possible, DEPLOIEMENT 6.5).
ARG BASE_IMAGE=postgres:16-bookworm@sha256:cd0e9518bda5f2ea667ff84d22795d089720c883f288e215d97ce57437e8ef37
FROM ${BASE_IMAGE}

ARG DEBIAN_SNAPSHOT=20261130T000000Z
ARG POSTGIS_VERSION=3.5.3+dfsg-2.pgdg12+1
# pgBackRest 2.59.3 : la version de la production actuelle (famille 2.59) ; on ne change pas pgBackRest en meme temps que la
# glibc. Un depot ecrit par une version plus recente ne se relit pas avec une plus ancienne : ne monter qu'en connaissance de cause.
ARG PGBACKREST_VERSION=2.59.3-1.pgdg12+1

# 1. Correctifs de securite Debian AU CONDENSAT DATE (snapshot.debian.org ; seul le depot Debian est mis a jour, PGDG est ignore :
#    PostgreSQL 16.16 reste celui de la base). 2. PostGIS exact (archive PGDG, Pin-Priority 1001 pour ces deux paquets, 100 pour le
#    reste de l'archive), pgBackRest exact, jq ; paquets epingles en hold.
# Check-Valid-Until: no UNIQUEMENT sur les sources snapshot (CB1) : snapshot.debian.org sert le Release d'origine, dont le Valid-Until
# (~7 jours pour bookworm-security) expire ; le snapshot est date et immuable et la SIGNATURE reste verifiee. L'option est recopiee avec
# les sources dans l'image (le second apt-get update en a besoin). Test : infra/scripts/test-image-build-old-snapshot.sh.
RUN set -eux; \
    . /etc/os-release; test "${VERSION_CODENAME}" = bookworm; \
    mkdir -p /tmp/debsrc; \
    sed -e "s#http://deb.debian.org/debian-security#http://snapshot.debian.org/archive/debian-security/${DEBIAN_SNAPSHOT}#" \
        -e "s#http://deb.debian.org/debian#http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT}#" \
        -e 's#^Types: deb$#Types: deb\nCheck-Valid-Until: no#' \
        /etc/apt/sources.list.d/debian.sources > /tmp/debsrc/debian.sources; \
    grep -q "${DEBIAN_SNAPSHOT}" /tmp/debsrc/debian.sources; grep -q '^Check-Valid-Until: no' /tmp/debsrc/debian.sources; \
    DEB_ONLY="-o Dir::Etc::sourcelist=/dev/null -o Dir::Etc::sourceparts=/tmp/debsrc"; \
    apt-get $DEB_ONLY update; \
    apt-get $DEB_ONLY -y upgrade; \
    apt-get $DEB_ONLY install -y --no-install-recommends ca-certificates; \
    cp /tmp/debsrc/debian.sources /etc/apt/sources.list.d/debian.sources; rm -rf /tmp/debsrc; \
    echo "deb [signed-by=/usr/local/share/keyrings/postgres.gpg.asc] https://apt-archive.postgresql.org/pub/repos/apt bookworm-pgdg-archive main" > /etc/apt/sources.list.d/pgdg-archive.list; \
    { echo "Package: *"; echo "Pin: origin apt-archive.postgresql.org"; echo "Pin-Priority: 100"; echo; \
      echo "Package: postgresql-16-postgis-3 postgresql-16-postgis-3-scripts"; echo "Pin: version ${POSTGIS_VERSION}"; echo "Pin-Priority: 1001"; \
    } > /etc/apt/preferences.d/postgis-archive; \
    apt-get update; \
    apt-get install -y --no-install-recommends "postgresql-16-postgis-3=${POSTGIS_VERSION}" "postgresql-16-postgis-3-scripts=${POSTGIS_VERSION}" "pgbackrest=${PGBACKREST_VERSION}" jq; \
    apt-mark hold postgresql-16-postgis-3 postgresql-16-postgis-3-scripts pgbackrest; \
    pgbackrest version; \
    rm -rf /var/lib/apt/lists/*; \
    mkdir -p /tmp/pgbackrest /etc/pgbackrest; \
    chown postgres:postgres /tmp/pgbackrest /etc/pgbackrest

# gosu (binaire Go de l'image officielle, bibliotheque standard 1.24.6 : 1 CRITICAL + 25 HIGH au scan Trivy) n'est utilise
# que par docker-entrypoint.sh pour passer de root a postgres. Il est supprime dans une couche a part (constate : en le
# remplacant directement, Trivy listait encore le binaire de la couche de base) puis remplace par un script sur setpriv.
RUN rm -f /usr/local/bin/gosu
COPY --chmod=0755 gosu-shim.sh /usr/local/bin/gosu
COPY --chmod=0755 healthcheck.sh /usr/local/bin/rf-healthcheck
# Verrou de collation (CM1) : refuse de demarrer sur un volume d'une autre glibc ; rf-mark-glibc le revalide apres REINDEX.
COPY --chmod=0755 rf-entrypoint.sh /usr/local/bin/rf-entrypoint
COPY --chmod=0755 rf-mark-glibc.sh /usr/local/bin/rf-mark-glibc
# Le marqueur PG_GLIBC est aussi ecrit pour un volume initialise SANS le montage de infra/postgres/init (docker run, CI, scripts) ;
# le montage de compose le recouvre par le meme script.
COPY --chmod=0755 init/00-glibc-marker.sh /docker-entrypoint-initdb.d/00-glibc-marker.sh
ENTRYPOINT ["rf-entrypoint"]
CMD ["postgres"]

# Pas de pgbackrest.conf : toute la configuration vient des variables PGBACKREST_* (docker-compose.pitr.yml),
# donc aucun secret dans l'image ni dans le depot. L'utilisateur reste `postgres` (non root) via l'entrypoint de l'image.
