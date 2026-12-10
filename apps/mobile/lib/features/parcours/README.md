# Parcours d'élevage — écrans mobiles (ME-PARC-01)

Écrans des parcours (D-17 P-2, P-10, P-12, P-13 ; maquettes `docs/design/parcours-mobile.dc.html`, M00 à M07, M11, M12).
Aucune règle métier dans les widgets : les statuts, les actions permises, les plages de dates et le jour 0 viennent du
dépôt (`ParcoursRepository`), donc du moteur Dart (ENGINES.md §9) que branchera le socle (MS-PARC-01).

| Écran | Route | Fichier |
|---|---|---|
| M01 / M11 choix du parcours, états vides | `/parcours/choose/:batchId` | `choose_parcours_screen.dart` |
| M02 démarrage (ancres `debut` et `cible`) | `/parcours/start/:batchId?ref=&anchor=` | `start_batch_screen.dart` |
| M03 / M04 / M12 plan et messages | `/parcours/plan/:batchId` | `batch_plan_screen.dart` |
| M05 réalisation, lecture seule si non ouvrable | `/parcours/task/:batchId/:taskKey` | `complete_task_screen.dart` |
| M06 / M07 report et annulation | feuille du bas | `postpone_sheet.dart` |
| M00 légende | `/parcours/legend` | `parcours_widgets.dart` |

## Interface avec le socle
- `ParcoursRepository` (abstrait) : `catalogue`, `preview`, `start`, `skip`, `watchPlan`, `task`, `complete`, `postpone`,
  `cancel`, `answerVersion`. Défaut : `UnavailableParcoursRepository` (état « parcours pas encore reçus », écritures en échec).
- Fournisseurs à surcharger : `parcoursRepositoryProvider`, `parcoursTodayProvider` (date métier du fuseau du pays),
  `proofPhotoPickerProvider` (photo compressée ≤ 300 Ko), `parcoursAdjustRoutesProvider` (ME-PARC-02 monté).
- `PlanTask.canComplete / canPostpone / canCancel` (sur le modèle d'`allowed_actions`) : une tâche `reportee` reste
  ouvrable, une « Pas faite » ne l'est plus. Le bouton Annuler n'existe jamais pour une tâche critique (SEC-PARC-38).
- Refus : `ParcoursRefused(code)` avec les codes d'ENGINES §9.4 / §9.6 et du contrat ; un texte par raison et par écran
  (`parcours_refused_<écran>_<code>`, repli `_other`).
- Motifs : codes de l'énumération `reason` du contrat ; `note` facultative de 280 caractères.

## Écarts connus
- Barre d'onglets Tâches / Réglages / Résultats de la maquette : à ajouter avec ME-PARC-02 (M08 à M10).
- Icônes de statut : icônes Material, pas les glyphes SVG de la maquette.
- La barre globale (`RfTopBarFrame`, `app.dart`) couvre déjà les routes `/parcours/**` ; elle n'est pas dans les tests de widgets.
- Captures dorées : `test/widgets/parcours/goldens`, à régénérer sous Linux (voir `parcours_golden_test.dart`).
