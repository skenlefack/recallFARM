# Lot P2-parcours — Parcours d'elevage parametrables (D-17 P-1 a P-12)

## Objectif
Une ferme choisit un parcours (itineraire technique complet) a l'ouverture d'un lot ou d'un cycle ; l'application
genere toutes ses taches datees avec fenetre et statut d'execution, ses soins, ses alertes de seuil, ses objectifs et son
budget ; la ferme ajuste ce que le parcours permet, tout est journalise et reversible ; la console gere les parcours
(statuts, versions, validation experte, derivation par les Structures) ; l'apport se mesure (avant / maintenant,
reel / objectif, agregats k >= 5). Aucun code d'espece ni de pays. Vague 1 : socle demontre sur volaille et chien.
Vague 2 : porcins, petits ruminants, bovins, lapins, pisciculture (packs + parcours en brouillon `a_valider`).

Sources : D-17 (P-1 a P-12) ; ADR-023 ; `packages/params/ENGINES.md` §9 ; `packages/params/schemas/parcours.schema.json` ;
`docs/contracts/schemas/pack-objet-suivi-taches.schema.json` ; `packages/params/vectors/parcours.json` (110 cas) ;
`docs/contracts/parcours.openapi.json` 0.1.0 (34 operations, `x-transitions`, `x-role-matrix`, `x-sync`) ;
`docs/security/modele-menace-parcours.md` (SEC-PARC-01 a 44, branche feat/P2-parcours-securite) ; contenus des filieres
(`docs/parcours/contenu/*.md`, branches de contenu) ; tests `node --test tests/contract/parcours/*.test.mjs` (30 verts).

## Ecarts au dossier et a l'existant
| # | Ou | Constat | Traitement |
|---|----|---------|-----------|
| E1 | 12 §3 | Aucun type `parcours` ; le dossier ne connait que des objets de pack | Objet de document propre, tables dediees, moteurs partages (ADR-023 points 1 a 3) |
| E2 | 03 §13 `param_status`, phases.md P2.1 | `brouillon, en_revue, teste, publie, retire` (teste = automatique) | Statuts de D-17 pour les parcours seulement ; packs inchanges (Q-PARC-SEC-01) |
| E3 | 03 §13 `role` | Aucun role expert ; `platform_admin` herite de tout (C-01) | Attestations d'expert (`expert_attestations`), jamais heritees |
| E4 | 03 §3 `tasks` | Une ligne par occurrence (RRULE) : ~26 M lignes/an avec les parcours | Occurrences calculees, realisations par lot et par jour (`parcours_task_logs`) |
| E5 | 03 §2, code | `housing_units`, `weighings`, `animal_movements`, `litters` absents du code | Vague 1 : attributs et journal ; vague 2 : dependance P2.3 (bassin, scission, portees) |
| E6 | 03 §13 `species`, `global.core` | Pas de poisson ; maladies bovins, lapins, poissons absentes ; categories manquantes (agneau, chevreau, broutard, boeuf) ; `vermifugation` limitee a chien et volaille | Vocabulaire de pack etendu (MP-PARC-06, MP-PARC-10) |
| E7 | 12 §10, 10 | Pisciculture prevue en V3 ; phases.md P2.2 liste 4 filieres | 5 filieres en vague 2 (D-17 P-7) |
| E8 | 12 §2 (Structures en V2), phases.md P3.4 | Studio ouvert aux Structures en V2 | Ouvert des maintenant pour les parcours (D-17 P-6), sous attestation et quatre yeux |
| E9 | 03 §10 `ref_projection_defaults` | Projection par filiere (P2.5) recouvre le budget de parcours | Budget de parcours par lot ; le simulateur P2.5 pourra lire les parcours |
| E10 | `global.core` | `notifiable` verrouille au global alors qu'il depend du pays (loi CM 2001/006) | Politique `bornee values [true]` (Q-PARC-12) |
| E11 | 03 | Aucune entite « situation de depart » | `farm_baselines` + formulaire `farm_baseline` des packs |
| E12 | `apps/api/src/sync` | Sans proprietaire nomme | Exception de perimetre pour backend-elevage (Q-PARC-11) |

