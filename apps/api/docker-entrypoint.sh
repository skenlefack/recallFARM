#!/bin/sh
# Deux modes (revue securite vague 7, F1) :
#
#   docker-entrypoint.sh migrate   -> service compose `migrate` (execution unique) : migrations avec le compte PROPRIETAIRE
#                                     (MIGRATION_DATABASE_URL), rejeu des droits du role applicatif (DB_APP_ROLE), puis seed si autorise
#                                     (SEED_ON_START). C'est le SEUL conteneur qui recoit les identifiants rf_owner.
#   docker-entrypoint.sh purge-scope-history -> purge de membership_scope_history, compte PROPRIETAIRE (cron de l'hote, service migrate).
#   docker-entrypoint.sh <commande> -> mode API (defaut : node dist/main.js) : AUCUNE migration. Le conteneur ne doit recevoir ni
#                                     identifiant du proprietaire, ni mot de passe du superutilisateur : le PID 1 (tini) garde l'environnement
#                                     d'origine, lisible par /proc/1/environ sous le meme uid que Node ; les retirer apres coup ne suffirait pas.
#                                     Elles sont donc REFUSEES ici (le demarrage echoue) au lieu d'etre ignorees.
set -e

# Variables qui ne doivent exister que dans le service `migrate` (ou dans l'exploitation), jamais dans l'API.
FORBIDDEN_IN_API='^(MIGRATION_|DB_APP_ROLE$|POSTGRES_|PG(USER|PASSWORD|HOST|PORT|DATABASE|SERVICE|PASSFILE)$|RF_OWNER|RF_APP_PASSWORD|RF_MONITOR|REDIS_PASSWORD$|GRAFANA_|OBS_|BACKUP_|PITR_|PGBACKREST_|SMTP_|ALERT_|PROMETHEUS_|ALERTMANAGER_)'

if [ "${1:-}" = "migrate" ]; then
  shift
  echo "[entrypoint] migrate : migrations (compte proprietaire) et droits du role applicatif"
  node dist/scripts/migrate.js
  if [ "${SEED_ON_START:-false}" = "true" ]; then
    # Meme regle que config.ts : pas de comptes de demonstration en production sans recette fictive explicite.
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
    # Le seed n'a pas besoin du proprietaire : il utilise DATABASE_URL (role applicatif).
    env -u MIGRATION_DATABASE_URL -u DB_APP_ROLE node dist/scripts/seed.js
  fi
  echo "[entrypoint] migrate : termine"
  exit 0
fi

# Purge de membership_scope_history (migration 018, revue v8 MAJ-1) : compte PROPRIETAIRE, lancee par le cron de l'hote
# (`docker compose run --rm migrate purge-scope-history`, make purge-scope-history). L'API, elle, n'a pas le droit de la lancer.
if [ "${1:-}" = "purge-scope-history" ]; then
  exec node dist/scripts/purge-scope-history.js
fi

# Mode API : refus des variables d'exploitation (noms seulement dans le message, jamais les valeurs).
BAD=$(env | cut -d= -f1 | grep -E "$FORBIDDEN_IN_API" | tr '\n' ' ' || true)
if [ -n "$BAD" ]; then
  echo "[entrypoint] REFUS : ce conteneur ne doit pas recevoir de variable du proprietaire ou du superutilisateur : $BAD" >&2
  echo "[entrypoint] Elles vont dans le service 'migrate' (docker-compose.yml), pas dans 'api' : le PID 1 les garderait lisibles par /proc/1/environ." >&2
  exit 1
fi
exec "$@"
