# ADR-009 — Observabilite : Prometheus, Alertmanager, Grafana, Loki/Promtail, exporters

Statut : PROPOSE (devops-sre, lot P0.2) — a valider par l'architecte. Mise a jour 2026-11-29 : Alertmanager
configurable (Q-OBS-01 tranchee), node-exporter, docker-socket-proxy, profils et limites de memoire (revue v11).

## Contexte
Dossier 15 §2 et §8 : SLO (disponibilite 99,5 %, sync p95 < 800 ms, SMS < 15 min) et alertes (erreurs > 2 %, file SMS,
paiements, base, disque). Lot P0.2 : Prometheus, Grafana, Loki, alertes. Decision du proprietaire du produit : le canal
d'alerte et l'astreinte doivent etre **configurables** par reglages de deploiement, sans canal code en dur.

## Decision
Pile separee `infra/observability/docker-compose.observability.yml`, jointe au reseau de la pile applicative.
Images epinglees par tag (a ajouter au job Trivy de la CI) :
| Image | Role | Profil |
|---|---|---|
| `prom/prometheus:v3.1.0` | metriques, regles d'alerte | defaut |
| `prom/alertmanager:v0.28.0` | notification **directe** (email, webhook, SMS via webhook, Telegram) | defaut |
| `prom/blackbox-exporter:v0.25.0` | sondes `/v1/ready` interne et publique, expiration TLS | defaut |
| `prometheuscommunity/postgres-exporter:v0.16.0` | etat de la base | defaut |
| `prom/node-exporter:v1.8.2` | disque ; textfile : fraicheur des sauvegardes et du PITR | defaut |
| `grafana/grafana:11.4.0` | tableau de bord | `ui` |
| `grafana/loki:3.3.2`, `grafana/promtail:3.3.2` | journaux (retention 14 j, masquage tel/IP) | `logs` |
| `tecnativa/docker-socket-proxy:0.3.0` | Promtail lit les conteneurs sans acceder au socket Docker | `logs` |
Open source (Apache-2.0 ; Grafana et Loki AGPL-3.0, utilises tels quels sans modification ni redistribution).
Aucune dependance npm/pub ajoutee ; `/v1/metrics` de l'API a sa propre ADR (`prom-client`, backend).

**Alertmanager direct, pas via l'API** : une API hors service ne pourrait pas annoncer sa propre panne. La configuration
`alertmanager.yml` est **generee au demarrage** (`render-config.sh`) depuis le `.env` ; chaque canal est facultatif ;
zero canal = demarrage normal + avertissement + alerte `AucunCanalAlerte`. Les secrets restent dans `.env` (hors depot) ou
dans des fichiers (`NOM_FILE`). Tests : rendu pour 0, 1 et plusieurs canaux validé par `amtool check-config`.

**Profils** : `make obs-min` (Prometheus, Alertmanager, sondes, exporters, ~0,5 Go) convient a une VM de 2 Go ;
`make obs` ajoute Grafana et Loki (~1,1 Go, VM de 4 Go). Chaque service a un `mem_limit`. La recette Infomaniak
(2 Go partages avec RecallVet) ne peut recevoir que le profil minimal.

## Alternatives ecartees
- Service SaaS (Grafana Cloud, Datadog) : donnees hors du pays, cout en devises.
- Notifier via l'API RecallFarm : panne silencieuse en cas d'API HS (voir ci-dessus).
- Promtail avec le socket Docker monte : `:ro` ne limite pas l'API Docker (equivaut a root sur l'hote) -> proxy en lecture seule.
- Promtail est en fin de vie annoncee au profit de Grafana Alloy : migration a prevoir (Q-OBS-02).

## Consequences
Les journaux de l'API ne sont pas du JSON (ConsoleLogger de Nest) : le niveau est extrait par expression reguliere.
Telephones et IPv4 sont masques avant Loki. `/v1/metrics` n'est jamais public (404 au gateway) et exige `METRICS_TOKEN`.
Risque suivi N13 : `docker-socket-proxy` avec `CONTAINERS=1` autorise `GET /containers/<id>/json`, donc un Promtail compromis peut lire
l'environnement de TOUS les conteneurs (mots de passe, jetons, cles S3). Proposition : lire les fichiers `json-file` de Docker
(`/var/lib/docker/containers/*/*-json.log`) en lecture seule plutot que l'API, au prix d'un montage plus large mais sans acces a
`inspect` ; ou limiter la lecture aux conteneurs de la pile par un reseau dedie. A decider avec securite-conformite.
Le test unitaire des 32 regles est dans `prometheus/tests/` (promtool).
