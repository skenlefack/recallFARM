# CHANGELOG de l'API RecallFarm

## Non publie — P2-parcours, BE-PARC-01 (branche feat/P2-parcours-BE01)
## Non publie — P2-parcours, DI-PARC-01 (branche feat/P2-parcours-DI01)

### Ajoute (base de donnees)
- Migration `1761500000034-Parcours` (reversible : le down deplace les tables dans `rf_backup_parcours`, il refuse si ce schema existe) et entites
  `entities/parcours.ts` : 11 tables du lot Parcours, triggers d'immuabilite des versions (SEC-PARC-13), journaux en ajout seul (SEC-PARC-29),
  CHECK k >= 5 sur les agregats, entrees de `parcours_task_logs` immuables par id (B4), dates serveur forcees.
- Effacement (EF-CON-04) : `rf_erase_parcours_farm` / `rf_purge_parcours_farm`, etat terminal seulement (ferme supprimee ET compte clos) ;
  `executeDeletion` efface les textes libres des parcours ; le seed ferme (au lieu de supprimer) une ferme de test qui a un journal.
- Role applicatif : pas de DELETE sur `parcours_adjustments`, `parcours_transitions`, `parcours_reviews`, `parcours_task_logs`.
- Tests : `test/parcours-migration.e2e-spec.ts` (45) ; listes de migrations des tests existants completees.

## Non publie — P2-parcours, MP-PARC-05 (branche feat/P2-parcours-MP05)

### Ajoute
- **API ferme des parcours** (contrat parcours.openapi.json 0.2.x, D-17, ADR-023) : catalogue (marge indicative, libelles resolus),
  manifeste signe (+ utc_offset_minutes, Q-PARC-19), documents signes, inscriptions (idempotentes, ancre cible), cloture, bascule de
  version proposee, journal d ajustements juge a la reception (received_at stocke et rejoue, verrous de Structure en vigueur, refus
  gardes), taches et realisations x-task-log (UUID v5, union, window_snapshot serveur), rapports lot et ferme, situation de depart
  (formulaire farm_baseline), apport ferme. Module livestock/parcours (README).
- **Revue BE-PARC-01** : moteur a jour (received_at et max_backdate_days rejoues, casts retires), jugement en memoire (push de 40
  entrees 16,2 s -> 1,1 s ; 10 realisations REST 8,3 s -> 5,4 s), verrou par inscription, farm_id obligatoire en synchro, pas de
  revision perimee pour les parcours, `start-date-preview` (P-14), `kpi_finals` et apport `now`, bascule imposee serveur, signature
  `signPack` (x-signature), manifeste ferme (`utc_offset_minutes`, `timezone`), jalons refuses temporairement.
- **Synchro** (exception Q-PARC-11) : parcours_enrollments, parcours_adjustments, parcours_task_logs, farm_baselines en push et pull.
- Tests : livestock/parcours/parcours-rules.spec.ts, test/parcours-farm.e2e-spec.ts.
## Non publie — P2-parcours, MP-PARC-05 (branche feat/P2-parcours-MP05)
### Corrige (studio des packs, modele de menace Parcours C-01 a C-05)
- **C-01** (SEC-PARC-07) : une approbation ne compte comme celle d'un referent sanitaire (RG-PAR-05) qu'avec le role `referent_sanitaire`
  detenu explicitement (jamais par `platform_admin`) ET une attestation d'expert `active`, non expiree, verifiee par une autre personne, de
  portee plateforme ou de la Structure du pack (`expert_attestations`). La ligne `referent_review` garde l'attestation et l'empreinte
  approuvee ; les lignes anterieures sans attestation ne comptent plus. Un retrait d'attestation apres l'approbation n'efface pas la preuve.
- **C-02** (SEC-PARC-12) : un pack `org` qui ajoute, modifie ou retire un contenu sanitaire (protocole, maladie ou acte, produit
  medicamenteux, delai d'attente, antimicrobien...) exige un referent atteste, meme sans `review_required` ; `force_entities` ne leve pas
  cette erreur (422 RG-PAR-05).
- **C-03** (SEC-PARC-05) : `PATCH` et soumission reverifient role et portee pour l'auteur aussi.
- **Q-PARC-SEC-12** (SEC-PARC-02) : toute route du studio sur le pack `org` d'une autre Structure repond 404, identique a une ressource
  inexistante, avant tout autre controle et sans rien ecrire (au lieu de 403).
- **C-04** (SEC-PARC-16) : chaque action du studio (creation, edition, soumission, relecture, publication, retour arriere) ecrit une ligne
  `audit_log` (`entity = param_pack_version` : roles a l'instant, Structure, empreintes ; diff RFC 6902 borne a 64 Kio pour une edition) ;
  la ligne `edit` de `param_publications` garde les deux empreintes.
- **C-05** (SEC-PARC-18, cote serveur) : `scope_ref` pose par le serveur dans le contenu des brouillons et signe a la publication.
- Tests : `src/studio/studio-guards.spec.ts`, `src/studio/studio.service.spec.ts`, `test/studio-securite-parcours.e2e-spec.ts` ; alignes :
  `test/studio-security.e2e-spec.ts` (403 -> 404 entre Structures), `test/sec-droits.e2e-spec.ts` et `test/params-upgrade.e2e-spec.ts`
  (referent avec attestation active).
### Corrige (revue de securite de MP-PARC-05)
- **E-1, E-2** : une approbation de referent ne vaut que pour le tour en cours (apres la derniere soumission, edition ou refus),
  pour l'empreinte exacte du contenu publie, et si son auteur ne l'a pas refusee ensuite.
- **E-3** (Q-PARC-SEC-04) : `referent_sanitaire` n'ouvre le studio hors d'une Structure qu'avec une attestation de portee plateforme ;
  expert de Structure = adhesion active + attestation de portee organisation (expert de A : 404 sur B, 403 sur `pays.CM`).
- **M-1** : contenu sanitaire d'un pack org en liste fermee inversee (`NON_HEALTH_KINDS` : unit, currency, payment_method, plan,
  plan_price, trial, entitlement_policy) ; `kpi` (seuil de mortalite), workflows, messages, regles d'alerte, `i18n`... exigent le referent.
- **M-2, F-4** : retour arriere org vers une version sanitaire, ou qui modifie ou retire le contenu sanitaire servi, refuse (422 RG-PAR-05)
  sans referent atteste a la meme empreinte.
- **F-5** : `GET /studio/packs` ne liste a un expert de Structure que les packs de sa Structure (les packs de base aux administrateurs).
- **M-3** : `NEVER_INHERITED` (`referent_sanitaire`, `expert_elevage`) dans `hasPlatformRole` et le garde `@PlatformRoles`
  (`src/common/auth.ts`, exception de perimetre accordee) ; spec `src/common/auth.spec.ts`.
- e2e : les 4 preuves de concept de la revue et le retour arriere dans `test/studio-securite-parcours.e2e-spec.ts` (17 cas).
## Non publie — P2 Parcours, MP-PARC-01 (branche feat/P2-parcours-MP01)

### Ajoute
- **Moteur des parcours d'elevage** `src/params/engine/parcours.ts` (ENGINES.md §9, D-17 P-1 a P-13, ADR-023, contrats v2 :
  B1 a B5, points 1 a 16, etat `retire`) : fonctions pures sans espece ni pays, jumelles du moteur Dart (RG-PAR-02).
  Tests : `parcours.spec.ts` (tous les groupes de `vectors/parcours.json` v2), `parcours.branches.spec.ts` (100 % des
  branches), `test/parcours/differential.test.mjs` (moteur = oracle de l'architecte sur 3 x 2 000 documents mutes).
  `loadVectors` accepte `parcours`. Documentation : `src/params/README.md`.
### Corrige (revue de MP-PARC-01)
- Generation defensive : une serie illisible d'un etat ajuste forge (pas hors 1..365, bornes non entieres) ne boucle
  plus et ne produit aucune occurrence ; une valeur de jour ajustee non entiere reprend le defaut du parametre ; les
  series sont bornees au parcours sans changer les cles (rang dans la serie entiere).
- Tests ajoutes : rappel coupe sur une tache critique (refus du journal et rappel `app` garde a la generation), retrait
  apres deux realisations (la seconde est ecartee). `remapEntries` documente le sort des entrees orphelines.
### Modifie (spec corrigee, main 3df98c6c)
- Date de demarrage figee sur la fenetre EFFECTIVE de chaque occurrence (B1 : generation elle-meme, jalons et taches
  personnelles retirees compris) ; instant d'effet `max(at, received_at)` et refus `antidate` (A6) ; ordre ecrit de
  `adjusted.tasks` (A1) ; `quantity: null` = absent (A2) ; limite controlee au retour d'un retrait (A5) ; surcharge sans
  desserrement temporel d'un element protege (S6) ; lecture defensive de l'etat ajuste et de la politique de suivi
  (cle absente = moment ignore, `grave: null`) ; `remapEntries` rend `orphan_entries`. Nouveau test
  `parcours.corpus.spec.ts` : les 600 cas de `vectors/parcours-corpus.json` rejoues contre `result`.
### Modifie (D-17 P-14, main 80385f08)
- Date de demarrage modifiable tant qu'aucune realisation : les deplacements sont des evenements dates
  (`max(at, received_at)`, `start_events`, `start_origin`) appliques dans l'ordre avec les changements de fenetre, seulement
  aux occurrences dont la fenetre effective n'etait pas close ; les occurrences closes gardent echeance et fenetre
  (`start_frozen`). Nouveau `previewStartDate` (occurrences qui se fermeraient) ; `healthProtocol(doc, diseases,
  closed_steps)` ecarte les etapes closes (`close`).
### Modifie (revue J1 et complements, spec feat/P2-parcours-contrats-v2 489aa98d a d86ab81f)
- Un jalon est un evenement date (`at` obligatoire, refus `type`, `antidate`, `date_future`, `milestone_events`) applique
  seulement aux occurrences ouvertes a sa date d'effet ; decalage calcule avec le jour 0 de l'occurrence et ses seuls
  jalons appliques ; boucle d'evenements par tache a trois types (date de demarrage, jalon, fenetre a rang egal).
  `firstRealisationAt` = min(at, received_at) ; `previewStartDate` accepte le candidat `{ revert: id }` ; corpus de 601 cas.
### Modifie (`day_param_offset`, main 7c0a03f0)
- Jour d'une tache ou d'une etape sanitaire = valeur d'un parametre ajustable + `day_param_offset` (une etape porte soit
  `offset_days`, soit `day_param` + ecart) ; codes `step_day_param_invalid` et `task_day_param_invalid` etendu ; la
  surcharge ne modifie pas l'ecart d'un element protege ; `healthProtocol(doc, diseases, closed_steps, values)`.

