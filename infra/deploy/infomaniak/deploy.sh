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
#             phrase des sauvegardes au coffre : le premier deploiement s'arrete tant que ce n'est pas fait),
#             CHECK_EMAIL_DUPLICATES (defaut 1 pour P1.4 ; 0 = desactiver) : controle prealable en LECTURE SEULE des doublons lower(email) et
#             des anciens noms de migration ...023/...024 ; refuse le deploiement s'il y en a (DEPLOIEMENT 6.7).
set -euo pipefail

# Trois points d'extension, que test-collation-guard.sh redefinit apres avoir SOURCE ce fichier (aucune variable de test en production) :
rf_ssh() { ssh -i "$SSH_KEY" -o BatchMode=yes -o ConnectTimeout=20 "$SERVER" "$@"; }
# Valeurs factices pour les variables obligatoires (${X:?}) de docker-compose.yml : seule la lecture du compose au build les demande ;
# elles ne vont ni dans les images ni sur le serveur (test : test-build-env.sh). Une nouvelle variable obligatoire s'ajoute ici.
rf_build() {
  # -f : un COMPOSE_FILE du poste (pitr) n'entre pas au build.
  POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-build-only}" \
  REDIS_PASSWORD="${REDIS_PASSWORD:-build-only}" \
  RF_OWNER_PASSWORD="${RF_OWNER_PASSWORD:-build-only}" \
  RF_APP_PASSWORD="${RF_APP_PASSWORD:-build-only}" \
  TAG="$TAG" docker compose -f docker-compose.yml build api web postgres
}
# Requete psql en lecture seule dans le conteneur postgres du serveur (SQL sur l'entree standard, super-utilisateur d'exploitation du conteneur).
rf_psql_ro() {
  rf_ssh "cd '$REMOTE_DIR' && $COMPOSE exec -T postgres sh -c 'PGOPTIONS=\"-c default_transaction_read_only=on\" psql -X -v ON_ERROR_STOP=1 -At -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\"'"
}
# Doublons d'e-mail a la casse pres (migration 026, EMAIL_DUPLICATES_SQL d'apps/api/src/database/email-duplicates.ts) : meme regroupement, mais
# on n'affiche JAMAIS d'adresse (identifiants seulement : la sortie finit dans le terminal et les journaux). Ne modifie rien.
rf_check_email_duplicates() {
  local has_users dup
  has_users="$(echo "SELECT to_regclass('public.users') IS NOT NULL" | rf_psql_ro)" || { echo "Controle des doublons impossible (base injoignable) : deploiement refuse." >&2; return 1; }
  if [ "$has_users" != "t" ]; then echo "    table users absente (base neuve) : rien a controler."; return 0; fi
  dup="$(rf_psql_ro <<'SQL'
SELECT count(*)::int || ' comptes : ' || array_to_string(array_agg(id ORDER BY created_at, id), ' ')
  FROM users
 WHERE email IS NOT NULL AND deleted_at IS NULL
 GROUP BY lower(email)
HAVING count(*) > 1
 ORDER BY count(*) DESC, min(created_at), min(id::text)
SQL
)" || { echo "Controle des doublons en echec : deploiement refuse (rien n'a ete modifie)." >&2; return 1; }
  if [ -n "$dup" ]; then
    echo "DOUBLONS d'e-mail (a la casse pres) : la migration 026 refuserait de s'appliquer. Groupes (identifiants) :" >&2
    echo "$dup" >&2
    echo "Ne pas deployer : resolution a decider avec le proprietaire du produit (DEPLOIEMENT 6.7)." >&2
    return 1
  fi
  echo "    aucun doublon d'e-mail : la migration 026 peut s'appliquer."
}
# Anciens noms de migration (DA-P14-01 point 9) : 023/024 sont devenues 1761500000026/27. Une base migree par l'ancien code porte ...023/...024 :
# 027 refuserait et le nouveau code ne saurait pas defaire ...024. Lecture seule ; refus si une ligne sort.
rf_check_old_migration_names() {
  local has_tbl old
  has_tbl="$(echo "SELECT to_regclass('public.typeorm_migrations') IS NOT NULL" | rf_psql_ro)" || { echo "Controle des anciens noms de migration impossible : deploiement refuse." >&2; return 1; }
  if [ "$has_tbl" != "t" ]; then return 0; fi
  old="$(echo "SELECT name FROM typeorm_migrations WHERE name ~ '176150000002[34]\$'" | rf_psql_ro)" || { echo "Controle des anciens noms de migration en echec : deploiement refuse." >&2; return 1; }
  if [ -n "$old" ]; then
    echo "ANCIENS NOMS de migration presents dans typeorm_migrations :" >&2
    echo "$old" >&2
    echo "Ne pas deployer : avec l'image precedente, migration:revert jusqu'a defaire ...023 inclus, ou recreer la base jetable (DEPLOIEMENT 6.7 point 0)." >&2
    return 1
  fi
  echo "    aucun ancien nom de migration (...023/...024)."
}
# Controles prealables de P1.4 (2b), en lecture seule, avec les fichiers DEJA en place sur le serveur : un refus ne laisse rien de nouveau
# hormis les images chargees. Etat lu SUR LE SERVEUR (projet compose "recallfarm", volume pgdata par ses labels compose, par PGDATA_VOLUME du .env ET par le nom par defaut recallfarm_pgdata) :
#   NOINSTALL : ni fichiers, ni conteneur du projet, ni volume pgdata = premier deploiement : sautes ;
#   NOCONTAINER : fichiers en place, aucun conteneur postgres ET aucun volume pgdata : sautes ;
#   RUNNING : controles lances ;
#   REFUS : conteneur postgres ARRETE, volume pgdata SANS conteneur (apres un down ou un rm : l'etape 5 recreerait postgres, 026/027 refuseraient et l'API
#           resterait arretee), fichiers manquants alors que des conteneurs ou un volume existent, echec SSH, docker ou compose.
rf_preflight_checks() {
  local st
  st="$(rf_ssh "REMOTE_DIR='$REMOTE_DIR' COMPOSE='$COMPOSE' bash -s" <<'REMOTE'
P=recallfarm
ctn="$(docker ps -a -q --filter "label=com.docker.compose.project=$P")" || exit 1
vols="$(docker volume ls -q --filter "label=com.docker.compose.project=$P" --filter "label=com.docker.compose.volume=pgdata")" || exit 1
have=0
if cd "$REMOTE_DIR" 2>/dev/null && [ -f .env ] && [ -f docker-compose.yml ] && [ -f infra/deploy/infomaniak/docker-compose.infomaniak.yml ]; then have=1; fi
# Volume nomme par PGDATA_VOLUME du .env (CR, guillemets et commentaire de fin de ligne retires) ; a defaut le volume par defaut du compose. Inspecte meme sans
# fichiers et sans labels : un volume recree a la main (restauration) doit etre vu.
V="$(sed -n 's/^PGDATA_VOLUME=//p' "$REMOTE_DIR/.env" 2>/dev/null | tail -1 | tr -d "'\"" | tr -d $'\r' | sed 's/[[:space:]]*#.*$//')"
V="${V:-${P}_pgdata}"
if docker volume inspect "$V" >/dev/null 2>&1; then vols="$vols $V"; fi
vols="$(echo $vols)"
if [ "$have" = 0 ]; then
  if [ -n "$ctn" ] || [ -n "$vols" ]; then echo MISSINGFILES; else echo NOINSTALL; fi
  exit 0
fi
a="$($COMPOSE ps -a -q postgres)" || exit 1
r="$($COMPOSE ps --status running -q postgres)" || exit 1
if [ -z "$a" ]; then
  if [ -n "$vols" ]; then echo VOLUMENOCONTAINER; else echo NOCONTAINER; fi
elif [ -z "$r" ]; then echo STOPPED
else echo RUNNING; fi
REMOTE
)" || { echo "Echec SSH, docker ou compose pendant le controle prealable : deploiement refuse." >&2; return 1; }
  case "$st" in
    NOINSTALL|NOCONTAINER) echo "    pas d'installation ou pas de conteneur postgres ni de volume pgdata (premier deploiement) : controles sautes." ;;
    STOPPED) echo "Le conteneur postgres existe mais est ARRETE : controles impossibles, deploiement refuse. Le demarrer a la main (compose up -d postgres), puis relancer." >&2; return 1 ;;
    VOLUMENOCONTAINER) echo "Volume pgdata present sans conteneur postgres : controles impossibles, deploiement refuse. Demarrer postgres a la main (compose up -d postgres), puis relancer." >&2; return 1 ;;
    MISSINGFILES) echo "Des conteneurs ou un volume du projet existent mais les fichiers de deploiement manquent sur le serveur : deploiement refuse (verifier $REMOTE_DIR)." >&2; return 1 ;;
    RUNNING) rf_check_email_duplicates || return 1; rf_check_old_migration_names || return 1 ;;
    *) echo "Reponse inattendue du controle prealable ($st) : deploiement refuse." >&2; return 1 ;;
  esac
}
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
case "${CHECK_EMAIL_DUPLICATES:-1}" in 0|1) ;; *) echo "CHECK_EMAIL_DUPLICATES : 0 ou 1 seulement (valeur recue : ${CHECK_EMAIL_DUPLICATES})." >&2; return 2 ;; esac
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

case "${CHECK_EMAIL_DUPLICATES:-1}" in
  1) if [ "$FILES_ONLY" = 0 ]; then
       echo "==> 2b/6 Controles prealables en lecture seule (doublons d'e-mail, anciens noms de migration ; P1.4)"
       rf_preflight_checks || exit 1
     fi ;;
  *) ;;
esac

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
# Poivre des essais (OPS-V2-01, ADR-018) : controle ici (avant tout arret de l'API) MAIS jamais genere ici : etape manuelle, une fois par serveur,
# `bash infra/deploy/infomaniak/ensure-trial-pepper.sh .env` puis copie au coffre (DEPLOIEMENT 6.8). Premiere installation : le .env est cree par ce
# script, le controle refuse, on lance ensure-trial-pepper.sh sur le serveur puis on relance deploy.sh.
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
