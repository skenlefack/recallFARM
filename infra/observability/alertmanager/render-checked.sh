#!/bin/sh
# Rend la configuration, la fait valider par `amtool check-config`, et SI ELLE EST REFUSEE retire le canal fautif
# (ou, a defaut, tous les canaux) : une faute de frappe dans .env ne doit jamais couper toutes les alertes.
# Ordre : 1) config complete ; 2) un canal retire a la fois (le premier dont le retrait suffit) ; 3) retraits cumules ;
# 4) config zero canal (AucunCanalAlerte reste vivante). Echec seulement si meme la config zero canal est refusee.
set -eu
R="${RENDER_SCRIPT:-/usr/local/bin/render-config.sh}"
OUT="${ALERTMANAGER_CONFIG_OUT:-/alertmanager/alertmanager.yml}"
export ALERTMANAGER_CONFIG_OUT="$OUT"
log() { echo "[alertmanager-render] $*" >&2; }
ok() { amtool check-config "$OUT" >/dev/null 2>"${OUT}.check" ; }
render() { ALERT_FORCE_DISABLE="$1" sh "$R"; }

BASE_DISABLED="${ALERT_FORCE_DISABLE:-}"
render "$BASE_DISABLED"
if ok; then rm -f "${OUT}.check"; exit 0; fi
log "ERREUR : Alertmanager refuse la configuration generee : $(tr '\n' ' ' < "${OUT}.check" | cut -c1-300)"

for ch in email webhook sms telegram; do
  render "$BASE_DISABLED,$ch" 2>/dev/null
  if ok; then
    log "CANAL RETIRE : '$ch' (configuration invalide dans .env) ; les autres canaux restent actifs. Corriger .env puis recreer le conteneur."
    rm -f "${OUT}.check"; exit 0
  fi
done
acc="$BASE_DISABLED"
for ch in email webhook sms telegram; do
  acc="$acc,$ch"
  render "$acc" 2>/dev/null
  if ok; then
    log "CANAUX RETIRES : '${acc#,}' (configuration invalide dans .env). Corriger .env puis recreer le conteneur."
    rm -f "${OUT}.check"; exit 0
  fi
done
render "email,webhook,sms,telegram" 2>/dev/null
ok || { cat "${OUT}.check" >&2; log "ERREUR FATALE : meme la configuration sans canal est refusee"; exit 1; }
log "REPLI : tous les canaux ont ete retires (configuration invalide). L'alerte AucunCanalAlerte est active. Corriger .env."
rm -f "${OUT}.check"
