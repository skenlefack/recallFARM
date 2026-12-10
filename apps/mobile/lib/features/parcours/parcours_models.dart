// ME-PARC-01 — modèles de vue des écrans parcours. Aucune règle de statut ici : le moteur (MP-PARC-02) calcule, le
// dépôt (MS-PARC-01) livre ces modèles ; l'écran n'affiche que ce qu'il reçoit.
import '../../core/util/dates.dart';

/// Statut tel que la ferme le lit (notes UX : mot + icône). Venu du moteur : `status` + `rattrapable` (contrat
/// `TaskOccurrence`) ; la correspondance ci-dessous ne fait que nommer, elle ne calcule rien.
enum TaskStatusKind { aVenir, aFaire, enRetard, reportee, faiteATemps, faiteEnRetard, pasFaite, annulee, sansObjet }

TaskStatusKind taskStatusKindOf(String engineStatus, {bool rattrapable = false}) {
  switch (engineStatus) {
    case 'a_venir':
      return TaskStatusKind.aVenir;
    case 'en_cours':
      return TaskStatusKind.aFaire;
    case 'reportee':
      return TaskStatusKind.reportee;
    case 'realisee_dans_les_delais':
      return TaskStatusKind.faiteATemps;
    case 'realisee_hors_delais':
      return TaskStatusKind.faiteEnRetard;
    case 'non_realisee':
      return rattrapable ? TaskStatusKind.enRetard : TaskStatusKind.pasFaite;
    case 'annulee':
      return TaskStatusKind.annulee;
    case 'sans_objet':
      return TaskStatusKind.sansObjet;
  }
  throw ArgumentError.value(engineStatus, 'engineStatus', 'statut inconnu du contrat');
}

/// Liste fermée du champ `difficulte` (P-13).
enum Difficulty { facile, moyen, exigeant }

enum ExpertQuality { veterinaire, zootechnicien }

class ValidatedBy {
  const ValidatedBy({this.name, required this.quality});

  /// Nul sans accord de diffusion : on n'affiche alors que la qualité (P-13).
  final String? name;
  final ExpertQuality quality;
}

class ParcoursOption {
  const ParcoursOption({
    required this.ref,
    required this.title,
    required this.durationDays,
    this.marginMinor,
    this.currency,
    required this.currencyMinorUnit,
    this.anchor = ParcoursAnchor.debut,
    this.marginBasisCountryAverage = true,
    this.subjectNoun = '',
    this.difficulty,
    this.validatedBy,
    this.orgName,
    this.orgAdapted = false,
  });

  /// Référence du parcours (code, version) : opaque pour l'écran.
  final String ref;
  final String title;
  final int durationDays;

  /// Marge par sujet en unité mineure (`budget_preview.margin_per_subject`), nulle si absente.
  final int? marginMinor;
  final String? currency;
  final int? currencyMinorUnit;
  final ParcoursAnchor anchor;

  /// `price_basis == prix_moyens_pays` : « ≈ » et mention « prix moyens du pays » (P-13).
  final bool marginBasisCountryAverage;

  /// « poulet » : vient du pack, jamais du code.
  final String subjectNoun;
  final Difficulty? difficulty;
  final ValidatedBy? validatedBy;

  /// Parcours d'une coopérative (nom de la structure) ; `orgAdapted` quand elle a adapté un parcours global.
  final String? orgName;
  final bool orgAdapted;

  bool get isOrg => orgName != null;
}

/// `CatalogueEntry.anchor` : `debut` = la ferme donne la date de départ ; `cible` = elle donne la date visée et le
/// jour 0 en découle (ENGINES.md §9.13 `startFromTarget`, calculé par le moteur, jamais ici).
enum ParcoursAnchor { debut, cible }

enum CatalogueStatus { ok, empty, notReceived }

class CatalogueView {
  const CatalogueView({
    required this.status,
    this.batchLabel = '',
    this.options = const [],
  });

  final CatalogueStatus status;

  /// « Nouvelle bande B03 · poulets de chair »
  final String batchLabel;
  final List<ParcoursOption> options;
}

class StartPreview {
  const StartPreview({
    required this.parcoursTitle,
    required this.batchLabel,
    required this.phaseNames,
    required this.taskCount,
    required this.criticalCount,
    this.firstTaskTitle,
    this.firstTaskDate,
    this.subjectNoun = '',
    this.anchor = ParcoursAnchor.debut,
    this.day0Date,
    this.minStartOffsetDays = -30,
    this.maxStartOffsetDays = 90,
  });

  final String parcoursTitle;
  final String batchLabel;
  final List<String> phaseNames;
  final int taskCount;
  final int criticalCount;
  final String? firstTaskTitle;
  final String? firstTaskDate;
  final String subjectNoun;
  final ParcoursAnchor anchor;

  /// Jour 0 calculé par le moteur (pour une ancre `cible` : date visée moins `anchor.target_day`).
  final String? day0Date;

  /// Bornes de la date de démarrage (D-17 P-12 : −30 / +90 jours).
  final int minStartOffsetDays;
  final int maxStartOffsetDays;
}

enum MeasureKind { number }

class MeasureSpec {
  const MeasureSpec({
    required this.label,
    this.unit = '',
    this.kind = MeasureKind.number,
    this.required = false,
    this.suggested,
    this.hint,
    this.linkLabel,
  });

  /// « Oiseaux vaccinés »
  final String label;
  final String unit;
  final MeasureKind kind;
  final bool required;
  final String? suggested;
  final String? hint;

  /// Où la mesure est aussi notée (« les soins de la bande »).
  final String? linkLabel;
}

class ReasonOption {
  const ReasonOption(this.code, this.label);
  final String code;
  final String label;
}

