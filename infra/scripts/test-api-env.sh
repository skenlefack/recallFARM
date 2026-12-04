#!/usr/bin/env bash
# Prouve que l'API ne recoit AUCUN secret d'exploitation ni identifiant du proprietaire (revue securite vague 7, V7-1 et F1) :
#   1. docker compose config : `api` = liste explicite, sans POSTGRES_PASSWORD, RF_*_PASSWORD, MIGRATION_DATABASE_URL, DB_APP_ROLE... meme quand .env les
#      contient tous ; `api` depend du service a execution unique `migrate` (service_completed_successfully), qui est le SEUL a recevoir rf_owner ;
#   2. l'entrypoint (simule : faux `node`) : mode `migrate` = migrations avec le proprietaire puis seed SANS lui ; mode API = aucune migration et REFUS de
#      demarrer si une variable du proprietaire ou du superutilisateur est presente (le PID 1 la garderait lisible par /proc/1/environ).
#   bash infra/scripts/test-api-env.sh      (Docker Compose requis pour la partie 1 ; le controle dans un conteneur reel : test-api-container.sh)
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
PAYMENT_KEYRING_HOST_FILE=/etc/recallfarm/payment-keyring.json
PAYMENT_ALLOWED_HOSTS=api.nokash.app
PAYMENT_ENV_ALLOWLIST=NOKASH_*
PAYMENT_EGRESS_IPS=203.0.113.10
PAYMENT_SECRET_GRACE_H=24
EOF
command -v docker >/dev/null && docker compose version >/dev/null 2>&1 || ko "docker compose requis"
docker compose --env-file "$T/env" --profile tools --profile demo --profile backup -f docker-compose.yml config --format json > "$T/cfg.json" 2>"$T/cfg.err" || { cat "$T/cfg.err" >&2; ko "docker compose config"; }
python - "$T/cfg.json" <<'PYEOF' || ko "environnement des services api et migrate"
import json, sys
cfg = json.load(open(sys.argv[1]))['services']
def env_of(name):
    return {k: v for k, v in cfg[name].get('environment', {}).items() if v is not None}  # null = entree sans valeur : non transmise
api, mig = env_of('api'), env_of('migrate')
forbidden = ['POSTGRES_PASSWORD', 'POSTGRES_USER', 'RF_OWNER_PASSWORD', 'RF_APP_PASSWORD', 'RF_MONITOR_PASSWORD', 'REDIS_PASSWORD', 'GRAFANA_ADMIN_PASSWORD',
             'OBS_PG_PASSWORD', 'SMTP_PASSWORD', 'ALERT_TELEGRAM_BOT_TOKEN', 'ALERT_SMS_WEBHOOK_TOKEN', 'PITR_SECRETS_FILE', 'BACKUP_PASSPHRASE_HOST_FILE']
for name, env in (('api', api), ('migrate', mig)):
    bad = [k for k in forbidden if k in env]
    assert not bad, 'variables d exploitation transmises au service %s : %s' % (name, bad)
    assert not any('SUPERUSER_SECRET' in str(v) for v in env.values()), 'mot de passe du superutilisateur dans le service %s' % name
# F1 : l'API ne recoit RIEN du proprietaire
assert 'MIGRATION_DATABASE_URL' not in api and 'DB_APP_ROLE' not in api, 'l API recoit MIGRATION_DATABASE_URL ou DB_APP_ROLE'
assert not any('OWNER_SECRET' in str(v) for v in api.values()), 'mot de passe du proprietaire dans l environnement de l API'
dep = cfg['api'].get('depends_on', {})
assert dep.get('migrate', {}).get('condition') == 'service_completed_successfully', 'api doit dependre de migrate (service_completed_successfully)'
# le service migrate, lui, a le proprietaire (et lui seul)
assert 'OWNER_SECRET' in mig['MIGRATION_DATABASE_URL'] and mig['DB_APP_ROLE'] == 'rf_app', 'migrate doit recevoir MIGRATION_DATABASE_URL et DB_APP_ROLE'
assert mig['DATABASE_URL'].startswith('postgres://rf_app:APP_SECRET'), 'migrate : le seed utilise le role applicatif'
assert cfg['migrate'].get('restart') in ('no', None) and cfg['migrate'].get('command') == ['migrate'], 'migrate : execution unique'
assert not any('OWNER_SECRET' in str(v) for n, c in cfg.items() if n not in ('migrate', 'postgres', 'secrets-rewrap') for v in (c.get('environment') or {}).values() if v), 'le proprietaire fuit dans un autre service'
need = {'JWT_ACCESS_SECRET': 'JWT_ACCESS_', 'JWT_REFRESH_SECRET': 'JWT_REFRESH_', 'PAYMENT_WEBHOOK_SECRET': 'PAYHOOK_', 'METRICS_TOKEN': 'METRICS_', 'SMS_HTTP_TOKEN': 'SMS_AGGREGATOR', 'CORS_ORIGINS': 'https://exemple.org'}
for k, p in need.items():
    assert k in api and str(api[k]).startswith(p), 'variable utile a l API absente : %s' % k
