# Observabilite RecallFarm (dossier 15 §2 et §8)

Prometheus (metriques, alertes), Grafana (tableau de bord `RecallFarm - SLO et exploitation`, provisionne),
Loki + Promtail (journaux des conteneurs du projet compose `recallfarm`), blackbox-exporter (sonde de
`/v1/ready`), postgres-exporter. Decision : `docs/adr/ADR-009-observabilite-prometheus-grafana-loki.md`.

## Demarrer
```bash
# la pile applicative tourne deja (make up) ; .env contient GRAFANA_ADMIN_PASSWORD (voir .env.example)
make obs
# Grafana    : http://127.0.0.1:3001 (admin / GRAFANA_ADMIN_PASSWORD) -> tableau de bord par defaut
# Prometheus : http://127.0.0.1:9090 (cibles : /targets ; alertes : /alerts)
make obs-down
```
Les ports sont lies a 127.0.0.1 : publier Grafana derriere le proxy TLS (Caddy/nginx) avec authentification,
jamais en direct. Variables : `OBS_COMPOSE_NETWORK` (reseau de la pile, defaut `recallfarm_backend`),
`OBS_PG_HOST/USER/PASSWORD` (role `pg_monitor` recommande), `PROMETHEUS_RETENTION` (30d). Aucun secret dans le depot.

## Cibles
| job | cible | etat aujourd'hui |
|---|---|---|
| `api-ready` | sonde `http://api:3000/v1/ready` | UP des maintenant (SLO disponibilite) |
| `postgres` | postgres-exporter | UP |
| `api` | `GET /v1/metrics` | livre (ADR-010) ; en production l'API exige `METRICS_TOKEN` (16 caracteres au moins, refus de demarrer sans) : Prometheus doit envoyer ce Bearer (voir le job `api`, a configurer par devops, requests.md) |
| `prometheus`, `loki` | auto-surveillance | UP |

## Alertes (prometheus/alerts.yml, testees par `promtool test rules`)
| Alerte | Seuil (dossier 15) | Gravite | Procedure |
|---|---|---|---|
| ApiDown | /v1/ready KO 2 min | critical | RB-01 |
| ApiErrorRateHigh | 5xx > 2 % sur 5 min | critical | astreinte, gel du deploiement |
| OutboundQueueBacklog | file > 1000 | critical | RB-03 |
| SmsFailureRateHigh | echecs SMS > 5 % sur 15 min | critical | RB-03 |
| SmsQueueLagHigh | plus ancien SMS > 15 min | critical | RB-03 |
| SyncPushLatencyHigh | p95 sync/push > 800 ms | warning | base, taille des lots |
| SyncRejectedRateHigh | > 1 % de rejets | warning | gel du deploiement mobile |
| PaymentWebhookPending | > 30 min | warning | RB-04 |
| RemindersRecomputeFailing | echec de recalcul | warning | DEPLOIEMENT §5 |
| PostgresDown | pg_up = 0 | critical | RB-05 |
| TlsCertificateExpiresSoon | < 14 j | warning | Caddy / Let's Encrypt |
| ApiMetricsDown | cible `api` DOWN 10 min | warning | verifier `/v1/metrics` |

Non couverts (ecarts, Q-OBS-03) : espace disque de la base > 75 % (exige node-exporter), passerelles IoT hors
ligne, alertes critiques non acquittees, echecs de synchro par version d'appli (metriques applicatives non
definies). Notification : aucune (pas d'Alertmanager, Q-OBS-01) ; les alertes se consultent dans Grafana et
Prometheus.

## Verifier
```bash
docker run --rm -v "$PWD/infra/observability/prometheus:/p:ro" --entrypoint promtool prom/prometheus:v3.1.0 check rules /p/alerts.yml
docker run --rm -v "$PWD/infra/observability/prometheus:/p:ro" --entrypoint promtool prom/prometheus:v3.1.0 test rules /p/tests/alerts.test.yml
curl -s 'http://127.0.0.1:9090/api/v1/query?query=up'
```
Journaux : Grafana > Explore > Loki, `{service="api"} |= "error"`.
