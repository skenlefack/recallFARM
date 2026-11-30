#!/usr/bin/env bash
# Garantit une phrase de passe de sauvegarde SANS jamais changer silencieusement la cle (revue N2).
#   ensure-backup-passphrase.sh <fichier .env> <fichier phrase par defaut>
# - BACKUP_PASSPHRASE_HOST_FILE deja renseigne : conserve tel quel (erreur s'il est absent ou vide). Jamais reecrit.
# - vide : la phrase est creee si besoin, MAIS le deploiement s'arrete (code 3) tant que l'operateur n'a pas confirme la
#   copie au coffre avec CONFIRM_PASSPHRASE_SAVED=1 ; la variable n'est ecrite dans .env qu'a ce moment.
# Sans la phrase, toutes les archives .bundle.enc sont indechiffrables : l'empreinte est affichee a chaque passage.
set -euo pipefail
ENV="${1:?fichier .env}"; DEF="${2:?fichier phrase par defaut}"
fp() { sha256sum "$1" | cut -c1-12; }
cur=$(sed -n 's/^BACKUP_PASSPHRASE_HOST_FILE=//p' "$ENV" | tail -1)
if [ -n "$cur" ]; then
  [ -f "$cur" ] && [ -s "$cur" ] || { echo "ERREUR : BACKUP_PASSPHRASE_HOST_FILE=$cur est absent, vide ou n'est pas un fichier : les sauvegardes refuseront de s'executer. Restaurer la phrase depuis le coffre." >&2; exit 1; }
  echo "phrase de sauvegarde conservee : $cur (empreinte $(fp "$cur"))"
  exit 0
fi
if [ ! -s "$DEF" ]; then
  ( umask 077; openssl rand -base64 48 > "$DEF" )
  echo "phrase de sauvegarde CREEE : $DEF (empreinte $(fp "$DEF"))"
fi
if [ "${CONFIRM_PASSPHRASE_SAVED:-0}" != 1 ]; then
  cat >&2 <<MSG
DEPLOIEMENT ARRETE : copier $DEF dans le coffre de l'equipe (hors de ce serveur), puis relancer avec
CONFIRM_PASSPHRASE_SAVED=1. Empreinte a retrouver dans le coffre : $(fp "$DEF").
Sans cette phrase, les sauvegardes chiffrees ne sont plus lisibles si la VM est perdue. .env n'a pas ete modifie.
MSG
  exit 3
fi
echo "BACKUP_PASSPHRASE_HOST_FILE=$DEF" >> "$ENV"
echo "phrase de sauvegarde activee : $DEF (empreinte $(fp "$DEF")), copie au coffre confirmee"
