#!/usr/bin/env bash
# Prouve que l'API ne recoit AUCUN secret d'exploitation (revue securite vague 7, V7-1) :
#   1. docker compose config : l'environnement du service `api` = liste explicite, sans POSTGRES_PASSWORD (superutilisateur), RF_*_PASSWORD
#      hors de MIGRATION_DATABASE_URL, Grafana, SMTP, PITR, sauvegardes... meme quand .env les contient tous ;
#   2. l'entrypoint (simule : faux `node`) retire AVANT le seed et le lancement de l'API toutes les variables de migration et de superutilisateur,
#      meme si une configuration trop large les a transmises, et conserve celles dont l'API a besoin.
#   bash infra/scripts/test-api-env.sh      (Docker Compose requis pour la partie 1)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$ROOT"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
ko() { echo "[test-api-env] ECHEC : $*" >&2; exit 1; }
ok() { echo "[test-api-env] ok : $*"; }

# ---- 1. compose : un .env qui contient TOUT, l'API n'en recoit qu'une liste explicite ------------------------------------------------
cat > "$T/env" <<'EOF'
POSTGRES_PASSWORD=SUPERUSER_SECRET_pg_0123456789
POSTGRES_USER=recallfarm
RF_OWNER_PASSWORD=OWNER_SECRET_0123456789
RF_APP_PASSWORD=APP_SECRET_0123456789
RF_MONITOR_PASSWORD=MONITOR_SECRET_0123456789
REDIS_PASSWORD=REDIS_SECRET_0123456789
GRAFANA_ADMIN_PASSWORD=GRAFANA_SECRET_0123456789
OBS_PG_PASSWORD=OBSPG_SECRET_0123456789
SMTP_PASSWORD=SMTP_SECRET_0123456789
ALERT_TELEGRAM_BOT_TOKEN=TELEGRAM_SECRET_0123456789
ALERT_SMS_WEBHOOK_TOKEN=SMSHOOK_SECRET_0123456789
PITR_SECRETS_FILE=/etc/pitr/secrets
BACKUP_PASSPHRASE_HOST_FILE=/etc/backup.pass
JWT_ACCESS_SECRET=JWT_ACCESS_0123456789abcdef0123456789
JWT_REFRESH_SECRET=JWT_REFRESH_0123456789abcdef012345678
PAYMENT_WEBHOOK_SECRET=PAYHOOK_0123456789abcdef0123456789
METRICS_TOKEN=METRICS_0123456789abcdef
SMS_HTTP_TOKEN=SMS_AGGREGATOR_TOKEN
CORS_ORIGINS=https://exemple.org
EOF
command -v docker >/dev/null && docker compose version >/dev/null 2>&1 || ko "docker compose requis"
docker compose --env-file "$T/env" -f docker-compose.yml config --format json > "$T/cfg.json" 2>"$T/cfg.err" || { cat "$T/cfg.err" >&2; ko "docker compose config"; }
python - "$T/cfg.json" <<'PYEOF' || ko "environnement du service api"
import json, sys
cfg = json.load(open(sys.argv[1]))
env = {k: v for k, v in cfg['services']['api'].get('environment', {}).items() if v is not None}  # null = entree sans valeur : non transmise
must_absent = ['POSTGRES_PASSWORD', 'POSTGRES_USER', 'RF_OWNER_PASSWORD', 'RF_APP_PASSWORD', 'RF_MONITOR_PASSWORD', 'REDIS_PASSWORD', 'GRAFANA_ADMIN_PASSWORD',
               'OBS_PG_PASSWORD', 'SMTP_PASSWORD', 'ALERT_TELEGRAM_BOT_TOKEN', 'ALERT_SMS_WEBHOOK_TOKEN', 'PITR_SECRETS_FILE', 'BACKUP_PASSPHRASE_HOST_FILE']
bad = [k for k in must_absent if k in env]
assert not bad, 'variables d exploitation transmises a l API : %s' % bad
values = [str(v) for k, v in env.items() if k != 'MIGRATION_DATABASE_URL']
assert not any('SUPERUSER_SECRET' in v for v in list(env.values())), 'mot de passe du superutilisateur dans l environnement de l API'
assert not any('OWNER_SECRET' in v for v in values), 'mot de passe du proprietaire hors de MIGRATION_DATABASE_URL'
assert 'OWNER_SECRET' in env['MIGRATION_DATABASE_URL'], 'MIGRATION_DATABASE_URL attendu pour l entrypoint'
need = {'JWT_ACCESS_SECRET': 'JWT_ACCESS_', 'JWT_REFRESH_SECRET': 'JWT_REFRESH_', 'PAYMENT_WEBHOOK_SECRET': 'PAYHOOK_', 'METRICS_TOKEN': 'METRICS_', 'SMS_HTTP_TOKEN': 'SMS_AGGREGATOR', 'CORS_ORIGINS': 'https://exemple.org'}
for k, p in need.items():
    assert k in env and str(env[k]).startswith(p), 'variable utile a l API absente : %s' % k
