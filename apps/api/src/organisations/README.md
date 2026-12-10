# Organisations : vues Structure des parcours (BB-PARC-01)

Contrat : `docs/contracts/parcours.openapi.json` (`Impact_org`, `Execution_org`, `Adjustments_org`, `OrgMessaging_get`, `OrgMessaging_put`). Lot P2-parcours,
D-17 P-6, P-8, P-11.4, P-12 ; SEC-PARC-31, 32, 37, 42, 43.

| Route | Roles (x-roles) | Ce qui est lu ou ecrit |
|---|---|---|
| `GET /v1/organisations/{orgId}/parcours-impact?period&speculation` | admin (2e revue de securite : plus le veterinaire) | `parcours_impact_snapshots` seulement (instantanes DI-PARC-02), lignes de classe d un parcours seulement (jamais les lignes englobantes, x-impact.org_rollups), jamais de calcul en direct |
| `GET /v1/organisations/{orgId}/parcours-execution?period&speculation` | admin | `parcours_execution_stats` servi tel que stocke (taux au pas de 500, bases de 5 proprietaires et plus), aucune somme absolue |
| `GET /v1/organisations/{orgId}/parcours-adjustments?period&parcours&cursor` | admin, agent (`farmer_scope`) | `aggregate` : instantane (absent : `[]` jusqu a DI-PARC-03 ; jamais pour un agent, revue F1) ; `by_farm` : fermes consentantes, rejeu du journal par le moteur, 500 fermes par page (champ `next_cursor`, a renvoyer dans `cursor`, R-BB01-05, revue M1), une ligne `audit_log` `access` par requete (revue F5) |
| `GET /v1/organisations/{orgId}/parcours-messaging?month` | admin | politique resolue, plafonds P-12, consommation du mois (`outbound_messages` de la Structure) |
| `PUT /v1/organisations/{orgId}/parcours-messaging` | admin | `task_tracking_policy` dans le BROUILLON du pack org via `StudioService` ; budget dans `organisations.settings` |

Regles tenues par le code :

- **Acces** : non-membre actif (autre Structure, identifiant inconnu, role de plateforme) = meme 404 ; membre sans le role de la route =
  403 `PARC-ROLE` (`ParcoursOrgService.gate`).
- **k-anonymat, seconde ligne de defense** (`parcours-impact-view.ts`) : une ligne d instantane n est publiee qu avec >= 5 proprietaires
  (`contributors`, ou `farms` avant la mise a jour de DI) ; une valeur qu avec ses propres `contributors` >= 5 (F6) ; taux arrondis au pas
  de 500 bp ; cellule masquee = dimensions et classe seulement, aucun libelle ; les 3 classes d observance toujours rendues ; aucune somme
  absolue.
- **Libelles** (`parcours-labels.ts`) : Accept-Language (premiere langue, repli fr), `x-labels`, lus dans une version PUBLIEE seulement (revue F3) ; sinon le code.
- **Comptes** : tout compte de proprietaires servi est ramene au multiple de 5 inferieur (nul sous 5), meme si l instantane l a deja fait (revue M3) ; `critical_missed_bp` et `grave_bp` nuls sous 20 proprietaires.
- **PUT atomique par compensation** (revue F4) : le studio ecrit le brouillon dans ses propres transactions ; le budget est ecrit d abord puis remis a sa valeur precedente (avec sa ligne d audit) si le brouillon echoue.
- **Ajustements par ferme** (`parcours-adjustments-view.ts`) : codes de parametres ajustes, nombre de rappels coupes et de taches
  personnelles ; jamais un motif ni un libelle de tache personnelle.
- **Messages** (`parcours-messaging-policy.ts`) : plafonds P-12 (2 externes par ferme et par jour, 3 relances, heures calmes 20 h - 7 h,
  abaisses par le pays), puis `taskTrackingPolicyIssues` (studio) sur la politique complete voulue, puis refus de la resolution ; tout
  ecart = 422 `PARC-QUOTA-PLAFOND` (`details.issues`). Le pack ne recoit que les ecarts au niveau superieur (une cle verrouillee n est
  jamais reprise). La publication reste au studio des packs (quatre yeux si `review_required`).
- Montants : entiers mineurs + devise de la Structure ; un cout d une autre devise n est jamais converti (laisse de cote).

Tests : `parcours-views.spec.ts` (fonctions pures) ; `test/org-parcours.e2e-spec.ts` (PostgreSQL 5452 : 4 fermes, 5 dont 1 sans
consentement, F6, retrait, IDOR, roles, by_farm et farmer_scope, plafonds et 422, brouillon ecrit et rien de publie, conformite au contrat
par `test/fragment-contract.ts`).
