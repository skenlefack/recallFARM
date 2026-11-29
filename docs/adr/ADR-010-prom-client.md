# ADR-010 — Dependance `prom-client` (endpoint GET /v1/metrics)

Statut : PROPOSE (backend, lot P0 v5) — a valider par l'architecte

## Contexte
La pile d'observabilite (ADR-009) scrute `GET /v1/metrics` ; les alertes et le tableau de bord SLO attendent des
noms de metriques figes (docs/plan/requests.md, 2026-11-29). L'API doit exposer le format texte Prometheus 0.0.4.

## Decision
Ajouter `prom-client` 15.1.3 (npm, Apache-2.0, bibliotheque de reference de l'ecosysteme Node, 3 dependances
transitives (`@opentelemetry/api`, `tdigest`, `bintrees`), pas de binaire natif). Un registre DEDIE par instance de `MetricsService`
(jamais le registre global : plusieurs applications Nest coexistent dans les tests). Metriques de processus par defaut.
Les gauges de file (SMS, paiements) sont calculees a la collecte par une requete SQL bornee (statement_timeout 2 s).
Aucune etiquette ne porte de telephone, d'identifiant ou de nom de ferme.

Acces : `METRICS_TOKEN` defini = `Authorization: Bearer` obligatoire (comparaison a temps constant, dans le handler :
toutes les graphies que Express route, `/v1/metrics/` ou `/V1/Metrics`, subissent le meme controle). En production,
`METRICS_TOKEN` (16 caracteres au moins) est OBLIGATOIRE : l'API refuse de demarrer sans lui (le gateway ne publie pas
la route, mais ne doit pas etre la seule barriere). Hors production sans jeton, la route est ouverte (dev, tests).

## Alternatives ecartees
- Ecrire le format texte a la main : fragile (echappement, histogrammes), peu de gain.
- OpenTelemetry SDK : beaucoup plus lourd (dizaines de paquets) pour un besoin Prometheus uniquement.
- Registre global de prom-client : fuites de metriques entre applications de test.

## Consequences
+1 dependance de production (~ 200 Ko). Cout par requete HTTP : un `observe` d'histogramme. Les etiquettes ont une
cardinalite bornee (route = modele Nest ou `unmatched`).

Limite connue : le middleware HTTP est monte avant les parseurs de corps, mais le modele de route n'existe qu'apres le routage. Un client qui abandonne pendant l'envoi du corps (2 Mo de synchro en 2G) est donc compte `route="unmatched"`, `status_code="499"` et non `/v1/sync/push` : l'alerte `SyncPushLatencyHigh` (filtree sur la route) ne le voit pas. Seul `/v1` est mesure (autres chemins ignores). Le resultat de synchro `replayed` (changement rejoue, deja acquitte) s'ajoute a `applied|conflict|rejected`.