class PlanTask {
  const PlanTask({
    required this.key,
    required this.title,
    required this.status,
    required this.dueDate,
    required this.windowStart,
    required this.windowEnd,
    this.critical = false,
    this.adjusted = false,
    this.personal = false,
    this.hint,
    this.reportedTo,
    this.reason,
    this.doneNote,
    this.instruction,
    this.measure,
    this.postponeReasons = const [],
    this.cancelReasons = const [],
    this.vetName,
    this.vetPhone,
    required this.canComplete,
    required this.canPostpone,
    required this.canCancel,
    this.postponeFrom,
    this.postponeTo,
    this.batchLabel = '',
    this.observationExample,
    this.ecartDays,
    this.postponed = false,
  });

  final String key;
  final String title;
  final TaskStatusKind status;
  final String dueDate;
  final String windowStart;
  final String windowEnd;
  final bool critical;
  final bool adjusted;
  final bool personal;

  /// « eau sans chlore »
  final String? hint;
  final String? reportedTo;
  final String? reason;

  /// « 31 °C noté à 7 h 10 »
  final String? doneNote;
  final String? instruction;
  final MeasureSpec? measure;
  final List<ReasonOption> postponeReasons;
  final List<ReasonOption> cancelReasons;
  final String? vetName;
  final String? vetPhone;

  /// Actions permises maintenant, fournies par le dépôt (sur le modèle de `allowed_actions`) : l'écran les lit, il
  /// ne déduit rien du statut. Une tâche `reportee` reste ouvrable ; une `Pas faite` ne l'est plus.
  final bool canComplete;
  final bool canPostpone;
  final bool canCancel;

  /// Plage de dates de report calculée par le moteur : `postponeFrom` = max(demain, début de fenêtre) ;
  /// `postponeTo` = fin de fenêtre (critique) ou `day0 + duration_days - 1` (autre).
  final String? postponeFrom;
  final String? postponeTo;

  /// Nom du lot (groupe du pack) : « Bande B03 ».
  final String batchLabel;

  /// « Ex. : vaccin bien bu en 1 h 30 » (pack).
  final String? observationExample;

  /// `ecart_jours` du moteur : 0 dans la fenêtre, négatif avant, positif après.
  final int? ecartDays;

  /// La tâche a été reportée (`reportee` du moteur) même si son statut est redevenu « À faire ».
  final bool postponed;

  bool get isActionable => canComplete || canPostpone || canCancel;
}

class PlanPhase {
  const PlanPhase(this.name, this.state, {this.startsInDays});
  final String name;
  final PhaseState state;
  final int? startsInDays;
}

enum PhaseState { done, current, next, later }

enum AlertSeverity { warning, critical }

class PlanAlert {
  const PlanAlert({required this.title, required this.detail, this.severity = AlertSeverity.warning});
  final String title;
  final String detail;
  final AlertSeverity severity;
}

enum NoticeKind { settingRefused, newVersion, sanitaryChange, paused }

/// Message du moteur ou de la structure en tête du plan (M12) ; les valeurs viennent du dépôt.
class PlanNotice {
  const PlanNotice(this.kind, [this.params = const {}]);
  final NoticeKind kind;
  final Map<String, String> params;
}

class PlanView {
  const PlanView({
    required this.batchTitle,
    required this.subtitle,
    required this.today,
    required this.dayNumber,
    required this.totalDays,
    required this.phases,
    required this.phaseName,
    this.phaseTip,
    this.alerts = const [],
    this.notices = const [],
    this.overdue = const [],
    this.todayTasks = const [],
    this.upcoming = const [],
  });

  /// « Bande B03 »
  final String batchTitle;

  /// « Poulet de chair en 45 jours · 979 oiseaux »
  final String subtitle;

  /// Date métier du jour (fuseau du pays).
  final String today;
  final int dayNumber;
  final int totalDays;
  final List<PlanPhase> phases;
  final String phaseName;
  final String? phaseTip;
  final List<PlanAlert> alerts;
  final List<PlanNotice> notices;
  final List<PlanTask> overdue;
  final List<PlanTask> todayTasks;

  /// Toutes les tâches à venir, par date ; l'écran n'en montre que 7 jours puis « Voir tout ».
  final List<PlanTask> upcoming;
}

class CompletionInput {
  const CompletionInput({
    required this.batchId,
    required this.taskKey,
    required this.doneDate,
    this.measure,
    this.observation,
    this.photo,
  });
  final String batchId;
  final String taskKey;
  final String doneDate;
  final num? measure;
  final String? observation;
  final ProofPhoto? photo;
}

/// Photo de preuve déjà compressée sur le téléphone (≤ 300 Ko), envoyée au retour du réseau (P-13).
class ProofPhoto {
  const ProofPhoto({required this.localPath, required this.sizeBytes});
  final String localPath;
  final int sizeBytes;
}

const int kProofPhotoMaxBytes = 300 * 1024;

/// Refus du moteur, du verrou ou du serveur ; `code` = ceux d'ENGINES.md §9.4 / §9.6 et du contrat (verrouille_structure,
/// report_hors_bornes, critique, statut_inactif, motif_requis, date_future, antidate, avant_demarrage, fige, limite,
/// hors_bornes, date_invalide...).
class ParcoursRefused implements Exception {
  const ParcoursRefused(this.code);
  final String code;
  @override
  String toString() => 'ParcoursRefused($code)';
}

/// Dates proposées pour reporter : de `from` à `to` (plage calculée par le moteur), au plus `max` puces.
List<String> postponeDates({required String from, required String to, int max = 4}) {
  final out = <String>[];
  var d = from;
  while (out.length < max && d.compareTo(to) <= 0) {
    out.add(d);
    d = Dates.addDays(d, 1);
  }
  return out;
}
