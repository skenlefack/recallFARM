#!/usr/bin/env bash
# Test des controles prealables de deploy.sh (P1.4, DEPLOIEMENT 6.7) : rf_ssh execute localement, avec de FAUX `docker` (ps, exec) et de faux
# resultats SQL. Rien n'est lance sur un serveur. Usage : bash infra/deploy/infomaniak/test-preflight.sh
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy.sh
source "$HERE/deploy.sh"
set +e

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/bin" "$WORK/srv/infra/deploy/infomaniak"
touch "$WORK/srv/.env" "$WORK/srv/docker-compose.yml" "$WORK/srv/infra/deploy/infomaniak/docker-compose.infomaniak.yml"
cat > "$WORK/bin/docker" <<'FAKE'
#!/usr/bin/env bash
# Faux docker : `ps -a -q postgres` -> $FAKE_PS_ALL ; `ps --status running -q postgres` -> $FAKE_PS_RUN ; `exec ... psql` : SQL lu sur l'entree.
args=" $* "
case "$args" in
  *" save "*) exit 0 ;;
  *" ps -a -q --filter "*"label=com.docker.compose.project="*) [ "${FAKE_DOCKER_FAIL:-0}" = 1 ] && exit 1; printf '%s' "${FAKE_PROJ_CTN:-}"; exit 0 ;;
  *" volume ls "*) [ "${FAKE_DOCKER_FAIL:-0}" = 1 ] && exit 1; printf '%s' "${FAKE_VOLS:-}"; exit 0 ;;
  *" volume inspect "*) [ "${FAKE_VOL_INSPECT_OK:-0}" = 1 ] && [ "$3" = "${FAKE_VOL_NAME:-vol_deb12}" ]; exit $? ;;
  *" ps --status running "*) [ "${FAKE_COMPOSE_FAIL:-0}" = 1 ] && exit 1; printf '%s' "${FAKE_PS_RUN:-}"; exit 0 ;;
  *" ps -a "*) [ "${FAKE_COMPOSE_FAIL:-0}" = 1 ] && exit 1; printf '%s' "${FAKE_PS_ALL:-}"; exit 0 ;;
  *" exec "*)
    sql="$(cat)"
    [ "${FAKE_PSQL_FAIL:-0}" = 1 ] && { echo "psql: erreur simulee" >&2; exit 2; }
    case "$sql" in
      *"to_regclass('public.users')"*) echo "${FAKE_HAS_USERS:-t}" ;;
      *"to_regclass('public.typeorm_migrations')"*) echo "${FAKE_HAS_MIG:-t}" ;;
      *"FROM typeorm_migrations"*) printf '%s' "${FAKE_OLD_NAMES:-}" ;;
      *"FROM users"*) printf '%s' "${FAKE_DUP_ROWS:-}" ;;
      *) echo "requete inattendue : $sql" >&2; exit 3 ;;
    esac; exit 0 ;;
esac
echo "docker simule : arguments inattendus : $*" >&2; exit 4
FAKE
chmod +x "$WORK/bin/docker"
export PATH="$WORK/bin:$PATH"

REMOTE_DIR="$WORK/srv"; COMPOSE="docker compose -f docker-compose.yml -f infra/deploy/infomaniak/docker-compose.infomaniak.yml"
rf_ssh() { [ "${FAKE_SSH_FAIL:-0}" = 1 ] && return 255; bash -c "$1"; }

FAIL=0
# run NOM ATTENDU(0|1) MOTIF_DE_SORTIE [VAR=val ...] : verifie le code ET le message (un refus pour la mauvaise raison est un echec).
run() {
  local name="$1" want="$2" pat="$3"; shift 3
  ( for kv in "$@"; do export "${kv?}"; done; rf_preflight_checks ) >"$WORK/out" 2>&1
  local rc=$?
  if [ "$rc" = "$want" ] && grep -q -- "$pat" "$WORK/out"; then echo "ok   $name (code $rc)"; else echo "FAIL $name : code $rc, attendu $want et sortie « $pat »"; sed 's/^/     | /' "$WORK/out"; FAIL=1; fi
}

