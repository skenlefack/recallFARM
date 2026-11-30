# Notification des alertes (Alertmanager) — canaux configurables

Alertmanager envoie **directement** aux canaux (pas via l'API RecallFarm : une API hors service ne pourrait pas
annoncer sa propre panne). Aucun canal n'est code en dur : `render-config.sh` produit `alertmanager.yml` au
demarrage depuis les variables du `.env`. Chaque canal est facultatif.

## Reglages (`.env`, jamais dans le depot)
| Variable | Role |
|---|---|
| `ALERT_EMAIL_TO` | destinataires email (liste separee par des virgules). `ALERT_EMAIL_TO_CRITICAL` / `ALERT_EMAIL_TO_WARNING` : contacts d'astreinte differents par gravite |
| `ALERT_EMAIL_FROM`, `SMTP_HOST` (`hote:port`), `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_REQUIRE_TLS` (true) | serveur d'envoi |
| `ALERT_WEBHOOK_URL` | webhook JSON generique (Alertmanager, format standard) : Mattermost, Slack, n8n, pont maison |
| `ALERT_SMS_WEBHOOK_URL`, `ALERT_SMS_TO`, `ALERT_SMS_WEBHOOK_TOKEN` | **canal SMS PARTIEL, depend de D-07** : webhook generique vers un **pont SMS a fournir** (voir ci-dessous) |
| `ALERT_TELEGRAM_BOT_TOKEN`, `ALERT_TELEGRAM_CHAT_ID` | Telegram (identifiant numerique du groupe d'astreinte) |
| `ALERT_CHANNELS_CRITICAL` (defaut `email,webhook,sms,telegram`), `ALERT_CHANNELS_WARNING` (defaut `email,webhook,telegram`) | quels canaux pour quelle gravite |
| `ALERT_REPEAT_CRITICAL` (1h), `ALERT_REPEAT_WARNING` (12h), `ALERT_GROUP_WAIT` (30s) | rythme des rappels |
Un secret peut aussi venir d'un fichier : `NOM_FILE=/chemin` (ex. `SMTP_PASSWORD_FILE`) si le fichier est monte dans le conteneur.

Comportement sur valeur invalide : le canal est **ignore avec un avertissement** dans les journaux (SMTP_HOST sans `hote:port`, chat_id non entier de 18 chiffres au plus, duree nulle ou mal formee, URL avec espace, SMS sans numeros). Si malgre tout Alertmanager refuse la configuration, `render-checked.sh` (`amtool check-config`) **retire le canal fautif et journalise `CANAUX RETIRES`**, puis a defaut tous les canaux : Alertmanager demarre toujours et `AucunCanalAlerte` reste vivante. **Zero canal** : demarrage normal, bandeau d'avertissement dans `docker compose logs alertmanager`, et
l'alerte `AucunCanalAlerte` est visible dans Prometheus et dans Grafana (panneau « Alertes en cours »).

## Canal SMS : webhook vers un pont (D-07 non tranche)
Aucun agregateur SMS n'accepte le JSON d'Alertmanager. Tant que D-07 n'est pas decide, le canal est un **webhook
generique** vers un **pont a fournir** (petit service ou fonction qui appelle l'agregateur choisi ; aucun pont propre a un
fournisseur n'est livre ici). Le pont recoit : `POST <ALERT_SMS_WEBHOOK_URL>?to=%2B237690000001,%2B237690000002`,
en-tete `Authorization: Bearer <ALERT_SMS_WEBHOOK_TOKEN>` (si defini), corps = JSON Alertmanager standard
(`alerts[].labels.alertname/severity`, `annotations.summary`) ; il doit repondre 2xx. `send_resolved` est faux (pas de SMS de
fin d'alerte). Les numeros viennent de `ALERT_SMS_TO` (avec ou sans `+`, 6 a 15 chiffres).

## Changer de canal ou de contact sans redeployer le code
1. Editer `.env` sur le serveur (ex. nouveau `ALERT_EMAIL_TO_CRITICAL`, nouveau jeton Telegram).
2. `docker compose -f infra/observability/docker-compose.observability.yml --env-file .env up -d alertmanager`
   (le conteneur est recree, la configuration est regeneree ; ~5 s ; les alertes en cours sont renvoyees).
3. Controler : `docker compose ... logs alertmanager | grep render` doit afficher `canaux actifs : ...` ; puis envoyer une
   alerte d'essai : `docker compose ... exec alertmanager amtool alert add essai severity=critical --annotation=summary="Essai" --alertmanager.url=http://localhost:9093`
   et verifier la reception chez chaque contact.

## Tests
`test-render.sh` (dans l'image Alertmanager, `amtool check-config` sur chaque sortie) couvre 0, 1 et plusieurs canaux,
routage par gravite, valeurs invalides, secret en fichier et injection YAML :
```bash
docker run --rm --entrypoint sh -v "$PWD/infra/observability/alertmanager:/a:ro" prom/alertmanager:v0.28.0 /a/test-render.sh
```
