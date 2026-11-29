#!/bin/sh
# Genere alertmanager.yml a partir des reglages de deploiement (variables d'environnement / .env).
# Aucun canal n'est code en dur ; chacun est facultatif. Changer de canal ou de contact = modifier .env puis
# `docker compose ... up -d alertmanager` (ou rechargement), sans toucher au code. Voir alertmanager/README.md.
#
# Sortie : $ALERTMANAGER_CONFIG_OUT (defaut /alertmanager/alertmanager.yml). Messages sur stderr.
# Les secrets peuvent venir de NOM ou de NOM_FILE (chemin d'un fichier monte, ex. secret Docker).
set -eu
OUT="${ALERTMANAGER_CONFIG_OUT:-/alertmanager/alertmanager.yml}"

log() { echo "[alertmanager-render] $*" >&2; }

# val NOM : valeur de $NOM, sinon contenu du fichier $NOM_FILE, sinon vide.
val() {
  eval "v=\${$1:-}"
  if [ -z "$v" ]; then
    eval "f=\${$1_FILE:-}"
    if [ -n "$f" ] && [ -r "$f" ]; then v=$(cat "$f"); fi
  fi
  printf '%s' "$v"
}

# q TEXTE : scalaire YAML entre apostrophes (les apostrophes sont doublees) : aucune injection possible.
q() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/''/g")"; }

# duree NOM DEFAUT : duree Alertmanager valide (ex. 30m, 1h, 12h, 1d) ou le defaut avec avertissement.
duree() {
  d=$(val "$1")
  [ -n "$d" ] || d="$2"
  case "$d" in
    *[!0-9smhd]*|"") log "AVERTISSEMENT : $1='$d' invalide, valeur par defaut $2"; d="$2" ;;
    [0-9]*[smhd]) ;;
    *) log "AVERTISSEMENT : $1='$d' invalide, valeur par defaut $2"; d="$2" ;;
  esac
  printf '%s' "$d"
}

url_ok() { case "$1" in http://?*|https://?*) return 0 ;; *) return 1 ;; esac; }

# ---- lecture des reglages -------------------------------------------------------------------------
EMAIL_TO=$(val ALERT_EMAIL_TO)
EMAIL_TO_CRIT=$(val ALERT_EMAIL_TO_CRITICAL); [ -n "$EMAIL_TO_CRIT" ] || EMAIL_TO_CRIT="$EMAIL_TO"
EMAIL_TO_WARN=$(val ALERT_EMAIL_TO_WARNING);  [ -n "$EMAIL_TO_WARN" ] || EMAIL_TO_WARN="$EMAIL_TO"
SMTP_HOST=$(val SMTP_HOST)
SMTP_FROM=$(val ALERT_EMAIL_FROM)
SMTP_USER=$(val SMTP_USER)
SMTP_PASSWORD=$(val SMTP_PASSWORD)
SMTP_TLS=$(val SMTP_REQUIRE_TLS); [ -n "$SMTP_TLS" ] || SMTP_TLS=true
WEBHOOK_URL=$(val ALERT_WEBHOOK_URL)
SMS_URL=$(val ALERT_SMS_WEBHOOK_URL)
SMS_TOKEN=$(val ALERT_SMS_WEBHOOK_TOKEN)
TG_TOKEN=$(val ALERT_TELEGRAM_BOT_TOKEN)
TG_CHAT=$(val ALERT_TELEGRAM_CHAT_ID)
CH_CRIT=$(val ALERT_CHANNELS_CRITICAL); [ -n "$CH_CRIT" ] || CH_CRIT="email,webhook,sms,telegram"
CH_WARN=$(val ALERT_CHANNELS_WARNING);  [ -n "$CH_WARN" ] || CH_WARN="email,webhook,telegram"
REPEAT_CRIT=$(duree ALERT_REPEAT_CRITICAL 1h)
REPEAT_WARN=$(duree ALERT_REPEAT_WARNING 12h)
GROUP_WAIT=$(duree ALERT_GROUP_WAIT 30s)

# ---- quels canaux sont utilisables ? ----------------------------------------------------------------
HAS_EMAIL=0; HAS_WEBHOOK=0; HAS_SMS=0; HAS_TG=0
if [ -n "$EMAIL_TO_CRIT$EMAIL_TO_WARN" ]; then
  if [ -n "$SMTP_HOST" ] && [ -n "$SMTP_FROM" ]; then HAS_EMAIL=1
  else log "AVERTISSEMENT : destinataires email definis mais SMTP_HOST ou ALERT_EMAIL_FROM manque : canal email ignore"; fi
fi
if [ -n "$WEBHOOK_URL" ]; then
  if url_ok "$WEBHOOK_URL"; then HAS_WEBHOOK=1; else log "AVERTISSEMENT : ALERT_WEBHOOK_URL n'est pas une URL http(s) : canal webhook ignore"; fi
fi
if [ -n "$SMS_URL" ]; then
  if url_ok "$SMS_URL"; then HAS_SMS=1; else log "AVERTISSEMENT : ALERT_SMS_WEBHOOK_URL n'est pas une URL http(s) : canal sms ignore"; fi
fi
if [ -n "$TG_TOKEN$TG_CHAT" ]; then
  case "$TG_CHAT" in
    ""|*[!0-9-]*|-) log "AVERTISSEMENT : ALERT_TELEGRAM_CHAT_ID doit etre numerique : canal telegram ignore" ;;
    *) if [ -n "$TG_TOKEN" ]; then HAS_TG=1; else log "AVERTISSEMENT : ALERT_TELEGRAM_BOT_TOKEN manque : canal telegram ignore"; fi ;;
  esac
