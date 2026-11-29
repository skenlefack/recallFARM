# ADR-009 — Observabilite : Prometheus, Grafana, Loki/Promtail, blackbox et postgres exporters

Statut : PROPOSE (devops-sre, lot P0.2) — a valider par l'architecte

## Contexte
Dossier 15 §2 et §8 : SLO (disponibilite 99,5 %, sync p95 < 800 ms, SMS < 15 min) et alertes
(erreurs > 2 %, file SMS, paiements, base). Le lot P0.2 demande Prometheus, Grafana, Loki et des alertes.

## Decision
Pile separee `infra/observability/docker-compose.observability.yml`, jointe au reseau de la pile applicative.
Images epinglees (a ajouter au job Trivy de la CI) :
`prom/prometheus:v3.1.0`, `grafana/grafana:11.4.0`, `grafana/loki:3.3.2`, `grafana/promtail:3.3.2`,
`prom/blackbox-exporter:v0.25.0` (sonde /v1/ready = disponibilite), `prometheuscommunity/postgres-exporter:v0.16.0`.
Tout est open source (Apache-2.0 ; Grafana et Loki en AGPL-3.0, utilises tels quels, sans modification ni
redistribution). Aucune dependance npm/pub ajoutee ici ; l'endpoint `/v1/metrics` de l'API est demande au
backend (docs/plan/requests.md) et aura sa propre ADR (`prom-client`).

## Alternatives ecartees
- Service SaaS (Grafana Cloud, Datadog) : donnees hors du pays, cout en devises.
- Alertmanager : non retenu a ce stade (aucun canal de notification valide, Q-OBS-01) ; les alertes sont des
  regles Prometheus testees (`promtool test rules`), visibles dans Prometheus et Grafana.
- Promtail est en fin de vie annoncee au profit de Grafana Alloy : migration a prevoir (Q-OBS-02).

## Consequences
Environ 700 Mo de RAM pour cette pile : a ne pas lancer avec la pile complete sur la VM 4 Go de recette sans
swap. Retention : 30 j de metriques, 14 j de journaux.