run "aucun doublon, aucun ancien nom : OK"            0 "peut s.appliquer" FAKE_PS_ALL=abc FAKE_PS_RUN=abc
run "doublons trouves : refus"                        1 "DOUBLONS" FAKE_PS_ALL=abc FAKE_PS_RUN=abc "FAKE_DUP_ROWS=2 comptes : a b"
run "anciens noms de migration : refus"               1 "ANCIENS NOMS" FAKE_PS_ALL=abc FAKE_PS_RUN=abc "FAKE_OLD_NAMES=1761500000023 AddTrial"
run "psql en erreur : refus"                          1 "impossible\|en echec" FAKE_PS_ALL=abc FAKE_PS_RUN=abc FAKE_PSQL_FAIL=1
run "ssh en erreur : refus"                           1 "Echec SSH" FAKE_SSH_FAIL=1
run "compose en erreur : refus"                       1 "Echec SSH" FAKE_COMPOSE_FAIL=1
run "conteneur arrete (existe, ne tourne pas) : refus" 1 "ARRETE" FAKE_PS_ALL=abc FAKE_PS_RUN=
run "aucun conteneur (premier deploiement) : saute"   0 "sautes" FAKE_PS_ALL= FAKE_PS_RUN=
run "base neuve (pas de table users) : OK"            0 "base neuve" FAKE_PS_ALL=abc FAKE_PS_RUN=abc FAKE_HAS_USERS=f FAKE_HAS_MIG=f
mv "$WORK/srv/.env" "$WORK/srv/.env.off"
run "installation absente (pas de .env) : saute"      0 "sautes" FAKE_PS_ALL=abc FAKE_PS_RUN=abc "FAKE_DUP_ROWS=2 comptes : a b"
mv "$WORK/srv/.env.off" "$WORK/srv/.env"

run "docker en erreur (ps --filter / volume ls) : refus" 1 "Echec SSH, docker" FAKE_DOCKER_FAIL=1
run "PRODUCTION : conteneurs + recallfarm_pgdata + postgres en marche : OK" 0 "peut s.appliquer" FAKE_PROJ_CTN=abc FAKE_VOLS=recallfarm_pgdata FAKE_PS_ALL=abc FAKE_PS_RUN=abc
run "volume recree a la main (sans labels, nom par defaut), sans conteneur : refus" 1 "Volume pgdata present" FAKE_PS_ALL= FAKE_PS_RUN= FAKE_VOL_INSPECT_OK=1 FAKE_VOL_NAME=recallfarm_pgdata
printf "PGDATA_VOLUME='vol_deb12' # migration\r\n" > "$WORK/srv/.env"
run ".env avec CR et commentaire de fin de ligne : volume vu" 1 "Volume pgdata present" FAKE_PS_ALL= FAKE_PS_RUN= FAKE_VOL_INSPECT_OK=1
# CRLF seul, sans commentaire qui masquerait le CR (OPS-V2-01 B3 : le \r de tr -d avait ete perdu dans deploy.sh) : volume vu sous son nom exact
printf 'PGDATA_VOLUME=vol_deb12\r\n' > "$WORK/srv/.env"
[ "$(tr -cd '\r' < "$WORK/srv/.env" | wc -c)" = 1 ] || { echo "FAIL le .env de test n'a pas de CR"; FAIL=1; }
run ".env CRLF sans commentaire : volume vol_deb12 vu (CR retire)" 1 "Volume pgdata present" FAKE_PS_ALL= FAKE_PS_RUN= FAKE_VOL_INSPECT_OK=1
: > "$WORK/srv/.env"
# Cas du volume : pgdata present SANS conteneur postgres (apres un down ou un rm) = refus ; detecte par les labels compose OU par PGDATA_VOLUME du .env.
run "volume pgdata (labels) sans conteneur : refus"   1 "Volume pgdata present" FAKE_PS_ALL= FAKE_PS_RUN= FAKE_VOLS=recallfarm_pgdata
echo "PGDATA_VOLUME='vol_deb12'" > "$WORK/srv/.env"
run "PGDATA_VOLUME du .env sans conteneur : refus"    1 "Volume pgdata present" FAKE_PS_ALL= FAKE_PS_RUN= FAKE_VOL_INSPECT_OK=1
run "PGDATA_VOLUME du .env, volume absent : saute"    0 "sautes" FAKE_PS_ALL= FAKE_PS_RUN= FAKE_VOL_INSPECT_OK=0
: > "$WORK/srv/.env"
mv "$WORK/srv/.env" "$WORK/srv/.env.off"
run "fichiers absents mais conteneurs du projet : refus" 1 "fichiers de deploiement manquent" FAKE_PROJ_CTN=abc
run "fichiers absents mais volume du projet : refus"  1 "fichiers de deploiement manquent" FAKE_VOLS=recallfarm_pgdata
mv "$WORK/srv/.env.off" "$WORK/srv/.env"

