# Observabilite RecallFarm (dossier 15 §2 et §8)

Prometheus (metriques, regles d'alerte), Alertmanager (notification **directe**, canaux configurables :
`alertmanager/README.md`), blackbox-exporter (sondes), postgres-exporter, node-exporter (disque, fraicheur des
sauvegardes), Grafana (profil `ui`), Loki + Promtail + docker-socket-proxy (profil `logs`).
Decisions : `docs/adr/ADR-009-observabilite-prometheus-grafana-loki.md`.

## Demarrer
```bash
make obs-min   # Prometheus, Alertmanager, sondes, exporters : ~0,5 Go -> VM de 2 Go
make obs       # + Grafana et journaux Loki : ~1,1 Go -> VM de 4 Go minimum
make obs-down
```
La pile applicative doit tourner (`make up`) ; `.env` fournit `GRAFANA_ADMIN_PASSWORD`, `METRICS_TOKEN`, les canaux
d'alerte, etc. (`.env.example`). Grafana : http://127.0.0.1:3001 ; Prometheus : http://127.0.0.1:9090 ; Alertmanager :
http://127.0.0.1:9093. Ports lies a 127.0.0.1 : publier Grafana derriere le proxy TLS avec authentification, jamais
en direct. Loki n'est pas publie. `mem_limit` par service : Prometheus 256 Mo, Grafana 192, Loki 256, Promtail 96,
Alertmanager 64, autres < 50. **La recette Infomaniak (1 vCPU, 2 Go partages avec RecallVet, pile deja limitee a
~1 Go) ne peut recevoir que `make obs-min`** ; preferer un Prometheus/Alertmanager sur une autre machine qui sonde
l'adresse publique.

