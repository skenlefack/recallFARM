#!/bin/sh
# Test de rendu de la configuration Alertmanager pour 0, 1 et plusieurs canaux (+ cas invalides).
# Lance dans l'image Alertmanager (amtool valide chaque fichier genere) :
#   docker run --rm --entrypoint sh -v "$PWD/infra/observability/alertmanager:/a:ro" prom/alertmanager:v0.28.0 /a/test-render.sh
set -eu
R=/a/render-config.sh
W=$(mktemp -d)
n=0
ko() { echo "[test-render] ECHEC : $*" >&2; exit 1; }
ok() { n=$((n+1)); echo "[test-render] ok $n : $*"; }

# render NOM [VAR=valeur ...] : rend dans $W/NOM.yml avec UNIQUEMENT les variables donnees, valide avec amtool.
render() {
  name="$1"; shift
  env -i PATH="$PATH" ALERTMANAGER_CONFIG_OUT="$W/$name.yml" "$@" sh "$R" 2> "$W/$name.log" || { cat "$W/$name.log" >&2; ko "$name : rendu en erreur"; }
  amtool check-config "$W/$name.yml" > "$W/$name.check" 2>&1 || { cat "$W/$name.check" "$W/$name.yml" >&2; ko "$name : amtool refuse la config"; }
}
has()  { grep -q -- "$2" "$W/$1.yml" || ko "$1 : '$2' attendu dans la config"; }
hasnt() { if grep -q -- "$2" "$W/$1.yml"; then ko "$1 : '$2' ne devrait pas etre dans la config"; fi; }
log_has() { grep -q -- "$2" "$W/$1.log" || { cat "$W/$1.log" >&2; ko "$1 : '$2' attendu dans les journaux"; }; }

# 1. zero canal : config valide, recepteur sans integration, avertissement clair
render zero
has zero "aucun-canal"; hasnt zero "email_configs"; hasnt zero "webhook_configs"; hasnt zero "telegram_configs"
log_has zero "AUCUN CANAL D'ALERTE CONFIGURE"
ok "0 canal : demarrage valide + avertissement"

# 2. un canal : webhook seul
render un ALERT_WEBHOOK_URL=http://recepteur:9000/alertes
has un "url: 'http://recepteur:9000/alertes'"; hasnt un "email_configs"; hasnt un "aucun-canal"
ok "1 canal (webhook)"

# 3. plusieurs canaux, routage par gravite, contacts d'astreinte distincts, repetitions
render multi \
  ALERT_EMAIL_TO=equipe@exemple.org ALERT_EMAIL_TO_CRITICAL="astreinte@exemple.org,chef@exemple.org" \
  SMTP_HOST=smtp.exemple.org:587 ALERT_EMAIL_FROM=alertes@exemple.org SMTP_USER=u SMTP_PASSWORD="p'ass\"word" \
  ALERT_WEBHOOK_URL=http://recepteur:9000/a ALERT_SMS_WEBHOOK_URL=https://sms.exemple.org/send ALERT_SMS_TO=+237690000001,+237690000002 ALERT_SMS_WEBHOOK_TOKEN=tok \
  ALERT_TELEGRAM_BOT_TOKEN=123:abc ALERT_TELEGRAM_CHAT_ID=-100123456 \
  ALERT_REPEAT_CRITICAL=30m ALERT_REPEAT_WARNING=6h ALERT_CHANNELS_WARNING=email
has multi "to: 'astreinte@exemple.org,chef@exemple.org'"
has multi "to: 'equipe@exemple.org'"
has multi "smarthost: 'smtp.exemple.org:587'"
has multi "auth_password: 'p''ass\"word'"
has multi "chat_id: -100123456"
has multi "credentials: 'tok'"
has multi "sms.exemple.org/send?to=%2B237690000001,%2B237690000002"
has multi "repeat_interval: 30m"; has multi "repeat_interval: 6h"
# le recepteur warning ne reçoit que l'email (ALERT_CHANNELS_WARNING=email)
awk '/- name: .warning./{f=1} f' "$W/multi.yml" | grep -q "webhook_configs" && ko "multi : warning ne doit pas avoir de webhook"
ok "plusieurs canaux (email x2 contacts, webhook, sms, telegram), routage par gravite, echappement des secrets"

# 4. entrees invalides : canal ignore avec avertissement, jamais d'echec de demarrage
render invalide ALERT_WEBHOOK_URL="pas-une-url" ALERT_TELEGRAM_BOT_TOKEN=x ALERT_TELEGRAM_CHAT_ID=abc ALERT_EMAIL_TO=a@b.c ALERT_REPEAT_CRITICAL="xx"
log_has invalide "canal webhook ignore"; log_has invalide "canal telegram ignore"; log_has invalide "canal email ignore"
log_has invalide "ALERT_REPEAT_CRITICAL='xx' invalide"; log_has invalide "AUCUN CANAL"
ok "entrees invalides ignorees avec avertissement"