assert api['DATABASE_URL'].startswith('postgres://rf_app:APP_SECRET'), 'DATABASE_URL doit utiliser le role applicatif'
assert 'JWT_ACCESS_TTL' not in api, 'une variable non definie ne doit pas etre transmise (le defaut du code s applique)'
# ADR-017 D2 : agregateurs de paiement. Variables de deploiement transmises ; la cle maitresse est un FICHIER monte en lecture seule dans `api` seulement.
for k, v in {'PAYMENT_ALLOWED_HOSTS': 'api.nokash.app', 'PAYMENT_ENV_ALLOWLIST': 'NOKASH_*', 'PAYMENT_EGRESS_IPS': '203.0.113.10', 'PAYMENT_SECRET_GRACE_H': '24'}.items():
    assert api.get(k) == v, 'variable de paiement absente de l API : %s' % k
assert api.get('PAYMENT_TEMPLATES_DIR') == '/run/providers/modeles', 'PAYMENT_TEMPLATES_DIR par defaut'
assert api.get('PAYMENT_SECRETS_KEYRING_FILE') == '/run/secrets/payment_keyring', 'chemin du trousseau dans l API'
assert 'PAYMENT_KEYRING_HOST_FILE' not in api and 'PAYMENT_KEYRING_HOST_FILE' not in mig, 'le chemin hote du trousseau ne doit pas etre une variable du conteneur'
mounts = [v for v in cfg['api'].get('volumes', []) if v.get('target') == '/run/secrets/payment_keyring']
assert len(mounts) == 1 and mounts[0].get('read_only') is True and mounts[0]['source'] == '/etc/recallfarm/payment-keyring.json', 'trousseau : montage en lecture seule du fichier hote'
# compose omet create_host_path quand il vaut false (il affiche true pour les autres montages) : l'absence = false ; le moteur Linux refuse alors un fichier absent
assert mounts[0].get('bind', {}).get('create_host_path', False) is False, 'trousseau : create_host_path: false (compose ne doit jamais creer un repertoire a la place du fichier)'
# le trousseau n'existe QUE dans api (service permanent) et secrets-rewrap (profil tools, le temps de l'operation) : aucun autre service, ni variable
for name, c in cfg.items():
    has = any(v.get('target') == '/run/secrets/payment_keyring' for v in (c.get('volumes') or [])) or 'PAYMENT_SECRETS_KEYRING_FILE' in (c.get('environment') or {})
    assert has == (name in ('api', 'secrets-rewrap')), 'trousseau present dans le service %s ou absent d un service attendu' % name
assert 'secrets-rewrap' in cfg and cfg['secrets-rewrap'].get('profiles') == ['tools'], 'service secrets-rewrap (profil tools) attendu'
sr = cfg['secrets-rewrap']
assert 'OWNER_SECRET' in sr['environment']['MIGRATION_DATABASE_URL'] and 'JWT_ACCESS_SECRET' not in sr['environment'], 'secrets-rewrap : proprietaire, et pas les secrets de l API'
assert sr.get('entrypoint', [])[-2:] == ['docker-entrypoint.sh', 'secrets-rewrap'], 'secrets-rewrap : mode de l entrypoint'
print('api : %d variables (liste explicite), migrate : %d ; l API ne recoit rien du proprietaire' % (len(api), len(mig)))
PYEOF
ok "compose : api = liste explicite sans variable d'exploitation ni identifiant du proprietaire ; migrate (execution unique) est le seul a recevoir rf_owner ; api en depend (service_completed_successfully)"

