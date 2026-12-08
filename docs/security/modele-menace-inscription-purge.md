# Modèle de menaces : inscription en libre service, essai et purge des comptes Découverte (P1.4, SEC-01)

> **Partiellement périmé par D-13 (I-1 à I-15).** L'inscription par deux codes (e-mail puis SMS) est remplacée par un mot de
> passe et un lien e-mail, sans SMS (`docs/plan/decisions/D-13-connexion-mot-de-passe.md`, « Impact sur ADR-018 »).
> **Numéro non prouvé à l'inscription : voir Q-MDP-01.** S-15 et S-16 dans leur version du 2026-12-05 ne valent plus (réécrits
> ci-dessous) ; la colonne « Statut D-13 » du §4 dit quelles limites restent en vigueur. Les parties purge (§11), loi (§12) et
> conservation (§13) restent valables.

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
| S-16 | Usurpation, déni de service (A5) | **(révisé D-13)** Essai d'une victime consommé **avec son numéro** : un tiers s'inscrit avec le numéro d'autrui (non prouvé) et sa propre adresse ; l'empreinte « numéro » de l'essai est écrite, la victime reçoit ensuite 409 SIGNUP-PHONE-TAKEN ou `essai_deja_utilise`, et les SMS du compte du tiers pourraient partir vers elle | **Constat C21** : tant que `phone_verified_at` est nul, **l'empreinte d'essai n'est écrite que pour l'adresse** (l'empreinte du numéro l'est à la preuve du numéro) ; un numéro non prouvé ne bloque pas une personne qui le prouve (même règle que S-17 : la preuve l'emporte) ; aucun SMS vers un numéro non prouvé ; d'ici là, passage par le support (Q-MDP-01) | architecte, PO (Q-MDP-01), BE-MDP-07 | e2e : inscription avec le numéro d'un tiers, puis inscription du vrai titulaire : essai accordé |
| S-17 | Usurpation (A5) | Adresse **non vérifiée** saisie par un tiers sur son propre compte (`users.email`) : le vrai titulaire reçoit 409 SIGNUP-EMAIL-TAKEN | **Constat C06** : une preuve l'emporte sur une saisie non prouvée (adresse détachée de l'autre compte, journal, message à ce compte) ; conservé par D-13 (I-8, au clic du lien) | architecte, PO | Q-SEC01-02 |
| S-18 | Usurpation (A5) | Faux e-mails « RecallFarm » (hameçonnage du code) | SPF, DKIM (Postmark), DMARC `p=none` avec rapports puis `quarantine` puis `reject` ; e-mails **texte seul, sans lien** autre que `https://recallfarm.com` ; texte « RecallFarm ne vous demandera jamais ce code » (e-mail et SMS) | OPS-01, MP-03 | Contrôle DNS (dig) ; gabarits relus par SEC-02 |
| S-19 | Altération (A5) | Injection d'en-tête ou de HTML dans l'e-mail par `full_name` | `full_name` jamais dans un en-tête ni dans le corps des e-mails de code ; corps texte seul (`TextBody`) | IN-01, IN-02 | Spec de l'adaptateur |
| S-20 | Divulgation (A6) | Vol des jetons sur le web | **Jetons en mémoire seulement**, jamais `localStorage`/`sessionStorage`/cookie lisible ; P1.4 : rien à garder après l'écran de fin, le jeton de rafraîchissement est révoqué (`POST /auth/logout`) une fois l'écran de fin affiché (constat C15) ; aucun script tiers sur `/inscription` ; CSP actuelle (`script-src 'self'`, `frame-ancestors 'none'`) gardée | WEB-02 | Vitest : aucun accès au stockage ; Playwright : `localStorage` vide après F3 |
| S-21 | Usurpation (CSRF) | Une page tierce déclenche F1 avec les données d'une victime | API à jeton porteur (aucun cookie de session) : pas de CSRF sur les routes authentifiées ; F1 exige `Content-Type: application/json` (pré-vol CORS, `CORS_ORIGINS` liste fermée) ; une F1 forgée n'aboutit pas sans les codes | — | e2e : `text/plain` refusé (415 ou 422) |
| S-22 | Divulgation | Identifiant de demande prévisible ou fuite par l'URL | UUID v4 par `crypto.randomUUID()` (jamais `Math.random`) ; l'id et les codes ne sont **jamais** dans l'URL de la page (`/inscription` sans paramètre), donc jamais dans `Referer` ni l'historique | WEB-02 | Test : `crypto.randomUUID` appelé ; URL sans id |
| S-23 | Altération | IP forgée par `X-Forwarded-For` pour contourner les limites | Existant : `TRUST_PROXY_HOPS` explicite, nginx réécrit `X-Forwarded-For` ; clés par `ipRateKeys` (IPv4 mappée traitée comme IPv4 : constat C04) | BE-01 | Spec livrée (`ipRateKeys`) ; e2e existant `trust-proxy` |
| S-24 | Répudiation | « Je n'ai jamais accepté les CGU » ; « ce n'est pas moi qui ai créé ce compte » | Consentements horodatés et versionnés `channel = web` à F3 (EF-CON-01) ; audit `signup` (id de demande, issue, sans numéro ni adresse) | BE-01, BE-04 | e2e : lignes `consents` et `audit_log` après F3 |
| S-25 | Élévation (F7) | Un agent crée des comptes en série ou garde la session de l'éleveur | §10 : route authentifiée, quotas par agent, aucun jeton de l'éleveur rendu à l'agent, aucun accès aux données sans partage consenti | V1 | — |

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
| Empreintes d'essai | `trial_grants` | empreintes HMAC, `hash_key_id`, `user_id`, dates ; empreinte du numéro seulement après sa preuve (C21) | **24 mois** après la plus tardive de : fin de l'essai, suppression du compte ; purge périodique | DI-01, BE-01 |
| Journal des e-mails | `outbound_emails` | destinataire, gabarit, statut, id fournisseur ; **jamais de secret** (code, lien de confirmation ou de réinitialisation : `body` NULL) | **90 jours après `queued_at`**, puis purge de la ligne ; exception : avis de préavis de purge gardés **12 mois** (Q-ESSAI-22, tranchée par le PO le 2026-12-08) ; destinataire anonymisé plus tôt à la suppression du compte (EF-CON-04) | DI-01, IN-01, BE-06 |
| Journal des SMS | `outbound_messages` | existant (`sensitive` : corps non gardé pour les codes) | existant (24 mois, effacement EF-CON-04) | — |
| Journaux applicatifs | Loki | numéro masqué (`maskPhone`), adresse masquée par `apps/api/src/common/text.ts` `maskEmail` (« s\*\*\*@g\*\*\*.com »), id de demande ; jamais de lien ni de mot de passe | rétention Loki existante | BE-01 |
| Purge | `account_purge_runs`, `account_purge_items` | identifiants, motifs, dates, références | durée du registre des traitements (preuve d'effacement), sans donnée personnelle | DI-02 |
| Sauvegarde dédiée | pgBackRest | base complète | **35 jours** puis destruction journalisée | OPS-05 |

L'effacement d'un compte (EF-CON-04, `executeDeletion` extrait par BE-06) doit aussi traiter `signup_requests` (par numéro et
adresse), `outbound_emails` (destinataire), et **garder** `trial_grants` (sans `user_id` lisible au-delà de l'anonymisation).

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
| C18 | Faible | Destinataires des e-mails de demandes jamais abouties gardés 24 mois | **Clos** : toutes les lignes d'`outbound_emails` purgées 90 jours après `queued_at`, avis de préavis 12 mois (PO, 2026-12-08, Q-ESSAI-22) | DI-01, IN-01 | — |
| C19 | Info | Clés Redis en clair (numéro, adresse) | Clés HMAC (même poivre ou clé dérivée) | BE-01 | — |
| C20 | Moyen | D-13 : numéro non prouvé, l'essai ne coûte plus qu'une adresse e-mail (S-15) | Aucun SMS vers un numéro non prouvé ; `trialEmailKey` ; SIG-L07 ; alerte de conversion ; abus résiduel accepté tant que l'essai ne coûte que de la capacité | architecte, PO (Q-MDP-01), BE-MDP-07 | — |
| C21 | Moyen | D-13 : l'empreinte du numéro d'une victime, posée par un tiers, lui refuse l'essai ou l'inscription (S-16) | Empreinte du numéro écrite à la preuve du numéro seulement ; la preuve l'emporte sur un numéro non prouvé ; support en attendant | architecte, PO (Q-MDP-01), BE-MDP-07 | — |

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
