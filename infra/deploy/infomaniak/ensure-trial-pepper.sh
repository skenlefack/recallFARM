#!/usr/bin/env bash
# Garantit le poivre des empreintes d'essai (ADR-018) dans le .env cible. ETAPE MANUELLE, jamais appelee par deploy.sh.
#   ensure-trial-pepper.sh <fichier .env>
# - TRIAL_HASH_PEPPER deja renseigne : .env n'est pas touche (aucune sauvegarde, aucune ecriture), seule l'empreinte est rappelee.
# - absent ou vide : genere (openssl rand -base64 48 : 48 octets, l'API en exige 32 au moins) et ecrit TRIAL_HASH_PEPPER et TRIAL_HASH_KEY_ID
#   (k1 s'il manque), apres copie de .env en .env.bak-<date> (0600). La valeur n'est JAMAIS affichee, seulement une empreinte de 12 caracteres.
# NE JAMAIS CHANGER la valeur d'un poivre en service : toutes les empreintes d'essai deja enregistrees (un essai par numero et par adresse)
# deviendraient illisibles, et chaque personne ayant deja eu son essai pourrait en reprendre un. Ce script refuse donc d'ecraser. Pour une
# rotation voulue : nouvelle cle dans TRIAL_HASH_PEPPER + nouvel identifiant dans TRIAL_HASH_KEY_ID, et l'ANCIENNE passee dans
# TRIAL_HASH_PEPPERS_PREVIOUS (id:base64), a la main (DEPLOIEMENT 6.8). Apres generation, copier le poivre dans le coffre de l'equipe, hors serveur.
set -euo pipefail
ENV="${1:?fichier .env}"
[ -f "$ENV" ] || { echo "ERREUR : $ENV introuvable" >&2; exit 1; }
fp() { { printf '%s' "$1" | sha256sum 2>/dev/null || printf '%s' "$1" | shasum -a 256; } | cut -c1-12; }
val() { sed -n "s/^$1=//p" "$ENV" | tail -1 | sed 's/^["'"'"']//; s/["'"'"']$//'; }
cur=$(val TRIAL_HASH_PEPPER)
if [ -n "$cur" ]; then
  echo "poivre des essais conserve (empreinte $(fp "$cur"), identifiant $(val TRIAL_HASH_KEY_ID | sed 's/^$/k1 (defaut)/')) : .env inchange"
  exit 0
fi
for _ in 1 2 3 4 5; do
  new=$(openssl rand -base64 48 | tr -d '\n')
  printf '%s' "$new" | grep -Eqi 'change[-_]?me|dev-only|example|exemple|placeholder|secret123|password|votre|your[-_]' || break
  new=""
done
[ -n "$new" ] || { echo "ERREUR : generation impossible (openssl)" >&2; exit 1; }
bak="$ENV.bak-$(date +%Y%m%d-%H%M%S)"
( umask 077; cp -p "$ENV" "$bak" )
tmp=$(mktemp "$ENV.XXXXXX"); trap 'rm -f "$tmp"' EXIT
# les lignes vides TRIAL_HASH_PEPPER= / TRIAL_HASH_KEY_ID= sont remplacees sur place, sinon ajoutees ; une valeur de KEY_ID existante est gardee
NEWPEPPER="$new" awk -v haskid="$(val TRIAL_HASH_KEY_ID)" '
  /^TRIAL_HASH_PEPPER=/ { print "TRIAL_HASH_PEPPER=" ENVIRON["NEWPEPPER"]; done_p=1; next }
  /^TRIAL_HASH_KEY_ID=$/ { print "TRIAL_HASH_KEY_ID=k1"; done_k=1; next }
  /^TRIAL_HASH_KEY_ID=/ { done_k=1 }
  { print }
  END { if (!done_p) print "TRIAL_HASH_PEPPER=" ENVIRON["NEWPEPPER"]; if (!done_k && haskid == "") print "TRIAL_HASH_KEY_ID=k1" }
' "$ENV" > "$tmp"
chmod 600 "$tmp"; cat "$tmp" > "$ENV"
echo "poivre des essais CREE dans $ENV (empreinte $(fp "$new"), identifiant $(val TRIAL_HASH_KEY_ID)) ; copie du .env : $bak"
echo "A FAIRE MAINTENANT : copier TRIAL_HASH_PEPPER dans le coffre de l'equipe (hors de ce serveur) ; ne jamais le changer ; empreinte a retrouver : $(fp "$new")" >&2