## Cibles
| job | cible | note |
|---|---|---|
| `api-ready` | sonde interne `http://api:3000/v1/ready` | disponibilite de l'API (sans gateway ni TLS) |
| `public-ready` | `OBS_PUBLIC_PROBE_URL` (`https://<domaine>/v1/ready`) | chemin reel : DNS, nginx, gateway, certificat TLS. Part de la VM : les sondes depuis 2 regions du dossier 15 §2 restent a ajouter (moniteur externe) |
| `api` | `GET /v1/metrics` avec `Authorization: Bearer $METRICS_TOKEN` | l'API refuse de demarrer en production sans `METRICS_TOKEN` (>= 16 car.) ; l'entrypoint de Prometheus ecrit le meme jeton dans un fichier 0600 de son volume (`credentials_file`) |
| `postgres` | postgres-exporter (`DATA_SOURCE_URI/USER/PASS`, pas d'URL avec mot de passe) | role de supervision : `CREATE ROLE rf_monitor LOGIN PASSWORD '...'; GRANT pg_monitor TO rf_monitor;` puis `OBS_PG_USER/PASSWORD` |
| `node` | node-exporter : disque, memoire + fichiers de `BACKUP_DIR/.metrics` (textfile) | fraicheur des sauvegardes et du PITR |
| `alertmanager`, `loki` | auto-surveillance | |

Le gateway nginx repond **404** a `/v1/metrics` (insensible a la casse, `/` final, doubles barres) : les metriques ne
sont joignables que par le reseau interne.

## Alertes (prometheus/alerts.yml : 42 regles, toutes testees par `promtool test rules`, bornes `for:` comprises)
| Groupe | Alertes | Gravite |
|---|---|---|
| disponibilite | ApiDown (interne), PublicEndpointDown (publique), ProbeAbsent, TargetDown, ApiMetricsDown, PostgresDown, PostgresExporterAbsent, TlsCertificateExpiresSoon (< 14 j, sonde publique), DiskUsageHigh (> 75 %) | critical/warning |
| sauvegardes | BackupStale (> 26 h), BackupMetricsAbsent, BackupLastAttemptFailed, PitrArchiveFailing, PitrBackupStale, PitrSidecarStale, PitrVerifyFailing, PitrVerifyStale, RestoreDrillStale (> 35 j) | critical/warning |
| notification | AucunCanalAlerte, AlertmanagerDown | warning |
| SLO | ApiErrorRateHigh (> 2 % sur 5 min, volume > 0,2 req/s), SyncPushLatencyHigh (p95 > 800 ms), SyncRejectedRateHigh | critical/warning |
| messagerie | OutboundQueueBacklog (> 1000), SmsFailureRateHigh (> 5 %), SmsQueueLagHigh (> 15 min), PaymentWebhookPending (> 30 min), PaymentRedirectRefused (page de paiement hors `redirect_hosts`, R7, `rf_payment_redirect_refused_total{connector}`), PaymentBreakerOpen (refus par disjoncteur, `rf_payment_refusals_total{cause="disjoncteur"}`), PaymentAdminChange (info : routage ou agregateur modifie par un administrateur, `rf_payment_admin_changes_total{action}`, Q-PAY-28), RemindersRecomputeFailing, ReminderRecomputePendingStuck (recalcul en attente par sujet > 1 h, `rf_reminder_recompute_oldest_pending_seconds`), MetricsCollectFailing, QueueGaugesAbsent, SyncCursorStalled (age de la transaction qui retient le curseur > 600 s, `for: 2m`) / SyncCursorStalledCritical (> 1800 s) sur `rf_sync_cursor_hold_age_seconds` ; `rf_sync_cursor_lag` reste une information du tableau de bord (depend de la charge) | critical/warning |

Non couverts (Q-OBS-03) : passerelles IoT hors ligne, alertes critiques non acquittees, echecs de synchro par
version d'appli (metriques applicatives a definir). Le disque est celui de la machine (`/`), pas de la base seule.
Sur Docker Desktop le montage `/` de node-exporter n'expose pas `mountpoint="/"` : l'alerte disque n'est verifiable
que sur une VM Linux.

## Verifier
```bash
W=infra/observability
docker run --rm -v "$PWD/$W/prometheus:/p:ro" --entrypoint promtool prom/prometheus:v3.1.0 check rules /p/alerts.yml
for t in alerts alerts-long; do docker run --rm -v "$PWD/$W/prometheus:/p:ro" --entrypoint promtool prom/prometheus:v3.1.0 test rules /p/tests/$t.test.yml; done
docker run --rm --entrypoint sh -v "$PWD/$W/alertmanager:/a:ro" prom/alertmanager:v0.28.0 /a/test-render.sh
curl -s 'http://127.0.0.1:9090/api/v1/query?query=up'
```

## Journaux (Loki)
`BACKUP_DIR` doit etre un chemin **absolu** dans `.env` (`make obs` le verifie : sinon les alertes de sauvegarde liraient un dossier vide).
Les journaux de l'API sont ceux du `ConsoleLogger` de Nest (texte, pas du JSON). Promtail extrait le niveau
(`ERROR`, `WARN`...) en etiquette et **masque toute suite de 9 a 15 chiffres, avec ou sans `+` (`<tel>`) et les adresses IPv4 (`<ip>`)** avant l'envoi
a Loki (retention 14 jours). Promtail n'a pas le socket Docker : il passe par `docker-socket-proxy` (conteneurs et
reseaux en lecture seule, POST refuse). Explore > Loki : `{service="api", level="ERROR"}`. Les positions de lecture
sont dans un volume : pas de reingestion en double au redemarrage. Les erreurs PostgreSQL et les URL des journaux
nginx peuvent contenir des donnees : ne pas allonger la retention sans revoir le dossier 14.

### Runbook : demandes de code refusees par adresse ou prefixe (OtpRequestsRefusedByAddress, SEC-01 C01)
1. Journaux de l'API (Loki, service `Auth`, texte `OTP refuse`) : une ligne par adresse a son premier refus. Les adresses sont-elles **publiques** ?
   Une adresse en `172.x` ou `10.x` signifie que l'API voit le gateway et non le client : `TRUST_PROXY_HOPS` doit valoir 1 derriere nginx (`check-env.sh` refuse 0). Corriger et redemarrer ; sinon tous les utilisateurs partagent les memes limites.
2. Adresses publiques en nombre : attaque (une adresse ou un /24 qui change de numero a chaque appel) ou CGNAT d'operateur (beaucoup d'eleveurs derriere un /24 un jour de campagne).
3. CGNAT legitime : relever `OTP_REQ_PER_PREFIX_1H` (60), `OTP_REQ_PER_PREFIX_24H` (300), `OTP_REQ_PER_IP_24H` (30) dans le `.env` puis redemarrer l'API. Attaque : laisser les plafonds, bloquer l'adresse a la passerelle.
4. `OtpNewNumberBudgetExhausted` (budget journalier des SMS vers numeros sans compte, `OTP_NEW_NUMBER_SMS_DAILY_CAP`, 600) s'eteint 10 min apres le dernier refus ; le budget lui-meme se renouvelle 24 h apres le premier SMS compte. Campagne legitime : relever le plafond puis redemarrer.
