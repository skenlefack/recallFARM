#!/bin/sh
# Migrations → optional seed (SEED_ON_START=true) → start.
set -e
echo "[entrypoint] running migrations"
node dist/scripts/migrate.js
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
