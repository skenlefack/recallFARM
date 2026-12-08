# CHANGELOG de l'API RecallFarm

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
