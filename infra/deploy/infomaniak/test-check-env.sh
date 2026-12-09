#!/usr/bin/env bash
# Demonstration/test de check-env.sh : bash infra/deploy/infomaniak/test-check-env.sh
set -uo pipefail
H="$(cd "$(dirname "$0")" && pwd)/check-env.sh"; T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
ko() { echo "[test] ECHEC : $*" >&2; exit 1; }
good() { cat <<G
NODE_ENV=production
TZ=Africa/Douala
PUBLIC_VERIFY_URL=https://pilote.recallfarm.app/verifier
PUBLIC_APP_URL=https://pilote.recallfarm.app
POSTGRES_PASSWORD=$(printf 'p%.0s' {1..24})
REDIS_PASSWORD=$(printf 'r%.0s' {1..24})
RF_OWNER_PASSWORD=$(printf 'o%.0s' {1..24})
RF_APP_PASSWORD=$(printf 'x%.0s' {1..24})
JWT_ACCESS_SECRET=$(printf 'a%.0s' {1..48})
JWT_REFRESH_SECRET=$(printf 'b%.0s' {1..48})
PAYMENT_WEBHOOK_SECRET=$(printf 'c%.0s' {1..48})
METRICS_TOKEN=$(printf 'd%.0s' {1..32})
INBOUND_SECRET=$(printf 'e%.0s' {1..48})
TRIAL_HASH_PEPPER=MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlBQkNERUY=
TRIAL_HASH_KEY_ID=k1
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
expect_refuse proxy_zero '$a TRUST_PROXY_HOPS=0' 'TRUST_PROXY_HOPS=0'
good | sed '$a TRUST_PROXY_HOPS=1' > "$T/proxy1"; run "$T/proxy1"; [ "$rc" = 0 ] || ko "TRUST_PROXY_HOPS=1 doit etre accepte : $out"; echo "[test] ok : TRUST_PROXY_HOPS=1 accepte"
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
# Agregateurs de paiement (ADR-017) : garde-fous sur PAYMENT_*
add_ok() { # nom ligne : .env valide + ligne -> accepte
  { good; echo "$2"; } > "$T/$1"; run "$T/$1"; [ "$rc" = 0 ] || ko "$1 : doit etre accepte : $out"; echo "[test] ok : $1 accepte"
}
expect_refuse_add() { # nom ligne motif
  { good; echo "$2"; } > "$T/$1"; run "$T/$1"
  [ "$rc" = 1 ] || ko "$1 : doit etre refuse (rc=$rc) : $out"; echo "$out" | grep -q -- "$3" || ko "$1 : motif '$3' absent : $out"; echo "[test] ok : $1 refuse"
}
add_ok email_connector 'EMAIL_PROVIDER=connector'
add_ok email_from 'EMAIL_FROM=no-reply@recallfarm.com'
add_ok email_limites 'OTP_EMAIL_PER_24H=20'
expect_refuse_add email_provider_smtp 'EMAIL_PROVIDER=smtp' 'EMAIL_PROVIDER'
expect_refuse_add email_from_nom 'EMAIL_FROM=RecallFarm <no-reply@recallfarm.com>' 'EMAIL_FROM'
expect_refuse_add email_1h_zero 'OTP_EMAIL_PER_1H=0' 'OTP_EMAIL_PER_1H : entier'
expect_refuse_add email_1h_sup_24h 'OTP_EMAIL_PER_1H=11' 'ne peut pas depasser'
expect_refuse_add email_1h_sup_defaut 'OTP_EMAIL_PER_1H=7' 'ne peut pas depasser'
{ good; echo 'EMAIL_PROVIDER=simulator'; } > "$T/email_sim_prod"; run "$T/email_sim_prod"
[ "$rc" = 0 ] && echo "$out" | grep -q "EMAIL_PROVIDER n'est pas connector en production" || ko "email_sim_prod : accepte avec avertissement attendu (rc=$rc) : $out"; echo "[test] ok : EMAIL_PROVIDER=simulator en production accepte avec avertissement"
{ good; echo 'EMAIL_PROVIDER=connector'; } > "$T/email_conn_prod"; run "$T/email_conn_prod"
[ "$rc" = 0 ] && ! echo "$out" | grep -q "EMAIL_PROVIDER n'est pas connector" || ko "email_conn_prod : aucun avertissement attendu (rc=$rc) : $out"; echo "[test] ok : EMAIL_PROVIDER=connector en production sans avertissement"
expect_refuse_add email_24h_texte 'OTP_EMAIL_PER_24H=dix' 'OTP_EMAIL_PER_24H'
# Connexion par mot de passe (D-13) : PUBLIC_APP_URL des liens, drapeaux et bornes.
expect_refuse app_url_absente '/^PUBLIC_APP_URL=/d' 'PUBLIC_APP_URL absent ou pas en https'
expect_refuse app_url_http 's#^PUBLIC_APP_URL=.*#PUBLIC_APP_URL=http://pilote.recallfarm.app#' 'PUBLIC_APP_URL absent ou pas en https'
expect_refuse app_url_exemple 's#^PUBLIC_APP_URL=.*#PUBLIC_APP_URL=https://app.example.org#' 'valeur d.exemple'
expect_refuse_add dev_echo_liens 'AUTH_DEV_ECHO_LINKS=true' 'AUTH_DEV_ECHO_LINKS=true'
add_ok dev_echo_liens_faux 'AUTH_DEV_ECHO_LINKS=false'
add_ok otp_email_coupe 'OTP_EMAIL_ENABLED=false'
expect_refuse_add otp_email_texte 'OTP_EMAIL_ENABLED=peut-etre' 'OTP_EMAIL_ENABLED'
add_ok scrypt_ln_15 'AUTH_SCRYPT_LN=15'
expect_refuse_add scrypt_ln_13 'AUTH_SCRYPT_LN=13' 'AUTH_SCRYPT_LN'
expect_refuse_add scrypt_ln_18 'AUTH_SCRYPT_LN=18' 'AUTH_SCRYPT_LN'
expect_refuse_add scrypt_p_0 'AUTH_SCRYPT_P=0' 'AUTH_SCRYPT_P'
expect_refuse_add hash_file_texte 'AUTH_HASH_QUEUE=beaucoup' 'AUTH_HASH_QUEUE'
add_ok hash_file_zero 'AUTH_HASH_QUEUE=0'
expect_refuse_add hash_concurrence_0 'AUTH_HASH_CONCURRENCY=0' 'AUTH_HASH_CONCURRENCY'
expect_refuse_add postmark_dans_env 'POSTMARK_SERVER_TOKEN=pm-0123456789abcdef' 'connectors.env'
add_ok grace_72 'PAYMENT_SECRET_GRACE_H=72'
add_ok grace_0 'PAYMENT_SECRET_GRACE_H=0'
expect_refuse_add grace_73 'PAYMENT_SECRET_GRACE_H=73' 'PAYMENT_SECRET_GRACE_H'
expect_refuse_add grace_texte 'PAYMENT_SECRET_GRACE_H=24h' 'PAYMENT_SECRET_GRACE_H'
add_ok hotes_ok 'PAYMENT_ALLOWED_HOSTS=api.nokash.app,autre.exemple.net'
expect_refuse_add hotes_schema 'PAYMENT_ALLOWED_HOSTS=https://api.nokash.app' 'PAYMENT_ALLOWED_HOSTS'
expect_refuse_add hotes_joker 'PAYMENT_ALLOWED_HOSTS=*.nokash.app' 'PAYMENT_ALLOWED_HOSTS'
add_ok allow_nokash 'PAYMENT_ENV_ALLOWLIST=NOKASH_*'
expect_refuse_add allow_joker_seul 'PAYMENT_ENV_ALLOWLIST=*' 'PAYMENT_ENV_ALLOWLIST'
expect_refuse_add allow_jwt 'PAYMENT_ENV_ALLOWLIST=JWT_*' 'couvre JWT_'
expect_refuse_add allow_court 'PAYMENT_ENV_ALLOWLIST=J*' 'trop court'
expect_refuse_add allow_nom_exact 'PAYMENT_ENV_ALLOWLIST=NOKASH_X,METRICS_TOKEN' 'couvre METRICS_TOKEN'
expect_refuse_add allow_minuscules 'PAYMENT_ENV_ALLOWLIST=nokash_*' 'PAYMENT_ENV_ALLOWLIST'
add_ok ip_ok 'PAYMENT_EGRESS_IPS=203.0.113.10'
expect_refuse_add ip_mauvaise 'PAYMENT_EGRESS_IPS=203.0.113.10/32' 'PAYMENT_EGRESS_IPS'
expect_refuse_add trousseau_absent "PAYMENT_KEYRING_HOST_FILE=$T/inexistant.json" 'absent ou vide'
: > "$T/vide.json"; expect_refuse_add trousseau_vide "PAYMENT_KEYRING_HOST_FILE=$T/vide.json" 'absent ou vide'
export KEYRING_OWNER_UID="$(id -u)"
mkdir -p "$T/kd"; echo '{}' > "$T/kd/kr.json"; chmod 400 "$T/kd/kr.json"
if [ "$(stat -c %a "$T/kd/kr.json")" = 400 ]; then
  add_ok trousseau_ok "PAYMENT_KEYRING_HOST_FILE=$T/kd/kr.json"
  KEYRING_OWNER_UID=1 expect_refuse_add trousseau_proprietaire "PAYMENT_KEYRING_HOST_FILE=$T/kd/kr.json" 'proprietaire uid'
  # depot : un lien symbolique vers un fichier du depot ne contourne pas la garde (realpath)
  mkdir -p "$T/depot/infra/deploy/infomaniak" "$T/depot/secret"; cp "$H" "$T/depot/infra/deploy/infomaniak/check-env.sh"
  echo '{}' > "$T/depot/secret/kr.json"; chmod 400 "$T/depot/secret/kr.json"; ln -s "$T/depot/secret/kr.json" "$T/lien.json"
  { good; echo "PAYMENT_KEYRING_HOST_FILE=$T/lien.json"; } > "$T/lienenv"; out=$(bash "$T/depot/infra/deploy/infomaniak/check-env.sh" "$T/lienenv" 2>&1); rc=$?
  [ "$rc" = 1 ] && echo "$out" | grep -q 'dans le depot' || ko "trousseau_depot_lien : doit etre refuse : $out"; echo "[test] ok : trousseau_depot_lien refuse (realpath)"
  chmod 644 "$T/kd/kr.json"; expect_refuse_add trousseau_droits "PAYMENT_KEYRING_HOST_FILE=$T/kd/kr.json" 'droits 644'
  chmod 400 "$T/kd/kr.json"
  if [ "$(id -u)" != 0 ]; then # root traverse tout : cas rejoue seulement en utilisateur ordinaire
    chmod 600 "$T/kd"; expect_refuse_add trousseau_repertoire_ferme "PAYMENT_KEYRING_HOST_FILE=$T/kd/kr.json" 'pas traversable'; chmod 711 "$T/kd"
    add_ok trousseau_repertoire_0711 "PAYMENT_KEYRING_HOST_FILE=$T/kd/kr.json"
  else echo "[test] note : execute en root, cas repertoire non traversable ignore (rejouer sans root)"; fi
else echo "[test] note : droits POSIX indisponibles sur ce poste, cas trousseau ignores (a rejouer sous Linux)"; fi
{ good; echo 'PAYMENT_ALLOWED_HOSTS=203.0.113.10'; } > "$T/iplit"; run "$T/iplit"; echo "$out" | grep -q 'litteral IP' || ko "litteral IP non signale"; echo "[test] ok : litteral IP dans PAYMENT_ALLOWED_HOSTS signale"
# Poivre des empreintes d'essai (ADR-018, OPS-V2-01) : memes regles que l'API (trialPepperConfigProblem). Aucune valeur n'apparait dans la sortie.
b64() { head -c "$1" /dev/zero | tr '\0' 'x' | base64 | tr -d '\n'; }
pepper_refuse() { # nom ligne(s) motif marqueur-qui-ne-doit-pas-sortir
  { good | grep -v '^TRIAL_HASH_PEPPER='; printf '%s\n' "$2"; } > "$T/$1"; run "$T/$1"
  [ "$rc" = 1 ] || ko "$1 : doit etre refuse (rc=$rc) : $out"; echo "$out" | grep -q -- "$3" || ko "$1 : motif '$3' absent : $out"
  [ -z "${4:-}" ] || ! echo "$out" | grep -qF -- "$4" || ko "$1 : la valeur du poivre est affichee"
  echo "[test] ok : $1 refuse"
}
OK32=$(b64 32); OK48=$(head -c 48 /dev/zero | tr '\0' 'y' | base64 | tr -d '\n')
{ good | grep -v '^TRIAL_HASH_PEPPER='; } > "$T/pabs"; run "$T/pabs"
[ "$rc" = 1 ] && echo "$out" | grep -q 'TRIAL_HASH_PEPPER absent' || ko "poivre absent : doit etre refuse : $out"; echo "[test] ok : poivre_absent refuse (production par defaut du compose : NODE_ENV absent aussi)"
{ good | grep -Ev '^(TRIAL_HASH_PEPPER|NODE_ENV)='; } > "$T/pabs2"; run "$T/pabs2"; [ "$rc" = 1 ] || ko "poivre absent sans NODE_ENV : doit etre refuse"
echo "[test] ok : poivre_absent_sans_NODE_ENV refuse"
pepper_refuse poivre_vide 'TRIAL_HASH_PEPPER=' 'TRIAL_HASH_PEPPER absent'
SHORT=$(b64 31); pepper_refuse poivre_31_octets "TRIAL_HASH_PEPPER=$SHORT" '31 octets, 32 au moins' "$SHORT"
SHORT16=$(b64 16); pepper_refuse poivre_court "TRIAL_HASH_PEPPER=$SHORT16" '16 octets, 32 au moins' "$SHORT16"
pepper_refuse poivre_non_base64 'TRIAL_HASH_PEPPER=ceci-n-est-pas~du-base64!!' 'pas du base64 strict' 'ceci-n-est-pas'
pepper_refuse poivre_alphabet_url "TRIAL_HASH_PEPPER=$(printf '%s' "$OK48" | tr '+/' '-_' | sed 's/eX/-_/')" 'pas du base64 strict'
pepper_refuse poivre_sans_rembourrage "TRIAL_HASH_PEPPER=${OK32%=}" 'pas du base64 strict' "${OK32%=}"
pepper_refuse poivre_espace "TRIAL_HASH_PEPPER=${OK32:0:20} ${OK32:20}" 'pas du base64 strict' "${OK32:0:20}"
pepper_refuse poivre_non_canonique "TRIAL_HASH_PEPPER=$(printf 'A%.0s' {1..42})B=" 'base64 non canonique'
EX=$(printf 'change-me-please-%020d' 1 | base64 | tr -d '\n'); pepper_refuse poivre_exemple_decode "TRIAL_HASH_PEPPER=$EX" "valeur d'exemple" "$EX"
EX2=$(printf 'ThisIsAnExample0123456789abcdefghij' | base64 | tr -d '\n'); pepper_refuse poivre_exemple_example "TRIAL_HASH_PEPPER=$EX2" "valeur d'exemple" "$EX2"
EX3=$(printf 'mot-de-PASSWORD-0123456789abcdefghij' | base64 | tr -d '\n'); pepper_refuse poivre_exemple_password "TRIAL_HASH_PEPPER=$EX3" "valeur d'exemple" "$EX3"
pepper_refuse poivre_exemple_litteral 'TRIAL_HASH_PEPPER=CHANGE_ME_pepper' 'TRIAL_HASH_PEPPER invalide'
OLD=$(head -c 40 /dev/zero | tr '\0' 'z' | base64 | tr -d '\n')
# envcase nom rc-attendu motif-ou-vide cles-a-retirer(regex) ligne... : .env valide SANS ces cles (une seule definition de chaque : un doublon est
# refuse, revue OPS-V2-01 B1), plus les lignes donnees (octets exacts) ; aucune valeur de poivre ne doit sortir
envcase() {
  local name="$1" want="$2" pat="$3" strip="$4"; shift 4
  { good | grep -Ev "^($strip)="; for l in "$@"; do printf '%s\n' "$l"; done; } > "$T/$name"; run "$T/$name"
  [ "$rc" = "$want" ] || ko "$name : code $want attendu, recu $rc : $out"
  [ -z "$pat" ] || echo "$out" | grep -q -- "$pat" || ko "$name : motif '$pat' absent : $out"
  ! echo "$out" | grep -qF -e "$OK32" -e "$OK48" -e "$OLD" || ko "$name : une valeur de poivre est affichee"
  echo "[test] ok : $name (code $rc)"
}
envcase poivre_48_octets 0 '' 'TRIAL_HASH_PEPPER' "TRIAL_HASH_PEPPER=$OK48"
envcase poivre_guillemets 0 '' 'TRIAL_HASH_PEPPER' "TRIAL_HASH_PEPPER=\"$OK32\""
envcase id_valide 0 '' 'TRIAL_HASH_KEY_ID' 'TRIAL_HASH_KEY_ID=cle-2026.1_a'
envcase id_vide_defaut_k1 0 '' 'TRIAL_HASH_KEY_ID' 'TRIAL_HASH_KEY_ID='
envcase id_absent_defaut_k1 0 '' 'TRIAL_HASH_KEY_ID'
envcase id_invalide_espace 1 'TRIAL_HASH_KEY_ID invalide' 'TRIAL_HASH_KEY_ID' 'TRIAL_HASH_KEY_ID=k 1'
envcase id_invalide_long 1 'TRIAL_HASH_KEY_ID invalide' 'TRIAL_HASH_KEY_ID' "TRIAL_HASH_KEY_ID=$(printf 'k%.0s' {1..33})"
envcase id_invalide_char 1 'TRIAL_HASH_KEY_ID invalide' 'TRIAL_HASH_KEY_ID' 'TRIAL_HASH_KEY_ID=k:1'
# TRIAL_HASH_PEPPERS_PREVIOUS : id:base64, valeurs jamais affichees, identifiants distincts de la cle courante et entre eux
add_ok previous_valide "TRIAL_HASH_PEPPERS_PREVIOUS=k0:$OLD"
add_ok previous_deux_cles "TRIAL_HASH_PEPPERS_PREVIOUS=k0:$OLD, k00:$OK48,"
add_ok previous_vide 'TRIAL_HASH_PEPPERS_PREVIOUS='
expect_refuse_add previous_sans_id "TRIAL_HASH_PEPPERS_PREVIOUS=$OLD" 'TRIAL_HASH_PEPPERS_PREVIOUS invalide'
expect_refuse_add previous_id_seul 'TRIAL_HASH_PEPPERS_PREVIOUS=k0' 'forme id:base64 attendue'
expect_refuse_add previous_valeur_vide 'TRIAL_HASH_PEPPERS_PREVIOUS=k0:' 'forme id:base64 attendue'
expect_refuse_add previous_trois_champs "TRIAL_HASH_PEPPERS_PREVIOUS=k0:$OLD:x" 'forme id:base64 attendue'
expect_refuse_add previous_id_invalide "TRIAL_HASH_PEPPERS_PREVIOUS=k 0:$OLD" 'identifiant invalide'
expect_refuse_add previous_courte "TRIAL_HASH_PEPPERS_PREVIOUS=k0:$SHORT16" 'cle k0 (16 octets, 32 au moins)'
expect_refuse_add previous_non_base64 'TRIAL_HASH_PEPPERS_PREVIOUS=k0:pas~base64!!' 'cle k0 (pas du base64 strict'
expect_refuse_add previous_exemple "TRIAL_HASH_PEPPERS_PREVIOUS=k0:$EX" "cle k0 (valeur d'exemple)"
expect_refuse_add previous_id_de_la_courante "TRIAL_HASH_PEPPERS_PREVIOUS=k1:$OLD" 'cle k1 (identifiant deja pris)'
expect_refuse_add previous_id_en_double "TRIAL_HASH_PEPPERS_PREVIOUS=k0:$OLD,k0:$OK48" 'cle k0 (identifiant deja pris)'
envcase rotation_k2_courante_k1_ancienne 0 '' 'TRIAL_HASH_KEY_ID' 'TRIAL_HASH_KEY_ID=k2' "TRIAL_HASH_PEPPERS_PREVIOUS=k1:$OLD"
# aucune valeur dans la sortie meme quand plusieurs problemes s'accumulent
{ good | grep -v '^TRIAL_HASH_PEPPER='; echo "TRIAL_HASH_PEPPER=$SHORT16"; echo "TRIAL_HASH_PEPPERS_PREVIOUS=k1:$OLD,k0:$SHORT"; } > "$T/leak"; run "$T/leak"
[ "$rc" = 1 ] && ! echo "$out" | grep -qF -e "$SHORT16" -e "$OLD" -e "$SHORT" || ko "fuite d'une valeur de poivre dans la sortie : $out"; echo "[test] ok : aucune valeur de poivre dans la sortie"
# hors production (NODE_ENV explicite) : poivre facultatif comme dans l'API ; mais .env sans NODE_ENV = production
{ good | grep -Ev '^(TRIAL_HASH_PEPPER|NODE_ENV)='; echo NODE_ENV=development; } > "$T/dev"; run "$T/dev"; [ "$rc" = 0 ] || ko "developpement sans poivre refuse : $out"; echo "[test] ok : NODE_ENV=development sans poivre accepte"
# Lecture comme docker compose (revue OPS-V2-01 B1) et NODE_ENV fail-closed comme apps/api/src/common/env.ts (B2).
CRc=$'\r'
envcase poivre_export 0 '' 'TRIAL_HASH_PEPPER' "export TRIAL_HASH_PEPPER=$OK32"
envcase poivre_indente 0 '' 'TRIAL_HASH_PEPPER' "   TRIAL_HASH_PEPPER=$OK32"
envcase poivre_espaces_egal 0 '' 'TRIAL_HASH_PEPPER' "TRIAL_HASH_PEPPER = $OK32"
envcase poivre_crlf 0 '' 'TRIAL_HASH_PEPPER' "TRIAL_HASH_PEPPER=$OK32$CRc"
envcase poivre_export_court 1 '16 octets, 32 au moins' 'TRIAL_HASH_PEPPER' "export TRIAL_HASH_PEPPER=$SHORT16"
envcase poivre_indente_vide 1 'TRIAL_HASH_PEPPER absent' 'TRIAL_HASH_PEPPER' "  export TRIAL_HASH_PEPPER="
envcase poivre_double 1 'TRIAL_HASH_PEPPER est defini 2 fois' 'TRIAL_HASH_PEPPER' "TRIAL_HASH_PEPPER=$OK32" "export TRIAL_HASH_PEPPER=$OK48"
envcase poivre_valeur_puis_vide 1 'TRIAL_HASH_PEPPER est defini 2 fois' 'TRIAL_HASH_PEPPER' "TRIAL_HASH_PEPPER=$OK32" "TRIAL_HASH_PEPPER="
envcase key_id_double 1 'TRIAL_HASH_KEY_ID est defini 2 fois' 'TRIAL_HASH_KEY_ID' 'TRIAL_HASH_KEY_ID=k1' ' TRIAL_HASH_KEY_ID=k2'
envcase previous_export_double 1 'TRIAL_HASH_PEPPERS_PREVIOUS est defini 2 fois' 'AUCUNE_CLE' "TRIAL_HASH_PEPPERS_PREVIOUS=k0:$OLD" "export TRIAL_HASH_PEPPERS_PREVIOUS=k9:$OLD"
envcase previous_export_id_courant 1 'cle k1 (identifiant deja pris)' 'AUCUNE_CLE' "export TRIAL_HASH_PEPPERS_PREVIOUS=k1:$OLD"
{ good; printf 'X=1\000\n'; } > "$T/nul"; run "$T/nul"; [ "$rc" = 1 ] && echo "$out" | grep -q 'octet NUL' || ko "octet NUL non refuse : $out"; echo "[test] ok : octet NUL refuse"
# NODE_ENV : seuls development et test (espaces retires, minuscules) dispensent du poivre ; tout le reste = production
envcase env_prod 1 'TRIAL_HASH_PEPPER absent' 'TRIAL_HASH_PEPPER|NODE_ENV' 'NODE_ENV=prod'
envcase env_staging 1 'TRIAL_HASH_PEPPER absent' 'TRIAL_HASH_PEPPER|NODE_ENV' 'NODE_ENV=staging'
envcase env_Production 1 'TRIAL_HASH_PEPPER absent' 'TRIAL_HASH_PEPPER|NODE_ENV' 'NODE_ENV=Production'
envcase env_production_espace 1 'TRIAL_HASH_PEPPER absent' 'TRIAL_HASH_PEPPER|NODE_ENV' 'NODE_ENV=production '
envcase env_vide 1 'TRIAL_HASH_PEPPER absent' 'TRIAL_HASH_PEPPER|NODE_ENV' 'NODE_ENV='
envcase env_faute_develop 1 'TRIAL_HASH_PEPPER absent' 'TRIAL_HASH_PEPPER|NODE_ENV' 'NODE_ENV=develop'
envcase env_dev_puis_export_prod 1 'TRIAL_HASH_PEPPER absent' 'TRIAL_HASH_PEPPER|NODE_ENV' 'NODE_ENV=development' 'export NODE_ENV=production'
envcase env_development_espace 0 '' 'TRIAL_HASH_PEPPER|NODE_ENV' 'NODE_ENV=development '
envcase env_Development_crlf 0 '' 'TRIAL_HASH_PEPPER|NODE_ENV' "NODE_ENV=Development$CRc"
envcase env_test 0 '' 'TRIAL_HASH_PEPPER|NODE_ENV' 'NODE_ENV=test'
# Garde-fou de la vague 3 (DEPLOIEMENT 6.11) : TRIAL_ENFORCEMENT=on en production seulement avec la reference ecrite de l'accord du PO.
envcase enforcement_absent 0 '' 'TRIAL_ENFORCEMENT' 'AUCUNE=1'
envcase enforcement_off 0 '' 'TRIAL_ENFORCEMENT' 'TRIAL_ENFORCEMENT=off'
envcase enforcement_vide 0 '' 'TRIAL_ENFORCEMENT' 'TRIAL_ENFORCEMENT='
envcase enforcement_on_sans_accord 1 'TRIAL_ENFORCEMENT=on sans TRIAL_ENFORCEMENT_ACCORD_PO' 'TRIAL_ENFORCEMENT' 'TRIAL_ENFORCEMENT=on'
envcase enforcement_On_espace 1 'TRIAL_ENFORCEMENT=on sans TRIAL_ENFORCEMENT_ACCORD_PO' 'TRIAL_ENFORCEMENT' 'export TRIAL_ENFORCEMENT = On '
envcase enforcement_off_puis_on 1 'TRIAL_ENFORCEMENT=on sans TRIAL_ENFORCEMENT_ACCORD_PO' 'TRIAL_ENFORCEMENT' 'TRIAL_ENFORCEMENT=off' 'TRIAL_ENFORCEMENT=on'
envcase enforcement_on_accord_vide 1 'TRIAL_ENFORCEMENT=on sans TRIAL_ENFORCEMENT_ACCORD_PO' 'TRIAL_ENFORCEMENT' 'TRIAL_ENFORCEMENT=on' 'TRIAL_ENFORCEMENT_ACCORD_PO='
envcase enforcement_on_accord_invalide 1 'TRIAL_ENFORCEMENT_ACCORD_PO : reference' 'TRIAL_ENFORCEMENT' 'TRIAL_ENFORCEMENT=on' 'TRIAL_ENFORCEMENT_ACCORD_PO=oui'
envcase enforcement_on_accord 0 'TRIAL_ENFORCEMENT=on (accord du PO : PO-2027-01-15)' 'TRIAL_ENFORCEMENT' 'TRIAL_ENFORCEMENT=on' 'TRIAL_ENFORCEMENT_ACCORD_PO=PO-2027-01-15'
envcase enforcement_invalide 1 'TRIAL_ENFORCEMENT invalide' 'TRIAL_ENFORCEMENT' 'TRIAL_ENFORCEMENT=oui'
envcase enforcement_on_dev 0 '' 'TRIAL_ENFORCEMENT|NODE_ENV' 'NODE_ENV=development' 'TRIAL_ENFORCEMENT=on'
# OPS-06 (DEPLOIEMENT 6.13) : SIGNUP_CUTOVER_AT illisible = l'API la traite comme absente SANS le dire (register ferme, aucun compte « d'avant ») ;
# format de parseCutoverAt (config.ts) : AAAA-MM-JJTHH:MM:SS[.fff]Z, plus une vraie date du calendrier (le JS accepte 2026-02-30 = 2 mars).
envcase cutover_absente 0 '' 'SIGNUP_CUTOVER_AT' 'AUCUNE=1'
envcase cutover_vide 0 '' 'SIGNUP_CUTOVER_AT' 'SIGNUP_CUTOVER_AT='
envcase cutover_passee 0 'SIGNUP_CUTOVER_AT=2026-01-15T08:00:00Z (passee' 'SIGNUP_CUTOVER_AT' 'SIGNUP_CUTOVER_AT=2026-01-15T08:00:00Z'
envcase cutover_future 0 'SIGNUP_CUTOVER_AT=2099-01-01T00:00:00Z (a venir' 'SIGNUP_CUTOVER_AT' 'SIGNUP_CUTOVER_AT=2099-01-01T00:00:00Z'
envcase cutover_fraction 0 '' 'SIGNUP_CUTOVER_AT' 'SIGNUP_CUTOVER_AT=2026-12-15T08:00:00.250Z'
envcase cutover_export_guillemets 0 '' 'SIGNUP_CUTOVER_AT' 'export SIGNUP_CUTOVER_AT="2026-12-15T08:00:00Z"'
envcase cutover_crlf 0 '' 'SIGNUP_CUTOVER_AT' "SIGNUP_CUTOVER_AT=2026-12-15T08:00:00Z$CRc"
envcase cutover_sans_z 1 'SIGNUP_CUTOVER_AT illisible' 'SIGNUP_CUTOVER_AT' 'SIGNUP_CUTOVER_AT=2026-12-15T08:00:00'
envcase cutover_decalage 1 'SIGNUP_CUTOVER_AT illisible' 'SIGNUP_CUTOVER_AT' 'SIGNUP_CUTOVER_AT=2026-12-15T09:00:00+01:00'
envcase cutover_date_seule 1 'SIGNUP_CUTOVER_AT illisible' 'SIGNUP_CUTOVER_AT' 'SIGNUP_CUTOVER_AT=2026-12-15'
envcase cutover_espace 1 'SIGNUP_CUTOVER_AT illisible' 'SIGNUP_CUTOVER_AT' 'SIGNUP_CUTOVER_AT=2026-12-15 08:00:00Z'
envcase cutover_z_minuscule 1 'SIGNUP_CUTOVER_AT illisible' 'SIGNUP_CUTOVER_AT' 'SIGNUP_CUTOVER_AT=2026-12-15T08:00:00z'
envcase cutover_fraction_4 1 'SIGNUP_CUTOVER_AT illisible' 'SIGNUP_CUTOVER_AT' 'SIGNUP_CUTOVER_AT=2026-12-15T08:00:00.1234Z'
envcase cutover_30_fevrier 1 'SIGNUP_CUTOVER_AT : date ou heure impossible' 'SIGNUP_CUTOVER_AT' 'SIGNUP_CUTOVER_AT=2026-02-30T08:00:00Z'
envcase cutover_29_fevrier_2027 1 'SIGNUP_CUTOVER_AT : date ou heure impossible' 'SIGNUP_CUTOVER_AT' 'SIGNUP_CUTOVER_AT=2027-02-29T08:00:00Z'
envcase cutover_29_fevrier_2028 0 '' 'SIGNUP_CUTOVER_AT' 'SIGNUP_CUTOVER_AT=2028-02-29T08:00:00Z'
envcase cutover_29_fevrier_2100 1 'SIGNUP_CUTOVER_AT : date ou heure impossible' 'SIGNUP_CUTOVER_AT' 'SIGNUP_CUTOVER_AT=2100-02-29T08:00:00Z'
envcase cutover_31_avril 1 'SIGNUP_CUTOVER_AT : date ou heure impossible' 'SIGNUP_CUTOVER_AT' 'SIGNUP_CUTOVER_AT=2026-04-31T08:00:00Z'
envcase cutover_mois_13 1 'SIGNUP_CUTOVER_AT : date ou heure impossible' 'SIGNUP_CUTOVER_AT' 'SIGNUP_CUTOVER_AT=2026-13-01T08:00:00Z'
envcase cutover_24h 1 'SIGNUP_CUTOVER_AT : date ou heure impossible' 'SIGNUP_CUTOVER_AT' 'SIGNUP_CUTOVER_AT=2026-12-15T24:00:00Z'
envcase cutover_double 1 'SIGNUP_CUTOVER_AT est defini 2 fois' 'SIGNUP_CUTOVER_AT' 'SIGNUP_CUTOVER_AT=2026-12-15T08:00:00Z' 'SIGNUP_CUTOVER_AT=2026-12-16T08:00:00Z'
envcase cutover_illisible_dev 1 'SIGNUP_CUTOVER_AT illisible' 'SIGNUP_CUTOVER_AT|NODE_ENV' 'NODE_ENV=development' 'SIGNUP_CUTOVER_AT=demain'
echo "[test] OK"
