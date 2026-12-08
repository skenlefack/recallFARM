#!/usr/bin/env bash
# Test de pin-deployed-tag.sh (aucune connexion distante) : bash infra/deploy/infomaniak/test-pin-deployed-tag.sh
set -uo pipefail
H="$(cd "$(dirname "$0")" && pwd)/pin-deployed-tag.sh"; T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
ko() { echo "[test] ECHEC : $*" >&2; exit 1; }
CF='COMPOSE_FILE=docker-compose.yml:infra/deploy/infomaniak/docker-compose.infomaniak.yml'
# 1. ancien TAG remplace, COMPOSE_FILE ajoute, le reste intact et dans l'ordre (cas du 2026-12-08 : TAG=a9501c8 alors que 75cbe63 tournait)
printf 'A=1\nTAG=a9501c8\nOTP_EMAIL_ENABLED=false\n' > "$T/env"
bash "$H" "$T/env" 75cbe63 >/dev/null || ko "refus inattendu"
[ "$(grep -c '^TAG=' "$T/env")" = 1 ] && grep -qx 'TAG=75cbe63' "$T/env" || ko "TAG non remplace : $(cat "$T/env")"
grep -qx "$CF" "$T/env" || ko "COMPOSE_FILE absent"
[ "$(grep -vE '^(TAG|COMPOSE_FILE)=' "$T/env")" = "$(printf 'A=1\nOTP_EMAIL_ENABLED=false')" ] || ko "autres lignes modifiees"
echo "[test] ok 1 : TAG remplace, COMPOSE_FILE ajoute, autres lignes intactes"
# 2. idempotent ; lignes en double ramenees a une seule
cp "$T/env" "$T/env.avant"; bash "$H" "$T/env" 75cbe63 >/dev/null; cmp -s "$T/env" "$T/env.avant" || ko "deuxieme passage non idempotent"
printf 'TAG=x\nB=2\nTAG=y\nCOMPOSE_FILE=docker-compose.yml\nCOMPOSE_FILE=autre.yml\n' > "$T/env2"
bash "$H" "$T/env2" abc123 >/dev/null
[ "$(grep -c '^TAG=' "$T/env2")" = 1 ] && [ "$(grep -c '^COMPOSE_FILE=' "$T/env2")" = 1 ] && grep -qx "$CF" "$T/env2" && grep -qx 'B=2' "$T/env2" || ko "doublons : $(cat "$T/env2")"
echo "[test] ok 2 : idempotent, doublons supprimes"
# 3. fichier sans saut de ligne final : la derniere variable n'est pas collee au TAG
printf 'C=3' > "$T/env3"; bash "$H" "$T/env3" v1 >/dev/null
grep -qx 'C=3' "$T/env3" && grep -qx 'TAG=v1' "$T/env3" || ko "ligne collee : $(cat "$T/env3")"
echo "[test] ok 3 : fin de fichier sans saut de ligne"
# 4. refus (code 2, .env inchange) : tag vide, injection, fichier absent
cp "$T/env" "$T/env.avant"
for bad in "" "75cbe63;rm" 'a b' '-x' "$(printf 'a\nB=1')"; do
  bash "$H" "$T/env" "$bad" >/dev/null 2>&1; rc=$?; [ "$rc" = 2 ] || ko "tag '$bad' : attendu 2, recu $rc"
