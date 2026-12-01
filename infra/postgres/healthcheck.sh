#!/bin/sh
# Sonde de sante de l'image (ADR-012, revue B1) : le serveur repond ET aucune base n'a une version de collation perimee.
# Une base creee sous Debian 11 (glibc 2.31) ouverte par cette image (glibc 2.36) a des index de texte potentiellement faux :
# le conteneur est alors « unhealthy » et migrate/api (depends_on service_healthy) ne demarrent pas, jusqu'a la procedure
# DEPLOIEMENT 6.5 (REINDEX puis REFRESH COLLATION VERSION). pg_isready en TCP ecarte le serveur temporaire de l'initdb (socket seul) ;
# la requete passe par le socket Unix (independante de pg_hba pour le TCP).
U="${POSTGRES_USER:-postgres}"
pg_isready -q -h 127.0.0.1 -U "$U" || exit 1
n=$(psql -X -At -U "$U" -d postgres -c "SELECT count(*) FROM pg_database WHERE datallowconn AND datcollversion IS DISTINCT FROM pg_database_collation_actual_version(oid)") || exit 1
if [ "$n" != 0 ]; then
  echo "collation perimee dans $n base(s) (glibc changee) : voir docs/DEPLOIEMENT.md 6.5" >&2
  exit 1
fi
