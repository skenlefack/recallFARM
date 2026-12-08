#!/usr/bin/env bash
# Deploiement de RecallFarm sur le serveur partage avec RecallVet (Infomaniak).
# Les images sont construites sur le poste (le serveur n'a qu'un processeur) puis transferees par SSH.
#
#   SSH_KEY=/c/dev/recallvet/key/recallVETServerKey infra/deploy/infomaniak/deploy.sh
#   infra/deploy/infomaniak/deploy.sh --files-only   # etapes 1 a 3 seulement (images, fichiers) : AUCUN demarrage ni arret, garde sautee.
#                                                    # Pour livrer les nouveaux fichiers pendant une migration (DEPLOIEMENT 6.5, A.0 et B.0).
#
# Variables : SERVER (ubuntu@179.237.97.57), SSH_KEY (obligatoire), REMOTE_DIR (/home/ubuntu/recallfarm),
#             DOMAIN (recallfarm.com), TAG (sha git court), CONFIRM_PASSPHRASE_SAVED=1 (apres copie de la
#             phrase des sauvegardes au coffre : le premier deploiement s'arrete tant que ce n'est pas fait).
set -euo pipefail

# Trois points d'extension, que test-collation-guard.sh redefinit apres avoir SOURCE ce fichier (aucune variable de test en production) :
rf_ssh() { ssh -i "$SSH_KEY" -o BatchMode=yes -o ConnectTimeout=20 "$SERVER" "$@"; }
rf_build() { POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-build-only}" REDIS_PASSWORD="${REDIS_PASSWORD:-build-only}" TAG="$TAG" docker compose build api web postgres; }
rf_check_clean() {
  if [ -n "$(git status --porcelain)" ]; then echo "Le depot contient des modifications non enregistrees : commit avant de deployer." >&2; exit 1; fi
}

main() {
FILES_ONLY=0
case "${1:-}" in
  "") ;;
  --files-only) FILES_ONLY=1 ;;
  *) echo "usage : deploy.sh [--files-only]   (argument inconnu : $1)" >&2; return 2 ;;
