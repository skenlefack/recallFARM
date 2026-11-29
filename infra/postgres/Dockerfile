# PostgreSQL 16 + PostGIS 3.4 + pgBackRest (archivage continu des WAL, sauvegardes, PITR). ADR-012.
# Meme version majeure ET meme base Debian que la production : une restauration PITR exige la meme version de
# PostgreSQL, et changer de glibc (Debian 11 -> 12) peut changer l'ordre de tri des index texte (Q-OBS-05).
FROM postgis/postgis:16-3.4

# L'image de base est Debian 11 (fin de vie) : les depots Debian et PGDG de bullseye ne sont plus servis par les
# miroirs habituels. On pointe sur les archives officielles (archive.debian.org, apt-archive.postgresql.org) pour y
# installer pgBackRest (>= 2.46 : seul a gerer PostgreSQL 16 ; Debian 11 n'a que 2.33) et jq. Les outils d'installation
# (curl, gnupg) sont supprimes ensuite.
RUN set -eux; \
    rm -f /etc/apt/sources.list.d/pgdg.list; \
    printf 'deb http://archive.debian.org/debian bullseye main\ndeb http://archive.debian.org/debian-security bullseye-security main\n' > /etc/apt/sources.list; \
    apt-get -o Acquire::Check-Valid-Until=false update; \
    apt-get install -y --no-install-recommends ca-certificates curl gnupg; \
    curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc | gpg --dearmor -o /usr/share/keyrings/pgdg.gpg; \
    echo "deb [signed-by=/usr/share/keyrings/pgdg.gpg] https://apt-archive.postgresql.org/pub/repos/apt bullseye-pgdg main" > /etc/apt/sources.list.d/pgdg.list; \
    apt-get -o Acquire::Check-Valid-Until=false update; \
    apt-get install -y --no-install-recommends pgbackrest jq; \
    pgbackrest version; \
    apt-get purge -y --auto-remove curl gnupg; \
    rm -rf /var/lib/apt/lists/*; \
    mkdir -p /tmp/pgbackrest /etc/pgbackrest; \
    chown postgres:postgres /tmp/pgbackrest /etc/pgbackrest

# Pas de pgbackrest.conf : toute la configuration vient des variables PGBACKREST_* (docker-compose.pitr.yml),
# donc aucun secret dans l'image ni dans le depot. L'utilisateur reste `postgres` (non root) via l'entrypoint de l'image.
