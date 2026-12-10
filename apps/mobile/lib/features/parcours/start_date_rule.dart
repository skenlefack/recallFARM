// ME-PARC-02 — LA règle d'explication du figement de la date de démarrage, en un seul endroit.
//
// Règle actuelle du contrat (ENGINES.md §9.4, `start_date` -> `fige`, D-17 P-12 et B3) : la date est figée dès la
// première réalisation OU dès qu'une fenêtre de tâche est déjà close. Q-PARC-21 (en attente du PO) pourrait la
// resserrer ou l'assouplir : on ne change que cette fonction. Le moteur reste l'autorité (il refuse `fige`) ; ici on
// ne fait que savoir QUOI expliquer à la ferme.
import 'parcours_adjust_models.dart';

/// [hasRealisation] : au moins une entrée « fait » existe pour le lot (`first_realisation_at` non nul).
/// [nearestWindowEnd] : fin de la fenêtre la plus proche du calendrier en vigueur (YYYY-MM-DD), ou nul.
/// [today] : date métier du jour dans le fuseau du pays.
StartDateFreeze startDateFreeze({
  required bool hasRealisation,
  required String? nearestWindowEnd,
  required String today,
}) {
  if (hasRealisation) return StartDateFreeze.realisation;
  if (nearestWindowEnd != null && today.compareTo(nearestWindowEnd) > 0) return StartDateFreeze.windowClosed;
  return StartDateFreeze.none;
}
