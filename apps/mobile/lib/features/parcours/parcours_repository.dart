// ME-PARC-01 — interface entre les écrans parcours et le socle. Le socle (MS-PARC-01 : tables locales, synchro ;
// MP-PARC-02 : moteur Dart) fournit l'implémentation ; les écrans ne connaissent que ce contrat.
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/data/providers.dart';
import 'parcours_models.dart';

abstract class ParcoursRepository {
  /// Parcours publiés pour le sujet (lot, cycle), ou état vide / pas encore reçus.
  Future<CatalogueView> catalogue(String batchId);

  /// Aperçu du plan pour une date d'arrivée et un effectif (moteur, hors ligne).
  Future<StartPreview> preview({required String batchId, required String ref, required String startDate});

  /// Ouvre le lot sur ce parcours : le moteur génère les tâches. Hors ligne.
  Future<void> start({required String batchId, required String ref, required String startDate, required int count});

  /// Le lot se suit sans parcours.
  Future<void> skip(String batchId);

  /// Plan du lot ; émet à chaque changement local (réalisation, report, synchro).
  Stream<PlanView> watchPlan(String batchId);

  Future<PlanTask?> task(String batchId, String taskKey);

  /// Renvoie le statut figé par le moteur. Lève [ParcoursRefused].
  Future<TaskStatusKind> complete(CompletionInput input);
  Future<void> postpone({required String batchId, required String taskKey, required String newDate, required String reason});

  /// Jamais appelé pour une tâche critique ; le moteur la refuserait aussi.
  Future<void> cancel({required String batchId, required String taskKey, required String reason});

  /// Nouvelle version proposée : passer (true) ou garder l'actuelle (false).
  Future<void> answerVersion({required String batchId, required bool accept});
}

/// Tant que le socle n'est pas branché : aucun parcours reçu (état M11 honnête, pas de fausse donnée).
class UnavailableParcoursRepository implements ParcoursRepository {
  const UnavailableParcoursRepository();

  @override
  Future<CatalogueView> catalogue(String batchId) async => const CatalogueView(status: CatalogueStatus.notReceived);

  @override
  Future<StartPreview> preview({required String batchId, required String ref, required String startDate}) =>
      Future.error(const ParcoursRefused('indisponible'));

  @override
  Future<void> start({required String batchId, required String ref, required String startDate, required int count}) =>
      Future.error(const ParcoursRefused('indisponible'));

  @override
  Future<void> skip(String batchId) async {}

  @override
  Stream<PlanView> watchPlan(String batchId) => Stream.error(const ParcoursRefused('indisponible'));

  @override
  Future<PlanTask?> task(String batchId, String taskKey) async => null;

  @override
  Future<TaskStatusKind> complete(CompletionInput input) => Future.error(const ParcoursRefused('indisponible'));

  @override
  Future<void> postpone({required String batchId, required String taskKey, required String newDate, required String reason}) =>
      Future.error(const ParcoursRefused('indisponible'));

  @override
  Future<void> cancel({required String batchId, required String taskKey, required String reason}) =>
      Future.error(const ParcoursRefused('indisponible'));

  @override
  Future<void> answerVersion({required String batchId, required bool accept}) async {}
}

final parcoursRepositoryProvider = Provider<ParcoursRepository>((ref) => const UnavailableParcoursRepository());

/// Réseau absent : bandeau en tête des écrans ; tout reste possible (hors ligne d'abord).
final parcoursOfflineProvider = Provider<bool>((ref) => !ref.watch(connectivityProvider.select((c) => c.online)));

/// Appareil photo / galerie + compression à 300 Ko : fourni par le socle ; absent, le bouton photo n'est pas montré.
typedef ProofPhotoPicker = Future<ProofPhoto?> Function();
final proofPhotoPickerProvider = Provider<ProofPhotoPicker?>((ref) => null);

final parcoursCatalogueProvider =
    FutureProvider.autoDispose.family<CatalogueView, String>((ref, batchId) => ref.watch(parcoursRepositoryProvider).catalogue(batchId));

final parcoursPlanProvider =
    StreamProvider.autoDispose.family<PlanView, String>((ref, batchId) => ref.watch(parcoursRepositoryProvider).watchPlan(batchId));

final parcoursTaskProvider = FutureProvider.autoDispose.family<PlanTask?, ({String batchId, String taskKey})>(
    (ref, a) => ref.watch(parcoursRepositoryProvider).task(a.batchId, a.taskKey));

final parcoursPreviewProvider = FutureProvider.autoDispose
    .family<StartPreview, ({String batchId, String ref, String startDate})>((ref, a) =>
        ref.watch(parcoursRepositoryProvider).preview(batchId: a.batchId, ref: a.ref, startDate: a.startDate));

/// Les routes des réglages, de la situation de départ, des tâches personnelles et des résultats (ME-PARC-02) sont
/// montées : vrai. Le drapeau reste pour couper les liens et les onglets si besoin (tests, déploiement progressif).
final parcoursAdjustRoutesProvider = Provider<bool>((ref) => true);