# 5. secret lu dans un fichier (NOM_FILE)
printf 'secret-fichier' > "$W/tok"
render fichier ALERT_SMS_WEBHOOK_URL=https://sms.exemple.org/send ALERT_SMS_TO=+237690000001 ALERT_SMS_WEBHOOK_TOKEN_FILE="$W/tok"
has fichier "credentials: 'secret-fichier'"
ok "secret lu depuis NOM_FILE"

# 6. injection YAML impossible
render inj ALERT_WEBHOOK_URL="http://x/a'
  - name: pirate"
grep -q "3 receivers" "$W/inj.check" || { cat "$W/inj.check" >&2; ko "inj : le nombre de recepteurs a change (injection ?)"; }
ok "pas d'injection YAML par une valeur (toujours 3 recepteurs)"

# 7. fautes de frappe courantes : chaque valeur est refusee a la source (avertissement), la config reste valide
render typo1 ALERT_EMAIL_TO=a@b.c ALERT_EMAIL_FROM=x@b.c SMTP_HOST=smtp.exemple.org
log_has typo1 "hote:port"; has typo1 "aucun-canal"; ok "SMTP_HOST sans port refuse"
render typo2 ALERT_TELEGRAM_BOT_TOKEN=1:a ALERT_TELEGRAM_CHAT_ID=12-34
log_has typo2 "ALERT_TELEGRAM_CHAT_ID"; has typo2 "aucun-canal"; ok "chat_id 12-34 refuse"
render typo3 ALERT_TELEGRAM_BOT_TOKEN=1:a ALERT_TELEGRAM_CHAT_ID=12345678901234567890123
log_has typo3 "ALERT_TELEGRAM_CHAT_ID"; ok "chat_id de 23 chiffres refuse"
render typo4 ALERT_WEBHOOK_URL=http://r:9/a ALERT_REPEAT_CRITICAL=0h ALERT_REPEAT_WARNING=1hd
log_has typo4 "ALERT_REPEAT_CRITICAL='0h' invalide"; log_has typo4 "ALERT_REPEAT_WARNING='1hd' invalide"; has typo4 "repeat_interval: 1h"; has typo4 "repeat_interval: 12h"
ok "durees 0h et 1hd remplacees par les defauts"
render typo5 ALERT_WEBHOOK_URL="http://r:9/a b"
log_has typo5 "canal webhook ignore"; has typo5 "aucun-canal"; ok "URL avec espace refusee"
render typo6 ALERT_SMS_WEBHOOK_URL=https://sms.exemple.org/send
log_has typo6 "ALERT_SMS_TO"; ok "canal SMS sans destinataires refuse"

# 8. repli : si Alertmanager refuse quand meme la config (faux amtool qui rejette telegram), le canal fautif est
#    retire, les autres restent ; si tout est refuse, repli zero canal
mkdir -p "$W/fake"
printf '#!/bin/sh
if grep -Eq "$FAKE_REJECT" "$2"; then echo "rejet simule" >&2; exit 1; fi
exec /bin/amtool "$@"
' > "$W/fake/amtool"; chmod +x "$W/fake/amtool"
checked() { name="$1"; shift
  env -i PATH="$W/fake:$PATH" RENDER_SCRIPT="$R" ALERTMANAGER_CONFIG_OUT="$W/$name.yml" "$@" sh /a/render-checked.sh 2> "$W/$name.log" || { cat "$W/$name.log" >&2; ko "$name : render-checked en erreur"; }
  /bin/amtool check-config "$W/$name.yml" >/dev/null 2>&1 || ko "$name : config finale invalide"; }
checked repli1 FAKE_REJECT=telegram_configs ALERT_WEBHOOK_URL=http://r:9/a ALERT_TELEGRAM_BOT_TOKEN=1:a ALERT_TELEGRAM_CHAT_ID=-100123
has repli1 "http://r:9/a"; hasnt repli1 "telegram_configs"; log_has repli1 "CANAUX RETIRES : 'telegram'"
ok "canal fautif retire, webhook conserve"
checked repli2 FAKE_REJECT="_configs:" ALERT_WEBHOOK_URL=http://r:9/a ALERT_TELEGRAM_BOT_TOKEN=1:a ALERT_TELEGRAM_CHAT_ID=-100123
has repli2 "aucun-canal"; log_has repli2 "CANAUX RETIRES"; ok "tout refuse : repli zero canal (AucunCanalAlerte reste vivante)"

checked repli3 FAKE_REJECT="telegram_configs|sms\.exemple" ALERT_WEBHOOK_URL=http://r:9/a ALERT_EMAIL_TO=a@b.c ALERT_EMAIL_FROM=x@b.c SMTP_HOST=smtp.exemple.org:587 ALERT_SMS_WEBHOOK_URL=https://sms.exemple.org/send ALERT_SMS_TO=+237690000001 ALERT_TELEGRAM_BOT_TOKEN=1:a ALERT_TELEGRAM_CHAT_ID=-100123
has repli3 "http://r:9/a"; has repli3 "email_configs"; hasnt repli3 "telegram_configs"; hasnt repli3 "sms.exemple"; log_has repli3 "CANAUX RETIRES : 'sms,telegram'"
ok "deux canaux refuses (sms, telegram) : email et webhook valides conserves"
echo "[test-render] OK : $n groupes de cas, toutes les configs validees par amtool"
