# D-13 — Connexion par identifiant et mot de passe

- **Date** : 2026-12-06
- **Décideur** : propriétaire du produit (PO), décision écrite transmise par l'orchestrateur.
- **Statut** : **TRANCHÉE**. Contrat : `docs/contracts/auth-mot-de-passe.openapi.json` 0.1.0 ; ADR : `docs/adr/ADR-020-mots-de-passe-et-liens-par-e-mail.md`.
- **`apps/api/openapi.json`** : non modifié à dessein. Le contrôle CI « Contrat OpenAPI à jour » le régénère depuis le code (`npm run openapi && git diff --exit-code`) : des routes écrites à la main avant leur code rendraient la CI rouge. Le fragment y est fusionné par `export-openapi.ts` dans le commit qui livre les routes (BE-MDP-03 ; `mergeFragment` refuse une opération absente, vérifié).
- **Exigences** : EF-AUT-01 (connexion ; le dossier v2.2 dit « par code » : à mettre à jour), EF-CON-01 (consentements à l'inscription), EF-ABO-01 / RG-ABO-01 (essai, inchangés).

## Contexte
Les SMS de MboaSMS sont bloqués (D-12) ; Postmark n'envoie encore qu'aux adresses `@recallfarm.com` (approbation en attente). Les deux
administrateurs (`platform_admin`) doivent pouvoir se connecter vite. Le PO remplace les codes à usage unique par un mot de passe.

## Décision
1. **Connexion** : l'utilisateur tape son **numéro de téléphone OU son adresse e-mail**, puis son **mot de passe** (`POST /v1/auth/login`).
2. **Inscription sur le site** : téléphone + e-mail + mot de passe (+ nom, pays déduit de l'indicatif, consentements séparés d'ADR-018).
   Le compte est **confirmé par un lien envoyé par e-mail** (`POST /v1/auth/register` puis `POST /v1/auth/email/verify`). Plus aucun code
   SMS ni code e-mail à l'inscription. **L'essai de 5 jours (D-11) démarre à la confirmation** ; logique d'essai, lecture seule et quotas
   d'ADR-018 inchangées.
3. **Mot de passe oublié** : lien de réinitialisation envoyé par e-mail (`/v1/auth/password/forgot`, `/v1/auth/password/reset`).
4. **Changement connecté** : ancien + nouveau mot de passe (`POST /v1/me/password`).
5. **Portée et ordre de livraison** : (1) console d'administration (`/admin/login`), (2) inscription et connexion sur le site,
   (3) application mobile.

## Sort de `/v1/auth/otp/*` (décision de l'architecte, à confirmer par le PO : Q-MDP-02)
Les codes ne sont **plus le mode de connexion proposé** par les interfaces. Les routes sont **conservées, marquées `deprecated`**, pour trois
raisons : (a) les applications mobiles déjà installées ne savent se connecter que par code (375 comptes) ; les couper avant la mise à jour
mobile enfermerait dehors des éleveurs qui ont des données hors ligne non synchronisées ; (b) la plupart de ces comptes n'ont **pas
d'adresse e-mail** : sans code SMS, ils n'auraient aucun moyen de créer ou de retrouver un mot de passe ; (c) `DELETE /v1/me {otp_code}`
utilise la même preuve.

Restrictions immédiates (contrat, `x-changes-to-existing`) :
- un code ne connecte **jamais** un compte dont le numéro n'a pas été prouvé (`users.phone_verified_at` nul : comptes créés par le site) ;
  réponse identique à un code faux (pas d'oracle) ;
- le canal `email` de D-12 est **coupé** (`OTP_EMAIL_ENABLED=false`) dès que les deux administrateurs ont un mot de passe : un lien de
  réinitialisation donne déjà le même pouvoir à la boîte mail ;
- la console et le site retirent l'écran de code dès que la connexion par mot de passe est en production.

Retrait (`AUTH_OTP_LOGIN=off`, `/v1/auth/otp/verify` répond 422 `BUSINESS_RULE`, `details.rule = AUTH-OTP-RETIRED`, message « Mettez à
jour l'application ») quand **toutes** ces conditions sont vraies : version mobile avec mot de passe publiée et imposée comme version
minimale (mécanisme MS-05) ; au moins 90 % des comptes actifs sur 30 jours ont un mot de passe ; un chemin de récupération existe pour les
comptes sans e-mail (code SMS de récupération une fois l'expéditeur validé, ou support). D'ici là, `/v1/auth/otp/*` reste le chemin des
anciennes applications et la **récupération** des comptes sans e-mail.

## Comptes existants (375, créés par code SMS, presque tous sans e-mail)
La migration ne touche aucun mot de passe : `password_hash` est nul pour tous. `phone_verified_at` est rempli pour les comptes déjà
prouvés (`otp_verified = true`).

| Cas | Chemin |
|---|---|
| Administrateur avec adresse (les 2 `platform_admin`) | `accounts:password-link` sur le serveur (lien à usage unique, 30 min, affiché une fois), puis choix du mot de passe sur la page du lien. Aucun e-mail nécessaire. Ensuite connexion par numéro ou e-mail. |
| Compte avec adresse, sans mot de passe | « Mot de passe oublié » : le lien part à l'adresse du compte (quand Postmark est approuvé). La connexion d'un compte sans mot de passe répond comme un mot de passe faux, avec le texte « Pas encore de mot de passe ? Utilisez « Mot de passe oublié ». » |
| Compte sans adresse (la plupart) | L'application mobile actuelle continue par code SMS. La nouvelle version propose, après une connexion par code, « Créer mon mot de passe » (`POST /v1/me/password` sans ancien mot de passe, permis seulement si le compte n'en a pas et si la session vient d'une connexion de moins de 15 min) et « Ajouter mon adresse e-mail » (`POST /v1/me/email`, lien de confirmation). |
| Compte suspendu ou clôturé | Inchangé : refusé (403 après un mot de passe juste seulement). |

**Attestation du numéro d'un compte de plateforme** : les 2 `platform_admin` ont `otp_verified = false` (`phone_verified_at` reste nul après la migration). `accounts:password-link --execute --operator <nom> --attest-phone` pose `phone_verified_at = now()` dans la transaction du lien : l'exploitant atteste le numéro d'un compte de plateforme identifié par le PO ; l'audit porte `attested_phone` et l'opérateur.

## Impact sur ADR-018 / fragment inscription-essai
Fragment lu : `docs/contracts/inscription-essai.openapi.json` 0.3.0, branche `feat/P1.4-essai-architecte` (916f28f, non fusionnée, non
modifiée ici). ADR-018 doit être révisée par l'architecte lors de sa fusion ; liste exacte des changements :

| # | ADR-018 / fragment 0.3.0 | Devient (D-13) |
|---|---|---|
| I-1 | Ligne « Preuve à l'inscription » : **deux codes, e-mail d'abord**, étapes 1 à 3 | **Un mot de passe + un lien e-mail**. Aucun SMS à l'inscription : le numéro n'est **pas prouvé** (`phone_verified_at` nul ; risque et parade : Q-MDP-01). |
| I-2 | `POST /v1/auth/signup` (`Signup_request`, 202 `codes_envoye`, `channels: ["email"]`, `dev_codes`) | `POST /v1/auth/register` (`Auth_register`) : même `id` client (idempotence, 409 `SIGNUP-IDEMPOTENCY`), mêmes `phone`, `email`, `full_name`, `locale`, `consents`, **plus `password`** ; 202 `lien_envoye`, `dev_link` hors production. L'empreinte d'idempotence exclut le mot de passe (celui de la première demande est gardé). |
| I-3 | `POST /v1/auth/signup/{id}/verify-email` (code e-mail, puis SMS) | **Supprimé.** Remplacé par `POST /v1/auth/email/verify {token}`, qui crée le compte. |
| I-4 | `POST /v1/auth/signup/{id}/verify` (code SMS, ouvre la session, issues `compte_cree`, `compte_existant`, `essai_deja_utilise`) | **Supprimé.** `email/verify` rend `status = compte_cree` et `trial = essai_demarre` ou `essai_deja_utilise`, **sans ouvrir de session** (l'utilisateur se connecte avec son mot de passe ; un scanner de liens ne reçoit jamais de jeton). **L'issue `compte_existant` disparaît** : sans preuve du numéro, une inscription ne se rattache jamais à un compte existant ; numéro déjà pris : 409 `SIGNUP-PHONE-TAKEN` (révélé à la seule personne qui contrôle la boîte, après le lien). |
| I-5 | `POST /v1/auth/signup/{id}/resend {channel}` | `POST /v1/auth/email/resend {identifier}` : renvoi du lien d'une inscription en attente ; ancien lien révoqué ; 202 identique. |
| I-6 | Codes à 6 chiffres hachés, 10 min, 5 échecs par étape (SIG-L22) | Jeton de lien de 32 octets aléatoires, haché SHA-256, usage unique, **24 h** pour la confirmation ; plus de compteur d'échecs par demande (force brute impossible), limite d'échecs par IP (AUTH-L09). |
| I-7 | Limites SIG-L13 à L20 (SMS de l'inscription), SIG-L22 à L25 | **Sans objet** à l'inscription (aucun SMS). SIG-L01 à L12 (numéro, tranche, adresse, domaine, IP, préfixe, budget e-mail) **restent** sur `register`. |
| I-8 | « Adresse non prouvée d'un autre compte : la preuve l'emporte » (Q-SEC01-02, numero provisoire ; « Q-ESSAI-23 » dans la version initiale de D-13, numero de la branche SEC-01 qui designe sur main une autre question) | Conservé : au clic du lien, une adresse posée sans preuve sur un autre compte en est retirée (journal) ; adresse vérifiée ailleurs : 409 `SIGNUP-EMAIL-TAKEN`. |
| I-9 | Erreurs `SignupCodeErrorView` (`SIGNUP-CODE`, `SIGNUP-EXPIRED`), `SIGNUP-STEP`, `SIGNUP-ALREADY-VERIFIED` | Remplacées par `AUTH-LINK-INVALID` (lien inconnu, expiré, déjà utilisé : une seule règle). `SIGNUP-IDEMPOTENCY`, `SIGNUP-COUNTRY`, `SIGNUP-RATE`, `SIGNUP-EMAIL-TAKEN` gardées. Nouvelles : `SIGNUP-PHONE-TAKEN`, `AUTH-PASSWORD-POLICY`. |
| I-10 | Table `signup_requests` (migration 024, DI-01) : colonnes de codes `email_code_*`, `sms_code_*`, `step` | Migration 026 : **ajoute `password_hash`** (nullable) ; les colonnes de codes deviennent inutilisées (gardées, pas de migration destructive ; retrait éventuel plus tard avec plan de retour). Purge à 24 h inchangée (le haché du mot de passe ne survit pas à la demande). |
| I-11 | `users.email_verified_at` (023) | Inchangé, posé au clic du lien (inscription, changement d'adresse, ou réinitialisation reçue par e-mail). |
| I-12 | « l'existence n'est révélée qu'après les deux codes » | « l'existence n'est révélée qu'après le lien » : `register`, `forgot`, `resend` répondent pareil dans tous les cas. Adresse déjà inscrite : e-mail « Vous avez déjà un compte » au lieu du lien. |
| I-13 | `POST /v1/me/trial` (Q-SEC01-01, numero provisoire ; « Q-ESSAI-22 » dans la version initiale de D-13, meme raison), `GET /v1/countries`, `GET /v1/legal/texts`, `GET /v1/subscriptions/current`, essai, lecture seule, `held[]`, purge | **Inchangés.** |
| I-14 | `x-changes-to-existing` « POST /v1/auth/otp/verify : un compte créé par ce chemin reçoit l'essai » | Inchangé pour les anciennes applications ; plus aucun compte créé par code pour un numéro non prouvé. |
| I-15 | Web (WEB-01, branche `feat/P1.4-web`, `apps/web/src/api/signup.ts`) : parcours à trois étapes | À refaire : un formulaire (avec mot de passe) puis « Vérifiez votre boîte mail », page `/compte/confirmer`. |

## Tâches par agent (dépendances entre crochets)
Phase 1 — console :
- **BE-MDP-01** (backend) migration `1761500000025-PasswordAuth` (ADR-020 « Données ») [023 fusionnée : Q-MDP-08] ; revue de l'architecte.
- **BE-MDP-02** (backend) hachage scrypt et politique (liste `docs/contracts/mots-de-passe-courants.json` copiée, test d'égalité), 100 % des branches.
- **BE-MDP-03** (backend) `POST /auth/login`, limites AUTH-L01 à L06, garde `password_changed_at`, `GET /me` enrichi, fragment branché dans `export-openapi.ts` (liste de fragments) [BE-MDP-01, 02].
- **BE-MDP-04** (backend) `forgot`, `reset`, `auth_link_tokens`, modèles d'e-mail [BE-MDP-03].
- **BE-MDP-05** (backend) `POST /me/password` [BE-MDP-03].
- **BE-MDP-06** (backend) commande `accounts:password-link` [BE-MDP-04].
- **WEB-MDP-01** (web) `/admin/login` identifiant + mot de passe, lien « Mot de passe oublié », page publique `/compte/nouveau-mot-de-passe` [contrat ; BE-MDP-03, 04 pour l'e2e].
- **OPS-MDP-01** (exploitation) runbook `accounts:password-link` dans docs/DEPLOIEMENT.md, exécution pour les 2 administrateurs avec le PO, puis `OTP_EMAIL_ENABLED=false` [BE-MDP-06, WEB-MDP-01].
- **SEC-MDP-01** (sécurité) modèle de menace connexion par mot de passe (énumération, verrouillage, liens) [contrat] ; **relecteur** sur chaque branche.

Phase 2 — site :
- **BE-MDP-07** (backend) migration `1761500000026-SignupPassword`, `register`, `email/verify`, `email/resend`, essai à la confirmation (réutilise BE-01) ; abandon de `/auth/signup/*` [024 fusionnée, BE-MDP-04].
- **WEB-MDP-02** (web) formulaire d'inscription avec mot de passe (reprise de WEB-01), `/compte/confirmer`, connexion et oubli sur le site [BE-MDP-07].
- **OPS-MDP-02** (exploitation, PO) approbation Postmark, SPF/DKIM/DMARC (OPS-01), feu vert écrit du PO sur le transfert (D-11 point 14) [aucune].

Phase 3 — mobile :
- **BE-MDP-08** (backend) `POST /me/email`, `DELETE /me {password}`, `auth_time`, refus du code pour un numéro non prouvé, drapeaux `OTP_EMAIL_ENABLED` et `AUTH_OTP_LOGIN` [BE-MDP-05].
- **MOB-MDP-01** (mobile) connexion identifiant + mot de passe, « Créer mon mot de passe » après code, « Ajouter mon adresse », oubli (ouvre la page web), version minimale [BE-MDP-08].
- **OPS-MDP-03** (exploitation) suivi de l'adoption (part des comptes actifs avec mot de passe), retrait des codes selon les conditions ci-dessus [MOB-MDP-01].

## Références
D-11, D-12, ADR-002 (connecteur e-mail), ADR-018 (branche `feat/P1.4-essai-architecte`), ADR-020, SEC-01
(`docs/security/modele-menace-inscription-purge.md`, branche `feat/P1.4-securite`), `apps/api/src/users/set-email.ts` (style de commande).