## Non publie — P1.4 vague 4, BE-16 (branche feat/P1.4-v4-BE16-release-phone)

### Ajoute
- **`accounts:release-phone`** (D-15 Q-SEC05-01, auth-mot-de-passe `x-operations['accounts:release-phone']`, prealable a `SIGNUP_CUTOVER_AT`) :
  `src/users/release-phone.ts`, `src/scripts/release-phone.ts`, scripts npm `accounts:release-phone` et `accounts:release-phone:prod`. Essai a blanc par
  defaut ; `--execute` exige `--operator` et `--ticket` ; seul un compte du site a numero non prouve est libere (`libere:<id>`), codes du numero supprimes,
  audit sans numero, e-mail `auth_phone_released` apres le COMMIT. Tests : `release-phone.spec.ts` (35), `test/release-phone.e2e-spec.ts` (3, commande lancee pour de vrai).
### Corrige (revue relecteur de BE-16)
- **MAJEUR-1** : apres le COMMIT, compteurs Redis de code du numero libere remis a zero (`resetOtpCounters`, liste fermee verifiee contre
  `auth.service.ts`), meme sans e-mail ; e2e : 10 `otp/request` (429) et verrou, liberation, puis `otp/request` 200 et `otp/verify` 200.
- **MINEUR-1** : e-mail seulement a une adresse prouvee (`adresse_non_prouvee` sinon). **MINEUR-6** : contexte applicatif demarre seulement
  pour l'e-mail ; messages d'echec distincts (compteurs / messagerie) avec ce qui reste a faire. **MINEUR-5** : `accounts:password-link
  --attest-phone` refuse un `users.phone` hors E.164 (`libere:`, `supprime:`).
- Gabarit e-mail `auth_phone_released` (fr, en) dans `users/auth-emails.ts` et dans `x-emails` du contrat (« a ajouter avec le code »), egalite verifiee par la spec.
## Non publie — P1.4 vague 4, correctif E-21 (branche fix/P1.4-v4-E21-sms-consent)

