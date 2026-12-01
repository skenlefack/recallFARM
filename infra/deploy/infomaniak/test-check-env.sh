#!/usr/bin/env bash
# Demonstration/test de check-env.sh : bash infra/deploy/infomaniak/test-check-env.sh
set -uo pipefail
H="$(cd "$(dirname "$0")" && pwd)/check-env.sh"; T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
ko() { echo "[test] ECHEC : $*" >&2; exit 1; }
good() { cat <<G
NODE_ENV=production
TZ=Africa/Douala
PUBLIC_VERIFY_URL=https://pilote.recallfarm.app/verifier
POSTGRES_PASSWORD=$(printf 'p%.0s' {1..24})
REDIS_PASSWORD=$(printf 'r%.0s' {1..24})
RF_OWNER_PASSWORD=$(printf 'o%.0s' {1..24})
RF_APP_PASSWORD=$(printf 'x%.0s' {1..24})
JWT_ACCESS_SECRET=$(printf 'a%.0s' {1..48})
JWT_REFRESH_SECRET=$(printf 'b%.0s' {1..48})
PAYMENT_WEBHOOK_SECRET=$(printf 'c%.0s' {1..48})
METRICS_TOKEN=$(printf 'd%.0s' {1..32})
INBOUND_SECRET=$(printf 'e%.0s' {1..48})
OTP_DEV_ECHO=false
SEED_ON_START=false
G
}
run() { out=$(bash "$H" "$1" 2>&1); rc=$?; }
good > "$T/ok"; run "$T/ok"; [ "$rc" = 0 ] || ko "un .env valide est refuse : $out"; echo "[test] ok 1 : .env valide accepte"
expect_refuse() { # nom sed-expression motif
  good | sed "$2" > "$T/$1"; run "$T/$1"
  [ "$rc" = 1 ] || ko "$1 : doit etre refuse (rc=$rc) : $out"
  echo "$out" | grep -q -- "$3" || ko "$1 : motif '$3' absent : $out"
  # jamais de valeur secrete dans la sortie
  echo "$out" | grep -Eq 'aaaaaaaa|bbbbbbbb|cccccccc|dddddddd|eeeeeeee' && ko "$1 : une valeur secrete est affichee"
  echo "[test] ok : $1"
}
expect_refuse echo 's/^OTP_DEV_ECHO=.*/OTP_DEV_ECHO=true/' 'OTP_DEV_ECHO=true'
expect_refuse seed 's/^SEED_ON_START=.*/SEED_ON_START=true/' 'SEED_ON_START=true sans ALLOW_DEMO_SEED'
expect_refuse exemple 's/^JWT_ACCESS_SECRET=.*/JWT_ACCESS_SECRET=CHANGE_ME_access/' 'JWT_ACCESS_SECRET'
expect_refuse court 's/^JWT_REFRESH_SECRET=.*/JWT_REFRESH_SECRET=trop-court/' '32 caracteres au moins'
expect_refuse vide 's/^PAYMENT_WEBHOOK_SECRET=.*/PAYMENT_WEBHOOK_SECRET=/' 'PAYMENT_WEBHOOK_SECRET vide'
expect_refuse identiques "s/^JWT_REFRESH_SECRET=.*/JWT_REFRESH_SECRET=$(printf 'a%.0s' {1..48})/" 'identique a un autre secret'
expect_refuse owner_exemple 's/^RF_OWNER_PASSWORD=.*/RF_OWNER_PASSWORD=CHANGE_ME_owner_password/' 'RF_OWNER_PASSWORD'
expect_refuse app_identique "s/^RF_APP_PASSWORD=.*/RF_APP_PASSWORD=$(printf 'o%.0s' {1..24})/" 'identique a un autre secret'
expect_refuse app_manquant '/^RF_APP_PASSWORD=/d' 'RF_APP_PASSWORD vide'
expect_refuse verify_absent '/^PUBLIC_VERIFY_URL=/d' 'PUBLIC_VERIFY_URL absent'
expect_refuse verify_http 's#^PUBLIC_VERIFY_URL=.*#PUBLIC_VERIFY_URL=http://pilote.recallfarm.app/verifier#' 'PUBLIC_VERIFY_URL absent ou pas en https'
expect_refuse verify_exemple 's#^PUBLIC_VERIFY_URL=.*#PUBLIC_VERIFY_URL=https://app.example.org/verifier#' 'valeur d.exemple'
expect_refuse inbound 's/^INBOUND_SECRET=.*/INBOUND_SECRET=CHANGE_ME_inbound/' 'INBOUND_SECRET'
good | sed 's/^SEED_ON_START=.*/SEED_ON_START=true/' > "$T/recette"; echo "ALLOW_DEMO_SEED=1" >> "$T/recette"; run "$T/recette"
[ "$rc" = 1 ] && echo "$out" | grep -q DEMO_ADMIN_PHONE || ko "seed de recette sans DEMO_ADMIN_PHONE doit etre refuse : $out"; echo "[test] ok : ALLOW_DEMO_SEED=1 sans DEMO_ADMIN_PHONE refuse"
echo "DEMO_ADMIN_PHONE=+33600000000" >> "$T/recette"; run "$T/recette"
[ "$rc" = 0 ] || ko "seed de recette complet refuse : $out"; echo "[test] ok : seed accepte avec ALLOW_DEMO_SEED=1 et DEMO_ADMIN_PHONE (recette)"
good | grep -v '^METRICS_TOKEN=' > "$T/manque"; before=$(grep -c . "$T/manque"); bash "$H" "$T/manque" --fix-missing >/dev/null 2>&1; rc=$?
[ "$rc" = 0 ] && grep -q '^METRICS_TOKEN=' "$T/manque" && [ "$(grep -c '^JWT_ACCESS_SECRET=' "$T/manque")" = 1 ] || ko "--fix-missing"
echo "[test] ok : --fix-missing ajoute le secret absent sans toucher aux autres"
expect_refuse migration_oubliee '$a RF_COLLATION_MIGRATION=1' 'RF_COLLATION_MIGRATION=1 reste'
expect_refuse migration_en_cours '$a RF_MIGRATION_IN_PROGRESS=1' 'RF_MIGRATION_IN_PROGRESS=1 dans le .env'
# cm3 : volume de la migration Debian 12 present sans PGDATA_VOLUME => refuse (docker remplace par une doublure)
mkdir -p "$T/bin"; printf '#!/bin/sh
[ "$1 $2 $3" = "volume inspect recallfarm_pgdata_deb12" ] && exit 0
exit 1
' > "$T/bin/docker"; chmod +x "$T/bin/docker"
good > "$T/vol"; out=$(PATH="$T/bin:$PATH" bash "$H" "$T/vol" 2>&1); rc=$?
[ "$rc" = 1 ] && echo "$out" | grep -q "PGDATA_VOLUME est absent" || ko "volume deb12 sans PGDATA_VOLUME doit etre refuse : $out"
echo "PGDATA_VOLUME=recallfarm_pgdata_deb12" >> "$T/vol"; out=$(PATH="$T/bin:$PATH" bash "$H" "$T/vol" 2>&1); rc=$?
[ "$rc" = 0 ] || ko "avec PGDATA_VOLUME le .env doit etre accepte : $out"
echo "[test] ok : volume recallfarm_pgdata_deb12 sans PGDATA_VOLUME refuse ; avec la variable accepte"
echo "[test] OK"
