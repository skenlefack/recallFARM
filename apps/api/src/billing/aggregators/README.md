# Agregateurs de paiement configurables (ADR-017, B-01 a B-08)

Stockage et cycle de vie des agregateurs de paiement ecrits dans l'administration. Contrat :
`docs/contracts/paiement-agregateurs.openapi.json` (fusion dans `apps/api/openapi.json` : tache A-02).

## Contenu
| Fichier | Role |
|---|---|
| `database/migrations/1761500000021-PaymentAggregators.ts` | 7 tables, index, declencheurs d'immuabilite, colonnes et index de `payments` (reversible, `down` sans perte) |
| `database/entities/payment-aggregator.ts` | entites des 7 tables |
| `aggregator.service.ts` | cycle des versions, quatre yeux, integrite, suspension, journal |
| `aggregator.workflows.ts` | machines a etats (version, agregateur) executees par le moteur de workflows (`params/engine/workflows.ts`) |
| `aggregator.controller.ts` | routes `/v1/admin/payment-aggregators/**` (liste, fiche, versions, submit, approve, reject, activate, suspend, resume, journal) |
| `aggregator.types.ts` | ports (`PAYMENT_INTEGRITY`, `DESCRIPTOR_VALIDATOR`, `PAYMENT_TEMPLATES`), JSON canonique, empreinte, charge utile d'integrite |
| `aggregator.defaults.ts` | validateur I-06, coffre S-01 (`loadPaymentBox`), liste et lecture des modeles |
| `aggregator.vault.ts` | seul endroit qui dechiffre les secrets (valeurs en memoire, jamais dans une vue ni une erreur) |
| `aggregator.registry.ts` | **B-02** registre fichier UNION base : generation (cache 2 s), reconstruction a chaud, versions gardees, agregateur indisponible |
| `connector.builder.ts` | descripteur d'une version -> connecteur : references resolues une fois (R1, R9 a l'execution), garde de sortie (S-02) |
| `payment-routing.logic.ts` | **B-04** regles pures du choix de route (pays puis tout pays, priorite, poids sale par HMAC, limites) |
| `payment-routing.service.ts` | decision pour un NOUVEAU paiement, plafond journalier sous verrou, arret global, table de routage (GET/PUT/halt/resume) |
| `payment-breaker.ts` | disjoncteur (Redis `KvService`, sinon par instance), echec rapide, essai demi-ouvert |
| `payment-routing.controller.ts` | `/v1/admin/payment-routing` (table, arret global) |
| `routed-payment.provider.ts` | fournisseur du mode `connector` : chaque operation va au connecteur ET a la version du paiement |

## Regles
- Une version est immuable des la soumission (declencheur `rf_payment_version_guard`) ; le graphe d'etats du declencheur est celui du moteur
  (test `aggregator.spec.ts`). Approbation : ni l'auteur, ni un editeur, ni l'auteur d'un secret de la version (RG-PAR-04), controle par le moteur
  (garde `subject.independent`) ET par le declencheur.
- Le mode appartient a la version. L'empreinte (`sha256`) = SHA-256 du contenu canonique ; `integrity` = HMAC de l'identite de la ligne
  (id de l agregateur, numero) et du contenu, forme `descriptorIntegrityPayload` de S-01, cle `integrity_kid`, verifie a l'activation.
- Chaque ecriture est dans UNE transaction avec sa ligne `audit_log` (entity `payment_aggregator`, diff sans descripteur ni secret) ; celles qui
  changent l'execution (activation, suspension, reprise) incrementent `payment_config_state.generation`.
- Droits : lecture `platform_admin` ou `ops` ; ecriture `platform_admin`.

## Liaisons (vague 2)
- `PAYMENT_INTEGRITY` = le `SecretBox` de S-01 quand `PAYMENT_SECRETS_KEYRING_FILE` est lisible ; sinon `NoKeyringIntegrity` (refuse : soumission et
  activation repondent 422 `PAY-AGG-KEYRING`, agregateurs de la base indisponibles). `PAYMENT_SECRET_BOX` (S-04, `secrets.box.ts`) porte la meme instance et est charge une seule fois.
- `DESCRIPTOR_VALIDATOR` = `AggregatorDescriptorValidator` (I-06, R1 a R9) ; contexte : modele de l'agregateur, secrets deja stockes (R6, R3), version
  a activer (`forbidEnv`). Sans modele (agregateur cree vide) aucune reference n'est admise (R9).