assert env['DATABASE_URL'].startswith('postgres://rf_app:APP_SECRET'), 'DATABASE_URL doit utiliser le role applicatif'
assert 'JWT_ACCESS_TTL' not in env, 'une variable non definie ne doit pas etre transmise (le defaut du code s applique)'
print('%d variables transmises a l API (liste explicite) ; aucune variable d exploitation' % len(env))
PYEOF
ok "compose : l'API ne recoit que la liste explicite (pas de POSTGRES_PASSWORD, RF_*, Grafana, SMTP, PITR...) ; secrets utiles presents"

# ---- 2. entrypoint simule : variables de migration et de superutilisateur retirees avant le seed et le lancement ----------------------
mkdir -p "$T/bin"
cat > "$T/bin/node" <<'EOF'
#!/bin/sh
# faux node : journalise l'environnement vu par chaque etape (migrate.js, seed.js)
echo "== $1" >> "$NODE_LOG"; env | sort >> "$NODE_LOG"
EOF
chmod +x "$T/bin/node"
HOSTILE="MIGRATION_DATABASE_URL=postgres://rf_owner:OWNER_SECRET@db/x DB_APP_ROLE=rf_app POSTGRES_PASSWORD=SUPERUSER_SECRET POSTGRES_USER=recallfarm POSTGRES_DB=recallfarm PGPASSWORD=PGPW PGUSER=recallfarm RF_OWNER_PASSWORD=OWNER_SECRET RF_APP_PASSWORD=APP_SECRET RF_MONITOR_PASSWORD=MON_SECRET REDIS_PASSWORD=REDIS_SECRET GRAFANA_ADMIN_PASSWORD=GR_SECRET OBS_PG_PASSWORD=OBS_SECRET BACKUP_PASSPHRASE_HOST_FILE=/x PITR_SECRETS_FILE=/y PGBACKREST_REPO1_CIPHER_PASS=CIPHER SMTP_PASSWORD=SMTP_SECRET ALERT_TELEGRAM_BOT_TOKEN=TG_SECRET"
KEEP="DATABASE_URL=postgres://rf_app:APP_SECRET@db/x JWT_ACCESS_SECRET=KEEP_JWT NODE_ENV=development SEED_ON_START=true"
# shellcheck disable=SC2086
env -i $HOSTILE $KEEP "PATH=$T/bin:$PATH" "NODE_LOG=$T/node.log" sh apps/api/docker-entrypoint.sh env > "$T/final.env" 2>"$T/entry.err" || { cat "$T/entry.err" >&2; ko "entrypoint"; }
FORBIDDEN='^(MIGRATION_DATABASE_URL|DB_APP_ROLE|POSTGRES_[A-Z]+|PG(USER|PASSWORD)|RF_OWNER_PASSWORD|RF_APP_PASSWORD|RF_MONITOR_PASSWORD|REDIS_PASSWORD|GRAFANA_[A-Z_]+|OBS_[A-Z_]+|BACKUP_[A-Z_]+|PITR_[A-Z_]+|PGBACKREST_[A-Z0-9_]+|SMTP_[A-Z_]+|ALERT_[A-Z_]+)='
if grep -E "$FORBIDDEN" "$T/final.env" | cut -d= -f1 | grep -q .; then ko "variables interdites dans le processus lance apres l'entrypoint : $(grep -E "$FORBIDDEN" "$T/final.env" | cut -d= -f1 | tr '\n' ' ')"; fi
grep -q '^DATABASE_URL=postgres://rf_app' "$T/final.env" && grep -q '^JWT_ACCESS_SECRET=KEEP_JWT' "$T/final.env" || ko "variables utiles a l'API perdues"
# le seed s'execute apres le retrait : il ne voit pas non plus le proprietaire
SEED_ENV=$(awk '/^== dist\/scripts\/seed.js/{f=1;next} /^== /{f=0} f' "$T/node.log")
[ -n "$SEED_ENV" ] || ko "le seed n'a pas ete execute (SEED_ON_START=true attendu)"
if echo "$SEED_ENV" | grep -E "$FORBIDDEN" | grep -q .; then ko "le seed voit des variables interdites"; fi
# et la migration, elle, voit bien le proprietaire (c'est son role)
MIG_ENV=$(awk '/^== dist\/scripts\/migrate.js/{f=1;next} /^== /{f=0} f' "$T/node.log")
echo "$MIG_ENV" | grep -q '^MIGRATION_DATABASE_URL=' || ko "la migration doit recevoir MIGRATION_DATABASE_URL"
ok "entrypoint : migrations avec le proprietaire, puis MIGRATION_*, DB_APP_ROLE, POSTGRES_*, RF_*_PASSWORD, REDIS_PASSWORD, GRAFANA_*, OBS_*, BACKUP_*, PITR_*, PGBACKREST_*, SMTP_*, ALERT_* retires avant le seed et le lancement de l'API"
echo "[test-api-env] OK"
