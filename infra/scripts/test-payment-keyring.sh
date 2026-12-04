#!/usr/bin/env bash
# Prouve payment-keyring.sh : cle jamais affichee, jamais ecrasee, rotation qui garde les anciennes, droits 0400.
#   bash infra/scripts/test-payment-keyring.sh
set -euo pipefail
S="$(cd "$(dirname "$0")" && pwd)/payment-keyring.sh"; T="$(mktemp -d)"; trap 'chmod -R u+w "$T" 2>/dev/null; rm -rf "$T"' EXIT
PY="$(command -v python3 || command -v python)"
ko() { echo "[test-payment-keyring] ECHEC : $*" >&2; exit 1; }
ok() { echo "[test-payment-keyring] ok : $*"; }
KR="$T/keyring.json"
KEYRING_OWNER_UID="$(id -u)"; export KEYRING_OWNER_UID
keyval() { "$PY" -I -c 'import json,sys; print("\n".join(k["key"] for k in json.load(open(sys.argv[1]))["keys"]))' "$KR"; }
leak() { local k; while read -r k; do if [ -n "$k" ] && printf '%s' "$1" | grep -qF "$k"; then ko "une cle est affichee"; fi; done < <(keyval); return 0; }

out="$(bash "$S" init "$KR" 2>&1)"
leak "$out"; echo "$out" | grep -q 'k1 (active)' || ko "k1 active attendu : $out"; ok "init : cle k1 creee, jamais affichee"
mode="$(stat -c %a "$KR")"
if [ "$mode" = 400 ]; then ok "droits 0400"
elif [ "$(uname -o)" = Msys ]; then echo "[test-payment-keyring] note : systeme de fichiers sans droits POSIX (mode $mode) : controle de droits non concluant sur ce poste"
else ko "droits $mode"; fi
if bash "$S" init "$KR" >/dev/null 2>&1; then ko "init a ecrase un trousseau existant"; fi; ok "init refuse d'ecraser"
c1="$(keyval | head -1)"
out="$(bash "$S" rotate "$KR" 2>&1)"; leak "$out"
[ "$(keyval | wc -l)" = 2 ] && [ "$(keyval | head -1)" = "$c1" ] || ko "rotate doit garder k1 et ajouter k2"
echo "$out" | grep -q 'k2 (active)' || ko "k2 doit etre active"; ok "rotate : k2 active, k1 conservee"
if bash "$S" retire "$KR" k2 >/dev/null 2>&1; then ko "la cle active a ete retiree"; fi; ok "retire refuse la cle active"
bash "$S" retire "$KR" k1 >/dev/null; [ "$(keyval | wc -l)" = 1 ] || ko "retire k1"; ok "retire k1 (non active)"
if [ "$mode" = 400 ]; then bash "$S" check "$KR" >/dev/null || ko "check refuse un trousseau valide"; ok "check accepte un trousseau valide"; fi
printf '{"version":1,"active":"k9","keys":[]}\n' > "$T/mauvais.json"; chmod 400 "$T/mauvais.json"
if bash "$S" check "$T/mauvais.json" >/dev/null 2>&1; then ko "check accepte un trousseau invalide"; fi; ok "check refuse un trousseau invalide"
echo "[test-payment-keyring] OK"
