#!/bin/sh
# Migrations → optional seed (SEED_ON_START=true) → start.
set -e
# Migrations : compte PROPRIETAIRE (MIGRATION_DATABASE_URL) puis jeu de droits du role applicatif (DB_APP_ROLE). Sans cette variable
# (developpement a un seul compte) elles utilisent DATABASE_URL.
echo "[entrypoint] running migrations"
node dist/scripts/migrate.js
# Le proprietaire est ABANDONNE : l'API (et le seed) ne voient plus ses identifiants dans leur environnement.
# Et TOUT ce qui touche au proprietaire ou au superutilisateur, meme si une configuration trop large l'a transmis (revue securite vague 7, V7-1) :
# l'API, le seed et tout processus lance apres n'en voient plus rien (une execution de code a distance ne pourrait pas s'y reconnecter).
for v in $(env | cut -d= -f1 | grep -E '^(MIGRATION_|DB_APP_ROLE$|POSTGRES_|PG(USER|PASSWORD|HOST|PORT|DATABASE|SERVICE|PASSFILE)$|RF_OWNER|RF_APP_PASSWORD|RF_MONITOR|REDIS_PASSWORD$|GRAFANA_|OBS_|BACKUP_|PITR_|PGBACKREST_|SMTP_|ALERT_|PROMETHEUS_|ALERTMANAGER_)' || true); do
  unset "$v"
done
if [ "${SEED_ON_START:-false}" = "true" ]; then
  # Meme regle que config.ts (le seed s'execute AVANT le demarrage de l'API) : pas de comptes de demonstration en production
  # sans recette fictive explicite.
  # Liste blanche (comme common/env.ts) : seuls development, test (ou NODE_ENV absent) sont des environnements de developpement.
  case "$(printf '%s' "${NODE_ENV-development}" | tr 'A-Z' 'a-z' | tr -d ' ')" in
    development|test) ;;
    *)
      if [ "${ALLOW_DEMO_SEED:-}" != "1" ]; then
        echo "[entrypoint] REFUS : SEED_ON_START=true en production sans ALLOW_DEMO_SEED=1 (comptes de demonstration connus)" >&2
        exit 1
      fi
      case "${DEMO_ADMIN_PHONE:-}" in
        +[1-9]*) ;;
        *) echo "[entrypoint] REFUS : ALLOW_DEMO_SEED=1 en production exige DEMO_ADMIN_PHONE (numero E.164 fourni par vous)" >&2; exit 1 ;;
      esac ;;
  esac
  echo "[entrypoint] seeding demo data"
  node dist/scripts/seed.js
fi
exec "$@"
