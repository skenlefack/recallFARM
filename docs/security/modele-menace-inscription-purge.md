# Modèle de menaces : inscription en libre service, essai et purge des comptes Découverte (P1.4, SEC-01)

> **Partiellement périmé par D-13 (I-1 à I-15).** L'inscription par deux codes (e-mail puis SMS) est remplacée par un mot de
> passe et un lien e-mail, sans SMS (`docs/plan/decisions/D-13-connexion-mot-de-passe.md`, « Impact sur ADR-018 »).
> **Numéro non prouvé à l'inscription : voir Q-MDP-01.** S-15 et S-16 dans leur version du 2026-12-05 ne valent plus (réécrits
> ci-dessous) ; la colonne « Statut D-13 » du §4 dit quelles limites restent en vigueur. Les parties purge (§11), loi (§12) et
> conservation (§13) restent valables.
>
> **Révision SEC-05 (2026-12-09, vague 3)** : S-16 et C18 réécrits d'après le code réel de `main` f0eb088 / `int/P1.4-v3` fdf8f95
> (inscription par mot de passe et lien, empreintes des seuls identifiants prouvés, poivre `TRIAL_HASH_PEPPER` déployé le
> 2026-12-09) et ADR-022 (marqueur `users.account_origin`, `password/reset` qui prouve l'adresse) ; ajouts : flux F9 et F10,
> S-26 à S-29, P-11 et P-12, constats C22 à C27, tests du §16. Chaque affirmation « vérifié » cite le fichier lu ; ce qui
> dépend d'une tâche de la vague 3 non fusionnée (BE-MDP-04bis, DI-06, BB-04 (c), BE-12) est écrit « attendu ».

Statut : **livré par securite-conformite, 2026-12-05 ; révisé le 2026-12-08** après la revue du relecteur et D-13 (tâche SEC-01
du lot `docs/plan/lots/P1.4.md`). Font foi : décisions PO `docs/plan/decisions/D-11-inscription-essai-5-jours.md` (points 1 à
12) et `D-13-connexion-mot-de-passe.md`. Sources : ADR-018 ; contrats `docs/contracts/inscription-essai.openapi.json` (0.2.1 sur
`main`, 0.3.0 puis 0.4.0 en préparation par l'architecte) et `docs/contracts/auth-mot-de-passe.openapi.json` (0.1.2 :
`POST /v1/auth/register`, `/v1/auth/email/verify`, `/v1/auth/email/resend`, `x-rate-limits-auth`) ;
`docs/contracts/purge-decouverte.criteria.json` 1.0.0 ; code existant `apps/api/src/users/auth.service.ts`,
`auth-password.service.ts`, `users.controller.ts`, `config.ts`, `app.module.ts` (Throttler), `infra/nginx/gateway.conf`.

Code livré avec ce document : `apps/api/src/common/security/signup-identity.ts` (normalisation de l'adresse gardée et de
l'adresse pour l'empreinte, tranche de numéros, clés IP, empreinte HMAC, constantes `SIGNUP_LIMITS`). Le masquage des adresses
dans les journaux est celui de `apps/api/src/common/text.ts` `maskEmail` (une seule fonction pour tout le code). Le test
`signup-identity.spec.ts` vérifie que `SIGNUP_LIMITS` est **identique** au tableau du §4 : changer une valeur ici sans changer le
code (ou l'inverse) casse le test.

Suites : SEC-02 (revue loi 2024/017 du code de BE-01, politique de confidentialité), SEC-03 (revue de la purge avant exécution
réelle). Ce document leur sert de référence.

## 1. Flux couverts

| Flux | Description | Coût / enjeu |
|---|---|---|
| F1 | `POST /v1/auth/signup` (étape 1) : demande à UUID client, code envoyé **par e-mail seulement** | 1 e-mail (Postmark) |
| F2 | `POST /v1/auth/signup/{id}/verify-email` (étape 2) : code e-mail contrôlé, **puis** code SMS envoyé | 1 SMS (MboaSMS) |
| F3 | `POST /v1/auth/signup/{id}/verify` (étape 3) : code SMS contrôlé, compte créé ou retrouvé, essai, jetons | compte, essai, session |
| F4 | `POST /v1/auth/signup/{id}/resend` : nouveau code e-mail (avant F2) ou SMS (après F2) | 1 e-mail ou 1 SMS |
| F5 | Existant : `POST /v1/auth/otp/request` et `/verify` (mobile) : **un vrai SMS part vers tout numéro d'un pays servi, compte ou non** | 1 SMS sans aucune preuve préalable |
| F6 | Web `/inscription` (WEB-02) : formulaire, jetons reçus à F3 | jetons en mémoire |
| F7 | Inscription assistée par un agent (V1, §10) | consentement `channel = agent` |
| F8 | Purge `accounts:purge-decouverte` : dry-run, préavis (SMS + application), exécution à J+30, restauration par compte | effacement irréversible hors sauvegarde |

Depuis D-13 : F1 devient `POST /v1/auth/register` (mot de passe, lien e-mail, aucun SMS ; I-2) ; F2 et F3 sont remplacés par
`POST /v1/auth/email/verify {token}`, qui crée le compte et accorde l'essai **sans ouvrir de session** (I-3, I-4) ; F4 devient
`POST /v1/auth/email/resend {identifier}` (I-5). F5 reste (anciennes applications ; un code ne connecte jamais un compte dont le
numéro n'est pas prouvé, BE-MDP-08). Les lignes S-01, S-06 à S-08, S-11 à S-13 ci-dessous ne portent plus que sur F5.

Ajoutés par SEC-05 (vague 3) :

| Flux | Description | Coût / enjeu |
|---|---|---|
| F9 | `POST /v1/auth/password/reset` par un lien reçu **par e-mail** : depuis ADR-022 (BE-MDP-04bis, attendu), pose `users.email_verified_at` si l'adresse du jeton est encore celle du compte et la preuve absente, puis `recordProof(compte, 'email')` ; un lien de la commande d'exploitation (`delivery = 'operator'`) ne prouve rien ; `users.account_origin` n'est jamais modifié | preuve d'adresse, connexion par mot de passe, empreinte d'essai |
| F10 | `POST /v1/me/purge-notice/seen {run_id}` (BB-04 (c), attendu) : accusé d'affichage du préavis de purge, compte du jeton, 204 toujours ; `notice_app_at` fait courir les 30 jours (purge-decouverte 1.3.0 `notice.delivery.app_ack`) | date à partir de laquelle un compte peut être effacé |

## 2. Hypothèses d'attaquant

- **A1 pompeur de SMS** (fraude au partage de revenus, IRSF) : scripts, adresses IP tournantes, domaine e-mail à boîte
  « attrape-tout » (adresses illimitées lues par robot), séries de numéros voisins qu'il contrôle.
- **A2 énumérateur** : veut savoir si un numéro ou une adresse a un compte (ciblage, hameçonnage, revente de listes).
- **A3 abuseur d'essai** : veut des essais successifs (casse, `+étiquette`, points Gmail, pleine chasse, IDN, autres numéros).
- **A4 harceleur** : bombardement de SMS ou d'e-mails d'une victime ; blocage ciblé de la connexion d'un éleveur.
- **A5 usurpateur** : veut rattacher l'adresse ou le numéro d'autrui à son compte, ou « griller » l'essai d'autrui.
- **A6 script hostile dans la page** (XSS, dépendance compromise, extension) : vol de jetons sur le web.
- **A7 opérateur interne ou erreur de périmètre** : purge lancée trop large, sans sauvegarde, ou sans trace.
- **A8 nouveau titulaire d'un numéro recyclé** par l'opérateur : reçoit le préavis ou les codes destinés à l'ancien titulaire.
Hors champ : vol de carte SIM (SIM swap) et compromission de l'opérateur (risque commun à toute connexion par SMS, déjà accepté
pour EF-AUT-01) ; accès root à l'hôte.

## 3. STRIDE de l'inscription (F1 à F7)

« Porteur » = tâche qui doit appliquer la parade ; « Preuve » = test attendu (e2e de BE-01 et QA-01 sauf mention).

| # | Menace | Scénario | Parade exigée | Porteur | Preuve attendue |
|---|---|---|---|---|---|
| S-01 | Déni de service financier (A1) | Pompage de SMS par F2/F4 : adresses jetables d'un domaine attrape-tout, une par SMS | Code e-mail exigé avant tout SMS (contrat) ; limites SMS par numéro, tranche, IP, préfixe, **domaine e-mail** ; **budget horaire et journalier** (§4) ; pays à pack publié seulement | BE-01 | 429 SIGNUP-RATE à la 11e demande d'une tranche, au budget atteint ; aucun SMS envoyé au-delà (simulateur) |
| S-02 | Déni de service financier (A1) | Pompage par **F5 existant** : `otp/request` envoie un vrai code à tout numéro d'un pays servi sans compte ; 10/min/IP (Nest) et 6/min/IP (nginx), aucun budget global | **Constat C01** : budget `otp_new_number_sms_daily_budget` pour les numéros sans compte (au-delà : code leurre, réponse identique), limites par IP et préfixe | BE-01 | Au budget atteint, `otp/request` d'un numéro inconnu répond `{sent:true}` sans SMS ; un compte existant reçoit toujours son code |
| S-03 | Divulgation (A2) | Réponses, statuts ou temps différents selon l'existence du compte avant F3 | F1 et F2 ne lisent **jamais** `users` dans le chemin de la réponse ; le choix du gabarit SMS (`signup_code_sms` / `signup_existing_sms`) et les envois se font après la réponse (comme `deliverOtp`) ; mêmes écritures en base dans tous les cas | BE-01 | Corps et statut identiques ; écart de temps médian < 50 ms sur 50 appels (compte existant, inconnu, e-mail pris) |
| S-04 | Divulgation (A2) | Compteurs 429 qui ne se déclenchent que pour un compte existant | Clés de compteurs indépendantes de l'existence (numéro, tranche, adresse, IP) | BE-01 | Même séquence 200/429 pour un numéro avec et sans compte |
| S-05 | Divulgation (A2) | `SIGNUP-EMAIL-TAKEN` révèle qu'une adresse a un compte | Seulement à F3, après preuve des **deux** codes (la personne prouve qu'elle détient l'adresse) | BE-01 | 409 seulement après les deux codes ; jamais à F1 ni F2 |
| S-06 | Usurpation (A5) | Force brute du code e-mail ou SMS | 6 chiffres `crypto.randomInt` ; 10 min ; 5 échecs par étape puis demande close ; 30 vérifications/24 h par numéro et par adresse ; 30 échecs/h par IP ; verrou progressif par numéro commun avec `otp/verify` | BE-01 | 6e essai : SIGNUP-EXPIRED ; 31e vérification du jour : 429 |
| S-07 | Usurpation (A5) | Requêtes **parallèles** pour dépasser 5 essais par code (lecture puis `save`, comme `verifyOtp` aujourd'hui) | Compteur d'essais **atomique** (`UPDATE ... SET attempts = attempts + 1 WHERE id = $1 AND attempts < 5 RETURNING`) ; plafonds Redis par `INCR` avant toute comparaison | BE-01 | 20 vérifications simultanées fausses : au plus 5 comparées |
| S-08 | Usurpation, rejeu (A5) | Rejouer un code valide, ou F3 deux fois en parallèle pour deux sessions | Code consommé dans la même transaction que le passage d'état (`UPDATE signup_requests SET status = 'verifiee' WHERE id = $1 AND status = 'email_verifie' RETURNING`) ; une seule émission de jetons ; rejeu : 409 SIGNUP-ALREADY-VERIFIED **sans jeton** ; `resend` invalide l'ancien code du canal | BE-01 | Deux F3 simultanés : un 201, un 409 ; ancien code après `resend` : 401 |
| S-09 | Usurpation (A5) | Comparaison du code par oracle de temps, code en clair en base ou dans les journaux | HMAC-SHA256 du code avec une clé dédiée et le contexte (`id` de la demande, canal) ; `timingSafeEqual` ; jamais de code dans les journaux, `outbound_messages.body` ni `outbound_emails` (envoi `sensitive`) ; `dev_codes` refusé en production (arrêt au démarrage, comme `OTP_DEV_ECHO`) | BE-01, IN-01 | Spec : aucun code dans les lignes journalisées ; config production refusée avec écho |
| S-10 | Déni de service (A4) | Bombardement d'e-mails d'une victime par F1/F4 | 3/15 min et 6/24 h par adresse normalisée (`trialEmailKey`), renvois compris ; budget e-mail journalier | BE-01 | 7e demande du jour pour `Awa+1@…`, `a.wa@gmail…` : 429 |
| S-11 | Déni de service (A4) | Bombardement de SMS d'une victime par F2/F4 | Compteur SMS par numéro **partagé avec `otp/request`** (3/15 min, 10/24 h) qui ne compte que les SMS réellement envoyés | BE-01 | 4e SMS en 15 min vers un numéro (inscription + connexion mêlées) : 429 |
| S-12 | Déni de service (A4) | **Blocage de la connexion d'un éleveur** : 3 demandes F1 avec son numéro (aucun SMS ne part) consomment le compteur `otp:req:<numéro>` partagé (contrat 0.2.1) | **Constat C03** : F1 a ses propres clés (`signup:req:*`) ; seul l'envoi d'un SMS (F2, F4 sms, `otp/request`) incrémente le compteur partagé | BE-01, architecte | 3 F1 avec le numéro d'un compte, puis `otp/request` : code envoyé |
| S-13 | Déni de service (A4) | Échecs volontaires à F3 pour verrouiller le numéro d'autrui | Accepté (même exposition qu'`otp/verify` aujourd'hui, et ici il faut d'abord prouver une adresse) | — | — |
| S-14 | Élévation (A3) | Second essai par variante d'adresse (casse, `+`, points Gmail, `googlemail.com`, pleine chasse, IDN, point final) | Empreinte sur `trialEmailKey` (NFKC, minuscules, `+` retiré, règles Gmail, domaine IDNA) ; numéro en E.164 validé par le pack pays | BE-01 (avec `signup-identity.ts`) | Spec livrée (`trialEmailKey`, 9 variantes) ; e2e : second essai refusé (`essai_deja_utilise`) |
| S-15 | Élévation (A3) | **(révisé D-13)** Essais successifs **pour le prix d'une adresse e-mail** : le numéro n'étant plus prouvé (I-1), chaque nouvelle boîte (Gmail gratuite, ou domaine attrape-tout) plus un numéro quelconque jamais utilisé donne un essai ; la carte SIM n'est plus un coût | **Constat C20** : `trialEmailKey` replie les variantes d'une même boîte (S-14) ; SIG-L07 freine le domaine attrape-tout ; coût de l'essai borné (1 ferme, 0 caméra) ; **aucun SMS sortant vers un numéro non prouvé** (Q-MDP-01), donc le quota de 10 SMS de l'essai n'est pas consommable avant la preuve du numéro ; alerte de conversion inscription → paiement (OPS-02). Abus résiduel accepté tant que l'essai ne coûte que de la capacité | architecte, PO (Q-MDP-01), BE-MDP-07 | e2e : aucun SMS (rappel, avis) vers `phone` d'un compte à `phone_verified_at` nul |
| S-16 | Usurpation, déni de service (A5) | **(réécrit SEC-05, 2026-12-09)** Un tiers s'inscrit sur le site avec le numéro d'une victime (saisi, jamais prouvé) et **sa propre** adresse, qu'il prouve au clic (`email/verify`, mot de passe de la demande). Trois effets possibles : (a) l'essai de la victime consommé par l'empreinte de son numéro ; (b) des SMS ou WhatsApp du compte du tiers (rappels, avis, quota de 10 SMS de l'essai) envoyés au téléphone de la victime ; (c) **la victime privée de son numéro** : `users.phone` est unique (comptes effacés compris), donc son inscription au site échoue (409 SIGNUP-PHONE-TAKEN au clic) et, dans l'application, `otp/request` lui rend un code leurre et `otp/verify` 401 | **(a) tenu, vérifié** : `startTrial` relit numéro et adresse sous `FOR UPDATE` et n'empreinte que l'identifiant prouvé (`billing/trial.service.ts`, `phone_proven` / `email_proven`) ; le compte du tiers reçoit `trial_grants.phone_hmac` NULL et `email_hmac` de son adresse ; les valeurs passées par l'appelant sont ignorées (`TrialUser`) ; `recordProof('phone')` n'ajoute l'empreinte du numéro qu'à sa preuve, et rien (« conflit », essai en cours gardé) si l'empreinte existe ailleurs. **(b) tenu, vérifié** : `MessagingService.toUnprovenNumber` (`notifications/messaging.service.ts`) journalise `ignore` / `phone_unproven` tout SMS ou WhatsApp portant le `user_id` d'un compte du site, sauf `otp_sms` ; `otp/request` ne génère aucun code pour un compte du site (code leurre, `users/auth.service.ts`). Prédicat aujourd'hui `phone_verified_at IS NULL AND email_verified_at IS NOT NULL` ; **ADR-022 (attendu, BE-MDP-04bis + DI-06)** : `account_origin = 'site' AND phone_verified_at IS NULL`, origine écrite une fois par `email/verify` et figée par le déclencheur `users_account_origin_immutable`, l'état de l'adresse n'entre plus dans le prédicat. **(c) NON tenu : constat C22** — aucune règle « la preuve l'emporte » pour le numéro (contrairement à S-17 pour l'adresse) et la parade « support » (Q-MDP-01 point 4) n'a ni commande ni procédure : seule une requête SQL manuelle libère le numéro | BB-01, NT-01 (faits) ; BE-MDP-04bis, DI-06 (ADR-022) ; C22 : architecte, backend-elevage, devops-sre | **Existants** : `test/trial-starter.e2e-spec.ts` « compte créé au clic du lien » (vrai `TrialService`, empreinte de l'adresse seule) ; `test/entitlements-v2-028.e2e-spec.ts` « S-16 » (vrai `TrialService`) ; `test/me-trial.e2e-spec.ts` « S-16 » ; `test/signup.e2e-spec.ts` « S-16 » (double de `TRIAL_STARTER`, parcours HTTP complet : code leurre, 401, aucun SMS, numéro libéré par l'effacement du compte du tiers, essai de la victime) ; `test/messaging-unproven.e2e-spec.ts` ; `test/entitlements-v2-028.e2e-spec.ts` « recordProof » (conflit). **Manquants** : e2e ADR-022 (prédicat par l'origine : compte du site dont l'adresse perdrait sa preuve toujours filtré ; déclencheur) ; e2e de la commande de C22 |
| S-17 | Usurpation (A5) | Adresse **non vérifiée** saisie par un tiers sur son propre compte (`users.email`) : le vrai titulaire reçoit 409 SIGNUP-EMAIL-TAKEN | **Constat C06** : une preuve l'emporte sur une saisie non prouvée (adresse détachée de l'autre compte, journal, message à ce compte) ; conservé par D-13 (I-8, au clic du lien) | architecte, PO | Q-SEC01-02 |
| S-18 | Usurpation (A5) | Faux e-mails « RecallFarm » (hameçonnage du code) | SPF, DKIM (Postmark), DMARC `p=none` avec rapports puis `quarantine` puis `reject` ; e-mails **texte seul, sans lien** autre que `https://recallfarm.com` ; texte « RecallFarm ne vous demandera jamais ce code » (e-mail et SMS) | OPS-01, MP-03 | Contrôle DNS (dig) ; gabarits relus par SEC-02 |
| S-19 | Altération (A5) | Injection d'en-tête ou de HTML dans l'e-mail par `full_name` | `full_name` jamais dans un en-tête ni dans le corps des e-mails de code ; corps texte seul (`TextBody`) | IN-01, IN-02 | Spec de l'adaptateur |
| S-20 | Divulgation (A6) | Vol des jetons sur le web | **Jetons en mémoire seulement**, jamais `localStorage`/`sessionStorage`/cookie lisible ; P1.4 : rien à garder après l'écran de fin, le jeton de rafraîchissement est révoqué (`POST /auth/logout`) une fois l'écran de fin affiché (constat C15) ; aucun script tiers sur `/inscription` ; CSP actuelle (`script-src 'self'`, `frame-ancestors 'none'`) gardée | WEB-02 | Vitest : aucun accès au stockage ; Playwright : `localStorage` vide après F3 |
| S-21 | Usurpation (CSRF) | Une page tierce déclenche F1 avec les données d'une victime | API à jeton porteur (aucun cookie de session) : pas de CSRF sur les routes authentifiées ; F1 exige `Content-Type: application/json` (pré-vol CORS, `CORS_ORIGINS` liste fermée) ; une F1 forgée n'aboutit pas sans les codes | — | e2e : `text/plain` refusé (415 ou 422) |
| S-22 | Divulgation | Identifiant de demande prévisible ou fuite par l'URL | UUID v4 par `crypto.randomUUID()` (jamais `Math.random`) ; l'id et les codes ne sont **jamais** dans l'URL de la page (`/inscription` sans paramètre), donc jamais dans `Referer` ni l'historique | WEB-02 | Test : `crypto.randomUUID` appelé ; URL sans id |
| S-23 | Altération | IP forgée par `X-Forwarded-For` pour contourner les limites | Existant : `TRUST_PROXY_HOPS` explicite, nginx réécrit `X-Forwarded-For` ; clés par `ipRateKeys` (IPv4 mappée traitée comme IPv4 : constat C04) | BE-01 | Spec livrée (`ipRateKeys`) ; e2e existant `trust-proxy` |
| S-24 | Répudiation | « Je n'ai jamais accepté les CGU » ; « ce n'est pas moi qui ai créé ce compte » | Consentements horodatés et versionnés `channel = web` à F3 (EF-CON-01) ; audit `signup` (id de demande, issue, sans numéro ni adresse) | BE-01, BE-04 | e2e : lignes `consents` et `audit_log` après F3 |
| S-25 | Élévation (F7) | Un agent crée des comptes en série ou garde la session de l'éleveur | §10 : route authentifiée, quotas par agent, aucun jeton de l'éleveur rendu à l'agent, aucun accès aux données sans partage consenti | V1 | — |
| S-26 | Divulgation (A2) | **(SEC-05)** Énumération des numéros par le 409 SIGNUP-PHONE-TAKEN de `email/verify` : `register` répond 202 identique, mais le clic du lien (adresse prouvée par l'attaquant) dit si le numéro saisi a un compte ; si le numéro est libre, l'attaquant l'occupe (S-16 (c)) | Accepté (contrat : le 409 n'arrive qu'après la preuve d'une boîte et le mot de passe de la demande) ; coût : SIG-L05 / L06 (3 / 15 min, 6 / 24 h par adresse repliée), SIG-L07 (domaine attrape-tout), SIG-L08 à L11 (IP, préfixe), une boîte réelle par lot de 6 numéros par jour ; **constat C23** : aucune métrique des 409 SIGNUP-PHONE-TAKEN, donc aucune alerte | architecte (contrat), OPS-02 | Manquant : métrique `rf_signup_conflicts_total{rule}` et alerte (taux de 409 PHONE-TAKEN par heure) |
| S-27 | Altération, élévation | **(SEC-05, ADR-022)** Le marqueur d'origine est faussé : (a) un chemin autre que `email/verify` écrit `'site'` (un compte importé perdrait ses rappels SMS, rage comprise) ; (b) un `UPDATE` remet `hors_site` sur un compte du site (le numéro d'une victime recevrait de nouveau SMS et codes : S-16 (b) rouvert) ; (c) le remplissage de la migration 032 classe mal un compte | (a) liste fermée des écrivains par spec (comme `database/email-proof-writers.spec.ts`), **et** le motif doit reconnaître une liste de colonnes d'`INSERT` (constat C26) ; (b) déclencheur `users_account_origin_immutable` (BEFORE UPDATE OF) : toute route, commande ou restauration qui tente un changement échoue ; (c) remplissage = prédicat actuel : vérifié exact aujourd'hui, `users.email_verified_at` n'est écrit que par `users/signup.service.ts` (INSERT du compte au clic) et par la restauration de la migration 026 (valeurs d'origine) | BE-MDP-04bis, DI-06 | Attendus (contrat `origine-compte.contract.test.mjs` vert, 260/260) : spec des écrivains, e2e « déclencheur refuse l'UPDATE », e2e 032 up/down/up avec un compte du site et un compte importé |
| S-28 | Usurpation (A5, A8) | **(SEC-05, ADR-022)** Prise de contrôle d'un compte d'avant P1.4 par la personne qui détient l'adresse saisie (souvent par une coopérative, parfois avec une faute qui tombe sur la boîte d'un tiers) : elle apprend l'existence du compte (préavis de purge par e-mail vers une adresse non vérifiée, Q-D14-02, SEC-03), demande « mot de passe oublié » avec **sa propre adresse** comme identifiant (Q-MDP-18 : lien vers l'adresse non vérifiée d'un compte d'avant la bascule), choisit un mot de passe. Pour un compte d'avant dont le numéro est prouvé par code, cette prise de contrôle existe déjà sur `main` (`login` accepte `phone_verified_at` OU `email_verified_at`) et relève de l'acceptation de Q-MDP-18. Avant ADR-022, la connexion d'un compte importé ou invité **sans aucune preuve** restait refusée (403 AUTH-EMAIL-UNVERIFIED, `users/auth-password.service.ts` `login`, vérifié) ; **après, le reset pose `email_verified_at` et la connexion s'ouvre** : ADR-022 étend l'exposition à ces comptes | Acceptation de Q-MDP-18 (l'adresse du compte est présumée celle de l'éleveur) étendue aux comptes importés : **constat C24** ; parades demandées : SMS « mot de passe changé » vers le numéro d'un compte `hors_site` (permis par Q-MDP-01bis, le compte n'est pas du site) en plus de l'e-mail `auth_password_changed` qui part à la boîte de l'attaquant ; ligne d'audit `email_proven_by_reset` ; les sessions ouvertes par code de l'éleveur sont déjà révoquées par le reset (`applyNewPassword`), ce qui lui signale l'incident à sa reconnexion | architecte (Q-SEC05-02), BE-MDP-04bis | Attendus : e2e BE-MDP-04bis (reset d'un compte importé → preuve posée, SMS de rappel toujours en file) ; **manquant** : e2e « reset d'un compte `hors_site` → SMS `password_changed` en file vers son numéro » |
| S-29 | Altération | **(SEC-05)** Preuve d'adresse détachée de l'adresse : la commande `accounts:set-email` (`users/set-email.ts`) remplace `users.email` sans remettre `email_verified_at` à NULL ; sur un compte du site, la nouvelle adresse hérite d'une preuve qu'elle n'a jamais donnée (lien d'oubli, empreinte future, refus SIGNUP-EMAIL-TAKEN pour son vrai titulaire) | Commande d'exploitation seulement (dry-run, `--operator`, audit, adresse contrôlée par l'opérateur) : **constat C25** ; remettre la preuve à NULL au changement **seulement après** la fusion d'ADR-022 (avant, le prédicat par l'état de preuve ferait d'un compte du site un compte ordinaire : codes SMS et rappels vers le numéro d'une victime possible, S-16 (b)) | backend-elevage, après BE-MDP-04bis | Manquant : spec `set-email` « adresse changée → `email_verified_at` NULL, `account_origin` inchangé » |

