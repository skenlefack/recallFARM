# ADR-017 — Agregateurs de paiement configurables dans l'administration (NOKASH par defaut)

Statut : PROPOSE (architecte, 2026-12-04), revise apres la revue independante du 2026-12-04 (23 points, voir
« Revue »). Decisions PO du 2026-12-04 integrees ; questions encore ouvertes : docs/plan/questions.md (Q-PAY-06 et suivantes).
Etend ADR-002 (connecteurs JSON) sans le remplacer. Contrats : `docs/contracts/paiement-agregateurs.openapi.json` (0.2.0),
`docs/contracts/schemas/agregateur-descripteur.schema.json`, `docs/contracts/schemas/agregateur-modele.schema.json`,
modele `infra/providers/modeles/nokash.json`. Plan : `docs/plan/requests.md` (section 2026-12-04 P1.2 agregateurs, revisee).

## Decisions PO du 2026-12-04 (TRANCHEES)
- **D-07 cote paiement : NOKASH retenu.** CamPay n'est plus le defaut ; il reste un modele possible plus tard (un fichier de plus).
- **Pilote : formules seules** (Pro mensuel/annuel). Pas de panier multi-articles.
- **Moyens au pilote : mobile money (MTN MoMo, Orange Money) ET carte (I_CARD).** Nom et courriel du payeur recueillis
  pour la carte seulement (`payer_fields`) ; moyen `carte` ajoute au pack pays (tache M-01).
- **Remboursements manuels au pilote** : faits dans la console NOKASH puis enregistres dans l'admin
  (`POST /v1/admin/payments/{id}/manual-refund`). Payout automatique (X6, X13) = extension future, specifiee, non livree.
- **Recommandations D1-D8 acceptees** (« ok pour tes recommandations »).
- **Secrets NOKASH (mode integration)** poses par l'orchestrateur dans `infra/providers/connectors.env` (hors depot) :
  `NOKASH_INTEGRATION_HEADER`, `NOKASH_I_SPACE_KEY`, `NOKASH_APP_SPACE_KEY`, references en `${env:...}` par le modele.
  Import unique vers le magasin chiffre (tache B-05) ; la variable reste une source de repli explicite et journalisee.

## Contexte
Demande PO : « parametrer tout type d'agregateur de paiement, NOKASH par defaut, en ajouter d'autres et basculer comme on
veut ». Aujourd'hui (ADR-002) un agregateur est un fichier JSON lu au demarrage, secrets `${env:NOM}`, routage
`routing.payment` = un connecteur par moyen ; changer = editer un fichier sur le serveur et redemarrer. Le dossier 03/05/15
n'est pas dans le depot (Q-PAY-12) : volumetrie de CLAUDE.md (50 000 utilisateurs, p95 < 300 ms ; paiements estimes
<= 600 000/an, pointe ~ 5/s au renouvellement mensuel).

Ecarts du code (000e8cf) avec NOKASH et avec un stockage en base :
- **N1** aucune signature sortante (`connector-http.ts` `callOnce`).
- **N2** `inspectInbound` ne signe que le corps brut (`connector.validation.ts:52`, `{{body}}` exige) ; NOKASH signe une
  chaine de champs, en-tete a paires, champ selon le moyen, `t` non signe.
- **N3 (argent)** reponses en HTTP 200 + `status` metier. Avec `success.path`, `_ERROR`/`_UNKNOW` -> `ok=false` puis
  `definitive = http < 500` -> paiement **echoue** a tort (`payment.providers.ts` `initiate`). Sans `success.path`,
  `_BAD_INFOS` -> `ok=true`, pas de `data.id` -> `no_reference` non definitif -> **faux `en_attente`** qui bloque le
  payeur sous PAY-OPEN.