### Corrige
- **E-21** (ELEVE, SEC-02, decision PO Q-D14-04, `rappels-email.spec.json` `scheduler.consent_filter`, partie consentement seulement) :
  l'ordonnanceur des rappels (`notifications.scheduler.ts`) n'envoie plus de SMS sans le consentement du proprietaire de la ferme. La requete
  de selection lit, pour chaque rappel, le DERNIER consentement du compte proprietaire (`REMINDER_CONSENT_SQL` : par `created_at DESC, granted ASC,
  id DESC`, accorde et non retire, sans filtre de ferme ni d'organisation ; index `consents_user_idx`, aucune requete par rappel). Canaux gardes
  par `externalChannelsAllowed` : `app` toujours ; `sms` (et `email`) avec `messages_sms` ; `whatsapp` avec `messages_sms` ET `messages_whatsapp`
  (EM-07). Sans accord (aucune ligne ou dernier choix = refus) : notification dans l'application seulement, aucun SMS, aucune ligne
  `outbound_messages` de canal externe (ni `plafonne`), plafond et quota non consultes. Retrait : effet a la passe suivante.
- Un pas du plan deja journalise en `whatsapp` ne repart plus en `sms` (et inversement) quand le canal du groupe change entre deux passes
  (retrait du consentement WhatsApp, changement de plan) : un seul message par (rappel, pas du plan).
- Tests : `notifications.consent.spec.ts` (unitaires), `test/reminders-consent.e2e-spec.ts` (pile reelle). Preparations mises a jour (consentement
  `messages_sms` ajoute, assertions inchangees) : `notifications.deadline.spec.ts`, `notifications.tick.spec.ts`, `test/messaging-unproven.e2e-spec.ts`.

## Non publie — P1.4 vague 3, corrections de la revue globale, couloir B (branche feat/P1.4-v3-elevage-users)

### Corrige
- **MAJ-3** (BE-12) : les avis de compte `trial_notice` et `read_only_notice` gardent `recipient_user_id` a 90 jours (numero et corps effaces) :
  leur idempotence (`account-notices.service.ts`) lit ce lien ; avant, l'avis de lecture seule repartait tous les 90 jours. Requete dediee
  `ACCOUNT_NOTICE_ANON_SQL` sur le meme predicat que l'index partiel `outbound_email_retention_idx` (plan verifie), qui ne retraite pas une ligne deja effacee.
- **M-4 securite** (BE-MDP-04bis) : SMS `auth_password_changed` plafonne a 3 par compte et par 24 h (`PASSWORD_CHANGED_SMS_CAP`, `KvService.hit`) ;
  au-dela aucun SMS, compteur `rf_auth_notice_capped_total{template}`, le changement de mot de passe et l'e-mail d'avis ne changent pas.
- **BE-MDP-04ter-bis** (auth-mot-de-passe 0.4.2, F-3) : le SMS `auth_password_changed` part a tout compte qui n'est pas un compte du site
  (`!isSiteAccount`), donc aussi a un compte du site dont le numero a ete prouve depuis ; l'audit `email_proven_by_reset` reste limite a `hors_site`.
- **M-3 securite** : registre public des traitements (`GET /v1/data-registry`, `users/data-registry.ts`) : T-01 cite l'adresse e-mail, le mot de
  passe hache et Postmark (Etats-Unis) ; T-07 « evenements pseudonymises » ; nouveaux T-13 (empreintes d'essai, 24 mois apres suppression), T-14
  (journal des e-mails : 90 jours, avis de preavis 12 mois, lien des avis de compte garde), T-15 (passes de purge : aucune purge automatique, duree
  a fixer), T-16 (demandes d'inscription, 24 heures). Spec : durees liees aux constantes de `retention.service.ts`.
- **C25** (ADR-022) : `accounts:set-email` (`users/set-email.ts`) remet `email_verified_at` a NULL quand l'adresse change (meme requete) ; audit
  `proof_cleared: true`. `users/set-email.ts` ajoute aux ecrivains admis par `email-proof-writers.spec.ts` (il n'ecrit que NULL).
- **Mineur** : `AnalyticsService.ingest` supprime (inutilise) : l'unique implementation est `POST /v1/analytics/events` ; la classe vide reste
  declaree dans `modules.ts` (retrait demande dans requests.md).

## Non publie — P1.4 vague 3, MP-06 global.core 1.4.0 (branche feat/P1.4-v3-moteurs)

### A verifier avant la mise a jour
- Pack `global.core` 1.4.0 importe au demarrage : 1.3.0 passe `retire`, 1.4.0 `publie` et signee. Seul le gabarit SMS `auth_password_changed`
  (fr, en ; auth-mot-de-passe 0.4.0 `x-sms`, SEC-05 C24) s'ajoute : aucun recalcul de rappel (e2e `params-upgrade` « P1.4 MP-06 »).
  En production (encore en 1.2.0), la mise a jour passe directement de 1.2.0 a 1.4.0. Le numero 1.4.0 doit etre libre dans chaque base (DEPLOIEMENT.md §5, point 1).
- Copie embarquee du mobile identique. Fixture `test/fixtures/packs-published/global.core@1.3.0.json` (1.3.0 publiee dans les bases construites depuis int/P1.4-v3, ADR-007).
## Non publie — P1.4 vague 3, DI-02 (branche feat/P1.4-v3-donnees-purge)

- DI-02-bis (contrat 1.4.0, Q-V3-16) : e-mail de preavis vers une adresse non verifiee seulement si le numero est prouve ; le rapport compte a part `email_sans_date_du_preavis`.

- `npm run accounts:purge-decouverte` (script autonome, `database/purge/**`) : ESSAI A BLANC seulement, aucune ecriture (ni passe, ni item, ni audit, ni users).
  Rapport : candidats, exclus par motif (premier motif de la specification) et cumules, perimetre final apres relecture compte par compte sous
  `users FOR UPDATE` + verrou `checkout:user:<compte>`, synchronises / connectes 30 jours, fermes, rappels ouverts, canaux de preavis possibles, `preavis_non_remis`.
  `--execute`, `--restore`, `--notice` refuses avec un message (vague 4). Criteres lus de `docs/contracts/purge-decouverte.criteria.json` 1.3.0 (test unitaire).
- Fonction exportee `activeDuringNotice(db, userId, since)` (X-ACTIVE-DURING-NOTICE, Q-ESSAI-21), seule implementation, pour BE-14.
- Variables : `TRIAL_GO_LIVE_AT` (ou `--go-live-at`), `TRIAL_HASH_PEPPER` (X-TRIAL), `SIGNUP_CUTOVER_AT`. Aucune migration, aucune route, `openapi.json` inchange.

## Non publie — P1.4 vague 3, DI-05 (branche feat/P1.4-v3-donnees-imports)

- Imports en lecture seule (ADR-018) : `POST /imports` (multipart), `/imports/{id}/commit` et `/cancel` appellent `ReadOnlyPolicy` sur l'organisation cible
  (403 PLAN_REQUIRED, `SUB-READ-ONLY`, portee `organisation`). Le drapeau `imports` de `READ_ONLY_COVERAGE` passe a `true`. Aucune route ni migration modifiee.
## Non publie — P1.4 vague 3, MP-05 global.core 1.3.0 (branche feat/P1.4-v3-moteurs)

### A verifier avant la mise a jour
- Pack `global.core` 1.3.0 importe au demarrage (sources du depot) : 1.2.0 (production depuis le 2026-12-08) passe `retire`, 1.3.0 `publie` et signee.
  Seuls quatre gabarits s'ajoutent (`purge_notice_email`, `purge_notice_sms`, fr et en) et la cle i18n `lecture_seule_canal` (fr, en ; refus en lecture
  seule des canaux entrants, BE-05 : le francais est le repli du code) : aucun recalcul de rappel (e2e `params-upgrade` « P1.4 MP-05 »).
  Le numero 1.3.0 doit etre libre dans chaque base (DEPLOIEMENT.md §5, point 1 ; meme verification que Q-ESSAI-MP-03).
- Copie embarquee du mobile (`apps/mobile/assets/packs/global.core.json`) identique : un telephone a jour embarque 1.3.0.

### Retour
- Retour du pack par le studio (retour a 1.2.0, ADR-007), comme pour toute version de pack ; aucune migration. Le comportement de l'import des
  sources d'une image precedente (source 1.2.0 plus basse que la version publiee) n'est pas verifie par cette tache.
- Fixture `test/fixtures/packs-published/global.core@1.2.0.json` : 1.2.0 publiee, immuable (ADR-007).
## Non publie — P1.4 vague 3, BE-05 lecture seule des canaux entrants (branche feat/P1.4-v3-integrations)

### Modifie
- `InboundService` (SMS entrant, menu USSD ; routes generiques `/v1/inbound/*` et connecteurs `/v1/connectors/:name/{sms,ussd}`) passe par
  `ReadOnlyPolicy` sur les droits de la FERME ecrite (ADR-018 M-2, D-11 point 6) : la confirmation par code (« OK code », USSD « Confirmer un rappel »)
  est l'action `rappel_fait` et passe en lecture seule ; la mortalite par USSD est une ecriture ordinaire, refusee des le choix du lot (le nombre n'est
  pas demande, rien n'est ecrit) avec un texte court : cle i18n de pack `lecture_seule_canal`, repli « Lecture seule : payez pour continuer à saisir. »
  tant que le pack ne la porte pas (demande a moteurs-parametrage). Refus journalise (identifiants seulement). Aucun changement avec `TRIAL_ENFORCEMENT=off`.
- `READ_ONLY_COVERAGE` : `inbound: true`, `connectors: true`. Aucune route ni reponse d'API changee (`openapi.json` inchange).
## Non publie — P1.4 vague 3, couloir B (branche feat/P1.4-v3-elevage-users)

### Modifie
- **BE-04bis (EF-CON-01, inscription-essai 0.5.0)** : `POST /v1/me/consents` refuse `channel = web` (422 `VALIDATION_ERROR`, `fields.channel`) ;
  canaux declarables par un client : `app`, `ussd`, `agent` (`CLIENT_CONSENT_CHANNELS`). `web` reste un canal stocke, ecrit seulement par
  `POST /v1/auth/email/verify` ; `ConsentView.channel` le rend toujours. OpenAPI : enum de `ConsentDto.channel` sans `web`.
- **BE-13 (EF-ANA-01, analytique-usage 0.1.0)** : `POST /v1/analytics/events` : (1) compte desinscrit -> 403 `FORBIDDEN`,
  `details.rule = ANALYTICS-OPT-OUT`, controle AVANT toute validation (corps lu brut, validation lancee dans la route) ; (2) lot entier valide :
  nom du catalogue ferme (`EVENT_CATALOGUE`), props par evenement (`EVENT_PROPS` : ensemble ferme, compteur borne, booleen, code `E\d\d`),
  `ts` date-heure, 1 a 200 evenements ; une seule erreur -> 422 `VALIDATION_ERROR` (`fields` : `events[i].name`, `events[i].props.cle`), rien
  d'enregistre ; (3) une seule requete INSERT multi-lignes (avant : une requete par evenement). **`device_id_hash` accepte et ignore : plus jamais
  ecrit** (x-transition). Reponse `AnalyticsAcceptedView`.
- **BE-13** : `PATCH /v1/me` accepte `analytics_opt_out` (booleen ; `null` refuse en 422) ; ecrit `users.analytics_opt_out` et, s'il change, une
  ligne `audit_log` (`entity users`, `action update`, `diff {field: 'analytics_opt_out'}`) dans la meme transaction. En lecture seule, la route
  reste refusee tant que BB-07 n'a pas ajoute le champ a l'exception.

- **BE-MDP-04bis (ADR-022 + amendement SEC-05, auth-mot-de-passe 0.4.x, C24, C26)** :
  - compte du site = `account_origin = 'site' AND phone_verified_at IS NULL` (`common/site-account.ts`, une seule definition TS et SQL ; l'etat de
    l'adresse n'entre plus dans le predicat) ; `email/verify` ecrit `account_origin = 'site'` dans l'INSERT du compte (seul ecrivain) ;
  - `password/forgot` : lien a une adresse verifiee, ou a un compte d'avant `SIGNUP_CUTOVER_AT` **dont le numero est prouve** ; sinon rien, 202 identique ;
  - `password/reset` : la requete du jeton relit cette regle pour un lien `delivery = email` (sinon 422 `AUTH-LINK-INVALID`, rien ecrit) ; dans la
    transaction, `email_verified_at` pose si l'adresse du jeton est celle du compte et que la preuve manquait (jamais par un lien d'exploitation),
    `recordProof(email)` sous `guardedTrial`, audit `{ field: email_verified_at, action: email_proven_by_reset }` pour un compte `hors_site` ;
  - apres le COMMIT (reset ou changement connecte) : SMS `auth_password_changed` (gabarit de pack, MP-06) au numero de tout compte `hors_site`, jamais a
    un compte du site ; gabarit absent : aucun SMS, erreur journalisee sans numero, compteur `rf_auth_notice_failures_total{template}` ;
  - gardes de revue : `email-proof-writers.spec.ts` reconnait une colonne dans la liste d'un `INSERT INTO users (...)` et admet
    `users/auth-password.service.ts` ; nouvelle `users/account-origin-writers.spec.ts` (seul `users/signup.service.ts`).

- **BE-12 (conservation P1.4 ; Q-ESSAI-22 transpose par Q-V3-02, Q-ESSAI-10)** dans la passe nocturne de `RetentionService` :
  - `anonymizeEmailLogs` : `outbound_messages` canal `email` rattaches a un compte, a 90 jours de `queued_at` : `recipient_phone` `'***'` si non nul,
    `body` NULL, `recipient_user_id` NULL ; avis de preavis `purge_notice_email` a 12 mois. Filtre exact de l'index partiel `outbound_email_retention_idx`
    (033, revue A-02) ; les autres canaux gardent 24 mois (`anonymizeOldLogs`) ;
  - `purgeTrialGrants` : `trial_grants` des comptes supprimes depuis plus de 24 mois (index `users_deleted_at_idx` de 033) ;
  - `deleteExpiredSignupRequests(em, id?)` : une seule fonction pour la purge horaire des demandes d'inscription et le rejeu d'une demande echue
    (`signup.service.ts` `replay`) ; borne `expires_at <= now()` dans les deux cas ;
  - spec : aucun code n'ecrit `outbound_emails` (D-14). Durees en constantes nommees (`EMAIL_LOG_RETENTION_DAYS`, `PURGE_NOTICE_EMAIL_RETENTION_MONTHS`,
    `TRIAL_GRANT_RETENTION_MONTHS`).
- **BE-06 (EF-CON-04)** : `executeDeletion(em, req, audit)` devient une fonction exportee de `users/retention.service.ts` (l'appelant tient la
  transaction) et `RetentionService.executeDeletions(requests)` execute un lot (une transaction par compte, fichiers d'export retires apres chaque
  COMMIT, un echec arrete le lot et remonte). `purgeExpiredDeletions` passe par le lot. Comportement inchange (corps identique, `audit-retention.e2e` vert) ;
  prealable a l'execution de la purge des comptes gratuits (vague 4).
- **BE-14 (inscription-essai 0.5.0, x-purge-notice-source)** : `GET /v1/me` rend `purge_notice` (`PurgeNoticeView` : `run_id`, `delete_not_before`) ou
  `null`. Une lecture (`OPEN_PURGE_ITEM_SQL` : `account_purge_items_user_idx` jointe a la passe par cle primaire) : item `a_traiter` / `reporte` d'une
  passe `preavis` / `attente` / `execution`, la plus recente ; null si le compte est actif pendant le preavis (`activeDuringNoticeSql` de DI-02, jamais
  recopiee). `delete_not_before` = jour local (fuseau du pays) de `notice_sent_at` (ou maintenant) + `notice.days_before` (`PURGE_CRITERIA`).
  Independant de `TRIAL_ENFORCEMENT`. OpenAPI : `PurgeNoticeView` et schema de reponse de `GET /v1/me` (`purge_notice` obligatoire, autres champs libres).
### A verifier a la fusion
- `test/recette-mvp.e2e-spec.ts` (EF-ANA-01) attend encore `device_id_hash` enregistre : demande ecrite dans `docs/plan/requests.md` (2026-12-09).
- BE-MDP-04bis part dans la MEME image que la migration 032 (x-data.migration_032.deploy).
- `test/messaging-unproven.e2e-spec.ts` (integrations) fabrique un compte du site par l'ancien predicat : demande dans `docs/plan/requests.md` (2026-12-09).
## Non publie — P1.4 vague 3, abonnement et essai (branche feat/P1.4-v3-economie)

### Ajoute
- BB-05 : l'export OpenAPI fusionne toutes les operations du fragment `inscription-essai` (`get /v1/countries`, `get /v1/legal/texts`,
  `get /v1/subscriptions/current`, `post /v1/me/trial`, `post /v1/me/purge-notice/seen`) et le fragment `analytique-usage` (`post /v1/analytics/events`).
  `openapi.json` : schema `AnalyticsOptOutErrorView` ajoute ; corps `ErrorView` des 401/404/422/429 qui n'en avaient pas ; la vue de
  `GET /v1/subscriptions/current` s'appelle `CurrentSubscriptionV2View` comme le fragment (status `essai|actif|grace|lecture_seule|gratuit`, `plan`
  nullable, `entitlements` -> `EntitlementsView`). Codes et schemas de reponse identiques au fragment pour les 6 operations.
- BB-04 (c) : `POST /v1/me/purge-notice/seen { run_id }` (operation `PurgeNotice_seen` du fragment 0.5.0) : 204 pour tout corps valide, compte du jeton
  seulement, `UPDATE ... WHERE run_id AND user_id AND notice_app_at IS NULL` sur une passe ouverte (`preavis`, `attente`, `execution`) et un item ouvert,
  puis `notice_sent_at` recalcule ; passe inconnue, etrangere ou close : sans effet, meme reponse ; 422 sur un corps invalide ; 30 appels par heure et par
  compte (429) ; permise en lecture seule. Ajoutee a `TRIAL_OPERATIONS` de l'export ; `openapi.json` regenere.
- BB-04 (b) : `PurgeNoticeSender.sendRun` (`billing/purge-notice/`) envoie le preavis de purge d'une passe en phase `preavis` (purge-decouverte 1.3.0) : SMS
  (numero prouve seulement) ET e-mail (regle d'adresse du PO : prouvee, ou non prouvee d'un compte cree avant `SIGNUP_CUTOVER_AT` ; sans rebond recent),
  sans repli, sans filtre du consentement ; `{{date}}` = jour local + `days_before` (JJ/MM/AAAA), `{{link}}` = `PUBLIC_APP_URL/connexion` sans jeton.
  Un envoi au plus par (compte, passe, canal) : item verrouille (FOR UPDATE), horodatage `notice_<canal>_at` ecrit dans la transaction du journal ; reprise
  des seuls canaux sans horodatage ; budgets journaliers passes par l'appelant (SMS en segments). `recomputeNoticeSentAt` (exporte pour DI-02) : plus ancien
  horodatage d'un canal REMIS (`envoye`/`delivre`, ou accuse d'affichage). **Non declenche en vague 3** (aucune route, aucun planificateur).
