#!/bin/sh
# Migrations → optional seed (SEED_ON_START=true) → start.
set -e
echo "[entrypoint] running migrations"
node dist/scripts/migrate.js
if [ "${SEED_ON_START:-false}" = "true" ]; then
  # Meme regle que config.ts (le seed s'execute AVANT le demarrage de l'API) : pas de comptes de demonstration en production
  # sans recette fictive explicite.
  if [ "${NODE_ENV:-}" = "production" ] && [ "${ALLOW_DEMO_SEED:-}" != "1" ]; then
    echo "[entrypoint] REFUS : SEED_ON_START=true en production sans ALLOW_DEMO_SEED=1 (comptes de demonstration connus)" >&2
    exit 1
  fi
  echo "[entrypoint] seeding demo data"
  node dist/scripts/seed.js
fi
exec "$@"