Constats de securite sur l'existant (modele de menaces) : **C-01** (eleve) `platform_admin` compte comme
`referent_sanitaire` (`studio.service.ts` ~l. 511, `common/auth.ts` ~l. 160) ; **C-02** (eleve) un admin de Structure
publie seul un pack org si `review_required` est faux, et RG-PAR-05 ne couvre que les protocoles obligatoires ; **C-03**
(moyen) role non reverifie pour l'auteur (`patch`, `submit`) ; **C-04** (moyen) journal d'edition sans empreinte ni diff,
approbation sans empreinte ; **C-05** (moyen) `scope_ref` absent du contenu signe, mobile qui ne compare pas
`pack`/`version` signes au manifeste ; **C-06** (moyen) roles de plateforme attribues en base sans trace ; **C-07** (faible)
cle publique en confiance au premier usage (residu R-04).

## Modele de donnees (a ecrire par DI-PARC-01, migration reversible, numero libre a la fusion, A-02)
Synchronisees (champs de §0.1 de 03, `farm_id`, triggers `sync_version`) :
- `parcours_enrollments` (id, farm_id, subject_type, subject_id, version_id, org_version_id, stamp, start_date, start_day,
  status, closed_on, close_reason, parent_enrollment_id, upgrade_offer jsonb, first_realisation_at) — index (farm_id,
  sync_version), (subject_type, subject_id) partiel `deleted_at IS NULL`, (farm_id, status) partiel, (version_id).
- `parcours_adjustments` (id, farm_id, enrollment_id, type, payload jsonb, at, received_at, actor_id, device_id, outcome,
  reason, version_hash) — ajout seul (trigger refusant UPDATE/DELETE hors purge), index (enrollment_id, at), (farm_id,
  sync_version).
- `parcours_task_logs` (id = UUID v5 de (enrollment_id, log_date), farm_id, enrollment_id, log_date, entries jsonb
  `{id d'entree: entree}`) — UNIQUE (enrollment_id, log_date), index (farm_id, sync_version) ; a la synchro : union des
  entrees par id, jamais de remplacement ; id de ligne recalcule et verifie par le serveur (422 PARC-ID-LIGNE) ; contrat
  `x-task-log` (B4).
- `farm_baselines` (id, farm_id, speculation, production_type, attributes jsonb, period_months, param_version) — index
  (farm_id, speculation) partiel, (farm_id, sync_version).
