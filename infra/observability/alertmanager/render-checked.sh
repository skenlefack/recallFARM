#!/bin/sh
# Rend la configuration, la fait valider par `amtool check-config`, et SI ELLE EST REFUSEE retire le canal fautif
# (ou, a defaut, tous les canaux) : une faute de frappe dans .env ne doit jamais couper toutes les alertes.
# Ordre : 1) config complete ; 2) chaque canal essaye seul, on ne retire que les refuses ;
# 3) config zero canal (AucunCanalAlerte reste vivante). Echec seulement si meme la config zero canal est refusee.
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

# Chaque canal est essaye SEUL (les autres coupes) : on ne retire que ceux qu'Alertmanager refuse, jamais les canaux valides.
ALL="email webhook sms telegram"; BAD="$BASE_DISABLED"
for ch in $ALL; do
  others=$(for o in $ALL; do [ "$o" = "$ch" ] || printf ',%s' "$o"; done)
  render "$BASE_DISABLED$others" 2>/dev/null
  if ! ok; then BAD="$BAD,$ch"; log "CANAL REFUSE : '$ch' (configuration invalide dans .env)"; fi
done
if [ "$BAD" != "$BASE_DISABLED" ]; then
  render "$BAD" 2>/dev/null
  if ok; then
    log "CANAUX RETIRES : '${BAD#,}' ; les canaux valides restent actifs. Corriger .env puis recreer le conteneur."
    rm -f "${OUT}.check"; exit 0
  fi
fi
render "email,webhook,sms,telegram" 2>/dev/null
ok || { cat "${OUT}.check" >&2; log "ERREUR FATALE : meme la configuration sans canal est refusee"; exit 1; }
log "REPLI : tous les canaux ont ete retires (configuration invalide). L'alerte AucunCanalAlerte est active. Corriger .env."
rm -f "${OUT}.check"
