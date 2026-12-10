// ME-PARC-01 — interface entre les écrans parcours et le socle. Le socle (MS-PARC-01 : tables locales, synchro ;
// MP-PARC-02 : moteur Dart) fournit l'implémentation ; les écrans ne connaissent que ce contrat.
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/data/providers.dart';
import '../../core/util/dates.dart';
import 'parcours_models.dart';

abstract class ParcoursRepository {
  /// Parcours publiés pour le sujet (lot, cycle), ou état vide / pas encore reçus.
  Future<CatalogueView> catalogue(String batchId);

  /// Aperçu du plan (moteur, hors ligne). Ancre `debut` : `startDate` ; ancre `cible` : `targetDate`, et le jour 0
  /// (`StartPreview.day0Date`) vient du moteur (ENGINES.md §9.13 `startFromTarget`).
  Future<StartPreview> preview({required String batchId, required String ref, String? startDate, String? targetDate});

  /// Ouvre le lot sur ce parcours : le moteur génère les tâches. Hors ligne. Lève [ParcoursRefused].
  Future<void> start(
      {required String batchId, required String ref, String? startDate, String? targetDate, required int count});

  /// Le lot se suit sans parcours. Lève si le choix n'a pas pu être enregistré.
  Future<void> skip(String batchId);

  /// Plan du lot ; émet à chaque changement local (réalisation, report, synchro).
  Stream<PlanView> watchPlan(String batchId);

  Future<PlanTask?> task(String batchId, String taskKey);

  /// Renvoie le statut figé par le moteur. Lève [ParcoursRefused].
  Future<TaskStatusKind> complete(CompletionInput input);

  /// `note` : texte brut facultatif, 280 caractères au plus (`TaskEntryDto.note`).
  Future<void> postpone(
      {required String batchId, required String taskKey, required String newDate, required String reason, String? note});

  /// Jamais appelé pour une tâche critique ; le moteur la refuserait aussi (`critique`).
  Future<void> cancel({required String batchId, required String taskKey, required String reason, String? note});

  /// Nouvelle version proposée : passer (true) ou garder l'actuelle (false). Lève si non enregistré.
  Future<void> answerVersion({required String batchId, required bool accept});
}

/// Tant que le socle n'est pas branché : aucun parcours reçu (état M11 honnête, pas de fausse donnée). Toute écriture
/// échoue : rien n'est enregistré, l'écran le dit.
class UnavailableParcoursRepository implements ParcoursRepository {
  const UnavailableParcoursRepository();

  static const _no = ParcoursRefused('indisponible');

  @override
  Future<CatalogueView> catalogue(String batchId) async => const CatalogueView(status: CatalogueStatus.notReceived);

  @override
  Future<StartPreview> preview({required String batchId, required String ref, String? startDate, String? targetDate}) =>
      Future.error(_no);

  @override
  Future<void> start(
          {required String batchId, required String ref, String? startDate, String? targetDate, required int count}) =>
      Future.error(_no);

  @override
  Future<void> skip(String batchId) => Future.error(_no);

  @override
  Stream<PlanView> watchPlan(String batchId) => Stream.error(_no);

  @override
  Future<PlanTask?> task(String batchId, String taskKey) async => null;

  @override
  Future<TaskStatusKind> complete(CompletionInput input) => Future.error(_no);

  @override
  Future<void> postpone(
          {required String batchId, required String taskKey, required String newDate, required String reason, String? note}) =>
      Future.error(_no);

  @override
  Future<void> cancel({required String batchId, required String taskKey, required String reason, String? note}) =>
      Future.error(_no);

  @override
  Future<void> answerVersion({required String batchId, required bool accept}) => Future.error(_no);
}

final parcoursRepositoryProvider = Provider<ParcoursRepository>((ref) => const UnavailableParcoursRepository());

/// Date métier du jour dans le fuseau du pays : le socle la fournit (jamais l'horloge de l'écran).
final parcoursTodayProvider = Provider<String>((ref) => Dates.today());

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
    .family<StartPreview, ({String batchId, String ref, String? startDate, String? targetDate})>((ref, a) => ref
        .watch(parcoursRepositoryProvider)
        .preview(batchId: a.batchId, ref: a.ref, startDate: a.startDate, targetDate: a.targetDate));

/// Les routes des réglages, de la situation de départ, des tâches personnelles et des résultats (ME-PARC-02) sont
/// montées (les routes existent toujours) mais ce drapeau reste FAUX par défaut : le socle MS-PARC-01 le passera à vrai
/// quand il branchera le dépôt réel `ParcoursAdjustRepository` ; faux, ni onglets ni liens ne mènent à un écran vide.
final parcoursAdjustRoutesProvider = Provider<bool>((ref) => false);