- **N4** statut seulement par l'identifiant NOKASH (gere : « non interrogeable »).
- **N5** <= 1 statut / 30 s / transaction : `POST /admin/payments/{id}/check` ne le respecte pas.
- **N6** (futur) payout = code d'auth puis versement ; la relance actuelle apres issue inconnue serait un double versement.
- **N7** pas de liste : rapprochement par statut deja present.
- **N8** pas de `country`, code de moyen chez l'agregateur, nom/courriel du payeur ; `methods()` ignore le pays.
- **N9** ni modes ni plafonds (1 000 XAF/tx et 5 000/jour en integration, minimum 200).
- **N10** `checkout` enregistre `routeOf()` puis `initiate` relit la route (`billing.service.ts` l. 326-331) : course avec le rechargement.
- **N11** recherche par reference filtree sur `raw->>'connector'` sans index (`billing.service.ts:589`).
- **N12** un rappel d'un autre connecteur est refuse (`billing.service.ts:597-603`) : incompatible avec un repli.
- **N13** le corps du rappel est stocke tel quel (`billing.service.ts:609`, `connectors.controller.ts:238`) : nom et courriel de la carte finiraient dans `payments.raw`.
- **N14** `resolveEnv` lit n'importe quelle variable (`template.ts:11-16`) ; `connector-http.ts:34` ignore `base_url` pour une
  URL absolue, `:134` suit les redirections, `token_url` n'est pas controle : exfiltration et SSRF possibles des que
  des administrateurs ecrivent des descripteurs.

## Options
1. Statu quo fichier + redemarrage : rejete (demande PO). 2. Un adaptateur code par agregateur : rejete (ADR-002).
3. **Descripteurs en base, versionnes, edites dans l'admin, extensions generiques** : retenu.
4. Coffre externe (Vault/KMS) : reporte (infra nouvelle pour un pilote mono-VM) ; le format `kid` le permet plus tard.

## Decision
**D1 Stockage et priorite.** Tables `payment_aggregators`, `payment_aggregator_versions` (immuable des la soumission),
`payment_aggregator_secrets`, `payment_routes`, `payment_routing_settings`, `payment_aggregator_tests`,
`payment_config_state` (une ligne : `generation`). Champs de synchro partout (`created_at`, `updated_at`, `deleted_at`,
`sync_version` + `rf_bump_sync_version`, `client_rev`) ; rien n'est synchronise vers le mobile. **Integrite** : chaque
version porte `integrity = HMAC-SHA256(cle derivee de la KEK par HKDF, info "payment-descriptor-v1", canonicalJson(descripteur
+ mode + params + generations de secrets))`, verifie au chargement (une version alteree en SQL n'est pas chargee, log
`error`) ; un simple SHA-256 en base ne protegerait rien. Le fichier reste possible : registre = fichier (source
`fichier`, lecture seule) ∪ base (source `admin`) ; collision de nom : la base l'emporte + log `error`. `routing.payment`
du fichier sert seulement si `payment_routes` n'a aucune route active ; la premiere table en base doit couvrir les moyens
que le fichier couvrait (422 `PAY-ROUTE-COVERAGE`, sauf `accept_uncovered` explicite). Import depuis le fichier = brouillon.

