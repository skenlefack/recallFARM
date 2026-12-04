# Modèle de menace : secrets et sortie réseau des agrégateurs de paiement (P1.2, vagues 1 et 2)

Décision : ADR-017 (D1 intégrité, D2 secrets, D3 sortie réseau, annexe STRIDE). Décisions PO : Q-PAY-19 (purge des `NOKASH_*`
après import), Q-PAY-20 (`https.request` + `lookup`, sans dépendance). Tâches : S-01, S-02 (vague 1), S-04, S-03 (vague 2).
Code : `apps/api/src/common/security/secret-box.ts`, `apps/api/src/common/security/egress-guard.ts`,
`apps/api/src/scripts/secrets-rewrap.ts` (compile en `dist/scripts/secrets-rewrap.js`, `npm run secrets:rewrap[:prod]` ; logique : `secrets-rewrap.runner.ts`). Tests : `secret-box.spec.ts` (99 cas),
`egress-guard.spec.ts` (132 cas), `secrets-rewrap.runner.spec.ts` (24 cas), 100 % des lignes et des branches des trois modules.

Ce document couvre les briques livrées en vague 1 et, en vague 2, les routes de secrets (S-04) et les tests négatifs de
bout en bout (S-03) : voir « Vague 2 » en fin de document. Le registre B-02, le client `fetchLike` I-09 et l'exécuteur de
tests I-07 y seront complétés à leur livraison.

## Flux

1. **Écriture d'un secret** (S-04, B-03) : l'administrateur envoie une valeur. `SecretBox.seal({aggregatorId, name,
   generation}, valeur)` tire une DEK de 256 bits, chiffre la valeur en AES-256-GCM (IV 96 bits, AAD
   `aggregator_id|nom|generation`), enveloppe la DEK par une clé dérivée de la KEK active (AAD `rfsb1|dek|kid|ligne`). La base
   reçoit `kid` et `envelope`. La valeur n'est jamais relue par une route.
2. **Signature d'une version** (B-03) : `SecretBox.sign(descriptorIntegrityPayload(...))` donne `integrity` (HMAC-SHA256 par
   HKDF(KEK, "payment-descriptor-v1") sur le JSON canonique strict) et `integrity_kid`. Le contenu signé porte l'agrégateur,
   le numéro de version, le descripteur, le mode, les paramètres et les générations de secrets.
3. **Chargement** (B-02) : `loadKeyringFromEnv()` lit le fichier monté `PAYMENT_SECRETS_KEYRING_FILE` ; chaque version est
   vérifiée (`verify`), chaque secret ouvert (`open`). Toute `SecretBoxError` rend l'agrégateur **indisponible**
   (`err.rule` : PAY-AGG-KEYRING, PAY-AGG-SECRET-MISSING).
4. **Appel sortant** (I-09) : `createEgressFetch(policy)` remplace `fetch` dans `ConnectorHttp`. Contrôle de l'URL, résolution
   par le `lookup` de la requête (toutes les adresses vérifiées), connexion à l'adresse vérifiée, TLS vérifié sur le nom,
   réponse bornée.
5. **Rotation de KEK** (exploitation, runbook D-01, mode `secrets-rewrap` de l'entrypoint qui transmet `MIGRATION_DATABASE_URL`
   sous le nom `DATABASE_URL`) : nouvelle clé ajoutée et rendue active, redémarrage, `secrets-rewrap
   --apply` (DEK ré-enveloppées et HMAC recalculés dans une transaction), puis `--retire <kid> --out <fichier>` qui écrit un
   trousseau sans l'ancienne clé, refusé tant qu'elle sert.

## Hypothèses d'attaquant

- **A1** : accès en écriture à la base (injection SQL, rôle `rf_app` compromis, sauvegarde modifiée). Pas d'accès au fichier
  de trousseau ni à la mémoire du processus.
- **A2** : compte `platform_admin` volé ou malveillant. Il écrit des descripteurs (URL, `token_url`, en-têtes) et lance des
  tests, mais ne lit aucun secret.
- **A3** : contrôle d'un DNS ou d'un serveur sur le chemin de l'agrégateur (DNS rebinding, redirection, faux certificat).
- **A4** : lecture des journaux, des rapports de test ou des sauvegardes.
Hors champ : accès root à l'hôte (lecture de la KEK et de la mémoire), compromission de l'agrégateur lui-même.

## STRIDE

