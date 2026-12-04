# Modèle de menace : secrets et sortie réseau des agrégateurs de paiement (P1.2, vague 1)

Décision : ADR-017 (D1 intégrité, D2 secrets, D3 sortie réseau, annexe STRIDE). Décisions PO : Q-PAY-19 (purge des `NOKASH_*`
après import), Q-PAY-20 (`https.request` + `lookup`, sans dépendance). Tâches : S-01, S-02.
Code : `apps/api/src/common/security/secret-box.ts`, `apps/api/src/common/security/egress-guard.ts`,
`apps/api/src/scripts/secrets-rewrap.ts` (compile en `dist/scripts/secrets-rewrap.js`, `npm run secrets:rewrap[:prod]` ; logique : `secrets-rewrap.runner.ts`). Tests : `secret-box.spec.ts` (99 cas),
`egress-guard.spec.ts` (132 cas), `secrets-rewrap.runner.spec.ts` (24 cas), 100 % des lignes et des branches des trois modules.

Ce document couvre les briques livrées en vague 1. Les flux qui les utilisent (routes de secrets S-04, cycle des versions
B-03, registre B-02, client `fetchLike` I-09, exécuteur de tests I-07) seront ajoutés ici avec leurs tests négatifs (S-03).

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