- Tests admin (**I-07**, branches par R-01 M1) : `GET|POST /v1/admin/payment-aggregators/{code}/tests` (`AggregatorTestService` + `AdminTestRunner` des
  integrations). `connexion` et `solde` : platform_admin et ops ; `paiement_plafonne` (vrai argent) : platform_admin seul, version approuvee ou active, par
  `BillingService.testCheckout` (paiement `purpose = test`, sans droits, version nommee, hors table de routage, ne nourrit pas le disjoncteur). 5 tests par
  minute et par administrateur. Ils ecrivent `payment_aggregator_tests` (ajout seul, sans `id` ni `created_at`) avec `sha256 = versionFingerprint(contenu)`
  (meme fonction que `submit`) : c'est ce qui permet d'activer un agregateur sans aucun INSERT manuel (`test/payment-aggregator-tests.e2e-spec.ts`).
  Un test `paiement_plafonne` lance depuis une suite de tests n'est accepte que si le `fetch` du registre est remplace (faux agregateur) : jamais un hote reel.
- Disjoncteur : le verrou de l'essai demi-ouvert est POSSEDE (valeur unique, relache par comparaison-suppression, `KvService.delIfEquals`) ; un essai
  trop lent ne libere jamais l'essai suivant.
- Plafond journalier : `CAP_STATUSES` compte aussi `remboursement_en_cours` et `rembourse` (collecte brute, Q-PAY-35).
- Alertes D-01 : `rf_payment_redirect_refused_total{connector}` (R7, `PAY-REDIRECT-HOST`) et `rf_payment_refusals_total{cause="disjoncteur"}`.
- Routes de secrets (**S-04**) : `payment_aggregator_secrets` ; `PaymentSecretVault.open` lit une ligne ; chaque ecriture qui change l'execution
  incremente `payment_config_state.generation` ET doit appeler `PaymentRegistry.invalidate()` apres commit (ou attendre 2 s).
- Fournisseur (**integrations**) : voir `docs/plan/requests.md` (interface `connectorFor`, `initiate(payment, ctx)`).

## Execution d'un paiement (D4, D5, D6)
1. `PaymentRoutingService.decide` AVANT l'insertion : arret global, route (pays puis tout pays), agregateur suspendu ou indisponible, moyen non decrit,
   montant hors `limits` (PAY-LIMIT), disjoncteur ouvert. Refus = 422 `PAY-SUSPENDED` / `PAY-LIMIT`, **aucune ligne, aucun appel** : PAY-OPEN ne retient jamais le payeur.