| Menace | Scénario | Parade | Preuve (test) |
|---|---|---|---|
| Altération (T), A1 | Modifier le chiffré, l'IV, la DEK enveloppée | GCM authentifie chaque partie ; échec = `DECRYPT_FAILED`, agrégateur indisponible | « alteration detectee : IV de la DEK, DEK enveloppee, IV de la valeur, chiffre » |
| Altération (T), A1 | Copier le secret d'un agrégateur (ou d'une génération) sur une autre ligne | AAD = ligne pour la valeur ET pour la DEK | « AAD : autre agregateur, autre nom, autre generation (echange de lignes) », « echange de la seule DEK » |
| Altération (T), A1 | Changer `kid` (colonne ou enveloppe) | Colonne différente de l'enveloppe : `ENVELOPE_INVALID` ; kid dans l'AAD de la DEK : `DECRYPT_FAILED` ; kid absent : `KID_UNKNOWN` | « kid falsifie : colonne... », « ... vers une autre cle chargee », « kid inconnu du trousseau » |
| Altération (T), A1 | Modifier en SQL un descripteur, un mode, des paramètres, une génération ; copier une version sur un autre agrégateur ou un autre numéro | HMAC avec `integrity_kid` sur un contenu qui nomme agrégateur et version | « alteration : descripteur, mode, parametre, generation, autre agregateur, autre version » |
| Altération (T), A1 | Faire re-signer une version altérée par la rotation | `rewrapBatch` vérifie l'ancien HMAC et déchiffre la valeur avant de réécrire ; une ligne fausse n'est jamais réécrite et bloque le retrait de la clé | « rewrap ne blanchit jamais une ligne alteree », exécution réelle (v2 altérée : `INTEGRITY_FAILED`, code 2, retrait refusé) |
| Altération (T) | Retirer une clé encore utilisée (perte des secrets) | `keyringWithout` refuse la clé active et toute clé avec secrets + versions > 0 ; fichier écrit en création exclusive | « la vue du trousseau interdit de retirer... », « keyringWithout : refuse la cle active... », exécution réelle (code 3) |
| Divulgation (I), A1 et A4 | Lire un secret dans la base ou une sauvegarde | Chiffré au repos, KEK hors base et hors dépôt (fichier monté 0400) | « chiffre puis dechiffre... » (le chiffré ne contient ni la valeur ni son hex) |
| Élévation (E), A2 | Faire signer un contenu choisi sous un usage qui dérive la clé d'enveloppe (oracle) | Usages du HMAC en liste fermée (`INTEGRITY_PURPOSES`) | « usage hors liste fermee refuse » |
| Divulgation (I) | Lire la KEK par une méthode publique | Matériel des clés dans une `WeakMap` interne au module, aucune méthode ne le rend | « expose les kid mais jamais les cles » (liste des propriétés) |
| Altération (T) | Remplacer le trousseau entre le contrôle des droits et la lecture | `open`, puis `fstat` et lecture sur le même descripteur ; borne aussi sur le contenu lu | « controle et lecture sur le MEME descripteur », « fichier qui grossit » |
| Divulgation (I), A4 | KEK dans un journal ou une erreur | `Keyring` masque ses clés (inspect, JSON, toString) ; messages sans valeur, sans clé, sans chemin ; erreur de `JSON.parse` non reprise | « expose les kid mais jamais les cles », « refuse un trousseau invalide (sans citer la cle) », « fichier absent ou illisible (sans le chemin) » |
| Divulgation (I), A2 et A4 | Valeur résolue renvoyée dans une erreur, un journal ou un rapport, encodée ou changée de casse | `createRedactor` : brut, URL, formulaire, double encodage, JSON, JSON ASCII, hex, base64 et base64url à tout alignement, sans casse | « Masquage » (11 formes, 3 alignements base64, caractères spéciaux) |
| Divulgation (I), A2 | Exfiltrer un secret dans le nom d'hôte ou le chemin (`https://<secret>.evil/...`) | Hôte exact de `PAYMENT_ALLOWED_HOSTS` ; message d'erreur sans hôte ni URL ; `safeUrlForLog` ne garde que l'origine | « le message d un hote refuse ne cite ni l hote ni l URL », « safeUrlForLog » |
| SSRF, A2 | URL `http`, IP littérale, identifiants, port non déclaré, sous-domaine, point final | Refus avant toute résolution | « egressRequest : refus avant tout appel » (10 cas, résolveur jamais appelé) |
| SSRF, A3 | DNS qui renvoie une adresse interne, ou une publique ET une privée | `lookup` épinglé : toutes les adresses vérifiées, unicast global seul ; la socket utilise ce `lookup`, sans seconde résolution | « une adresse privee parmi plusieurs (all vrai/faux) », « DNS qui renvoie une adresse publique ET une privee : serveur jamais contacte », « SANS le crochet de test, 127.0.0.1 est refuse » |
| SSRF, A3 | NAT64 (`64:ff9b::/96`), `::ffff:`, métadonnées (169.254.169.254, `fd00:ec2::254`), CGNAT, 0/8, 192.0.0/24, 198.18/15, multicast, diffusion, 6to4, Teredo | Classification par `net.BlockList` : IPv4 par liste de refus IANA, IPv6 limité à 2000::/3 moins documentation, 2001::/23, 2002::/16 | « classifyAddress » (50 adresses) |
| SSRF, A3 | Redirection 302 vers une cible interne | Aucune redirection suivie (`https.request` ne suit pas) ; 3xx refusé, `Location` jamais lue | « redirection 302 : la cible n est jamais contactee », « createEgressFetch... redirect jamais suivi » |
| Usurpation (S), A3 | Faux serveur, certificat pour un autre nom, autorité inconnue | `servername` = nom d'hôte, `rejectUnauthorized: true` imposé, TLS >= 1.2, `assertSafeTlsOptions` avant l'appel ; `NODE_TLS_REJECT_UNAUTHORIZED=0` refusé au démarrage | « certificat pour un autre nom », « certificat non approuve », « options passees a https.request », « assertSafeTlsOptions refuse », « refuse NODE_TLS_REJECT_UNAUTHORIZED=0 » |
| Usurpation (S) | Proxy d'environnement (`HTTPS_PROXY`, `NODE_USE_ENV_PROXY`) qui détourne la sortie | Agent dédié (`agent: false`) : aucun proxy ; proxy de sortie hors pilote (ADR-017 D3) | « proxy hors pilote : HTTPS_PROXY est ignore » |
| Élévation (E) | Contourner la garde par les crochets de test | Crochets refusés hors `NODE_ENV=test` | « crochets de test refuses hors NODE_ENV=test » |
| Déni de service (D) | Réponse énorme, bombe de compression, agrégateur lent, en-tête ou méthode invalides | 1 Mo (flux et `content-length`), `accept-encoding: identity` et corps compressé refusé, délai <= 25 s, `AbortSignal` honoré, entrées invalides en `EGRESS_CONFIG` | « reponse au-dela de 1 Mo », « delai borne », « content-encoding compresse refuse », « en-tete host, corps non pris en charge... » |
| Répudiation (R) | « Je n'ai pas fait tourner ni retiré la clé » | `secrets-rewrap --apply` et `--retire` écrivent dans `audit_log` (`payment_keyring`, kid et compteurs, sans valeur), dans la transaction, avant le fichier | « cle libre : audit AVANT le fichier », « ecriture du fichier impossible : ROLLBACK », exécution réelle |
| Divulgation (I) | Nouveau trousseau (avec des clés) écrit n'importe où dans le conteneur, ou par-dessus un fichier existant | En production, `--out` doit être un fichier sous `/out` (chemin résolu, `..` refusé) ; écriture 0400 en création exclusive (`wx`, qui refuse aussi un lien symbolique existant) | « production : --out hors de /out refuse », « outPathAllowed » |
| Altération (T) | Retrait concurrent d'une rotation, ou décidé sur un usage périmé | `--retire` sous `pg_advisory_xact_lock`, usage recompté dans la transaction ; brouillons (non signés) exclus | « cle encore utilisee : usage recompte sous verrou », « les brouillons sont exclus » |
| Usurpation (S) | En-tête à caractère de contrôle ou erreur synchrone de `https.request` qui sort brute (avec la valeur) | Valeurs d'en-tête validées ; `https.request` sous try, toute erreur devient `EgressError` | « en-tete host, corps non pris en charge... », « erreur synchrone de https.request » |

