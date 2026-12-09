# ADR-022 — Marqueur stable d'origine du compte (« compte du site »)

## Statut
ACCEPTE — 2026-12-09 (architecte). Tranche le MAJEUR du relecteur sur BE-MDP-04bis (revue globale de `int/P1.4-v2`).
Amende ADR-020 (preuve d'adresse par le lien de reinitialisation) et ADR-018 (comptes du site). Contrat :
`docs/contracts/auth-mot-de-passe.openapi.json` 0.3.0 (`x-account-origin`, `x-data.migration_032`, `password/reset`),
tests `tests/contract/auth-mot-de-passe/origine-compte.contract.test.mjs`. Lot : P1.4 vague 3 (BE-MDP-04bis, DI-06).

## Contexte
Q-MDP-01bis (PO, 2026-12-08) : aucun SMS ni WhatsApp (hors code de connexion) vers le numero d'un **compte du site**, ce numero
ayant ete saisi sur le web, peut-etre par un tiers ; un code SMS ne connecte jamais un tel compte. Un compte invite ou importe par
une cooperative (souvent sans smartphone) recoit au contraire ses rappels, rage comprise. Aujourd'hui le « compte du site » est
**deduit de l'etat de preuve** : `phone_verified_at IS NULL AND email_verified_at IS NOT NULL` (`common/site-account.ts`).
ADR-020 et le contrat disent que `POST /v1/auth/password/reset` par un lien recu par e-mail **prouve l'adresse**. Le code ne le fait
pas encore (BE-MDP-04bis). S'il le faisait avec le predicat actuel, un compte importe ou Decouverte d'avant P1.4 (numero jamais
prouve, adresse saisie par la cooperative) qui reinitialise son mot de passe deviendrait « du site » : plus aucun rappel SMS,
plus de connexion par code. Meme effet a venir avec `POST /v1/me/email` (BE-MDP-08). Un etat de preuve n'est pas une origine.

## Options
1. **Ne jamais poser la preuve au reset** : simple, mais contraire a ADR-020 ; l'adresse reste « non verifiee » pour toujours
   (pas de rappel par e-mail D-14, pas d'essai par l'empreinte d'adresse, forgot dependant de `SIGNUP_CUTOVER_AT`).
2. **Deduire l'origine d'autres traces** (`trial_grants.source = email_verify`, `consents.channel = web`, `signup_requests`) :
   fragile (essai absent sans poivre, demandes purgees a 24 h, consentements modifiables), jointures sur le chemin chaud de l'envoi.
3. **Colonne d'origine ecrite une fois a la creation du compte, jamais modifiee.**

## Decision
Option 3.
- `users.account_origin text NOT NULL DEFAULT 'hors_site'`, CHECK `IN ('site', 'hors_site')`. Seul `POST /v1/auth/email/verify`
  (creation du compte par le site, `users/signup.service.ts`) ecrit `'site'`, dans l'INSERT du compte. Tout autre chemin de
  creation (code SMS, invitation, import, seed, commande d'exploitation, reimport du plan de retour) garde le defaut. Une regle de
  revue par spec (comme `email-proof-writers.spec.ts`) liste les seuls fichiers qui ecrivent la colonne.
- Immuable : un declencheur `users_account_origin_immutable` (BEFORE UPDATE OF `account_origin`) refuse tout changement.
- **Compte du site = `account_origin = 'site' AND phone_verified_at IS NULL`** (`isSiteAccount` et `SITE_ACCOUNT_SQL`, une seule
  definition). L'etat de l'adresse n'entre plus dans le predicat. Un compte du site qui prouve plus tard son numero redevient un
  compte ordinaire (SMS, code) ; le chemin de preuve du numero depuis le profil est une tache ulterieure (Q-V3-03).
- `password/reset` par lien e-mail pose `email_verified_at = now()` dans la transaction du reset, si l'adresse du jeton est encore
  celle du compte (deja exige par la requete) et la preuve absente, puis `recordProof(user, 'email')` (empreinte d'essai de l'adresse,
  appel garde comme dans `otp/verify`). Un lien de la commande d'exploitation (`delivery = 'operator'`) ne prouve rien.
- Migration `1761500000032-UsersAccountOrigin` (donnees-interop, revue A-02) : up = colonne + CHECK + declencheur ; remplissage
  `'site'` pour les lignes qui satisfont le predicat **actuel** (exact a cet instant : seul email/verify pose `email_verified_at`,
  migration 026 l'a laisse NULL partout) ou, si `rf_backup_users.account_origin_site` existe, pour les seuls id de la copie, puis
  copie supprimee. Down = refus si la copie existe ; copie des id `'site'` ; DROP du declencheur, du CHECK, de la colonne.
  Aucun index : la colonne n'est lue que sur une ligne deja trouvee par cle primaire (envoi, connexion) ; aucun filtre en masse.

## Consequences
- BE-MDP-04bis peut poser la preuve d'adresse au reset sans couper les SMS des comptes importes ; le MAJEUR est leve des que
  DI-06 et BE-MDP-04bis sont fusionnes **ensemble** (ordre de deploiement : migration 032 avant le code qui pose la preuve).
- Le comportement en production ne change pas a la migration (remplissage = predicat actuel) : aucun compte ne gagne ni ne perd de SMS.
- Le contrat corrige `x-otp-deprecation.unverified_phone` : la regle vise le compte du site, pas tout numero non prouve (un compte
  invite ou importe est prouve par son premier code, BE-02).
- Volumetrie : 50 000 utilisateurs, une colonne courte ; le predicat reste sur la ligne `users` deja lue (p95 inchange).
- Purge Decouverte : le critere « numero prouve » du preavis SMS (purge-decouverte 1.3.0) est inchange ; l'origine n'y entre pas.

## Amendement du 2026-12-09 (SEC-05 : C22, C24, C26, C27 ; contrat auth-mot-de-passe 0.4.0)
- **C24, tranche (Q-SEC05-02)** : la parade proposee (SMS « mot de passe change » + audit) est retenue, **et** la preuve est
  restreinte. Raison : avec la seule parade, le detenteur d'une adresse saisie par une cooperative sur un compte importe **sans
  aucune preuve** pourrait poser un mot de passe ; la connexion serait refusee (403) jusqu'au premier code SMS du vrai titulaire,
  apres quoi ce mot de passe ouvrirait le compte (prise de controle differee). Regle : `forgot` n'envoie de lien a l'adresse non
  verifiee d'un compte d'avant la bascule que si son **numero est prouve** ; `reset` relit cette regle a la consommation du jeton
  (422 AUTH-LINK-INVALID sinon, liens deja emis compris). Un compte invite ou importe sans aucune preuve se connecte par code (son
  premier code prouve le numero, BE-02) puis choisit un mot de passe. Pour un compte `hors_site` qui reinitialise : SMS
  `auth_password_changed` vers son numero (gabarit de pack, global.core 1.4.0, MP-06 ; jamais pour un compte du site) et audit
  `email_proven_by_reset`. Exposition restante = celle acceptee par Q-MDP-18 (compte a numero prouve dont l'adresse est a un tiers),
  desormais signalee au titulaire du numero ; recuperation par le support (`accounts:set-email`).
- **C22 (Q-SEC05-01)** : commande `accounts:release-phone` (contrat `x-operations`) : dry-run, `--operator` et `--ticket`, compte du
  site a numero non prouve seulement, numero remplace par `libere:<id>`, audit sans numero. La procedure de verification de la
  possession du numero par le support est une decision du PO ; prealable a l'ouverture publique de l'inscription, pas a la vague 3.
- **C26** : les specs des ecrivains (`email_verified_at`, `account_origin`) doivent reconnaitre une colonne nommee dans la liste
  d'un `INSERT INTO users (...)` (le seul ecrivain de `'site'` est un INSERT) ; corrige avec BE-MDP-04bis.
- **C27** : la description de `forgot` ne dit plus qu'une colonne d'origine est ecartee ; `SIGNUP_CUTOVER_AT` y reste le marqueur
  d'anteriorite, l'origine n'y entre pas.
