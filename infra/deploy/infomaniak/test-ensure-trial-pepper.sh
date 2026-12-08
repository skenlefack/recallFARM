#!/usr/bin/env bash
# Test de ensure-trial-pepper.sh (aucune connexion distante) : bash infra/deploy/infomaniak/test-ensure-trial-pepper.sh
set -uo pipefail
D="$(cd "$(dirname "$0")" && pwd)"; H="$D/ensure-trial-pepper.sh"; C="$D/check-env.sh"; T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
ko() { echo "[test] ECHEC : $*" >&2; exit 1; }
val() { sed -n "s/^$2=//p" "$1" | tail -1; }
# 1. absent : genere, ecrit, sauvegarde, n'affiche pas la valeur, valeur acceptee par check-env
printf 'FOO=1\nNODE_ENV=production\n' > "$T/e1"
out=$(bash "$H" "$T/e1" 2>&1) || ko "echec : $out"
p=$(val "$T/e1" TRIAL_HASH_PEPPER); [ -n "$p" ] || ko "poivre non ecrit"
echo "$out" | grep -qF -- "$p" && ko "la valeur est affichee"
[ "$(val "$T/e1" TRIAL_HASH_KEY_ID)" = k1 ] || ko "TRIAL_HASH_KEY_ID k1 attendu"
[ "$(printf '%s' "$p" | base64 -d | wc -c | tr -d ' ')" -ge 32 ] || ko "moins de 32 octets"
grep -q '^FOO=1$' "$T/e1" || ko "autres lignes perdues"
ls "$T"/e1.bak-* >/dev/null 2>&1 || ko "sauvegarde .env.bak-<date> absente"
grep -q TRIAL_HASH_PEPPER "$T"/e1.bak-* && ko "la sauvegarde contient deja le poivre"
{ cat "$T/e1"; } > "$T/e1b"
bash "$C" "$T/e1b" 2>&1 | grep -E 'TRIAL_HASH' && ko "check-env refuse le poivre genere"
echo "[test] ok 1 : poivre genere (>= 32 octets), KEY_ID k1, .env.bak-<date>, valeur jamais affichee, accepte par check-env"
# 2. deja present : rien ne change (ni .env, ni sauvegarde), valeur jamais affichee
cp "$T/e1" "$T/e1.avant"; rm -f "$T"/e1.bak-*
out=$(bash "$H" "$T/e1" 2>&1) || ko "2e passage en echec"
cmp -s "$T/e1" "$T/e1.avant" || ko ".env reecrit : le poivre aurait pu changer"
ls "$T"/e1.bak-* >/dev/null 2>&1 && ko "sauvegarde inutile creee"
echo "$out" | grep -qF -- "$p" && ko "la valeur est affichee au 2e passage"
echo "[test] ok 2 : poivre existant jamais remplace"
# 3. valeur existante meme invalide, meme identifiant personnalise : conserves tels quels
printf 'TRIAL_HASH_PEPPER=court\nTRIAL_HASH_KEY_ID=k7\n' > "$T/e3"; cp "$T/e3" "$T/e3.avant"
bash "$H" "$T/e3" >/dev/null 2>&1 || ko "echec"; cmp -s "$T/e3" "$T/e3.avant" || ko "valeur existante modifiee"
echo "[test] ok 3 : valeur existante (meme douteuse) laissee a check-env, jamais ecrasee"
# 4. lignes vides ou commentees (modele .env.example) : remplacees/ajoutees, identifiant personnalise garde
printf '#TRIAL_HASH_PEPPER=\nTRIAL_HASH_PEPPER=\nTRIAL_HASH_KEY_ID=k9\nTRIAL_HASH_PEPPERS_PREVIOUS=\n' > "$T/e4"
bash "$H" "$T/e4" >/dev/null 2>&1 || ko "echec cas vide"
[ "$(grep -c '^TRIAL_HASH_PEPPER=' "$T/e4")" = 1 ] || ko "ligne dupliquee"
[ -n "$(val "$T/e4" TRIAL_HASH_PEPPER)" ] && [ "$(val "$T/e4" TRIAL_HASH_KEY_ID)" = k9 ] || ko "ligne vide non remplie ou KEY_ID ecrase"
grep -q '^#TRIAL_HASH_PEPPER=$' "$T/e4" || ko "commentaire modifie"
echo "[test] ok 4 : ligne vide remplie sur place, KEY_ID existant garde"
# 5. fichier absent
bash "$H" "$T/absent" >/dev/null 2>&1 && ko "fichier absent accepte"
echo "[test] ok 5 : fichier absent refuse"
echo "[test] OK"