- BB-04 (a) : avis de compte par e-mail (`x-account-notices` du fragment 0.5.0) : `trial_notice` aux jours locaux `last_day - d`
  (`trial.notices_days_before_end` du pack, a partir de 08:00 locales) et `read_only_notice` une fois par periode de lecture seule ; adresse prouvee,
  valide, sans rebond depuis 30 jours ; idempotent sous `pg_advisory_xact_lock(1, ...)` (ADR-013, espace 1 billing). **Aucun envoi tant que
  `TRIAL_ENFORCEMENT=off`** : metrique `rf_account_notices_total{outcome="would_send"}` (Q-V3-01). Planificateur `account-notices` (toutes les 15 min).
  A l'exploitation : router `trial_notice` et `read_only_notice` vers le flux Postmark des rappels (`email.streams.by_template`, demande ecrite).
- BB-08 : `GET /v1/subscriptions/current` rend `country`, le pays du compte payeur (`users.country` ou `organisations.country`, fragment 0.5.0
  `CurrentSubscriptionV2View.country`) ; absent seulement pour un compte introuvable. `openapi.json` regenere (une propriete optionnelle).

### Corrige
- BB-04-bis (purge-decouverte 1.4.0, Q-V3-16) : l'adresse non verifiee d'un compte d'avant la bascule n'est eligible qu'avec un numero PROUVE
  (`emailEligible` et `EMAIL_ELIGIBLE_SQL`) ; `recomputeNoticeSentAt` ne date le preavis par l'e-mail que si l'adresse etait verifiee a l'envoi
  (`email_verified_at <= queued_at`) : l'e-mail part toujours, mais ne date plus rien sinon.
- F-1 : budget SMS du preavis de purge compte en SEGMENTS partout : l'usage du jour additionne les segments des corps journalises (1 pour un corps efface),
  comme la decrementation de la passe.
- MAJ-4 (revue globale, famine des passes bornees) : le preavis de purge ne selectionne plus que les items ayant un canal ELIGIBLE, non horodate et
  avec du budget (regles de `purge-notice.rules.ts` repliquees en SQL : `SMS_ELIGIBLE_SQL`, `EMAIL_ELIGIBLE_SQL`) ; `app_only` est un decompte a part.
  Les avis de lecture seule filtrent l'adresse utilisable en SQL et avancent par curseur (`account-notices:read-only:cursor`, ordre des id, retour au
  debut apres le dernier) : un compte examine sans avis (droits d'organisation, mode off) ne bloque plus le lot.
- BB-06 (a) : un paiement fait PENDANT l'essai puis rembourse rend l'essai tel qu'il etait (`status essai`, sa fin, `grace_until` NULL, prix efface,
  `started_at` = `trial_grants.granted_at`) ; il ne donne plus `fin d'essai + grace_days` (grace jamais payee). Effet rendu : `droits_retires_jusqu_au`
  (`rights_until` = fin de l'essai) ; journal `droits_retires` avec `grace_after` NULL.

### Modifie
- BB-07-bis : lecture seule, `POST /v1/imports/{id}/cancel` devient une ecriture permise (`ALLOWED_WRITES` et `allowed_writes` du fragment ; retiree de
  `future_allowed` et de `write_inventory.refused`). Exemption conditionnelle unique (`CONDITIONAL_EXEMPTIONS`, `x-read-only-policy.conditional_exemptions`,
  DI-05bis) : le rejeu du commit d'un import deja `importe` passe le garde (statut lu par `WriteTargetResolver` dans la requete de l'organisation, jamais
  le corps) ; tout autre commit reste 403 SUB-READ-ONLY.
- BB-07 : lecture seule, l'exception `PATCH /v1/me` couvre `language`, `name` ET `analytics_opt_out` (desinscription de la mesure d'usage, EF-ANA-01) :
  `read-only.constants.ts` et `x-read-only-policy.allowed_writes` du fragment ; l'entree est retiree de `future_allowed`.
