#!/usr/bin/env bash
# Garantit le poivre des empreintes d'essai (ADR-018) dans le .env cible. ETAPE MANUELLE, jamais appelee par deploy.sh.
#   ensure-trial-pepper.sh <fichier .env>
# - TRIAL_HASH_PEPPER deja defini avec une valeur, SOUS N'IMPORTE QUELLE FORME (ligne indentee, `export TRIAL_HASH_PEPPER=`, espaces autour du =,
#   guillemets, CRLF) : .env n'est pas touche, seule l'empreinte est rappelee.
# - defini plus d'une fois (meme une ligne vide en plus d'une valeur), ou TRIAL_HASH_KEY_ID defini plus d'une fois : REFUS, rien n'est ecrit
#   (docker compose prendrait la derniere definition : on ne devine pas laquelle est en service).
# - absent, ou une seule ligne vide : genere (openssl rand -base64 48 : 48 octets, l'API en exige 32 au moins) TRIAL_HASH_PEPPER et
#   TRIAL_HASH_KEY_ID=k1 (si KEY_ID manque ou est vide), apres copie de .env en .env.bak-<date> (0600). Ecriture : fichier temporaire du meme
#   dossier, controle de taille, puis mv (atomique). La valeur n'est JAMAIS affichee, seulement une empreinte de 12 caracteres.
# NE JAMAIS CHANGER la valeur d'un poivre en service : toutes les empreintes d'essai deja enregistrees (un essai par numero et par adresse)
# deviendraient illisibles, et chaque personne ayant deja eu son essai pourrait en reprendre un. Ce script refuse donc d'ecraser. Pour une
# rotation voulue : nouvelle cle dans TRIAL_HASH_PEPPER + nouvel identifiant dans TRIAL_HASH_KEY_ID, et l'ANCIENNE passee dans
# TRIAL_HASH_PEPPERS_PREVIOUS (id:base64), a la main (DEPLOIEMENT 6.8). Apres generation, copier le poivre dans le coffre de l'equipe, hors serveur.
# Codes : 0 fait ou deja present, 1 refus (rien ecrit), 2 usage.
set -euo pipefail
export LC_ALL=C   # octets bruts
ENV="${1:-}"
[ -n "$ENV" ] && [ -f "$ENV" ] || { echo "ensure-trial-pepper : fichier .env absent : ${ENV:-<vide>}" >&2; exit 2; }
refuse() { echo "ensure-trial-pepper : $* ; .env NON modifie" >&2; exit 1; }
CR=$(printf '\015')
tr -d '\000' < "$ENV" | cmp -s - "$ENV" || refuse "octet NUL dans $ENV (fichier UTF-16 ou abime ?)"
def_re() { printf '^[[:space:]]*(export[[:space:]]+)?%s[[:space:]]*=' "$1"; }
count() { grep -cE "$(def_re "$1")" "$ENV" || true; }
# valeur telle que docker compose la lit (derniere definition) : prefixe retire, CR final, espaces et guillemets autour retires
value() { { grep -E "$(def_re "$1")" "$ENV" || true; } | tail -1 | sed -E "s/$(def_re "$1")//" | tr -d "$CR" | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//; s/^"(.*)"$/\1/; s/^'"'"'(.*)'"'"'$/\1/'; }
fp() { { printf '%s' "$1" | sha256sum 2>/dev/null || printf '%s' "$1" | shasum -a 256; } | cut -c1-12; }

np=$(count TRIAL_HASH_PEPPER); nk=$(count TRIAL_HASH_KEY_ID)
[ "$np" -le 1 ] || refuse "TRIAL_HASH_PEPPER est defini $np fois : garder a la main la SEULE valeur en service (celle du coffre), puis relancer"
[ "$nk" -le 1 ] || refuse "TRIAL_HASH_KEY_ID est defini $nk fois : n'en garder qu'une (celle qui accompagne le poivre en service)"
cur=$(value TRIAL_HASH_PEPPER); kid=$(value TRIAL_HASH_KEY_ID)
if [ -n "$cur" ]; then
  echo "poivre des essais conserve (empreinte $(fp "$cur"), identifiant ${kid:-k1 (defaut)}) : .env inchange"
  exit 0
fi

new=""
for _ in 1 2 3 4 5; do
  new=$(openssl rand -base64 48 | tr -dc 'A-Za-z0-9+/=')   # fins de ligne retirees (CRLF de l'openssl de Windows compris)
  [ "${#new}" = 64 ] && ! printf '%s' "$new" | grep -Eqi 'change[-_]?me|dev-only|example|exemple|placeholder|secret123|password|votre|your[-_]' && break
  new=""
done
[ -n "$new" ] || refuse "generation impossible (openssl)"

# fin de ligne du fichier : CRLF s'il en contient deja, sinon LF
LF=$'\n'; eol="$LF"; [ "$(tr -cd "$CR" < "$ENV" | wc -c)" -gt 0 ] && eol="$CR$LF"
dir=$(dirname "$ENV")
keep=$(mktemp "$dir/.env.pepper.XXXXXX"); drop=$(mktemp "$dir/.env.pepper.XXXXXX"); trap 'rm -f "$keep" "$drop"' EXIT
# lignes retirees : la definition vide de TRIAL_HASH_PEPPER (s'il y en a une) et celle de TRIAL_HASH_KEY_ID si elle est vide
target="$(def_re TRIAL_HASH_PEPPER)"; [ -n "$kid" ] || target="$target|$(def_re TRIAL_HASH_KEY_ID)"
awk -v BINMODE=3 -v re="$target" '$0 !~ re' "$ENV" > "$keep" || refuse "awk en erreur"
awk -v BINMODE=3 -v re="$target" '$0 ~ re' "$ENV" > "$drop" || refuse "awk en erreur"
# controle : lignes gardees + lignes retirees = fichier d'origine a l'octet pres (awk termine la derniere ligne par un saut)
size=$(wc -c < "$ENV"); [ "$size" = 0 ] || [ -z "$(tail -c 1 "$ENV")" ] || size=$((size + 1))
[ $(( $(wc -c < "$keep") + $(wc -c < "$drop") )) -eq "$size" ] || refuse "controle de taille faux (lignes perdues)"
add="TRIAL_HASH_PEPPER=$new$eol"; [ -n "$kid" ] || add="${add}TRIAL_HASH_KEY_ID=k1$eol"
printf '%s' "$add" >> "$keep"
[ "$(wc -c < "$keep")" -eq $(( size - $(wc -c < "$drop") + ${#add} )) ] || refuse "controle de taille faux apres ajout"
[ "$(grep -cE "$(def_re TRIAL_HASH_PEPPER)" "$keep" || true)" = 1 ] || refuse "controle final : TRIAL_HASH_PEPPER doit etre defini une seule fois"
mode=$(stat -c %a "$ENV" 2>/dev/null || stat -f %Lp "$ENV" 2>/dev/null || echo 600)
bak="$ENV.bak-$(date +%Y%m%d-%H%M%S)"
( umask 077; cp "$ENV" "$bak" ); chmod 600 "$bak"
chmod "$mode" "$keep"
mv -f "$keep" "$ENV"
echo "poivre des essais CREE dans $ENV (empreinte $(fp "$new"), identifiant ${kid:-k1}) ; copie du .env : $bak"
echo "A FAIRE MAINTENANT : copier TRIAL_HASH_PEPPER dans le coffre de l'equipe (hors de ce serveur) ; ne jamais le changer ; empreinte a retrouver : $(fp "$new")" >&2
