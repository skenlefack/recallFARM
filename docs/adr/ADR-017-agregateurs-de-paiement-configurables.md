# ADR-017 — Agregateurs de paiement configurables dans l'administration (NOKASH par defaut)

Statut : PROPOSE (architecte, 2026-12-04) ; recommandations acceptees par le PO le 2026-12-04 (« ok pour tes
recommandations »), voir « Decisions PO ». Restent ouvertes les questions Q-PAY-xx non tranchees de docs/plan/questions.md.

## Decisions PO du 2026-12-04 (TRANCHEES)
- **D-07 cote paiement : NOKASH retenu.** CamPay n'est plus le defaut ; il reste un modele possible plus tard (un fichier de plus).
- **Pilote : formules seules** (Pro mensuel/annuel). Pas de panier multi-articles.
- **Moyens au pilote : mobile money (MTN MoMo, Orange Money) ET carte (I_CARD).** Le nom et le courriel du payeur
  sont recueillis pour la carte seulement (`payer_fields`) ; un moyen `carte` est ajoute au pack pays (tache M-01).
- **Remboursements manuels au pilote** : faits dans la console NOKASH puis enregistres dans l'admin
  (`POST /v1/admin/payments/{id}/manual-refund`). Le payout automatique (X5 `pre`, X6 `safe_retry`, X13
  `refund_webhook`) reste une extension future du descripteur, specifiee mais non livree.
- **Recommandations D1-D8 acceptees**, y compris : routage et suspension par un seul administrateur (motif + audit +
  notification), activation des versions et des secrets a quatre yeux.
- **Secrets NOKASH (mode integration)** deja poses par l'orchestrateur dans `infra/providers/connectors.env` (hors depot)
  sous `NOKASH_INTEGRATION_HEADER`, `NOKASH_I_SPACE_KEY`, `NOKASH_APP_SPACE_KEY` : le modele les reference en
  `${env:...}`. Import unique vers le magasin chiffre prevu (`POST .../secrets/import-env`, tache B-05) ; la variable
  reste une source de repli.
Etend ADR-002 (connecteurs JSON) sans le remplacer. Contrats : `docs/contracts/paiement-agregateurs.openapi.json`,
`docs/contracts/schemas/agregateur-descripteur.schema.json`, `docs/contracts/schemas/agregateur-modele.schema.json`,
modele `infra/providers/modeles/nokash.json`. Plan : `docs/plan/requests.md` (section 2026-12-04 P1.2 agregateurs).

## Contexte
Demande PO (2026-12-04) : « une configuration puissante pour parametrer tout type d'agregateur de paiement, NOKASH par
defaut, en ajouter d'autres et basculer comme on veut ». Aujourd'hui (ADR-002) un agregateur est un fichier JSON lu au
demarrage (`PROVIDERS_CONFIG_FILE`), secrets `${env:NOM}` dans `infra/providers/connectors.env`, routage
`routing.payment` = un connecteur par moyen. Changer d'agregateur = editer un fichier sur le serveur + redemarrer.
Le dossier 03/05/15 n'est pas dans le depot (Q-PAY-12) : volumetrie prise dans CLAUDE.md/consigne architecte
(50 000 utilisateurs, p95 < 300 ms ; paiements estimes <= 600 000/an, pointe ~ 5/s au renouvellement mensuel).

