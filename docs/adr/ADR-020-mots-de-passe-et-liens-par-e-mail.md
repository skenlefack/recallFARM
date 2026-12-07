# ADR-020 — Mots de passe et liens à usage unique par e-mail

## Statut
PROPOSÉ — 2026-12-06 (architecte, D-13). Contrat : `docs/contracts/auth-mot-de-passe.openapi.json` 0.1.0, liste
`docs/contracts/mots-de-passe-courants.json`, tests `tests/contract/auth-mot-de-passe/`. Numéro 020 : ADR-019 est réservée par ADR-018
(session web et hors ligne, P1.5). **Aucune dépendance nouvelle.**

## Contexte
D-13 : connexion par numéro ou e-mail + mot de passe ; inscription et oubli par lien e-mail ; console d'abord. Aujourd'hui : codes OTP
(`auth.service.ts`), jeton d'accès JWT 15 min (sans état) et jeton de rafraîchissement 30 j en base (`refresh_tokens`), garde qui relit
`users` à chaque requête (`common/auth.ts:133`). Volumétrie (dossier 15, estimation) : 50 000 comptes, ~150 inscriptions/jour ; les
connexions sont rares (rafraîchissement 30 j) : ~2 000/jour, pointe estimée 2/s. Le hachage lent est volontairement coûteux en CPU et
mémoire : c'est le seul vrai risque de charge.

## Options
| Sujet | Écartées | Retenue |
|---|---|---|
| Hachage | argon2id (module natif = dépendance + compilation dans l'image) ; bcrypt (dépendance, 72 octets) ; PBKDF2 (pas dur en mémoire) | **`crypto.scrypt` de Node** |
| Preuve d'adresse | code à 6 chiffres (à taper, force brute à borner) | **Lien** avec jeton aléatoire dans le fragment d'URL |
| Après le lien | ouvrir une session au clic | **Pas de session au clic** : un scanner de liens ne reçoit rien ; l'utilisateur se connecte |
| Verrouillage | verrou dur par compte (blocage à distance) ; captcha tiers | **Limites par identifiant, par couple identifiant + IP, par IP et préfixe, plafonnées à 60 min** |

## Décision
**H — Hachage.** `scrypt(NFKC(mot de passe), sel 16 octets aléatoire par mot de passe, keylen 32)`, paramètres **N = 2^15, r = 8, p = 3**
(équivalence OWASP, 32 Mio par calcul), `maxmem` explicite 64 Mio. Format versionné stocké dans `users.password_hash` :
`$scrypt$v=1$ln=15,r=8,p=3$<sel base64 sans remplissage>$<haché base64 sans remplissage>`. Comparaison `timingSafeEqual`. Paramètres lus
dans la chaîne : changer les paramètres courants (configuration, bornes N ∈ [2^14, 2^17]) fait **re-hacher à la connexion réussie**
suivante ; un autre algorithme s'ajoute par son préfixe (`$argon2id$`…) sans migration. Pas de poivre (restauration simple ; à
revoir avec un coffre). Identifiant inconnu : calcul sur un haché factice créé au démarrage (même durée). **Charge** : sémaphore de
2 calculs simultanés par processus, file de 20 au plus, au-delà 429 `AUTH-BUSY` (`retry_after_s` 5) ; `UV_THREADPOOL_SIZE=8`. Objectif
p95 des routes qui hachent (`login`, `register`, `reset`, `me/password`) : **< 800 ms**, écart écrit à l'objectif général de 300 ms ;
paramètres confirmés par une mesure sur le serveur de production (BE-MDP-02 ; viser 100 à 250 ms par calcul ; Q-MDP-09).

**P — Politique.** Longueur **8 à 128 caractères** (points de code après NFKC ; 512 octets UTF-8 au plus). Aucune règle de composition,
aucune expiration, espaces et tout caractère imprimable admis, rien n'est tronqué ni nettoyé. Refus : les mots de passe de
`mots-de-passe-courants.json` (comparaison en minuscules après NFKC), le numéro (avec ou sans `+`), l'adresse ou sa partie locale (si
4 caractères ou plus). Erreur 422 `VALIDATION_ERROR`, `fields.password`, `details.rule = AUTH-PASSWORD-POLICY`, `details.reason` ∈
`too_short`, `too_long`, `too_common`, `contains_identifier`. Le web et le mobile répètent la règle pour aider ; le serveur décide.