esac
SERVER="${SERVER:-ubuntu@179.237.97.57}"
SSH_KEY="${SSH_KEY:?SSH_KEY : chemin de la cle privee du serveur}"
REMOTE_DIR="${REMOTE_DIR:-/home/ubuntu/recallfarm}"
DOMAIN="${DOMAIN:-recallfarm.com}"
TAG="${TAG:-$(git rev-parse --short HEAD)}"
# Meme regle que pin-deployed-tag.sh, verifiee AVANT tout transfert (TAG est aussi colle entre apostrophes dans les commandes ssh).
[[ "$TAG" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || { echo "TAG invalide : '$TAG'" >&2; return 2; }
ROOT="$(git rev-parse --show-toplevel)"
COMPOSE="docker compose -f docker-compose.yml -f infra/deploy/infomaniak/docker-compose.infomaniak.yml"

cd "$ROOT"
rf_check_clean

# Tag versionne de l'image postgres (docker-compose.yml, PG_IMAGE_TAG) : docker load n'ecrase donc pas l'image precedente, qui reste
# sur le serveur pour un retour. Ne JAMAIS supprimer l'ancienne image avant validation (DEPLOIEMENT 6.5).
PGTAG="$(sed -n 's/.*PG_IMAGE_TAG:-\([^}]*\)}.*/\1/p' docker-compose.yml | head -1)"
[ -n "$PGTAG" ] || { echo "PG_IMAGE_TAG introuvable dans docker-compose.yml" >&2; exit 1; }

echo "==> 1/6 Construction des images (tag $TAG, postgres $PGTAG)"
# Les mots de passe ne servent qu aux conteneurs du serveur : valeurs factices pour lire le compose au build.
rf_build

echo "==> 2/6 Transfert des images vers $SERVER"
docker save "recallfarm/api:$TAG" "recallfarm/web:$TAG" "recallfarm/postgres:$PGTAG" | gzip -1 | rf_ssh 'gunzip | docker load'

# Garde de collation (contre-revue CM1/V2) JUSTE apres le chargement de l'image et AVANT l'envoi des fichiers compose : un refus ne laisse rien sur le serveur.
# Le VOLUME doit avoir ete cree sous la glibc de la nouvelle image ; PGDATA_VOLUME defini dans le .env sans volume = migration en cours : refus (L1).
# Guillemets eventuels du .env retires. --files-only : garde sautee (aucun demarrage ne suit).
if [ "$FILES_ONLY" = 0 ]; then
  rf_ssh "V=\"\$(sed -n 's/^PGDATA_VOLUME=//p' '$REMOTE_DIR/.env' 2>/dev/null | tail -1 | tr -d \"'\\\"\")\"; PGDATA_VOLUME=\"\$V\" PGDATA_VOLUME_EXPLICIT=\"\$([ -n \"\$V\" ] && echo 1 || echo 0)\" RF_MIGRATION_IN_PROGRESS=\"\$(sed -n 's/^RF_MIGRATION_IN_PROGRESS=//p' '$REMOTE_DIR/.env' 2>/dev/null | tail -1 | tr -d \"'\\\"\")\" PG_DEB12_MIGRATED='${PG_DEB12_MIGRATED:-0}' bash -s -- 'recallfarm/postgres:$PGTAG'" < infra/deploy/infomaniak/check-pg-image.sh
fi

echo "==> 3/6 Envoi des fichiers de deploiement"
tar czf - --exclude='infra/providers/providers.json' --exclude='infra/providers/connectors.env' docker-compose.yml docker-compose.pitr.yml Makefile .env.example infra apps/api/src/database/migrations \
  | rf_ssh "mkdir -p '$REMOTE_DIR' && tar xzf - -C '$REMOTE_DIR'"

if [ "$FILES_ONLY" = 1 ]; then
  echo "==> --files-only : images et fichiers livres ; aucun service demarre, arrete ni recree (suite : DEPLOIEMENT 6.5)."
  exit 0
fi

echo "==> 4/6 Fichier .env du serveur (cree une seule fois, secrets aleatoires)"
rf_ssh "DOMAIN='$DOMAIN' REMOTE_DIR='$REMOTE_DIR' TAG='$TAG' CONFIRM_PASSPHRASE_SAVED='${CONFIRM_PASSPHRASE_SAVED:-0}' bash -s" <<'REMOTE'
set -euo pipefail
cd "$REMOTE_DIR"
if [ ! -f .env ]; then
  cp .env.example .env
  for k in POSTGRES_PASSWORD RF_OWNER_PASSWORD RF_APP_PASSWORD REDIS_PASSWORD JWT_ACCESS_SECRET JWT_REFRESH_SECRET PAYMENT_WEBHOOK_SECRET INBOUND_SECRET METRICS_TOKEN; do
    sed -i "s|^$k=.*|$k=$(openssl rand -hex 24)|" .env
  done
  sed -i "s|^CORS_ORIGINS=.*|CORS_ORIGINS=https://$DOMAIN,https://www.$DOMAIN|" .env
  sed -i "s|^PUBLIC_API_URL=.*|PUBLIC_API_URL=https://$DOMAIN|" .env
  sed -i "s|^PUBLIC_APP_URL=.*|PUBLIC_APP_URL=https://$DOMAIN|" .env
  printf 'PUBLIC_VERIFY_URL=https://%s/verifier\nBACKUP_DIR=/home/ubuntu/backups/recallfarm\n' "$DOMAIN" >> .env
  chmod 600 .env
  echo ".env cree"
else
  echo ".env existant conserve"
fi
# Garde-fou (revue securite M8) : secrets absents generes (jamais ecrases), puis REFUS du deploiement si le .env contient une valeur
# d'exemple, un secret court ou identique a un autre, OTP_DEV_ECHO=true, ou SEED_ON_START=true sans ALLOW_DEMO_SEED=1.
bash infra/deploy/infomaniak/check-env.sh .env --fix-missing
mkdir -p /home/ubuntu/backups/recallfarm
chmod 700 /home/ubuntu/backups/recallfarm
# Phrase de passe des sauvegardes : jamais changee en silence ; arret tant que la copie au coffre n'est pas confirmee.
bash infra/deploy/infomaniak/ensure-backup-passphrase.sh .env /home/ubuntu/recallfarm-backup.pass
# OPS-TAG-01 : TAG et fichiers compose du deploiement ecrits dans .env AVANT le demarrage (etape 5) : .env porte la derniere version
# deployee OU TENTEE (vrai si le controle de sante expire alors que les nouveaux conteneurs tournent ; si migrate echoue, l'ancienne API
# tourne encore et .env vise deja la nouvelle : voir le message d'echec de l'etape 6). Commandes compose a la main : limites de memoire comprises.
bash infra/deploy/infomaniak/pin-deployed-tag.sh .env "$TAG"
REMOTE

echo "==> 5/6 Demarrage (postgres, roles, puis migrate a execution unique, puis api : l'API ne recoit jamais les identifiants du proprietaire)"
# Roles de la base AVANT l'API (idempotent ; base existante : transfert de propriete a rf_owner, ADR-012) : postgres d'abord.
# api et gateway arretes AVANT de recreer postgres si son image change
rf_ssh "cd '$REMOTE_DIR' && COMPOSE='$COMPOSE' bash infra/deploy/infomaniak/stop-api-if-pg-changes.sh 'recallfarm/postgres:$PGTAG'"
rf_ssh "cd '$REMOTE_DIR' && TAG='$TAG' $COMPOSE up -d --no-build postgres"
for i in $(seq 1 30); do
  rf_ssh "cd '$REMOTE_DIR' && $COMPOSE exec -T postgres pg_isready -q" >/dev/null 2>&1 && break
  sleep 2
done
rf_ssh "cd '$REMOTE_DIR' && $COMPOSE exec -T postgres sh /docker-entrypoint-initdb.d/02-roles.sh"
rf_ssh "cd '$REMOTE_DIR' && TAG='$TAG' $COMPOSE --profile backup up -d --no-build --remove-orphans"

echo "==> 6/6 Controle de sante"
for i in $(seq 1 36); do
  if rf_ssh "curl -fsS http://127.0.0.1:8090/v1/health" >/dev/null 2>&1; then
    rf_ssh "curl -fsS http://127.0.0.1:8090/v1/health; echo; cd '$REMOTE_DIR' && $COMPOSE ps --format '{{.Name}} {{.Status}}'"
    echo "RecallFarm $TAG deploye."
    exit 0
  fi
  sleep 5
done
echo "L'API ne repond pas apres 3 minutes. Si elle n'a pas demarre, le service d'execution unique migrate (migrations, droits, seed) a peut-etre echoue : ssh $SERVER 'cd $REMOTE_DIR && $COMPOSE logs --tail=80 migrate api'" >&2
echo "Attention : le .env du serveur vise maintenant $TAG (OPS-TAG-01). Pour revenir : bash infra/deploy/infomaniak/pin-deployed-tag.sh .env <version precedente>, puis docker compose up -d --no-build (DEPLOIEMENT, section Infomaniak)." >&2
exit 1
}

# Execute directement : on deploie ; source (tests) : on ne fait que definir les fonctions.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
