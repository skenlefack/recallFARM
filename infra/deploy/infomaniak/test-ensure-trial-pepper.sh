#!/usr/bin/env bash
# Test de ensure-trial-pepper.sh (aucune connexion distante) : bash infra/deploy/infomaniak/test-ensure-trial-pepper.sh
# Les cas de droits (0600 de la copie, mode conserve) ne sont verifies que sous Linux/macOS (Git Bash ne gere pas les modes POSIX).
set -uo pipefail
D="$(cd "$(dirname "$0")" && pwd)"; H="$D/ensure-trial-pepper.sh"; C="$D/check-env.sh"; T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
ko() { echo "[test] ECHEC : $*" >&2; exit 1; }
posix=1; case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) posix=0 ;; esac
mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }
val() { sed -n "s/^$2=//p" "$1" | tail -1; }
CR=$'\r'
nobak() { ! ls "$1".bak-* >/dev/null 2>&1; }
# untouched nom contenu(printf) code-attendu motif : le script ne doit RIEN ecrire (ni .env, ni copie)
untouched() {
  printf "$2" > "$T/$1"; cp "$T/$1" "$T/$1.avant"
  out=$(bash "$H" "$T/$1" 2>&1); rc=$?
  [ "$rc" = "$3" ] || ko "$1 : code $3 attendu, recu $rc : $out"
  cmp -s "$T/$1" "$T/$1.avant" || ko "$1 : .env modifie (un poivre en service aurait pu etre remplace)"
  nobak "$T/$1" || ko "$1 : copie .env.bak creee alors que rien ne devait etre ecrit"
  [ -z "$4" ] || echo "$out" | grep -q -- "$4" || ko "$1 : motif '$4' absent : $out"
  echo "$out" | grep -q 'SECRETVALEUR' && ko "$1 : une valeur est affichee"
  echo "[test] ok : $1 (code $rc, .env intact)"
}

