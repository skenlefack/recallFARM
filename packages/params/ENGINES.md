# Moteurs partagés — contrat MVP (serveur TypeScript ↔ mobile Dart)

Les deux implémentations doivent passer `vectors/resolution.json`, `vectors/reminders.json` et `vectors/workflows.json` (§7).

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

Règles exactes (texte de `resolution.ts`, référence ; le Dart les applique à l'identique depuis le 2026-12-01,
Q-PAR-WF-04, cas `Q-PAR-WF-04 (1)` à `(7)` de `vectors/resolution.json`) — pour chaque propriété du niveau inférieur,
dans cet ordre, la première étape qui s'applique décide :
1. `override` : un **réglage de ferme** ne déclare jamais de politique : `override` y est refusé (propriété `override`,
   raison `verrouillee`) et rien n'est ajouté (partie ferme de Q-PAR-WF-05 b, livrée le 2026-12-01, revue
   v9-resolution-f B1). Sinon, un niveau inférieur peut **ajouter** des politiques pour des clés non encore gouvernées (resserrement) ;
   une clé déjà gouvernée n'est jamais desserrée. L'objet résolu porte `override` = politiques en vigueur (absent s'il
   n'y en a aucune).
2. `params` (objet des deux côtés) : chaque clé est contrôlée par `override["params.<clé>"]`, sinon `override["<clé>"]`.
3. Politique `ajout_seulement` sur la propriété, ancienne et nouvelle valeurs étant des listes dont **chaque** élément
   est un objet à `code` texte : ajout des nouveaux codes ; pour un code existant, chaque champ est contrôlé par
   `override["<liste>.<champ>"]`, sinon `override["<champ>"]`.
4. Politique sur la propriété elle-même : elle s'applique à toute la valeur ; les politiques pointées de cette
   propriété ne sont **pas** consultées.
5. Politiques pointées `<propriété>.<sous-clé>` (objet des deux côtés) : chaque sous-clé est contrôlée par la sienne.
5 bis. **Forme gouvernée** (Q-PAR-WF-05 f, livrée le 2026-12-01, cas `Q-PAR-WF-05 (f)` de `vectors/resolution.json`) :
   si la propriété porte au moins une politique pointée qui restreint (présente, non `null`, autre que `libre`), ou,
   pour `params`, si une clé de l'ancien **ou du nouvel** objet `params` est gouvernée (`override["params.<clé>"]`, sinon
   `override["<clé>"]`) autrement que `libre`, alors l'ancienne ou la nouvelle valeur n'étant pas un objet (sinon
   l'étape 2 ou 5 aurait décidé), toute la propriété est refusée, raison `verrouillee`.
6. Sinon : remplacement.

Toute lecture par clé (politiques, ancienne valeur) ne voit que les clés propres de l'objet : `constructor`,
`toString` ou `__proto__` sont des clés ordinaires, sans politique implicite (revue v9-resolution-f m1).

Contrôle d'une valeur sous une politique : `libre` ou absente → acceptée ; `verrouillee` → refusée ; `ajout_seulement`
hors du cas 3 (valeur simple, élément sans `code` texte, champ d'élément) → refusée (`ajout_seulement`) ; `bornee` :
si `values` est une liste, acceptée seulement si elle y figure (égalité **structurelle**, règle (g) : nombres par valeur,
listes dans l'ordre, objets aux mêmes clés et mêmes valeurs **quel que soit l'ordre des clés**) ; sinon un nombre est exigé ; si `min_delta` ou `max_delta` est présent,
**seul l'écart** à l'ancienne valeur est borné (`min`/`max` ignorés) et une ancienne valeur non numérique (absente,
texte) fait refuser ; sinon `min ≤ v ≤ max`. Un élément nouveau d'une liste (cas 3) est ajouté sans contrôle de ses champs
aux niveaux de pack ; au niveau ferme, voir « Élément nouveau à la ferme » ci-dessous (Q-PAR-WF-08).

Contre-signé (architecte, 2026-12-01) : texte ci-dessus conforme à `resolution.ts` (relu ligne à ligne) et au Dart.

**Décisions Q-PAR-WF-05 (architecte, 2026-12-01) — contrat à livrer en TS et en Dart avec des cas ajoutés à
`resolution.json` ; tant qu'elles ne sont pas livrées, le texte ci-dessus décrit le comportement réel.**
- (f) **Livrée le 2026-12-01 (étape 5 bis ci-dessus, feat/P2-v9-resolution-f)**. **Forme d'un objet gouverné** (avant la prochaine mise en production) : si la propriété porte au moins une
  politique pointée autre que `libre` (ou, pour `params`, si une clé existante est gouvernée autrement que `libre`) et
  que l'ancienne ou la nouvelle valeur n'est pas un objet, toute la propriété est refusée, raison `verrouillee`.
  Aujourd'hui `{"recurring": null}` en réglage de ferme efface le rappel de rage de `chien_cm` sans rejet.
- (b) Partie ferme livrée le 2026-12-01 (étape 1). Reste à livrer : **`override` traité en dernier** dans l'objet d'un niveau, quel que soit l'ordre des clés : les valeurs du niveau
  sont contrôlées par les politiques déjà en vigueur, ses ajouts de politiques ne valent que pour les niveaux suivants
  (l'ordre des clés n'a pas de sens en JSON et `jsonb` le réécrit). Un `override` dans les réglages de ferme est
  refusé (propriété `override`, raison `verrouillee`) et n'apparaît pas dans l'objet résolu.
- (a) **`libre` ne masque pas un verrou pointé** : l'étape 4 ne s'applique que si la politique de la propriété existe
  et n'est pas `libre` ; sinon l'étape 5 (puis 6). L'étape 2 (`params`) ne s'applique que si `override["params"]` est
  absent ou `libre` ; sinon l'étape 4 (la politique de la propriété gagne, comme pour toute propriété).
- (c) **Politique mal formée = refus** : valeur qui n'est pas un objet, `policy` absent ou inconnu → refusée
  (`verrouillee`) ; `bornee` dont `min`, `max`, `min_delta` ou `max_delta` est présent mais pas un nombre fini, ou dont
  `values` est présent mais pas une liste → refusée (`bornee`). Une clé est « gouvernée » (étape 1) dès que sa
  politique est présente et non `null`. Le studio refuse ces formes à la publication (erreur, pas avertissement).
- (g) **`values`** : égalité profonde, indépendante de l'ordre des clés des objets (nombres par valeur, listes dans l'ordre).
  Mise en œuvre exigée (R-BB01-03, architecte 2026-12-10) : comparer les formes canoniques des deux valeurs, clés de chaque
  objet triées récursivement par unités de code, nombres par valeur (`7` = `7.0`) ; jamais `JSON.stringify` brut (TS) ni
  `jsonEncode` brut (Dart), car PostgreSQL `jsonb` réordonne les clés (`{"to","from"}`) et une valeur égale serait refusée.
  Une clé en plus ou en moins, ou une valeur différente, reste refusée (`bornee`). Vecteur : `resolution.json`, cas `R-BB01-03`.
- (h) Un chemin de politique à deux points ou plus n'est pas pris en charge : le studio le refuse.
- (d) **Clé de `message_template`** : `channel` ou `lang` absent ou `null` → chaîne vide (`message_template:x::fr`) ;
  `channel` et `lang` d'un niveau inférieur sont des propriétés ordinaires (valeur et provenance), comme en TS.
- Les rejets sont renvoyés dans `rejected: [{ kind, code, property, by_pack, reason }]`.

**Ferme fermée par défaut (Q-PAR-WF-06 point 2, ADR-015 ; livrée le 2026-12-01 en TS et en Dart, cas `Q-PAR-WF-06 (2)`
de `vectors/resolution.json`).** Au seul niveau `ferme` (réglages de ferme), en
plus des étapes ci-dessus et sans changer la politique appliquée quand elle existe :
- étape 6 (aucune politique pour la propriété) : rejet `verrouillee` au lieu du remplacement ;
- étape 2 (`params`) : une clé sans politique (`override["params.<clé>"]`, puis `override["<clé>"]`) est rejetée
  (`params.<clé>`, `verrouillee`), sauf si `override["params"]` est présent et `libre` ;
- étape 3 (`ajout_seulement`) : un champ d'un élément existant sans politique (`override["<liste>.<champ>"]`, puis
  `override["<champ>"]`) est rejeté (`<liste>.<code>.<champ>`, `verrouillee`) ; un code nouveau suit la règle
  « Élément nouveau à la ferme » ci-dessous ;
- étape 5 (politiques pointées) : une sous-clé sans sa politique `<propriété>.<sous-clé>` est rejetée ; la propriété
  elle-même n'a pas de politique ici (sinon l'étape 4 aurait décidé, et une politique `libre` sur la propriété ouvre
  toute la valeur).
Une politique « présente » est une valeur non `null` ; une politique présente s'applique normalement (`verrouillee`
refuse, `bornee` borne). Les niveaux de pack (global à org) gardent `libre` par défaut. Écart au texte « `libre` (défaut
si aucune politique) » pour le seul niveau ferme : resserrement, confirmé par le PO le 2026-12-02 (ADR-015). Une règle de niveau pack
(étape 5 bis, clés propres) se teste avec une surcharge posée par un pack `org`, pas par un réglage de ferme
(Q-PAR-WF-07, tranchée : 3 cas `Q-PAR-WF-05 (f)` déplacés vers le pack org, 2 cas `recurring` ajustés, 2 cas ajoutés).

