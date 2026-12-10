# Paramétrage (`src/params`)

Moteurs purs du paramétrage (packages/params/ENGINES.md) et leur exposition par l'API. Les moteurs ne connaissent ni
espèce ni pays : tout vient des packs. Chacun a un jumeau Dart dans `apps/mobile/lib/core/params` et les deux rejouent les
mêmes vecteurs de `packages/params/vectors` (RG-PAR-02). La couverture exigée pour `engine/` est de 100 % des branches.

## Moteur des parcours d'élevage (`engine/parcours.ts`, ENGINES.md §9, D-17, ADR-023)

- **Fonctions** :
  - `parcoursErrors` : structure du document ;
  - `resolveParcours` : global puis surcharge de Structure, resserrement sanitaire, verrous de Structure ;
  - `applyFarmAdjustments` : rejoue le journal d'ajustements de la ferme (retours arrière, déplacements datés de la date
    de démarrage, figée à la première réalisation, D-17 P-14) ;
  - `previewStartDate` : aperçu d'un déplacement de la date (occurrences qui se fermeraient) ;
  - `phaseOn` : phase du jour ;
  - `generateTasks` : occurrences datées et statuts ;
  - `remapEntries` : bascule de version ;
  - `healthProtocol` : protocole sanitaire transmis au moteur de rappels §2 ;
  - `taskReminders` : rappels de tâches ;
  - `executionReport` : rapport d'exécution ;
  - `budget` : budget en entiers, unité mineure ;
  - `targetOn`, `compare`, `evolution`, `kpiGaps`, `alertsOn` : cibles, écarts et alertes ;
  - `degreeDaysEnd`, `startFromTarget`, `withdrawalUntil` : degrés-jours, départ à rebours, délai d'attente ;
  - `businessDate`, `firstRealisationAt`, `taskLogId` : outils de date métier et d'identifiant.
- **Entrées et sorties** : JSON non fiable lu derrière des gardes, aucune E/S, aucune horloge. « Aujourd'hui », le
  décalage horaire du pays (`utc_offset_minutes`) et les maladies à protocole obligatoire (`mandatory_diseases`) sont
  fournis par l'appelant. Les noms de champs et les codes d'erreur sont ceux d'ENGINES §9.15.
- **Tests** :
  - `engine/parcours.spec.ts` rejoue tous les groupes de `vectors/parcours.json` ;
  - `engine/parcours.corpus.spec.ts` rejoue le corpus croisé `vectors/parcours-corpus.json` (600 cas, mêmes cas que le Dart) ;
  - `engine/parcours.branches.spec.ts` couvre les branches restantes ;
  - `test/parcours/differential.test.mjs` compare le moteur à l'oracle de l'architecte
    (`tests/contract/parcours/lib/parcours-oracle.mjs`, référence de test, jamais importé par le produit) sur
    3 × 2 000 documents mutés. Lancer : `node --test test/parcours/differential.test.mjs` depuis `apps/api`.
- **Robustesse** : un état ajusté forgé par un appelant ne bloque jamais la génération (lecture défensive). Une série
  illisible ne produit aucune occurrence ; une valeur de jour hors des bornes du paramètre est remplacée par son défaut ;
  une fenêtre ou une tâche personnelle illisible est ignorée. Une clé absente de la politique de suivi désactive le moment
  concerné. La génération est bornée à 10 000 occurrences (`too_many_occurrences`).
- **Banc** : `PARCOURS_BENCH=1 npx jest src/params/engine/parcours.spec.ts -t bench`. Mesure hors jest sur ce poste :
  7 300 occurrences (365 j × 20 tâches) en environ 7 à 19 ms selon la charge. La cible sur mobile (Dart AOT) est
  mesurée par MP-PARC-02.
- **Questions ouvertes** : Q-PARC-MP01-01 à 05 dans `docs/plan/questions.md`.