# ---- 2. entrypoint simule (faux node) ---------------------------------------------------------------------------------------------------
mkdir -p "$T/bin"
cat > "$T/bin/node" <<'EOF'
#!/bin/sh
# faux node : journalise l'environnement vu par chaque etape (migrate.js, seed.js)
echo "== $*" >> "$NODE_LOG"; env | sort >> "$NODE_LOG"
EOF
chmod +x "$T/bin/node"
OWNER="MIGRATION_DATABASE_URL=postgres://rf_owner:OWNER_SECRET@db/x DB_APP_ROLE=rf_app"
OPS="POSTGRES_PASSWORD=SUPERUSER_SECRET POSTGRES_USER=recallfarm POSTGRES_DB=recallfarm PGPASSWORD=PGPW RF_OWNER_PASSWORD=OWNER_SECRET RF_APP_PASSWORD=APP_SECRET RF_MONITOR_PASSWORD=MON_SECRET REDIS_PASSWORD=REDIS_SECRET GRAFANA_ADMIN_PASSWORD=GR_SECRET OBS_PG_PASSWORD=OBS_SECRET BACKUP_PASSPHRASE_HOST_FILE=/x PITR_SECRETS_FILE=/y PGBACKREST_REPO1_CIPHER_PASS=CIPHER SMTP_PASSWORD=SMTP_SECRET ALERT_TELEGRAM_BOT_TOKEN=TG_SECRET"
APPENV="DATABASE_URL=postgres://rf_app:APP_SECRET@db/x JWT_ACCESS_SECRET=KEEP_JWT NODE_ENV=development"
FORBIDDEN='^(MIGRATION_DATABASE_URL|DB_APP_ROLE|POSTGRES_[A-Z]+|PG(USER|PASSWORD)|RF_OWNER_PASSWORD|RF_APP_PASSWORD|RF_MONITOR_PASSWORD|REDIS_PASSWORD|GRAFANA_[A-Z_]+|OBS_[A-Z_]+|BACKUP_[A-Z_]+|PITR_[A-Z_]+|PGBACKREST_[A-Z0-9_]+|SMTP_[A-Z_]+|ALERT_[A-Z_]+)='
run_entry() { # $1 = fichier de log node ; $2 = variables ; $3... = arguments de l'entrypoint
  local log="$1" vars="$2"; shift 2
  # shellcheck disable=SC2086
  env -i $vars "PATH=$T/bin:$PATH" "NODE_LOG=$log" sh apps/api/docker-entrypoint.sh "$@"
}
# a. mode migrate : migrations avec le proprietaire ; le seed (autorise en developpement) ne le voit plus
: > "$T/mig.log"
run_entry "$T/mig.log" "$OWNER $OPS $APPENV SEED_ON_START=true" migrate > "$T/mig.out" 2>&1 || { cat "$T/mig.out" >&2; ko "mode migrate"; }
MIG_ENV=$(awk '/^== dist\/scripts\/migrate.js/{f=1;next} /^== /{f=0} f' "$T/mig.log")
echo "$MIG_ENV" | grep -q '^MIGRATION_DATABASE_URL=' || ko "la migration doit recevoir MIGRATION_DATABASE_URL"
SEED_ENV=$(awk '/^== dist\/scripts\/seed.js/{f=1;next} /^== /{f=0} f' "$T/mig.log")
[ -n "$SEED_ENV" ] || ko "le seed n'a pas ete execute (SEED_ON_START=true attendu)"
echo "$SEED_ENV" | grep -q '^MIGRATION_DATABASE_URL=' && ko "le seed voit MIGRATION_DATABASE_URL"
echo "$SEED_ENV" | grep -q '^DB_APP_ROLE=' && ko "le seed voit DB_APP_ROLE"
# seed refuse en production sans ALLOW_DEMO_SEED (meme regle que config.ts) : les migrations ont lieu, le seed non
: > "$T/mig2.log"
if run_entry "$T/mig2.log" "$OWNER $APPENV NODE_ENV=production SEED_ON_START=true" migrate >/dev/null 2>"$T/mig2.err"; then ko "seed accepte en production sans ALLOW_DEMO_SEED"; fi
grep -q "REFUS" "$T/mig2.err" || ko "message de refus du seed absent"
ok "mode migrate : migrations avec le proprietaire ; seed sans lui ; seed refuse en production sans ALLOW_DEMO_SEED"
# a2. mode purge-scope-history (migration 018, revue v8 MAJ-1) : script de purge avec le proprietaire, sans migration ni seed
: > "$T/purge.log"
run_entry "$T/purge.log" "$OWNER $APPENV" purge-scope-history > "$T/purge.out" 2>&1 || { cat "$T/purge.out" >&2; ko "mode purge-scope-history"; }
grep -q '^== dist/scripts/purge-scope-history.js' "$T/purge.log" || ko "la purge de membership_scope_history n'a pas ete lancee"
grep -Eq '^== dist/scripts/(migrate|seed).js' "$T/purge.log" && ko "le mode purge-scope-history ne doit lancer ni migration ni seed"
awk '/^== dist\/scripts\/purge-scope-history.js/{f=1;next} /^== /{f=0} f' "$T/purge.log" | grep -q '^MIGRATION_DATABASE_URL=' || ko "la purge doit recevoir MIGRATION_DATABASE_URL"
ok "mode purge-scope-history : purge de l'historique de portee avec le proprietaire, sans migration ni seed"
# a3. mode secrets-rewrap : compte proprietaire rendu au script sous DATABASE_URL, options transmises, refus sans identifiant ni trousseau
: > "$T/rw.log"
run_entry "$T/rw.log" "$OWNER $APPENV PAYMENT_SECRETS_KEYRING_FILE=/run/secrets/payment_keyring" secrets-rewrap --retire kek-x --out /out/n.json > "$T/rw.out" 2>&1 || { cat "$T/rw.out" >&2; ko "mode secrets-rewrap"; }
grep -q '^== dist/scripts/secrets-rewrap.js --retire kek-x --out /out/n.json' "$T/rw.log" || ko "secrets-rewrap : script ou options non transmis"
RW_ENV=$(awk '/^== dist\/scripts\/secrets-rewrap.js/{f=1;next} /^== /{f=0} f' "$T/rw.log")
echo "$RW_ENV" | grep -q '^DATABASE_URL=postgres://rf_owner' || ko "secrets-rewrap doit recevoir le compte proprietaire sous DATABASE_URL"
echo "$RW_ENV" | grep -q '^MIGRATION_DATABASE_URL=' && ko "MIGRATION_DATABASE_URL reste dans l'environnement du script"
grep -Eq '^== dist/scripts/(migrate|seed).js' "$T/rw.log" && ko "secrets-rewrap ne doit lancer ni migration ni seed"
if run_entry "$T/rw2.log" "$APPENV PAYMENT_SECRETS_KEYRING_FILE=/k" secrets-rewrap >/dev/null 2>&1; then ko "secrets-rewrap accepte sans identifiant proprietaire"; fi
if run_entry "$T/rw3.log" "$OWNER $APPENV" secrets-rewrap >/dev/null 2>&1; then ko "secrets-rewrap accepte sans trousseau"; fi
ok "mode secrets-rewrap : proprietaire sous DATABASE_URL, options transmises, refus sans identifiant ni trousseau"
# b. mode API : refus de demarrer si le conteneur recoit une variable du proprietaire ou du superutilisateur (valeurs jamais affichees)
for bad in "MIGRATION_DATABASE_URL=postgres://rf_owner:OWNER_SECRET@db/x" "POSTGRES_PASSWORD=SUPERUSER_SECRET" "RF_OWNER_PASSWORD=OWNER_SECRET" "DB_APP_ROLE=rf_app" "GRAFANA_ADMIN_PASSWORD=GR_SECRET"; do
  : > "$T/api.log"
  if run_entry "$T/api.log" "$APPENV $bad" env >"$T/api.out" 2>"$T/api.err"; then ko "l'API demarre avec ${bad%%=*}"; fi
  grep -q "REFUS" "$T/api.err" && grep -q "${bad%%=*}" "$T/api.err" || ko "message de refus pour ${bad%%=*}"
  grep -q "SECRET" "$T/api.err" && ko "une valeur secrete est affichee dans le message"
  [ ! -s "$T/api.log" ] || ko "le mode API a lance node (migration ?) avec ${bad%%=*}"
done
# c. mode API avec un environnement propre : aucune migration, exec direct, variables utiles conservees
: > "$T/api.log"
run_entry "$T/api.log" "$APPENV EXTRA=1" env > "$T/final.env" 2>"$T/api.err" || { cat "$T/api.err" >&2; ko "mode API avec environnement propre"; }
[ ! -s "$T/api.log" ] || ko "le mode API ne doit lancer ni migration ni seed"
grep -q '^DATABASE_URL=postgres://rf_app' "$T/final.env" && grep -q '^JWT_ACCESS_SECRET=KEEP_JWT' "$T/final.env" || ko "variables utiles a l'API perdues"
grep -E "$FORBIDDEN" "$T/final.env" | cut -d= -f1 | grep -q . && ko "variables interdites dans le processus API"
ok "mode API : aucune migration, refus de demarrer avec la moindre variable du proprietaire ou du superutilisateur (noms seulement dans le message), environnement propre accepte"
echo "[test-api-env] OK"
