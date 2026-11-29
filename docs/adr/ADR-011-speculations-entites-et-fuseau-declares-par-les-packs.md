# ADR-011 — Les spéculations, l'espèce des entités, la validité réglementaire et le fuseau viennent des packs

Statut : ACCEPTE (architecte, 2026-11-29, Q-PAR-SPEC-01 ; révisé après la revue v11). Spécification : `packages/params/ENGINES.md` §1, §4 à §6.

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
- Pack filière : `speculations` (alias, le premier est canonique, unicité entre packs servis) et `entities`
  (`{ <batch|dog|animal>: { species, validity_rule? } }`). Le code ne connaît que les types d'entités neutres et le fait
  que `dog` n'a pas de colonne d'espèce.
- Moteurs partagés TS et Dart (ENGINES.md §4-§5, vecteurs `vectors/speculations.json` v2 à codes fictifs) :
  `speculationIndex` en **deux passes** (listes explicites, puis implicites), `filierePackFor` (normalisation limitée à
  4 caractères d'espacement et A-Z, codée à la main), `selectPacks` (tous les `global` triés par code, plus haute semver par
  code), `entities` en sortie de `resolvePacks`, `entityOf` (repli du chien sur les filières disponibles, lot sur un
  `species_profile`) et `entityValidity`. Aucune migration de `farms.speculations` ni colonne ajoutée : le groupe `repo`
  montre que toute valeur de l'ancienne table sélectionne le même pack.
- **Rétrocompatibilité** (revue v11 B1) : une version sans ces champs a des alias **et des entités implicites**, tirés de
  ses propres objets (espèces des objets puis suffixe du code ; formulaires `applies_to` d'un type d'entité ; validité tirée
  du premier protocole résolu à récurrence `certificate`). Une 1.0.x encore servie garde donc les fermes `chien`/`volaille`,
  l'espèce de tous les chiens et des lots et la validité rage (groupe `repo_legacy`, sur les octets exacts des 1.0.0). On ne
  recopie rien d'une autre version : le cas réel (version servie publiée par le studio) n'a aucune version publiée qui porte
  les champs.
- Contrôles communs au studio (validation, publication, retour arrière) et à l'import des sources au démarrage (une erreur
  met la source en `teste` au lieu de la publier, revue v11 M1) : alias en conflit, alias ou type d'entité effectifs retirés
  alors qu'ils sont utilisés, espèce ou maladie inconnues de la pile. Une source dont `(code, version)` existe avec un autre
  contenu n'est jamais importée (journal `error`). Un brouillon part de la version servie.
- Toute nouvelle version filière porte `speculations` et `entities` (`{}` = aucune entité) : le régime implicite ne sert
  qu'aux versions antérieures.
- Le refus de retirer une entité (ou d'en changer l'espèce) ne compte que les sujets dont l'entité vient de ce pack ; au
  studio, il se force avec un motif et l'approbation d'une autre personne (journal `force_entities`) ; au démarrage, jamais.
- Recalcul des rappels quand l'entité **effective** change d'espèce ; aucun pour un changement d'alias ou de règle de validité.
- **Versions sur le téléphone** (contre-revue v11 N-M1) : dès qu'un manifeste a été reçu, le mobile résout avec les versions
  du **dernier manifeste** ; la version embarquée dans l'APK ne sert qu'à l'amorçage. Et toute version créée au studio est
  strictement supérieure aux versions de la base et à la source du dépôt (celle que l'APK embarque). Les deux règles ensemble :
  la seconde évite l'écart à la source, la première suit aussi les retours arrière et les retraits de packs.
- Saisie de `farms.speculations` : seules les valeurs ajoutées sont contrôlées (une ferme ancienne qui porte `porcin` ne
  voit pas sa modification hors ligne refusée).
- Champs d'API `rabies_status` / `rabies_valid_until` **inchangés** (contrat, synchro, mobile) : ils portent la validité
  de la maladie déclarée par `validity_rule`. Un renommage générique serait une version majeure de l'API (hors lot).
- Fuseau : `timezone` du pack pays (dates métier) ; `TZ` reste **obligatoire en production** (le pack n'est lu qu'après la
  base) ; ailleurs `TZ`, sinon le pack de `DEFAULT_COUNTRY`, sinon UTC. `pays.CM@1.2.0` arrivera avec le code qui lit ce champ.
- Mating checks : la table vient de `sire_type`/`dam_type` ou, à défaut, de l'identifiant (UUID cherché dans `dogs`
  puis dans `animals`), jamais de l'espèce.

## Conséquences
- `filiere.canin@1.1.0` et `filiere.volaille@1.1.0` sont publiés au démarrage (ADR-007 règle 3), 1.0.0 est retirée, sans
  recalcul (espèces effectives identiques). `param_version` des nouvelles saisies change (RG-PAR-03 : l'historique garde 1.0.0).
- **Fusion** (revue v11 M5) : cette branche change les versions des packs du dépôt. Elle rend rouges `bundled_packs_test.dart`
  (copie mobile `assets/packs`), `pilot.e2e-spec.ts:132` et laisse le seed écrire un `param_version` vers `filiere.*@1.0.0`.
  Elle ne se fusionne dans une branche d'intégration **qu'avec** R-SPEC-1 (copie des assets) et R-SPEC-7 (e2e pilote, seed),
  dans la même fusion. Le vecteur `speculations.json` n'est branché sur aucun test existant.
- Déploiement : contrôle préalable **bloquant** avant le code de R-SPEC-1 (`docs/DEPLOIEMENT.md` §5) : versions servies des
  packs filière et origine (`published_by`), existence d'une version ≥ 1.1.0 en base.
- Changements de comportement voulus : le filtre `?speculation=` des organisations inclut tous les alias (dont
  `canin`) ; la couverture rage compte aussi les fermes `pension_canine`/`dressage`/`canin` ; le mobile reconnaît
  les mêmes alias que le serveur ; le mobile prend tous les packs `global`.
- Le manifeste d'une ferme inclut les filières qui fournissent le repli du chien (parité serveur et téléphone).
- **Corrections en avant** : après 1.1.0, un retour arrière de `filiere.canin`/`filiere.volaille` sous 1.1.0 est refusé dès que
  des fermes utilisent ses alias explicites ; on corrige par une 1.1.x.
- Le moteur Dart gagne `effectiveAvailable` (vecteurs `pinning`) ; le téléphone stocke le dernier manifeste par ferme.
- Volumétrie (50 000 fermes) : l'index d'alias est calculé avec la pile mise en cache (O(nombre de packs)) ; les
  comptes d'adoption et d'utilisation du studio restent un balayage de `farms` ou des sujets par pack (rare, < 50 ms) ;
  le compte des sujets fournis par un pack se fait par groupe de fermes (pays, spéculations, organisation), une résolution
  par groupe (quelques dizaines de groupes) : aucun index ajouté. Le tableau de bord d'organisation filtre d'abord par `organisation_id`.
- Restent hors de cette décision (questions ouvertes) : les indicateurs « ponte » calculés en dur (Q-PAR-SPEC-02),
  les spéculations d'activité `cooperative`/`veterinaire` (Q-PAR-SPEC-03), les dates métier par pays et le fuseau du mobile
  (Q-PAR-SPEC-04), les écrans web et mobile qui listent les espèces (requests.md).