**D2 Secrets et references.** Ecriture seule (`PUT .../secrets/{nom}` -> 204 ; lecture : defini, source, generation,
kid, date, auteur, indice 4 caracteres si >= 16, Q-PAY-08). Enveloppe sans dependance (`node:crypto`) : DEK de 256 bits
par valeur, AES-256-GCM, IV 96 bits, AAD `aggregator_id|nom|generation` ; DEK enveloppee par la KEK (AES-256-GCM, AAD
`kid`) ; trousseau `PAYMENT_SECRETS_KEYRING_FILE` (0400, hors base et depot) ; `npm run secrets:rewrap` pour la rotation.
Une generation nouvelle est rattachee a un brouillon et n'agit qu'a l'activation (quatre yeux). Tolerance des anciennes
generations en entree : `PAYMENT_SECRET_GRACE_H` (deploiement, <= 72 h), pas un reglage d'admin. Regles du validateur
(au depot ET a l'execution) :
- **R1** `${env:X}` dans un descripteur en base seulement si X est declare par le modele (`fields[].env`) ou couvert par
  `PAYMENT_ENV_ALLOWLIST` (ex. `NOKASH_*`) ; sinon 422 `PAY-AGG-ENV-FORBIDDEN`. Le resolveur des descripteurs en base
  ne voit que ces variables (pas `process.env`). Empeche `${env:JWT_ACCESS_SECRET}` place dans un champ renvoye.
- **R2** chaque chemin `secret_paths` du modele est une reference ; **R3** aucune valeur du descripteur ne contient la
  valeur d'un secret connu de l'agregateur (422 `PAY-AGG-LITERAL-SECRET`) ; **R6** apres import d'un secret, `${secret:}`
  est exige ; un repli explicite sur `${env:}` est une nouvelle version, journalisee `repli_env`.
- Masquage : toute valeur resolue de `${env:}`/`${secret:}` est remplacee par `***` dans rapports de test, erreurs,
  journaux ; les URL sortantes ne sont jamais journalisees (NOKASH met des cles dans l'URL d'auth et de solde).
- Jamais dans `audit_log` (diff `{nom, generation, kid}`) ni dans les reponses. KEK en sequestre hors ligne (Q-PAY-13).

**D3 Sortie reseau (SSRF).** Une seule garde, appelee pour l'URL FINALE de toute requete (initiate et surcharges par
moyen, status, refund, probe, balance, `pre.request`, `token_url`) : https obligatoire, hote dans `PAYMENT_ALLOWED_HOSTS`,
`redirect: 'error'`, resolution DNS epinglee (agent `undici` avec `connect.lookup`) qui refuse loopback, privees RFC 1918,
lien local, CGNAT 100.64/10, ULA, adresses de metadonnees. `redirect_url` renvoyee au payeur : https et hote dans
`redirect_hosts` du descripteur. **Dependance nouvelle : `undici`** (meme moteur que le `fetch` de Node 22, version epinglee,
licence MIT) : seule facon d'epingler la resolution avec `fetch` ; alternative ecartee : `http.request` refait a la main.

**D4 Bascule.** `payment_routes(country NULL = tout pays, method, aggregator, priority, weight, enabled)`. Moyens du pack
pays seulement. Choix : routes du (pays, moyen) puis tout pays ; on retire suspendu, disjoncteur ouvert, moyen non decrit,
hors `limits` ; ordre par priorite ; poids a priorite egale par `HMAC(sel serveur, payment_id)` (le client choisit
`payment_id`). **Disjoncteur** (Redis `KvService.hit`, sinon par instance) : compte `indisponible` ET `inconnu` (delai, 5xx,
`_UNKNOW`) ; une panne lente ouvre donc le disjoncteur pour les paiements SUIVANTS. **Repli du paiement en cours**
seulement si la regle d'issue porte `failover: true` (classe `indisponible`) ou si le disjoncteur est ouvert (aucun appel) ;
jamais apres `inconnu` ni `refus_sur`. Avant l'appel suivant, le connecteur est ajoute a `payments.attempted_connectors`
et ecrit dans `payments.connector`. **Un rappel de tout connecteur tente est accepte** (corrige N12) ; une seconde
confirmation par un autre connecteur passe `needs_review` (`double_confirmation`) pour remboursement manuel (test e2e
obligatoire). Budget : toutes tentatives <= `initiate_budget_s` (25 s ; client mobile 40 s), chaque tentative recoit
`min(timeout_ms, reste)`. Plafonds journaliers : compte sous `pg_advisory_xact_lock` (espace ADR-013, connecteur + jour de
`day_tz`), statuts `initie`, `en_attente`, `a_verifier`, `confirme`. Arret d'urgence par agregateur et arret global
(422 `PAY-SUSPENDED`) : nouveaux paiements seulement, effet <= 2 s.

