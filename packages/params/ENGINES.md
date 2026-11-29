# Moteurs partagés — contrat MVP (serveur TypeScript ↔ mobile Dart)

Les deux implémentations doivent passer `vectors/resolution.json` et `vectors/reminders.json`.

## 1. Résolution des packs (dossier `12` §2)

Entrée : liste ordonnée de packs `global → filiere(s) → pays → org` + surcharges ferme (`farm_settings`).
Les objets sont identifiés par la clé `(kind, code)` (pour `message_template` : `(kind, code, channel, lang)`).

Fusion clé par clé, du général au particulier :
- un objet absent des niveaux supérieurs est **ajouté** ;
- pour un objet existant, chaque propriété de premier niveau du niveau inférieur remplace la précédente,
  **sauf** si la politique (`override` déclaré au niveau qui a défini l'objet) l'interdit :
  - `libre` (défaut si aucune politique) : remplacement ;
  - `verrouillee` : remplacement ignoré, rejet journalisé ;
  - `bornee` : pour un nombre, accepté si `min ≤ v ≤ max` ; pour `offset_days` des étapes, la variante
    `min_delta`/`max_delta` borne l'écart à la valeur d'origine ; sinon ignoré ;
  - `ajout_seulement` (listes d'objets à `code`) : les éléments du niveau inférieur sont ajoutés ou
    remplacent un élément de même `code` (sous réserve des autres politiques), aucun élément n'est retiré.
- Les chemins pointés (`recurring.every_days`) s'appliquent à la sous-propriété.
- Les surcharges de seuils (`params.<clé>`) d'une `alert_rule` utilisent la clé `override.<clé>`.
- La **provenance** de chaque propriété de premier niveau est `{ pack, version }` du dernier niveau retenu.
- Les rejets sont renvoyés dans `rejected: [{ kind, code, property, by_pack, reason }]`.

Sortie : `{ objects: { "<kind>:<code>": {...} }, provenance: { "<kind>:<code>": { "<prop>": "pack@version" } }, rejected: [...], param_version: "global.core@1.0.0+filiere.volaille@1.0.0+pays.CM@1.0.0" }`.

Sélection des filières : chaque valeur de `farm.speculations`, dans l'ordre de la ferme, désigne le pack filière
qui la déclare dans son champ `speculations` (index des alias, §4) ; un pack n'entre qu'une fois, une valeur
inconnue est ignorée. Aucune correspondance n'est écrite dans le code (Q-PAR-SPEC-01, ADR-011). Plusieurs
versions d'un même pack dans `available` : la plus haute en semver (TS et Dart).

**Pile sans exploitation** (serveur uniquement, Q-PAR-PHONE-03 ; le mobile résout toujours la pile de
la ferme active) : tous les packs `global`, puis **toutes** les filières publiées (triées par code de
pack), puis le pack du pays, puis éventuellement le pack de l'organisation ; versions choisies hors
déploiement progressif. Le pays est **obligatoire** : paramètre explicite (`?country=`), sinon pays du
compte (`users.country`), sinon `DEFAULT_COUNTRY` du déploiement ; aucun → 422 `fields.country`.
Aucun pays ni aucune espèce n'est écrit dans le code.

**Studio (valider, tester, simuler un brouillon)** : même composition, le brouillon remplaçant la
version publiée de son pack. Pays contrôlés : pack pays → son pays ; pack org → pays de
l'organisation ; pack global ou filière → `DEFAULT_COUNTRY` s'il est configuré, sinon **chaque** pays
publié (erreurs fusionnées, vecteurs dorés rejoués par pays) ; aucun pack pays → pile sans pays. La
simulation de calendrier utilise le premier de ces pays. Les vecteurs de résolution, eux, composent
leur propre pile depuis la ferme du vecteur parmi tous les packs publiés + le brouillon.

## 2. Moteur de rappels (dossier `12` §6.2, `01` EF-VAC)

Entrée : protocole résolu, sujet (`start_date` pour un lot, `birth_date` pour un chien), actes déjà
enregistrés (`health_events` avec `protocol_step` ou `disease` + `event_date`), date du jour.

1. Date de référence = `subject[protocol.reference]`.
2. Pour chaque étape : `due_date = référence + offset_days`. Une étape **réalisée** (acte avec même
   `protocol_step`) n'engendre plus de rappel ouvert.
3. Récurrence : après la dernière réalisation de `after_step` (ou d'un acte de la même `disease` plus
   récent), `due_date = dernière_date + every_days`, à l'infini (on ne matérialise que la prochaine).
   Si `after_step` n'est pas encore réalisée, pas d'occurrence récurrente. Le `step` de l'occurrence
   récurrente vaut `<disease>_recurrent` (ex. `rage_recurrent`).
4. Un acte saisi hors protocole avec `next_due` crée un rappel `manuel` à cette date.
5. Statut d'un rappel ouvert : `a_venir` si `today < due - 7` … en pratique :
   - `en_retard` si `today > due_date` ;
   - `aujourdhui` si `today == due_date` ;
   - `a_venir` sinon.
   Priorité : `haute` si la maladie est `notifiable` ou le protocole `mandatory`, sinon `normale`.
6. Plan d'envoi (pack pays `reminder_plan`) : pour chaque rappel ouvert, une notification par décalage
   `offset ∈ [-7, -1, 0, 3]` à `due_date + offset`, sur les canaux du plan ; les canaux `sms`/`whatsapp`
   ne sont retenus que si l'abonnement le permet (`rappels_sms`), sinon `app` seul.
7. Les étapes passées de plus de 30 jours non réalisées au moment de la **création** du sujet
   (sujet enregistré « en cours de vie ») sont marquées `ignore` (pas de rappel).

Sortie triée par `due_date` : `[{ step, disease, due_date, status, priority, kind: "protocole"|"recurrent"|"manuel" }]`.

## 3. Téléphone du pays (bloc `phone` du pack pays)

Un pack de niveau `pays` peut déclarer, au premier niveau (à côté de `country`, `currency`, `languages`) :
(bloc introduit par `pays.CM@1.1.0` ; une version publiée ne change jamais de contenu, ADR-007)

```json
"phone": { "calling_code": "237", "national_numbers": [{ "prefixes": ["6"], "length": 9 }], "national_example": "6 90 00 00 01" }
```

Forme **déclarative, sans expression régulière** (revue v6 M1 : un motif fourni par un pack pouvait bloquer
l'API et l'écran E02 par retour arrière catastrophique). Aucun motif venu d'un pack n'est compilé ni exécuté.

- `calling_code` : indicatif UIT, texte de 1 à 3 chiffres, sans 0 initial, sans `+` ni `00`.
- `national_numbers` : 1 à 20 règles `{ "prefixes": [...], "length": n }`. Un numéro national (chiffres seuls)
  est valide s'il a la longueur `length` d'une règle **et** commence par l'un de ses `prefixes`.
  - `length` : entier de 4 à `15 - longueur(calling_code)` (E.164 : 15 chiffres au plus, indicatif compris) ;
  - `prefixes` : 1 à 100 textes de chiffres, chacun au plus aussi long que `length`.
- `national_example` (facultatif) : exemple affiché (indice de saisie E02) ; s'il ne respecte pas les règles, il
  est ignoré à l'exécution et signalé en erreur par la validation du studio.
- L'ancienne clé `national_pattern` est refusée (bloc invalide).

Un bloc invalide rend le bloc inutilisable à l'exécution (comme s'il était absent) ; la validation du studio
(`apps/api/src/studio/pack-validation.ts`) le **refuse** (erreur), refuse un indicatif déjà porté par un autre
pack pays publié, et pour un pack pays **sans** bloc `phone` :
- erreur si la version servie de ce pack en porte un (publication comme retour arrière : l'indicatif ne se perd pas) ;
- sinon avertissement (les nouveaux numéros de ce pays ne recevront pas de code OTP).

Normalisation d'une saisie (serveur `phoneToE164`/`normalisePhone`, mobile `toE164`, vecteurs `vectors/phone.json`) :
1. retirer espaces, points, tirets ;
2. `+…` reste tel quel ; `00…` devient `+…` (jamais un numéro national, même si une règle commence par 0) ;
3. sinon, **seulement si un pays est connu** et que son pack publié (dernière version hors déploiement progressif,
   comme `latestCountryPack`) porte un bloc valide : des chiffres seuls formant un numéro national deviennent
   `+<calling_code><numéro>` ;
4. le résultat doit respecter E.164 (`^\+[1-9]\d{7,14}$`), sinon refus avec un message clair
   (« format E.164 attendu (+237…) ou numéro national du pays », ou « … aucun format national connu pour ce pays »).

Pays connu selon l'entrée :
- import en masse, ajout de membre : pays de l'organisation ;
- E02 : pays choisi (un pays par pack pays installé portant un bloc valide ; aucune présélection, sauf s'il n'y en a qu'un) ;
- entrées génériques `/v1/inbound/sms` et `/v1/inbound/ussd` : pays `DEFAULT_COUNTRY` de la configuration ;
  numéro non E.164 après normalisation : ignoré et journalisé, réponse 200 sans traitement (SMS `{ handled: false }`,
  USSD `END` et un texte court ; jamais de 4xx qu'un agrégateur relancerait sans fin), aucun message envoyé ;
- OTP et formulaire public : aucun (E.164 seul).

Pays d'un numéro E.164 (`countryOfPhone`) : pack pays publié dont l'indicatif est le plus long préfixe du numéro ;
deux packs au même indicatif (refusé par le studio) : le premier par code pays, avec un avertissement journalisé.
Si la version servie d'un pack pays n'a pas de bloc valide, le bloc (indicatif et numéros nationaux) est repris de la
plus haute version publiée ou retirée de ce pack qui en porte un (avertissement journalisé), pour `countryOfPhone`
comme pour la normalisation des numéros nationaux (`countryPhone`) ; résultat mis en cache jusqu'à `invalidate()`.

OTP (anti-énumération et disponibilité, revue v6 M2, contre-revue v7 B1) : la réponse ne dépend jamais de
l'existence d'un compte ni de l'indicatif.
- `POST /auth/otp/request` : compteur par numéro d'abord (429 au-delà), puis **toujours** `{ sent: true, retry_after_s }`.
  Un code est **toujours** stocké (même durée, même compteur d'essais) : un vrai code si le pays est connu — celui du
  compte existant (`users.country`, jamais l'indicatif : un pack servi sans bloc `phone` ne bloque aucun compte
  existant), sinon celui dont un pack pays porte l'indicatif —, sinon un code leurre (empreinte d'un secret aléatoire,
  jamais envoyé ; journal, numéro masqué), pour que `verify` réponde « Code invalide » puis 429 exactement comme pour un
  compte. Le SMS part hors du chemin de réponse (erreurs journalisées) : le fournisseur ne change jamais la réponse ni
  sa durée. `OTP_DEV_ECHO` (jamais en production) ajoute `dev_code` seulement quand un vrai code a été émis.
- `POST /auth/otp/verify` : code vérifié d'abord (401 « Code invalide », puis 429 après 5 essais, leurres compris) ; le pays n'est déduit de l'indicatif
  qu'à la création d'un compte, après un code valide.

Tests : `apps/api/src/params/phone.spec.ts` et `apps/mobile/test/core/params/country_phone_test.dart` lisent le
même fichier `packages/params/vectors/phone.json`.

## 4. Spéculations et entités déclarées par les packs filière (Q-PAR-SPEC-01, ADR-011)

Un pack de niveau `filiere` déclare, au premier niveau (à côté de `requires`), deux champs de **métadonnées**
(pas des objets : ils ne se fusionnent pas et ne se surchargent pas, ni par un pays, ni par une organisation).
Introduits par `filiere.canin@1.1.0` et `filiere.volaille@1.1.0` ; forme : `schemas/pack.schema.json`.

```json
"speculations": ["chien", "canin", "elevage_canin", "pension_canine", "dressage"],
"entities": { "dog": { "species": "chien", "validity_rule": { "disease": "rage", "default_every_days": 365 } } }
```

### 4.1 Index des alias (`speculationIndex`, TS et Dart)
Entrée : les packs disponibles (`available`). Sortie : `{ aliases: { alias → code du pack }, conflicts: [{ alias, packs }], invalid_lists: [code] }`.
1. Ne garder que les packs `level = filiere`, la plus haute version semver par code, triés par code (points de code croissants).
2. Liste d'un pack : `speculations` si c'est une liste valide (1 à 50 textes `^[a-z0-9_]{1,50}$`, sans doublon) ;
   sinon (absente — versions publiées avant 1.1.0 — ou invalide, alors signalée dans `invalid_lists`) **alias
   implicites** : le suffixe du code (`filiere.canin` → `canin`, normalisé), puis, dans l'ordre des objets, chaque
   `species` **texte** distinct de ses objets (`canin@1.0.0` → `["canin", "chien"]`, `volaille@1.0.0` → `["volaille"]`).
3. Un alias déjà attribué reste au premier pack ; les suivants sont listés dans `conflicts` (`packs` = gagnant puis
   ignorés). Le studio refuse ces conflits à la publication (§4.4) : à l'exécution, la règle n'est qu'un filet déterministe.
4. Les `speculations` d'un pack d'un autre niveau sont ignorées.

`filierePackFor(speculation, index)` : normaliser la saisie (retirer espaces, tabulations et fins de ligne ASCII aux deux
bouts, puis `A-Z` → `a-z` **seulement**, pour un même résultat en TS et en Dart), puis lire `aliases`. Les valeurs stockées dans
`farms.speculations` ne sont jamais réécrites. Le premier élément d'une liste est la valeur **canonique** (proposée par
les écrans de choix, libellé i18n de même clé). Une spéculation d'activité sans filière (`cooperative`, `veterinaire`,
dossier 03, enum `speculation`) n'est dans aucun pack : elle ne sélectionne rien (contrôle de saisie : Q-PAR-SPEC-03).

Serveur seulement (organisations, studio), vecteurs `server_only` :
- `aliasesOf(speculation)` : alias **effectifs** (attribués par l'index) du pack de cette spéculation, dans l'ordre déclaré ;
  spéculation inconnue → `[saisie normalisée]` ;
- `speculationsForSpecies(species[])` : concaténation, dans l'ordre des codes de pack, des alias effectifs des packs filière
  dont une entité valide (§4.2) porte une de ces espèces ; aucune → `[]` (l'appelant retombe sur son filtre) ;
- maladie par défaut du tableau de bord d'organisation (`disease` absent) : première `disease` de la pile sans exploitation
  (ordre de résolution) avec `notifiable: true` dont une espèce est portée par une entité des filières retenues (celle de
  `?speculation=` si elle est connue, toutes sinon ; spéculation inconnue → aucune) ; aucune → 422 `fields.disease`.

### 4.2 Entités (`entities` de la résolution, TS et Dart)
Le code connaît des **types d'entités** neutres (tables et `subject_type` : `batch`, `dog`, `animal`), jamais leur espèce.
`resolvePacks` ajoute à sa sortie `entities: { "<type>": { species, validity_rule?, pack: "code@version" } }` et
`entities_ignored: [{ entity, pack, reason }]` (clé `ignored` dans le vecteur) :
- seuls les packs `filiere` de la pile, **dans l'ordre de la pile** (ordre des spéculations de la ferme), puis l'ordre des clés ;
- déclaration valide : `species` snake_case, `validity_rule` facultative `{ disease snake_case, default_every_days entier 1..3650 }` ;
  invalide → ignorée **en entier** (`reason: "invalide"`, contrôlé avant le doublon) ;
- type déjà déclaré par un pack précédent → ignoré (`reason: "deja_declaree"`) ;
- le moteur ne vérifie pas que l'espèce ou la maladie existent (c'est le studio, §4.4).

Espèce d'une entité pour un sujet d'une ferme (serveur ; le mobile fait de même avec ses packs installés) :
1. `entities[type]` de la pile de la ferme ;
2. sinon, pour `dog` (sans colonne `species`) : `entities.dog` de la **pile sans exploitation** du pays de la ferme
   (§1 : toutes les filières publiées, triées par code), pour qu'un chien d'une ferme « volaille » garde ses protocoles ;
   pour `batch` : la première spéculation (normalisée) de la ferme qui est le code d'un `species_profile` résolu ;
   pour `animal` : la colonne `species` (obligatoire à la saisie, défaut = étape 1) ;
3. sinon : écriture refusée en 422 `fields.species` (« aucune filière publiée ne déclare cette espèce ») ; lecture d'un sujet
   existant : `species = null` (aucun protocole, avertissement journalisé).

### 4.3 Compatibilité avec les versions publiées (ADR-007)
- Les versions publiées sans ces champs (`filiere.*@1.0.0`) ne sont pas réécrites ; elles restent lisibles (schéma : champs facultatifs).
- Sur une base existante, le démarrage publie 1.1.0 et retire 1.0.0 (ADR-007, règle 3) ; aucun recalcul de rappels
  (§4.4, dernier point). Sur un téléphone, l'appli embarque 1.1.0 et garde la plus haute version installée.
- Si une version servie n'a pas de liste (version publiée par le studio avant ce lot : la source 1.1.0 est alors
  proposée en `teste`, ADR-007 règle 2), les alias implicites (§4.1) gardent `chien` et `volaille` ; les autres valeurs
  (`aviculture`, `elevage_canin`...) ne sélectionnent plus rien jusqu'à la publication de 1.1.0 (runbook `docs/DEPLOIEMENT.md` §5).

### 4.4 Studio (`pack-validation.ts`, publication et retour arrière)
Erreurs (refus) :
- pack filière sans `speculations` valide (toute **nouvelle** version) ; `speculations` ou `entities` sur un autre niveau ;
- alias déjà attribué (explicitement ou implicitement) à un autre pack filière publié (`speculations[i]`, « alias X déjà déclaré par filiere.Y ») ;
- alias de la version servie absent de la nouvelle version (publication **ou** retour arrière) alors que des fermes non
  supprimées l'utilisent (message avec le nombre de fermes) ; sans ferme : avertissement ;
- type d'entité inconnu du code (`batch`, `dog`, `animal`) ; `species` qui n'est pas un `species_profile` de la pile ;
  `validity_rule.disease` qui n'est pas une `disease` de la pile.

Avertissement : entité déjà déclarée par un autre pack filière publié avec une autre espèce (la première de la pile de chaque ferme l'emporte).

Le diff du studio (`diffPacks`) montre aussi les changements de `speculations`, `entities`, `timezone` et `phone`.
Recalcul après publication (`protocolsToRecompute`) : un changement d'alias ou de `validity_rule` ne recalcule aucun rappel
(les protocoles se choisissent par espèce du sujet ; la validité se calcule à la lecture) ; un changement de
`entities.<type>.species` entre deux versions qui le déclarent toutes deux → les protocoles servis de l'ancienne et de la
nouvelle espèce. Un pack sans `entities` (1.0.0) ne déclenche rien.

## 5. Validité réglementaire d'une entité (`entityValidity`, TS et Dart)

Entrée : déclaration d'entité (§4.2), protocoles `vaccination_protocol` résolus **dans l'ordre de la résolution**, actes du
sujet (`{ disease, event_date }`, actes supprimés exclus par l'appelant), date du jour (fuseau du pays, §6).
1. Pas de `validity_rule` → `null` (l'API rend `rabies_status = "inconnu"`, `rabies_valid_until = null`).
2. `every_days` = `recurring.every_days` du **premier** protocole dont `species` = espèce de l'entité, `recurring.disease`
   = `validity_rule.disease` et `every_days` entier > 0 ; sinon `validity_rule.default_every_days`.
3. Dernier acte = la plus grande `event_date` des actes de `validity_rule.disease` ; aucun → `{ status: "inconnu", valid_until: null, last_date: null, every_days }`.
4. `valid_until = dernier acte + every_days` (jours calendaires) ; `status = "a_jour"` si `valid_until ≥ aujourd'hui`, sinon `"expire"`.

Sortie : `{ status, valid_until, last_date, every_days }`. Les champs d'API `rabies_status` / `rabies_valid_until` des chiens
(contrat et colonnes de synchro inchangés) portent cette validité, quelle que soit la maladie déclarée.

Tests : `packages/params/vectors/speculations.json` (groupes `index`, `select`, `entities`, `validity` en TS et Dart ;
`server_only` en TS ; `repo` sur les packs du dépôt), à brancher par l'implémenteur (`apps/api/src/params/engine/speculations.spec.ts`,
`apps/mobile/test/engines/speculations_test.dart`).

## 6. Fuseau horaire du pays (`timezone` du pack pays)

Un pack `pays` déclare `"timezone": "<IANA>"` (ex. `"Africa/Douala"`), fuseau des **dates métier** de ce pays (CLAUDE.md :
dates `YYYY-MM-DD` dans le fuseau du pays ; horodatages UTC). Aucun fuseau n'est écrit dans le code.
- Date métier d'une ferme, d'un compte ou d'une organisation : fuseau du pack de son pays (version servie) ; pack sans
  `timezone` valide → fuseau du déploiement.
- Fuseau du déploiement (`config.tz`, planificateurs, rapprochement des paiements) : variable `TZ` si elle est définie (IANA
  valide, sinon arrêt au démarrage), sinon `timezone` du pack `pays.<DEFAULT_COUNTRY>`, sinon `UTC` avec un journal `error`.
- Studio : `timezone` inconnu du runtime (`Intl.DateTimeFormat`) → erreur ; absent → avertissement ; publication ou retour
  arrière d'un pack pays sans `timezone` alors que la version servie en porte un → erreur (comme `phone`).
- Le champ arrivera dans `pays.CM@1.2.0` (= 1.1.0 + `"timezone": "Africa/Douala"`), livré **avec** le code qui le lit
  (fixture `pays.CM@1.1.0` publiée, vecteur `param_version` adapté : accord architecte donné d'avance, Q-PAR-SPEC-01).
