// ME-PARC-02 — interface entre les écrans de réglages / situation de départ / résultats et le socle.
// Volontairement SÉPARÉE de `ParcoursRepository` (ME-PARC-01) : MS-PARC-01 l'implémente en parallèle ; ajouter des
// méthodes à l'interface existante casserait son implémentation. Le socle fournit les deux, sur le même moteur Dart
// (ENGINES.md §9.4 : journal rejoué, refus par raison) ; les écrans ne connaissent que ce contrat.
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'parcours_adjust_models.dart';
import 'parcours_models.dart';

abstract class ParcoursAdjustRepository {
  // --- Réglages (M08) : tout fonctionne hors ligne, le moteur décide et journalise.
  Stream<SettingsView> watchSettings(String batchId);

  /// Paramètre ajustable : montant en unité mineure quand le réglage est un montant. Refus : `hors_bornes`,
  /// `verrouille_structure`, `non_ajustable`, `type`, `devise`.
  Future<AdjustOutcome> setParam(String batchId, String code, num value);

  /// Aperçu d'un changement de date de démarrage, sans rien enregistrer (contrat en cours chez l'architecte).
  Future<StartDatePreview> previewStartDate(String batchId, String date);

  /// Date de démarrage (YYYY-MM-DD). Refus : `fige`, `hors_bornes`, `non_ajustable`, `jalon`.
  Future<AdjustOutcome> setStartDate(String batchId, String date);

  Future<AdjustOutcome> setWindow(String batchId, String taskCode, {required int beforeDays, required int afterDays});

  /// Couper / remettre le rappel d'une tâche. Refus `non_ajustable` pour une tâche indispensable.
  Future<AdjustOutcome> setReminder(String batchId, String taskCode, bool enabled);

  /// Retour arrière d'une entrée du journal (ajoute une entrée `revert`, ne supprime rien).
  Future<AdjustOutcome> revert(String batchId, String entryId);

  /// « Revenir aux réglages du parcours » : annule un par un les changements encore appliqués.
  Future<ResetOutcome> resetToParcours(String batchId);

  // --- Tâches personnelles (rappels dans l'application seulement, D-17 P-12).
  Future<PersonalTasksView> personalTasks(String batchId);
  Future<AdjustOutcome> addPersonalTask(String batchId, PersonalTaskInput input);
  Future<AdjustOutcome> removePersonalTask(String batchId, String code);

  // --- Situation de départ (M09) : formulaire `farm_baseline` du pack de la filière.
  Future<BaselineForm> baselineForm(String batchId);

  /// `null` = « Je ne sais pas ». Montant en unité mineure.
  Future<BaselineSaveResult> saveBaseline(String batchId, Map<String, num?> answers);

  // --- Résultats (M10)
  Future<ImpactView> impact(String batchId);
}

/// Tant que le socle n'est pas branché : rien à régler, rien à mesurer (états vides honnêtes, pas de fausse donnée).
class UnavailableParcoursAdjustRepository implements ParcoursAdjustRepository {
  const UnavailableParcoursAdjustRepository();

  static const _refused = ParcoursRefused('indisponible');

  @override
  Stream<SettingsView> watchSettings(String batchId) => Stream.error(_refused);

  @override
  Future<AdjustOutcome> setParam(String batchId, String code, num value) async => const AdjustOutcome.refused('indisponible');

  @override
  Future<StartDatePreview> previewStartDate(String batchId, String date) async => const StartDatePreview();

  @override
  Future<AdjustOutcome> setStartDate(String batchId, String date) async => const AdjustOutcome.refused('indisponible');

  @override
  Future<AdjustOutcome> setWindow(String batchId, String taskCode, {required int beforeDays, required int afterDays}) async =>
      const AdjustOutcome.refused('indisponible');

  @override
  Future<AdjustOutcome> setReminder(String batchId, String taskCode, bool enabled) async =>
      const AdjustOutcome.refused('indisponible');

  @override
  Future<AdjustOutcome> revert(String batchId, String entryId) async => const AdjustOutcome.refused('indisponible');

  @override
  Future<ResetOutcome> resetToParcours(String batchId) async => const ResetOutcome(reverted: 0);

  @override
  Future<PersonalTasksView> personalTasks(String batchId) => Future.error(_refused);

  @override
  Future<AdjustOutcome> addPersonalTask(String batchId, PersonalTaskInput input) async =>
      const AdjustOutcome.refused('indisponible');

  @override
  Future<AdjustOutcome> removePersonalTask(String batchId, String code) async => const AdjustOutcome.refused('indisponible');

  @override
  Future<BaselineForm> baselineForm(String batchId) => Future.error(_refused);

  @override
  Future<BaselineSaveResult> saveBaseline(String batchId, Map<String, num?> answers) async =>
      const BaselineSaveResult.refused({});

  @override
  Future<ImpactView> impact(String batchId) => Future.error(_refused);
}

final parcoursAdjustRepositoryProvider = Provider<ParcoursAdjustRepository>((ref) => const UnavailableParcoursAdjustRepository());

final parcoursSettingsProvider = StreamProvider.autoDispose
    .family<SettingsView, String>((ref, batchId) => ref.watch(parcoursAdjustRepositoryProvider).watchSettings(batchId));

final parcoursPersonalProvider = FutureProvider.autoDispose
    .family<PersonalTasksView, String>((ref, batchId) => ref.watch(parcoursAdjustRepositoryProvider).personalTasks(batchId));

final parcoursBaselineProvider = FutureProvider.autoDispose
    .family<BaselineForm, String>((ref, batchId) => ref.watch(parcoursAdjustRepositoryProvider).baselineForm(batchId));

final parcoursImpactProvider =
    FutureProvider.autoDispose.family<ImpactView, String>((ref, batchId) => ref.watch(parcoursAdjustRepositoryProvider).impact(batchId));