## Données personnelles et conservation

Ces modules ne traitent aucune donnée personnelle : ni téléphone, ni nom, ni courriel (le nom et le courriel du payeur
carte passent par I-09 et B-06, hors de ce document). Les secrets d'agrégateur sont conservés chiffrés tant que leur
génération sert (tolérance `PAYMENT_SECRET_GRACE_H` <= 72 h après activation d'une nouvelle génération, B-03). Les
anciennes clés maîtresses sont retirées dès que plus rien ne les utilise. Le trousseau n'est jamais sauvegardé avec la base
(séquestre séparé, Q-PAY-13).

## En-têtes, limitation de débit, journal

- Pas de route HTTP dans ce lot : en-têtes et limitation de débit relèvent de S-04 (routes de secrets) et I-07 (tests
  admin, 5/min/admin).
- Les erreurs portent un code stable (`EgressError.code`, `SecretBoxError.code` et `.rule`) et un message sans donnée de
  l'appelant ; les erreurs système sont réduites à leur code (`ECONNREFUSED`, `ERR_TLS_CERT_ALTNAME_INVALID`), sans adresse.

## Constats (vague 1)

| ID | Gravité | Constat | Suite |
|---|---|---|---|
| PAY-SEC-01 | **élevé** (préexistant, N14) | `connector-http.ts` suit les redirections, accepte une URL absolue hors `base_url` et ne contrôle pas `token_url`. La garde existe mais n'est pas encore branchée. | **Bloquant pour activer des descripteurs écrits dans l'admin** (B-02) tant que I-09 n'a pas branché `createEgressFetch` et `assertEgressStartupSafe` sur toutes les requêtes. Ne bloque pas la fusion de S-01 et S-02, qui ajoutent du code sans l'activer. Demande ouverte (requests.md, N14). |
| PAY-SEC-02 | moyen | Le déclencheur d'immuabilité des versions (B-01) doit laisser mettre à jour `integrity` et `integrity_kid`, sinon la rotation de KEK est impossible. | Demande à backend-economie-reseau (requests.md). |
| PAY-SEC-03 | ~~moyen~~ résolu | Le lanceur n'était pas compilé dans l'image. | Q-PAY-22 tranchée : `src/scripts/secrets-rewrap.ts`, présent dans `dist/`, couvert par lint et tsc. |
| PAY-SEC-04 | moyen (préexistant, hors lot) | `npm audit --omit=dev` : 13 avis modérés, dont de nouveaux depuis `cve-npm-2026-12-02.md` (`@nestjs/core` GHSA-36xv-jgw5-4q75, `csv-parse` GHSA-8cw4-87c7-c6xx, `typeorm` GHSA-9ggv-8w38-r7pm, `qs`, `file-type`, `glob`, `minimatch`, `uuid`). Aucune dépendance ajoutée par ce lot. | Triage à faire dans une tâche CVE dédiée (mise à jour de `cve-npm`). |
| PAY-SEC-05 | faible | Masquage base64 d'une valeur insérée dans un blob plus long (`Basic id:secret`) : jusqu'à 2 ou 3 caractères de bord peuvent rester visibles (bits partagés avec les octets voisins). | Accepté : moins de 18 bits révélés sur un secret d'au moins 96 bits ; les appelants enregistrent aussi la chaîne composée. |
| PAY-SEC-06 | faible | Secrets déchiffrés en mémoire (chaînes JS non effaçables) ; DEK et tampons sont remis à zéro au mieux. | Dette déjà inscrite dans l'ADR-017. |
| PAY-SEC-07 | faible | Le contrôle du mode du fichier de trousseau est ignoré sous Windows (pas de bits POSIX). | Production sous Linux ; test dédié. |
| PAY-SEC-08 | faible | Les autorités de certification système (et `NODE_EXTRA_CA_CERTS`) sont approuvées. | Accepté pour le pilote ; épinglage de clé publique possible plus tard si l'agrégateur le documente. |

Aucun constat critique. Le seul constat élevé est préexistant et déjà suivi ; il conditionne l'activation (B-02, I-09) et
non la fusion de cette vague.

## Écarts à l'ADR-017 (renforcements)

- AAD de la DEK : `rfsb1|dek|kid|aggregator_id|nom|generation` au lieu de `kid` seul, pour qu'une DEK copiée d'une ligne
  à l'autre ne s'ouvre pas.
- DEK enveloppée par HKDF(KEK, "rf-secret-box/dek-wrap/v1") plutôt que par la KEK brute : une clé dérivée par usage
  (enveloppe, intégrité).
- Contenu HMAC : l'agrégateur et le numéro de version s'ajoutent à descripteur + mode + params + générations, pour
  refuser l'échange de versions entre lignes.

## Vague 2 : routes de secrets (S-04) et tests négatifs de bout en bout (S-03)

Code : `apps/api/src/billing/aggregators/secrets.{rules,box,service,controller,throttler}.ts` (chemin accordé par backend-economie-reseau),
liaison dans `aggregators.module.ts`. Tests : `secrets.spec.ts` (29 cas, 100 % des lignes et des branches de `secrets.rules.ts`
et `secrets.box.ts`), `test/sec-payment-secrets.e2e-spec.ts` (21 cas, API réelle et vrai coffre), `test/sec-paiement-s03.e2e-spec.ts`
(8 cas), `test/sec-paiement-s03-attente.e2e-spec.ts` (16 cas en `it.failing`). Couverture fusionnée de `secrets*` : lignes 100 %,
branches 176/181 ; les 5 restantes sont les gardes `typeof X === "function"` émises par TypeScript pour les métadonnées des
constructeurs Nest (inatteignables).

### Flux nouveaux

6. **Définir un secret** : `PUT /v1/admin/payment-aggregators/{code}/secrets/{name}` `{version, value}` (platform_admin). Sous le
   verrou de la ligne de l'agrégateur : brouillon exigé (409 `PAY-AGG-STATE`), nom déclaré par le modèle (ou, sans modèle, référencé
   par le brouillon), forme (`min_length` du modèle, jamais < 12 ; 4 096 octets ; ni caractère de contrôle ni espace de bord :
   422 `PAY-AGG-SECRET-FORMAT` avec un code de raison), R3 (valeur déjà écrite en clair dans le brouillon : 422
   `PAY-AGG-LITERAL-SECRET` avec les chemins), coffre chargé (422 `PAY-AGG-KEYRING`). Nouvelle génération scellée, rattachée au
   brouillon (`version_id`), indice des 4 derniers caractères si >= 16 ; la personne rejoint `editors` ; `audit_log`
   `secret_defini` `{nom, generation, kid}`. Réponse 204 sans corps.