**D5 Activation sure et rechargement.** `brouillon` -> `soumise` (valide, secrets definis, test « connexion » reussi sur
cette integrite) -> `approuvee` (un autre `platform_admin`, ni auteur, ni editeur, ni auteur d'un secret de la version :
RG-PAR-04, 422 `PAY-AGG-4YEUX`) -> `active`. Le **mode** (integration/production) appartient a la version (quatre yeux),
jamais a la fiche. Tests : `connexion` et `solde` sur toute version (R1 et masquage s'appliquent) ; `paiement_plafonne`
(vrai paiement, `purpose = test`, exclu des droits) seulement sur version approuvee ou active (422
`PAY-AGG-TEST-UNAPPROVED`). Routage, suspension, reglages bornes du disjoncteur : un seul `platform_admin`, motif, audit,
notification (Q-PAY-06). Rechargement : chaque ecriture qui change l'execution incremente `generation` dans sa transaction ;
chaque instance la relit (cache 2 s) avant initiation, rappel et statut ; echec de reconstruction = registre precedent +
metrique. **Versions retirees** : le registre garde chargee toute version retiree referencee par un paiement ouvert
(`payments.connector_version`) ; statut et remboursement utilisent la version du paiement ; un rappel est verifie par la
version active puis par ces versions ; l'activation affiche un avertissement si le format du rappel change alors que des
paiements sont ouverts.

**D6 Donnees de paiement.** Migration reversible : `payments.connector`, `connector_version`, `country`,
`attempted_connectors text[]` (remplies depuis `raw` et le compte payeur), index `payments_connector_ref_idx (connector,
provider_ref) WHERE provider_ref IS NOT NULL` et `payments_connector_created_idx (connector, created_at)`. `applyResult`
passe de `raw->>'connector'` a ces colonnes (tache B-08). **Down** : recopie `connector_version`, `country`,
`attempted_connectors` dans `raw` puis supprime colonnes et index (aucune perte). Rappels : seuls les champs de
`webhook.keep_fields` sont gardes dans `raw.events[].body` et journalises (corrige N13).

**D7 Modeles.** Fichier JSON dans `PAYMENT_TEMPLATES_DIR` : identite, hotes, champs a saisir (`fields`, avec `env`
autorise), `secret_paths`, descripteur. Ajouter CamPay = un fichier. **NOKASH = un connecteur, une variante par moyen.**

**D8 Extensions du descripteur** (generiques ; detail et regles R1-R8 dans le schema) : X1 `sign` (champs du corps rendu,
`missing`, `empty` explicite, format d'en-tete) ; X2 `hmac_fields` : **un seul analyseur** JSON donne valeur et litteral,
**corps a cle en double refuse (401)**, variantes en temps constant liees aux moyens, **R5** tout chemin lu par le rappel est
signe dans chaque variante, `dedupe`, `keep_fields`, surcharge par operation ; X3 `outcome` (classes, matchers sans regex,
`failover` explicite) ; X4 `min_interval_s` (planifie + `check` -> 429 `PAY-STATUS-TOO-SOON`) ; X5 `pre` ; X6 `safe_retry`
(futur) ; X7 `{{country}}`, `{{payer_name}}`, `{{payer_email}}` ; X8 `payment.methods.<code>` (surcharge validee comme une
requete) et `payer_fields` en objets (`normalize: ascii_alnum_space`, `pattern` : « Helene N Guessan » ; normalise au
checkout, envoye et signe tel quel) ; X9 `optional_headers` (resolution souple) ; X10 `modes` ; X11 `probe`, `balance` ;
X12 `limits` et `amount_unit` (`major` converti par l'exposant ISO 4217) ; X13 `refund_webhook` (futur).

**D9 Ecrans admin (web).** « Agregateurs » sous Paiements : liste, fiche (secrets en ecriture seule, URL de rappel, IP a
declarer, hotes), versions (diff, approbation, activation), routage, tests, journal ; « Remboursement manuel » dans
Paiements. Pas de maquette (Q-PAY-11) : style `Payments.tsx`, jetons, i18n, AA.

## Revue independante du 2026-12-04 (relecteur) — suite donnee
Corriges : 1 (R1, masquage, test payant sur version approuvee), 2 (R2, R3), 3 (D3), 5, 6, 7, 8, 9, 10 (fragment 0.2.0),
11 (recette : test payant de 200 XAF, 3 jours), 12 (plan), 13 (N2, N3, N11), 14, 15, 16, 17, 18, 19, 20, 21, 22, 23.
Point 4 en partie conteste : la documentation NOKASH resumee par l'orchestrateur dit pour le statut « query **ou** form » :
le formulaire est garde (la cle ne passe pas dans l'URL) ; pour le code d'auth du **solde**, elle dit « i_space_key seul » :
l'auth du solde reste sans `app_space_key` (celle du payout futur l'a). Le choix de signature carte est rendu explicite
(`sign.empty = as_is`, telephone toujours fourni au checkout) et reste ouvert (Q-PAY-16 c). Les deux hypotheses sont
verifiees sur reponses reelles (I-08) **avant toute route** ; les URL sortantes sont masquees de toute facon.

## Consequences
- NOKASH s'active sans code : modele + 3 secrets (0 parametre), tests, quatre yeux, routes. N3, N10, N11, N12, N13, N14
  corriges en passant.
- Dette : disjoncteur et anti-rejeu par instance sans Redis ; secrets dechiffres en memoire ; perte de KEK = ressaisie ;
  `hmac_fields` sans horodatage signe = rejeu borne par `dedupe` et l'idempotence ; repli apres `indisponible` garde un risque
  de double debit, detecte (`double_confirmation`) et rembourse a la main (Q-PAY-18).
- Couts : ~1 lecture par cle primaire par operation de paiement ; une resolution DNS par appel sortant.
- Hors perimetre : panier ; canaux SMS/USSD (ADR-016) ; IP sortantes fixes (devops) ; moyen `carte` du pack (M-01).
- Conformite : loi camerounaise 2024/017, ASVS 4.0 L2 (V4.3, V6.4, V7.1, V8, V12.6 SSRF) : annexe.

## Annexe — modele de menaces (STRIDE court)
| Menace | Exemple | Parade |
|---|---|---|
| Usurpation | faux rappel « SUCCESS », cle `status` en double | `hmac_fields` temps constant ; cle en double -> 401 ; R5 ; montant/devise compares ; dedupe |
| Usurpation / elevation | admin qui exfiltre `${env:JWT_ACCESS_SECRET}` via un test pour forger le jeton d'un 2e admin | R1 (resolveur restreint), masquage, test payant seulement sur version approuvee, tests negatifs S-03 |
| Usurpation | compte admin vole qui redirige l'argent | quatre yeux sur version, mode et secrets ; `PAYMENT_ALLOWED_HOSTS` ; notification |
| Alteration | modification SQL d'un descripteur ou d'un secret | HMAC d'integrite derive de la KEK ; AAD GCM ; audit en ajout seul |
| Repudiation | « je n'ai pas bascule » | `audit_log` (acteur, role, motif, avant/apres sans secret) |
| Divulgation | secret dans reponse, journal, rapport, URL, sauvegarde ; nom/courriel dans `raw` | ecriture seule ; masquage ; R2/R3 ; `keep_fields` ; chiffre au repos, KEK hors base |
| SSRF | URL absolue, redirection ou `token_url` vers 169.254.169.254 ou le reseau interne | garde D3 sur l'URL finale, DNS epingle, `redirect: 'error'` |
| Deni de service | agregateur lent, test en boucle | disjoncteur (delais compris) ; budget 25 s ; 5 tests/min/admin ; `min_interval_s` |
| Donnees personnelles | telephone, nom, courriel au sous-traitant | carte seulement, normalises, non gardes ; registre des traitements, contrat (Q-PAY-10) |
