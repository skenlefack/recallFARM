#!/usr/bin/env bash
# Demonstration/test de ensure-backup-passphrase.sh (aucune connexion distante) : bash infra/deploy/infomaniak/test-ensure-passphrase.sh
set -uo pipefail
H="$(cd "$(dirname "$0")" && pwd)/ensure-backup-passphrase.sh"; T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
ko() { echo "[test] ECHEC : $*" >&2; exit 1; }
# 1. variable vide : phrase creee, deploiement arrete (3), .env inchange
printf 'FOO=1\nBACKUP_PASSPHRASE_HOST_FILE=\n' > "$T/env"
out=$(bash "$H" "$T/env" "$T/pass" 2>&1); rc=$?
[ "$rc" = 3 ] || ko "attendu 3, recu $rc : $out"; echo "$out" | grep -q "DEPLOIEMENT ARRETE" || ko "message d'arret absent"
[ -s "$T/pass" ] || ko "phrase non creee"; case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) ;; *) [ "$(stat -c %a "$T/pass")" = 600 ] || ko "phrase pas en 0600" ;; esac
grep -q '^BACKUP_PASSPHRASE_HOST_FILE=$' "$T/env" || ko ".env modifie sans confirmation"
echo "[test] ok 1 : phrase creee, deploiement arrete, .env inchange"
# 2. relance sans confirmation : toujours arrete ; avec confirmation : ecrit
bash "$H" "$T/env" "$T/pass" >/dev/null 2>&1; [ "$?" = 3 ] || ko "2e passage sans confirmation doit s'arreter"
CONFIRM_PASSPHRASE_SAVED=1 bash "$H" "$T/env" "$T/pass" >/dev/null 2>&1 || ko "confirmation refusee"
grep -q "^BACKUP_PASSPHRASE_HOST_FILE=$T/pass$" "$T/env" || ko "variable non ecrite apres confirmation"
echo "[test] ok 2 : ecriture seulement apres CONFIRM_PASSPHRASE_SAVED=1"
# 3. variable deja renseignee (phrase du coffre ailleurs) : jamais reecrite, rien cree
mkdir "$T/coffre"; echo "phrase-du-coffre" > "$T/coffre/p"; printf 'BACKUP_PASSPHRASE_HOST_FILE=%s\n' "$T/coffre/p" > "$T/env2"
cp "$T/env2" "$T/env2.avant"; bash "$H" "$T/env2" "$T/autre" >/dev/null 2>&1 || ko "phrase existante refusee"
cmp -s "$T/env2" "$T/env2.avant" || ko ".env reecrit"; [ ! -e "$T/autre" ] || ko "une nouvelle phrase a ete creee"
echo "[test] ok 3 : phrase existante conservee, aucune nouvelle cle"
# 4. variable pointant un fichier absent : erreur explicite (pas de recreation silencieuse)
printf 'BACKUP_PASSPHRASE_HOST_FILE=%s\n' "$T/absent" > "$T/env3"
out=$(bash "$H" "$T/env3" "$T/def3" 2>&1); [ "$?" = 1 ] || ko "attendu 1"; echo "$out" | grep -q "absent, vide" || ko "message"; [ ! -e "$T/def3" ] || ko "creation silencieuse"
echo "[test] ok 4 : fichier absent -> erreur, pas de nouvelle cle"
echo "[test] OK"