**L — Limites** (Redis, clés HMAC de l'identifiant normalisé, jamais l'identifiant en clair ; **la clé ne dépend pas de l'existence du
compte**, donc 429 identique pour un compte existant ou non ; vérifiées **avant** le hachage) :
AUTH-L01 identifiant + IP (IPv4 ou /64) : 5 échecs / 15 min ; AUTH-L02 identifiant, toutes IP : 10 échecs / 15 min puis verrou 15, 30,
puis 60 min (**jamais plus de 60 min**, paliers remis à zéro après 24 h sans échec) ; AUTH-L03 IP : 20 échecs / 15 min, 100 / 24 h ;
AUTH-L04 préfixe /24 ou /48 : 200 échecs / h (CGNAT) ; AUTH-L05 sémaphore (ci-dessus) ; AUTH-L06 `me/password` : 5 échecs / 15 min par
compte. Oubli et renvoi : AUTH-L07 3 / h et 5 / 24 h par identifiant (au-delà : 202 identique, rien n'est envoyé), 10 / h par IP (429) ;
budget e-mail commun SIG-L12. AUTH-L08 `register` : SIG-L01 à L12 d'ADR-018. AUTH-L09 liens invalides : 20 / h par IP (429). Une
réinitialisation réussie efface les compteurs AUTH-L01 et L02 des identifiants du compte : **le titulaire a toujours une sortie** ;
risque accepté : un tiers peut gêner un compte au plus 60 min par série.

**R — Réponses sans oracle.** `login` : 401 `AUTH-INVALID-CREDENTIALS` identique pour compte inconnu, mot de passe faux ou compte **sans
mot de passe**. Seul un mot de passe juste révèle un état : 403 `AUTH-EMAIL-UNVERIFIED` (inscription en attente, avec renvoi) ou 403
`AUTH-ACCOUNT-INACTIVE`. `register`, `password/forgot`, `email/resend`, `me/email` : 202 de même forme et mêmes valeurs dans tous les
cas ; adresse déjà inscrite : e-mail « Vous avez déjà un compte » au lieu du lien. L'existence du numéro n'est révélée qu'après le lien
(409 `SIGNUP-PHONE-TAKEN`), à la seule personne qui contrôle la boîte.

**J — Jetons de lien.** 32 octets de `randomBytes`, base64url (43 caractères), **stockés hachés** (SHA-256 hex, recherche par haché),
**usage unique** (consommation atomique `UPDATE … WHERE consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now() RETURNING`).
Durées : confirmation 24 h ; réinitialisation par e-mail 60 min ; par la commande d'exploitation 30 min (5 à 60). Lien
`{PUBLIC_APP_URL}/compte/confirmer#t=<jeton>` ou `/compte/nouveau-mot-de-passe#t=<jeton>` : le jeton est dans le **fragment**, jamais
envoyé au serveur web ni dans un `Referer`, jamais journalisé ; la page le poste à l'API. Un nouveau lien d'un même but **révoque** les
précédents.

**S — Sessions.** Réinitialisation ou changement : `password_changed_at = now()`, **tous** les `refresh_tokens` du compte révoqués,
autres jetons de réinitialisation révoqués ; la garde refuse un jeton d'accès dont `iat` < `password_changed_at` (seconde entière ; la
garde relit déjà `users`, coût nul). `me/password` rend une nouvelle paire pour l'appareil courant. E-mail « Votre mot de passe a été
changé » si le compte a une adresse. Ligne d'`audit_log` (jamais de jeton ni de mot de passe).

**E — Adresse non vérifiée.** Une inscription n'a pas de ligne `users` tant que le lien n'est pas cliqué (`signup_requests`) : elle
n'occupe ni le numéro ni l'adresse ; `login` refuse (403 `AUTH-EMAIL-UNVERIFIED` si le mot de passe est juste). Un compte existant se
connecte si `email_verified_at` OU `phone_verified_at` est posé ; un compte existant sans mot de passe passe par « Mot de passe oublié »
(adresse connue) ou, sur mobile, par « Créer mon mot de passe » après un code SMS (session de moins de 15 min, claim `auth_time`). Un
lien de réinitialisation reçu par e-mail prouve l'adresse (`email_verified_at`) ; un lien de la commande d'exploitation ne la prouve pas.

