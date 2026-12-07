# ADR-017 — Agregateurs de paiement configurables dans l'administration (NOKASH par defaut)

Statut : **ACCEPTÉ** (architecte, A-02-bis, 2026-12-05 ; confirme par l'orchestrateur a l'integration de la vague 2, int/P1.2-vague2) :
aucune decision ne reste ouverte cote architecte (voir « Décisions A-02 ») ; contrat fusionne dans `apps/api/openapi.json` (A-02-bis, etendu
a toutes les operations exposees par BE-16, fragment 0.6.5) ; Q-PAY-34 confirmee sous la condition BE-A02-16, remplie (voir « A-02-bis »).
Revise apres revue, contre-revue et revue R-01 du 2026-12-04 ; decisions PO du 2026-12-04 integrees (Q-PAY-01 a 06, 18 a 20 TRANCHEES).
Etend ADR-002 (connecteurs JSON) sans le remplacer. Contrats : `docs/contracts/paiement-agregateurs.openapi.json` (0.6.5),
`docs/contracts/schemas/agregateur-descripteur.schema.json`, `docs/contracts/schemas/agregateur-modele.schema.json`,
modele `infra/providers/modeles/nokash.json`. Plan et vague de lancement : `docs/plan/requests.md` (section P1.2 agregateurs).

## Decisions PO du 2026-12-04 (TRANCHEES)
- **D-07 cote paiement : NOKASH retenu.** CamPay n'est plus le defaut ; il reste un modele possible plus tard (un fichier).
- **Pilote : formules seules** (Pro mensuel/annuel). Pas de panier multi-articles.
- **Moyens au pilote : mobile money (MTN MoMo, Orange Money) ET carte (I_CARD).** Nom et courriel du payeur pour la carte
  seulement (`payer_fields`) ; moyen `carte` ajoute au pack pays (M-01).
- **Remboursements manuels au pilote** (console NOKASH puis `POST /v1/admin/payments/{id}/manual-refund`). Payout
  automatique (X5 pour le payout, X6, X13) = extension future, specifiee, non livree.
- **Q-PAY-06** : un seul administrateur plateforme modifie le routage (ordre, priorite, activation) et suspend/reprend ;
  audit obligatoire. Descripteurs, secrets et modes restent a quatre yeux.
- **Q-PAY-18** : **pas de repli automatique** d'un paiement vers un autre agregateur, ni apres « provider is not available »,
  ni apres ouverture du disjoncteur. Le mecanisme reste generique (`failover` dans le schema) mais **desactive** : le
  validateur refuse `failover: true` tant qu'un lot ulterieur ne l'a pas implemente et revu. La bascule est manuelle (D4).
- **Q-PAY-19** : apres import reussi et verifie (test `connexion` OK avec `${secret:}`), les `NOKASH_*` sont purges de
  `connectors.env` (etape de runbook avec verification) et les descripteurs exigent `${secret:}` : aucun repli sur l'environnement.