**Élément nouveau à la ferme (Q-PAR-WF-08, décidée par l'architecte le 2026-12-01, revue v9-ferme-fermee B1 ; à livrer
en TS et en Dart avec les cas `Q-PAR-WF-08` de `vectors/resolution.json` ; tant qu'elle n'est pas livrée, l'ajout sans
contrôle décrit le comportement réel).** Au seul niveau `ferme`, à l'étape 3, un élément dont le `code` est absent de
l'ancienne liste n'est ajouté que si **chacun** de ses champs autres que `code`, pris dans l'ordre des clés de l'élément
reçu, est accepté par sa politique (`override["<liste>.<champ>"]`, puis `override["<champ>"]`), contrôlée comme une
valeur (paragraphe « Contrôle d'une valeur ») avec une ancienne valeur **absente** :
- politique absente (ou `null`) → rejet `verrouillee` (ferme fermée par défaut) ;
- `verrouillee` → rejet `verrouillee` (pas d'exception « même type JSON » : verrouiller un champ ferme aussi l'ajout
  d'éléments qui le portent) ;
- `bornee` → `values`, sinon nombre exigé dans `[min, max]` ; avec `min_delta`/`max_delta`, l'ancienne valeur étant
  absente, rejet `bornee` ; `libre` → accepté ;
- `ajout_seulement` sur un champ → rejet `ajout_seulement` (comme pour un champ d'élément existant).
Un seul champ refusé suffit : l'élément **entier** n'est pas ajouté (jamais d'élément partiel). Chaque champ refusé
donne une entrée `rejected` (`<liste>.<code>.<champ>`, raison ci-dessus) ; les champs acceptés n'en donnent pas. Un
élément sans autre champ que `code` est ajouté. Les niveaux de pack ne changent pas (ajout sans contrôle des champs).
Conséquence voulue : ouvrir l'ajout d'éléments à une ferme exige que le pack déclare chaque champ admis (`libre` ou
`bornee` en `min`/`max`) ; avec les packs servis (`chien_cm` : `steps.disease` et `steps.offset_days` verrouillées ;
protocoles volaille : `offset_days` en `min_delta`) aucune ferme ne peut plus ajouter d'étape, ce qui est l'état
« fermé par défaut » d'ADR-015. La validité métier d'une valeur `libre` reste du ressort du moteur qui la lit (§2,
règle 8, défense en profondeur).

Contre-signé (architecte, 2026-12-01) : paragraphe ci-dessus conforme à `resolution.ts` (`mergeInto`, `closed`) et à
`resolution.dart` (`merge`, `closed`), relus ligne à ligne : mêmes étapes, mêmes propriétés de rejet
(`params.<clé>`, `<liste>.<code>.<champ>`, `<propriété>.<sous-clé>`, `<propriété>`), même repli `params` sous
`override["params"]` `libre` ; l'étape 5 bis passe avant le rejet de l'étape 6 (même raison `verrouillee`).

Sortie : `{ objects: { "<kind>:<code>": {...} }, provenance: { "<kind>:<code>": { "<prop>": "pack@version" } }, rejected: [...], param_version: "global.core@1.0.0+filiere.volaille@1.0.0+pays.CM@1.0.0" }`.

Sélection des filières : chaque valeur de `farm.speculations`, dans l'ordre de la ferme, désigne le pack filière
qui la déclare dans son champ `speculations` (index des alias, §4) ; un pack n'entre qu'une fois, une valeur
inconnue est ignorée. Aucune correspondance n'est écrite dans le code (Q-PAR-SPEC-01, ADR-011). Plusieurs
versions d'un même pack dans `available` : la plus haute en semver. Packs `global` : **tous**, triés par code (TS et Dart ;
le Dart ne prenait que `global.core`). `farm.speculations` absent ou `null` : aucune filière.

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
6. Plan d'envoi (pack pays `reminder_plan`, schéma `docs/contracts/schemas/pack-objet-plan-rappels.schema.json` ;
   **révisée D-14, 2026-12-08, texte imposé par l'architecte**). `notificationPlan(plan, due_date, entitlements, contact)`,
   pur, TS et Dart, vecteurs `reminders.json` groupes `notification_plan` (inchangé) et `delivery_plan` :
   a. Décalages : les entiers de `plan.offsets_days` (autre valeur ignorée), sans doublon, **triés par ordre croissant** ;
      une entrée par décalage, `send_date = due_date + offset`. Une `due_date` qui n'est pas une date `YYYY-MM-DD`
      valide du calendrier (même test que la règle 8) donne un plan vide `[]`, jamais une exception (revue MP-EM-01).
   b. Canaux déclarés : `plan.channels[String(offset)]` s'il s'agit d'un tableau, sinon `['app']` ; seuls `app`, `email`,
      `sms`, `whatsapp` sont lus (autre valeur ignorée), premier exemplaire gardé.
   c. Canaux permis : `app` toujours ; `email` si `contact.email_verified === true` (aucune fonction exigée, D-14 points 2
      et 3 ; `contact` absent = non permis) ; `sms` si `rappels_sms` ou `*` ; `whatsapp` si `rappels_whatsapp` ou `*`.
   d. Priorité : `plan.channel_priority` réduit aux valeurs `email`, `sms`, `whatsapp`, premier exemplaire gardé ; un
      tableau vide après réduction, ou une valeur qui n'est pas un tableau, vaut absent.
   e. Sans priorité : `channels` = `app` puis les autres canaux permis dans l'ordre déclaré (comportement antérieur).
      Avec priorité : `chaîne` = canaux permis déclarés qui figurent dans la priorité, rangés selon la priorité ;
      `channels` = `app` puis les canaux permis déclarés hors priorité (ordre déclaré), puis `chaîne[0]` s'il existe ;
      `fallback` = `chaîne` sans son premier élément.
   f. Sortie `{offset, send_date, channels}` et `fallback` **seulement s'il n'est pas vide** (les attentes de
      `notification_plan` restent exactes). L'ordonnanceur (`docs/contracts/rappels-email.spec.json`) envoie `channels`
      et ne tente `fallback[i]` que si les canaux externes déjà tentés de l'entrée ont échoué ou rebondi le même jour.
   Écart corrigé par cette révision (relevé par l'architecte le 2026-12-08) : TS exigeait `rappels_sms` pour `whatsapp`,
   Dart `rappels_whatsapp` ; Dart ne triait pas les décalages et dédoublonnait, TS non ; Dart imposait `app` en tête même
   non déclaré, TS ne l'ajoutait que si aucun canal ne restait ; la règle ci-dessus tranche
   (`rappels_whatsapp`, tri, dédoublonnage, `app` toujours imposé en tête) et les vecteurs `delivery_plan` le couvrent.
7. Les étapes passées de plus de 30 jours non réalisées au moment de la **création** du sujet
   (sujet enregistré « en cours de vie ») sont marquées `ignore` (pas de rappel).
8. Une étape n'est retenue que si `code` et `disease` sont des textes non vides et `offset_days` un nombre JSON entier
   (aucune conversion : `"7"` est refusé) dans `[-36500, 36500]` ; la récurrence n'est retenue que si `disease` est un
   texte non vide, `every_days` un entier dans `[1, 36500]` et `after_step`, s'il est présent, un texte. Une date de
   référence, une `event_date` ou un `next_due` qui n'est pas une date `YYYY-MM-DD` valide est ignoré (protocole sans
   rappel, acte ou rappel manuel ignoré). Un élément ignoré ne produit aucun rappel et n'empêche jamais les autres.
   `protocolIssues(protocol)` (pur, TS et Dart) renvoie `[{protocol, step, field, reason: 'invalide'}]` (`step` = code
   ou `null` pour la récurrence, `field` = `offset_days`, `code`, `disease`, `recurring.every_days`,
   `recurring.disease`, `recurring.after_step`), dans l'ordre des étapes puis la récurrence. Validité réglementaire
   (§5) : un `every_days` hors `[1, 36500]` est ignoré comme aujourd'hui un non-entier (repli sur `default_every_days`).
   (Q-PAR-WF-08, texte imposé par l'architecte ; livré le 2026-12-01 en TS et en Dart, cas `Q-PAR-WF-08 regle 8` de
   `vectors/reminders.json` et de `speculations.json` / `validity`. Précisions de mise en œuvre, identiques TS et
   Dart : dans une étape, les champs sont examinés dans l'ordre `offset_days`, `code`, `disease` ; `step` vaut le `code`
   s'il est un texte (même vide), sinon `null` ; une récurrence `null` vaut absente, une récurrence non objet donne
   `recurring.every_days` et `recurring.disease`.)
   Contre-signé (architecte, 2026-12-01) : règle 8 et précisions ci-dessus conformes à `reminders.ts`
   (`protocolIssues`, `computeProtocolReminders`, `computeManualReminders`) et à `reminder_engine.dart`, relus ligne
   à ligne. Précisions validées : ordre `offset_days`, `code`, `disease` ; `step` = code texte (même vide) sinon `null` ;
   récurrence `null` = absente ; un nombre JSON à partie fractionnaire nulle (`7.0`) est un entier (le TS ne peut pas
   le distinguer de `7`, le Dart l'accepte par `isIntegral`) ; une étape est écartée dès qu'un problème porte son `code`
   (deux étapes de même code, l'une invalide : les deux écartées, identique TS et Dart). Une `event_date` horodatée
   (`2026-01-10T08:00:00Z`) est ignorée : voulu (dates métier `YYYY-MM-DD`, colonne `date`, DTO `^\d{4}-\d{2}-\d{2}$`).
   Écart connu non couvert par la règle 8 : référence absente (`null`) — le TS ne rend aucun rappel, le Dart calcule
   encore la récurrence (Q-PAR-WF-10, à trancher avant le pilote).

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
Introduits par `filiere.canin@1.1.0` et `filiere.volaille@1.1.0` ; forme de saisie : `schemas/pack.schema.json`.

```json
"speculations": ["chien", "canin", "elevage_canin", "pension_canine", "dressage"],
"entities": { "dog": { "species": "chien", "validity_rule": { "disease": "rage", "default_every_days": 365 } } }
```

Règles communes (TS et Dart, à coder explicitement, jamais par les fonctions de la plateforme) :
- **snake** : texte qui respecte `^[a-z0-9_]{1,50}$` ;
- **normaliser** une saisie : retirer aux deux bouts les seuls caractères U+0020, U+0009, U+000A, U+000D, puis remplacer
  `A`-`Z` par `a`-`z` ; aucun autre caractère n'est retiré ni converti (pas de `String.trim()`, qui diffère entre JS et Dart
  sur U+0085, ni de `toLowerCase()`) ;
- **tri par code** : comparaison des points de code (unités UTF-16, codes ASCII), jamais `localeCompare` ;
- **types d'entités** du code (modèle de données, neutre) : `batch`, `dog`, `animal`, dans cet ordre ; espèce stockée en
  colonne : `batch` oui, `animal` oui, `dog` non.

### 4.1 Index des alias (`speculationIndex`)
Entrée : les packs disponibles (serveur : versions choisies pour la ferme, `pickVersions(farm.id)`, déploiements progressifs
compris ; pile sans exploitation : versions hors déploiement progressif ; mobile : packs installés).
Sortie : `{ aliases: { alias → code }, canonical: { code → alias }, conflicts: [{ alias, packs }], invalid_lists: [code] }`.
1. Packs `level = filiere`, la plus haute version semver par code, triés par code.
2. Liste **explicite** : `speculations` si c'est une liste de 1 à 50 textes snake sans doublon. Sinon (absente — versions
   publiées avant 1.1.0 — ou invalide, alors signalée dans `invalid_lists`) liste **implicite** : les `species` **texte snake**
   de ses objets, sans normalisation, dans l'ordre des objets, sans doublon, puis le suffixe du code normalisé s'il est snake
   (`canin@1.0.0` → `["chien", "canin"]`, `volaille@1.0.0` → `["volaille"]`, `filiere.Foo-Bar` → rien).
3. **Deux passes** : d'abord les listes explicites (packs par code), puis les listes implicites (packs par code). Un alias déjà
   attribué reste au premier ; chaque pack suivant qui le porte est ajouté à `conflicts` (`packs` = gagnant puis perdants, dans
   l'ordre où les conflits sont constatés). Un pack ancien ne peut donc jamais prendre un alias déclaré explicitement.
4. Alias **effectifs** d'un pack : ceux de sa liste qui lui sont attribués, dans l'ordre de la liste ; `canonical` = le premier.
5. Les `speculations` d'un pack d'un autre niveau sont ignorées.

`filierePackFor(speculation, index)` = `aliases[normaliser(speculation)]`. Les valeurs stockées dans `farms.speculations` ne
sont jamais réécrites. Une spéculation d'activité sans filière (`cooperative`, `veterinaire`) ne sélectionne rien.

Contrôle d'une saisie de `farms.speculations` (création, modification, import, synchro) : seules les valeurs **ajoutées** par
rapport à la ligne stockée sont contrôlées (une valeur déjà stockée n'est jamais refusée, même si plus aucun pack ne la porte :
une modification hors ligne d'une ferme ancienne ne se perd pas). La comparaison se fait **après normalisation** des deux
côtés : `Porcin` ou ` porcin` renvoyés pour une valeur stockée `porcin` ne sont pas des ajouts. Une valeur ajoutée est
acceptée si sa forme normalisée est un alias de l'index, le code d'un `species_profile` de la pile sans exploitation du pays,
ou une activité (Q-PAR-SPEC-03, question ouverte au PO) ; elle est stockée telle que saisie.

Serveur seulement (organisations, studio), vecteurs `server_only` :
- `aliasesOf(speculation)` : alias effectifs du pack de cette spéculation ; inconnue → `[saisie normalisée]` ;
- `speculationsForSpecies(species[])` : concaténation, par code de pack, des alias effectifs des packs filière dont une
  entité valide (déclarée ou implicite, §4.2) porte une de ces espèces ; aucune → `[]` ;
- `coverageSpeculations(species[])` (population de la carte de couverture du tableau de bord d'organisation, RG-SUR-02) :
  `speculationsForSpecies(species)` puis, dans l'ordre de la maladie, ses codes d'espèce normalisés absents de cette liste
  (une ferme peut stocker un code `species_profile`) ; maladie sans espèce → `null` (toutes les fermes de l'organisation).
  Une ferme est couverte si une de ses `speculations`, **normalisée** (même `normaliser` que l'index), est dans cette liste.
  Cet ensemble ne dépend **que** de la maladie et de l'organisation, jamais de `?speculation=` ni d'aucun autre filtre :
  deux requêtes sur la même maladie donnent les mêmes cellules, et une cellule masquée (k < 5) ne se déduit pas par
  différence entre filtres. Le filtre ne restreint que les indicateurs. `disease` absent de la pile sans exploitation de
  l'organisation → 422 `fields.disease` (jamais de repli).
- maladie par défaut du tableau de bord d'organisation (`disease` absent) : première `disease` de la pile sans exploitation
  (ordre de résolution) avec `notifiable: true` dont une espèce est portée par une entité des filières retenues (celle de
  `?speculation=` si elle est connue, toutes sinon ; spéculation inconnue → aucune) ; aucune → 422 `fields.disease`.

### 4.2 Entités (`entities` de la résolution)
`resolvePacks` ajoute à sa sortie `entities: { "<type>": { species, validity_rule?, pack, source } }`,
`entities_ignored: [{ entity, pack, reason }]` et `entities_invalid: [pack]` (clés `ignored` et `entities_invalid` du vecteur).
Seuls les packs `filiere` de la pile comptent, **dans l'ordre de la pile** (ordre des spéculations de la ferme).
- `entities` est un objet : clés traitées dans l'ordre `batch`, `dog`, `animal`, puis les autres clés par code → ignorées
  (`type_inconnu`). Déclaration valide : objet aux seules clés `species` (snake, obligatoire) et `validity_rule` (facultative,
  objet aux seules clés `disease` snake et `default_every_days` entier 1..3650). Sinon ignorée **en entier** (`invalide`,
  contrôlé avant le doublon). `source: "declaree"`.
- `entities` vaut `{}` : **aucune** entité (pas de régime implicite).
- `entities` absent, ou présent mais pas un objet (alors signalé dans `entities_invalid`) : entités **implicites**. Ce régime
  ne sert qu'aux versions publiées avant 1.1.0 : toute nouvelle version filière doit porter `entities` (§4.5). Pour chaque type, le premier objet `form` du pack (ordre des objets) dont `applies_to` vaut
  ce type et dont `species` est un texte snake ; `source: "implicite"` ; `validity_rule` implicite = premier
  `vaccination_protocol` **résolu** (ordre de la résolution) dont `species` = cette espèce et dont `recurring` porte
  `certificate: true`, un `disease` snake et un `every_days` entier 1..3650 → `{ disease: recurring.disease,
  default_every_days: recurring.every_days }` ; aucun → pas de règle. (`canin@1.0.0` → `dog`/`chien`, règle `rage`/365 tirée
  de `chien_cm` ; `volaille@1.0.0` → `batch`/`volaille`.)
- Type déjà fourni par un pack précédent (déclaré ou implicite) → ignoré (`deja_declaree`).
- Le moteur ne vérifie pas que l'espèce ou la maladie existent (c'est le studio, §4.4).

### 4.3 Espèce d'une entité pour une ferme (`entityOf`, TS et Dart, vecteurs `entity_of`)
`entityOf(type, ferme)`, où la pile et la résolution sont celles de la ferme et les **filières de repli** sont tous les packs
filière disponibles (§4.1, plus haute version par code, triés par code) :
1. `entities[type]` de la résolution de la ferme → `from: "ferme"` ;
2. type sans colonne d'espèce (`dog`) : entités calculées comme au §4.2 sur les filières de repli (règles implicites évaluées
   contre la résolution **de la ferme**) → `from: "base"` ; un chien d'une ferme « volaille » garde son espèce et sa validité ;
3. type avec colonne (`batch`, `animal`) : la colonne fournie par la saisie prime (appelant) ; sinon la première spéculation
   normalisée de la ferme qui est le code d'un `species_profile` résolu → `{ species, from: "speculation" }` (jamais de repli
   sur les autres filières : un lot d'une ferme porcine n'est pas de la volaille) ;
4. sinon `null` : écriture refusée en 422 `fields.species` ; lecture d'un sujet existant : `species = null`, aucun protocole,
   journal `warn`.

Provenance (RG-PAR-03, vecteurs `entity_of`, champ `param_version`) : quand l'entité vient du repli (`from: "base"`) et que son
`pack` n'est pas dans la pile de la ferme, le `param_version` enregistré pour ce sujet est celui de la ferme suivi de
`+<pack>@<version>` du pack de repli (même forme `pack@version` que les autres éléments, donc lisible par les mêmes analyseurs).

Le manifeste d'une ferme (`/params/manifest`, pull de synchro) contient sa pile **et** les packs filière qui fournissent
l'étape 2 pour un type absent de sa pile, pour que le téléphone calcule la même chose. Limite connue : les protocoles d'un
chien restent ceux de la résolution de la ferme (au Cameroun, `chien_cm` est dans `pays.CM` : servi à toutes les fermes) ;
un pays qui mettrait ses protocoles canins dans une filière ne les servirait pas aux chiens des fermes sans cette filière.
Coût accepté (revue v11 m9) : une ferme sans la filière du chien télécharge aussi celle qui fournit son repli (une fois,
quelques kilo-octets en 2G), même si elle n'a aucun chien.

### 4.4 Compatibilité avec les versions publiées (ADR-007)
- Les versions publiées sans ces champs (`filiere.*@1.0.0`, copies exactes dans `vectors/legacy/`) ne sont pas réécrites ;
  alias et entités implicites gardent les fermes `chien`/`canin`/`volaille`, l'espèce des chiens et des lots et la validité
  rage (groupe de vecteurs `repo_legacy`). Seuls les alias `aviculture`, `elevage_canin`, `pension_canine`, `dressage` ne
  sélectionnent plus rien tant qu'une 1.0.x reste servie.
- Sur une base existante, le démarrage publie 1.1.0 et retire 1.0.0 (ADR-007, règle 3) ; aucun recalcul (espèces effectives
  identiques, `repo_legacy`). Sur un téléphone, l'appli embarque 1.1.0 et garde la plus haute version installée.
- Une source dont `(code, version)` existe déjà en base avec un **contenu différent** (empreinte du contenu canonique, la même
  que pour la signature) n'est jamais importée : journal `error` « même version, contenu différent : donner un numéro libre à la
  source ». Contrôle préalable au déploiement : `docs/DEPLOIEMENT.md` §5.
- **Corrections en avant** : une fois des fermes rattachées par les alias de 1.1.0 (`aviculture`, `pension_canine`...), un retour
  arrière de `filiere.canin` ou `filiere.volaille` sous 1.1.0 est refusé (§4.5) ; on corrige par une 1.1.x ou plus.
- Numérotation : toute version créée au studio est **strictement supérieure** à toutes les versions connues du pack : celles de
  la base (tout statut) **et** celle de la source du dépôt que l'API importe (`packages/params/packs`, la même que l'APK
  embarque). Sans cela, l'APK embarquerait une version plus haute que la version servie (contre-revue v11 N-M1).

### 4.5 Contrôles de publication (studio ET import des sources au démarrage)
Une seule fonction (`filiereMetadataIssues`) sert au studio (validation, publication, retour arrière) et à `ensureSourcePacks`.
Au démarrage, une erreur empêche la publication de la source : elle est insérée au statut `teste`, journal `error` avec les
erreurs (jamais publiée en silence). Comparaison avec la version **servie** du même pack, les autres packs filière servis
**et les autres sources du même démarrage** : deux sources qui se disputent un alias (aucune servie, ou les deux nouvelles)
passent **toutes les deux** en `teste`, avec un journal `error` qui nomme les deux (jamais « la première du tri publiée »).

Erreurs :
- nouvelle version filière sans `speculations` explicite valide, ou sans `entities` (objet ; `{}` si le pack ne fournit
  aucune entité) ; `entities` invalide (forme, clé inconnue, type hors `batch|dog|animal`) ; `speculations` ou `entities` sur
  un autre niveau ;
- alias déjà effectif (explicite ou implicite) dans un autre pack filière servi (`speculations[i]`, « alias X déjà déclaré par filiere.Y ») ;
- alias effectif de la version servie absent de la nouvelle version, alors que des fermes non supprimées l'utilisent (nombre
  de fermes) ;
- type d'entité effectif (déclaré ou implicite) de la version servie absent de la nouvelle version, ou d'une autre espèce,
  alors que des sujets non supprimés de ce type ont leur entité **fournie par ce pack**, avant ou après le changement
  (`entityOf(type, ferme).pack` est ce pack, ferme par ferme ; calcul par groupe de fermes de même pays, mêmes spéculations et
  même organisation, une résolution par groupe). Les sujets dont l'entité vient d'un autre pack ne comptent pas ;
- `species` qui n'est pas un `species_profile` de la pile ; `validity_rule.disease` qui n'est pas une `disease` de la pile.

Avertissements : alias retiré que plus aucune ferme n'utilise ; entité déjà fournie par un autre pack filière servi avec une
autre espèce (la première de la pile de chaque ferme l'emporte).

**Forçage** (studio seulement, contre-revue v11 N-M2) : l'erreur « type d'entité retiré ou changé d'espèce » peut être levée
pour une publication ou un retour arrière par `force_entities: { reason }` (motif de 10 à 1000 caractères), à condition qu'une
**autre** personne que l'auteur de l'action, de rôle relecteur, l'ait approuvé (quatre yeux, RG-PAR-04 ; pour un retour
arrière, approbation enregistrée sur la version cible avant l'action). L'action écrit dans `param_publications` une ligne
`force_entities` (motif, nombre de sujets concernés par type, auteur, approbateur) et le recalcul sur entité effective (plus
bas) s'applique. Aucune autre erreur ne se force. Au démarrage, jamais de forçage : la source reste en `teste`.

Studio : un brouillon (`createDraft`) part de la version **servie** (plus haute semver publiée hors déploiement progressif ;
à défaut la plus haute publiée ou retirée), jamais d'une version `teste`, `en_revue` ou `brouillon` ; le numéro proposé
(et tout numéro fourni) est strictement supérieur à toutes les versions de la base et à la version de la source du dépôt
(§4.4, sinon 422 `version`). Les métadonnées se saisissent dans l'éditeur du studio (`PATCH
/v1/studio/versions/{id}` porte déjà tout le contenu, premier niveau compris). Le diff (`diffPacks`) montre les changements de
`speculations`, `entities`, `timezone` et `phone`.

Sécurité du studio (MP-PARC-05, `docs/security/modele-menace-parcours.md` C-01 à C-05, revue de sécurité E-1 à M-3) :
- **Portée** : le pack `org` d'une Structure n'existe que pour les rôles studio de plateforme et les membres actifs de
  cette Structure ; tout autre appelant reçoit le **404** d'une ressource inexistante, avant tout autre contrôle et sans
  rien écrire (Q-PARC-SEC-12). Rôle et portée sont revérifiés à chaque écriture, pour l'auteur aussi (`PATCH`, soumission).
- **Experts** : `platform_admin` n'hérite jamais de `referent_sanitaire` ni d'`expert_elevage` (`NEVER_INHERITED`,
  `common/auth.ts`). Le rôle de plateforme `referent_sanitaire` n'ouvre le studio hors d'une Structure (packs de base,
  autres Structures) qu'avec une attestation active de portée **plateforme**. Un **expert de Structure** est reconnu par
  son adhésion active à la Structure ET une attestation de portée organisation pour elle (Q-PARC-SEC-04) : il lit et
  relit les packs de sa Structure, rien d'autre.
- **Référent sanitaire (RG-PAR-05)** : une approbation compte comme celle d'un référent si l'approbateur, à cet instant,
  détient explicitement `referent_sanitaire` avec une attestation de plateforme, ou est l'expert de la Structure du pack
  (attestation `active`, non expirée, vérifiée par une autre personne). La ligne `referent_review` garde l'attestation et
  l'empreinte du contenu approuvé. À la publication, elle ne compte que si elle est **du tour en cours** (après la dernière
  soumission, la dernière édition et le dernier refus), **pour l'empreinte exacte du contenu publié**, et si son auteur
  n'a pas refusé ensuite. Un retrait ultérieur de l'attestation n'efface pas la preuve.
- **Contenu sanitaire d'un pack `org`** : un pack de Structure qui ajoute, modifie ou retire un contenu sanitaire exige
  l'approbation d'un référent attesté, même sans `review_required`, sans forçage. **Liste fermée des sortes non
  sanitaires** (`NON_HEALTH_KINDS`, `studio-guards.ts`) : `unit`, `currency`, `payment_method`, `plan`, `plan_price`,
  `trial`, `entitlement_policy` ; tout le reste (dont `kpi` : son seuil rouge peut masquer un signal de mortalité) l'est (protocoles, maladies, produits, workflows, messages, règles
  d'alerte, modèles de tâches, formulaires, sortes inconnues, `i18n` de premier niveau, objet malformé). Un objet d'une
  sorte non sanitaire l'est quand même s'il porte un champ `withdrawal*`, `antimicrobial*`, `antibiotic*`, `molecule*`,
  `active_substance*`, `dose*`, `health_step*`, `biosecurity*` ou `treatment*`, ou s'il dépasse 16 niveaux d'imbrication.
- **Retour arrière d'un pack `org`** vers une version qui porte un contenu sanitaire : refusé (RG-PAR-05) sans ligne
  `referent_review` attestée pour l'empreinte exacte de cette version (ou de son contenu avant l'ajout de `scope_ref`) ;
  de même si le retour modifie ou **retire** le contenu sanitaire servi (F-4).
- **Liste du studio** : un expert de Structure ne voit que les packs de sa Structure ; les packs de base ne sont listés
  qu'à un administrateur de Structure (même règle que la lecture, F-5).
- **Journal** : chaque action (création, édition, soumission, relecture, publication, retour arrière) écrit une ligne
  `audit_log` (`entity = param_pack_version` ; rôles détenus, Structure, empreintes ; pour une édition, diff RFC 6902
  borné à 64 Kio, au-delà sa taille seule). La ligne `edit` de `param_publications` garde les deux empreintes.
- **Contenu signé** : le serveur pose `scope_ref` (`param_packs.scope_ref`, `null` pour un pack global ou filière) dans le
  contenu des brouillons et le signe à la publication ; les versions déjà publiées ne changent pas (immuables).

Recalcul après publication (`protocolsToRecompute`) : on compare les entités **effectives** avant et après, pour chaque pack
filière servi et pour les filières de repli (§4.3) ; tout type dont l'espèce change (apparition et disparition comprises) →
les protocoles servis de l'ancienne et de la nouvelle espèce. Un changement d'alias ou de `validity_rule` seul ne recalcule
rien (protocoles choisis par espèce, validité calculée à la lecture). 1.0.0 → 1.1.0 : espèces identiques, aucun recalcul.

### 4.6 Versions effectives sur le téléphone (`effectiveAvailable`, Dart, vecteurs `pinning`)
Le téléphone ne prend plus « la plus haute version installée » dès qu'il a reçu un manifeste (contre-revue v11 N-M1, N-m7) :
- **aucun manifeste reçu** pour la ferme active (premier lancement hors ligne) : plus haute version installée par code, packs
  embarqués compris (amorçage) ;
- **dernier manifeste reçu** (stocké par ferme, remplacé à chaque tirage réussi) : pour chaque entrée, la version exacte du
  manifeste si elle est installée ; sinon la plus haute installée de ce code en attendant le téléchargement (code signalé dans
  `pending`, journal) ; un pack installé **absent** du manifeste n'est ni résolu ni utilisé pour le repli (§4.3) ;
- sortie triée par code ; elle sert d'`available` à `selectPacks`, à l'index des alias et au repli ;
- packs `org` (`pinnedOrgPacks`, vecteurs `pinning`) : le contenu d'un pack org ne nomme pas son organisation (seul
  `param_packs.scope_ref` du serveur le fait ; le code `org.<…>` n'est pas une référence fiable) ; le téléphone n'applique,
  après le pack pays et dans l'ordre du manifeste, que les packs org du dernier manifeste de la ferme (le serveur y met le
  seul pack de l'organisation de la ferme), et **aucun** avant tout manifeste — jamais tous les packs org installés (autres
  fermes, autres organisations). Une installation existante mise à jour, sans manifeste enregistré, n'applique donc aucun
  pack org jusqu'à son premier tirage : le premier sync après la mise à jour force le tirage du manifeste (avant tout autre
  envoi, dès que le réseau le permet) ; d'ici là, les rappels calculés hors ligne n'ont pas les étapes ajoutées par
  l'organisation (le serveur les a).
Ainsi un retour arrière du serveur, ou une version servie plus basse que l'embarquée, est suivi par le téléphone au tirage
suivant. Le serveur n'est pas concerné (il résout déjà avec `pickVersions`).

## 5. Validité réglementaire d'une entité (`entityValidity`, TS et Dart)

Entrée : entité (§4.2-§4.3), protocoles `vaccination_protocol` résolus **dans l'ordre de la résolution**, actes du sujet
(`{ disease, event_date }`, actes supprimés exclus par l'appelant), date du jour (fuseau, §6).
1. Pas de `validity_rule` → `null` (l'API rend `rabies_status = "inconnu"`, `rabies_valid_until = null`).
2. `every_days` = `recurring.every_days` du **premier** protocole dont `species` = espèce de l'entité, `recurring.disease`
   = `validity_rule.disease` et `every_days` entier > 0 ; sinon `validity_rule.default_every_days`.
3. Dernier acte = la plus grande `event_date` ≤ aujourd'hui des actes de `validity_rule.disease` (un acte daté dans le futur
   ne donne aucune validité) ; aucun → `{ status: "inconnu", valid_until: null, last_date: null, every_days }`.
4. `valid_until = dernier acte + every_days` (jours calendaires) ; `status = "a_jour"` si `valid_until ≥ aujourd'hui`, sinon `"expire"`.

Sortie : `{ status, valid_until, last_date, every_days }`. Les champs d'API `rabies_status` / `rabies_valid_until` des chiens
(contrat et colonnes de synchro inchangés) portent cette validité, quelle que soit la maladie déclarée.

Tests : `packages/params/vectors/speculations.json` (version 3 ; groupes `index`, `select`, `entities`, `entity_of`,
`validity`, `repo`, `repo_legacy` en TS et Dart ; `pinning` en Dart ; `server_only` en TS), à brancher par l'implémenteur
(`apps/api/src/params/engine/speculations.spec.ts`, `apps/mobile/test/engines/speculations_test.dart`).

## 6. Fuseau horaire du pays (`timezone` du pack pays)

Un pack `pays` déclare `"timezone": "<IANA>"` (ex. `"Africa/Douala"`), fuseau des **dates métier** de ce pays (CLAUDE.md :
dates `YYYY-MM-DD` dans le fuseau du pays ; horodatages UTC). Aucun fuseau n'est écrit dans le code.
- Date métier d'une ferme, d'un compte ou d'une organisation : fuseau du pack de son pays (version servie) ; pack sans
  `timezone` valide → fuseau du déploiement.
- Fuseau du déploiement (`config.tz`, `todayIn()` par défaut, planificateurs, rapprochement des paiements) : variable `TZ`.
  **Obligatoire en production** tant que Q-PAR-SPEC-04 est ouverte (arrêt au démarrage si absente ou non IANA) : le pack n'est
  lu qu'après la base, trop tard pour les premiers calculs. Hors production : `TZ`, sinon `timezone` du pack
  `pays.<DEFAULT_COUNTRY>` dès qu'il est lu, sinon `UTC` avec un journal `warn`. Au démarrage, `TZ` différent du fuseau du pack
  de `DEFAULT_COUNTRY` → journal `error`.
- Studio : `timezone` inconnu du runtime (`Intl.DateTimeFormat`) → erreur ; absent → avertissement ; publication ou retour
  arrière d'un pack pays sans `timezone` alors que la version servie en porte un → erreur (comme `phone`).
- Mobile : « aujourd'hui » se calcule aujourd'hui au fuseau de l'appareil (écart possible autour de minuit avec le serveur) :
  Q-PAR-SPEC-04.
- Le champ est livré dans `pays.CM@1.2.0` (= 1.1.0 + `"timezone": "Africa/Douala"`), **avec** le code qui le lit (R-SPEC-6 : `config.tz`, `todayIn`, `ParamsService.countryTimezone`, `/plans`)
  (fixture `pays.CM@1.1.0` publiée, vecteur `param_version` adapté : accord architecte donné d'avance, Q-PAR-SPEC-01).

## 7. États et workflows (`workflow`, EF-PAR-08, TS et Dart)

> **Contre-signé par l'architecte le 2026-12-01, contre-signature renouvelée le même jour** après la revue v8-workflows
> (`vectors/workflows.json` : 2 cas `resolution` ajoutés ; pension en `transitions` `verrouillee` ; `expr_error: "internal"`
> propre au moteur de workflows, hors de la liste fermée du langage, jamais dans un vecteur ; avertissement du studio
> sur le contournement d'une garde). Contre-signature initiale (demande du 2026-12-01 dans `docs/plan/requests.md`, branche
> `feat/P2-v8-workflows`) : schéma, actions en liste fermée rendues sans exécution, limites, codes d'erreur, résolution
> générique global/org, ajout de `vectors/workflows.json` ; décisions Q-PAR-WF-01 à 04 dans `docs/plan/questions.md`
> (niveau hors global/org en avertissement jusqu'à la décision du PO ; forme antérieure tolérée ; graphe en
> avertissement ; longueur des expressions bornée au niveau du langage, à livrer à part ; écarts de résolution Dart à
> aligner sur le TS, à livrer à part). Dossier `12` §3 (type `workflow`, niveaux global et org), §6 (moteur « États et
> workflows » : serveur autorité, mobile anticipation hors ligne), `01` §5.3 et §5.5 (demande de service, séjour en pension).

Moteur générique : il décrit les états et transitions d'une entité configurable (séjour en pension, campagne, demande
de service). Le code ne connaît ni l'entité, ni ses états, ni ses règles : tout vient du pack. Implémentations :
`apps/api/src/params/engine/workflows.ts` et `apps/mobile/lib/core/params/workflow_engine.dart` (fonctions pures, sans
espèce ni pays, sans E/S). Vecteurs : `vectors/workflows.json` (groupes `structure`, `available`, `validate`,
`resolution`). Schéma de saisie : `schemas/workflow.schema.json` (draft 2020-12). Exemple non servi :
`examples/global.workflows_exemple.json` (pension, demande de service, campagne de vaccination).

### 7.1 Objet `workflow` dans un pack

```json
{ "kind": "workflow", "code": "sejour_pension", "entity": "boarding_stay",
  "states": ["demande", "admis", "differe", "refuse", "sorti"],
  "initial": "demande",
  "final": ["refuse", "sorti"],
  "transitions": [
    { "code": "admettre", "from": ["demande", "differe"], "to": "admis",
      "guard": "subject.rabies_status == 'a_jour'",
      "actions": [{ "type": "notify", "template": "pension_admission", "recipients": ["client"] }] },
    { "code": "differer", "from": ["demande"], "to": "differe", "guard": "subject.rabies_status != 'a_jour'",
      "actions": [{ "type": "create_task", "task_template": "vaccin_avant_pension" }] },
    { "code": "refuser", "from": ["demande", "differe"], "to": "refuse" },
    { "code": "sortir", "from": ["admis"], "to": "sorti", "actions": [{ "type": "emit_event", "event": "pension_sortie" }] }
  ],
  "override": { "states": { "policy": "verrouillee" }, "initial": { "policy": "verrouillee" },
                "final": { "policy": "verrouillee" }, "transitions": { "policy": "verrouillee" } } }
```

Règle sanitaire (RG-DRE-02) : `transitions` en `verrouillee`, aucune organisation n'ajoute de chemin vers `admis`
(limite de `ajout_seulement`, §7.6).

| Champ | Règle |
|---|---|
| `states` | liste de 1 à 100 codes snake_case (`[a-z0-9_]`, 1 à 50 caractères), uniques |
| `initial` | un des `states` (obligatoire) |
| `final` | liste non vide d'éléments de `states` (doublons tolérés) ; aucune transition ne part d'un état final |
| `transitions` | liste de 0 à 200 transitions ; ordre significatif (ordre de restitution) |
| `transitions[].code` | snake_case, unique dans le workflow ; clé de la transition demandée et de la surcharge |
| `transitions[].from` | liste non vide d'états de départ connus et non finaux (pas de joker : « tout état » s'écrit en clair) |
| `transitions[].to` | un des `states` |
| `transitions[].guard` | facultatif (absent ou `null` = toujours vrai) ; expression du langage commun (`EXPRESSIONS.md`) |
| `transitions[].actions` | facultatif (absent ou `null` = aucune) ; liste de 0 à 20 actions déclaratives (§7.3) |
| `entity` | facultatif, informatif : type d'entité du code qui porte l'état (`boarding_stay`, `service_request`, `campaign`) |

Les autres propriétés sont ignorées par le moteur (libellés : `i18n` du pack, clés = codes d'états et de transitions) ;
le studio signale toute propriété racine inconnue (avertissement) et refuse une `guard` à la racine (§7.6) ; le schéma
de saisie les refuse (`additionalProperties: false`).

### 7.2 Gardes
- Une garde est évaluée avec le **contexte fourni par l'appelant**, inchangé (le moteur n'ajoute aucune variable) :
  par convention `subject` (l'entité, ex. séjour avec `rabies_status` du chien), `farm`, `params`, `now` (date métier
  `YYYY-MM-DD` du fuseau du pays, §6) et `input` (corps de la demande).
- Budget : celui du langage, 10 000 opérations **par garde** et 1 000 unités de code UTF-16 de source (EXPRESSIONS.md
  « Budget », Q-PAR-WF-03 ; au plus 200 gardes par appel : borne de `transitions`).
- Seule la valeur booléenne `true` laisse passer. `false` → `guard_failed`. Toute autre valeur (nombre, `null`...) →
  `guard_error` avec `expr_error: "type"`. Une erreur d'évaluation → `guard_error` avec son code (`syntax`,
  `unknown_function`, `null_operand`, `division_by_zero`, `budget`, `arity`, `type`).
- Une exception **hors langage** pendant l'évaluation d'une garde (défaut du moteur, contexte hostile) ne fait jamais
  échouer toute la liste : seule cette transition est bloquée, `guard_error` avec `expr_error: "internal"`, et l'exception
  est journalisée avec sa pile d'appels (`workflow_guard_exception`, champ `stack` en TS, `StackTrace` en Dart ; journal fourni par l'appelant, sinon sortie d'erreur / `dart:developer`).
  Un débordement de pile n'en est pas une : le langage lui-même rend `budget` (analyse ou évaluation, TS et Dart
  depuis 2026-12-01, suite (4) : `Expressions.compile`), sans journal. (Contre-signé, architecte, 2026-12-01.)
- Un champ absent vaut `null` (EXPRESSIONS.md) : `subject.x == 'v'` est faux et `subject.x != 'v'` est vrai sans
  `subject`. Les packs écrivent donc les gardes « positives » sur ce qui autorise (`== 'a_jour'`), pas sur ce qui interdit.

### 7.3 Actions déclaratives
Le moteur **ne les exécute pas** : il rend une copie de la liste, dans l'ordre, quand la transition est validée.
L'exécutant est le serveur (autorité) lors de l'écriture de la transition ; le mobile peut les anticiper hors ligne
(tâche locale, message différé) mais le serveur les rejoue à la synchronisation et fait foi.

| `type` | Paramètres obligatoires | Facultatifs |
|---|---|---|
| `notify` | `template` (code d'un `message_template`) | `recipients` : liste non vide de codes (`owner`, `client`, `veterinaire`, `organisation`, `requester`...) |
| `create_task` | `task_template` (code d'un `task_template`) | — |
| `set_field` | `field` (`colonne` ou `attributes.cle`), `value` (toute valeur JSON, `null` compris) | — |
| `emit_event` | `event` (code snake_case) | — |

Autres paramètres : ignorés par le moteur. Type inconnu → erreur `action_unknown` (la liste est fermée ; l'étendre est
une évolution de ce contrat, des deux moteurs et des vecteurs).

### 7.4 Erreurs de structure (`workflowErrors` / `WorkflowEngine.errors`)
Liste ordonnée de `{ path, code }` (vide = exécutable), vérifiée dans cet ordre :
1. pas un objet → `{ path: "", code: "not_object" }` seul ;
2. `states` : pas une liste, vide ou plus de 100 → `states_invalid` (aucun état n'est alors connu) ; sinon par
   élément `states[i]` : `state_invalid` (pas snake_case), `state_duplicate` ;
3. `initial` : pas une chaîne → `initial_missing` ; hors des états connus → `initial_unknown` ;
4. `final` : pas une liste ou vide → `final_invalid` ; élément non texte ou inconnu → `final[i]` `final_unknown` ;
5. `transitions` : pas une liste ou plus de 200 → `transitions_invalid` et **arrêt** ; sinon pour chaque
   `transitions[i]` : `transition_invalid` (pas un objet, élément suivant) ; `.code` : `transition_code_invalid`,
   `transition_duplicate` ; `.from` : `from_invalid` (pas une liste non vide), puis par élément `from[j]` :
   `from_unknown`, `from_final` ; `.to` : `to_unknown` (absent, non texte ou inconnu) ; `.guard` : `guard_invalid`
   (présent, non nul, non texte) ; `.actions` : `actions_invalid` (pas une liste ou plus de 20, aucune action lue),
   puis par action `actions[j]` : `action_invalid` (pas un objet), `.type` `action_unknown`, `.<paramètre>`
   `action_param` (manquant ou invalide).

La syntaxe des gardes n'est pas une erreur de structure (elle se signale à l'évaluation, `guard_error` / `syntax`) ;
le studio la contrôle en plus (§7.6).

### 7.5 Fonctions du moteur
- `availableTransitions(def, state, ctx)` (Dart `WorkflowEngine.available`) :
  `{ ok: true, transitions: [{ code, to, allowed, reason?, expr_error? }] }` — toutes les transitions dont `from`
  contient `state`, dans l'ordre de déclaration, **bloquées comprises** (`allowed: false`, `reason` `guard_failed` ou
  `guard_error` + `expr_error`) pour qu'un écran les montre avec leur motif ; un état final rend `[]`.
  Erreurs : `{ ok: false, error }` avec `invalid_workflow` (structure en erreur, §7.4), puis `unknown_state` (état non
  texte ou absent de `states`).
- `validateTransition(def, state, transition, ctx)` (Dart `WorkflowEngine.validate`) : transition demandée par son
  **code**. `{ ok: true, to, actions }` (copie des actions, `[]` sans actions) ou la première erreur dans l'ordre :
  `invalid_workflow`, `unknown_state`, `unknown_transition` (code non déclaré ou non texte), `not_from_state` (la
  transition ne part pas de cet état, état final compris), `guard_failed`, `guard_error` (+ `expr_error`).
- Aucune date, aucun identifiant, aucun effet : l'appelant enregistre le nouvel état, l'historique (`status_history`)
  et la version de pack utilisée (`param_version`, RG-PAR-03).
- Serveur autorité : une transition anticipée hors ligne par le mobile est **revalidée** par le serveur à la
  synchronisation avec le workflow résolu du serveur ; en cas de refus, l'état serveur l'emporte (conflit signalé à
  l'utilisateur par l'écran consommateur, hors de ce contrat).

### 7.6 Résolution par niveau et contrôles du studio
- **Niveaux** : `global` et `org` (dossier `12` §3). Un workflow d'un autre niveau est accepté avec un
  **avertissement** tant que le PO n'a pas tranché la partie produit de Q-PAR-WF-01 (`filiere.canin` 1.0.0 et 1.1.0
  portent `boarding_admission`). Si le PO maintient global/org seulement, l'avertissement devient une **erreur** pour
  tout workflow nouveau ou modifié hors de ces niveaux (la forme antérieure tolérée reste un avertissement).
- **Résolution** : la résolution générique (§1), clé `workflow:<code>`, sans règle propre. Le workflow résolu est ce
  qu'exécutent les deux moteurs. Le niveau qui définit le workflow déclare ses politiques ; recommandé : `states`,
  `initial`, `final` en `verrouillee`, `transitions` en `ajout_seulement` (une organisation ajoute des transitions et
  remplace, par code, les propriétés non verrouillées d'une transition : actions, garde si non verrouillée), et
  `transitions.from`, `transitions.to`, `transitions.guard` en `verrouillee` pour protéger les transitions existantes
  (insuffisant seul pour une règle sanitaire : voir la limite ci-dessous). **Sans
  politique, une organisation remplace toute la liste `transitions`** (`libre`) : le studio le révèle par les
  avertissements de graphe ci-dessous. Une organisation peut aussi définir son propre workflow (code absent du global).
  **Limite de `ajout_seulement` (contre-signature)** : verrouiller `transitions.guard` protège la garde des transitions
  **existantes**, pas l'état d'arrivée : une organisation peut ajouter une transition parallèle sans garde vers le même
  état (ex. `demande` → `admis` sans contrôle rage). Pour une règle sanitaire ou réglementaire qui ne doit pas être
  contournée (RG-DRE-02), le niveau qui définit le workflow déclare `transitions` en `verrouillee` ; `ajout_seulement`
  est réservé aux workflows où ajouter un chemin est acceptable.
- **Exécution** : un workflow résolu invalide (ex. transition ajoutée vers un état inconnu) n'est jamais exécuté
  partiellement : `invalid_workflow` sur toute demande, des deux côtés.
- **Studio** (`workflowIssues`, `apps/api/src/studio/pack-validation.ts`, appelé par `validatePack` et la validation
  des brouillons ; ses erreurs bloquent la soumission et la publication) :
  - erreurs : celles du moteur (§7.4) sur chaque objet `workflow` du pack (chemins `objects[i]...`, messages en
    français) ; gardes qui ne s'analysent pas ou appellent une fonction inconnue ; `entity` non snake_case ; erreurs
    du **workflow résolu** dans chaque pile contrôlée (chemins `workflow:<code>...`, « après résolution ») quand
    l'objet du pack est valide ou est une surcharge partielle d'un niveau supérieur (contrôlée une fois résolue) ;
  - erreur : `guard` à la racine du workflow (ignorée par le moteur : une garde est portée par une transition) ; `entity`
    qui n'est pas une chaîne snake_case ;
  - avertissements : niveau hors `global`/`org` ; propriété racine inconnue ; état inaccessible depuis l'état initial ;
    état accessible sans aucun chemin vers un état final (impasse ou cycle sans sortie ; gardes ignorées). Le dossier
    n'interdit pas ces formes : simple avertissement ; **garde contournée par une surcharge** (limite de
    `ajout_seulement` ci-dessus), à deux niveaux. Le cas général est combinatoire : aucune règle ne couvre toute
    combinaison de gardes ; la seule garantie est `transitions: verrouillee`.
    1. **Avertissements précis** (graphes du niveau supérieur et du workflow **résolu**, gardes comparées au texte près) :
       - une garde `g` est **obligatoire de `f` vers `T`** au niveau supérieur si `T` est atteignable depuis `f`, mais
         plus quand on retire les transitions gardées par `g` ; pour chaque garde `g` et chaque couple (`f`, `T`) où
         elle est obligatoire, avertissement si le workflow résolu, privé des transitions gardées par `g`, atteint encore
         `T` depuis `f` (le message cite `g`, `f` et `T`) ;
       - **ensemble de gardes** : si tout chemin du niveau supérieur de `f` vers `T` franchit une garde, sans qu'aucune
         ne soit obligatoire seule, avertissement quand le workflow résolu atteint `T` depuis `f` **sans aucune des
         gardes des chemins de `f` vers `T` du niveau supérieur** (`G(f, T)` : gardes des transitions du niveau supérieur
         situées sur un chemin de `f` vers `T`) ;
       - **cible nouvelle depuis `f`** : `T` non atteignable depuis `f` au niveau supérieur, mais atteinte par des
         transitions gardées depuis d'autres états : avertissement si le workflow résolu atteint `T` depuis `f` sans ces
         gardes.
    2. **Avertissement générique**, pour un workflow dont au moins une transition est gardée au niveau supérieur, alors
       que `transitions` n'y est pas `verrouillee` : un message par **paire d'états nouvelle ou affaiblie** du workflow
       résolu (voir l'élagage ci-dessous) dont la cible n'était **pas déjà atteignable sans garde** depuis la source au
       niveau supérieur (une boucle, une sortie déjà libre ne sont pas signalées : revue N8), sauf si un message précis
       **affiché** depuis la même source **nomme sa cible** (revue N9 puis N12). Le message nomme la paire et les transitions nouvelles ou
       modifiées qui la portent (« surcharge d'un workflow gardé (s → t, transition x) : vérifiez qu'aucune garde n'est
       contournée ; seul transitions: verrouillee le garantit »). Sûr : un chemin de contournement porte au moins une
       paire nouvelle dont la cible n'était pas libre depuis la source (sinon chaque paire nouvelle se remplacerait par
       un chemin libre du niveau supérieur, d'où un chemin du niveau supérieur sans la garde). Ainsi tout contournement
       produit au moins un avertissement, y compris une garde affaiblie dans une conjonction (revue N6).
    3. **Plafond** (revue N10, N13) : au plus 20 messages de contournement par workflow, puis un message « contournements :
       et N autres avertissements non détaillés pour ce workflow ; paires non détaillées : … ». On garde le plus long
       préfixe de messages précis tel que chaque paire qu'il laisse non couverte garde son message générique dans le
       plafond (places réservées aux génériques) ; si aucun arrangement ne le permet, la moitié des places va aux messages
       précis, et le résumé regroupe les paires coupées par état cible.
       Garantie : **chaque paire à risque est nommée dans un message, ou sa cible figure dans le résumé, ou elle est
       comptée dans « et N autres cibles » ; le résumé est borné ; le message d'interruption et les génériques
       restent** (revue N14). Un message précis ne couvre que les cibles qu'il affiche (les 10 premières) : une paire
       dont la cible est au-delà garde son générique. Le résumé prend la forme « vers T depuis k états (s1, s2, …) » :
       - au plus 10 noms par groupe, puis « … (+N) » ;
       - au plus 50 groupes et 8 000 caractères, puis « … et N autres cibles ».

       Toutes les listes des messages de contournement sont bornées de la même façon :
       - noms d'état et codes affichés coupés à 64 caractères ;
       - textes de garde coupés à 120 caractères, listés « a », « b », … (+N) ;
       - au plus 10 noms par liste.

       Le rapport de contournement d'une validation, stocké dans `ParamTestRun.report`, reste ainsi sous 32 Ko dans le
       pire cas (mesuré à 14 Ko au plus). La sonde sum.ts passe de 487 Ko à 12,7 Ko.
       *[Contresigné par l'architecte le 2026-12-01 (revue N14) : un message précis ne couvre que les cibles qu'il
       affiche, vérifié par le test à 16 cibles.]*
    4. **Budget** (revue N11) : l'analyse précise dispose d'un budget d'opérations unique, qui compte toutes les boucles
       coûteuses : parcours et points fixes (mots des ensembles de bits compris), boucle de la garde unique, unions des
       `G(f, T)` et construction des clés de cache. En production, il vaut 15 millions d'unités, calibré à environ
       150 ms sur le poste de dev. La demande citait 5 millions, mais dans l'unité de l'ancien compteur, qui ne comptait
       que les paires visitées. L'analyse précise s'arrête au-delà du budget, ou dès qu'il y a plus de 2 000 paires
       nouvelles ou affaiblies. Rien de partiel n'est gardé : un message « analyse interrompue : workflow trop complexe »
       est émis, puis le générique pour chaque paire nouvelle ou affaiblie non libre, sans l'exception de couverture.
    *[Points 2 à 4 contresignés par l'architecte le 2026-12-01 (revue N11, N12, N13). Le budget de 15 millions est
    accepté : l'unité compte désormais les mots des ensembles de bits, environ 150 ms, chaque validation mesurée sous
    108 ms. Le repli est sûr à lui seul par l'argument du point 2 (N8), sans exception de couverture. Écart N13 accepté.
    Garantie mise à jour après N14 et contresignée : chaque paire à risque est nommée dans un message, ou sa cible figure
    dans le résumé, ou elle est comptée dans « et N autres cibles » ; le résumé est borné ; le message d'interruption et
    les génériques restent.]*
    Calcul (aucun blocage de la boucle d'événements) : graphes sur les **paires d'états** (transitions parallèles
    regroupées, P ≤ V² paires) avec identifiants entiers et gardes en ensembles de bits (W = ⌈G / 32⌉ mots).
    Élagage sûr : seules les paires du workflow résolu **nouvelles ou affaiblies** (absentes au-dessus, ou portant une
    transition sans garde ou une garde que la paire du dessus n'a pas) peuvent ouvrir un contournement ; seuls les états
    de départ qui en atteignent une, et les cibles atteignables depuis l'une d'elles, sont examinés. La règle de la garde
    obligatoire n'est évaluée qu'aux **sources** de ces paires, sur les chemins qui commencent par l'une d'elles : un
    contournement depuis un autre état `f` a une première paire nouvelle (`s`, `t1`) sur son chemin, atteinte sans `g`
    au-dessus, donc `g` est aussi obligatoire de `s` vers `T` (si `T` est atteignable depuis `s` au-dessus) et il est
    signalé depuis `s` ; sinon les deux autres règles ou l'avertissement générique le signalent. Coût : un point fixe
    « gardes obligatoires » par source, O(passes × P × W), des parcours O(V + P) depuis chaque `t1` sans `g`, en cache
    et partagés entre départs ; pour les deux autres règles, par état de départ, O(V² × W) pour les `G(f, T)` (en cache
    par ensemble atteignable) et un parcours par ensemble de gardes distinct (en cache). Le résultat est mémorisé pour
    les piles de pays successives d'une même validation. Contrôle en CI : le **compteur du budget**, déterministe.
    Pour chaque pire cas (100 états, 200 transitions au plus, gardes distinctes, `from` denses, cas des sondes perf4 et
    n7), le test vérifie que le compteur reste sous le budget de production et que le mode est celui attendu (précis ou
    repli) ; test « worst cases » de `pack-workflow-validation.spec.ts`. Mesure de temps en banc facultatif
    (`WORKFLOWS_BENCH=1`) sur le poste de dev partagé : chaque validation tient en 108 ms au plus, repli compris. Avant
    le budget, le pire cas prenait 3,8 s (sonde n7 : 99 + 100 transitions à `from` denses).
    *[Mesure contresignée le 2026-12-01 (revue N11). La suite « budget de production » de requests.md est faite.]*
    Ces avertissements ne sont qu'une **aide** : seul `transitions: verrouillee` au niveau qui définit le workflow
    garantit qu'une garde ne peut pas être contournée.
    Précision de l'architecte (mise à jour après N9 et N12) : l'avertissement générique n'est plus un repli par
    workflow mais un message **par paire** non couverte (point 2). Une paire est couverte seulement si un message précis
    affiché nomme sa cible depuis sa source.
    *[Contre-signé par l'architecte le 2026-12-01 après la contre-revue v8-workflows (N1, N6, règle de la garde
    obligatoire, G(f, T), calcul) : argument d'élagage vérifié (contournement depuis un état qui n'est pas une source
    signalé), cas facture signalé, pire cas à 93 ms de CPU.]*
  - robustesse : la validation ne lève jamais sur un brouillon mal formé (objet non objet, résolution impossible) ;
    les tests et simulations du studio portent sur les objets lisibles (`resolvableDoc`), les autres sont signalés ;
  - **forme antérieure** : un objet `workflow` strictement identique (égalité profonde) à l'objet de même code de la
    **version servie du même pack** garde ses erreurs en avertissements préfixés « forme antérieure tolérée » (versions
    publiées immuables, ADR-007) ; tout workflow nouveau ou modifié doit être conforme.
- **Suite (hors de ce contrat)** : écrans S01-S07 du studio (édition des workflows), endpoints métier qui consomment le
  moteur (pension EF-DRE-04, campagnes, demandes de service), conversion de `boarding_admission` dans une future
  version de `filiere.canin` ou son déplacement au niveau global (Q-PAR-WF-01).

## 8. Statut des droits, décision par ferme et fenêtre d'essai (ADR-018, D-11)

Source de la règle : `docs/adr/ADR-018-inscription-libre-service-essai-lecture-seule.md`, annexes A, B et C (font foi).
Vecteurs : `vectors/entitlements.json` version 2. Code : `apps/api/src/params/engine/entitlements.ts` (TS) et
`apps/mobile/lib/core/params/entitlement_engine.dart` (Dart). Aucun code de formule, de pays ni d'espèce dans le moteur :
la formule de référence, la durée, les quotas, la fenêtre de rejeu, la grâce et les actions permises en lecture seule
viennent des objets de pack `plan`, `trial` et `entitlement_policy`.

| Fonction | Annexe | TS | Dart | Groupe de vecteurs |
|---|---|---|---|---|
| `entitlementState({ now, grants })` | A | oui | oui | `state` (29 cas) |
| `writeDecisions({ now, grants, account, farms, targets, allowed_actions })` | C | oui | oui | `per_farm` (10 cas) |
| `trialWindow({ started_at, duration_days, timezone })` | B | oui | **non** | `trial_window` (12 cas, serveur seulement) |

`trial_window` est un écart assumé à RG-PAR-02 (le Dart n'a pas de base de fuseaux IANA, Q-PAR-SPEC-04) : le téléphone
reçoit `expires_at` et `last_day` calculés par le serveur dans le jeton.

### 8.1 Lecture des entrées (TS et Dart, même grammaire)
- **Instant** : ISO 8601 strict **avec décalage** (`Z` ou `±HH:MM`), secondes et fraction facultatives, fraction tronquée à
  la milliseconde, années 0001 à 9999 après décalage. Illisible (pas une chaîne, sans décalage, date ou heure impossible,
  `T` minuscule, espace) = **invalide**. Jamais `Date.parse` ni `DateTime.parse` (tolérants, et différents entre eux).
  Exporté : `parseInstant` (TS et Dart).
- **Sortie** : instants UTC à la milliseconde (`2026-12-20T23:00:00.000Z`).
- **`now`** : instant lisible (chaîne, `Date` ou `DateTime`) ; illisible = erreur de l'appelant (`RangeError` en TS,
  `ArgumentError` en Dart), jamais un statut.
- **Droit malformé** : `kind` autre que `essai` ou `paye`, `rank` non entier (1 et 1.0 se valent), `plan` qui n'est pas
  une chaîne : **ignoré** (jamais un droit) ; les indices des autres droits sont gardés. Sans aucun droit lisible : A5.
- **Indice hors réserve** (négatif, trop grand, non entier) dans `account` ou `farms[].grants` : ignoré.
- **Cibles et fermes** (lues du jeton ou de la file, même règle TS et Dart) : `farm_id` qui n'est pas une chaîne = nul
  (sans ferme) ; `owned` vrai seulement s'il vaut exactement `true` ; `action` qui n'est pas une chaîne = `''` (jamais
  convertie) ; une entrée de `farms` dont le `farm_id` n'est pas une chaîne est **ignorée** ; `farms[].grants` qui n'est
  pas un tableau = aucun droit. Hors vecteurs, proposé à l'architecte (Q-ESSAI-MP-01).

### 8.2 Statut (annexe A) et décision par cible (annexe C)
Intervalles semi-ouverts `[début, fin)`. A1 essai : vivant si `state = en_cours`, fin lisible et `now < expires_at`,
jamais de grâce. A2 payé : un instant illisible donne terminé, fin inconnue ; `state ≠ en_cours` : terminé ;
`expires_at` nul ou futur : `actif` ; sinon `now < grace_until` : `grace` ; fin des droits = `grace_until ?? expires_at`.
A3 parmi les vivants : rang le plus haut, puis payé avant essai, puis actif avant grâce, puis fin la plus tardive (nulle =
sans fin), puis premier indice. A4 aucun vivant : `lecture_seule`, droit de fin connue la plus tardive (inconnue après,
puis rang, puis indice), `read_only_since` = cette fin si elle est passée ou égale à `now`, motif `essai_termine` ou
`abonnement_termine`. A5 aucun droit : motif `aucun_droit`.

C1 ferme présente dans le jeton : A sur ses droits (scope `ferme`). C2 ferme absente : possédée par le compte, droits du
compte (scope `compte`) ; sinon scope `serveur` (statut inconnu, permis localement, le serveur peut retenir : `held` ou
403). C3 sans ferme : droits du compte. C4 permis si pas en lecture seule ou si l'action est dans `allowed_actions`.
La sortie porte aussi `state` (statut complet du scope, `grant` = indice dans la réserve ; nul pour `serveur`). Chaque
droit de la réserve est évalué une fois par appel, chaque ferme et le compte une fois.

### 8.3 Fenêtre d'essai (annexe B, serveur)
B1 `last_day` = date locale du début + `duration_days` ; `expires_at` = premier instant dont la date locale est le
lendemain (00:00 local). B2 un changement d'heure déplace le jour visé. B3 minuit inexistant : premier instant local
suivant (dichotomie à la seconde, tout décalage étant dans ±16 h). B4 durée hors 1-30 ou non entière :
`invalid_duration` ; fuseau refusé par `isTimeZone` (forme IANA ET connu d'Intl, §6) : `invalid_timezone`. Début
illisible, ou fin (`expires_at`) après 9999-12-31 UTC (illisible par `parseInstant`) : `invalid_start` (hors vecteurs,
proposé à l'architecte : Q-ESSAI-MP-01).

### 8.4 Budget mesuré
Jeton aux limites du contrat `inscription-essai` 0.2.1 (50 droits, 20 indices de compte, 500 fermes de 3 indices) et
10 000 cibles en un appel (10 000 décisions). Mesures du 2026-12-05 sur poste de développement x64 : Dart JIT
(`flutter test`) 2,2 ms à chaud, 12,5 ms au premier appel ; Dart AOT (`dart compile exe`) 2,2 à 2,9 ms à chaud, 5,9 à
6,4 ms au premier appel ; une décision sur ce jeton complet : 0,17 ms. **Non mesuré sur un Android d'entrée de gamme**
(aucun appareil branché) : avec un facteur prudent de 4 à 8 entre un poste x64 et un Cortex-A53, 10 000 décisions
resteraient vers 10 ms à chaud, au-delà au premier appel. L'usage réel est une décision par écriture ou par ferme
affichée. À mesurer sur l'appareil de référence du pilote (MS-01 ou QA).

### 8.5 Objets de pack `trial` et `entitlement_policy`, marque `retired`
- Schémas : `docs/contracts/schemas/pack-objet-essai.schema.json` et `pack-objet-politique-droits.schema.json`
  (draft 2020-12 ; packs du dépôt validés par `packages/params/tests/packs-schema.test.mjs`).
- Règles du studio et de l'import des sources (`pack-validation.ts`, `entitlementObjectIssues`) : **niveaux global et pays
  seulement** (un pack `filiere` ou `org` qui en déclare un est refusé ; un réglage de ferme est fermé par défaut,
  ADR-015). Le pack global ne pose **aucune politique `override`** sur ces objets : une politique `verrouillee`
  bloquerait aussi le pays. Forme contrôlée sur l'objet **résolu** (une surcharge pays peut être partielle). Un seul
  `trial` et un seul `entitlement_policy` par pile résolue ; formule de référence présente et **non retirée** ; chaque
  quota d'essai existe dans la formule et ne la dépasse pas ; `exclude_features` inclus dans les fonctions de la formule
  (`*` les admet toutes) ; `read_only_allowed_actions` dans la liste fermée du moteur (`READ_ONLY_ACTIONS` :
  `rappel_fait`) ; `retired` booléen.
- `plan.retired: true` : formule gardée pour l'historique (ADR-007), jamais proposée ni accordée
  (`ParamsService.offeredPlans`, `trial()` refuse une formule retirée). Publier ce changement compte comme un changement
  de `plan` pour le périmètre de recalcul (§2, ADR-007) : tous les protocoles servis sont recalculés une fois, en tâche
  de fond (Q-ESSAI-MP-02).
- `ParamsService.trial(r)` : `{ code, plan, duration_days, quota_period, features, quotas, notices_days_before_end,
  label_key }` où `features` = fonctions de la formule moins `exclude_features` et `quotas` = quotas de la formule
  remplacés par ceux de l'essai (comptés sur toute la durée de l'essai) ; `null` sans essai, formule inconnue ou retirée,
  durée hors 1-30, ou plusieurs essais (journal `error`). `ParamsService.entitlementPolicy(r)` : `{ code,
  sync_drain_hours, read_only_allowed_actions, grace_days }`, valeur absente ou invalide = 0, action inconnue retirée,
  `null` sans politique.
- Gabarits de `global.core` 1.2.0 (`message_template`, fr et en ; les e-mails portent `subject`, lu par
  `ParamsService.emailTemplate`) : `signup_code_email` (e-mail, `{{code}}`, `{{minutes}}`), `signup_code_sms` (SMS,
  `{{code}}`, `{{minutes}}`), `signup_existing_sms` (SMS, sans variable), `trial_notice` (app et e-mail,
  `{{last_day}}`), `read_only_notice` (app et e-mail, sans variable). SMS sans accent (GSM-7). Libellé `trial.label`
  (i18n, `{{duration_days}}`). Un pack pays peut les surcharger (même code, canal et langue).
- Gabarits de `global.core` 1.3.0 (MP-05, D-11 point 10, Q-D14-02, `purge-decouverte.criteria.json` 1.3.0) :
  `purge_notice_email` (e-mail avec `subject`, fr et en) et `purge_notice_sms` (SMS, fr et en), variables `{{date}}`
  (date du préavis, JJ/MM/AAAA pour le SMS) et `{{link}}` (URL fixe de l'espace de connexion, sans jeton, 40 caractères
  au plus) ; aucune donnée du compte. Avis de compte (T-01), pas un rappel. m4 : le SMS rendu tient en un segment
  (<= 160 caractères, alphabet GSM-7 sans accent), contrôlé par `packages/params/tests/packs-schema.test.mjs`. Seuls
  ces quatre objets s'ajoutent à 1.2.0 (publiée, fixture `packs-published/global.core@1.2.0.json`), avec la clé i18n
  `lecture_seule_canal` : rien à recalculer.
- Clé i18n `lecture_seule_canal` de `global.core` 1.3.0 (BE-05, fr et en) : texte court qui clôt une écriture refusée en
  lecture seule sur un canal entrant (réponse SMS préfixée « RecallFarm: », fin de session USSD), lu par
  `InboundService.readOnlyText` (`label`, français par défaut) ; français identique au repli du code
  (`READ_ONLY_INBOUND_DEFAULT`), un segment GSM-7 (`à` est dans l'alphabet de base GSM 03.38).
- Gabarit de `global.core` 1.4.0 (MP-06, SEC-05 C24) : `auth_password_changed` canal `sms` (fr, en), textes exacts de
  `auth-mot-de-passe` 0.4.0 `x-sms.auth_password_changed`, sans variable ni lien ni donnée du compte, un segment GSM-7 ;
  lu par `ParamsService.template` (repli français) au reset d'un compte `hors_site`. Seuls ces deux objets s'ajoutent
  à 1.3.0 (fixture `packs-published/global.core@1.3.0.json`) : rien à recalculer.

Contre-signature de l'architecte : à demander (requests.md, MP-04).

## 9. Parcours d'elevage (`parcours`, D-17 P-1 a P-12, ADR-023, TS et Dart)

Implementations a ecrire : `apps/api/src/params/engine/parcours.ts` et `apps/mobile/lib/core/params/parcours_engine.dart`,
fonctions **pures** (sans espece, sans pays, sans E/S, sans horloge : « aujourd'hui » est une entree). Vecteurs :
`vectors/parcours.json` (version 1 ; groupes `structure`, `phase`, `adjustments`, `generation`, `reminders`, `report`,
`budget`, `targets`, `alerts`, `resolution`, `degree_days`, `withdrawal`, `anchor`, `health` ; regles de lecture dans son
champ `note`). **Corpus croise** (revue des moteurs (c)) : `vectors/parcours-corpus.json`, 600 cas pseudo-aleatoires
deterministes et un cas fixe a rangs egaux sur les 17 fonctions (dont `previewStartDate` ; couverture P-14 verifiee) (generateur `tests/contract/parcours/tools/make-corpus.mjs`, mulberry32, graine fixe,
sorties de l'oracle) ; le TS et le Dart le rejouent tel quel (`{ "$doc": i }` = copie de `docs[i]`), sans lancer node. Oracle de reference de l'architecte : `tests/contract/parcours/lib/parcours-oracle.mjs` (il fait foi en
cas de doute sur ce texte ; tout ecart entre les deux est un defaut a signaler). Schema de saisie :
`schemas/parcours.schema.json` ; politique de suivi : `docs/contracts/schemas/pack-objet-suivi-taches.schema.json`.
Exemple non servi : `examples/parcours.poulet_chair_45j.json`.

### 9.1 Conventions
- Dates metier `YYYY-MM-DD` (grammaire stricte d'EXPRESSIONS.md, partie date) dans le fuseau du pays (§6) ; calcul en
  jours UTC entiers ; jamais `Date.parse` ni `DateTime.parse`. Instants `YYYY-MM-DDTHH:MM:SS[.fff]Z` (UTC seulement),
  compares apres normalisation a la milliseconde.
- Jour du parcours `d` : entier de `-lead_days` a `duration_days - 1` ; jour 0 = entree du sujet. Inscription
  (`enrollment`) : `{ start_date, start_day }` (`start_day` defaut 0, de `-lead_days` a `duration_days - 1`) ; date du
  jour 0 `day0 = start_date - start_day`.
- « Valide » = `parcoursErrors(doc)` vide ; toute fonction qui recoit un document invalide rend `invalid_parcours`.
- Arrondi « demi vers le haut » d'un rationnel positif `n/d` en entiers exacts (`q = n div d`, `r = n - q*d`, `+1` si
  `2r >= d`) ; pour un negatif, signe applique au resultat de la valeur absolue (demi loin de zero).
- Un `decimal` a au plus 3 decimales (`|v*1000 - round(v*1000)| < 1e-6`) ; un pourcentage de pertes au plus 2.

### 9.2 `parcoursErrors(doc)` -> `[{ path, code }]`
Ordre de controle : `not_object` (seul) ; `duration_invalid` ; `lead_days_invalid` ; phases (`phases_invalid` : pas une
liste, vide ou plus de 60 ; puis par phase `phase_invalid`, `phase_code_invalid`, `phase_duplicate`, `phase_bounds`,
`phase_gap` (la premiere commence a `-lead_days`, chaque suivante au lendemain de la precedente)) puis `phase_end` (la
derniere finit a `duration_days - 1`) ; taches (`tasks_invalid` au-dela de 1 000 ; `task_invalid`, `task_code_invalid`,
`task_code_reserved` (prefixe `f_` reserve a la ferme), `task_duplicate` (codes uniques entre taches ET etapes
sanitaires), `task_phase_unknown`, `task_schedule` (exactement un de `day`, `day_param`, `every_days` ; `from_day` et
`to_day` seulement en recurrence), `task_day_invalid`, `task_day_outside_phase`, `task_day_param_invalid` (parametre
`integer` valide dont `[min + day_param_offset, max + day_param_offset]` tient dans le parcours, et dans la phase sinon
`task_day_outside_phase` ; `day_param_offset` entier, defaut 0, seulement avec `day_param`, sinon `task_schedule`),
`task_every_invalid` (1..365), `task_range_invalid`, `task_window_invalid`, `task_late_limit_invalid`,
`task_window_adjust_forbidden` (tache critique ou sanitaire), `task_window_adjust_invalid` (fenetre par defaut hors des
bornes ajustables)) ; etapes sanitaires (`health_steps_invalid` au-dela de 200 ; `step_invalid`, `step_code_invalid`,
`step_duplicate`, `step_disease_invalid`, `step_offset_invalid` (ni `offset_days` entier du parcours ni `day_param`, ou
`day_param_offset` sans `day_param`), `step_day_param_invalid` (`day_param` avec `offset_days`, parametre non `integer`, ou
valeur admise + ecart hors du parcours), `step_window_invalid`) ; parametres (`params_invalid`
au-dela de 50 ; `param_invalid`, `param_code_invalid`, `param_duplicate`, `param_type_invalid`, `param_bounds`,
`param_values`, `param_money`, `param_adjustable_invalid`, `param_sanitary_adjustable`) ; indicateurs (`kpi_invalid`,
`kpi_code_invalid`, `kpi_duplicate`, `kpi_ref_invalid`, `kpi_direction_invalid`, `kpi_target_invalid`,
`kpi_curve_invalid` (au moins 2 points, jours strictement croissants), `kpi_tolerance_invalid`) ; alertes
(`alert_invalid`, `alert_code_invalid`, `alert_duplicate`, `alert_kpi_unknown` (code d'un indicateur valide du
parcours), `alert_op_invalid`, `alert_threshold_invalid` (exactement un de `threshold`, `threshold_curve`),
`alert_severity_invalid`, `alert_phase_unknown`) ; budget (`budget_loss_param_invalid` (parametre `decimal`),
`line_invalid`, `line_code_invalid`, `line_duplicate`, `line_kind_invalid`, `line_basis_invalid`, `line_loss_missing`
(base `sujet_final` sans parametre de pertes valide), `line_quantity_invalid`, `line_price_invalid` (parametre
`money`)) ; jalons (`milestone_invalid`, `milestone_day_invalid` (jours strictement croissants),
`milestone_shift_invalid`) ; `anchor_invalid` ; `start_adjust_invalid` (`max_days_before` 0..30, `max_days_after` 0..90,
D-17 P-12). Un element dont le code est invalide n'est pas examine plus loin. Les references a la pile (maladies,
intrants, objets `kpi`, especes, sources) sont des controles du studio (§9.14), pas du moteur.

### 9.3 `resolveParcours(global, overlay)` -> `{ doc, stamp, rejected, base_incompatible }`
- Sans surcharge : `doc` = global, `stamp` = `<level>:<code>@<version>`.
- `overlay.base.code` different, ou `overlay.base.version_range` (`^`, `~`, `=` ou nu, semantique npm sur
  MAJOR.MINOR.PATCH stricts) non satisfaite par la version globale : `base_incompatible: true`, `doc` = global (la
  surcharge n'est plus servie, le studio le signale).
- Sinon : resolution generique §1 au niveau `org` (politiques `override` declarees par le global ; niveau org `libre`
  par defaut ; listes a `code` en `ajout_seulement` champ par champ ; `kind`, `code`, `version`, `level`, `base`,
  `override`, `param_locks`, `derived_from` jamais fusionnes ; `i18n` fusionne cle par cle). Rejets
  `{ property, reason }` (`<prop>` ou `<liste>.<code>.<champ>`).
- Puis **resserrement seulement**, quelles que soient les politiques declarees (SEC-PARC-26, 36 ; revue v2 B1), sur les
  valeurs **effectives** : une etape sanitaire est critique sauf `critical: false` ; une tache ou un element de
  `biosecurity` l'est seulement avec `critical: true`. Pour chaque element du global :
  - etape sanitaire, tache ou element critique ou `sanitary` : retire par la surcharge -> restaure (rejet
    `<liste>.<code>`) ; criticite effective vraie qui deviendrait fausse, `sanitary` vrai qui deviendrait faux -> valeur
    du global restauree ; fenetre plus large (avant ou apres) ou `late_limit_days` plus grand ou absent -> valeur du
    global restauree ;
  - parametre : `sanitary` vrai -> faux, `adjustable` faux -> vrai, `type` change, `min` qui baisse, `max` qui monte,
    `values` qui s'elargit -> valeur du global restauree ; parametre `sanitary` ou fige retire -> restaure ; defaut
    ramene dans les bornes (ou au defaut du global pour un `choice`). Les bornes `by_currency` d'un prix ne sont pas
    controlees ici (aucun enjeu sanitaire ; le studio avertit).
  - **aucun desserrement temporel** d'un element protege conserve (revue du moteur S6) : `disease` ne change jamais ;
    `every_days` ne s'allonge jamais ; `day`, `day_param`, `offset_days`, `from_day`, `to_day` ne changent que sous une
    politique `bornee` explicite du global (`<liste>.<champ>`, sinon `<champ>`), deja appliquee par §1 ; sous `libre` ou
    sans politique, valeur du global restauree.
  Chaque restauration donne `{ property: <liste>.<code>[.<champ>], reason: desserrement }`, dans l'ordre : `tasks`,
  `health_steps`, `biosecurity`, puis `params`, chacun dans l'ordre du global. Une liste sans politique est remplacee en
  entier par la surcharge (§1, etape 6) : les elements non proteges absents disparaissent, les proteges reviennent.
- Puis **verrous de la Structure** (`param_locks`, SEC-PARC-41), dans l'ordre, chacun entier ou rien : parametre inconnu
  -> `inconnu` ; `min` qui baisse, `max` qui monte, `value` hors des bornes (ou hors `values`), `adjustable` autre que
  `false`, borne sur un `money` ou un `choice` -> `desserrement`. Accepte : bornes resserrees, `value` devient le defaut et
  fige le parametre, defaut ramene dans les nouvelles bornes, `locked_by_org: true`.
- `stamp` = `global:<code>@<v>+org:<code>@<v>`, enregistre sur l'inscription du lot (RG-PAR-03).

### 9.4 `applyFarmAdjustments(doc, ctx, journal)` -> etat ajuste
`ctx` : `{ currency, start_date (date choisie a l'ouverture), start_day?, first_realisation_at?, utc_offset_minutes?,
max_personal_tasks? (defaut 20, politique de suivi), received_at?, max_backdate_days? (defaut 7) }`.
- **Instant d'effet** d'une entree (revue du moteur A6) = `max(at, received_at)`, ou `received_at` est l'instant de reception
  serveur de l'entree (colonne `received_at` de `parcours_adjustments`, rejouee avec l'entree), sinon `ctx.received_at`
  (entree jugee a la reception), sinon `at` seul (mobile hors ligne). Une entree dont la date metier de `at` precede de
  plus de `max_backdate_days` celle de sa reception est refusee `antidate` (`start_date`, `task_window`, et un `revert` de
  ces types). La **date d'effet** est la date metier de l'instant d'effet : c'est elle qui juge le figement (`fige`) et la
  fermeture des fenetres (un ajustement antidate ne rouvre rien).
- `first_realisation_at` = `firstRealisationAt(entries)` : plus petit `min(at, received_at)` (normalise a la milliseconde ;
  `received_at` = reception serveur de l'entree, absent hors ligne ; une realisation datee dans le futur par le client ne
  retarde donc pas le figement) des entrees `fait`
  de **toutes** les lignes `parcours_task_logs` du lot (orphelines comprises) dont `id`, `at` et `done_date` sont
  lisibles ; `null` sinon. Calcule par l'appelant, hors ligne comme au serveur (revue v2 point 7, vecteurs
  `first_realisation`).
- Date metier d'une action : `businessDate(at, utc_offset_minutes)` = date de `at + decalage` (decalage fixe du pays a
  cette date, fourni par l'appelant : le Dart n'a pas de base IANA, Q-PAR-SPEC-04 ; Africa/Douala = 60 ; vecteurs
  `business_date`). `at` hors de la forme UTC `...Z` : illisible.

Journal : liste ordonnee d'entrees `{ id, type, ..., at }` (table `parcours_adjustments`, ajout seul), rejouee dans l'ordre
recu. **Ordre canonique** (Q-PARC-MS01-02, architecte 2026-12-10) : serveur et mobile passent TOUJOURS le journal au moteur
trie par `canonicalJournal` : instant `at` normalise a la milliseconde, puis `id` (ordre des unites de code), une entree
a `at` illisible apres toutes les autres dans son ordre d'origine (tri stable ecrit explicitement ; vecteurs
`journal_order`). Ni le serveur ni le mobile ne reecrivent `at` : forcer un `at` strictement croissant cote mobile est
permis mais inutile (le departage par `id` suffit) ; le serveur indexe `(enrollment_id, at, id)`. Le `seq` d'un evenement
(§9.6 regle 3) est le rang dans cet ordre canonique ;
chaque entree est acceptee ou refusee (raison) ; un refus ne change rien. Une entree sans `id` texte non vide est refusee
`id_invalide` (id rendu `#<index>`), **`revert` compris** (point 9). Un type commencant par `_` est reserve (`type_inconnu`).

**Retour arriere** (`revert`, `target`, `at`) : cible = entree **acceptee** anterieure, pas un `revert`, pas deja
retournee ; sinon `revert_invalide`. Le retour arriere applique l'**inverse** de sa cible (valeur d'avant la cible) **a sa
propre position et avec son propre `at`**, soumis aux memes refus que le type de la cible (B2 : une date de demarrage
figee ne se rouvre pas ; un retour sur une fenetre close ne la rouvre pas) ; s'il est refuse, la cible reste appliquee.
Inverses : `param` -> valeur precedente ; `start_date` -> date precedente ; `task_window` -> fenetre precedente ; `task_add`
-> retrait ; `task_remove` -> la tache revient a sa place (fenetre et rappel coupe compris) ; `reminder_off`/`on` ->
etat precedent ; `milestone` -> date precedente ou jalon efface. Le retour d'une tache personnelle retiree est soumis a
`doublon` puis `limite` (revue du moteur A5). La cible reste dans `accepted` (elle a ete appliquee).

| type | champs | refus (dans cet ordre) |
|---|---|---|
| `param` | `code`, `value` | `inconnu`, `verrouille_structure` ou `non_ajustable`, `type`, `devise`, `hors_bornes` |
| `start_date` | `date`, `at` | `non_ajustable` (sans `start_date_adjust`) ; `type` (`date` ou `at` illisible) ; `antidate` ; `fige` si l'instant d'effet `>= first_realisation_at` (D-17 P-12 ; **depuis D-17 P-14, plus jamais par la seule fermeture d'une fenetre**) ; `hors_bornes` (`date` hors de `[origine - max_days_before, origine + max_days_after]`) ; `jalon` (un jalon deja saisi sortirait de son `max_shift_days`, point 12) |
| `task_window` | `task`, `before_days`, `after_days`, `at` | `inconnu` ou `non_ajustable` (etape, critique, sanitaire, sans `window_adjust`), `type` (dont `at` illisible), `antidate`, `hors_bornes` (personnelle : 0..30). Accepte : evenement `{ date: date d'effet, window }` ajoute a `window_events[task]` |
| `task_add` | `task { code f_*, label 1..280, day ou every_days (+ from_day, to_day), window? (0..30), category? }` | `non_ajustable`, `type`, `doublon`, `limite`, `hors_bornes` |
| `task_remove` | `code` (tache personnelle) | `non_ajustable` (tache du parcours), `inconnu` |
| `reminder_off`, `reminder_on` | `task` | `inconnu` ou `non_ajustable` (critique, sans rappel, `farm_can_disable: false`) |
| `milestone` | `code`, `date`, `at` | `inconnu`, `type` (dont `at` illisible), `antidate`, `date_future` (date du jalon posterieure a la date d'effet de l'entree : revue du moteur J1), `hors_bornes` (ecart a la date prevue, `day0 + jour du jalon`, > `max_shift_days`). Accepte : evenement `{ date: date d'effet, code, value: date du jalon (null pour un retour qui l'efface), seq }` ajoute a `milestone_events` |
| `revert` | `target`, `at` | `id_invalide`, `revert_invalide`, puis les refus de l'inverse |
| autre | | `type_inconnu` |

**Date de demarrage = suite d'evenements dates (D-17 P-14, Q-PARC-21 decidee par le PO).** Une entree `start_date`
acceptee (ou l'inverse d'un `revert`) ajoute a `start_events` l'evenement `{ date: date d'effet, day0: date du jour 0 qui
en resulte, seq: rang dans le journal }` ; `start_origin` = date choisie a l'ouverture. Le deplacement ne s'applique qu'aux
occurrences dont la fenetre **effective** n'est pas close a sa date d'effet (§9.6 regle 3) : les occurrences deja closes
gardent echeance et fenetre d'origine (B3, aucune requalification, `start_frozen: true`) ; avancer la date peut fermer
d'un coup des fenetres encore ouvertes (elles deviennent `non_realisee`) : l'ecran l'annonce avant validation par
`previewStartDate` (§9.4 bis). Sortie : `start_date` = dernier jour 0 demande (affichage), `start_origin`,
`start_events`.

### 9.4 bis `previewStartDate(doc, ctx, journal, candidate)`
`candidate` = `{ date, at, received_at? }` (deplacement) ou `{ revert: <id d'une entree start_date>, at, received_at? }`
(retour arriere d'un deplacement, qui peut aussi fermer des fenetres ; refus `revert_invalide` annonce). Rend `{ ok, accepted, reason?, closing }` : refus que le journal donnerait a
cette entree (`accepted: false`, `reason`), sinon la liste des occurrences ouvertes a la date d'effet qui seraient
`non_realisee` apres le deplacement (`{ key, due_date_before, due_date_after, critical }`, ordre de la generation).
Aucun effet. Vecteurs `start_preview`.

Sortie : `{ ok, values (tous les parametres ; money = { amount_minor, currency } dans la devise de la ferme, `null` si le
parcours ne la prevoit pas), start_date, windows (derniere fenetre par tache, affichage), window_events, milestones,
personal_tasks, reminders_off, accepted (ids, ordre du journal), rejected [{ id, reason }], adjusted { params (valeur
differente du defaut, ordre du parcours), tasks (fenetre differente de celle du parcours, ou rappel coupe ; ordre ECRIT : ordre des taches du parcours, puis ordre des
taches personnelles, jamais l'ordre des cles d'un objet : revue du moteur A1), start_date
(differente de l'origine) } }`. Erreurs : `invalid_parcours`, `invalid_currency`, `invalid_date`. Le serveur rejoue le
journal **a la reception** avec le document en vigueur (verrous de Structure compris, Q-PARC-SEC-13) et la version suivie
par le lot (SEC-PARC-27) ; le mobile fait de meme hors ligne et ignore une valeur hors bornes deja presente en base
locale (SEC-PARC-28).

### 9.5 `phaseOn(doc, enrollment, date)`
`{ ok, day, day0_date, status: avant | en_cours | termine, phase, phase_index, day_in_phase, days_left_in_phase }` ;
`avant` si `date < start_date`, `termine` si `day >= duration_days`. Erreurs `invalid_parcours`, `invalid_date`,
`invalid_start_day`. Limite : les jalons (§9.6) ne deplacent pas la phase du jour.

### 9.6 `generateTasks(doc, enrollment, adj, entries, ctx)` -> occurrences (P-10)
`enrollment` : `{ start_date (effective : adj.start_date), start_day, closed_on? }` ; `adj` : sortie de §9.4 ; `entries` :
realisations `{ key, state: fait | annule | reporte, at, done_date?, new_date?, reason?, window_snapshot? { start, end,
due }, ... }` ; `ctx` : `{ today (date metier du pays), optional_statuses (politique de suivi), suspended?, utc_offset_minutes?
(defaut 0), max_backdate_days? (defaut 7), mandatory_diseases? }`. `mandatory_diseases` : maladies des protocoles
`vaccination_protocol` `mandatory: true` de la pile resolue applicables au sujet (espece, type de production), fournies
par l'appelant ; une etape du parcours d'une de ces maladies est **critique d'office** (D-17 P-12, revue v2 point 6).
1. Sources dans l'ordre : taches du parcours, etapes sanitaires (`kind: soin`), taches personnelles (`kind: perso`).
   Jours : `day` ; `day_param` -> valeur ajustee du parametre **+ `day_param_offset`** (MP-PARC-03 : une tache ou une
   etape critique suit un parametre ajustable, ex. controle du delai d'attente = jour de vente - 3) ; recurrence de `from_day` (defaut : debut de la phase,
   sinon `-lead_days`) a `to_day` (defaut : fin de la phase, sinon `duration_days - 1`) par pas de `every_days` ; etape :
   `offset_days`, ou `day_param` + `day_param_offset` comme une tache. **Cle stable** `<code>#<n>` (`n` = rang du jour dans cette liste, calcule avant tout filtre).
2. Jours `< start_day` non generes (entree en cours de parcours). Au-dela de 10 000 occurrences : `too_many_occurrences`.
3. Jalons : pour un jour `d`, decalage = date reelle du dernier jalon saisi dont le jour prevu est `<= d`, moins sa date
   prevue (`day0 + jour du jalon`) ; echeance = `day0 + d + decalage`. Fenetre : depart = `window` de la source, sinon
   `{0, 0}` ; jour 0 de depart = `start_origin - start_day` s'il y a des `start_events`, sinon `day0`. Puis les evenements
   de fenetre de la source (`adj.window_events[code]`), de date (`adj.start_events`) et de **jalon**
   (`adj.milestone_events`, revue du moteur J1 : un jalon ne deplace jamais une occurrence close), tries par date d'effet,
   puis `seq`, puis le type (date de demarrage, puis jalon, puis fenetre : departage d'un `adj` forge a rangs egaux),
   s'appliquent un a un **seulement si l'occurrence n'est pas close a leur date** (`echeance + after_days >= date`, avec
   le jour 0 et la fenetre en cours) ; a la premiere occurrence close, on s'arrete (B3 et D-17 P-14 : rien ne rouvre ni
   ne deplace une occurrence close ; `start_frozen: true` si un deplacement de date ne s'est pas applique). Le decalage
   des jalons se calcule avec le jour 0 et les jalons connus **de l'occurrence** (seuls les evenements de jalon qui lui ont ete
   appliques comptent ; une table `milestones` sans `milestone_events` est ignoree) ; fenetre = `[echeance - before_days, echeance + after_days]`. Phase = phase du jour `d` (jamais de la fenetre).
4. Tri par echeance puis par **rang de generation** (position dans l'ordre de l'etape 1), departage ecrit explicitement
   dans le comparateur : ne jamais compter sur un tri stable (`List.sort` du Dart ne l'est pas au-dela de 32 elements ;
   revue v2 B5, vecteur de 60 occurrences a echeances egales).
5. Entrees : toutes les entrees de toutes les lignes `parcours_task_logs` du lot, a plat (aucune n est jamais remplacee ni
   supprimee, contrat `x-task-log`, B4). `key` texte (`cle_invalide`) ; `id` texte non vide (`id_invalide`) ; `at` lisible (`horodatage_invalide`) ; cle inconnue -> `orphans` (jamais
   perdue) ; `fait` : `done_date` lisible (`date_invalide`), pas dans le futur (`date_future` : apres `today` ou apres la date
   metier de `at`), pas plus de `max_backdate_days` avant la date metier de `at` (`antidate`, point 11), pas avant
   `start_date` (`avant_demarrage`) ; `annule` et `reporte` : motif de la liste fermee (`motif_requis`) ; `annule` d'une critique ->
   `critique` ; `reporte` : statut actif (`statut_inactif`), `new_date` lisible (`date_invalide`) et dans
   `[date metier de at, day0 + duration_days - 1]` (`report_hors_bornes`, point 10), et pour une critique dans sa fenetre
   (`critique`) ; `retire` (retrait d'une realisation erronee,
   contre-relecture v2 point 6) : motif de la liste fermee (`motif_requis`), permis sur une critique ; toute entree `fait`
   de la cle anterieure au dernier `retire` valide est ecartee (`realisation_retiree: true` sur l'occurrence) ; ce n'est
   pas une annulation : l'occurrence redevient non faite et son statut est recalcule ; une realisation posterieure au
   retrait compte. `first_realisation_at` compte encore une realisation retiree (prudence : la date reste figee).
   Autre etat -> `etat_invalide`. Par cle, l'entree **valide** au plus grand `at` l'emporte ; a egalite de `at`,
   celle dont l'`id` est le plus grand (ordre des unites de code) : le resultat ne depend pas de l'ordre des lignes ni de
   la liste. Une entree invalide ne masque jamais une entree valide anterieure.
6. Statut (liste fermee) : `fait` -> fenetre = `window_snapshot` s'il est lisible (au serveur, `window_snapshot` est
   TOUJOURS celui que le serveur a recalcule a la reception et ecrit a la place de celui du client, contrat
   `TaskEntryDto.window_snapshot` ; un e2e verifie qu'une valeur forgee par le client est remplacee) (statut fige a la realisation,
   SEC-PARC-39), sinon fenetre courante ; `ecart_jours` = 0 dans la fenetre, negatif avant, positif apres ;
   `realisee_dans_les_delais` si 0, sinon `realisee_hors_delais`, puis `non_realisee` + `trop_tard: true` si
   `ecart_jours > late_limit_days` (taches ET etapes sanitaires, revue v2 point 2). `annule` -> `annulee` (+ `reason`). `reporte` -> echeance `new_date`, meme largeur de
   fenetre, `reportee: true`. Sinon, dans l'ordre : lot clos et fin de fenetre `>= closed_on` -> `sans_objet`
   (`lot_cloture`) ; version suspendue et soin dont la fenetre n'est pas ouverte -> `sans_objet` (`version_suspendue`) ;
   avant l'ouverture -> `a_venir` (`reportee` si reportee) ; dans la fenetre -> `en_cours` ; apres -> `non_realisee`, avec
   `rattrapable` = `today <= fin de fenetre + late_limit_days` (sans `late_limit_days` : `today <= day0 + duration_days - 1`)
   (D-17 P-13 : libelle ferme « En retard » si rattrapable, « Pas faite » sinon ; contrat `x-display`).
7. Occurrence : `{ key, code, n, kind, day, due_date, window_start, window_end, phase, critical (etape : vrai sauf
   `critical: false`), category (etape : `sante`), reminder (aucun | app | externe | protocole ; critique sans rappel
   declare : app ; jamais coupe pour une critique), ajuste, status, reason?, done_date?, ecart_jours?, trop_tard?,
   reportee?, rattrapable? }`. Sortie `{ ok, day0_date, occurrences, ignored_entries [{ index, reason }], orphans }`. Erreurs
   `invalid_parcours`, `invalid_date`, `invalid_start_day`, `too_many_occurrences`.

**`adj` n'est JAMAIS persiste ni accepte d'un client** (regle pour les appelants, contre-relecture des moteurs) : il est
toujours obtenu par rejeu du journal `parcours_adjustments` avec `applyFarmAdjustments` (serveur a la reception et a la
lecture ; mobile a partir de sa copie locale du journal). Un `adj` fourni par un client ou relu d'une base (sans
`start_origin`, sans evenements dates) rouvrirait des occurrences : la lecture defensive ci-dessous n'est qu'une
securite de dernier ressort, pas une maniere d'accepter un `adj` exterieur.

**Lecture defensive de `adj`** (revue des moteurs (a), choix du moteur TS valide par l'orchestrateur ; `adj` peut venir
d'une base locale modifiee, SEC-PARC-28) : forme invalide = valeur neutre, jamais d'exception ; `day_param` dont la
valeur n'est pas un entier dans `[min, max]` du parametre -> **defaut du parametre** ; tache personnelle dont le code
n'est pas `f_*`, dont `every_days` est hors `1..365` ou dont `from_day`/`to_day` ne sont pas entiers -> **aucune
occurrence** (il n'existe pas de valeur par defaut pour une tache personnelle ; jamais de boucle infinie) ; fenetre
invalide -> `{0, 0}` ; evenement de fenetre invalide -> ignore ; listes non tableaux -> vides.

Idempotence : memes entrees, meme sortie (aucun identifiant aleatoire ; le serveur stocke les realisations par cle).

### 9.6 bis `remapEntries(oldDoc, newDoc, enrollment, adjOld, adjNew, entries, switched_at)` (bascule de version)
Quand un lot passe a une nouvelle version (`proposee` acceptee ou `imposee_sanitaire`), les realisations saisies **avant**
`switched_at` portent des cles de l'ancienne version : chacune est rattachee a l'occurrence de la nouvelle version de
**meme code et meme jour du parcours** (nouvelle `key`, `previous_key` garde) ; sans correspondance, elle devient
orpheline (`orphans`, jamais supprimee, jamais rattachee a une autre occurrence). Les entrees posterieures sont gardees
telles quelles. Les entrees orphelines ne sont **pas** dans `entries` (elles ne comptent pour aucune occurrence) : elles sont
rendues a part, intactes, dans `orphan_entries` (revue du moteur S6). Le serveur enregistre `switched_at` sur l'inscription ; le mobile applique la meme regle (vecteurs
`remap`, revue v2 point 16).

### 9.7 `healthProtocol(doc, diseases)`
Objet `{ kind: vaccination_protocol, code: parcours.<code>, species, production_type?, reference: start_date, mandatory:
false, steps: [{ code, disease, offset_days, route?, withdrawal_*_days? }] }` passe au moteur de rappels §2 avec le sujet
`{ start_date: day0 }` (regles 1 a 8 inchangees). `diseases` (codes de la pile, ou `null` = pas de controle) : etape
d'une maladie inconnue ecartee, `ignored [{ step, reason: maladie_inconnue }]`. Quatrieme argument `values` (sortie `values` de §9.4) : le jour d'une etape a `day_param` = valeur ajustee (entier dans
`[min, max]`, sinon defaut) + `day_param_offset`, rendu dans `offset_days` du protocole. Troisieme argument `closed_steps` (D-17
P-14) : codes des etapes dont l'occurrence porte `start_frozen` (close avant un deplacement de la date) : ecartees
(`reason: close`), pour que le moteur de rappels, qui ne connait qu'une date de reference, ne les deplace pas.

### 9.8 `taskReminders(occurrences, policy, today, closed_on?)`
Pour les occurrences dont `reminder` vaut `app` ou `externe`, dont le statut est `a_venir`, `en_cours`, `reportee` ou
`non_realisee` **sans** `trop_tard` (point 3 ; les soins gardent les rappels de §2) : moments `ouverture` (debut de fenetre - `before_open_days`),
`fermeture` (fin de fenetre, si `at_close` et fenetre de plus d'un jour), `retard` (fin + `after_close_days` si > 0),
`escalade` (fin + `escalation.after_close_days`, critique seulement si `critical_only`, jamais pour une tache personnelle (`kind: perso`, D-17 P-12, point 5), classe
`externe`) ; `retard` et
`escalade` comptent dans `max_relances_per_task`. **Cle absente ou invalide** de la politique (revue des moteurs (b)) : le
moment correspondant est ignore, jamais calcule avec `NaN` ni avec 0 implicite (`before_open_days` -> pas d'`ouverture` ;
`at_close` autre que `true` -> pas de `fermeture` ; `after_close_days` -> pas de `retard` ; `escalation` ou
`escalation.after_close_days` -> pas d'`escalade` ; `max_relances_per_task` -> aucune relance ni escalade). Seules les dates d'envoi dans `[today, today + 7]`, et jamais apres `closed_on` (lot clos, point 4), ni le jour
meme de `closed_on` pour `retard` et `escalade` (contre-relecture v2 point 5), sont rendues (une par
date et par cle), triees par date, rang d'occurrence, moment. Canaux : `notificationPlan` (§2 regle 6) du
`reminder_plan` de la politique ; quotas, heures calmes et consentements appliques par l'ordonnanceur (SEC-PARC-42).
**Deux reglages de messages dans un pack pays** (ex. `pays.CM` : `reminder_plan` `plan_rappels_cm`, heures calmes
21:00-07:00, `max_sms_per_day` 3 ; `task_tracking_policy`, heures calmes 20:00-07:00, `external_per_farm_day` 2, qui pointe
vers ce plan). Regle (D-17 P-12, architecte 2026-12-10) : pour les **rappels de taches de parcours**, la **politique de
suivi prevaut** : ses moments, ses delais, ses heures calmes et ses quotas (`external_per_farm_day`,
`max_relances_per_task`) ; du `reminder_plan` reference, l'ordonnanceur ne lit que les canaux (`channels`,
`channel_priority`, regle 6 du §2), jamais `offsets_days`. Le `reminder_plan` reste la regle des rappels de protocole
(§2) et un **plafond commun** : par ferme et par jour, rappels de protocole et de taches confondus, au plus
`max_sms_per_day` messages externes ; les heures calmes appliquees a un rappel de tache sont l'**union** des deux plages
(la plus large interdit le plus ; ici 20:00-07:00). Aucun reglage de Structure ne desserre le pays (SEC-PARC-37).

### 9.9 `executionReport(occurrences, policy)`
`{ total, by_status (les 8 statuts, zeros compris), on_time_bp, late_mean_tenths, critical_missed, grave, adjusted,
by_phase, by_category }` ; `on_time_bp` = arrondi(10000 x dans_les_delais / (dans + hors + non_realisee)), `null` si le
denominateur est nul ; `late_mean_tenths` = arrondi(10 x somme des ecarts positifs / nombre), `null` sans retard ;
`grave` = non realisees + hors delais d'au moins `grave_delay_days`, ou `null` si `grave_delay_days` est absent ou
invalide (pas de comptage, revue des moteurs (b)) ; groupes tries par code (phase nulle : `_`).

### 9.10 `budget(doc, values, count, currency)`
Pertes : `final = count - arrondi(count x round(pertes x 100) / 10000)`. Ligne : `q` = `quantity` si present et non `null`, sinon
le parametre `quantity_param` (revue du moteur A2 : `null` vaut absent) ; `q_milli = round(q x 1000)`, base
(`sujet_initial` = count, `sujet_final` = final, `lot` = 1), montant = arrondi(q_milli x base x prix / 1000) ; chaque
produit controle **avant** multiplication (`b > floor((2^53 - 1) / a)` -> `overflow`). Prix absent ou d'une autre
devise : ligne `amount_minor: null`, code dans `missing`, totaux `null`. Sortie `{ currency, count, final_count, lines,
missing, cost_minor, revenue_minor, margin_minor, margin_per_subject_minor }`. Erreurs `invalid_count` (1..10 000 000),
`invalid_loss`, `invalid_quantity`, `overflow`.

### 9.11 Cibles et alertes
`targetOn(kpi, day)` : courbe interpolee lineairement (bornee aux extremites), sinon `target`. `compare(direction, tol,
target, actual)` : marge = `|target| x tol / 100` ; `max` : atteint si `actual <= target`, proche si `<= target + marge`,
sinon ecart ; `min` symetrique ; `delta = actual - target` ; valeur nulle -> `inconnu`. `evolution(direction, tol, before,
now)` : amelioration, stable ou degradation avec la marge `|before| x tol / 100`. `kpiGaps(doc, day, actuals, closed)` :
un ecart par indicateur, `provisional` = `kpi.provisional` et lot non clos. `alertsOn(doc, phase, values, day)` : alertes
sans `phases` ou de la phase courante (nulle hors parcours), seuil fixe ou `threshold_curve` au jour, comparaison stricte
de `op` ; sortie `{ code, kpi, value, threshold, severity, propose?, blocks? }`.

### 9.12 `degreeDaysEnd(start, required_dd, temps, reference_c)`
Premiere date `D > start` ou la somme des temperatures journalieres (en dixiemes de degre) de `start + 1` a `D` atteint
`required_dd` ; jour sans releve ou releve hors `]0, 50[` : `reference_c` (compte dans `estimated_days`). 3 650 jours au
plus (`too_long`). Erreurs `invalid_date`, `invalid_required`, `invalid_reference`.

### 9.13 `startFromTarget(doc, target)` et `withdrawalUntil(act, product_days, floor_days)`
Ancre `cible` : jour 0 = `target - anchor.target_day` (`not_anchored` sinon). Delai d'attente = acte + max(notice du
produit, plancher du parcours) ; aucun des deux : `null` ; la vente reste bloquee jusqu'a cette date (RG-VEN-02).

### 9.14 Controles du studio (TS seulement, `apps/api/src/studio/parcours/parcours-validation.ts`)
Erreurs bloquantes en plus de §9.2 (sur le document **resolu** dans chaque pile controlee) : schema de saisie ; maladie,
intrant, objet `kpi`, `species_profile`, `production_type`, `checklist` absents de la pile ; source citee inconnue ;
valeur sanitaire sans source (SEC-PARC-22) ; parcours global sans politiques explicites sur `phases`, `tasks`,
`health_steps`, `biosecurity`, `params` ; etape d'une maladie couverte par un protocole `mandatory` du pays applicable a l'espece retiree, espacee ou rendue
non critique (aucune maladie n'est nommee dans le code, revue v2 point 6) ; antimicrobien classe critique par le pack pays en usage preventif ; marque `a_valider` (validation et
publication) ; limites SEC-PARC-20 (256 Kio canoniques, profondeur 8, textes de 2 000 caracteres, cles `__proto__`,
`constructor`, `prototype`). Avertissements : etape sanitaire dont la maladie est deja couverte par un protocole national
applicable ; surcharge dont la base n'est plus servie ; texte qui ressemble a un telephone ou a un e-mail (SEC-PARC-17).

### 9.15 Codes d'erreur et limites
Erreurs de fonction : `invalid_parcours`, `invalid_date`, `invalid_start_day`, `invalid_currency`, `invalid_count`,
`invalid_loss`, `invalid_quantity`, `overflow`, `too_many_occurrences`, `not_anchored`, `invalid_required`,
`invalid_reference`, `too_long`, `invalid_days`. Raisons de refus d'ajustement : `inconnu`, `non_ajustable`,
`verrouille_structure`, `type`, `devise`, `hors_bornes`, `fige`, `jalon`, `doublon`, `limite`, `revert_invalide`, `id_invalide`,
`type_inconnu`. Limites : 60 phases, 1 000 taches, 200 etapes, 50 parametres, 50
indicateurs, 50 alertes, 100 lignes de budget, 20 jalons, 3 650 jours (+ 90 de preparation), 10 000 occurrences par
generation, fenetre d'envoi des rappels de 7 jours. Budget a mesurer par moteurs-parametrage sur l'appareil de reference
(cible : generation d'un lot de 365 jours a 20 taches en moins de 50 ms en Dart AOT).