- BB-06 (b) : commentaires de `trial.service.ts` alignes sur `x-trial-start.eligibility` 0.5.0 (cinq conditions numerotees). Aucun changement de comportement.
- BB-06 (c) : `/v1/ingest/` hors politique de lecture seule (amendement d'ADR-018, Q-V3-04) : le drapeau `ingest` sort de `READ_ONLY_COVERAGE` et ne bloque plus
  `TRIAL_ENFORCEMENT=on`. Nouveaux `COVERAGE_ENTRY` (prefixe de chaque canal) et `OUT_OF_POLICY_WITHOUT_ENTRY` ; `read-only.coverage.spec.ts` lie le registre a
  `x-read-only-policy.out_of_policy` (chaque prefixe : un canal OU sans saisie, jamais les deux).
## Non publie — P1.4 vague 3, DI-07 migration 033 (branche feat/P1.4-v3-donnees-migrations)

### A verifier avant la mise a jour
- Migration `1761500000033` (`RetentionIndexes`, BE-12) : `outbound_email_retention_idx ON outbound_messages (queued_at) WHERE channel = 'email' AND recipient_user_id IS NOT NULL`
  (conservation des e-mails a 90 jours) et `users_deleted_at_idx ON users (deleted_at) WHERE deleted_at IS NOT NULL` (empreintes d'essai a 24 mois). Additif, aucune donnee touchee.
  Un index de meme nom, invalide ou de definition differente, arrete la migration en le nommant (comme 029). CREATE INDEX simple (tables de quelques milliers de lignes au deploiement).

### Retour
- Down = `DROP INDEX IF EXISTS` des deux index ; rien a copier. Le code de BE-12 fonctionne sans eux (plus lent), l'ordre du retour est libre.

## Non publie — P1.4 vague 3, DI-06 migration 032 (branche feat/P1.4-v3-donnees-migrations)

### A verifier avant la mise a jour
- Migration `1761500000032` (`UsersAccountOrigin`, ADR-022) : `users.account_origin text NOT NULL DEFAULT 'hors_site'`, CHECK `users_account_origin_chk`, declencheur
  `users_account_origin_immutable` (tout changement de valeur leve `integrity_constraint_violation`). Remplissage a l'up = predicat actuel (numero non prouve ET adresse prouvee -> `site`) :
  aucun compte ne gagne ni ne perd de SMS. Aucun index. **Deployer 032 AVANT le code de BE-MDP-04bis.**

### Retour
- Revenir d'abord au code sans BE-MDP-04bis, puis le down de 032 : il copie les id `site` vers `rf_backup_users.account_origin_site` (date de la copie en commentaire de table),
  retire declencheur, fonction, CHECK et colonne ; il refuse si la copie existe deja. L'up suivant remet `site` aux id de la copie encore presents et aux comptes crees depuis la copie
  qui satisfont le predicat (Q-V3-10), puis supprime la copie.
- Entite `User.account_origin`.

## Non publie — P1.4 vague 3, DI-04 migration 031 (branche feat/P1.4-v3-donnees-migrations)

### A verifier avant la mise a jour
- Migration `1761500000031` (`PurgeNoticeChannels`) : `account_purge_items.notice_sms_at`, `notice_email_at`, `notice_app_at` (timestamptz NULL). Aucune donnee modifiee ;
  `notice_sent_at` et son index inchanges. Aucun index nouveau (lecture par `run_id`/`user_id`, deja indexes par 027).

### Retour
- Le down copie (id, trois horodatages) des seuls items horodates vers `rf_backup_trial.account_purge_items_notice` (rien n'est cree s'il n'y en a aucun), puis supprime les colonnes ;
  il refuse si la copie existe deja. Le up suivant remet les horodatages pour les id encore presents (un horodatage deja ecrit est garde) puis supprime la copie.
- Entite `AccountPurgeItem` : trois colonnes.
## Non publie — P1.4 vague 3, BE-03 (branche feat/P1.4-v3-elevage-sync)

### Ajoute
- `POST /v1/sync/push` rend `held[]` (`SyncHeldEntryView` du fragment `inscription-essai` 0.5.0 : `id`, `entity`, `error` de ReadOnlyErrorView) : changement
  vise sur une ferme en lecture seule, ni applique ni rejete, aucun accuse enregistre ; le meme changement est applique apres paiement. `held` est toujours
  present (vide tant que `TRIAL_ENFORCEMENT=off`) ; les clients anterieurs l'ignorent (mobile MS-03 le lit deja).
- Decision par changement (`src/sync/sync-write-gate.ts`) : droits de la ferme du changement (proprietaire ou organisation), de l'organisation d'une ferme
  nouvelle, sinon du compte ; une seule decision par cible distincte et par action pour tout le lot ; fenetre de rejeu `sync_drain_hours` a l'heure du serveur.
- `rappel_fait` par la synchro : un `health_events` nouveau dont `protocol_step` ferme une etape non faite et non annulee du moteur de rappels (quelle que
  soit sa date, D-15 ; ni stock, ni cout, ni devise : `sync_act_restrictions` du fragment 0.5.4) est applique en
  lecture seule, son rappel est confirme avec `confirmed_via = 'sync'` ; le meme identifiant deja enregistre par `/reminders/{id}/confirm` est acquitte sans effet.
- `READ_ONLY_COVERAGE.sync_push = true` (reste `inbound`, `connectors`, `imports` avant `TRIAL_ENFORCEMENT=on`).

### A verifier avant la mise a jour
- Aucune migration. Avec `TRIAL_ENFORCEMENT=off` (production actuelle) le push ne lit rien de plus.

## Non publie — P1.4-email, DI-EM-03 migration 030 (branche feat/P1.4-email-donnees)

### A verifier avant la mise a jour
- Migration `1761500000030` (`OutboundMessagesEmailRecipient`) : `outbound_messages.recipient_phone` nullable + CHECK `outbound_messages_phone_chk`. Aucune donnee modifiee.
  **Mise en production en deux images : A = 030 seule, puis B = IN-EM-01bis** (qui ecrit NULL pour les e-mails) ; jamais les deux dans la meme image.

### Retour
- **Le down de 030 se lance avec une image qui CONTIENT 030** (l'image d'avant ne la connait pas) : arreter `api` et le planificateur, verifier la derniere migration,
  lancer le revert par le service `migrate` (commande exacte : docs/DEPLOIEMENT.md 6.8), puis demarrer l'image precedente (`TAG=... up -d --no-build`). Le down copie les `id` des
  lignes sans numero vers `rf_backup_outbound.email_phone_filled`, y met `'***'`, remet NOT NULL ; il refuse si la copie existe deja. Le up suivant remet NULL.
- Entite `OutboundMessage.recipient_phone : string | null`.

## Non publie — P1.4-email, DI-EM-01 migration 029 (branche feat/P1.4-email-donnees)

### A verifier avant la mise a jour
- Migration `1761500000029` (`OutboundMessagesEmailIndexes`) : deux index partiels sur `outbound_messages`, aucune donnee modifiee.
  `outbound_recipient_user_idx (recipient_user_id, channel, queued_at) WHERE recipient_user_id IS NOT NULL` (dernier rebond d'un compte) et
  `outbound_alert_channel_idx (alert_event_id, channel) WHERE alert_event_id IS NOT NULL` (idempotence des alertes). L'idempotence des rappels
  `(reminder_id, plan_offset, channel)` a deja `outbound_reminder_idx` (InitSchema) : rien de neuf.
- `CREATE INDEX` simple (pas CONCURRENTLY : impossible dans la transaction de la migration) ; la table compte quelques centaines de lignes en
  production, la construction prend des millisecondes. Apres la creation, un index invalide ou de definition inattendue fait echouer la migration.

### Retour
- Le down supprime les deux index (`DROP INDEX IF EXISTS`), sans toucher aux lignes.

## Non publie — P1.4-email IN-EM-01, accuses e-mail et flux Postmark (branche feat/P1.4-email-integrations)

### Ajoute
- Accuses de reception e-mail : `POST|GET /v1/connectors/{name}/dlr?channel=email`, format `connectors.<nom>.email.dlr` ; statut `rebondi`
  (rebond definitif ou plainte), final, seul statut qui peut suivre `delivre` ; refuse pour les accuses SMS et WhatsApp. `dlr.status` accepte
  une liste de chemins (premiere valeur non vide). `error_code` d'un rebond : valeur lue a `dlr.error`, sinon `rebond`.
- `connectors.<nom>.email.streams` (`default`, `by_template`) et variable `{{stream}}` : le flux du fournisseur suit le code de gabarit du
  message (`EmailMessage.template_code`, transmis par `MessagingService`).
- Modele `infra/providers/modeles/postmark.json` 1.1.0 : webhooks Delivery, Bounce, SpamComplaint ; jeton d'en-tete `X-RecallFarm-Webhook-Token`
  (`${env:POSTMARK_WEBHOOK_TOKEN}`) ; `rappel_email` et `alerte` sur `${env:POSTMARK_REMINDER_STREAM}`, le reste sur `outbound`.

### Q-D14-IN-02 (TRANCHEE)
- `email.bounce_codes` : un refus a l'envoi liste (Postmark `http_422:406`, destinataire desactive) est journalise `rebondi`, pas `echoue`
  (`SendResult.status` peut valoir `rebondi`).

### Revue IN-EM-01 (mineurs)
- `GET /v1/connectors/{name}/dlr?channel=email` repond 404 (accuses e-mail en POST seulement).
- Production : un jeton `inbound_auth` `header` ou `query` (valeur, `previous_value`) de moins de 32 caracteres bloque le demarrage ;
  une cle HMAC plus courte (imposee par le fournisseur) donne seulement un avertissement au demarrage (contre-revue IN-EM-01).
- `inbound_auth.previous_value` (header, query) : seconde valeur acceptee pendant une rotation.
- Accuse sans message correspondant : une ligne de journal (avertissement), reponse inchangee.

### A verifier avant la mise a jour
- Production : AVANT la mise a jour, verifier que les jetons `inbound_auth` `header`/`query` de `providers.json` font 32 caracteres au moins
  (sinon l'API refuse de demarrer : incident ; runbook docs/DEPLOIEMENT.md §8.1.1). Verifie en production le 2026-12-09 : aucun connecteur
  n'y a d'`inbound_auth`.
- Avec le bloc Postmark 1.1.0, l'API refuse de demarrer sans `POSTMARK_WEBHOOK_TOKEN` et `POSTMARK_REMINDER_STREAM` (`connectors.env`) ; creer
  le flux et les webhooks chez Postmark : docs/DEPLOIEMENT.md §8.1.1. Un bloc 1.0.0 continue de marcher (tout sur `outbound`, accuses e-mail 404).
- Aucune migration : `outbound_messages.status` n'a pas de CHECK.
## Non publie — P1.4 vague 2, inscription du site (D-13, branche feat/P1.4-v2-elevage)

### Ajouts
- `POST /v1/auth/register`, `POST /v1/auth/email/verify`, `POST /v1/auth/email/resend` (BE-MDP-07, `users/signup.*`) : inscription par mot de passe et lien
  e-mail, aucun SMS, aucune session. 202 identique que le numero ou l'adresse existent ou non ; 429 SIGNUP-RATE seulement par IP, prefixe ou budget
  d'e-mails (SIG-L08 a L12), silence 202 pour les limites par identifiant (SIG-L01 a L07) ; 422 avant tout compteur. Le compte est cree au clic
  (`phone_verified_at` nul, `email_verified_at` pose), consentements `channel = web`, essai dans la meme transaction (port `TRIAL_STARTER`).
  Purge des demandes a 24 h (`RetentionService.purgeSignupRequests`, toutes les heures).
- `GET /v1/countries` et `GET /v1/legal/texts` (BE-08, `users/public-catalog.controller.ts`, `users/legal-texts.ts`).
- `DELETE /v1/me` accepte `{ password }` (BE-MDP-08a) : obligatoire pour un compte avec mot de passe (403 AUTH-CURRENT-PASSWORD, limite AUTH-L06) ;
  `otp_code` n'est plus obligatoire dans le schema (reste exige pour un compte sans mot de passe).
- `POST /v1/me/consents` accepte `channel = web` (BE-04). `GET /v1/me` rend `email_verified`.
- `POST /v1/auth/otp/verify` demande l'essai (`startTrial`, source `otp_verify`) a la creation d'un compte et a la premiere verification d'un compte
  invite ou importe (BE-02).
- Branchement (feat/P1.4-v2-branchement) : `UsersModule` lie `TRIAL_STARTER` au `TrialService` de BB-01 (`useExisting`) ; otp/verify et email/verify
  ecrivent maintenant le vrai essai (`trial_grants.source` otp_verify / email_verify) et le demarrage en production n'est plus refuse (BE-02).
  Harnais e2e `sec-paiement-boot` : option `loginWithoutTrial` pour les suites qui demarrent l'essai elles-memes.
- `POST /v1/me/trial` (BE-09, Q-SEC01-01, `users/me-trial.*`, operation `Trial_start` du fragment inscription-essai 0.4.0) : `startTrial(user, 'me_trial')`
  en transaction ; 201 essai demarre, 200 essai deja en cours (idempotent), 409 CONFLICT SIGNUP-TRIAL-USED, 422 BUSINESS_RULE TRIAL-UNAVAILABLE
  (`details.reason`), 500 si le poivre manque (journalise), 429 au-dela de 10 appels par heure et par compte (KvService, cle `metrial:<compte>`).
  Reponse `EntitlementsView` avec jeton v2 neuf. Permis en lecture seule. `openapi.json` : operation et schemas fusionnes depuis le fragment.

### Corrige apres la revue globale d'integration de int/P1.4-v2 (9c135d9, branche fix/P1.4-v2-revue-api)
- SIG-L28 (majeur, minimisation loi 2024/017) : les e-mails d'inscription (`auth_email_verify`, `auth_account_exists`) sont journalises dans
  `outbound_messages` avec le marqueur `NO_RECIPIENT_PHONE` (`'-'`) au lieu du numero saisi, jamais prouve ; `purgeSignupRequests` anonymise (`'***'`),
  dans sa transaction et avant de supprimer les demandes echues, toute ligne d'e-mail d'inscription sans compte qui porterait encore leur numero.
- SEC-01 : `POST /v1/auth/register` applique les limites par source (IP, prefixe) AVANT le rejeu par id.
- Alertes : l'escalade critique (niveau >= 2) sans `oncall_default` envoie au proprietaire AVEC son `user_id` : le filtre du numero non prouve d'un
  compte du site (Q-MDP-01bis) s'applique.
- Essai : `startTrial` refuse (`essai_deja_utilise`) un compte qui a deja sa ligne `trial_grants`, avant tout controle d'empreinte (identifiants
  changes depuis un premier essai). Commentaire du poivre manquant : 500 seulement pour `POST /v1/me/trial` (otp/verify et email/verify l'absorbent
  dans `guardedTrial`).

### Retouches apres integration dans int/P1.4-v2 (3297f50)
- C1 : `email/verify` confirmer rend la reservation de l'essai du mot de passe quand le calcul est impossible (429 AUTH-BUSY, erreur du hacheur).
- Securite f-1 : 15 essais du mot de passe au plus par demande d'inscription, tous liens confondus (Redis `sig:pwtotal:<demande>`, 24 h) ; au-dela la demande
  est close (expiree, haché efface) et aucun renvoi ne la rouvre. `KvService.decr` (rend une unite d'un compteur).
- Securite f-2 : e2e S-16 sur `POST /v1/me/trial` (compte du site portant le numero d'un tiers : `phone_hmac` nul).
- Textes de `POST /v1/me/trial` accentues.

### Corrige apres les revues de 386ee98 (R-1/B1, A1 a A4, mineurs ; branche feat/P1.4-v2-branchement)
- R-1/B1 (Q-MDP-01bis, PO 2026-12-08) : le filtre des SMS et WhatsApp vers un numero non prouve ne vise plus que les comptes du SITE (`isSiteAccount`,
  `src/common/site-account.ts`) ; les eleveurs importes ou invites (sans preuve, souvent sans smartphone) recoivent de nouveau leurs rappels et les reponses a leurs SMS.
- A1 : `email/verify` confirmer reserve l'essai du mot de passe AVANT scrypt (`email_attempts < 5`, atomique) : jamais plus de 5 calculs, meme en parallele ; un lien
  neuf (`email/resend`) remet le compteur a zero.
- A2 : `password` null ou vide sur `email/verify` (confirmer), `DELETE /v1/me` et `current_password` de `POST /v1/me/password` : 422, jamais 500 (`@MinLength(1)`, `== null`).
- A3 : la version de chaque case de consentement doit etre celle de son texte (CGU pour `cgu_confidentialite`, confidentialite pour les autres) : sinon 422 (Q-A3-01).
- A4 : le rejeu d'une demande echue efface aussi ses jetons `email_verify`.
- Mineurs : echecs de l'essai classes (poivre, indisponibilite, inattendu) et comptes (`rf_trial_failures_total{op,kind}`), sans casser f-d ; `SIGNUP_CUTOVER_AT`
  posee mais illisible : demarrage refuse en production ; `.env.example` (422 SIGNUP-CLOSED) ; `confirmOtp` lit le compte avec `withDeleted`.
  Port `TrialStarter.recordProof` type `Promise<unknown>` (TrialService le satisfait au typage, verifie par tsc sur les tests).

### Corrige apres la revue securite (E-1, E-2, E-3)
- E-1 : un code OTP ne connecte plus un compte du site (numero non prouve) : `otp/verify` et `confirmOtp` 401 « Code invalide », `otp/request` code leurre.
- E-2 : `MessagingService.send` n'envoie aucun SMS ni WhatsApp (hors `otp_sms`) a un numero non prouve : statut `ignore`, journal sans numero.
- E-3 : textes legaux avec `status` (brouillon/valide), versions distinctes CGU / confidentialite ; en production register refuse (422 SIGNUP-LEGAL-DRAFT) tant qu'un texte est un brouillon.
- f-1 haché factice quand une limite par identifiant est atteinte ; f-2 `retry_after_s` = reste de la fenetre du budget ; f-3 exemption outlook.fr, googlemail.com retire ;
  f-6 demarrage refuse en production sans TRIAL_STARTER ; port `recordProof` (preuve tardive) appele par `otp/verify`.

### BE-MDP-04ter et corrections de revue (relecteur B1, M1 a M6, m1 a m8)
- `POST /v1/auth/password/forgot` (Q-MDP-18) : le lien part si `email_verified_at` est non nul OU si `users.created_at < SIGNUP_CUTOVER_AT` (nouvelle variable, `config.ts`,
  ISO 8601 UTC strict ; absente ou illisible : aucun compte « d'avant »). `POST /v1/auth/register` rend 404 tant que `SIGNUP_CUTOVER_AT` n'est pas posee et passee. Le clic de
  `email/verify` revoque, dans la meme transaction, les liens de reinitialisation du compte qui perd son adresse non prouvee. Variable ajoutee a docker-compose.yml et .env.example.
- B1 : `otp/request` rend un code leurre (aucun SMS) pour un compte du site. M4 : la purge des demandes supprime aussi leurs jetons `email_verify`. M5 : demarrage refuse en production
  sans TRIAL_STARTER pour SignupService ET AuthService. M6 : seule la version en vigueur de chaque texte est acceptee. m1 noms exacts des contraintes, m3 recherche d'une demande en attente
  par `email_norm`, DELETE /me documente 403 et 429.

- Q-SEC01-02 (f-4) : le compte qui perd son adresse non prouvee au clic de `email/verify` recoit un message dans l'application (push `address_removed`), sans donnee de l'autre personne.

### Regles de contrat B2 et M2 (revue, auth-mot-de-passe 0.2.0)
- B2 : `login` ne lit jamais le haché d'une demande d'inscription en attente : 401 identique (haché du compte, sinon haché factice) ; 403 AUTH-EMAIL-UNVERIFIED seulement pour un compte existant sans aucune preuve.
- M2 / A-1 / A-2 : chaque demande a son propre lien, `register` ne revoque plus rien. `POST /v1/auth/email/verify` a une action obligatoire `apercu | confirmer | refuser`
  (`EmailVerifyDto`) : apercu ne consomme pas (`LinkPreviewView`, `phone_masked`), confirmer exige le mot de passe de l'inscription (403 AUTH-SIGNUP-PASSWORD sans consommer,
  `attempts_left`, 5 echecs revoquent le lien), refuser consomme sans creer (`demande_refusee`, demande `expiree`). `resend` renvoie un lien neuf pour chaque demande vivante de
  l'identifiant (3 au plus), les renvois comptant une fois par adresse. Envois toujours hors requete.

### Inscription fermee (Q-WEB-MDP-12)
- `POST /v1/auth/register` : quand l'inscription est fermee (production : textes legaux non valides ou `SIGNUP_CUTOVER_AT` absente ou future), 422 BUSINESS_RULE `SIGNUP-CLOSED`
  (« L'inscription ouvre bientôt. »), meme reponse quel que soit le corps, rendue par une garde AVANT validation, compteurs et hachage (`SignupOpenGuard`). Remplace le 404 et
  `SIGNUP-LEGAL-DRAFT`. Hors production l'inscription est toujours ouverte. `email/verify` et `email/resend` inchanges.
- `GET /v1/countries` porte `signup_open` (meme fonction `isSignupOpen`) ; cache 60 s ; l'ETag change avec lui.

### Preuve tardive et essai sans poivre (M-2, f-d)
- `otp/verify` appelle `recordProof(userId, 'phone', em)` (port TRIAL_STARTER) quand le numero d'un compte existant passe de non prouve a prouve ; `recordProof` et `startTrial` sont appeles
  par `guardedTrial` (SAVEPOINT) : sans poivre ou en cas d'erreur SQL, `email/verify` cree le compte sans essai (`essai_indisponible`) et `otp/verify` connecte, jamais de 500.
- Corrige : l'etat « numero non prouve » etait lu apres sa mutation (`lateProof` lu avant).

### Comportement modifie (voulu)
- `POST /v1/auth/login` connecte un compte dont `email_verified_at` OU `phone_verified_at` est pose (avant : `phone_verified_at` seul) ; une demande
  d'inscription en attente ne connecte jamais : 403 AUTH-EMAIL-UNVERIFIED avec le bon mot de passe, 401 sinon.

### Depend de (a l'integration)
- Migration 028 (DI-03) : `signup_requests.password_hash`, `trial_grants.phone_hmac` et `email_hmac` nullables. Sans elle, register et login echouent en SQL.
- BB-01 : `{ provide: TRIAL_STARTER, useExisting: TrialService }` dans `UsersModule` ; compatible par les types (verifie par `tsc` a la fusion de int/P1.4-v2) mais NON branche ici :
  branche, chaque `otp/verify` des e2e de BB-01 demarre un essai et 17 tests de `entitlements-v2*.e2e-spec.ts` echouent (voir requests.md). Sans fournisseur,
  le compte est cree sans essai (`essai_indisponible`) ; sans poivre, cree ou connecte sans essai, jamais un 500 (f-d).

## Non publie - P1.4 vague 2, economie : droits v2, essai, lecture seule (branche feat/P1.4-v2-economie, BB-01 a BB-03)

### A verifier avant la mise a jour
- Variables : `TRIAL_ENFORCEMENT` (`off` par defaut ; `on` seulement apres la version minimale du mobile, MS-05), `TRIAL_HASH_PEPPER`
  (base64, 32 octets au moins), `TRIAL_HASH_KEY_ID` (defaut `k1`), `TRIAL_HASH_PEPPERS_PREVIOUS` (rotation, `id:base64,...`). Sans poivre, aucun essai n'est
  accorde (`essai_indisponible`, erreur journalisee), la creation de compte n'est jamais bloquee. Les trois `TRIAL_HASH_*` sont a ajouter au compose (OPS-01).
- `trial_grants` : une empreinte n'est ecrite que pour un identifiant PROUVE ; tant que la migration 028 (colonnes nullables) n'est pas la, seul un compte
  dont le numero ET l'adresse sont prouves peut recevoir l'essai (`test/entitlements-v2-028.e2e-spec.ts` echoue jusque-la, voulu).

### Correctifs de revue (securite et relecteur)
- `EntitlementsView.enforcement` (`off` | `on`, obligatoire 0.4.0) dans GET /v1/me, GET /v1/subscriptions/current et le jeton.
- Garde de lecture seule : `PATCH /v1/me` ne passe que pour `language` et `name` (corps controle) ; `POST /v1/alerts/{id}/ack` et `/resolve` passent ; la liste
  du code est celle de `x-read-only-policy.allowed_writes` 0.4.0 et le test de contrat classe chaque ecriture d'openapi.json dans UNE categorie de `write_inventory`.
- CONTOURNEMENT ferme : un `farm_id` du query ou du corps ne choisit plus la ferme dont on emprunte les droits ; la cible n'est resolue que dans le perimetre
  de l'acteur (`AccessService`), sinon le service repond 403/404 (plus de fuite avant le controle d'acces) ; `POST /imports` et `POST /farms` avec `organisation_id`
  (membre seulement) visent l'organisation ; `mating-checks` la ferme du pere. Le formulaire multipart des imports reste a traiter par son service (requests.md).
- `TRIAL_ENFORCEMENT=on` est refuse au demarrage tant que sync/push, USSD/SMS entrants, connecteurs et ingestion ne sont pas branches sur `ReadOnlyPolicy`
  (`read-only.coverage.ts`, a lever par BE-03 et BE-05).
- En production, refus de demarrer sans `TRIAL_HASH_PEPPER` valide (base64 strict, 32 octets, pas une valeur d'exemple) ; `TRIAL_HASH_*` dans le compose et `.env.example` ;
  une ancienne cle ignoree est signalee (identifiant seulement).
- `TrialService.recordProof(userId, 'phone' | 'email', manager)` : preuve tardive, remplit l'empreinte manquante (UNIQUE : rien d'ecrit, essai garde, journal sans donnee personnelle).
- `startTrial` lit le numero, l'adresse et leurs preuves dans la ligne du compte verrouillee (jamais ceux de l'appelant) ; seul un abonnement paye EN COURS bloque l'essai
  (un ancien abonnement fini est converti) ; un essai fini donne `essai_deja_utilise`.
- Grace : repli de 7 jours (erreur journalisee) quand les packs n'ont pas de politique. `GET /v1/plans` n'expose plus Decouverte, meme avec `off` : a deployer avec le web.
- Rejeu accepte dans la fenetre : ligne de journal (portee, fenetre).
- Contre-revue : drapeau `imports` dans `READ_ONLY_COVERAGE` (import multipart non couvert par le garde, refus de `on` au demarrage) ; `recordProof` cherche le doublon sous TOUTES les cles actives ;
  en production, une ancienne cle mal formee de `TRIAL_HASH_PEPPERS_PREVIOUS` refuse le demarrage comme la cle courante.

### Ajouts
- `EntitlementsService` v2 (BB-01, EF-ABO-02, RG-ABO-01) sur le moteur MP-01 : statuts `essai` / `actif` / `grace` / `lecture_seule`, motif, reserve de
  droits (fonctions et quotas par droit, 50 au plus), `account`, `farms` (500 au plus, `farms_truncated`), `allowed_actions`, `trial`, `server_time`.
  Jeton v2 (`v: "2"`, revendication `enforcement`). Plus de `FREE_PLAN_CODE` ni de droit sur une formule retiree (avec `TRIAL_ENFORCEMENT=on`).
  Avec `off` (defaut) : un compte sans droit garde `status: "gratuit"`, la formule et les fonctions de la plus basse formule, jamais lecture seule.
- `TrialService.startTrial(user, source, manager)` (`apps/api/src/billing/trial.service.ts`) : dans la transaction de l'appelant, `trial_grants` en
  `ON CONFLICT DO NOTHING`, issues `essai_demarre` / `essai_deja_utilise` / `essai_indisponible`, sources `email_verify` / `otp_verify` / `me_trial`.
- `ReadOnlyGuard` global apres `AuthGuard` (BB-02, D-11 points 4 et 6) : 403 `PLAN_REQUIRED` / `SUB-READ-ONLY` par ferme, organisation ou compte,
  liste d'exceptions de `x-read-only-policy` 0.4.0, `X-RF-Replay` dans la fenetre `sync_drain_hours` (heure du serveur), `ReadOnlyPolicy.assertWritable(ferme, action)`
  pour les services. Cache des droits 60 s, invalide apres COMMIT au paiement, au remboursement et au debut d'essai.
- `GET /v1/plans` (BB-03) : propriete `trial` (objet `trial` du pack), formules retirees exclues de `plans[]` et `data[]`.

### Modifie
- Le paiement pendant l'essai : la periode payee part de la fin d'essai pour la meme formule, de maintenant pour une autre ; l'essai devient `actif`.
- Le delai de grace d'un abonnement paye vient de `entitlement_policy.grace_days` (plus de `GRACE_DAYS = 7`) ; sans politique : 0.
- Remboursement `retour_gratuit` : meme valeur, sens « lecture seule », `plan_after: null` ; le code n'ecrit plus `decouverte`.
- `Entitlements.plan` peut etre `null` (aucun droit) : `misc.controller.ts` (drapeaux) tient compte du null (une ligne).

## Non publie — P1.4 vague 2, DI-03 migration 028 (branche feat/P1.4-v2-donnees)

### A verifier avant la mise a jour
- Migration `1761500000028` (`SignupPassword`) : ajoute `signup_requests.password_hash` et rend `trial_grants.phone_hmac` / `email_hmac` nullables
  (CHECK au moins une empreinte). Aucune donnee modifiee. Le code de BB-01 (`startTrial`) ecrit des empreintes NULL pour un identifiant non prouve.

### Retour
- Le down de 028 copie les haches des demandes vivantes vers `rf_backup_password.signup_requests_password` et les lignes partielles de `trial_grants` vers
  `rf_backup_trial.trial_grants_partial`, remplace chaque empreinte manquante par une empreinte aleatoire propre a la ligne, puis remet NOT NULL ; il refuse si une
  copie existe deja. **Un down de 028 n'est sur qu'avec le retour du code d'avant BB-01** (sinon `startTrial` inserait NULL et echouerait).
- Le up suivant reprend les valeurs pour les seuls `id` encore presents.

## Non publie — P1.4 SEC-01, normalisations d'identite (branche feat/P1.4-securite)

### Comportement modifie (voulu, revue SEC-01 M2)
- `common/security/signup-identity.ts` `normaliseEmail` renvoie desormais `null` pour toute adresse qui ne passe pas `isEmailAddress`
  (`common/text.ts`, regle ASCII de `users.email`) : une adresse accentuee (`élise@exemple.cm`), un domaine IDN non converti, la pleine
  chasse, `a..b@`, une partie locale de plus de 64 caracteres sont refuses. Avant, `normaliseEmail` gardait `élise@exemple.cm`, que
  `parseIdentifier`, le profil et l'envoi refusaient ensuite. Le controle precede la mise en minuscules (le signe kelvin U+212A n'est plus
  replie en « k »). `parseIdentifier` (connexion par mot de passe) refusait deja ces adresses : aucun changement visible pour lui.
- `trialEmailKey` inchange : appeler `normaliseEmail` d'abord et refuser si `null` ; ses replis NFKC et IDN restent en defense en profondeur.

### Retire (revue SEC-01 M1)
- `maskEmail` de `signup-identity.ts` (jamais utilise) : les journaux utilisent `common/text.ts` `maskEmail`. `E164` est importe de `common/text.ts`.

## Non publie — P1.4 inscription et essai, DI-01 (branche feat/P1.4-donnees)

### A verifier avant la mise a jour
- Migration `1761500000026` : elle s'arrete (message avec identifiants seulement, rien modifie) si deux comptes actifs partagent la meme
  adresse e-mail a la casse pres. Lancer avant le deploiement la requete `EMAIL_DUPLICATES_SQL` (`apps/api/src/database/email-duplicates.ts`) ;
  resolution par le support avec l'accord du proprietaire du produit.

### Ajouts
- `1761500000026` : `users.email_verified_at`, index unique `users_email_lower_uq` (`lower(email)`, comptes actifs), `subscriptions.trial_code`
  (+ CHECK pour `status = 'essai'`), index partiel `subscriptions_trial_expires_idx`.
- `1761500000027` : tables serveur `trial_grants` (empreintes HMAC + `hash_key_id`), `signup_requests`, `outbound_emails`,
  `account_purge_runs`, `account_purge_items` ; entites `entities/signup-trial.ts`.
- Retour (down) sans perte : colonnes et tables sont copiees ou deplacees vers le schema `rf_backup_trial`, reprises par le up suivant.

### Corrige apres la revue independante (DI-01)
- Alignement sur `main` : ordre 022, 023, 024, 025 (`PasswordAuth`, deja en production, Q-MDP-08) ; test de l'ordre de PRODUCTION (025 puis 023 et 024).
- Preuve d'adresse : `rf_backup_trial.users_email_verified` garde aussi l'adresse ; le up ne rend `email_verified_at` que si `lower(email)` est inchange ;
  declencheur `users_email_proof_reset` (BEFORE UPDATE OF email) qui remet la preuve a NULL, retire par le down.
- `outbound_emails.body` nullable, jamais de secret (README, ADR-018) ; CHECK sur `outbound_emails.status` et `lang`, `account_purge_items.reason`
  (motifs de `purge-decouverte.criteria.json`) et empreintes `trial_grants` (hex 64).
- `LOCK TABLE users` avant le controle des doublons ; down 026 et 027 refusent de remplacer une copie non reprise ; up 027 refuse si `public.<table>` existe ;
  down 027 supprime les demandes d'inscription expirees avant la mise de cote ; le harnais de test efface `rf_backup_trial`.

### Renumerotation (DA-P14-01, A-02 point 10)
- `TrialAccountColumns` passe de 023 a **026** et `SignupTrialTables` de 024 a **027** : ordre `...022, 025, 026, 027`. Motif : 025 est deja en production et TypeORM
  n'est pas cense executer une migration dont l'horodatage est plus ancien que la derniere executee (A-02 point 10) ; ainsi l'ordre d'execution est identique en
  production et sur une base neuve. Aucune ligne SQL modifiee.
- **Bases ayant deja execute 023 ou 024** (dev, recette, conteneurs de test) : controle `SELECT name FROM typeorm_migrations WHERE name ~ '176150000002[34]$'` ; si une ligne sort :
  (1) `npm run migration:revert` AVEC L'ANCIEN CODE jusqu'a defaire 023 (le nouveau code ne sait pas defaire 023 et 024) ;
  (2) `DROP TABLE rf_backup_trial.trial_grants, rf_backup_trial.signup_requests, rf_backup_trial.outbound_emails, rf_backup_trial.account_purge_runs, rf_backup_trial.account_purge_items;`
  (donnees d'essai jetables hors production : ces copies portent les CHECK de l'ancienne 024, sans `inconnu` ni `restaure`, et le up 027 les refuse) en GARDANT
  `rf_backup_trial.users_email_verified` et `rf_backup_trial.subscriptions_trial_code` ; (3) `npm run migration:run` avec le nouveau code. Ou recreer la base.
  Si le revert a ete fait avec la premiere version de 023 (8793fa9), `rf_backup_trial.users_email_verified` n'a pas de colonne `email` : 026 refuse avant tout
  changement (« sans colonne email (code du 5/12) : la supprimer ... ») ; `DROP TABLE rf_backup_trial.users_email_verified;` (preuve d'adresse de dev jetable), puis relancer.
  026 refuse aussi, avec les identifiants, un abonnement `essai` sans `trial_code` (copie perdue).
  Test : « recovery of a base that ran the OLD 024 ».
  Les textes ci-dessous ecrits « 023 » et « 024 » avant ce changement designent maintenant 026 et 027.

### Q-ESSAI-23 (DA-P14-02)
- `account_purge_items.reason` accepte `restaure` (motifs de `purge-decouverte.criteria.json` 1.1.0) : un compte restaure par le plan de retour passe
  `exclu` / `restaure`, jamais `a_traiter` avec motif ; le CHECK `account_purge_items_exclu_reason_chk` est inchange. Le up 027 refuse une copie reprise dont le
  CHECK des motifs ne contient pas `restaure`.

### Dernier passage (DI-01), suite
- 026 : refus propre d'une copie `users_email_verified` sans colonne `email` et d'un `essai` sans `trial_code` (plus d'erreur brute 42703 ou 23514).
- `listOfColumn` refuse plusieurs CHECK sur la meme colonne ; limites documentees (valeurs avec apostrophe, colonnes varchar).
- `email-proof-writers.spec.ts` : proprietes d'objet et forme abregee comptees comme ecritures ; BB-01 (`signup_requests.email_verified_at`) devra figurer dans ALLOWED_WRITERS.

### Dernier passage (DI-01)
- Le up 027 compare maintenant les listes fermees des CHECK d'une copie reprise EN ENTIER (valeurs manquantes ou en trop : `EXPECTED_LISTS`), pas seulement une valeur temoin.
- `email-proof-writers.spec.ts` cible les ECRITURES de `email_verified_at` (pas les lectures) et ne peut plus passer a vide.

### Corrige apres la contre-relecture (DI-01)
- `outbound_emails.status` accepte `inconnu` (reponse du fournisseur declaree `unknown_http` ; Postmark n'a pas de cle d'idempotence, ADR-018) : sans lui un UPDATE
  violait le CHECK (23514) et pouvait provoquer un renvoi en double. Test unitaire `src/database/email-statuses.spec.ts` : echoue si un statut produit par le code
  (`SendResult.status`, `DeliveryStatus`, `DEFERRED_STATUS`) manque a `EMAIL_STATUSES`.
- Declencheur `users_email_proof_reset` : la preuve n'est remise a NULL que si l'instruction ne la change pas elle-meme (un chemin qui change l'adresse ET pose la
  preuve la garde ; un chemin qui l'oublie reste protege). CHECK `users_email_proof_chk` (`email_verified_at IS NULL OR email IS NOT NULL`) ; le up refuse,
  avec les identifiants seulement et sans rien changer, une colonne reprise d'une copie qui contient une preuve sans adresse (impossible en production : colonne nouvelle).
- `account_purge_items` : CHECK `account_purge_items_exclu_reason_chk` : `exclu` a toujours un motif, et seul `exclu` en a un (`reporte` reste sans motif, transmis a DI-02).
- `CREATE TABLE IF NOT EXISTS` saute une table reprise de `rf_backup_trial` : le up 027 verifie maintenant ses CHECK (`EXPECTED_CHECKS`) et refuse, sans rien changer,
  une copie faite par une version anterieure de 027 (bases de dev et de recette seulement : 027 n'est pas en production) ; il verifie aussi `outbound_emails.body` nullable.
- Connu et transitoire : pendant qu'un down 027 est en vigueur, `rf_backup_trial.signup_requests` (lignes non expirees) et `outbound_emails` gardent des adresses
  en clair hors de la purge EF-CON-04 ; le up suivant les reprend. Un effacement execute pendant ce temps doit aussi vider ces copies.

## Non publie — P1.4 connexion par mot de passe, phase 1 console (branche feat/P1.4-mdp-api, D-13, ADR-020, EF-AUT-01)

### Ajoute
- `POST /v1/auth/login` (numero ou adresse + mot de passe), `POST /v1/auth/password/forgot`, `POST /v1/auth/password/reset`, `POST /v1/me/password` ;
  `GET /v1/me` rend `has_password` et `phone_verified`. Contrat : `docs/contracts/auth-mot-de-passe.openapi.json` 0.1.0 (4 operations sur 10 ; les autres sont
  des phases 2 et 3), fusionne dans `openapi.json` par `export-openapi.ts` (liste d'operations `AUTH_OPERATIONS`).
- scrypt de Node (`$scrypt$v=1$ln=15,r=8,p=3$...`), politique (liste de mots de passe courants copiee du contrat), limites AUTH-L01 a L09 (Redis,
  cles HMAC), liens a usage unique haches, garde qui refuse un jeton d'acces emis avant `password_changed_at`, claim `auth_time`.
- Commande `accounts:password-link` (`npm run accounts:password-link`, `node dist/scripts/password-link.js`), runbook DEPLOIEMENT 8.2.
- Variables : `OTP_EMAIL_ENABLED` (defaut true), `AUTH_SCRYPT_LN`, `AUTH_SCRYPT_P`, `AUTH_HASH_CONCURRENCY`, `AUTH_HASH_QUEUE`, `AUTH_DEV_ECHO_LINKS` (interdit en
  production), `UV_THREADPOOL_SIZE=8` (compose) ; `check-env.sh` controle `PUBLIC_APP_URL` (https en production) et ces variables.

### A verifier avant la mise a jour
- Migration `1761500000025-PasswordAuth` (reversible, `down` sans perte vers le schema `rf_backup_password`) : `users.password_hash` / `password_changed_at` /
  `phone_verified_at` (rempli pour les comptes `otp_verified`), table `auth_link_tokens`. Ne depend que du schema de `main` : fusionnable avant 023 et 024 (TypeORM
  execute une migration d'horodatage plus ancien arrivant apres ; prouve par `test/migrations.e2e-spec.ts`).
- `POST /v1/auth/otp/request` et `/verify` sont marques `deprecated` ; comportement inchange, sauf : `/verify` pose `phone_verified_at`, et le canal `email` devient
  un leurre avec `OTP_EMAIL_ENABLED=false`.
- Les anciens jetons d'acces restent valables tant qu'aucun mot de passe n'a ete pose (`password_changed_at` nul).

## Non publie — P1.4 codes de connexion par e-mail (branche feat/P1.4-otp-email, decision PO du 2026-12-06, D-12)

### Revue (relecture et securite)
- Production : simulateurs SMS et e-mail sans corps stocke ; `EMAIL_PROVIDER` autre que `connector` = codes par e-mail en leurre
  (erreur au demarrage, avertissement de `check-env.sh`).
- Code par e-mail seulement pour un compte `actif` ; meme travail dans tous les cas (deux compteurs, un tirage) ; cles des compteurs
  par adresse en HMAC poivre (JWT_ACCESS_SECRET, pas de poivre dedie dans la configuration).
- Repli `otp_email` complet dans la langue demandee ; « Ne le donnez a personne, meme a un agent RecallFarm. » ; defaut
  `OTP_EMAIL_PER_24H` = 6.
- `accounts:set-email` : adresse en clair en simulation (orthographe), `--operator` obligatoire avec `--execute` (consigne dans l'audit).
- `email.send` : `{{to}}`, `{{subject}}`, `{{text}}` exiges ; `retry` refuse sans `email.idempotent: true` ; journaux `EmailConnector`.
- `GET` des modeles de paiement : seuls les descripteurs avec `payment` sont listes (les modeles SMS et e-mail du repertoire non).

### A verifier avant la mise a jour
- Aucune migration (aucune contrainte sur `outbound_messages.channel` ; l'e-mail est journalise avec le numero du compte).
- Contrat 200 de `POST /v1/auth/otp/request` desormais documente (`OtpRequestView`, inchange a l'execution) ; `channel` facultatif.
- Pour envoyer vraiment : `POSTMARK_SERVER_TOKEN` dans `connectors.env`, bloc `connectors.postmark` + `routing.email` dans
  `providers.json`, `EMAIL_PROVIDER=connector` (docs/DEPLOIEMENT.md 8.1). Sans cela : simulateur, rien ne part.

### Nouveautes
- `POST /v1/auth/otp/request {phone, channel?: "sms" | "email"}` (defaut `sms`). `email` : code envoye a `users.email` du compte de ce
  numero ; sans compte, sans adresse valide ou au-dela de `OTP_EMAIL_PER_1H` (5) / `OTP_EMAIL_PER_24H` (6) par adresse : code leurre,
  rien envoye, reponse identique (jamais de 429 propre a l'adresse). Jamais le budget SMS des numeros sans compte. Limites IP / prefixe /
  numero communes aux deux canaux. Texte : modele de pack `otp_email` (canal `email`) s'il existe, sinon repli FR/EN dans le code.
- Canal `email` du connecteur generique (ADR-002) : `connectors.<id>.email.send` (meme moteur que `sms.send`), `email.from`,
  `routing.email`, `EMAIL_PROVIDER` (`simulator` | `connector`), `EMAIL_FROM`. Modele de reference `infra/providers/modeles/postmark.json`.
- `MessagingService.send({channel: 'email', email, subject, ...})` : journal `outbound_messages` comme un SMS (adresse jamais stockee,
  corps sensible jamais stocke hors simulateur), adresse masquee dans les journaux et dans les motifs des fournisseurs.
- Metriques : `rf_email_sent_total{provider,status}`, `rf_otp_codes_total{channel,outcome}` (`sent` | `decoy`), motifs `email_1h` et
  `email_24h` de `rf_otp_request_refusals_total` ; canal `email` dans `rf_outbound_queue_depth`.
- Commande `accounts:set-email --phone <E.164> --email <adresse> [--execute]` (simulation par defaut, unicite insensible a la casse,
  audit, sortie masquee) ; `node dist/scripts/set-email.js` dans l'image.
- Journal admin des messages : filtre `channel=email`, corps de `otp_email` masque comme `otp_sms`.

## Non publie — P1.2 motif des refus SMS (branche fix/P1.2-sms-motif-refus)

### A verifier avant la mise a jour
- Copier le nouveau bloc `sms.send.result` du modele `infra/providers/modeles/mboasms.json` dans le `providers.json`
  de production (`error_code` en liste, `error_message_paths`), puis redemarrer l'API. Sans cette copie, rien ne change.
- Aucune migration.

### Corrections
- Connecteur SMS/WhatsApp : `sms.send.result.error_code` accepte une liste de chemins (premier identifiant court) ; un 2xx
  refuse par `success` est journalise `http_200:<statut metier>` (ex. `http_200:FAILED`) au lieu de `http_200`. Les
  consommateurs existants (`deadline`, `timeout`, prefixe `http_<code>`) sont inchanges.
- Nouveau champ optionnel `sms.send.result.error_message_paths` : motif du fournisseur masque (secrets du connecteur,
  numeros, texte du message), une ligne, 200 caracteres au plus, journalise
  `<connecteur>: message <id> refuse (<error_code>) motif="..."` ; jamais stocke en base.

## Non publie — P1.4 BE-07 budget des SMS d'OTP (SEC-01 C01, branche fix/P1.4-be07-budget-otp)

### A verifier avant la mise a jour
- Nouvelles variables (toutes optionnelles, defauts du tableau SIG-L08 a L11 et L20) : `OTP_NEW_NUMBER_SMS_DAILY_CAP` (600),
  `OTP_REQ_PER_IP_1H` (10), `OTP_REQ_PER_IP_24H` (30), `OTP_REQ_PER_PREFIX_1H` (60), `OTP_REQ_PER_PREFIX_24H` (300).
  A relever avant une campagne (session de groupe derriere une meme IP, CGNAT) ; redemarrage de l'API.
- Les compteurs vivent dans Redis (`REDIS_URL`) : sans Redis (memoire du processus) le budget est par instance.

### Corrections de securite
- `POST /v1/auth/otp/request` : budget journalier des SMS vers les numeros SANS compte ; au-dela, code leurre stocke et MEME
  reponse `{ sent: true, retry_after_s: 60 }`, aucun SMS (aucune enumeration). Un compte existant ne consomme jamais ce budget.
- Limites par adresse IP (IPv4 entiere, IPv6 /64) et par prefixe (IPv4 /24, IPv6 /48), 429 `RATE_LIMITED` identique pour tous.
- Metriques `rf_otp_request_refusals_total{reason}` (ip_1h, ip_24h, prefix_1h, prefix_24h, new_number_budget), `rf_otp_new_number_sms_total`,
  `rf_otp_new_number_budget_cap` ; alertes `OtpNewNumberBudget80` et `OtpNewNumberBudgetExhausted`.

## Non publie — P1.3 integrations MboaSMS (branche feat/P1.3-integrations-mboasms)

### A verifier avant la mise a jour
- `timeout_ms` de `sms.send` et `whatsapp.send` <= 30 000 au pire, reprises et pauses comprises (et, en OAuth2,
  2 x (`auth.token_timeout_ms` + `timeout_ms`) par essai) : sinon l'API refuse de demarrer (docs/DEPLOIEMENT.md §5).

### Ajouts
- Modele de connecteur MboaSMS (`infra/providers/modeles/mboasms.json`), SMS sortants seulement.
- `sms.send.retry`, `unknown_http`, `result.error_code`, `result.segments`, `auth.token_timeout_ms` (ADR-002).
- Metriques `rf_sms_sent_total{status="pending"|"unknown"}` et `rf_notifications_deferred_total{source,outcome}`.
- Statut de journal `inconnu` (`outbound_messages.status`) : issue inconnue, jamais relancee, comptee dans le plafond
  journalier et le quota mensuel.

### Corrections
- `KvService.withLock` ne libere que son propre verrou (comparer-supprimer atomique).
- Passages planifies des rappels et de l'escalade des alertes bornes par leur verrou (echeance, coupe-circuit) ;
  etapes d'escalade marquees `en_cours` avant l'envoi et `done` juste apres ; un SMS groupe partage son issue avec
  tous les rappels du groupe.
