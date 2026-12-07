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

# Valeur de CHECK_EMAIL_DUPLICATES : 0 ou 1 seulement (refus avant toute action).
out="$(SSH_KEY=x CHECK_EMAIL_DUPLICATES=oui main 2>&1)"; rc=$?
if [ "$rc" = 2 ] && grep -q "0 ou 1" <<<"$out"; then echo "ok   CHECK_EMAIL_DUPLICATES=oui : refuse (code 2)"; else echo "FAIL CHECK_EMAIL_DUPLICATES=oui : code $rc"; FAIL=1; fi

[ "$FAIL" = 0 ] && echo "Tous les cas passent." || echo "ECHEC."
exit "$FAIL"