done
cmp -s "$T/env" "$T/env.avant" || ko ".env modifie par un refus"
bash "$H" "$T/absent" v1 >/dev/null 2>&1; [ "$?" = 2 ] || ko "fichier absent : attendu 2"; [ ! -e "$T/absent" ] || ko "fichier cree"
echo "[test] ok 4 : tags invalides et fichier absent refuses, rien ecrit"
# 4b. octets non UTF-8 (latin-1) gardes a l'octet pres ; `export TAG=` et ` TAG=` retires ; copie .env.bak-pin = fichier d'avant
printf 'A=1\n# r\351dig\351\nS=mot\351\n export TAG=old\n TAG=old2\nZ=9\n' > "$T/env4"; cp "$T/env4" "$T/env4.avant"
bash "$H" "$T/env4" v4 >/dev/null || ko "latin-1 refuse"
printf 'A=1\n# r\351dig\351\nS=mot\351\nZ=9\nTAG=v4\n%s\n' "$CF" | cmp -s - "$T/env4" || ko "latin-1 ou export mal traites : $(od -c "$T/env4" | head)"
cmp -s "$T/env4.bak-pin" "$T/env4.avant" || ko "copie .env.bak-pin differente du fichier d'avant"
echo "[test] ok 4b : latin-1 conserve, export TAG retire, copie de securite"
# 4c. octet NUL (UTF-16, fichier abime) : refus 1, rien ecrit, aucun temporaire laisse
printf 'A=1\nB=\000x\nJWT=secret\nTAG=old\n' > "$T/env5"; cp "$T/env5" "$T/env5.avant"
bash "$H" "$T/env5" v5 >/dev/null 2>&1; rc=$?; [ "$rc" = 1 ] || ko "NUL : attendu 1, recu $rc"
cmp -s "$T/env5" "$T/env5.avant" || ko "NUL : .env modifie"; [ ! -e "$T/env5.bak-pin" ] || ko "NUL : copie ecrite"
# 4d. outil en erreur (awk qui sort en 2, faux awk qui ne garde rien en sortant 0) : refus, .env intact
mkdir -p "$T/bin2" "$T/bin0"; printf '#!/bin/sh\nexit 2\n' > "$T/bin2/awk"; printf '#!/bin/sh\nexit 0\n' > "$T/bin0/awk"; chmod +x "$T/bin2/awk" "$T/bin0/awk"
for b in bin2 bin0; do
  PATH="$T/$b:$PATH" bash "$H" "$T/env5.avant" v5 >/dev/null 2>&1; rc=$?; [ "$rc" = 1 ] || ko "$b : attendu 1, recu $rc"
done
printf 'A=1\nJWT=secret\nTAG=old\n' > "$T/env6"; cp "$T/env6" "$T/env6.avant"
for b in bin2 bin0; do PATH="$T/$b:$PATH" bash "$H" "$T/env6" v6 >/dev/null 2>&1; [ "$?" = 1 ] || ko "$b (env6) : attendu 1"; cmp -s "$T/env6" "$T/env6.avant" || ko "$b : .env modifie"; done
[ -z "$(ls -A "$T" | grep '^\.env\.pin\.')" ] || ko "temporaires laisses"
echo "[test] ok 4c-4d : NUL, awk en erreur ou muet -> refus 1, .env intact, aucun temporaire"
# 5. droits conserves (reecriture sur place, pas de remplacement du fichier)
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) echo "[test] saute 5 : droits POSIX (Windows)" ;; *)
  chmod 600 "$T/env"; ino=$(stat -c %i "$T/env"); bash "$H" "$T/env" v2 >/dev/null
  [ "$(stat -c %a "$T/env")" = 600 ] && [ "$(stat -c %i "$T/env")" = "$ino" ] || ko "droits ou inode perdus"
  [ "$(stat -c %a "$T/env.bak-pin")" = 600 ] || ko "copie .env.bak-pin pas en 600"; grep -qx TAG=v2 "$T/env" || ko "contenu"
  echo "[test] ok 5 : droits 600 et inode conserves (proprietaire avec), copie en 600" ;; esac
# 6. compose lit COMPOSE_FILE et TAG du .env (si docker est la) : sans -f, les deux fichiers et la bonne image
if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  R="$(cd "$(dirname "$0")/../../.." && pwd)"; mkdir -p "$T/p"
  cp "$R/docker-compose.yml" "$T/p/"
  cp -r "$R/infra" "$T/p/" || ko "copie de infra impossible"
  printf 'POSTGRES_PASSWORD=x\nREDIS_PASSWORD=x\nRF_OWNER_PASSWORD=x\nRF_APP_PASSWORD=x\nTAG=old\n' > "$T/p/.env"; bash "$H" "$T/p/.env" 75cbe63 >/dev/null
  # Separateur ":" du serveur Linux ; sous Windows compose attend ";" par defaut : on le lui impose.
  cfg="$(cd "$T/p" && COMPOSE_PATH_SEPARATOR=: docker compose config 2>/dev/null)" || ko "docker compose config a echoue"
  echo "$cfg" | grep -q 'image: recallfarm/api:75cbe63' || ko "compose n'a pas pris TAG du .env"
  echo "$cfg" | grep -q '469762048' || ko "compose n'a pas pris docker-compose.infomaniak.yml"
  echo "[test] ok 6 : docker compose sans -f prend TAG et les deux fichiers"
else echo "[test] saute 6 : docker compose absent"; fi
echo "[test] OK"