Serveur : `parcours` (id, code, level, organisation_id, speculation, subject_type, mode, title, derived_from jsonb ;
UNIQUE (level, coalesce(organisation_id), code)), `parcours_versions` (content, content_hash, signature, attestation
jsonb, status, suspended, author_id, editors uuid[], published_*, archived_at ; UNIQUE (parcours_id, version) ; une seule
`publie` par parcours ; **trigger d'immuabilite hors brouillon**, SEC-PARC-13), `parcours_transitions`,
`parcours_reviews`, `expert_attestations` (index (user_id, status)), `parcours_impact_snapshots` et
`parcours_execution_stats` (index (organisation_id, period, speculation)). `reminders.source_type` admet
`parcours_task`. Volumetrie : <= 5 M lignes/an de `parcours_task_logs`, ~100 000 inscriptions/an, ~0,3 M ajustements/an ;
lectures de rapport et d'agregats par instantanes (p95 < 300 ms).

## Revue independante des contrats (v2, 2026-12-10) : ce que les implementeurs doivent reprendre
Contrat `parcours.openapi.json` 0.2.0, vecteurs `parcours.json` version 2 (CHANGELOG des vecteurs, 7 lignes du 2026-12-10),
ENGINES.md §9.3, §9.4, §9.6, §9.6 bis, §9.8. Commits de `feat/P2-parcours-contrats-v2`, dans l'ordre : B4, B1, B2/B3/7/8/9/12,
B5/1/2, 3/4/5/10/11, 6/16, 13/14/15.
| Agent | A reprendre |
|-------|-------------|
| moteurs-parametrage (MP-PARC-01, 02) | entrees avec `id`, choix de l'entree **valide** au plus grand `at` puis plus grand `id` (B4) ; `taskLogId` UUID v5 (Dart : paquet `uuid` deja present) ; resserrement sur criticite effective et parametres (B1) ; `revert` = inverse a sa position, refus identiques (B2) ; `window_events` et regle « fenetre close jamais rouverte », date figee a la premiere fenetre close (B3) ; tri avec departage explicite, jamais `List.sort` suppose stable (B5) ; `businessDate`, `firstRealisationAt`, `remapEntries` ; `late_limit_days` des etapes ; `mandatory_diseases` ; report borne, antidatage ; `taskReminders(..., closed_on)` sans `trop_tard` ni escalade de tache personnelle |
| donnees-interop (DI-PARC-01) | `parcours_task_logs.id` = UUID v5 verifie (422 `PARC-ID-LIGNE`), `entries` par id d'entree, fusion par union jamais par remplacement ; `parcours_enrollments.switched_at` ; table `expert_attestations` (11 tables nouvelles) |
| backend-elevage (BE-PARC-01) | `POST task-entries` idempotent sur l'id (409 `PARC-ENTREE-CONFLIT`) ; `window_snapshot` recalcule a la reception, `received_at` journalise ; `utc_offset_minutes` du pays passe aux moteurs ; `first_realisation_at` derive des entrees |
| backend-economie-reseau, web | cellules masquees sans aucune valeur, publiees >= 5 fermes ; montants en `Money` ; `difficulte` au catalogue |
| Demandes WEB-PARC-02 (contrat 0.2.0, 38 operations) | MP-PARC-04 : `ExpertAttestationView` avec noms (sans justificatif), `revoke-preview` et `effects` du retrait, `POST /v1/admin/accounts/search` (terme dans le corps, jamais dans l URL ; platform_admin, 10 resultats, telephone masque, audit), `resolution` (OverlayResolution) des surcharges calculee a la lecture ; BE-PARC-01 et BB-PARC-01 : libelles resolus `x-labels`, aucun libelle sur une cellule masquee ; BB-PARC-01 : `GET`/`PUT /v1/organisations/{orgId}/parcours-messaging` (quotas P-12, budget et cout imputes, ecriture dans le brouillon du pack org, 422 `PARC-QUOTA-PLAFOND`) ; **F6** : chaque valeur agregee porte `contributors` (ou `on_time_contributors`) = fermes distinctes qui la fournissent ; sous 5, valeur et libelle nuls meme si `farms` >= 5 (mediane des seules fermes qui ont ajuste, indicateur connu de peu de fermes) ; DI-PARC-02 calcule ces comptes dans les instantanes |
| D-17 P-14 (date de demarrage) | MP-PARC-01, 02 : `start_events` (evenements dates, `start_origin`), application par occurrence avec les evenements de fenetre, `start_frozen`, `previewStartDate`, `healthProtocol(..., closed_steps)` ; BE-PARC-01 : `POST .../start-date-preview`, rappels sanitaires sans les etapes `start_frozen` ; ME-PARC-02 : annoncer les taches qui se fermeraient avant de valider un deplacement |
| D-17 P-13 (tous) | moteurs : champ `rattrapable` (vecteurs P-13) ; BE-PARC-01 : `budget_preview` aux prix moyens du pays (`price_basis`), `validator_display` nul sans accord, photo de preuve (`x-media` : 300 Ko, retour du reseau, 2 ans, purge) ; MP-PARC-06 (branche feat/P2-parcours-MP06) : formulaire `form` `applies_to: farm_baseline` de `filiere.volaille` = les 5 questions de M09 (morts sur 100 `integer` 0..100 relie a `mortalite_cumulee` ; poids de vente kg `decimal` 0,5..6 ; age de vente j `integer` 21..120 ; gain par sujet `money` ; bandes par an `integer` 1..12 ; « Je ne sais pas » = champ absent), le contrat ne porte plus aucune espece (`x-baseline` generique) ; objet `parcours_prices` dans `pays.CM` (prix moyens du pays du parcours poulet de chair, `docs/contracts/schemas/pack-objet-prix-parcours.schema.json`) a la publication du parcours, sinon la marge affiche « prix moyens par defaut » ; ME-PARC-01/02 : libelles `x-display` (« En retard » / « Pas faite »), marge laterale 16 dp ; WEB-PARC-01 : termes du dossier dans la console ; **WEB-PARC-03 (nouvelle, apres le pilote)** : appliquer les couleurs AA de la console au studio des packs existant (`apps/web/src/studio/**`) |

## Taches par agent
« Dep. » = a finir avant de commencer (ou de fusionner, quand precise). Perimetres disjoints indiques entre parentheses.

### Vague 1 — socle, demontre sur volaille et chien
| ID | Agent | Tache (chemins possedes) | Exigences | Dep. | Preuve attendue |
|----|-------|--------------------------|-----------|------|-----------------|
| A-PARC-01 | architecte | Contrats : ADR-023, schemas, ENGINES §9, vecteurs + CHANGELOG, OpenAPI 0.1.0, tests, ce lot, questions | D-17 | — | FAIT : `node --test tests/contract/parcours/*.test.mjs` 30 verts |
| UX-PARC-01 | ux-fidelite | Maquettes : console (liste, editeur par section, revue, diff, historique, simulation, attestations, vue Structure) et mobile (choix du parcours, plan du lot, realisation, ajustements, situation de depart, apport) (`docs/design/parcours-*.dc.html`) | P-11 | — | maquettes relues par le PO |
| MP-PARC-01 | moteurs-parametrage | Moteur TS `apps/api/src/params/engine/parcours.ts` + `parcours.spec.ts` lisant `vectors/parcours.json` | RG-PAR-02, P-10 | A-PARC-01 | jest vert, 100 % des branches |
| MP-PARC-02 | moteurs-parametrage | Moteur Dart `apps/mobile/lib/core/params/parcours_engine.dart` + `test/engines/parcours_test.dart` (memes vecteurs) ; test croise | RG-PAR-02, SEC-PARC-28, 38, 41 | MP-PARC-01 | `flutter test` vert, mesure Dart AOT (§9.15) |
| MP-PARC-03 | moteurs-parametrage | Validation studio `apps/api/src/studio/parcours/parcours-validation.ts` (§9.14 : pile, sources, valeur sanitaire sourcee, rage, antimicrobiens, politiques, limites, cles interdites) | SEC-PARC-19, 20, 22, 26, 36 | MP-PARC-01 | specs aux bornes n et n+1 |
| MP-PARC-04 | moteurs-parametrage | API studio et attestations selon le contrat (`apps/api/src/studio/parcours/**`, `apps/api/src/studio/experts/**`) : CRUD, derivation, duplication, transitions, empreinte, quatre yeux, effacement des marques par l'expert, audit_log + diff, enveloppe signee (scope_ref, attestation), 404 entre Structures, debit ; e2e pilote par `x-role-matrix` | SEC-PARC-01 a 14, 16, 18, 21, 23, 24, 44 | DI-PARC-01, MP-PARC-03 | e2e table (chaque route x chaque acteur) vert |
| MP-PARC-05 | moteurs-parametrage | Corrections de l'existant (`apps/api/src/studio/*.ts`) : C-01 (expert = attestation, pas `hasPlatformRole`), C-02 (pack org touchant un traitement : referent requis), C-03, C-04 (empreinte et diff), 404 entre Structures (Q-PARC-SEC-12), contenu signe avec `scope_ref` (C-05 cote serveur) | SEC-PARC-05, 07, 12, 16, 18 | DI-PARC-01 | specs et e2e de non-regression |
| MP-PARC-06 | moteurs-parametrage | Correctifs des packs existants : `global.core` (politique `notifiable` `bornee [true]`, `coccidiose`, `vermifugation` elargie, objet `task_tracking_policy` global), `pays.CM` (Gumboro, Marek, gales, psittacose declarables ; politique de suivi pays : quotas P-12), `filiere.volaille` et `filiere.canin` (kpi `poids_moyen_g`, formulaires `farm_baseline`, seuils par age) ; litteral `param_version` de `resolution.json` (accord donne, ligne au CHANGELOG) ; copies mobiles | E6, E10, P-8, P-12 | MP-PARC-01 | `packs-schema.test.mjs`, jest `src/params` + `src/studio`, flutter test |
| MP-PARC-07 | moteurs-parametrage | Parcours de demonstration en brouillon `a_valider` convertis des contenus volaille et canin (`packages/params/parcours/*.json`, importes au demarrage en brouillon avec provenance, jamais publies automatiquement) : poulet de chair, pondeuse, chiot 0-12 mois, reproduction canine (jalons) | P-5, P-9 | MP-PARC-03 | validation studio sans erreur hors `a_valider` |
| DI-PARC-01 | donnees-interop | Migration reversible et entites (`apps/api/src/database/migrations/<n>-Parcours.ts`, `apps/api/src/database/entities/parcours.ts`) selon « Modele de donnees » ; triggers d'immuabilite et d'ajout seul | SEC-PARC-13, 29 | A-PARC-01 | up/down/up sur copie du seed ; EXPLAIN des requetes de pull et de rapport |
| DI-PARC-02 | donnees-interop | Instantanes nocturnes `apps/api/src/analytics/parcours-impact/**` (apport et execution, classes d'observance, consentement lu au calcul, k >= 5, suppression complementaire) | P-8, P-10, SEC-PARC-31, 32 | DI-PARC-01, MP-PARC-01 | tests 4 fermes masque, 5 dont 1 sans consentement masque, difference de requetes non deductible |
| BE-PARC-01 | backend-elevage | Ferme : catalogue, manifeste, documents, inscriptions, ajustements (rejeu a la reception, version suivie), realisations, taches, rapports, situation de depart, apport ferme (`apps/api/src/livestock/parcours/**`) ; synchro des 4 entites (`apps/api/src/sync`, exception Q-PARC-11) | P-2, P-3, P-8, P-10, P-11.3, SEC-PARC-06, 27, 29, 30, 38 a 41 | DI-PARC-01, MP-PARC-01 | e2e nominal + autorisation refusee + validation par route ; synchro hors ligne puis rejeu |
| BE-PARC-02 | backend-elevage | Rappels de taches (`reminders.source_type = parcours_task`, fenetre glissante 7 j) et rappels sanitaires des parcours (`healthProtocol` + moteur §2) (`apps/api/src/health/**`) ; blocage des ventes pendant le delai d'attente et apres alerte `blocks` confirmee (`apps/api/src/biosecurity/**`) ; registre des traitements (`apps/api/src/users/data-registry.ts`) | P-10, RG-VEN-02, SEC-PARC-30 | BE-PARC-01 | e2e : rappel J-1, escalade critique, vente bloquee |
| BB-PARC-01 | backend-economie-reseau | Vues Structure : apport agrege et ajustements des membres (`apps/api/src/organisations/parcours-*.ts`), lecture des instantanes, consentement, `farmer_scope` des agents, jamais de texte libre | SEC-PARC-31 a 34, 43 | DI-PARC-02 | e2e k-anonymat et IDOR |
| IN-PARC-01 | integrations | Ordonnanceur : quotas par Structure et par ferme, plafond de relances, heures calmes du fuseau du pays, consentements de canal, cout impute a la Structure, escalade vers membres consentants (`apps/api/src/notifications/notifications.scheduler.ts`) | P-12, SEC-PARC-42 | BE-PARC-02 | e2e : 50 SMS/jour plafonnes a 2, ferme sans `messages_sms` : aucun SMS |
| MS-PARC-01 | mobile-socle | `apps/mobile/lib/core/parcours/**` : tables locales, synchro des 4 entites, manifeste et enveloppes signees (signature, code/version/scope_ref, attestation, refus d'une marque `a_valider`), versions epinglees par les lots ouverts | SEC-PARC-18, 24, 28, 29 | MP-PARC-02, BE-PARC-01 | tests Dart avec vecteurs signes (falsifies rejetes) ; 50 cycles mode avion sans perte |
| ME-PARC-01 | mobile-ecrans | Choix du parcours a l'ouverture d'un lot (catalogue, ancre cible), plan du lot (phase, taches du jour et en retard, statuts, soins, alertes, ecarts), realisation (mesure, lien, preuve), report et annulation avec motif (`apps/mobile/lib/features/parcours/**`, `test/widgets/parcours/**`) | P-2, P-10, SEC-PARC-38 | UX-PARC-01, MS-PARC-01 | widgets + captures dorees ; bouton Annuler absent sur une critique |
| ME-PARC-02 | mobile-ecrans | Ajustements (parametres, fenetres, taches personnelles, rappels, date de demarrage figee), journal « ajuste par la ferme », situation de depart, apport (`apps/mobile/lib/features/parcours/**`) | P-3, P-8, P-11.3 | ME-PARC-01 | widgets : saisie hors bornes refusee avec message |
| WEB-PARC-01 | web-frontend | Console studio des parcours (`apps/web/src/studio/parcours/**`) : liste, editeur de chaque section (ajout, suppression, reordonnancement, duplication de parcours et de phase), sources, badges « a valider », revue, transitions, diff, historique, simulation, derivation et verrous de Structure | P-4 a P-6, P-11.1, SEC-PARC-19, 24 | UX-PARC-01, MP-PARC-04 | Vitest, axe-core, captures |
| WEB-PARC-02 | web-frontend | Attestations d'expert (`apps/web/src/admin/experts/**`) et vues Structure : apport agrege, ajustements des membres (`apps/web/src/org/parcours/**`) | SEC-PARC-07, 34, 43 | MP-PARC-04, BB-PARC-01 | Vitest ; cellule masquee sans nom dans le DOM |
| SEC-PARC-R1 | securite-conformite | Mise a jour du modele de menaces sur ce contrat ; revue des e2e negatifs ; textes de consentement (marges agregees) et registre avec BB | SEC-PARC-01 a 44 | MP-PARC-04, BE-PARC-01 | aucun constat critique ou eleve ouvert |
| QA-PARC-01 | qa-automatisation | Scenarios e2e (`tests/e2e/parcours/**`) : ouverture d'un lot volaille, taches et statuts sur 45 jours simules, ajustement hors ligne puis verrou, rapport, agregat Structure ; parite TS/Dart dans le lanceur `/parite` | P-9 | BE-PARC-01, MS-PARC-01 | rapport scenario -> resultat -> preuve, 3 executions |
| OPS-PARC-01 | devops-sre | Alertes : volume de rappels (80 % de 1 M/an), SMS des Structures, taille des `parcours_task_logs` (`infra/**`) | Q-PARC-06 | BE-PARC-02 | promtool |
| REL-PARC | relecteur | Revue independante de chaque branche | DoD 7 | toutes | aucun point bloquant |

### Vague 2 — les 5 filieres (packs + parcours en brouillon `a_valider`, sources publiques citees)
| ID | Agent | Tache | Dep. |
|----|-------|-------|------|
| MP-PARC-10 | moteurs-parametrage | `global.core` : especes `poisson` (Q-PARC-03), categories manquantes, maladies et intrants des contenus (porcins, ruminants, bovins, lapins, poissons) | vague 1 fusionnee |
| MP-PARC-11 a 15 | moteurs-parametrage | `filiere.porcin`, `filiere.petits_ruminants`, `filiere.bovin`, `filiere.lapin`, `filiere.pisciculture` 1.0.0 (`speculations`, `entities`, formulaires dont `farm_baseline`, indicateurs, types de production) + parcours brouillons : naisseur-engraisseur en bandes et engraissement (porcins, jalons saillie/mise bas, alerte PPA `blocks`) ; ruminants ; embouche (ancre cible) et naisseur saisonnier + cycle par veau (bovins) ; cycle de lapine (inscriptions qui se chevauchent) et bande d'engraissement (lapins) ; tilapia en etang et clarias en bac (preparation `lead_days`, degres-jours, indicateurs provisoires) | MP-PARC-10 |
| BE-PARC-10 | backend-elevage | Dependances P2.3 : `housing_units` (bassin), mouvements (scission, fusion, recoltes partielles), portees et adoptions ; inscription enfant a la scission | lot P2.3 |
| QA-PARC-10 | qa-automatisation | Un scenario e2e par filiere sur la pile | MP-PARC-11 a 15 |
Publication d'un parcours de vague 2 : apres validation par un expert nomme (Q-PARC-08) ; pisciculture apres `housing_units`
(Q-PARC-04).

## Graphe de dependances
A-PARC-01 -> (UX-PARC-01, MP-PARC-01, DI-PARC-01 en parallele) -> MP-PARC-02, MP-PARC-03, MP-PARC-06, MP-PARC-05 ->
MP-PARC-04, MP-PARC-07, BE-PARC-01, DI-PARC-02 -> BE-PARC-02, BB-PARC-01, MS-PARC-01 -> IN-PARC-01, ME-PARC-01,
WEB-PARC-01, WEB-PARC-02 -> ME-PARC-02, OPS-PARC-01, SEC-PARC-R1 -> QA-PARC-01 -> vague 2.
**Bloquants avant le premier parcours publie (meme en preproduction)** : toutes les exigences SEC-PARC de priorite B,
MP-PARC-05 (C-01, C-02), DI-PARC-01 (triggers), MS-PARC-01 (verification des enveloppes).

## Criteres d'acceptation (vague 1)
- [ ] Un lot de poulets ouvert hors ligne sur « Poulet de chair 45 j » affiche ses taches datees, fenetres et statuts ;
      les memes cles et statuts sont calcules par le serveur (vecteurs verts en TS et en Dart).
- [ ] Un ajustement hors bornes est refuse a l'ecran, par le moteur Dart et par le serveur ; tout ajustement est
      journalise, reversible et marque « ajuste par la ferme » dans le rapport.
- [ ] Un parcours ne se publie qu'apres validation par un expert atteste qui n'a rien edite ; aucune marque `a_valider`
      ne sort vers une ferme ; une Structure ne voit ni ne modifie le travail d'une autre (404).
- [ ] Rapport d'execution et apport visibles par la ferme ; agregats Structure masques sous 5 fermes consentantes.
- [ ] Aucune espece ni aucun pays dans le code (revue).