**O — Commande `accounts:password-link`** (style `accounts:set-email`) : `--phone <E.164> | --email <adresse>` (un seul),
`[--ttl-min 5..60, défaut 30] [--execute --operator <nom>]`. Simulation par défaut (compte trouvé, masques, rôles, mot de passe déjà
posé ou non, rien écrit). Avec `--execute` : transaction (`users FOR UPDATE`, révocation des jetons de réinitialisation ouverts, jeton
`delivery = operator`, ligne d'audit avec opérateur, durée, identifiant du jeton) puis **lien affiché une seule fois sur la sortie
standard**, avec son heure d'expiration ; rien d'autre ne l'écrit (pas de journal applicatif). Lancer par `docker compose exec`. Réservé
aux comptes ayant un rôle de plateforme dans ce lot (Q-MDP-03). Codes de sortie : 0 fait ou simulation, 64 usage, 2 refus
(`invalid_phone`, `invalid_email`, `no_account`, `account_inactive`, `not_platform_account`), 1 erreur inattendue. Le mot de passe
n'est jamais vu par l'exploitant. `--attest-phone` (avec `--execute --operator`, compte de plateforme seulement) pose `phone_verified_at = now()` si nul dans la même transaction : l'exploitant atteste le numéro d'un compte de plateforme identifié par le PO (les 2 `platform_admin` ont `otp_verified = false`) ; audit `attested_phone: true`.

## Données (revue de migration de l'architecte)
`1761500000025-PasswordAuth` (ne dépend que du schéma de `main` ; fusionnée avant les migrations d'essai, qui deviennent 026 et 027 et posent `email_verified_at` et l'index unique `lower(email)` : Q-MDP-08, ADR-017 point 10) :
`users` + `password_hash text` (CHECK `IS NULL OR ~ '^\$[a-z0-9-]+\$'`), `password_changed_at timestamptz`, `phone_verified_at
timestamptz` (rempli par `created_at` pour `otp_verified = true` : date réelle inconnue, valeur non nulle seule utile). Table **serveur
uniquement** `auth_link_tokens` (non synchronisée, comme `outbound_messages`, 03 §8 : `created_at`, `updated_at`, pas de champ de
synchro) : `id uuid`, `purpose` (`email_verify`, `password_reset`), `user_id uuid NULL`, `signup_request_id uuid NULL`, `email text NULL`,
`token_hash text UNIQUE`, `delivery` (`email`, `operator`), `operator text NULL`, `expires_at`, `consumed_at`, `revoked_at` ; CHECK
(réinitialisation ⇒ `user_id` ; confirmation ⇒ `user_id` ou `signup_request_id`) ; index `(user_id, purpose) WHERE consumed_at IS NULL
AND revoked_at IS NULL`, `(signup_request_id) WHERE …`, `(expires_at)` (purge des jetons échus depuis 7 jours). Volume : quelques
centaines de lignes par jour. `1761500000028-SignupPassword` (après 027 `SignupTrialTables` ; numéro définitif à la fusion, ADR-017 point 10 ; porte aussi les nouveaux CHECK `step`/`outcome` de `signup_requests`) : `signup_requests.password_hash text NULL`.
**Retour** : le `down` copie `password_hash`, `password_changed_at`, `phone_verified_at` non nuls et `auth_link_tokens` dans le schéma
`rf_backup_password` puis supprime colonnes et table ; le `up` suivant les remet (même schéma de retour que 023) : **aucune perte**. Testé
up, down, up dans `migrations.e2e-spec.ts`.

## Conséquences
- `/v1/auth/otp/*` reste (déprécié) pour les anciennes applications et la récupération des comptes sans e-mail (D-13).
- Postmark limité à `@recallfarm.com` : seule la commande d'exploitation fonctionne pour de vrais comptes jusqu'à l'approbation.
- La boîte mail donne la main sur le compte (D-12, risque déjà accepté) : second facteur des rôles de plateforme à prévoir (Q-MDP-07).
- Le numéro d'un compte créé sur le site n'est pas prouvé (Q-MDP-01).
- Dossier v2.2 à mettre à jour : 01 EF-AUT-01, RG-AUT-01 ; 02 E01, E02 ; 03 `users`, `auth_link_tokens` ; 05 §1.