## 4. Valeurs des limites (BE-01, OPS-01, OPS-02 les reprennent)

Règles communes : toutes les clés sont **indépendantes de l'existence d'un compte** ; un dépassement répond 429 `RATE_LIMITED`,
`details.rule = SIGNUP-RATE`, `details.retry_after_s` = reste de la fenêtre ; un compteur est incrémenté par `INCR` **avant** tout
travail coûteux ; l'IP est `req.ip` (proxy de confiance) passée par `ipRateKeys` ; l'adresse par `trialEmailKey` ; la tranche par
`phoneRangeKey`. « Adresse IP » = IPv4 entière ou **/64 IPv6** ; « préfixe » = **/24 IPv4** ou **/48 IPv6**. Colonnes : seuil, fenêtre en
secondes.

| ID | Clé (`SIGNUP_LIMITS`) | Seuil | Fenêtre (s) | Portée | Où | Statut D-13 |
|---|---|---|---|---|---|---|
| SIG-L01 | `req_per_phone_15m` | 3 | 900 | demandes F1 par numéro (clé propre à l'inscription) | F1 | en vigueur sur `register` (I-7, AUTH-L08) |
| SIG-L02 | `req_per_phone_24h` | 6 | 86400 | demandes F1 par numéro | F1 | en vigueur sur `register` (I-7, AUTH-L08) |
| SIG-L03 | `req_per_phone_range_1h` | 10 | 3600 | demandes F1 par tranche (E.164 sans les 3 derniers chiffres) | F1 | en vigueur sur `register` (I-7, AUTH-L08) |
| SIG-L04 | `req_per_phone_range_24h` | 30 | 86400 | demandes F1 par tranche | F1 | en vigueur sur `register` (I-7, AUTH-L08) |
| SIG-L05 | `req_per_email_15m` | 3 | 900 | e-mails de code par adresse normalisée (F1 + renvois e-mail) | F1, F4 | en vigueur sur `register` (I-7, AUTH-L08) |
| SIG-L06 | `req_per_email_24h` | 6 | 86400 | e-mails de code par adresse normalisée | F1, F4 | en vigueur sur `register` (I-7, AUTH-L08) |
| SIG-L07 | `req_per_email_domain_1h` | 20 | 3600 | demandes par domaine e-mail, sauf grands fournisseurs (`SIGNUP_EMAIL_DOMAIN_EXEMPT`, défaut : gmail.com, yahoo.com, yahoo.fr, outlook.com, outlook.fr, hotmail.com, hotmail.fr, live.com, icloud.com) | F1 | en vigueur sur `register` (I-7, AUTH-L08) |
| SIG-L08 | `req_per_ip_1h` | 10 | 3600 | demandes F1 par adresse IP | F1 | en vigueur sur `register` (I-7, AUTH-L08) |
| SIG-L09 | `req_per_ip_24h` | 30 | 86400 | demandes F1 par adresse IP | F1 | en vigueur sur `register` (I-7, AUTH-L08) |
| SIG-L10 | `req_per_ip_prefix_1h` | 60 | 3600 | demandes F1 par préfixe (CGNAT des opérateurs) | F1 | en vigueur sur `register` (I-7, AUTH-L08) |
| SIG-L11 | `req_per_ip_prefix_24h` | 300 | 86400 | demandes F1 par préfixe | F1 | en vigueur sur `register` (I-7, AUTH-L08) |
| SIG-L12 | `email_daily_budget` | 2000 | 86400 | e-mails d'inscription, tous comptes (`SIGNUP_EMAIL_DAILY_CAP`) ; au-delà : 429 pour tous à F1 | F1, F4 | en vigueur sur `register` (I-7, AUTH-L08) |
| SIG-L13 | `sms_per_phone_15m` | 3 | 900 | SMS réellement envoyés par numéro, **compteur partagé** avec `otp/request` (valeur actuelle `OTP_MAX_PER_WINDOW`) | F2, F4, F5 | sans objet (aucun SMS à l'inscription, I-7) |
| SIG-L14 | `sms_per_phone_24h` | 10 | 86400 | idem sur 24 h (valeur actuelle `OTP_MAX_REQUESTS_PER_DAY`) | F2, F4, F5 | sans objet (aucun SMS à l'inscription, I-7) |
| SIG-L15 | `sms_per_phone_range_1h` | 10 | 3600 | SMS d'inscription par tranche | F2, F4 | sans objet (aucun SMS à l'inscription, I-7) |
| SIG-L16 | `sms_per_ip_1h` | 10 | 3600 | SMS d'inscription par adresse IP | F2, F4 | sans objet (aucun SMS à l'inscription, I-7) |
| SIG-L17 | `sms_per_ip_prefix_1h` | 60 | 3600 | SMS d'inscription par préfixe | F2, F4 | sans objet (aucun SMS à l'inscription, I-7) |
| SIG-L18 | `sms_hourly_budget` | 150 | 3600 | SMS d'inscription, tous comptes (`SIGNUP_SMS_HOURLY_CAP`) | F2, F4 | sans objet (aucun SMS à l'inscription, I-7) |
| SIG-L19 | `sms_daily_budget` | 600 | 86400 | SMS d'inscription, tous comptes (`SIGNUP_SMS_DAILY_CAP`) ; alerte à 80 % (480) ; au-delà : 429 pour tous à F2 | F2, F4 | sans objet (aucun SMS à l'inscription, I-7) |
| SIG-L20 | `otp_new_number_sms_daily_budget` | 600 | 86400 | SMS de `otp/request` vers un numéro **sans compte** (`OTP_NEW_NUMBER_SMS_DAILY_CAP`) ; au-delà : code leurre, même réponse | F5 | **en vigueur** (`otp/request`, implémenté par 0bbb10d) |
| SIG-L21 | `code_ttl` | 1 | 600 | durée de vie d'un code e-mail ou SMS (RG-AUT-01) | F1 à F4 | à revoir : lien de 24 h (I-6) |
| SIG-L22 | `code_fails_per_step` | 5 | 600 | échecs par étape et par demande, puis demande close (SIGNUP-EXPIRED) | F2, F3 | sans objet (plus de code, I-6, I-7 ; liens invalides : AUTH-L09) |
| SIG-L23 | `verify_per_phone_24h` | 30 | 86400 | vérifications par numéro, **partagé** avec `otp/verify` (`OTP_MAX_VERIFY_PER_DAY`) + verrou progressif `OTP_LOCK_*` | F3, F5 | sans objet (plus de code, I-6, I-7 ; liens invalides : AUTH-L09) |
| SIG-L24 | `verify_per_email_24h` | 30 | 86400 | vérifications du code e-mail par adresse normalisée | F2 | sans objet (plus de code, I-6, I-7 ; liens invalides : AUTH-L09) |
| SIG-L25 | `verify_fails_per_ip_1h` | 30 | 3600 | échecs de code d'inscription par adresse IP (clé propre, plus stricte que `OTP_IP_MAX_FAILS` = 100) | F2, F3 | sans objet (plus de code, I-6, I-7 ; liens invalides : AUTH-L09) |
| SIG-L26 | `resend_cooldown` | 1 | 60 | un renvoi par canal par minute | F4 | à revoir : renvoi par identifiant (I-5, AUTH-L07) |
| SIG-L27 | `resends_per_channel` | 3 | 86400 | renvois par canal et par demande | F4 | à revoir : renvoi par identifiant (I-5, AUTH-L07) |
| SIG-L28 | `signup_request_life` | 1 | 86400 | demande purgée 24 h après sa création (codes, adresse, numéro, nom, choix de consentement) | F1 | en vigueur (purge à 24 h inchangée, I-10) |
| SIG-L29 | `assisted_per_agent_1h` | 10 | 3600 | inscriptions assistées par agent (V1, §10) | F7 | inchangé (V1, §10) |
| SIG-L30 | `assisted_per_agent_24h` | 30 | 86400 | inscriptions assistées par agent | F7 | inchangé (V1, §10) |
| SIG-L31 | `assisted_per_organisation_24h` | 200 | 86400 | inscriptions assistées par organisation | F7 | inchangé (V1, §10) |