7. **Importer depuis l'environnement** : `POST .../secrets/import-env` `{version, names}`. Seules les variables déclarées par le
   modèle (`fields[].env`) sont lues, une par une (jamais `process.env` entier) ; nom sans variable déclarée ou variable absente :
   422 `PAY-AGG-ENV-MISSING` (noms de champ et de variable, jamais de valeur), tout ou rien. Génération `source = env`, puis le
   brouillon passe de `${env:X}` à `${secret:nom}` (R6) ; `audit_log` `secret_importe` `{nom, generation, kid}` et
   `brouillon_modifie` `{version, references}`. Idempotent : un nom déjà importé dans ce brouillon ne l'est pas deux fois.
8. **État** : `GET .../secrets` (platform_admin, ops) : défini, source, génération en vigueur (celle figée par la version active),
   génération en attente (brouillon), kid, date, auteur, indice ; `Cache-Control: no-store`. L'enveloppe n'est jamais lue par ces
   requêtes. `source` : `magasin` (posé par PUT), `env` (importé de l'environnement, ou encore lu par `${env:}` avant import),
   `absent`.
9. **Trousseau** : `GET /v1/admin/payment-secrets/keyring` (platform_admin) : kid actif, par kid le nombre de secrets et de versions
   signées, chargé, retirable (`keyringView` de S-01, requête d'usage de `secrets-rewrap`). Le coffre est chargé une fois au démarrage
   (`PAYMENT_SECRET_BOX`) et sert aussi de clé d'intégrité des versions (`PAYMENT_INTEGRITY`, demande B-03).

### STRIDE des flux nouveaux

| Menace | Scénario | Parade | Preuve (test) |
|---|---|---|---|
| Divulgation (I), A2 | Relire un secret par l'API | Écriture seule : 204 sans corps ; l'état ne sélectionne jamais `envelope` ; indice de 4 caractères seulement à partir de 16 | e2e « 204 sans corps... », « etat : SecretStatusView sans valeur, no-store » ; S-03 « lectures des agregateurs, versions, secrets, journal, trousseau » |
| Divulgation (I), A4 | Valeur dans `audit_log`, un message d'erreur, un journal de processus | Diff `{nom, generation, kid}` ; erreurs = code de raison et chemins ; aucun `Logger` dans le service ; messages de class-validator sans valeur ; JSON illisible : « Corps JSON invalide » | e2e « audit_log de l agregateur : aucune valeur ni forme encodee », « nom, champ inconnu, version, longueur... » (12 formes absentes), « rien sur stdout ni stderr » |
| Divulgation (I), A1 | Valeur en clair en base | Coffre S-01 (DEK par valeur, AAD de ligne) ; seul l'INSERT de l'enveloppe | e2e « chiffree (le coffre l ouvre, aucune forme en base) » |
| Élévation (E), A2 | ops ou éleveur qui écrit un secret, importe, lit le trousseau | `hasPlatformRole` dans le service : écriture platform_admin ; état platform_admin ou ops ; trousseau platform_admin | e2e « ops, eleveur, anonyme : 403/401... » ; S-03 « toute route d ecriture... 403 pour ops et eleveur, 401 sans jeton » (12 routes) |
| Usurpation (S), A2 | Un administrateur pose un secret (qui redirige l'argent) puis approuve seul la version | Qui définit un secret rejoint `editors` : refus par le service (`PAY-AGG-4YEUX`) ET par le déclencheur ; l'auteur d'une génération figée reste auteur des versions qui la reprennent | e2e « C a importe un secret du brouillon : ... ne peut pas approuver » (service et UPDATE direct refusé par le déclencheur), « nouveau brouillon : B... ; C, auteur d un secret fige, aussi » ; S-03 « l auteur ne peut pas approuver ; C... non plus » |
| Altération (T), A2 | IDOR : rattacher un secret à la version d'un autre agrégateur | Version cherchée par (agrégateur de l'URL, numéro) ; 404 sinon | S-03 « un secret se rattache a la version de l agregateur de l URL... » |
| Altération (T) | Remplacer un secret d'une version soumise, approuvée ou active | Brouillon exigé (409) ; une valeur = une nouvelle génération ; le déclencheur refuse UPDATE de la valeur et DELETE | e2e « un secret ne se rattache qu a un brouillon : 409... », « une nouvelle valeur = une nouvelle generation » |
| Divulgation (I), A2 | Exfiltrer une variable de l'application (`JWT_ACCESS_SECRET`) par import-env | Seuls les `fields[].env` du modèle sont lus ; nom hors modèle : 422 `non_declaree` | S-03 « un nom hors du modele (jwt_access_secret) : 422 non_declaree » ; e2e « nom sans variable declaree » |
| Divulgation (I), A2 | Écrire le secret en clair dans le descripteur (R3) | Refus à la définition du secret (`PAY-AGG-LITERAL-SECRET`, chemins) ; au dépôt d'une version : validateur I-06 (liaison en attente) | e2e « R3 : une valeur deja ecrite en clair dans le brouillon est refusee » ; attente « R3 : la valeur d un secret deja defini ecrite en clair » |
| Répudiation (R) | « Je n'ai pas posé ce secret » | `set_by`, `set_at` immuables (déclencheur), ligne `audit_log` dans la même transaction | e2e « audit {nom, generation, kid} » |
| Déni de service (D) | Écritures en rafale (session volée, plusieurs adresses) | `PaymentSecretsThrottlerGuard` par utilisateur (`user:<id>`, max(10, THROTTLE_LIMIT/30) par minute) en plus de la limite globale par adresse ; valeur bornée à 4 096 octets, 20 noms par import | unitaire « per-user limit of the secret writes » ; borne de taille : e2e « 4097 » |
| Élévation (E), A2 | Activer un descripteur qui n'a passé que le contrôle structurel (R1, R3, R4, R9 non vérifiés) | Verrou fail-closed : `submit` et `activate` répondent 422 `PAY-AGG-VALIDATOR-INCOMPLETE` tant que le validateur lié n'a pas `isComplete = true` (I-06) | S-03 « validateur structurel lie : submit 422 », « activation encore verrouillee sans validateur complet » |
| Divulgation (I), A2 | Génération « magasin » posée alors que le brouillon lit encore `${env:X}` (vue trompeuse, génération jamais figée) | PUT refusé : 422 `PAY-AGG-ENV-FORBIDDEN` (importer ou remplacer la référence d'abord) | e2e « nom, champ inconnu… » (cas M2) |
| Divulgation (I), A2 | Importer une variable de l'application déclarée par un modèle (PAY-SEC-11) | Variable exigée dans `PAYMENT_ENV_ALLOWLIST` et hors liste noire (`JWT_*`, `DATABASE_URL`, `MIGRATION_DATABASE_URL`, `PAYMENT_WEBHOOK_SECRET`, `PAYMENT_SECRETS_KEYRING_FILE`, `REDIS_URL`, `*_PASSWORD`) | unitaire « defence in depth of import-env », e2e (deny_key, other_key) |
| Altération (T) | Réimport qui écrase en silence une valeur du magasin (R6 « import unique ») | 409 `PAY-AGG-STATE` `deja_au_magasin` si le nom a déjà une génération (magasin du brouillon ou en vigueur) ; seul le rejeu du même import sur le même brouillon est idempotent | e2e « import unique (R6) » (2 cas) |
| Divulgation (I), A4 | Modèle nommé mais illisible : repli silencieux sur « tout nom référencé » | 422 `PAY-AGG-TEMPLATE`, un avertissement avec le code seul | unitaire « named template unreadable » |
| Divulgation (I), A4 | Valeur dans la pile d'une erreur interne (500) journalisée | Le coffre et le service ne citent jamais la valeur ; e2e avec journal ACTIF (`useLogger`) | e2e « erreur interne… 500 journalise AVEC sa pile, sans la valeur », « aucun journal ni sortie… » |
| Déni de service (D) | Trousseau absent ou invalide | Démarrage normal ; écriture refusée (422 `PAY-AGG-KEYRING`), rien n'est stocké en clair ; un seul avertissement avec le code | unitaire « configured but unusable », e2e « cle maitresse absente : 422 PAY-AGG-KEYRING » |
| SSRF, Divulgation, A2 et A3 | R1, R9, R4, R6 au dépôt et à l'exécution ; réponse qui renvoie la valeur encodée, en majuscules ou tronquée ; DNS privé, NAT64, `::ffff:`, redirection, `token_url`, URL absolue ; test payant sur un brouillon ; clé en double échappée ; nom et courriel dans `raw` | Validateur I-06, résolveur restreint I-01, garde S-02 branchée par I-09, exécuteur I-07 sans message de l'agrégateur, analyseur I-03, `keep_fields` B-08 | `test/sec-paiement-s03-attente.e2e-spec.ts` (16 cas en `it.failing` : « Tests en attente ») ; garde déjà prouvée en unitaire (`egress-guard.spec.ts`) |

### Tests en attente (dans la suite, en `it.failing`, aucun `.skip`)

`apps/api/test/sec-paiement-s03-attente.e2e-spec.ts` tourne avec la suite e2e. Chaque test est un `it.failing` (Jest 29.7) : la suite
reste verte tant que la fonction manque, et devient rouge le jour où la tâche est livrée (passer alors `it.failing` en `it` et le
ranger dans `sec-paiement-s03.e2e-spec.ts`). Les préparations sont dans `beforeAll` (qui, lui, doit réussir) pour que seul le refus
attendu puisse faire échouer un test. Un descripteur de référence validé par I-06 garantit que chaque refus vient de la règle visée ;
les tests de rappel ont un témoin. Raisons vérifiées le 2026-12-04 (copie temporaire en `it`) : 5 fois 200 au lieu de 422, 1 fois 404,
8 fois « I-09 non branche », 2 fois 401 au témoin.

| Bloc | Rouge aujourd'hui parce que | Vert avec |
|---|---|---|
| R1, R9, R3, R6, R4 au dépôt (5) | `DESCRIPTOR_VALIDATOR` est encore le validateur structurel : 200 au lieu de 422 | liaison de `validateAggregatorDescriptor` (I-06) avec modèle, listes, `secretValues`, `importedSecrets` (B-02) |
| R1, R9, masquage à l'exécution (3) ; SSRF à l'exécution : DNS privé, NAT64 et `::ffff:`, redirection, `token_url`, URL absolue (5) | aucun fournisseur `PAYMENT_EGRESS_DEPS` : « I-09 non branche » | I-07 (route des tests) + I-09 (garde sur toute requête, jeton fourni) |
| Test payant sur un brouillon (1) | route des tests absente : 404 | I-07 |
| Clé en double échappée (1) ; nom et courriel hors de `raw` (1) | agrégateur en base inconnu du registre : 401 au témoin | B-02 + I-03 ; B-02 + B-08 |

### Données personnelles et conservation (S-04)

Le déclencheur `rf_payment_secret_guard` (B-01) refuse DELETE et TRUNCATE, et toute mise à jour sauf celle des colonnes `kid` et
`envelope` ; dans `envelope`, il n'admet de changement que sur les parties 2 à 4 (kid, IV de la DEK, DEK enveloppée) : les parties 5
et 6 (IV et chiffré de la valeur) doivent rester identiques. Le contrôle « chiffré inchangé au rewrap » existe donc déjà en base ; le
rewrap ne peut pas remplacer une valeur, seulement ré-envelopper sa DEK (GCM vérifie ensuite que la DEK ouvre bien ce chiffré).

### Données personnelles

Les routes de secrets ne traitent aucune donnée personnelle du payeur. Elles conservent l'identifiant (UUID) de l'administrateur
auteur (`set_by`, `audit_log.actor_id`) aussi longtemps que la génération et le journal ; rien d'autre. Les variables `NOKASH_*`
sont purgées de `connectors.env` après import et test réussi (runbook D-01, Q-PAY-19).

### Constats (vague 2)

| ID | Gravité | Constat | Suite |
|---|---|---|---|
| PAY-SEC-01 | **élevé** (ouvert) | Garde de sortie toujours non branchée (I-09) : prouvé par 8 tests en attente. | Inchangé : bloque l'activation de descripteurs écrits dans l'admin (B-02), pas la fusion de S-04. |
| PAY-SEC-09 | **élevé** (ouvert) | `DESCRIPTOR_VALIDATOR` est lié au validateur structurel : un administrateur peut déposer `${env:JWT_ACCESS_SECRET}`, `${secret:}` hors `secret_paths`, une valeur de secret en clair ou une URL hors liste. Aucune résolution n'a lieu aujourd'hui (registre B-02 non branché) : aucune fuite possible à ce jour. | **Bloquant pour activer un agrégateur en base** : lier I-06 (avec `secretValues` et `importedSecrets`) avant B-02. Demande dans requests.md. Prouvé par 5 tests en attente. |
| PAY-SEC-10 | moyen | Le harnais de QA (`tests/e2e/payment-aggregators/harness.ts`) prévoit de remplacer `fetch` par celui du simulateur : la garde de sortie serait contournée et aucun e2e ne la prouverait. | Jeton `PAYMENT_EGRESS_DEPS` (egress-guard.ts) à fournir par I-09 ; le simulateur passe par `resolve` et les crochets `test` (refusés hors NODE_ENV=test). Demande dans requests.md. |
| PAY-SEC-11 | ~~faible~~ traité | Un modèle qui déclarerait `env: JWT_ACCESS_SECRET` permettait de l'importer. | Défense en profondeur dans le service : `PAYMENT_ENV_ALLOWLIST` exigée et liste noire (revue S-04, mineur 4). |
| PAY-SEC-14 | ~~majeur~~ traité | Lier `PAYMENT_INTEGRITY` au coffre levait le seul verrou qui empêchait d'activer un descripteur validé structurellement (revue S-04, M1). | Verrou `isComplete` (422 `PAY-AGG-VALIDATOR-INCOMPLETE`) ; B-02 doit lier le validateur complet ET revalider chaque version active au chargement (requests.md). |
| PAY-SEC-15 | faible | R6 « aucun `${env:}` après import » au dépôt d'une version dépend de la liaison I-06 (`importedSecrets`) ; la route d'import, elle, refuse déjà tout réimport (409). | Couvert par le test en attente « R6 : apres import… ». |
| PAY-SEC-12 | faible | Rejouer un PUT de secret crée une nouvelle génération (journalisée, sans effet tant que le brouillon n'est pas activé). | Accepté : comparer à la valeur précédente exigerait de la déchiffrer. |
| PAY-SEC-13 | faible | La fiche d'agrégateur de B-03 (`GET .../{code}`, `secrets[]`) prend pour génération en vigueur la plus récente des versions en vigueur, alors que `GET .../secrets` donne celle figée par la version active (ce qui s'exécute). | Demande d'alignement à backend-economie-reseau (requests.md). |

Aucun constat critique. Après la revue, deux constats élevés restent ouverts (PAY-SEC-01, PAY-SEC-09), tous deux bloquants pour l'**activation** d'agrégateurs en base (B-02), pas pour
la fusion de S-04 et S-03 : les routes de secrets n'ouvrent aucune résolution ni aucun appel sortant. `npm audit --omit=dev` :
13 avis modérés, inchangés depuis PAY-SEC-04 ; aucune dépendance ajoutée.
