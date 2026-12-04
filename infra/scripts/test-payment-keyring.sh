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
leak "$out"; echo "$out" | grep -Eq 'kek-[0-9]{4}-[0-9]{2}-[0-9]{2} \(active\)' || ko "kid kek-AAAA-MM-JJ actif attendu : $out"; ok "init : trousseau rf-keyring-v1, cle jamais affichee"
grep -q '"format": "rf-keyring-v1"' "$KR" || ko "format rf-keyring-v1 attendu"
mode="$(stat -c %a "$KR")"
if [ "$mode" = 400 ]; then ok "droits 0400"
elif [ "$(uname -o)" = Msys ]; then echo "[test-payment-keyring] note : systeme de fichiers sans droits POSIX (mode $mode) : controle de droits non concluant sur ce poste"
else ko "droits $mode"; fi
if bash "$S" init "$KR" >/dev/null 2>&1; then ko "init a ecrase un trousseau existant"; fi; ok "init refuse d'ecraser"
c1="$(keyval | head -1)"
out="$(bash "$S" rotate "$KR" 2>&1)"; leak "$out"
[ "$(keyval | wc -l)" = 2 ] && [ "$(keyval | head -1)" = "$c1" ] || ko "rotate doit garder la premiere cle et en ajouter une"
echo "$out" | grep -Eq 'kek-[0-9-]+-2 \(active\)' || ko "la nouvelle cle (suffixe -2 le meme jour) doit etre active : $out"; ok "rotate : nouvelle cle active, ancienne conservee"
if [ "$mode" = 400 ]; then bash "$S" check "$KR" >/dev/null || ko "check refuse un trousseau valide"; ok "check accepte un trousseau valide"; fi
# retrait : fait par secrets-rewrap --retire --out ; ici on simule son fichier de sortie (une cle en moins) et on l'installe
"$PY" -I -c 'import json,sys; d=json.load(open(sys.argv[1])); d["keys"]=d["keys"][1:]; json.dump(d,open(sys.argv[2],"w"),indent=2)' "$KR" "$T/sans-ancienne.json"
chmod 600 "$T/sans-ancienne.json"; chmod u+w "$KR" 2>/dev/null || true
bash "$S" install "$T/sans-ancienne.json" "$KR" >/dev/null 2>&1 || ko "install"; [ "$(keyval | wc -l)" = 1 ] || ko "install n'a pas remplace le trousseau"; [ ! -e "$T/sans-ancienne.json" ] || ko "install doit supprimer le fichier source en clair"; ok "install : trousseau sans l'ancienne cle en service, fichier source supprime"
if command -v flock >/dev/null 2>&1; then
  ( exec 9>"$KR.lock"; flock 9; sleep 3 ) & sleep 1
  if bash "$S" rotate "$KR" >/dev/null 2>&1; then ko "rotate passe malgre le verrou"; fi; wait; ok "rotate refuse pendant qu'un autre operateur tient le verrou"
fi
# creation exclusive : une creation concurrente ne remplace jamais un trousseau apparu entre-temps
before="$(keyval | head -1)"; bash "$S" init "$KR" >/dev/null 2>&1 && ko "init a remplace"; [ "$(keyval | head -1)" = "$before" ] || ko "trousseau modifie par init"
printf '{"format":"rf-keyring-v1","active":"k9","keys":[]}
' > "$T/mauvais.json"; chmod 400 "$T/mauvais.json"
if bash "$S" check "$T/mauvais.json" >/dev/null 2>&1; then ko "check accepte un trousseau invalide"; fi; ok "check refuse un trousseau invalide"
printf '{"version":1,"active":"k1","keys":[{"kid":"k1","key":"x"}]}
' > "$T/ancien.json"; chmod 400 "$T/ancien.json"
if bash "$S" check "$T/ancien.json" >/dev/null 2>&1; then ko "check accepte l'ancien format provisoire"; fi; ok "check refuse un autre format"
echo "[test-payment-keyring] OK"