Statut D-13 (dernière colonne, la spec ne lit que les 4 premières) : « sans objet » = la clé reste dans `SIGNUP_LIMITS` tant que
le tableau et le code doivent rester égaux, mais aucune route d'inscription ne l'applique plus ; SIG-L13 et L14 continuent de
valoir pour `otp/request` sous leurs noms actuels (`OTP_MAX_PER_WINDOW`, `OTP_MAX_REQUESTS_PER_DAY`). « À revoir » = valeur à
remplacer par celle du contrat `auth-mot-de-passe.openapi.json` lors de la contractualisation de `register` (demande SEC-01-R1).

Tranche de numéros (`phoneRangeKey`, E.164 sans ses **3** derniers chiffres, soit 1 000 numéros voisins) :
- faux positifs : des cartes SIM achetées ensemble (famille, coopérative, flotte d'entreprise) tombent souvent dans la même
  tranche ; 10 demandes/heure et 30/jour par tranche (SIG-L03, L04) laissent une session de groupe passer, une campagne de
  masse sur des SIM d'un même lot non ;
- faux négatifs : un attaquant qui contrôle des numéros dispersés sur plusieurs tranches n'est pas freiné ; **depuis D-13,
  le numéro n'est plus prouvé** : l'attaquant choisit librement des numéros dans des tranches différentes, la clé de tranche
  ne freine plus que les scripts naïfs (numéros consécutifs). Les clés par adresse, domaine, IP et préfixe portent désormais
  l'essentiel de la protection de `register` ;
- 3 chiffres plutôt que 2 ou 4 : 100 numéros seraient contournés trop vite, 10 000 regrouperaient des abonnés sans lien (les
  opérateurs attribuent par blocs). Valeur de configuration à ajuster sur les mesures du pilote.

Justification des chiffres :
- **Budget SMS** : estimation de 150 inscriptions/jour (ADR-018) ; un parcours réussi coûte 1 SMS, au plus 4 avec les renvois.
  600/jour = 4 fois la moyenne ; 150/heure absorbe une matinée de campagne. Perte maximale par jour de pompage : 600 SMS
  (ordre de grandeur : quelques dizaines de milliers de francs CFA au tarif MboaSMS, à confirmer). Un attaquant peut épuiser le
  budget et bloquer les inscriptions du jour : risque accepté (disponibilité contre coût), détecté par l'alerte et levé par
  l'exploitation (variable d'environnement, redémarrage). **Pendant le préavis de purge**, le budget est relevé (§11, C11).