- **Q-PAY-20** : pas de dependance nouvelle : `https.request` + option native `lookup` couvre la garde SSRF (D3). Pas d'ADR-018.
- Secrets NOKASH (mode integration) poses par l'orchestrateur dans `infra/providers/connectors.env` (hors depot) :
  `NOKASH_INTEGRATION_HEADER` (32 caracteres), `NOKASH_I_SPACE_KEY`, `NOKASH_APP_SPACE_KEY` (150 caracteres, certains modifies par
  l'encodage URL : references encodees a la resolution, I-01), references `${env:}`
  par le modele jusqu'a leur import.

## Contexte
Demande PO : « parametrer tout type d'agregateur de paiement, NOKASH par defaut, en ajouter d'autres et basculer comme on
veut ». Aujourd'hui (ADR-002) : fichier JSON lu au demarrage, secrets `${env:NOM}`, `routing.payment` = un connecteur par
moyen ; changer = editer un fichier et redemarrer. Dossier 03/05/15 absent du depot (Q-PAY-12) : volumetrie de CLAUDE.md
(50 000 utilisateurs, p95 < 300 ms ; paiements estimes <= 600 000/an, pointe ~ 5/s au renouvellement).

Ecarts du code (000e8cf) :
- **N1** aucune signature sortante (`connector-http.ts` `callOnce`).
- **N2** `inspectInbound` ne signe que le corps brut (`connector.validation.ts:52`) ; NOKASH signe une chaine de champs,
  en-tete a paires, champ selon le moyen, `t` non signe.
- **N3 (argent)** reponses en HTTP 200 + `status` metier : avec `success.path`, `_ERROR`/`_UNKNOW` -> **echoue** a tort
  (`definitive = http < 500`) ; sans, `_BAD_INFOS` -> `no_reference` non definitif -> **faux `en_attente`** sous PAY-OPEN.
- **N4** statut seulement par l'identifiant NOKASH (gere). **N5** `POST /admin/payments/{id}/check` ignore 30 s/transaction.
- **N6** (futur) payout : la relance apres issue inconnue serait un double versement. **N7** pas de liste (rapprochement par statut existant).
- **N8** pas de `country`, code de moyen, nom/courriel ; `methods()` ignore le pays. **N9** ni modes ni plafonds.
- **N10** `routeOf()` puis `initiate` relit la route (`billing.service.ts` l. 326-331) : course avec le rechargement.
- **N11** recherche par reference sur `raw->>'connector'` sans index (`billing.service.ts:589`).
- **N13** corps du rappel stocke tel quel (`billing.service.ts:609`, `connectors.controller.ts:238`) : nom/courriel dans `raw`.
- **N14** `resolveEnv` lit toute variable (`template.ts:11-16`) ; `connector-http.ts:34` ignore `base_url` pour une URL
  absolue, `:134` suit les redirections, `token_url` non controle : exfiltration et SSRF des que l'admin ecrit des descripteurs.

## Options
1. Statu quo fichier : rejete. 2. Adaptateur code par agregateur : rejete (ADR-002). 3. **Descripteurs en base, versionnes,
extensions generiques** : retenu. 4. Coffre externe (Vault/KMS) : reporte ; le `kid` le permet plus tard.

## Decision
**D1 Stockage, priorite, integrite.** Tables `payment_aggregators`, `payment_aggregator_versions` (immuable des la
soumission), `payment_aggregator_secrets`, `payment_routes`, `payment_routing_settings`, `payment_aggregator_tests`,
`payment_config_state` (une ligne : `generation`) ; champs de synchro partout (`created_at`, `updated_at`, `deleted_at`,
`sync_version` + `rf_bump_sync_version`, `client_rev`), rien de synchronise vers le mobile. Chaque version porte
`integrity = HMAC-SHA256(HKDF(KEK integrity_kid, "payment-descriptor-v1"), canonicalJson(descripteur + mode + params +
generations de secrets))` et `integrity_kid`, verifies au chargement (un SHA-256 seul ne protegerait rien).
`secrets:rewrap` re-enveloppe les DEK ET recalcule les HMAC avec la cle active ; une cle ne se retire que si
`secrets + versions = 0` (`GET .../keyring`). Cle ou trousseau absent, HMAC faux, secret indechiffrable : l'agregateur
est **indisponible** (`unavailable.reason`, nouveaux paiements 422 `PAY-SUSPENDED`, alerte, bandeau admin) ; les
connecteurs du fichier ne sont pas touches. Registre = fichier (lecture seule) ∪ base ; collision : la base l'emporte +
log `error`. `routing.payment` du fichier sert seulement sans route active en base ; la premiere table doit couvrir les
moyens que le fichier couvrait (422 `PAY-ROUTE-COVERAGE`, sauf `accept_uncovered`).

**D2 Secrets et references.** Ecriture seule (lecture : defini, source, generation, kid, date, auteur, indice 4 caracteres
si >= 16, Q-PAY-08). Enveloppe `node:crypto` : DEK 256 bits par valeur, AES-256-GCM, IV 96 bits, AAD
`aggregator_id|nom|generation` ; DEK enveloppee par la KEK (AAD `kid`) ; trousseau `PAYMENT_SECRETS_KEYRING_FILE` (0400).
Une generation nouvelle est rattachee a un brouillon, active a l'activation (quatre yeux). Tolerance des anciennes
generations en entree : `PAYMENT_SECRET_GRACE_H` (deploiement, <= 72 h). Regles (depot ET execution) :
- **R1** `${env:X}` seulement si X est declare par le modele (`fields[].env`) ou couvert par `PAYMENT_ENV_ALLOWLIST`
  (422 `PAY-AGG-ENV-FORBIDDEN`) ; le resolveur des descripteurs en base ne voit jamais `process.env` entier.
- **R9** une reference `${secret:}`/`${env:}` n'est admise **qu'aux chemins `secret_paths`** du modele (422
  `PAY-AGG-SECRET-REF`) : pas de `${secret:i_space_key}` dans `?country=` d'une sonde. **R2** chaque chemin
  `secret_paths` porte une reference (chaine composee admise ; references encodees dans une URL a la resolution).
- **R3** pour un secret d'au moins 16 caracteres (tout champ secret exige `min_length` >= 12 ; NOKASH 16), aucune valeur ni
  aucun jeton du descripteur n'est egal a sa valeur (422 `PAY-AGG-LITERAL-SECRET`) ; pas de sous-chaine, pas d'oracle.
- **R6 (Q-PAY-19)** apres import d'un secret, seul `${secret:}` est admis pour lui ; `${env:}` n'est accepte que dans un
  brouillon avant import ; une version active n'a jamais de repli sur l'environnement.
- Rapports de test : statut HTTP, classe d'issue, indice de regle, erreur de notre cote ; **jamais le message ni le corps
  de l'agregateur**. Masquage dans erreurs et journaux de toute valeur resolue, sans casse, et de ses formes encodees
  (URL, JSON, base64, hex). URL sortantes jamais journalisees. Jamais dans `audit_log` (diff `{nom, generation, kid}`).

**D3 Sortie reseau (SSRF), sans dependance.** Une garde unique sur l'URL finale de toute requete (initiate et surcharges,
status, refund, probe, balance, `pre.request`, `token_url`) : https, hote dans `PAYMENT_ALLOWED_HOSTS`, aucune redirection
suivie. Client `https.request` avec l'option native `lookup` : resolution `all: true`, TOUTES les adresses verifiees,
unicast global seulement (refus de 0/8, loopback, RFC 1918, 100.64/10, 169.254/16, fe80::/10, 192.0.0/24, 198.18/15,
multicast, diffusion, fc00::/7, `::ffff:`, 64:ff9b::/96, metadonnees), connexion vers une adresse verifiee, sans seconde
resolution. TLS : le nom d'hote est passe a `https.request` (`servername` = ce nom quand la connexion vise l'adresse
verifiee), donc SNI et verification du certificat sur le nom ; `rejectUnauthorized: false` interdit (refus au demarrage,
test) ; `lookup` repond correctement avec `all` vrai ou faux (Node 22 `autoSelectFamily` l'appelle avec `all: true`).
Proxy de sortie (CONNECT) : **hors pilote** (sortie directe depuis l'IPv4 fixe) ; s'il devient necessaire, D-01 le
concoit (garde epinglee sur le proxy, liste d'hotes appliquee par le proxy) avec une revue. Enveloppe
`fetchLike` (delai, reponse bornee a 1 Mo) qui garde l'injection de tests de `ConnectorHttp`. `undici` aurait donne la meme
garde avec une dependance, une ADR et un risque de decalage avec le fetch global : non retenu (Q-PAY-20). `redirect_url` :
https et hote dans `redirect_hosts` ; hors liste apres une issue acceptee -> `PAY-PENDING` (le paiement expirera) + alerte.

**D4 Routage et bascule manuelle.** `payment_routes(country NULL = tout pays, method, aggregator, priority, weight,
enabled)`, moyens du pack pays seulement. Choix pour un NOUVEAU paiement : routes actives du (pays, moyen), puis tout pays ;
on retire agregateur suspendu ou indisponible, moyen non decrit, montant hors `limits` ; priorite la plus haute (valeur 1, Q-WEB-PAY-03) ; poids a
priorite egale par `HMAC(sel serveur, payment_id)`. **Disjoncteur** (Redis `KvService.hit`, sinon par instance) : compte
`indisponible` et `inconnu` (delai, 5xx, `_UNKNOW`) ; ouvert, il fait echouer vite les nouveaux paiements de cet agregateur
(422 `PAY-SUSPENDED`, alerte) au lieu d'attendre le delai, **sans les envoyer ailleurs** (Q-PAY-18). La bascule est un geste
d'administrateur : suspendre l'agregateur ou changer la priorite (un seul `platform_admin`, motif, audit, notification).
**Un paiement reste au connecteur qui l'a initie** (`payments.connector`, ecrit avant l'appel dans la transaction du
controle des plafonds ; N10 corrige) : statut, rappel, remboursement ne suivent jamais une bascule. Une seule tentative,
delai `min(timeout_ms, initiate_budget_s = 25 s)` (client mobile : 40 s). Plafonds journaliers seulement si une limite
existe, comptes sous `pg_advisory_xact_lock` (espace ADR-013, connecteur + jour de `day_tz`), statuts `initie`,
`en_attente`, `a_verifier`, `confirme`, hors paiement en cours. Arret global : 422 `PAY-SUSPENDED`, effet <= 2 s.
**Refus avant tout appel** (arret global, agregateur suspendu ou indisponible, disjoncteur ouvert, `PAY-LIMIT`) : les
controles sans etat (route, suspension, disjoncteur, montant par transaction) sont faits **avant l'insertion** ; le plafond
journalier, verifie sous verrou apres l'insertion, fait passer le paiement a `echoue` (`error_code = limit`, ou
`suspended` si l'etat a change entre-temps) **dans la meme transaction**. Un paiement refuse sans appel ne reste jamais
`initie` : PAY-OPEN ne bloque pas le payeur (test e2e : refus puis nouveau checkout accepte).
Reporte avec le repli automatique : `attempted_connectors`, `double_confirmation`, recherche du rappel parmi les tentatives.

**D5 Activation sure et rechargement.** `brouillon` -> `soumise` (valide, secrets definis, test « connexion » reussi sur
cette integrite) -> `approuvee` (autre `platform_admin`, ni auteur, ni editeur, ni auteur d'un secret de la version :
RG-PAR-04, 422 `PAY-AGG-4YEUX`) -> `active`. Le mode appartient a la version (quatre yeux), jamais a la fiche. Tests :
`connexion` et `solde` sur toute version (R1, R9, masquage) ; `paiement_plafonne` (vrai paiement, `purpose = test`, exclu des
droits) seulement sur version approuvee ou active (422 `PAY-AGG-TEST-UNAPPROVED`), par le meme chemin que le checkout
(routage, signature, rappel, statut), activation des droits seule exceptee (test e2e qui compare). Mise en production
(runbook) : le premier paiement Pro reel est fait par l'equipe (rappel, droits actives, remboursement manuel enregistre).
Rechargement : chaque ecriture qui change l'execution incremente `generation` dans sa transaction ; chaque instance la relit
(cache 2 s) avant initiation, rappel et statut ; echec de reconstruction = registre precedent + metrique. Les versions
retirees referencees par un paiement ouvert (`payments.connector_version`) restent chargees : statut et remboursement
utilisent la version du paiement ; un rappel est verifie par la version active puis par elles ; l'activation avertit si le
format du rappel change alors que des paiements sont ouverts.

**D6 Donnees de paiement.** Migration reversible : `payments.connector`, `connector_version`, `country` (remplies depuis
`raw` et le compte payeur), index `payments_connector_ref_idx (connector, provider_ref) WHERE provider_ref IS NOT NULL` et
`payments_connector_created_idx (connector, created_at)` ; `applyResult` lit ces colonnes (B-08). Down : recopie de
`connector_version` et `country` dans `raw`, puis suppression (aucune perte). Rappels : seuls les champs de
`webhook.keep_fields` sont gardes dans `raw.events[].body` et journalises (N13).

**D7 Modeles.** Fichier JSON dans `PAYMENT_TEMPLATES_DIR` : identite, hotes, `fields` (avec `env` autorise et `min_length`),
`secret_paths`, descripteur. Ajouter CamPay = un fichier. **NOKASH = un connecteur, une variante par moyen.**

**D8 Extensions du descripteur** (generiques ; detail et R1-R9 dans le schema ; le validateur refuse au moins ce que refuse
le schema) : X1 `sign` (champs du corps rendu, `missing`, `empty` explicite) ; X2 `hmac_fields` (**un seul analyseur** JSON
pour valeur et litteral, **cle en double refusee (401)** a toute profondeur apres decodage des echappements, toute lecture
du rappel sur sa sortie, variantes en temps constant liees aux moyens, R5, `dedupe`, `keep_fields`) ; X3 `outcome`
(classes, matchers sans regex ; `failover` refuse a `true`, Q-PAY-18) ; X4 `min_interval_s` (planifie + `check` -> 429
`PAY-STATUS-TOO-SOON`) ; X5 `pre` (solde au pilote) ; X6 `safe_retry` (futur) ; X7 `{{country}}`, `{{payer_name}}`,
`{{payer_email}}` ; X8 `payment.methods.<code>` (surcharge validee comme une requete) et `payer_fields` normalises
(`ascii_alnum_space` : « Helene N Guessan ») au checkout puis envoyes et signes tels quels ; X9 `optional_headers` ;
X10 `modes` ; X11 `probe`, `balance` ; X12 `limits`, `amount_unit` ; X13 `refund_webhook` (futur).

**D9 Ecrans admin (web).** « Agregateurs » sous Paiements : liste (etat, indisponibilite, sante), fiche (secrets en
ecriture seule, URL de rappel, IP a declarer, hotes), versions, routage, tests, journal ; « Remboursement manuel ». Pas de
maquette (Q-PAY-11) : style `Payments.tsx`, jetons, i18n, AA.

## Revues du 2026-12-04 — suite donnee
- Revue (23 points) : tous traites ; point 4 en partie conteste puis **accepte par la contre-revue** (statut en formulaire,
  auth du solde avec `i_space_key` seul).
- Contre-revue : 1 (`integrity_kid`, rewrap, indisponible), 2 (R9, rapports sans message, masquage encode), 3 (R3 >= 16,
  jetons entiers, `min_length` ; `X-NK-Integration` reste un secret de 32 caracteres), 4 (motif du courriel), 5 (analyseur),
  7 et 15 (`https.request` + `lookup`), 8 et 12 (plan, runbook), 9 (schema), 13, 14 (I-01) : corriges. 6, 10, 11
  (tentatives multiples) : sans objet depuis Q-PAY-18 (une seule tentative), consignes pour le lot du repli.

## Decisions d'architecte de la vague 2 (2026-12-04)
- **Q-PAY-24 — erreur avant tout octet HTTP = `indisponible`.** La garde S-02 resout puis negocie TLS AVANT d'ecrire la
  requete (verifie par la revue) : un echec DNS ou TLS prouve qu'aucun octet de la demande n'a atteint l'agregateur, donc
  aucun push USSD ni debit ne peut en resulter. Le classer `inconnu` laisserait le paiement `en_attente` et bloquerait le
  payeur sous PAY-OPEN jusqu'a l'expiration, sans protection supplementaire : risque d'argent nul, blocage certain. Retenu :
  `indisponible` (paiement clos `echoue`, nouveau checkout possible, compte dans le disjoncteur) pour la garde, le DNS, le
  TLS, le jeton OAuth2, une reference ou un secret absent. Des le premier octet ecrit (delai, coupure, reponse illisible
  ou trop grosse, redirection), `inconnu`. Condition : un test qui prouve qu'un echec TLS survient avant toute ecriture
  sur la socket (faux serveur qui journalise les octets recus : zero).
- **Q-PAY-26 — horodatage signe en prefixe.** Avec `header_pairs.timestamp_signed: true`, la chaine signee est
  `<t><separateur><champ1>...` (forme implantee, la plus repandue) et `tolerance_s` s'applique. Toute autre position
  demandera un champ explicite (`timestamp_position`) dans un lot ulterieur, avec vecteurs. NOKASH : `false` (seul `s` est
  signe, Guide v6 §8) : non concerne au pilote.
- **`payer_fields` : `format` ferme** (`ascii_alnum_space`, `digits`, `phone_e164`, `email`) avec `min_length`/`max_length`
  remplace `pattern` : le contrat ne promet plus aucune expression reguliere (ReDoS, revue I-06).
- **Modele NOKASH** : `redirect_hosts` = `checkout.nokash.co` seul (I_CARD v2 §III ; `api.nokash.app` ne sert jamais de
  page de paiement) ; solde sans montant (`data.totalBalance` additionne applications et pays : jamais affiche comme XAF ;
  un montant par application et pays = lot ulterieur) ; `webhook.amount_minor` et `status.result.amount_minor` exiges.
- Reserves carte a confirmer sur une vraie reponse (Q-PAY-16, Q-PAY-21) : en-tete du rappel carte a paires `t=,s=` ;
  `callback_url` servi en cles de production seulement (en integration, la carte se confirme par le statut).

## Décisions A-02 (architecte, 2026-12-04, revue R-01 ; fragment 0.6.0, INCOMPATIBLE avec 0.5.0, voir `x-changelog`)
Contexte : la revue R-01 a releve des ecarts entre fragment 0.5.0, serveur (int/P1.2-vague2) et web. Option ecartee pour
tous les points : garder 0.5.0 et documenter les ecarts (le web resterait faux sur la couverture et la priorite).
1. **Routage du fichier visible (M2).** `PaymentRoutingView` rend toujours `file_routing[]` (`{country: null, method, connector,
   shadowed}`, lecture seule ; `country` null = tout pays, comme `Route`) et `countries[]` (moyens du pack pays publie le plus
   recent : `{country, pack_version, methods[{code, label}]}`), ce qui repond a Q-WEB-PAY-01 et 02. Couverture perdue (serveur
   ET web, meme calcul) seulement si la base n'a aucune route active : pour chaque pays C et chaque route du fichier NON masquee
   dont le moyen est dans le pack de C, la cle `C:moyen` est perdue si la nouvelle table n'a pas de route active du moyen pour C
   ou tout pays et si elle n'est pas dans `accept_uncovered`. Cles toujours `PAYS:moyen` (jamais `*`) dans `details.uncovered`
   et `accept_uncovered` ; `*` reste reserve a `routed_for`. Changement serveur : ignorer les routes du fichier masquees.
2. **Liste des agregateurs.** Le serveur ajoute les connecteurs de paiement du fichier en lecture seule (`source: fichier`),
   seulement s'ils ne sont pas masques : une ligne par code. `shadowed_by_admin` est remplace par `masks_file_connector` sur la
   ligne admin. Une ligne fichier n'a ni fiche ni action (404).
3. **Code pris : `PAY-AGG-CODE`** (nom du serveur), `details.reason` `base` | `fichier`. La base masque le fichier (D1), mais des la
   creation d'un BROUILLON de meme code le connecteur du fichier n'est plus servi et ses moyens ferment : la creation exige donc
   `mask_file_connector: true` pour un code du fichier (sinon 409 `reason: fichier`). Le web le demande avec une confirmation.
4. **Remboursement manuel.** 409 `PAY-REFUND-MANUAL-CONFLICT` = paiement deja rembourse ; 409 `PAY-REFUND-REF-USED`
   (`details.field = external_ref`) = reference deja enregistree sur un autre paiement. Index exige sur la cle filtree
   (`raw->'refund'->>'external_ref'`, unique partiel sur les remboursements manuels) : sans lui, parcours de `payments` (600 000/an).
5. **Journaux.** Vocabulaire du serveur (deja ecrit dans `audit_log`, aucune donnee a migrer) : `routage_remplace`, `arret_global`,
   `reprise_globale`, servis par le nouveau `GET /admin/payment-routing/journal` (entity `payment_routing`, entity_id NULL ;
   Q-WEB-PAY-06). Journal par agregateur = entity `payment_aggregator` seulement : creation ... reprise, plus `test` (emis par la
   route des tests). Disjoncteur et echec de rechargement ne sont pas journalises (par instance, sans acteur) : `Health`,
   `unavailable`, metriques, alertes.
6. `unavailable.reason` + `descripteur_invalide` ; `PaymentEventView.received` (administration) reporte au fragment ;
   avertissement `aucune_route` (« aucune route : le checkout est ferme »).
7. **Avertissements structures** `{code, country, method, aggregator, message}`, traduits par code, `message` en repli. Pas de
   compatibilite gardee : le seul client est l'administration web de la meme vague ; d'ou 0.6.0.
8. **Moyen a `payer_fields` ou `redirect` route avant que les clients sachent le payer** : jamais de refus au PUT. **Remplace en
   0.6.1** (Q-PAY-33) : l'avertissement `saisie_payeur_non_supportee` et `PAYMENT_PAYER_FIELDS_READY` sont retires, le filtrage par
   capacite du client les rend inutiles (voir ci-dessous).
9. **Route des tests confirmee** telle quelle : `connexion` et `solde` pour `platform_admin` et `ops`, `paiement_plafonne` pour
   `platform_admin` seul (403 sinon), 5 tests/min/administrateur (429 `PAY-AGG-TEST-RATE`, `Retry-After`), idempotente par `id`.
   `paiement_plafonne` exige pays, moyen, montant ; un moyen a redirection (carte) n'est pas testable ainsi au pilote (422
   `PAY-AGG-TEST-KIND`, `reason: redirection`) : la carte se verifie par le premier paiement reel de l'equipe.
   **Essai paye en cours (0.6.4, BE-16 m-6)** : le paiement de test (id = id du test, `initie`) est la reservation, engagee avant tout
   appel a l'agregateur dans la transaction du plafond journalier. Essai simultane du meme id, ou relance pendant que ce paiement est
   `initie` : 409 `PAY-AGG-TEST-IN-PROGRESS` (`details.payment_id`), jamais un second appel ; relance apres la fin : rapport enregistre.
   Id deja pris par un paiement qui n'est pas un test de cet administrateur : 409 `PAY-IDEMPOTENCY`.
   **Precisions 0.6.5 (revue de f0b8c7f)** : le 409 vaut tant que le RAPPORT n'est pas enregistre, meme si le paiement a deja quitte
   `initie` (fenetre entre l'issue et le rapport) ; le perdant d'une course recoit le rapport enregistre si le gagnant l'a ecrit, 409
   sinon. Passe `TEST_REPORT_GRACE_MS` (5 min), paiement sorti de `initie` et aucun rapport : 200 avec un rapport RELU du paiement
   (`raw.outcome`, `raw.error_code`, `latency_ms` 0, `replayed`), jamais enregistre (un rapport synthetique ne doit pas remplacer le
   vrai). Schema du 409 en `anyOf` (le corps est aussi un `ErrorView`). **Limite connue** : un processus qui tombe pendant l'appel
   laisse le paiement `initie` ; toute relance rend 409 jusqu'a ce que le sondeur de statut (`pollPending`) le fasse sortir de
   `initie` (issue de l'agregateur, ou `a_verifier` apres le nombre maximal de tentatives), puis le rapport relu.
10. **Numerotation des migrations** : une migration fusionnee prend un horodatage superieur a toutes celles de main et de la
   branche d'integration ; on renumerote AVANT la fusion, jamais apres. 021 (paiement) garde son numero ; la table des notifications
   (Q-PAY-28) prend `1761500000022`, les canaux (BE-1) le suivant libre (`1761500000023` ou plus) ; 020 reste un trou. L'index de l'etape 4 va dans 021 (jamais appliquee hors dev et CI).
   **Regle generale (2026-12-07, Q-MDP-08)** : jamais d'inversion, meme prouvee inoffensive par un test (l'API migre a son demarrage ; une
   inversion rend l'ordre d'execution et de retour different entre production et base neuve, et dependrait d'un controle que typeorm 0.3.26
   a desactive). Un numero n'est acquis qu'a la fusion sur `main` ou `int/...` ; celui d'une branche ou d'un plan n'est qu'indicatif.
   P1.4 : 025 (PasswordAuth, en production) reste ; les migrations d'essai deviennent 026 et 027, SignupPassword 028 ou le suivant libre.
11. Commentaire de `AggregatorSource.client()` corrige (null sans version). Q-PAY-30 (agregateur vide avec secrets) : R9 reste
   strict au pilote, un `secret_paths` porte par la fiche viendra avec un lot ulterieur.

## Décisions PO du 2026-12-05 traduites (fragment 0.6.1 ; 0.6.0 n'avait ete implemente par personne)
- **Q-PAY-28 Notifications.** Options : reutiliser `GET /inbox` (rejete : boite d'une ferme, pas d'administrateur), courriel ou SMS
  (rejete : aucun canal d'exploitation applicatif), table dediee (retenu). Table `admin_notifications` en eventail (une ligne par
  destinataire, ecrite dans la transaction du changement et de son `audit_log`), migration `1761500000022`, champs de synchro, jamais
  synchronisee. Actions : `routage_remplace`, `arret_global`, `reprise_globale`, `suspension`, `reprise`, `activation` ; une operation
  sans effet ne notifie pas. Destinataires : utilisateurs actifs ayant `platform_admin` ou `ops`, sauf l'auteur ; les roles de
  plateforme valent pour tout le deploiement, qui n'a qu'une organisation exploitante (portee « meme entreprise » ; multi-exploitants =
  colonne de portee, lot ulterieur). `GET /v1/admin/notifications` (les siennes, `unread_count`) et `POST .../read` (ids ou all,
  idempotent). Retention 90 jours, `audit_log` reste la trace permanente. Compteur `rf_payment_admin_changes_total{action}` apres
  validation, alerte `PaymentAdminChange` (info) sur le canal d'exploitation existant, sans motif ni nom. Volume : quelques lignes par
  mois ; index (destinataire, date) et partiel des non lues ; index partiel du personnel de plateforme sur `users`.
- **Q-PAY-29 Remboursement et droits** (remplace Q-INT-01). Manuel ou automatique, dans la transaction qui passe le paiement a
  `rembourse` (automatique : a la confirmation, jamais a la demande) : la periode du paiement est retranchee de `expires_at` (meme
  calcul que l'activation) ; resultat futur = nouvelle grace habituelle ; sinon fin immediate sans grace, formule gratuite, donnees en
  lecture selon RG-ABO-01. Formule changee depuis le paiement : rien retranche, `a_verifier`. `keep_subscription` + `keep_reason`
  obligatoire = geste commercial. Journal `audit_log` (entity `subscription`) `droits_retires` ou `droits_gardes` ; vue
  `subscription_effect` sur le paiement ; `GET /subscriptions/current` sans changement de schema. Aucune migration (choix garde dans
  `payments.raw.refund`). Limite assumee : un jeton hors ligne deja delivre vaut jusqu'a son `exp` tant que l'appareil ne se
  resynchronise pas.
  **Relance (0.6.3, decision de l'orchestrateur apres la revue web)** : le choix `keep_subscription` est fixe a la PREMIERE
  demande et garde dans `payments.raw.refund`. Une relance (`refund`) ou un rejeu (`manual-refund`, meme `external_ref`) sans
  `keep_*` garde ce choix ; fourni et different : 409 `PAY-REFUND-KEEP-CHANGED` (`details.recorded`). Seul le booleen est compare :
  un motif different avec le meme choix est ignore. « Annuler puis recommencer » n'est pas offert : aucune annulation n'existe et le
  remboursement peut deja etre parti chez l'agregateur sous la meme cle. Les vues exposent `refund.keep_subscription` et `keep_reason`.
- **Q-PAY-33 Capacites du client.** Options : version minimale d'application (rejetee : table de versions par plateforme a tenir, le
  site n'a pas de version, un client derive se trompe) ; **en-tete `X-RF-Client-Capabilities`** (retenu : explicite, teste, meme regle
  pour mobile et web). Jetons `payer_fields`, `redirect` ; absent = aucun : les anciens clients ne voient pas la carte. `GET /plans`
  filtre et repond `Vary` ; le checkout refuse un moyen non couvert (422 `PAY-CLIENT-CAPABILITY`). Le mobile l'envoie des la version
  qui livre M-02 ; le site web seulement apres Q-WEB-PAY-05. CORS : l'en-tete est ajoute aux en-tetes autorises.

Consequence : backend et web ont chacun une liste fermee dans `docs/plan/requests.md` (A-02) ; `apps/api/openapi.json` est
regenere par le backend apres implementation, et un test de contrat compare alors les vues au fragment.

## A-02-bis (architecte, 2026-12-05)
- **Fusion du contrat dans `apps/api/openapi.json`** : par une etape de l'export (`src/scripts/openapi-fragments.ts`, appelee par
  `export-openapi.ts`), pas par des decorateurs Swagger. Raisons : le fragment reste la seule source de ces vues (aucune double saisie,
  aucun ecart possible entre decorateurs et fragment), les mots-cles 2020-12 du fragment (`const`, `if/then`, `anyOf`) ne
  s'expriment pas proprement en decorateurs, et l'export reste deterministe (`npm run openapi` deux fois : aucun ecart). Regles :
  seules 12 operations listees sont touchees ; une reponse que le code decrit deja et un schema que le code genere ne sont jamais
  remplaces ; seuls les codes absents, le contenu des reponses nues, `x-roles` et (remboursement) le resume viennent du fragment ;
  route absente ou `$ref` de fichier = echec de l'export.
- **Q-PAY-34 confirmee** : le paiement de test (`paiement_plafonne`) passe par `BillingService.testCheckout`, hors table de routage,
  avec la version approuvee chargee a la demande. Le routage choisirait la version ACTIVE, pas celle qu'on teste : le contourner est
  necessaire. Ecart assume a D5 (« meme chemin que le checkout ») : le choix de route et l'alimentation du disjoncteur sont exceptes
  (un test n'est pas du trafic) ; signature, rappel, statut, arret global, suspension, indisponibilite, disjoncteur ouvert restent
  communs. **Condition (BE-A02-16)** : le plafond journalier doit etre controle sous verrou comme au checkout (aujourd'hui le test est
  seulement compte pour les autres paiements), et une version approuvee chargee pour un test ne doit jamais servir un paiement ordinaire
  (test e2e).

## Consequences
- NOKASH s'active sans code : modele + 3 secrets, tests, quatre yeux, routes. N3, N10, N11, N13, N14 corriges en passant.
- Dette : disjoncteur et anti-rejeu par instance sans Redis ; secrets dechiffres en memoire ; perte de KEK = ressaisie ;
  `hmac_fields` sans horodatage signe = rejeu borne par `dedupe` et l'idempotence ; pas de repli automatique (choix PO).
- Couts : ~1 lecture par cle primaire par operation de paiement ; une resolution DNS par appel sortant.
- Hors perimetre : panier ; canaux SMS/USSD (ADR-016) ; IP sortantes fixes (devops) ; moyen `carte` du pack (M-01).
- Conformite : loi camerounaise 2024/017, ASVS 4.0 L2 (V4.3, V6.4, V7.1, V8, V12.6) : annexe.

## Annexe — modele de menaces (STRIDE court)
| Menace | Exemple | Parade |
|---|---|---|
| Usurpation | faux rappel « SUCCESS », cle `status` en double ou echappee | `hmac_fields` temps constant ; cle en double -> 401 ; R5 ; montant/devise compares ; dedupe |
| Usurpation / elevation | admin qui exfiltre `${env:JWT_ACCESS_SECRET}` ou `${secret:i_space_key}` via un test | R1, R9, resolveur restreint, rapports sans message de l'agregateur, masquage encode, tests negatifs S-03 |
| Usurpation | compte admin vole qui redirige l'argent | quatre yeux sur version, mode, secrets ; `PAYMENT_ALLOWED_HOSTS` ; notification |
| Alteration | modification SQL d'un descripteur ou d'un secret | HMAC d'integrite avec `integrity_kid` ; AAD GCM ; audit en ajout seul |
| Repudiation | « je n'ai pas bascule » | `audit_log` (acteur, role, motif, avant/apres sans secret) |
| Divulgation | secret dans reponse, journal, rapport, URL, sauvegarde ; nom/courriel dans `raw` | ecriture seule ; masquage ; R2, R3, R6 ; purge de `connectors.env` ; `keep_fields` ; chiffre au repos |
| SSRF | URL absolue, redirection, `token_url`, DNS vers une adresse interne ou NAT64 | garde D3 (toutes adresses, unicast global, pas de redirection) |
| Deni de service | agregateur lent, test en boucle | disjoncteur (delais compris, echec rapide) ; delai <= 25 s ; 5 tests/min/admin ; `min_interval_s` |
| Donnees personnelles | telephone, nom, courriel au sous-traitant | carte seulement, normalises, non gardes ; registre des traitements, contrat (Q-PAY-10) |

## Annexe — sources NOKASH
Documentation officielle, hors depot : *NOKASH API Integration Guide v6* (11-2026) ; *NOKASH API Card Payment I_CARD
Cameroon v2*. Mode integration, en-tete `X-NK-Integration` et plafonds : Guide v6 §3 p. 5-6. Options payin/payout : §4
p. 8-9 (fixtures 01, 02). Payin et signature sortante `order_id:amount:user_phone:app_space_key` (HMAC-SHA256 hex, cle
i_space_key, en-tete `t=...,s=...`) : §5 p. 10-12. Code d'auth : §6 p. 13 (fixture 05). Statut 611 (query ou formulaire,
identifiant inconnu -> HTTP 403 Unauthorized, 30 s entre deux requetes) : §7 p. 14-15 (fixtures 03, 04). Rappel signe
`id:amount:orderId:status:phone` (valeurs telles que recues, absent = null, `t` non signe, `amount` en texte, chaque
(id, status) une fois, 401 si signature fausse) : §8 p. 16-17. Solde (`data.totalBalance`, `balancePerApps[]`) : §9 p. 18
(fixture 06). Carte : payin I_CARD v2 §II, reponse et `payment_url` (checkout.nokash.co) §III, rappel
`id:amount:orderId:status:user_name` §IV, statut §V. Fixtures : `apps/api/test/fixtures/nokash/` (capture I-08a, anonymisees).

## Precisions de la couture (backend, contre-revue 2026-12-04)
- D1 : un code present en base (tout etat, archive compris) n'est jamais servi par le fichier ; un premier chargement en echec ferme le registre.
- D5 : la version enregistree est exacte ou rien ; un paiement sans version pour un code de la base n'est servi par aucun client et passe `a_verifier`
  (decision de l'orchestrateur : aucun paiement reel n'existe encore, pas de migration de donnees).
- Page de paiement : scellee a la ligne du paiement (coffre S-01), servie au createur seul tant que le paiement est ouvert, purgee ensuite.