Ecarts du code actuel avec la documentation NOKASH (verifies dans le code, fichier:ligne au 000e8cf) :
- **N1** aucune signature sortante (`connector-http.ts` `callOnce` : auth seulement) ; NOKASH signe `order_id:amount:user_phone:app_space_key`, en-tete `t=..,s=..`.
- **N2** `inspectInbound` signe le corps brut (`signed_payload` doit contenir `{{body}}`, `connector.validation.ts` l. 58) ; NOKASH signe une chaine de champs, en-tete a paires, champ different selon le moyen (`phone` / `user_name`), valeur absente = `"null"`, `t` non signe (pas d'anti-rejeu temporel possible).
- **N3 (bloquant argent)** NOKASH repond HTTP 200 + `status` metier. Avec `success.path`, un `_ERROR`/`_UNKNOW` donne `ok=false`, puis `definitive = http_status < 500` (`payment.providers.ts` `initiate`) : le paiement passe **echoue** alors que l'issue est inconnue (le payeur peut avoir valide). Il faut des classes d'issue.
- **N4** statut seulement par `transaction_id` NOKASH : deja gere (`needsRef` -> « non interrogeable »), mais un payin expire sans reponse n'a aucun moyen de verification hors operateur.
- **N5** <= 1 statut / 30 s / transaction : la tache planifiee respecte (5 min min.), **pas** `POST /admin/payments/{id}/check` (clic repete).
- **N6** (futur, remboursements manuels au pilote) remboursement = code d'auth (2 min, usage unique) puis payout ; et « ne jamais renvoyer un payout en doute » contredit la relance actuelle apres issue inconnue (README providers : « une relance reutilise le meme refund_id ») : sans deduplication cote NOKASH, double versement possible.
- **N7** pas de liste : le rapprochement par `payment.status` existe deja (payment-ops `sources: statut`), sans extension.
- **N8** pas de variables `country`, code de moyen chez l'agregateur (`MTN_MOMO`, `CM_MOBILEMONEY`), nom/courriel du payeur (carte) ; `methods()` ne connait pas le pays.
- **N9** en-tete `X-NK-Integration` a envoyer seulement en mode integration ; plafonds 1 000 XAF/tx et 5 000/jour (jour WAT) ; minimum 200 XAF : aucune notion de limites ni de mode.
- **N10** course existante : `checkout` enregistre `routeOf(method)` puis `initiate` relit `paymentRoute(method)` (`billing.service.ts` l. 326-331) ; avec rechargement a chaud les deux peuvent differer -> le rappel du vrai connecteur serait refuse (« connecteur different »). `initiate` doit utiliser le connecteur enregistre.
- **N11** recherche par `provider_ref` filtree sur `raw->>'connector'` sans index (`billing.service.ts` l. 389) : balayage de `payments` a chaque rappel par reference.

## Options
1. **Statu quo fichier + redemarrage** : pas d'ecran, pas de bascule rapide, secrets en clair sur disque. Rejete (demande PO).
2. **Un adaptateur code par agregateur** (NokashProvider). Rejete : contraire a ADR-002 et a « tout est parametre ».
3. **Descripteurs en base, versionnes, edites dans l'admin, extensions generiques du descripteur** (retenu).
4. Coffre externe (Vault/KMS) pour les secrets : reporte (infra nouvelle pour un pilote mono-VM) ; le format `kid` le permet plus tard.

## Decision
**D1 Stockage et priorite.** Tables `payment_aggregators` (code = nom d'URL `/v1/connectors/<code>/payment`, etat),
`payment_aggregator_versions` (descripteur JSON immuable des sa soumission, empreinte SHA-256 du JSON canonique
`canonicalJson` + carte des generations de secrets), `payment_aggregator_secrets`, `payment_routes`,
`payment_aggregator_tests`, `payment_config_state` (une ligne : `generation`). Toutes avec `created_at`, `updated_at`,
`deleted_at`, `sync_version` (declencheur `rf_bump_sync_version`), `client_rev` ; aucune n'est synchronisee vers le mobile.
Validation = `validateProvidersConfig` (meme code que les fichiers) + regles propres a la base (D2). Le fichier reste
possible : registre = connecteurs du fichier (source `fichier`, lecture seule dans l'admin) ∪ agregateurs actifs en
base (source `admin`). Collision de nom : la base l'emporte, log `error` + bandeau admin (pas de refus de demarrage
provoque par un clic). `routing.payment` du fichier sert **seulement si** `payment_routes` n'a aucune route active ;
jamais de fusion. SMS/WhatsApp/USSD restent au fichier (ADR-016). Migration douce : bouton « Importer depuis le
fichier » -> brouillon gardant les `${env:...}` -> circuit normal d'activation.

**D2 Secrets.** Saisis dans l'admin, ecriture seule (`PUT .../secrets/{nom}` -> 204 ; lecture = `defini`,
`generation`, `kid`, `modifie_le`, `modifie_par`, indice 4 derniers caracteres seulement si longueur >= 16, Q-PAY-08).
Chiffrement d'enveloppe sans dependance (`node:crypto`) : une cle de donnees (DEK) aleatoire de 256 bits par valeur,
AES-256-GCM, IV 96 bits, AAD = `aggregator_id|nom|generation` (interdit l'echange de chiffres entre lignes) ; DEK
enveloppee par la cle maitresse (KEK) AES-256-GCM, AAD = `kid`. KEK hors base et hors depot :
`PAYMENT_SECRETS_KEYRING_FILE` (`/run/secrets/...`, `{active_kid, keys:{kid: base64 32 octets}}`, 0400), absente ->
aucun secret en base utilisable, l'admin le dit. Rotation : nouvelle KEK active, `npm run secrets:rewrap` re-enveloppe
les DEK (valeurs jamais dechiffrees sur disque), ancienne KEK retiree quand son compteur vaut 0 (`GET .../keyring`).
Rotation d'un secret = nouvelle generation attachee a un brouillon, active seulement avec la version (quatre yeux) ;
en entree, la generation precedente reste acceptee `secret_grace_h` (72 h) pour les rappels en vol. Dans un
descripteur en base, tout champ secret (auth, `sign.secret`, `inbound_auth.secret`, `value` d'en-tete d'auth) doit
etre `${secret:NOM}` ou `${env:NOM}` : un litteral est refuse (VALIDATION_ERROR). Valeurs jamais dans les reponses,
journaux, `audit_log` (diff = `{nom, generation, kid}`), rapports de test (masquage de toute occurrence des valeurs
dechiffrees), ni sauvegardes en clair. KEK sauvegardee a part (sequestre hors ligne, runbook devops), sinon une
restauration perd les secrets. `${env:NOM}` reste admis.

**D3 Bascule.** `payment_routes(country NULL = tout pays, method, aggregator_code, priority, weight, enabled)` ;
l'agregateur par defaut = route `country NULL`. Les moyens viennent du pack pays (code jamais en dur) ; une route vers
un moyen absent des packs publies est refusee. Choix a l'initiation : routes actives du (pays, moyen), puis toutes
pays ; on retire agregateur suspendu, disjoncteur ouvert, moyen non decrit, montant hors `limits` ; ordre par
`priority`, partage par `weight` a priorite egale (hachage de `payment_id`, stable ; Q-PAY-07). **Repli automatique
seulement apres un echec SUR** (classe `indisponible`, ou disjoncteur ouvert donc aucun appel) : le connecteur
suivant est ecrit sur le paiement AVANT l'appel, tentative journalisee dans `raw.attempts`, au plus
`max_attempts` (2). Jamais de repli apres `inconnu` (delai, 5xx, `_UNKNOW`) ni `refus_sur`. Disjoncteur par
agregateur dans Redis (`KvService.hit`, a defaut par instance) : fenetre, appels min., taux d'echec, duree
d'ouverture parametres (`payment_routing_settings`), demi-ouverture = un appel d'essai. **Un paiement reste au
connecteur qui l'a initie** (colonne `payments.connector`, D5) : statut, rappel, remboursement ne suivent jamais une
bascule. Interrupteur d'arret : `suspend` d'un agregateur (nouveaux paiements seulement ; rappels, statuts,
remboursements continuent) et arret global des nouveaux paiements (422 `PAY-SUSPENDED`), effet <= 2 s.

**D4 Activation sure.** Version : `brouillon` -> `soumise` (valide + test « connexion » reussi sur cette empreinte)
-> `approuvee` (un `platform_admin` qui n'a ni cree ni modifie la version, ni defini un secret de cette generation :
regle RG-PAR-04 du studio, rejet 422 `PAY-AGG-4YEUX`) -> `active` (activation par un `platform_admin`, l'ancienne
active passe `retiree`). Toute modification apres soumission = nouvelle version. Retour arriere = reactiver une
version `retiree` : nouvelle approbation (meme regle que le studio). Routage et suspension : un seul
`platform_admin`, motif obligatoire, audit + notification aux autres administrateurs (Q-PAY-06 : recommande, car les
cibles ont deja passe les quatre yeux). Hotes sortants limites par `PAYMENT_ALLOWED_HOSTS` (deploiement) + refus des
IP privees (SSRF, exfiltration). Rechargement a chaud : chaque ecriture qui change l'execution incremente
`payment_config_state.generation` dans sa transaction ; chaque instance relit la generation (cle primaire, cache 2 s)
avant initiation, rappel et statut, et reconstruit son registre si elle a change ; reconstruction en echec ->
registre precedent garde + log `error` + metrique. Pas de LISTEN/NOTIFY (connexion dediee, incompatible avec un
pooler en mode transaction).

**D5 Donnees de paiement.** Migration reversible : `payments.connector text`, `payments.connector_version int`,
`payments.country text` (remplies depuis `raw` et le compte payeur ; `raw.connector` reste ecrit pendant une
version), index `payments_connector_ref_idx (connector, provider_ref) WHERE provider_ref IS NOT NULL` (N11) et
`payments_connector_created_idx (connector, created_at)` (plafonds journaliers, rapprochement). Down : suppression des
colonnes et index (rien perdu, `raw` garde le connecteur).

**D6 Modeles.** Un modele = fichier JSON (schema `agregateur-modele.schema.json`) dans `PAYMENT_TEMPLATES_DIR`
(`infra/providers/modeles/`) : identite, hotes, doc, champs a saisir (`secret` | `param`), moyens couverts,
descripteur avec `${secret:x}` / `${param:y}`. Ajouter CamPay ou autre = deposer un fichier, sans code ; un
descripteur libre (editeur JSON) reste possible. **NOKASH = un seul connecteur avec variantes par moyen**
(`payment.methods.<code>`) plutot que deux connecteurs : memes cles, meme URL de rappel, meme requete de statut, un
seul disjoncteur ; la signature entrante differente est portee par `inbound_auth.variants`.

**D7 Extensions generiques du descripteur** (aucun code NOKASH ; detail dans le schema) :
X1 `sign` (signature sortante : algo, secret, champs du corps rendu, separateur, valeur absente, format d'en-tete
`t={{timestamp}},s={{signature}}`) ; X2 `inbound_auth.type = "hmac_fields"` (champs du corps, valeur telle que recue,
en-tete a paires cle=valeur, `variants` essayees en temps constant, chacune liee a des moyens) + `payment.webhook.inbound_auth`
(surcharge par operation) + `payment.webhook.dedupe` (cle d'evenement, ex. `id`+`status`) ; X3 `outcome` (classes
`accepte` | `refus_sur` | `indisponible` | `inconnu` par correspondances `equals`/`prefix`/`suffix`/`contains`, sans
regex : pas de ReDoS ; defaut `inconnu`) sur initiate, status, refund ; X4 `payment.status.min_interval_s` (planifie et
admin) ; X5 `pre` (appel prealable dont une valeur devient une variable, ex. `{{auth_code}}`, jamais journalisee) ;
X6 `payment.refund.safe_retry` (false = aucune relance apres issue inconnue, 409 `PAY-REFUND-UNKNOWN`, resolution
operateur seulement) ; X13 `payment.refund_webhook` + `POST /v1/connectors/<code>/refund` (le rappel d'un versement
n'arrive jamais sur `/payment`) — X5 sert au pilote pour le solde ; X6 et X13 sont FUTURS (remboursements manuels) ; X7 variables `{{country}}`, `{{payer_name}}`, `{{payer_email}}` (carte, minimisation) et
espaces `{{method.x}}`, `${param:x}`, `${secret:x}` ; X8 `payment.methods.<code>` (`vars`, surcharges `initiate`,
`ussd_push`, `limits`) ; X9 `optional_headers` (en-tete omis si vide) ; X10 `modes` (`integration`|`production` :
en-tetes et plafonds par mode, jour selon `day_tz`) ; X11 `payment.probe` et `payment.balance` (test sans mouvement
d'argent) ; X12 `limits` (min, max par transaction, plafonds journaliers payin/payout appliques chez nous avant appel).

**D8 Ecrans admin (web).** « Agregateurs » sous Paiements : liste (etat, sante/disjoncteur, defaut, moyens, version
active), fiche (parametres, secrets en ecriture seule, URL de rappel a copier, IP sortantes a declarer, hotes), table
de routage, versions (diff, approbation, activation, retour arriere), tests, journal. Pas de maquette dans
`docs/design` (Q-PAY-11) : style `Payments.tsx`, jetons CSS, textes FR courts + cles i18n, AA (axe-core).

## Consequences
- NOKASH s'active sans code : modele + 2 secrets + 1 parametre, test, quatre yeux, route. N3 et N10 corriges en passant.
- Dette/risques : registre par instance sans Redis (disjoncteur, anti-rejeu) ; secrets dechiffres en memoire du
  processus ; perte de la KEK = ressaisie de tous les secrets ; `hmac_fields` sans horodatage signe = rejeu possible,
  borne par la deduplication `(connecteur, id, statut)` et l'idempotence de `applyResult`.
- Couts : ~1 lecture par cle primaire par operation de paiement ; registre reconstruit seulement a changement.
- Hors perimetre : panier (non tranche), canaux SMS/USSD/WhatsApp (ADR-016, branche non fusionnee, aucune dependance),
  IP sortantes fixes (devops). La carte demande un moyen `carte` dans le pack `pays.CM` (nouvelle version, ADR-007) : tache M-01.
- Conformite (loi camerounaise 2024/017, ASVS 4.0 L2 V6.4/V7.1/V8/V4.3) : modele de menaces dans l'annexe.

## Annexe — modele de menaces (STRIDE court)
| Menace | Exemple | Parade |
|---|---|---|
| Usurpation | faux rappel « SUCCESS » | `hmac_fields` temps constant, 401 ; montant/devise compares ; dedupe (id, statut) ; un rappel d'un autre connecteur ne touche pas le paiement |
| Usurpation | compte admin vole qui redirige l'argent | quatre yeux sur version et secrets ; `PAYMENT_ALLOWED_HOSTS` ; notification ; pas de cible non approuvee |
| Alteration | modification SQL d'un descripteur ou d'un secret | empreinte verifiee au chargement ; AAD GCM liant ligne et generation ; audit en ajout seul |
| Repudiation | « je n'ai pas bascule » | `audit_log` (acteur, role, motif, avant/apres sans secret) |
| Divulgation | secret dans reponse, journal, rapport, sauvegarde | ecriture seule ; masquage ; chiffre au repos, KEK hors base ; litteraux refuses |
| Deni de service | agregateur en panne, test en boucle | disjoncteur + repli ; limitation des tests (5/min/admin) ; `min_interval_s` |
| Elevation | `ops` qui active ou lit un secret | ecriture = `platform_admin` ; `ops` lecture + sonde ; tests d'autorisation negatifs |
| Donnees personnelles | telephone, nom, courriel au sous-traitant | minimisation (nom/courriel seulement pour la carte), registre des traitements, contrat de sous-traitance (Q-PAY-10) |