- **IP et préfixes** : les réseaux mobiles camerounais sortent par du CGNAT (beaucoup d'abonnés derrière peu d'IPv4). 10/heure
  par adresse laisse une session de groupe de 10 personnes ; un /24 de CGNAT à 30/heure (contrat 0.2.1) bloquerait un jour de
  campagne : 60/heure. En IPv6 un abonné mobile reçoit un /64 entier : le /64 est l'« adresse », le /48 le « préfixe ».
- **Codes** : 6 chiffres, 5 essais, 30 vérifications/jour par numéro : probabilité de deviner sur un jour ≤ 30 / 10^6.
- **Domaine e-mail** : neutralise le domaine attrape-tout de A1 sans gêner les grands fournisseurs (liste en configuration).

Alertes (OPS-02) : budget SMS d'inscription à 80 % (jour) et 100 % (heure) ; budget `otp_new_number` à 80 % ; **conversion**
SMS → F3 réussie < 30 % sur 1 h avec au moins 30 SMS (signature du pompage) ; plus de 50 réponses SIGNUP-RATE en 10 min ; un même
préfixe ou une même tranche au seuil ; rebonds e-mail > 5 % sur 24 h, plaintes > 0,1 %. Métriques sans numéro ni adresse
(étiquettes : étape, règle, famille d'IP seulement).

Passerelle (OPS-01) : `location ~ ^/v1/auth/signup` avec la zone `otp_per_ip` (6 requêtes/min, rafale 3) comme
`/v1/auth/otp/request` (constat C16).

## 5. Énumération et temps constant

1. F1 : valider le format, le pays (SIGNUP-COUNTRY ne dépend que de l'indicatif), incrémenter les compteurs, enregistrer la
   demande, répondre 202 ; l'e-mail part par une file (`outbound_emails`) après la réponse. Aucune lecture de `users`.
2. F2 : contrôler le code, passer l'état, répondre 200 ; le choix du gabarit SMS (compte existant ou non) et l'envoi se font
   après la réponse. Aucune lecture de `users` dans le chemin de la réponse.
3. F3 : seule étape qui révèle l'existence (issue `compte_existant`), après deux preuves.
4. Les 429 des compteurs sont les mêmes pour tous. Le 409 SIGNUP-IDEMPOTENCY ne dépend que de la demande elle-même.
5. Tests (QA-01) : comparer corps, statut et médiane de temps (50 appels, écart < 50 ms) pour : numéro inconnu, numéro avec
   compte, adresse d'un autre compte, numéro ayant déjà eu un essai.

## 6. Essai unique : normalisation, empreintes, poivre

- Numéro : E.164 après `normalisePhone` avec le bloc `phone` du pack pays (longueur nationale contrôlée).
- Numéro **non prouvé** (D-13, Q-MDP-01) : l'empreinte « numéro » n'est écrite qu'à la preuve du numéro (constat C21, S-16).
  Vérifié dans `billing/trial.service.ts` (SEC-05) : `startTrial(user, source, manager)` lit `phone`, `email`, `phone_verified_at`
  et `email_verified_at` sur la ligne `users` verrouillée (`FOR UPDATE`) et ignore les valeurs passées par l'appelant ; aucun
  identifiant prouvé : `essai_indisponible` / `aucun_identifiant_prouve`, rien d'écrit ; un compte qui a déjà sa ligne
  `trial_grants` est refusé quels que soient ses identifiants actuels ; la recherche d'empreinte porte sur **chaque** clé active ;
  l'écriture est un `INSERT ... ON CONFLICT DO NOTHING` (une course perdue rend `essai_deja_utilise`) ; le CHECK de la migration
  028 interdit une ligne sans aucune empreinte (jamais de sentinelle). Preuve tardive : `recordProof(compte, 'phone' | 'email')`
  dans la transaction de la preuve (`otp/verify` aujourd'hui ; `password/reset` par e-mail avec ADR-022), avec la clé **de la
  ligne** (la colonne voisine a été calculée avec elle) ; doublon sous une clé active : rien n'est écrit, essai en cours gardé,
  journal sans identifiant en clair. Les appelants qui créent ou connectent un compte (`otp/verify`, `email/verify`) passent par
  `guardedTrial` (SAVEPOINT) : sans poivre, le compte est créé **sans essai** et l'échec est compté
  (`rf_trial_failures_total{op,kind}`) ; `POST /v1/me/trial` répond 500.
- Adresse prouvée par le reset (ADR-022, attendu) : `password/reset` par lien e-mail pose `email_verified_at` puis
  `recordProof(compte, 'email')`. Effet voulu : l'adresse compte pour l'essai unique et pour le lien d'oubli sans dépendre de
  `SIGNUP_CUTOVER_AT`. Effet à connaître : si l'adresse saisie appartient à un tiers (S-28), son empreinte est rattachée à
  l'essai de ce compte et ce tiers n'aura pas d'essai à son propre nom ; c'est la conséquence de son propre clic, accepté.
- Adresse : `normaliseEmail` d'abord, pour l'adresse gardée (index `lower(email)`, points et sous-adresse gardés) ; depuis la
  revue SEC-01 (M2) elle applique la règle ASCII de `users.email` (`common/text.ts` `isEmailAddress`) et renvoie `null` pour une
  adresse accentuée, IDN, en pleine chasse ou mal formée : **refus 400 avant tout compteur ou empreinte**. Puis `trialEmailKey`
  pour l'empreinte et les compteurs. Effet sur `trialEmailKey` : son code est inchangé ; sur une adresse acceptée par
  `normaliseEmail` (ASCII), ses replis NFKC et IDN n'agissent plus et ne restent qu'en défense en profondeur (clé d'un compteur
  calculée sur la saisie brute, autre appelant).
- Limites connues de `trialEmailKey` (à accepter ou à corriger par configuration, jamais par une règle de pays dans le code) :
  - faux positifs (deux personnes, une seule clé, second essai refusé à tort ; recours : support) : un domaine où `+` n'est pas
    une sous-adresse mais un caractère d'un nom de boîte distinct (`a+b@x` et `a@x` sont deux personnes) ; rare ;
  - faux négatifs (une personne, plusieurs clés) : Google Workspace sur un domaine propre (les points y comptent pour nous mais
    pas pour Google) ; les séparateurs autres que `+` (Yahoo `-`, adresses jetables Fastmail ou iCloud « masquer mon
    adresse ») ; les domaines attrape-tout (chaque adresse est une boîte : freinés par SIG-L07, non repliés) ; les alias de
    domaine d'un même fournisseur (`outlook.com`, `hotmail.fr`, `live.com` restent distincts). Depuis D-13, l'essai coûte une
    adresse e-mail (C20) : ces faux négatifs comptent davantage ; une liste de domaines repliés pourrait venir du pack global
    plus tard (décision architecte).
- Empreinte : `trialFingerprint(type, valeur, poivre)` = HMAC-SHA256, préfixe d'usage `rf-trial-v1`, poivre ≥ 32 octets
  (`TRIAL_HASH_PEPPER`), identifiant de clé `hash_key_id`. Rotation : vérifier avec toutes les clés actives, écrire avec la
  courante ; une ancienne clé reste active tant qu'une empreinte la cite (≤ 24 mois, §12).
- Le poivre ne vit **jamais** en base ni dans les sauvegardes pgBackRest : sans lui, un numéro (10^9 possibilités par pays) se
  retrouve en secondes à partir de son empreinte. Démarrage refusé en production sans poivre ou avec moins de 32 octets (OPS-01, BE-01).
- **État au 2026-12-09 (SEC-05, vérifié)** : poivre déployé sur le serveur le 2026-12-09 (selon l'orchestrateur ; procédure OPS-V2-01,
  `infra/deploy/infomaniak/ensure-trial-pepper.sh`, DEPLOIEMENT §6.8, dont la copie au coffre de l'équipe, non vérifiable depuis le dépôt) ; `billing/trial-fingerprints.ts` exige du base64 **strict et canonique** d'au
  moins 32 octets, refuse une valeur d'exemple, valide `TRIAL_HASH_KEY_ID` ; `config.ts` refuse le démarrage en production si le
  poivre courant **ou une ancienne clé** de `TRIAL_HASH_PEPPERS_PREVIOUS` est inutilisable (une ancienne clé mal formée ferait
  oublier les essais donnés sous elle) ; `infra/deploy/infomaniak/check-env.sh` applique les mêmes règles avant le déploiement.
  Les empreintes réelles commencent avec ce déploiement : la première purge à 24 mois (BE-12 (b)) ne trouvera rien avant décembre 2028.
- Rotation (rappel) : retirer une ancienne clé de `TRIAL_HASH_PEPPERS_PREVIOUS` alors qu'une ligne `trial_grants` la cite rend ses
  essais invisibles (second essai possible) et sa preuve tardive `indisponible` (journalisée) ; aucune vérification automatique ne
  l'empêche : la clé reste tant qu'une ligne la cite (requête `SELECT hash_key_id, count(*) FROM trial_grants GROUP BY 1` au runbook).
- La purge **n'écrit aucune empreinte** (Q-ESSAI-20 : un compte Découverte supprimé a droit à l'essai).

## 7. Usurpation d'e-mail et contenu des messages

- Expéditeur `no-reply@recallfarm.com` : SPF incluant Postmark, DKIM Postmark, DMARC publié (`p=none; rua=...` au départ, puis
  `quarantine` après 2 semaines sans échec légitime, puis `reject`) ; Return-Path Postmark aligné (OPS-01).
- Contenu des codes : texte seul, code, durée de validité, « Ne le donnez à personne, même à un agent RecallFarm » ; aucun lien
  sauf `https://recallfarm.com` ; ni nom ni numéro de la personne dans l'e-mail (minimisation, et l'e-mail part hors du pays : §12).
- SMS `signup_existing_sms` : « Un compte RecallFarm existe déjà pour ce numéro. Si ce n'est pas vous, ignorez ce message. »,
  sans adresse e-mail ni nom.

## 8. Web : CSRF et stockage des jetons

- Pas de cookie de session : l'API est à jeton porteur, pas de CSRF sur les routes authentifiées ; F1 à F4 n'ouvrent une
  session qu'avec deux codes.
- Jetons en mémoire seulement (WEB-02, revue m-10) ; `apps/web/src/api/session.ts` (`localStorage`) **ne doit pas** servir à
  l'inscription ; P1.4 n'a pas d'espace éleveur web : après l'écran de fin, révocation du jeton de rafraîchissement
  (`POST /v1/auth/logout`) et oubli des jetons. P1.5 (ADR-019) : jeton d'accès en mémoire, rafraîchissement par cookie
  `HttpOnly; Secure; SameSite=Strict` sur un chemin dédié ; ce cookie exigera alors une parade CSRF (en-tête personnalisé
  contrôlé ou jeton synchronisé) à décrire dans ADR-019.
- Aucun script ni mesure tierce sur `/inscription` ; CSP de `apps/web/nginx.conf` inchangée ; `Referrer-Policy` actuelle
  (`strict-origin-when-cross-origin`) suffit puisque l'URL ne porte ni id ni code.
- Le web n'envoie jamais `X-RF-Replay` (contrat, n-6).

## 9. Concurrence et idempotence

- F1 rejouée (même id, même corps) : même réponse, **aucun** nouveau code ni compteur incrémenté une seconde fois ; corps
  différent : 409. La comparaison porte sur le corps normalisé (numéro E.164, `normaliseEmail`).
- F3 sur un réseau 2G : si la réponse 201 se perd, la relance reçoit 409 SIGNUP-ALREADY-VERIFIED **sans jeton** (rendre les
  jetons à la relance ferait du code un mot de passe réutilisable). WEB-02 affiche alors « Votre compte est créé. Connectez-vous
  dans l'application avec votre numéro. »

## 10. Inscription assistée par un agent (option n-4 de l'ADR) : décision SEC-01

**Décision : option (a), en V1. Option (b) (préfixes exemptés) rejetée. Au pilote : aucune exemption, aucune route assistée.**

Motifs : une liste de préfixes exemptés est contournable (tout le CGNAT d'un opérateur partage ces préfixes : l'exemption
profiterait à n'importe quel abonné du même opérateur, donc à A1) ; elle ne dit pas *qui* a inscrit. Au pilote, les volumes
tiennent dans les limites (10 inscriptions/heure par adresse, 60 par préfixe) ; les coopératives passent par l'invitation et
l'import (EF-INT-09) qui donnent l'essai à la première vérification de code (BE-02) ou les droits de l'organisation (Q-ESSAI-09).

Spécification de la route V1 (à contractualiser par l'architecte) : `POST /v1/agent/signups` (+ `/{id}/verify`)
- authentifiée : rôle `agent` avec une adhésion **active** à une organisation ; limites **par agent et par organisation**
  (SIG-L29 à L31), jamais par IP ; les SMS comptent dans le budget global (SIG-L18, L19) ;
- l'éleveur prouve son numéro : code SMS reçu sur **son** téléphone et saisi devant l'agent ; e-mail facultatif (beaucoup
  d'éleveurs n'en ont pas ; écart à D-11 point 1 à faire valider par le PO, Q-SEC01-05) ; l'essai est alors ancré sur le numéro seul ;
- consentements recueillis par l'agent : `channel = agent`, puis **SMS de confirmation** à l'éleveur (EF-CON-05) avec le moyen
  de retirer ; CGU lues ou expliquées (case cochée par l'agent avec mention « expliqué par l'agent ») ;
- **aucun jeton de l'éleveur n'est rendu à l'agent** ; l'éleveur se connecte lui-même (application ou USSD) ; l'agent n'obtient
  aucun accès aux données sans partage consenti séparé (`farmer_scope`, EF-CON-02) ;
- audit : `agent_id`, `organisation_id`, `user_id`, horodatage, sans numéro.

## 11. STRIDE de la purge des comptes Découverte (F8)

| # | Menace | Scénario | Parade exigée | Porteur | Preuve attendue |
|---|---|---|---|---|---|
| P-01 | Altération, élévation (A7) | Périmètre trop large (payeur, membre, vétérinaire, plateforme, ferme partagée) | Critères de `purge-decouverte.criteria.json` relus **compte par compte** sous `users FOR UPDATE` + verrou `checkout:<compte>` ; dry-run par défaut ; `--execute` + `--po-approval` + `--backup-label` | DI-02 | QA-05 (un compte par cas `QA-05-*`) |
| P-02 | Altération (A7) | Exécution sans sauvegarde valide, ou reprise sur une sauvegarde périmée | `pgbackrest verify` + âge < 24 h ; reprise au-delà : nouvelle sauvegarde | DI-02, OPS-05 | e2e reprise |
| P-03 | Répudiation (A7) | « Qui a lancé la purge ? » | Audit de la passe : `run_id`, `po_approval_ref`, `backup_label`, `criteria_version` **et `operator_ref`** (qui lance : identifiant d'exploitation, pas de donnée personnelle de l'éleveur) — constat C17 | architecte (spec), DI-02 | Ligne d'audit de la passe |
| P-04 | Divulgation (A8) | Préavis reçu par le nouveau titulaire d'un numéro recyclé | Texte sans donnée (ni nom, ni ferme, ni chiffre) ; **lien d'export sans jeton** : il mène à la connexion par code SMS (un lien porteur d'un jeton donnerait les données au nouveau titulaire) — constat C08 | BB-04, DI-02 | Spec du gabarit : lien sans paramètre d'authentification |
| P-05 | Divulgation | Rapports et journaux de la purge | Dry-run : compteurs seulement ; items : identifiants seulement (spec `audit.personal_data = false`) ; aucun numéro dans les journaux (`maskPhone`) | DI-02 | Spec du rapport |
| P-06 | Déni de service | Pic de SMS du préavis (estimation 35 700, à confirmer par le décompte) et vague d'inscriptions qui suit | Préavis **par vagues** de 3 000 comptes/jour au plus, chaque compte avec son propre délai de 30 jours ; budget SMS du préavis **séparé** du budget d'inscription ; pendant la fenêtre, `SIGNUP_SMS_DAILY_CAP` relevé à 2 000 et `otp_new_number` inchangé (ils ont un compte) — constat C11 | BB-04, OPS-03 | Runbook ; spec ordonnanceur |
| P-07 | Altération | Restauration de la production (sinistre, ≤ 35 jours) qui **ressuscite** des comptes effacés | Après toute restauration de production : rejouer la liste des effacements (`account_purge_items` à `efface`, demandes EF-CON-04 exécutées) avant réouverture — constat C09 | OPS-05, DI-02 | Répétition QA-05-ROLLBACK étendue |
| P-08 | Altération | Retour arrière qui écrase un compte créé depuis avec le même numéro | Spec `rollback` étape 3 (rien d'écrasé, accord écrit de la personne) | DI-02 | QA-05-ROLLBACK |
| P-09 | Élévation | Lancer la purge depuis une route HTTP | Commande d'exploitation seulement (conteneur, rôle applicatif `rf_app`), aucune route | DI-02 | Revue : aucune route |
| P-10 | Divulgation | Sauvegarde dédiée lue ou gardée au-delà de 35 jours | Dépôt pgBackRest chiffré, accès restreint, destruction à J+35 **journalisée** (preuve pour le registre) | OPS-05 | Journal de destruction |
| P-11 | Élévation (IDOR), divulgation | **(SEC-05, F10)** Accuser l'affichage du préavis d'**un autre** compte (faire courir ses 30 jours) ou sonder l'existence d'une passe ou d'un item par les réponses | Contrat `inscription-essai` 0.5.0 : compte **toujours** pris du jeton, jamais du corps (`PurgeNoticeSeenDto` : `run_id` seul, `additionalProperties: false`, UUID v4) ; `UPDATE account_purge_items SET notice_app_at = now() WHERE run_id = $1 AND user_id = <jeton> AND notice_app_at IS NULL` ; 204 dans tous les cas valides (run inconnu, d'un autre, déjà accusé, passe close) ; 30 / h par compte puis 429 ; permis en lecture seule (`TRIAL_OPERATIONS`, `allowed-writes`) ; horodatage = réception par le serveur (une action en file rejouée avec `X-RF-Replay` ne peut pas antidater) | BB-04 (c) | Attendus (`test/purge-notice-seen.e2e-spec.ts`) : run d'un autre compte → 204 et sa ligne inchangée ; run inconnu → 204 ; second appel → `notice_app_at` inchangé ; sans jeton → 401 ; corps avec `user_id` → 422 ; 31e appel de l'heure → 429 ; compte en lecture seule → 204 |
| P-12 | Répudiation, altération | **(SEC-05, F10)** Accusé envoyé sans affichage réel (client qui accuse à la réception, ou session d'une autre personne sur le compte, S-28) : le préavis compte comme remis (`notice.delivery`) et le compte devient effaçable 30 jours plus tard sans que l'éleveur ait vu le message | Mobile : accusé seulement à l'affichage **effectif**, une fois par passe (ME-04, tests de widgets) ; serveur : un accusé ne fait qu'avancer `notice_sent_at`, jamais l'effacement lui-même (accord du PO, `--execute`, critères relus sous verrou) ; `delete_not_before` affiché « pas avant le {date} » (Q-V3-08) ; risque résiduel faible : seule une session du compte peut accuser | ME-04, BB-04, DI-02 | Attendus : widgets ME-04 « reçu non affiché → aucun envoi », « affiché → un envoi » ; spec `recomputeNoticeSentAt` « accusé seul → `notice_sent_at` posé », « aucun canal remis → NULL » |

## 12. Loi camerounaise n° 2024/017 (et Malabo) : lecture de sécurité

Réserve : je m'appuie sur les principes de la loi (consentement, information, finalité, minimisation, durée limitée, sécurité,
droits des personnes, autorisation des transferts) tels que repris au dossier 14 §2 et 15 §4 ; **les articles exacts sont à
confirmer par le DPO ou un juriste** avant la mise en production (SEC-02).

1. **Consentements** : cases séparées, CGU seules obligatoires, cases facultatives non cochées par défaut (contrat
   `SignupConsentsDto`) ; enregistrés à la création du compte avec la version des textes et `channel = web` ; une case non cochée
   n'est jamais un retrait (m-9). Les choix gardés dans `signup_requests` disparaissent avec la demande (24 h).
2. **Information** : la page d'inscription renvoie à la politique de confidentialité, qui doit dire : finalités (compte, essai,
   lutte contre les abus), **empreintes gardées 24 mois** pour l'essai unique, sauvegardes gardées 35 jours, prestataires
   (Postmark pour les e-mails, MboaSMS pour les SMS) et pays de traitement, droits et contact du DPO (EF-CMP-04).
3. **Base légale des empreintes** : intérêt légitime de lutte contre la fraude, **ou**, si la loi ne retient pas l'intérêt
   légitime, exécution du contrat (clause des CGU « un essai par personne, par numéro et par adresse ») ; à trancher par le DPO.
   Une empreinte poivrée reste une donnée personnelle pseudonymisée : elle entre au registre des traitements (EF-CMP-01).
4. **Transferts hors du pays** : Postmark traite les adresses e-mail et les codes aux États-Unis. La loi exige une autorisation
   préalable de transfert (dossier 15 §4, EF-CMP-03) — **constat C02, bloquant pour l'envoi d'e-mails réels**, non pour
   l'intégration du code (aucun e-mail réel sans accord du PO, D-11 point 8). Vérifier aussi la localisation de MboaSMS (Q-SEC01-03).
5. **Préavis de 30 jours** (D-11 point 10) : conforme à l'esprit de la loi (information préalable, droit à la portabilité par
   l'export) ; le préavis est un message de service, pas de la prospection : la mention de l'essai reste informative (« pour
   garder vos données ») ; il est envoyé même sans consentement `messages_sms` (information contractuelle), une seule fois par SMS
   et affiché à chaque ouverture de l'application pendant la fenêtre.
6. **Sauvegarde gardée 35 jours** (Q-ESSAI-19) : acceptable si chiffrée, accès restreint, détruite à l'échéance avec preuve,
   jamais restaurée en production sans rejouer les effacements (P-07), et mentionnée dans la politique de confidentialité.
7. **Mineurs (Q-ESSAI-12)** : voir §14 et Q-SEC01-04.
8. **Notification de violation** (EF-CMP-05) : les tables `signup_requests` (numéro, adresse en clair) et `trial_grants` entrent
   dans le périmètre de la procédure.

## 13. Minimisation et conservation

| Donnée | Où | Contenu | Conservation | Porteur |
|---|---|---|---|---|
| Demande d'inscription | `signup_requests` | numéro, adresse, nom facultatif, langue, choix de consentement, haché du mot de passe (`password_hash`, D-13 I-10 ; colonnes de codes inutilisées), compteurs | **24 h** après création (purge), même si le compte est créé ; le haché du mot de passe ne survit pas à la demande | DI-01, BE-01, BE-MDP-07 |
| Compteurs | Redis | clés par numéro, tranche, adresse normalisée, IP, préfixe | durée de la fenêtre (≤ 24 h) ; recommandé : clés hachées pour l'adresse et le numéro (constat C19) | BE-01 |
| Empreintes d'essai | `trial_grants` | empreintes HMAC, `hash_key_id`, `user_id`, dates ; empreinte du numéro seulement après sa preuve (C21) | **24 mois** après la plus tardive de : fin de l'essai, suppression du compte ; purge périodique **non encore livrée** (SEC-01-R7 ouverte ; attendu BE-12 (b) avec l'index de DI-07) : aujourd'hui gardées sans limite, sans conséquence avant décembre 2028 (premières empreintes réelles : 2026-12-09) | DI-01, BE-01, BE-12 |
| Journal des e-mails | **`outbound_messages` canal `email`** (D-14, migrations 029 et 030 ; `outbound_emails` n'est jamais écrite, Q-V3-05, révisé SEC-05) | **aucune adresse** (la table n'a pas de colonne d'adresse), gabarit, statut, `provider_ref` (id Postmark), `recipient_user_id` ; e-mails d'inscription sans compte : `recipient_phone` = marqueur `'-'` (`NO_RECIPIENT_PHONE`), `recipient_user_id` NULL ; `body` NULL pour tout envoi `sensitive` (liens de confirmation et de réinitialisation) | **aujourd'hui 24 mois** (règle commune du journal, `retention.service.ts`) ; **attendu BE-12 (a)** : 90 jours après `queued_at` (`recipient_user_id` NULL, `recipient_phone` `'***'`, `body` NULL), avis `purge_notice_email` 12 mois (Q-V3-02) ; effacement EF-CON-04 : anonymisé à la suppression du compte | BE-12, DI-07 |
| Activité chez Postmark | compte Postmark (États-Unis) | adresse, sujet, corps (lien compris), événements de remise | réglage du compte Postmark (V-22 de `docs/legal/README.md`, OPS-EM-01) : à fixer à la durée la plus courte compatible avec le diagnostic ; c'est **le seul endroit** où l'adresse d'une demande d'inscription jamais aboutie survit à la purge de 24 h (C18) | OPS-EM-01, devops-sre |
| Jetons de lien | `auth_link_tokens` | haché SHA-256 du jeton, adresse en clair (`email`), `user_id` ou `signup_request_id` | `email_verify` : supprimés avec leur demande (24 h, `purgeSignupRequests` et rejeu d'une demande échue) ; `password_reset` : supprimés 7 jours après leur échéance (`purgeLinkTokens`) ; tous supprimés à l'effacement du compte | BE-MDP-07, BE-MDP-04ter |
| Journal des SMS | `outbound_messages` | existant (`sensitive` : corps non gardé pour les codes) | existant (24 mois, effacement EF-CON-04) | — |
| Journaux applicatifs | Loki | numéro masqué (`maskPhone`), adresse masquée par `apps/api/src/common/text.ts` `maskEmail` (« s\*\*\*@g\*\*\*.com »), id de demande ; jamais de lien ni de mot de passe | rétention Loki existante | BE-01 |
| Purge | `account_purge_runs`, `account_purge_items` | identifiants, motifs, dates, références | durée du registre des traitements (preuve d'effacement), sans donnée personnelle | DI-02 |
| Sauvegarde dédiée | pgBackRest | base complète | **35 jours** puis destruction journalisée | OPS-05 |

L'effacement d'un compte (EF-CON-04, `executeDeletion` extrait par BE-06) doit aussi traiter `signup_requests` (par numéro et
adresse), le journal `outbound_messages` (fait : `recipient_phone` `'***'`, `body` NULL par `recipient_user_id` ou numéro, vérifié dans
`users/retention.service.ts` ; `outbound_emails` n'a rien à traiter, elle n'est jamais écrite), et **garder** `trial_grants` (sans
`user_id` lisible au-delà de l'anonymisation).

## 14. Avis motivés sur les questions Q-ESSAI ouvertes

- **Q-ESSAI-10 (empreintes, 24 mois)** : **d'accord**, aux conditions du §6 et §13 : HMAC à poivre hors base et hors
  sauvegarde, `hash_key_id`, clé d'adresse `trialEmailKey`, purge au plus tard 24 mois après la fin de l'essai ou la suppression
  du compte (la plus tardive), mention dans la politique de confidentialité et au registre, base légale tranchée par le DPO
  (§12.3). 24 mois couvrent la durée de recyclage des numéros par les opérateurs ; plus long serait difficile à justifier.
- **Q-ESSAI-12 (case « 18 ans »)** : **pas de case d'âge séparée au pilote, mais une attestation dans la case CGU** :
  « J'accepte les CGU et la politique de confidentialité. Je suis majeur(e), ou j'agis avec l'accord de mon représentant légal. »
  Motifs : le public est adulte (éleveurs, paiement mobile money qui exige un titulaire majeur) ; ne collecter aucune date de
  naissance (minimisation) ; un âge chiffré « 18 » serait faux si la majorité civile applicable diffère (au Cameroun, elle serait
  de 21 ans selon le droit civil hérité : **à confirmer par le juriste**) et dépend du pays — si un seuil devient nécessaire, il
  viendra du pack pays, jamais du code. Nouvelle version du texte CGU (consentement versionné), à valider par SEC-02 et le PO (Q-SEC01-04).
- **Q-ESSAI-16 (suppression = effacement EF-CON-04)** : **d'accord**. Conditions : l'anonymisation est irréversible (aucune
  table de correspondance gardée hors de la sauvegarde de 35 jours) ; le préavis de 30 jours tient lieu de délai de rétractation
  d'EF-CON-04 ; les journaux anonymisés et les certificats QR restent vérifiables **sans** nom ni numéro du propriétaire (à
  vérifier par SEC-03 sur la page publique de vérification).
- **Q-ESSAI-18 (ferme partagée exclue)** : **d'accord** ; c'est aussi la seule réponse sûre : effacer une ferme partagée retirerait
  des données à un vétérinaire ou une coopérative qui en a un usage légitime et consenti. Le décompte les montre à part
  (`par_motif_exclusion`).
- **Q-ESSAI-19 (sauvegarde 35 jours)** : **d'accord**, aligné sur ADR-012 (les sauvegardes courantes gardent déjà 35 jours) ;
  conditions P-07 (rejeu des effacements après toute restauration de production) et P-10 (destruction journalisée).
- **Q-ESSAI-21 (inscription ou paiement pendant le préavis)** : **d'accord** ; deux ajouts : (1) tout signe d'activité retenu par
  la spécification est relu **dans** la transaction d'effacement (déjà prévu) ; (2) **un éleveur Découverte sans e-mail n'a
  aujourd'hui que le paiement pour garder ses données** (l'inscription du site exige une adresse ; le mobile n'accorde l'essai qu'à
  la création d'un compte) : proposer l'essai **en un geste dans l'application**, numéro déjà prouvé (constat C10, Q-SEC01-01 ; route `POST /v1/me/trial`, maintenue par D-13 I-13).

## 15. Constats classés

Critique ou élevé = intégration bloquée de la tâche porteuse tant que la parade n'est pas livrée et testée.

| ID | Gravité | Constat | Parade | Porteur | Bloque |
|---|---|---|---|---|---|
| C01 | **Élevé** | `POST /v1/auth/otp/request` envoie un vrai SMS à tout numéro d'un pays servi, compte ou non (`auth.service.ts` `requestOtp`), sans budget global ; seules limites : par numéro et 10/min/IP (Nest), 6/min/IP (nginx) : le budget d'inscription (SIG-L19) serait contourné par cette route | SIG-L20 (code leurre au-delà, réponse identique) ; limites par IP et préfixe sur `otp/request` (SIG-L08 à L11 sur clés `otp:`) | BE-01 | Intégration de BE-01 ; mise en ligne ; **SIG-L20 livré par 0bbb10d** (`otp-abuse.ts`), reste à vérifier en recette |
| C02 | **Élevé** | Postmark (États-Unis) reçoit adresses et codes : transfert hors du Cameroun soumis à autorisation préalable (loi 2024/017, EF-CMP-03) | Autorisation de transfert (ou fournisseur hébergé au pays) avant tout e-mail réel ; e-mails minimaux (§7) | PO, DPO (Q-SEC01-03) | **Envoi d'e-mails réels** (pas l'intégration du code) |
| C03 | Moyen | Contrat 0.2.1 : compteur par numéro de F1 partagé avec `otp/request` : 3 inscriptions forgées bloquent 15 min la connexion d'un éleveur sans qu'aucun SMS ne parte | Clés propres à F1 ; seul un SMS envoyé compte dans le compteur partagé (SIG-L13, L14) | architecte, BE-01 | — ; **sans objet depuis D-13** (`register` n'envoie aucun SMS) |
| C04 | Moyen | IPv4 mappée (`::ffff:a.b.c.d`) : un /64 calculé dessus met tout IPv4 dans le même seau (blocage général à 60/h) | `ipRateKeys` (livré, testé) obligatoire pour toute clé IP | BE-01 | — |
| C05 | Moyen | Valeurs 0.2.1 inadaptées au CGNAT (/24 à 30/h) et à IPv6 (/64 traité comme préfixe) | SIG-L08 à L11 (/64 = adresse, /48 = préfixe, 60/h) | architecte | — |
| C06 | Moyen | Adresse non vérifiée d'un autre compte : le vrai titulaire reçoit SIGNUP-EMAIL-TAKEN (squattage) | Preuve > saisie non prouvée ; conservé par D-13 (I-8) | architecte, PO | — (Q-SEC01-02) |
| C07 | Moyen | Course sur le compteur d'essais (`verifyOtp` lit puis `save`) : plus de 5 essais par code en parallèle ; borné aujourd'hui par `otp:verday` (30/jour, `INCR` atomique) | Compteurs atomiques et consommation atomique pour l'inscription (S-07, S-08) ; corriger aussi `verifyOtp`/`confirmOtp` | BE-01 | — |
| C08 | Moyen | Préavis vers des numéros recyclés : un lien d'export porteur d'un jeton livrerait les données | Lien sans jeton, connexion par code ; texte sans donnée | BB-04, DI-02 | Exécution réelle de la purge |
| C09 | Moyen | Restauration de production ≤ 35 jours : comptes effacés ressuscités | Rejeu des effacements après restauration (runbook) | OPS-05, DI-02 | Exécution réelle de la purge |
| C10 | Moyen | Éleveur Découverte actif sans e-mail : aucun chemin d'essai pour garder ses données | Essai en un geste dans l'application pendant le préavis | PO (Q-SEC01-01) | Préavis |
| C11 | Moyen | Préavis de masse (estimation 35 700 SMS) et vague d'inscriptions : budget de 600/jour dépassé, inscriptions bloquées | Vagues ≤ 3 000/jour, budget du préavis séparé, budget d'inscription relevé pendant la fenêtre | BB-04, OPS-03 | Préavis |
| C12 | Faible | Codes OTP hachés avec `JWT_ACCESS_SECRET` (`auth.service.ts` `hash`) : un secret, deux usages ; une rotation JWT invalide les codes en vol | Clé dérivée dédiée (HKDF, étiquette `rf-signup-code-v1`) pour les codes d'inscription | BE-01 | — |
| C13 | Faible | `confirmOtp` (suppression du compte) appelé sans IP (`users.controller.ts`) : pas de plafond d'échecs par IP | Passer `req.ip` | backend-elevage | — |
| C14 | Faible | Motif du contrat `^\+[1-9][0-9]{6,14}$` (7 chiffres) ≠ code `E164` (8 chiffres au moins) | Aligner le contrat sur `{7,14}` | architecte | — |
| C15 | Faible | Jeton de rafraîchissement de 30 jours émis au web sans usage en P1.4 | Révocation après l'écran de fin | WEB-02 | — |
| C16 | Faible | Passerelle : aucune `limit_req` sur `/v1/auth/signup*` (seulement la zone générale 20 r/s) | Zone `otp_per_ip` | OPS-01 | — |
| C17 | Faible | Spécification de purge : audit sans identité de l'opérateur | `operator_ref` dans `audit.fields` | architecte | — |
| C18 | Faible | **(réécrit SEC-05)** Adresse et numéro des demandes d'inscription jamais abouties gardés au-delà de la demande (24 h) par le journal des e-mails. La parade d'origine visait `outbound_emails`, qui n'est **jamais écrite** (D-14, Q-V3-05) : le journal réel est `outbound_messages` canal `email` | **Vérifié** : la table n'a aucune colonne d'adresse ; un e-mail d'inscription (`auth_email_verify`, `auth_account_exists`) y est écrit avec `recipient_phone` = `'-'` et `recipient_user_id` NULL (`SignupService.deliver`), `body` NULL (`sensitive`) ; les lignes plus anciennes qui portaient le numéro saisi sont anonymisées (`'***'`) par `purgeSignupRequests` avant la suppression des demandes ; les jetons `email_verify` (adresse en clair) partent avec la demande. **Reste** : (1) durée du journal e-mail 24 mois au lieu de 90 jours (Q-V3-02) : BE-12 (a), attendu ; (2) l'adresse survit chez Postmark (activité, corps du message) : durée à régler dans le compte (V-22, OPS-EM-01) | BE-12, DI-07, devops-sre (OPS-EM-01) | — |
| C19 | Info | Clés Redis en clair (numéro, adresse) | Clés HMAC (même poivre ou clé dérivée) | BE-01 | — |
| C20 | Moyen | D-13 : numéro non prouvé, l'essai ne coûte plus qu'une adresse e-mail (S-15) | Aucun SMS vers un numéro non prouvé ; `trialEmailKey` ; SIG-L07 ; alerte de conversion ; abus résiduel accepté tant que l'essai ne coûte que de la capacité | architecte, PO (Q-MDP-01), BE-MDP-07 | — |
| C21 | Moyen | D-13 : l'empreinte du numéro d'une victime, posée par un tiers, lui refuse l'essai ou l'inscription (S-16) | **Volet essai clos (SEC-05, vérifié)** : empreinte du seul identifiant prouvé, relu sous verrou (`billing/trial.service.ts`), e2e S-16 verts (§3) ; aucun SMS vers le numéro d'un compte du site (NT-01). **Volet inscription : non clos, devenu C22** | architecte, PO (Q-MDP-01), BE-MDP-07, BB-01 | — |
| C22 | Moyen | **(SEC-05, S-16 (c))** Un numéro saisi par un tiers sur le site prive son titulaire de tout accès par ce numéro : inscription du site 409 SIGNUP-PHONE-TAKEN, code SMS leurre puis 401 dans l'application. La parade « passage par le support » (Q-MDP-01 point 4) n'existe pas : aucune route ni commande ne libère un numéro (seules `accounts:set-email` et `accounts:password-link` existent) ; il faudrait une requête SQL manuelle, sans audit ni message au compte du tiers. L'e2e S-16 libère le numéro par l'effacement demandé **par le tiers lui-même** | Commande d'exploitation `accounts:release-phone` (nom à fixer par l'architecte) : dry-run par défaut, `--operator`, réservée à un compte **du site** à numéro non prouvé, numéro remplacé par un pseudonyme (forme de `supprime:<id>`), liens et sessions du compte inchangés (il garde sa connexion par adresse), e-mail et message dans l'application au compte, ligne d'audit sans numéro ; runbook de vérification de l'identité du demandeur (preuve de possession du numéro : appel ou SMS entrant depuis ce numéro). À terme : « la preuve l'emporte » aussi pour le numéro (Q-V3-03) | architecte (contrat), backend-elevage, devops-sre (runbook) ; Q-SEC05-01 | Ouverture de l'inscription au public (`SIGNUP_CUTOVER_AT`) ; ne bloque pas la vague 3 |
| C23 | Faible | **(SEC-05, S-26)** Oracle d'existence d'un numéro par le 409 SIGNUP-PHONE-TAKEN de `email/verify` (après preuve d'une boîte et le mot de passe de la demande), sans métrique ni alerte | Accepté (contrat) ; métrique `rf_signup_conflicts_total{rule}` (sans numéro) et alerte OPS-02 sur un taux anormal de PHONE-TAKEN | backend-elevage, OPS-02 | — |
| C24 | Moyen | **(SEC-05, S-28, ADR-022)** Le reset par lien e-mail prouve l'adresse : un compte importé ou invité sans aucune preuve, dont l'adresse saisie appartient à un tiers, devient connectable par ce tiers (avant ADR-022 : 403 AUTH-EMAIL-UNVERIFIED). Extension de l'acceptation de Q-MDP-18, avec le préavis de purge par e-mail comme déclencheur probable | SMS « mot de passe changé » vers le numéro d'un compte `hors_site` à chaque reset (permis par Q-MDP-01bis) ; audit `email_proven_by_reset` ; décision de l'architecte sur Q-SEC05-02 ; e2e correspondant | architecte, BE-MDP-04bis | — (non bloquant : la parade principale, l'avertissement du vrai titulaire, est demandée avant l'envoi réel du préavis de purge par e-mail) |
| C25 | Faible | **(SEC-05, S-29)** `accounts:set-email` change l'adresse sans remettre `email_verified_at` à NULL : la preuve couvre une adresse jamais prouvée | Après la fusion d'ADR-022 seulement : `email_verified_at = NULL` au changement (l'origine garde le filtre des SMS) ; spec | backend-elevage (après BE-MDP-04bis) | — |
| C26 | Faible | **(SEC-05, S-27)** `database/email-proof-writers.spec.ts` ne reconnaît pas un écrivain par liste de colonnes d'`INSERT` (`INSERT INTO users (id, ..., email_verified_at, ...) VALUES (...)` : non détecté, sondé le 2026-12-09) ; `signup.service.ts` n'est attrapé que par son `UPDATE signup_requests SET ... email_verified_at`. Or le seul écrivain de `account_origin = 'site'` prévu par ADR-022 est un `INSERT` | Motif « colonne nommée dans la liste d'un `INSERT INTO users (...)` » dans les deux specs d'écrivains (`email_verified_at` et `account_origin`), avec un cas de test qui le prouve | BE-MDP-04bis | — |
| C27 | Info | **(SEC-05)** Textes périmés qui contredisent le code ou ADR-022 : en-tête de `billing/trial-fingerprints.ts` (« sans poivre, essai_indisponible » : le code **lève**) ; description de `POST /v1/auth/password/forgot` dans `auth-mot-de-passe` 0.3.0 (« nouvelle colonne d'origine (migration évitable) » écartée, alors qu'ADR-022 l'adopte ; la règle d'envoi par `SIGNUP_CUTOVER_AT` reste juste, `x-account-origin.not_affected`) | Corriger les deux textes | backend-economie-reseau, architecte | — |

## 16. Tests négatifs attendus (BE-01, QA-01, DI-02, QA-05)

- Non-énumération (§5) ; mêmes 429 avec et sans compte.
- Brute force : 6e code faux → SIGNUP-EXPIRED ; 20 essais simultanés → au plus 5 comparés ; 31e vérification du jour → 429.
- Rejeu : F3 deux fois en parallèle → un 201, un 409 sans jeton ; ancien code après `resend` → 401 ; F1 rejouée → aucun e-mail.
- Pompage : 11e F1 d'une tranche dans l'heure, 21e d'un domaine non exempté, budget horaire et journalier atteints → 429 et
  aucun envoi au simulateur ; `otp/request` vers un numéro inconnu au-delà de SIG-L20 → `{sent:true}` sans SMS.
- Blocage ciblé : 3 F1 avec le numéro d'un compte puis `otp/request` → code envoyé (C03).
- Essai unique : variantes de `trialEmailKey` et numéro d'un essai passé → `essai_deja_utilise` ; compte Découverte purgé qui se
  réinscrit → essai accordé.
- IP : `::ffff:a.b.c.d` et `a.b.c.d` comptés ensemble ; deux IPv4 de /24 différents jamais ensemble.
- Web : aucun accès au stockage du navigateur ; pas d'id dans l'URL ; `X-RF-Replay` jamais envoyé.
- Purge : un compte par cas `QA-05-*` ; lien du préavis sans jeton ; aucune empreinte écrite ; restauration puis rejeu des
  effacements.
- **Ajouts SEC-05 (vague 3)** — existants : S-16 (essai) par `trial-starter.e2e`, `entitlements-v2-028.e2e`, `me-trial.e2e`,
  `signup.e2e` et filtre des SMS du compte du site par `messaging-unproven.e2e` (lus et vérifiés ; verts à la fusion f0eb088, non
  relancés par SEC-05 faute de base de test attribuée) ; specs unitaires `trial.service.spec`,
  `trial-fingerprints.spec`, `email-proof-writers.spec`, `signup.service.spec`, `trial-starter.spec`, `me-trial.controller.spec`,
  `signup-identity.spec`, `retention.signup-purge.spec` (147 tests, relancés le 2026-12-09). Attendus des tâches de la vague 3 :
  - ADR-022 (BE-MDP-04bis, DI-06) : prédicat par l'origine (4 combinaisons) ; compte du site sans preuve d'adresse **toujours filtré** ;
    déclencheur qui refuse `UPDATE users SET account_origin` ; reset d'un compte importé → preuve posée, rappel SMS en file, code SMS
    accepté ; lien d'exploitation → aucune preuve ; spec des écrivains d'`account_origin` qui détecte un `INSERT` (C26) ;
  - F10 (BB-04 (c)) : run d'un autre compte → 204 sans effet ; run inconnu → 204 ; second accusé → horodatage inchangé ; champ inconnu
    → 422 ; sans jeton → 401 ; 31e appel de l'heure → 429 ; en lecture seule → 204 (P-11) ;
  - BE-12 : ligne e-mail à J+89 intacte, à J+91 anonymisée ; `purge_notice_email` gardé 12 mois ; empreinte d'un compte supprimé gardée
    à 23 mois, supprimée à 25 (C18, §13).
  - Manquants (à créer avec leurs parades) : commande de libération d'un numéro (C22) ; métrique des 409 PHONE-TAKEN (C23) ; SMS
    « mot de passe changé » au reset d'un compte `hors_site` (C24) ; `set-email` remet la preuve à NULL (C25).