fi
TOTAL=$((HAS_EMAIL + HAS_WEBHOOK + HAS_SMS + HAS_TG))

in_list() { case ",$2," in *",$1,"*) return 0 ;; *) return 1 ;; esac; }

# receiver NOM LISTE_CANAUX EMAIL_DESTINATAIRES : ecrit un recepteur avec les canaux voulus ET configures.
receiver() {
  name="$1"; list="$2"; mail_to="$3"; n=0
  echo "  - name: $(q "$name")"
  if [ "$HAS_EMAIL" = 1 ] && [ -n "$mail_to" ] && in_list email "$list"; then
    n=$((n+1))
    echo "    email_configs:"
    echo "      - to: $(q "$mail_to")"
    echo "        from: $(q "$SMTP_FROM")"
    echo "        smarthost: $(q "$SMTP_HOST")"
    [ -z "$SMTP_USER" ] || echo "        auth_username: $(q "$SMTP_USER")"
    [ -z "$SMTP_PASSWORD" ] || echo "        auth_password: $(q "$SMTP_PASSWORD")"
    echo "        require_tls: $([ "$SMTP_TLS" = false ] && echo false || echo true)"
    echo "        send_resolved: true"
  fi
  wh=0
  if [ "$HAS_WEBHOOK" = 1 ] && in_list webhook "$list"; then wh=1; fi
  if [ "$HAS_SMS" = 1 ] && in_list sms "$list"; then wh=$((wh+1)); fi
  if [ "$wh" -gt 0 ]; then
    echo "    webhook_configs:"
    if [ "$HAS_WEBHOOK" = 1 ] && in_list webhook "$list"; then
      n=$((n+1))
      echo "      - url: $(q "$WEBHOOK_URL")"
      echo "        send_resolved: true"
    fi
    if [ "$HAS_SMS" = 1 ] && in_list sms "$list"; then
      n=$((n+1))
      echo "      - url: $(q "$SMS_URL")"
      echo "        send_resolved: false"
      if [ -n "$SMS_TOKEN" ]; then
        echo "        http_config:"
        echo "          authorization:"
        echo "            type: Bearer"
        echo "            credentials: $(q "$SMS_TOKEN")"
      fi
    fi
  fi
  if [ "$HAS_TG" = 1 ] && in_list telegram "$list"; then
    n=$((n+1))
    echo "    telegram_configs:"
    echo "      - bot_token: $(q "$TG_TOKEN")"
    echo "        chat_id: $TG_CHAT"
    echo "        send_resolved: true"
  fi
  if [ "$n" -eq 0 ] && [ "$TOTAL" -gt 0 ]; then
    log "AVERTISSEMENT : le recepteur '$name' n'a aucun canal utilisable (liste '$list') : ces alertes ne seront notifiees nulle part"
  fi
}

# ---- ecriture --------------------------------------------------------------------------------------
TMP="$OUT.tmp"
{
  echo "# Fichier GENERE au demarrage par render-config.sh a partir de l'environnement : ne pas editer."
  echo "global:"
  echo "  resolve_timeout: 5m"
  echo "route:"
  echo "  receiver: $(q "$([ "$TOTAL" -gt 0 ] && echo defaut || echo aucun-canal)")"
  echo "  group_by: [alertname, severity]"
  echo "  group_wait: $GROUP_WAIT"
  echo "  group_interval: 5m"
  echo "  repeat_interval: $REPEAT_WARN"
  echo "  routes:"
  echo "    - matchers: ['severity=\"critical\"']"
  echo "      receiver: critical"
  echo "      repeat_interval: $REPEAT_CRIT"
  echo "    - matchers: ['severity=\"warning\"']"
  echo "      receiver: warning"
  echo "      repeat_interval: $REPEAT_WARN"
  echo "inhibit_rules:"
  echo "  - source_matchers: ['alertname=\"ApiDown\"']"
  echo "    target_matchers: ['alertname=~\"ApiErrorRateHigh|SyncPushLatencyHigh|ApiMetricsDown\"']"
  echo "    equal: []"
  echo "receivers:"
  if [ "$TOTAL" -gt 0 ]; then
    receiver defaut "$CH_WARN" "$EMAIL_TO_WARN"
    receiver critical "$CH_CRIT" "$EMAIL_TO_CRIT"
    receiver warning "$CH_WARN" "$EMAIL_TO_WARN"
  else
    echo "  - name: aucun-canal"
    echo "  - name: critical"
    echo "  - name: warning"
  fi
} > "$TMP"
mv "$TMP" "$OUT"

if [ "$TOTAL" -eq 0 ]; then
  log "=========================================================================="
  log "AVERTISSEMENT : AUCUN CANAL D'ALERTE CONFIGURE. Les alertes sont evaluees mais personne n'est prevenu."
  log "Renseigner au moins un canal dans .env (ALERT_EMAIL_TO + SMTP_HOST + ALERT_EMAIL_FROM, ALERT_WEBHOOK_URL,"
  log "ALERT_SMS_WEBHOOK_URL, ALERT_TELEGRAM_BOT_TOKEN + ALERT_TELEGRAM_CHAT_ID). L'alerte AucunCanalAlerte est visible dans Grafana."
  log "=========================================================================="
else
  log "canaux actifs : email=$HAS_EMAIL webhook=$HAS_WEBHOOK sms=$HAS_SMS telegram=$HAS_TG ; critical (${CH_CRIT}) toutes les $REPEAT_CRIT, warning (${CH_WARN}) toutes les $REPEAT_WARN"
fi
