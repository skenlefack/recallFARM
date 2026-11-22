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

Sélection des filières : selon `farm.speculations` (`volaille` → `filiere.volaille`, `chien` → `filiere.canin`).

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
(`apps/api/src/studio/pack-validation.ts`) le **refuse** (erreur), signale en **avertissement** un pack pays sans
bloc `phone` (les inscriptions OTP de ce pays seraient refusées) et refuse un indicatif déjà porté par un autre
pack pays publié.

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
  numéro non E.164 après normalisation : rejet journalisé, aucune réponse envoyée ;
- OTP et formulaire public : aucun (E.164 seul).

Pays d'un numéro E.164 (`countryOfPhone`) : pack pays publié dont l'indicatif est le plus long préfixe du numéro ;
deux packs au même indicatif (refusé par le studio) : le premier par code pays, avec un avertissement journalisé.

OTP (anti-énumération, revue v6 M2) : la réponse ne dépend jamais de l'existence d'un compte.
`POST /auth/otp/request` compte d'abord la demande pour le numéro (limite par numéro), puis refuse en 422 tout
numéro dont aucun pack pays publié ne porte l'indicatif — que le compte existe ou non. `POST /auth/otp/verify`
vérifie le code d'abord (401 sans code émis) ; le pays n'est déduit qu'à la création d'un nouveau compte.

Tests : `apps/api/src/params/phone.spec.ts` et `apps/mobile/test/core/params/country_phone_test.dart` lisent le
même fichier `packages/params/vectors/phone.json`.