2. Insertion avec `connector`, `connector_version`, `country`. Sous `pg_advisory_xact_lock(1, hashtext('limit:<connecteur>:<jour de day_tz>'))`
   (espace 1 d'ADR-013), le plafond journalier (`daily_payin_minor`, statuts initie, en_attente, a_verifier, confirme) : au-dela le paiement passe
   `echoue` (`error_code = limit`, ou `suspended` si l'etat a change) dans la meme transaction.
3. Une seule tentative, delai `min(timeout_ms, initiate_budget_s)`. La classe de l'issue (`accepte`, `refus_sur`, `indisponible`, `inconnu`, ecrite
   dans `raw.outcome`) nourrit le disjoncteur ; ouvert, il fait echouer vite **sans envoyer ailleurs** (Q-PAY-18, aucun repli automatique).
4. Statut, remboursement, rappel : toujours le connecteur et la version de `payments` ; une version retiree reste chargee tant qu'un paiement ouvert
   la cite, sinon elle est chargee a la demande.
5. Rappel : `raw.events[].body` ne garde que `webhook.keep_fields` (rien sans liste). `purpose = test` : confirme, aucun droit. Une signature verifiee par
   une version qui n'est PAS l'active (approuvee pour un test, retiree) ne vaut que pour le paiement lance avec cette version (`payments.connector_version`,
   m-9) ; sinon 401.
6. Remboursement manuel (`POST /v1/admin/payments/{id}/manual-refund`) : `confirme -> rembourse` par le moteur (`payment.workflows.ts`), idempotent par
   `external_ref`. X4 : `payment.status.min_interval_s` pris atomiquement (UPDATE conditionnel) -> 429 `PAY-STATUS-TOO-SOON`.

## Routes de secrets (S-04, securite-conformite)
`secrets.{rules,box,service,controller}.ts` : `PUT {code}/secrets/{name}` (ecriture seule, generation rattachee au brouillon, la personne
rejoint `editors`), `POST {code}/secrets/import-env` (variables declarees par le modele seulement, R6 : le brouillon passe a `${secret:}`),
`GET {code}/secrets` (etat sans valeur), `GET /admin/payment-secrets/keyring`. Le coffre S-01 est charge au demarrage (`PAYMENT_SECRET_BOX`)
et lie a `PAYMENT_INTEGRITY`. Audit `secret_defini` / `secret_importe` `{nom, generation, kid}`. Menaces et tests :
`docs/security/modele-menace-paiement.md` (section « Vague 2 »).

## Retour arriere de la migration
`down` recopie `connector_version` et `country` dans `payments.raw`, supprime colonnes et index, puis DEPLACE les 7 tables dans le schema
`rf_backup_payment` (aucun secret perdu) ; le `up` suivant les reprend. Le harnais e2e (`test/db-harness.ts`) ne connait que `rf_backup` : voir
`docs/plan/requests.md`.

**Bases de dev anterieures a d2ace22 (m-1).** `payment_aggregator_tests.request_id` (cle d'idempotence des essais) a ete ajoute APRES coup dans la 021
(4964c99, fusionne par d2ace22). Le `up` l'ajoute maintenant de facon idempotente (`ADD COLUMN IF NOT EXISTS` + `CREATE UNIQUE INDEX IF NOT EXISTS
payment_aggregator_tests_request_id_key`, meme nom que la contrainte en ligne : jamais deux index), ce qui couvre une copie de `rf_backup_payment` laissee
par l'ancien `down` (e2e `payment-aggregators-migration`, up/down/up). Mais une base de dev qui a joue l'ancienne 021 et ne l'a jamais annulee ne la rejoue
pas : `GET|POST /tests` y echouent (colonne absente). **Recreer les bases de dev anterieures a d2ace22** (`make clean && make up && make seed`), ou
`npm run migration:revert` jusqu'a la 020 puis `npm run migration:run`. Toute base partagee (recette) qui aurait joue la 021 avant d2ace22 est
dans le meme cas : a verifier par l'exploitation (`SELECT 1 FROM information_schema.columns WHERE table_name = 'payment_aggregator_tests' AND column_name = 'request_id'`).

## Notes
- L'etat `abandonnee` du workflow de version n'existe que parce que le moteur exige un etat final : aucune transition n'y mene.
- Decision de revue `renvoye` (contrat) ; l'action de journal est `renvoi` (enum du journal du contrat).
- Refus d'activation : `PAY-AGG-KEYRING` (cle absente ou inutilisable) ou `PAY-AGG-INTEGRITY` (HMAC altere).
- Droits de `rf_app` (app-role.ts) : pas de DELETE sur versions et secrets, pas d'UPDATE de `kid`/`envelope` (rewrap sous le proprietaire),
  `payment_aggregator_tests` en ajout seul (INSERT sans `id` ni `created_at`).
- Remplissage de `payments` : sur une grosse base, creer les deux index a la main avec CONCURRENTLY (comme pour la 011).

## Fermeture par defaut (contre-revue de la couture)
- **Premier chargement en echec** : le registre est FERME (arret global, aucun connecteur charge) et tout code que la base detient est connu (requete
  minimale ; si elle echoue aussi, tout connecteur de paiement du fichier compte comme connu). Le fichier ne verifie alors aucun rappel, ne sert aucun
  statut et ne route rien pour un homonyme. Une ligne qui leve une exception rend CET agregateur indisponible (`rechargement_echoue`) sans geler le reste
  (arret global et routes compris).
- **Version obligatoire** : `AGGREGATOR_SOURCE.client(code, version)` ne rend JAMAIS la version courante par defaut. Un paiement sans version pour un code
  connu en base n'est servi par aucun client (statut : refus definitif, le paiement passe `a_verifier` au premier sondage). Une version enregistree
  designe toujours un agregateur de la base : le fichier ne repond jamais pour elle (statut, remboursement, liste).
- **Demarrage sans route** (RB-13) : l'API demarre, journal d'erreur, jauge `rf_payment_without_route` (alerte `PaymentWithoutRoute`), `warnings` de la
  table ; le checkout repond 422. Seule une incoherence reelle refuse le demarrage (`routing.payment` vers un connecteur inconnu du fichier et de la base).
- **Page de paiement** (`redirect_url`, jeton dans la query) : conservee scellee avec `PAYMENT_SECRET_BOX` (AAD = identifiant du paiement), servie au seul
  createur, au rejeu, tant que le paiement est ouvert, purgee a la sortie des statuts ouverts ; l'initiation n'est jamais relancee ; jamais journalisee.

## Contrat 0.6.3 (A-02, round 2 de la correction R-01)
- **Routage** : `GET|PUT /admin/payment-routing` rendent `file_routing[]`, `countries[]` (pack le plus recent, libelles du pack) et `warnings[]` structures
  (`aucune_route` seul quand `source = aucune`, `moyen_non_couvert`, `route_fichier_masquee`, `agregateur_inutilisable`). La couverture du PREMIER tableau ignore les
  routes du fichier masquees par un code de la base ; `accept_uncovered` = cles `PAYS:moyen`. Journal : `GET /admin/payment-routing/journal`.
- **Liste** : lignes `source: fichier` (lecture seule, 404 sur la fiche et les actions) pour les connecteurs du fichier non masques ; `masks_file_connector` sur la ligne
  admin qui en masque un. Creation : `PAY-AGG-CODE` `details.reason` = `base` | `fichier` ; `mask_file_connector: true` masque le connecteur du fichier des la creation.
- **Essais** (`/tests`) : idempotents par `id` (colonne `request_id`, le role applicatif ne fournit pas `id` ; deux requetes simultanees : le perdant recoit le rejeu, m-6 ; essai paye : la ligne `payments` (id = id de l'essai) est la reservation, engagee AVANT l'appel,
  le perdant ou une relance avant l'ecriture du rapport recoit 409 `PAY-AGG-TEST-IN-PROGRESS`, jamais un second appel ni un rapport reconstruit et enregistre. Le 409 n'est
  pas permanent : si le processus tombe pendant l'appel, le sondeur de statut (`PaymentOpsService.pollPending`, statuts `initie` et `en_attente`) reprend le paiement de
  test et le fait sortir de `initie` (issue de l'agregateur, ou `a_verifier` apres le nombre maximal de tentatives) ; passe `TEST_REPORT_GRACE_MS` (5 min, bien au-dela du
  budget d'initiation de 25 s), une relance sans rapport stocke recoit le rapport RELU du paiement (`raw.outcome`, `raw.error_code` ; latence 0), rendu et jamais enregistre),
  409 `PAY-AGG-ID`, 429 `PAY-AGG-TEST-RATE` + `Retry-After`,
  `PAY-AGG-TEST-KIND` `reason: redirection` (carte), `PAY-SUSPENDED` pour le test paye, ligne de journal `test`.
- **Notifications** (`admin_notifications`, migration 1761500000022) : une ligne par autre `platform_admin`/`ops` actif, dans la transaction du changement et de son audit
  (`replace`, `halt`, `resume`, `suspend`, `resume`, `activate`), jamais pour un no-op (table identique, suspension deja faite : ni ligne ni compteur, m-3), jamais pour un compte
  `suspendu` ou `cloture` (m-2) ; `rf_payment_admin_changes_total{action}` apres la validation ; purge a 90 jours
  (`PaymentsScheduler`, verrou ADR-013) ; `GET /admin/notifications`, `POST /admin/notifications/read`.
- **Remboursement** : `PAY-REFUND-REF-USED` (index `payments_manual_refund_ref_uq`, migration 021) ; ordre des controles epingle (404, conflit/rejeu, statut, reference, date) ;
  effet sur l'abonnement dans la transaction du passage a `rembourse` (manuel ET automatique) : `droits_retires_jusqu_au`, `retour_gratuit`, `droits_gardes`, `a_verifier`,
  `sans_objet` ; `keep_subscription` enregistre a la premiere demande, `PAY-REFUND-KEEP-CHANGED` si un booleen different est fourni ensuite.
- **Capacites client** : `X-RF-Client-Capabilities` (`payer_fields`, `redirect`) filtre `GET /plans` (`Vary`) et refuse le checkout (422 `PAY-CLIENT-CAPABILITY`).
- Le rafraichissement periodique du registre (jauges) ne tourne qu'en mode connecteur : sinon une reconstruction de 5 requetes tombait au milieu d'une requete de synchro.