# 1. absent : genere, ecrit, sauvegarde, n'affiche pas la valeur, valeur acceptee par check-env
printf 'FOO=1\nNODE_ENV=production\n' > "$T/e1"
out=$(bash "$H" "$T/e1" 2>&1) || ko "echec : $out"
p=$(val "$T/e1" TRIAL_HASH_PEPPER); [ -n "$p" ] || ko "poivre non ecrit"
echo "$out" | grep -qF -- "$p" && ko "la valeur est affichee"
[ "$(val "$T/e1" TRIAL_HASH_KEY_ID)" = k1 ] || ko "TRIAL_HASH_KEY_ID k1 attendu"
[ "$(printf '%s' "$p" | base64 -d | wc -c | tr -d ' ')" = 48 ] || ko "48 octets attendus"
[ "$(head -2 "$T/e1")" = "$(printf 'FOO=1\nNODE_ENV=production')" ] || ko "autres lignes perdues ou deplacees"
ls "$T"/e1.bak-* >/dev/null 2>&1 || ko "sauvegarde .env.bak-<date> absente"
grep -q TRIAL_HASH_PEPPER "$T"/e1.bak-* && ko "la sauvegarde contient deja le poivre"
ls -a "$T" | grep -q '^\.env\.pepper\.' && ko "fichier temporaire laisse"
bash "$C" "$T/e1" 2>&1 | grep -E 'TRIAL_HASH' && ko "check-env refuse le poivre genere"
echo "[test] ok 1 : poivre genere (48 octets), KEY_ID k1, .env.bak-<date>, valeur jamais affichee, accepte par check-env"
# 2. deja present : rien ne change (ni .env, ni sauvegarde), valeur jamais affichee
cp "$T/e1" "$T/e1.avant"; rm -f "$T"/e1.bak-*
out=$(bash "$H" "$T/e1" 2>&1) || ko "2e passage en echec"
cmp -s "$T/e1" "$T/e1.avant" || ko ".env reecrit : le poivre aurait pu changer"
nobak "$T/e1" || ko "sauvegarde inutile creee"
echo "$out" | grep -qF -- "$p" && ko "la valeur est affichee au 2e passage"
echo "[test] ok 2 : poivre existant jamais remplace"
# 3. formes que docker compose lit aussi : jamais d'ajout d'une seconde definition (revue B1)
untouched valeur_douteuse 'TRIAL_HASH_PEPPER=SECRETVALEURcourte\nTRIAL_HASH_KEY_ID=k7\n' 0 'conserve'
untouched export 'FOO=1\nexport TRIAL_HASH_PEPPER=SECRETVALEUR0123456789\n' 0 'conserve'
untouched indentee '  TRIAL_HASH_PEPPER=SECRETVALEUR0123456789\n' 0 'conserve'
untouched export_indentee_tab '\texport   TRIAL_HASH_PEPPER=SECRETVALEUR0123456789\n' 0 'conserve'
untouched espaces_egal 'TRIAL_HASH_PEPPER = SECRETVALEUR0123456789\n' 0 'conserve'
untouched guillemets 'TRIAL_HASH_PEPPER="SECRETVALEUR0123456789"\n' 0 'conserve'
untouched crlf_present "FOO=1${CR}\nTRIAL_HASH_PEPPER=SECRETVALEUR0123456789${CR}\n" 0 'conserve'
untouched sans_saut_final 'FOO=1\nTRIAL_HASH_PEPPER=SECRETVALEUR0123456789' 0 'conserve'
# 4. definitions multiples : refus, rien ecrit
untouched doublon 'TRIAL_HASH_PEPPER=SECRETVALEURa\nexport TRIAL_HASH_PEPPER=SECRETVALEURb\n' 1 'defini 2 fois'
untouched valeur_puis_vide 'TRIAL_HASH_PEPPER=SECRETVALEURa\nTRIAL_HASH_PEPPER=\n' 1 'defini 2 fois'
untouched vide_puis_valeur_indentee 'TRIAL_HASH_PEPPER=\n  TRIAL_HASH_PEPPER=SECRETVALEURa\n' 1 'defini 2 fois'
untouched deux_vides 'TRIAL_HASH_PEPPER=\nTRIAL_HASH_PEPPER=\n' 1 'defini 2 fois'
untouched key_id_double 'TRIAL_HASH_KEY_ID=k1\nTRIAL_HASH_KEY_ID=k2\n' 1 'TRIAL_HASH_KEY_ID est defini 2 fois'
# 5. octet NUL (UTF-16, fichier abime) : refus
untouched nul 'FOO=1\000\n' 1 'octet NUL'
# 6. lignes vides ou commentees (modele .env.example) : la ligne vide est remplacee (une seule definition), identifiant personnalise garde
printf '#TRIAL_HASH_PEPPER=\nTRIAL_HASH_PEPPER=\nTRIAL_HASH_KEY_ID=k9\nTRIAL_HASH_PEPPERS_PREVIOUS=\n' > "$T/e4"
bash "$H" "$T/e4" >/dev/null 2>&1 || ko "echec cas vide"
[ "$(grep -cE '^[[:space:]]*(export[[:space:]]+)?TRIAL_HASH_PEPPER[[:space:]]*=' "$T/e4")" = 1 ] || ko "ligne dupliquee"
[ -n "$(val "$T/e4" TRIAL_HASH_PEPPER)" ] && [ "$(val "$T/e4" TRIAL_HASH_KEY_ID)" = k9 ] || ko "ligne vide non remplie ou KEY_ID ecrase"
grep -q '^#TRIAL_HASH_PEPPER=$' "$T/e4" || ko "commentaire modifie"
printf '  export TRIAL_HASH_PEPPER=\nexport TRIAL_HASH_KEY_ID=\n' > "$T/e4b"; bash "$H" "$T/e4b" >/dev/null 2>&1 || ko "echec export vide"
[ "$(grep -c 'TRIAL_HASH_PEPPER' "$T/e4b")" = 1 ] && [ "$(grep -c 'TRIAL_HASH_KEY_ID' "$T/e4b")" = 1 ] && [ "$(val "$T/e4b" TRIAL_HASH_KEY_ID)" = k1 ] || ko "definitions export vides mal remplacees"
echo "[test] ok 6 : definitions vides (simples ou export indentees) remplacees, une seule definition, KEY_ID existant garde"
# 7. fichier CRLF : lignes ajoutees en CRLF, rien d'autre ne change ; derniere ligne sans saut : conservee intacte
printf "FOO=1${CR}\nBAR=2${CR}\n" > "$T/e7"; bash "$H" "$T/e7" >/dev/null 2>&1 || ko "echec CRLF"
[ "$(tr -cd "$CR" < "$T/e7" | wc -c | tr -d " ")" = 4 ] && [ "$(wc -l < "$T/e7" | tr -d ' ')" = 4 ] || ko "fin de ligne CRLF non respectee"
printf "FOO=1${CR}\nBAR=2${CR}\nTRIAL_HASH_PEPPER=" > "$T/e7.debut"   # comparaison a l'octet (Git Bash retire les CR dans $(...))
head -c "$(wc -c < "$T/e7.debut")" "$T/e7" | cmp -s - "$T/e7.debut" || ko "lignes CRLF d'origine modifiees"
printf 'FOO=1\nBAR=sans-saut' > "$T/e8"; bash "$H" "$T/e8" >/dev/null 2>&1 || ko "echec sans saut final"
[ "$(sed -n 2p "$T/e8")" = "BAR=sans-saut" ] && [ "$(sed -n 3p "$T/e8" | cut -c1-18)" = "TRIAL_HASH_PEPPER=" ] && [ "$(wc -l < "$T/e8" | tr -d ' ')" = 4 ] || ko "derniere ligne sans saut abimee"
echo "[test] ok 7 : CRLF respecte, derniere ligne sans saut conservee"
# 8. droits (POSIX) : copie en 0600 quel que soit le umask et le mode du .env ; mode du .env conserve apres mv
if [ "$posix" = 1 ]; then
  printf 'FOO=1\n' > "$T/e9"; chmod 644 "$T/e9"
  ( umask 022; bash "$H" "$T/e9" >/dev/null 2>&1 ) || ko "echec droits"
  [ "$(mode "$T"/e9.bak-*)" = 600 ] || ko "copie en $(mode "$T"/e9.bak-*), 600 attendu"
  [ "$(mode "$T/e9")" = 644 ] || ko ".env passe en $(mode "$T/e9") (mode d'origine 644 attendu)"
  printf 'FOO=1\n' > "$T/e10"; chmod 600 "$T/e10"; bash "$H" "$T/e10" >/dev/null 2>&1 || ko "echec 600"
  [ "$(mode "$T/e10")" = 600 ] && [ "$(mode "$T"/e10.bak-*)" = 600 ] || ko "mode 600 non conserve"
  echo "[test] ok 8 : copie .env.bak en 0600 (umask 022, .env 644), mode du .env conserve"
else echo "[test] note : droits POSIX indisponibles sur ce poste, cas 8 a rejouer sous Linux"; fi
# 9. fichier absent : usage (2)
bash "$H" "$T/absent" >/dev/null 2>&1; [ "$?" = 2 ] || ko "fichier absent : code 2 attendu"
echo "[test] ok 9 : fichier absent refuse (code 2)"
echo "[test] OK"
