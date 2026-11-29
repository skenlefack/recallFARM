# ADR-011 — Les spéculations, l'espèce des entités, la validité réglementaire et le fuseau viennent des packs

Statut : ACCEPTE (architecte, 2026-11-29, Q-PAR-SPEC-01). Spécification : `packages/params/ENGINES.md` §1, §4 à §6.

## Contexte
EF-PAR-01 (dossier 12 §1 et §11) : « aucun comportement propre à une espèce n'est codé en dur ». Le code contient
encore la correspondance spéculation → filière (`filierePackFor` en TS, `kSpeculationToFiliere` en Dart, qui ne
sont **pas** identiques, ce qui viole RG-PAR-02 : une ferme `aviculture` résout `filiere.volaille` sur le serveur et
rien sur le mobile), l'espèce des chiens (`'chien'`) et des lots (`'volaille'`), la maladie à validité annuelle
(`'rage'`, 365 j), des listes d'alias dans les SQL du studio et des organisations, la maladie par défaut du tableau de
bord (`'newcastle'`) et le fuseau `Africa/Douala` (`config.ts`, `dates.ts`). Les versions de packs publiées sont
immuables (ADR-007) : `filiere.*@1.0.0` ne portera jamais ces informations.

## Options
1. **Objets de pack** (`kind: speculation`, `kind: entity_profile`). Écartée : la sélection des filières a lieu
   *avant* la fusion, un objet ne peut donc pas choisir son propre pack ; un pays ou une organisation pourrait
   surcharger l'espèce d'une entité ; un nouveau `kind` ferait refuser les packs du dépôt par l'ancien studio.
2. **Étendre `species_profile` de `global.core`** (alias et entité par espèce). Écartée : les alias appartiennent à une
   filière (`pension_canine`, `dressage`), pas à une espèce ; modifier `global.core` ferait passer `global.core` en
   1.1.0 et changerait la provenance figée dans plusieurs tests et vecteurs, sans gain.
3. **Métadonnées de premier niveau du pack filière** (`speculations`, `entities`), comme `country`/`phone` d'un pack
   pays ; `timezone` dans le pack pays. **Retenue.**

## Décision
- Pack filière : `speculations` (alias, le premier est canonique, unicité entre packs publiés) et `entities`
  (`{ <batch|dog|animal>: { species, validity_rule? } }`). Le code ne connaît que les types d'entités neutres.
- Moteurs partagés TS et Dart : `speculationIndex`/`filierePackFor` (normalisation ASCII), `selectPacks` (plus haute
  semver par code), `entities` en sortie de `resolvePacks`, `entityValidity`. Vecteurs communs
  `vectors/speculations.json` (codes fictifs) ; le groupe `repo` montre que **toute** valeur de l'ancienne table
  sélectionne le même pack : aucune migration de `farms.speculations`, aucune colonne ajoutée (les chiens n'ont pas de
  colonne `species` : l'espèce est dérivée de la pile, puis de la pile sans exploitation du pays).
- Rétrocompatibilité : un pack sans liste a des alias **implicites** (suffixe du code + espèces texte de ses objets),
  qui gardent `chien` et `volaille` si une version 1.0.0 reste servie. On ne recopie pas les alias d'une autre version :
  le seul cas réel (version servie publiée par le studio, source 1.1.0 mise en `teste`) n'a aucune version publiée
  qui les porte.
- Studio : alias en conflit, alias retiré alors que des fermes l'utilisent, espèce ou maladie inconnues de la pile :
  refus de publication et de retour arrière. Changement d'alias ou de `validity_rule` : aucun recalcul de rappels.
- Champs d'API `rabies_status` / `rabies_valid_until` **inchangés** (contrat, synchro, mobile) : ils portent la validité
  de la maladie déclarée par `validity_rule`. Un renommage générique serait une version majeure de l'API (hors lot).
- Fuseau : `timezone` du pack pays (dates métier) ; `config.tz` = `TZ`, sinon pack de `DEFAULT_COUNTRY`, sinon UTC
  (journal `error`). `pays.CM@1.2.0` arrivera avec le code qui lit ce champ.
- Mating checks : la table vient de `sire_type`/`dam_type` ou, à défaut, de l'identifiant (UUID cherché dans `dogs`
  puis dans `animals`), jamais de l'espèce.

## Conséquences
- `filiere.canin@1.1.0` et `filiere.volaille@1.1.0` sont publiés au démarrage (ADR-007 règle 3), 1.0.0 est retirée.
  `param_version` des nouvelles saisies change (RG-PAR-03 : l'historique garde 1.0.0).
- Tant que le code n'est pas implémenté, les nouveaux champs sont ignorés (tests params/studio verts). Le vecteur
  `speculations.json` n'est branché sur aucun test existant. Deux tests suivent les versions du dépôt et sont à adapter
  par leurs propriétaires : copie mobile `assets/packs` (`bundled_packs_test.dart`) et `pilot.e2e-spec.ts:132`.
- Changements de comportement voulus : le filtre `?speculation=` des organisations inclut tous les alias (dont
  `canin`) ; la couverture rage compte aussi les fermes `pension_canine`/`dressage`/`canin` ; le mobile reconnaît
  les mêmes alias que le serveur.
- Volumétrie (50 000 fermes) : l'index d'alias est calculé avec la pile mise en cache (O(nombre de packs)) ; les
  comptes d'adoption du studio restent un balayage de `farms` par pack (rare, < 50 ms) : aucun index ajouté.
  Le tableau de bord d'organisation filtre d'abord par `organisation_id`.
- Restent hors de cette décision (questions ouvertes) : les indicateurs « ponte » calculés en dur (Q-PAR-SPEC-02),
  les spéculations d'activité `cooperative`/`veterinaire` (Q-PAR-SPEC-03), les écrans web et mobile qui listent les
  espèces (requests.md).