# Niveau main : rf_build, rf_check_clean neutralises ; rf_ssh enregistre ses appels et ne livre rien. Un refus en 2b ne doit livrer AUCUN fichier.
LOG="$WORK/ssh.log"
rf_build() { :; }; rf_check_clean() { :; }
rf_ssh() {
  [ "${FAKE_SSH_FAIL:-0}" = 1 ] && return 255
  echo "$1" >> "$LOG"
  case "$1" in
    *"COMPOSE="*"bash -s"*|*PGOPTIONS*) bash -c "$1" ;;
    *"tar xzf"*|*"docker load"*|*"bash -s"*) cat >/dev/null ;;
    *) return 0 ;;
  esac
}
runmain() {
  local name="$1" want="$2" pat="$3" delivered="$4" preflight="$5"; shift 5
  : > "$LOG"
  ( for kv in "$@"; do export "${kv?}"; done; export SSH_KEY=x REMOTE_DIR="$WORK/srv" DOMAIN=test.invalid; main ${MAIN_ARGS:-} ) >"$WORK/out" 2>&1
  local rc=$? d=0 pf=0
  grep -q "tar xzf" "$LOG" && d=1
  grep -q "COMPOSE=.*bash -s" "$LOG" && pf=1
  if [ "$rc" = "$want" ] && grep -q -- "$pat" "$WORK/out" && [ "$d" = "$delivered" ] && [ "$pf" = "$preflight" ]; then
    echo "ok   main : $name (code $rc, fichiers livres=$d, controles lances=$pf)"
  else
    echo "FAIL main : $name : code $rc (attendu $want), livres=$d (attendu $delivered), controles=$pf (attendu $preflight)"; sed 's/^/     | /' "$WORK/out"; FAIL=1
  fi
}
runmain "refus en 2b : aucun fichier livre"       1 "DOUBLONS" 0 1 FAKE_PS_ALL=abc FAKE_PS_RUN=abc "FAKE_DUP_ROWS=2 comptes : a b"
runmain "controles OK : fichiers livres"           0 "deploye" 1 1 FAKE_PS_ALL=abc FAKE_PS_RUN=abc
runmain "CHECK_EMAIL_DUPLICATES=0 : controles sautes" 0 "deploye" 1 0 CHECK_EMAIL_DUPLICATES=0 FAKE_PS_ALL=abc FAKE_PS_RUN=abc "FAKE_DUP_ROWS=2 comptes : a b"
MAIN_ARGS=--files-only runmain "--files-only : controles sautes, fichiers livres" 0 "files-only" 1 0 FAKE_PS_ALL=abc FAKE_PS_RUN=abc "FAKE_DUP_ROWS=2 comptes : a b"

# Valeur de CHECK_EMAIL_DUPLICATES : 0 ou 1 seulement, refus AVANT toute action. Tout est neutralise : une regression n'ecrit rien en local.
( rf_ssh() { echo "EFFET DE BORD : rf_ssh appele" >&2; return 99; }
  rf_build() { echo "EFFET DE BORD : rf_build appele" >&2; return 99; }
  rf_check_clean() { echo "EFFET DE BORD : rf_check_clean appele" >&2; return 99; }
  SSH_KEY=x CHECK_EMAIL_DUPLICATES=oui main ) >"$WORK/out" 2>&1; rc=$?
if [ "$rc" = 2 ] && grep -q "0 ou 1" "$WORK/out" && ! grep -q "EFFET DE BORD" "$WORK/out"; then echo "ok   CHECK_EMAIL_DUPLICATES=oui : refuse (code 2), aucun effet de bord"; else echo "FAIL CHECK_EMAIL_DUPLICATES=oui : code $rc"; sed 's/^/     | /' "$WORK/out"; FAIL=1; fi

[ "$FAIL" = 0 ] && echo "Tous les cas passent." || echo "ECHEC."
exit "$FAIL"
