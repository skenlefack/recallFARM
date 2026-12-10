// ME-PARC-02 — modèles de vue des réglages du lot (M08), de la situation de départ (M09) et des résultats (M10).
// Aucune règle métier ici : le moteur (ENGINES.md §9.4) accepte ou refuse, le dépôt livre ces modèles ; l'écran
// n'affiche que ce qu'il reçoit. Montants : entier en unité mineure + devise du pack, jamais un flottant.
import 'parcours_models.dart';

enum SettingKind { number, money, date }

/// Pourquoi un réglage ne se change pas (ou se change) : vient du moteur et du verrou de la Structure.
enum SettingAccess { adjustable, lockedByOrg, frozen, fixed }

/// Une ligne de réglage. `value` : nombre, ou montant en unité mineure quand `kind == money`.
class SettingItem {
  const SettingItem({
    required this.code,
    required this.label,
    required this.kind,
    required this.access,
    this.unit = '',
    this.currency,
    this.minorUnit = 0,
    this.value,
    this.dateValue,
    this.min,
    this.max,
    this.step = 1,
    this.defaultValue,
    this.adjusted = false,
    this.lockedBy,
    this.hasRealisation = false,
    this.minDate,
    this.maxDate,
  });

  final String code;
  final String label;
  final SettingKind kind;
  final SettingAccess access;

  /// « jours », « kg » : vient du pack.
  final String unit;

  /// Devise ISO 4217 du pack (jamais « FCFA » en dur) et son nombre de décimales.
  final String? currency;
  final int minorUnit;
  final num? value;

  /// Date métier YYYY-MM-DD quand `kind == date`.
  final String? dateValue;

  /// Bornes du parcours (même unité que `value`).
  final num? min;
  final num? max;

  /// Pas du « + » et du « − » (même unité que `value`).
  final num step;
  final num? defaultValue;

  /// Valeur différente de celle du parcours : étiquette « Ajusté par vous ».
  final bool adjusted;

  /// Nom de la Structure qui a verrouillé le réglage (`lockedByOrg`).
  final String? lockedBy;

  /// Date de démarrage : au moins une réalisation existe. L'écran en déduit le
  /// figement par `startDateFreeze` (start_date_rule.dart), une seule règle facile à changer (Q-PARC-21).
  final bool hasRealisation;

  /// Bornes de la date de démarrage (D-17 P-12 : −30 / +90 jours autour de l'origine).
  final String? minDate;
  final String? maxDate;
}

/// Raison pour laquelle la date de démarrage ne bouge plus (D-17 P-12, ENGINES.md §9.4 `start_date` refus `fige`).
enum StartDateFreeze { none, realisation }

/// Aperçu fourni par le moteur AVANT de valider une nouvelle date de démarrage : avancer la date peut fermer des
/// fenêtres encore ouvertes (Q-PARC-21). Libellés des tâches concernées, vide si rien ne ferme.
class StartDatePreview {
  const StartDatePreview({this.closingTasks = const []});
  final List<String> closingTasks;
}

/// Fenêtre de tâche (avant / après la date prévue, en jours), ajustable dans les bornes du parcours.
class TaskWindowItem {
  const TaskWindowItem({
    required this.code,
    required this.title,
    required this.beforeDays,
    required this.afterDays,
    this.adjustable = true,
    this.adjusted = false,
    this.maxBefore = 0,
    this.maxAfter = 0,
    this.critical = false,
  });

  final String code;
  final String title;
  final int beforeDays;
  final int afterDays;

  /// Faux pour une tâche indispensable, sanitaire ou sans `window_adjust` : le moteur refuse (`non_ajustable`).
  final bool adjustable;
  final bool adjusted;
  final int maxBefore;
  final int maxAfter;
  final bool critical;
}

/// Rappel d'une tâche : coupé ou non ; jamais coupable pour une tâche indispensable (`farm_can_disable: false`).
class ReminderItem {
  const ReminderItem({
    required this.code,
    required this.title,
    required this.detail,
    required this.enabled,
    this.canDisable = true,
  });

  final String code;
  final String title;

  /// « Message dans l'application, la veille ».
  final String detail;
  final bool enabled;
  final bool canDisable;
}

enum AdjustType { param, startDate, taskWindow, taskAdd, taskRemove, reminderOff, reminderOn, milestone, revert }

/// Entrée du journal « ajusté par la ferme » (ajout seul ; le retour arrière ajoute une entrée `revert`).
class JournalEntryView {
  const JournalEntryView({
    required this.id,
    required this.type,
    required this.label,
    required this.date,
    this.fromText,
    this.toText,
    this.accepted = true,
    this.reason,
    this.canRevert = false,
    this.reverted = false,
  });

  final String id;
  final AdjustType type;

  /// Réglage ou tâche concernés, texte du pack.
  final String label;
  final String? fromText;
  final String? toText;

  /// Date métier de l'ajustement.
  final String date;
  final bool accepted;

  /// Raison du refus du moteur quand `accepted` est faux.
  final String? reason;
  final bool canRevert;
  final bool reverted;
}

class SettingsView {
  const SettingsView({
    required this.batchTitle,
    required this.subtitle,
    this.items = const [],
    this.windows = const [],
    this.reminders = const [],
    this.journal = const [],
    this.personalCount = 0,
  });

  final String batchTitle;
  final String subtitle;
  final List<SettingItem> items;
  final List<TaskWindowItem> windows;
  final List<ReminderItem> reminders;
  final List<JournalEntryView> journal;
  final int personalCount;

  int get acceptedChanges => journal.where((e) => e.accepted && !e.reverted && e.type != AdjustType.revert).length;
}

/// Réponse du moteur à un ajustement : accepté, ou refusé avec la raison du contrat (`hors_bornes`, `fige`,
/// `verrouille_structure`, `non_ajustable`, `doublon`, `limite`, `jalon`, `revert_invalide`, …).
class AdjustOutcome {
  const AdjustOutcome.accepted()
      : accepted = true,
        reason = null;
  const AdjustOutcome.refused(String this.reason) : accepted = false;

  final bool accepted;
  final String? reason;
}

class ResetOutcome {
  const ResetOutcome({required this.reverted, this.refused = 0});
  final int reverted;
  final int refused;
}

// ---------------------------------------------------------------------------------------------------------------
// Tâches personnelles

class PersonalTaskItem {
  const PersonalTaskItem({required this.code, required this.label, required this.schedule});
  final String code;
  final String label;

  /// « Tous les 7 jours » ou « Le 18 déc. » : mis en forme par le dépôt (jour du parcours).
  final String schedule;
}

class PersonalTasksView {
  const PersonalTasksView({
    this.tasks = const [],
    this.maxTasks = 20,
    this.maxLabel = 280,
    this.maxWindow = 30,
  });
  final List<PersonalTaskItem> tasks;
  final int maxTasks;
  final int maxLabel;
  final int maxWindow;
}

class PersonalTaskInput {
  const PersonalTaskInput({required this.label, this.date, this.everyDays, this.windowDays = 0});
  final String label;

  /// Une seule fois, à cette date métier (le dépôt la convertit en jour du parcours).
  final String? date;

  /// Ou tous les N jours.
  final int? everyDays;
  final int windowDays;
}

// ---------------------------------------------------------------------------------------------------------------
// Situation de départ (M09) : formulaire `farm_baseline` du pack de la filière, aucune question en dur.

enum BaselineFieldKind { number, money }

class BaselineField {
  const BaselineField({
    required this.code,
    required this.label,
    required this.kind,
    this.unit = '',
    this.currency,
    this.minorUnit = 0,
    this.hint,
    this.min,
    this.max,
    this.value,
    this.unknown = false,
  });

  final String code;
  final String label;
  final BaselineFieldKind kind;
  final String unit;
  final String? currency;
  final int minorUnit;

  /// « Après poussins, aliment et soins. »
  final String? hint;
  final num? min;
  final num? max;

  /// Réponse déjà enregistrée (montant en unité mineure).
  final num? value;
  final bool unknown;
}

class BaselineForm {
  const BaselineForm({required this.title, required this.subtitle, this.fields = const []});
  final String title;

  /// « Avant RecallFarm · poulets de chair »
  final String subtitle;
  final List<BaselineField> fields;
}

class BaselineSaveResult {
  const BaselineSaveResult.saved()
      : accepted = true,
        fieldErrors = const {};
  const BaselineSaveResult.refused(this.fieldErrors) : accepted = false;
  final bool accepted;

  /// code du champ -> raison (`hors_bornes`, `type`, …).
  final Map<String, String> fieldErrors;
}

// ---------------------------------------------------------------------------------------------------------------
// Résultats (M10)

enum ImpactEvolution { amelioration, stable, degradation, inconnu }

enum ImpactGap { atteint, proche, ecart, inconnu }

/// Un indicateur. `before`, `now`, `target` : nombre, ou montant en unité mineure quand `isMoney`.
class ImpactRow {
  const ImpactRow({
    required this.kpi,
    required this.label,
    this.unit = '',
    this.currency,
    this.minorUnit = 0,
    this.higherIsBetter = true,
    this.before,
    this.now,
    this.target,
    this.evolution = ImpactEvolution.inconnu,
    this.gap = ImpactGap.inconnu,
    this.digits = 2,
  });

  final String kpi;
  final String label;
  final String unit;
  final String? currency;
  final int minorUnit;

  /// `direction: max` du contrat : plus haut = mieux (objectif « ≥ ») ; sinon objectif « ≤ ».
  final bool higherIsBetter;
  final num? before;
  final num? now;
  final num? target;
  final ImpactEvolution evolution;
  final ImpactGap gap;
  final int digits;

  bool get isMoney => currency != null;
}

class ExecutionSummary {
  const ExecutionSummary({
    this.byStatus = const {},
    this.onTimeBp,
    this.lateMeanTenths,
    this.criticalMissed = const [],
    this.adjusted = 0,
  });

  /// Compte par statut tel que la ferme le lit (le dépôt sépare « En retard » de « Pas faite »).
  final Map<TaskStatusKind, int> byStatus;

  /// Taux dans les délais en points de base (8400 = 84 %), nul s'il n'y a rien à mesurer.
  final int? onTimeBp;

  /// Retard moyen en dixièmes de jour (15 = 1,5 j).
  final int? lateMeanTenths;

  /// Libellés des tâches indispensables pas faites.
  final List<String> criticalMissed;
  final int adjusted;

  int get total => byStatus.values.fold(0, (a, b) => a + b);
}

class ImpactView {
  const ImpactView({
    this.batchTitle = '',
    this.subtitle = '',
    this.hasBaseline = false,
    this.cyclesClosed = 0,
    this.sinceStart = const [],
    this.batchVsTarget = const [],
    this.provisionalDay,
    this.execution = const ExecutionSummary(),
  });

  /// « Bande B03 » et « Poulet de chair en 45 jours · 979 oiseaux » : mêmes en-têtes que le plan.
  final String batchTitle;
  final String subtitle;
  final bool hasBaseline;
  final int cyclesClosed;

  /// « Depuis RecallFarm » : avant / maintenant.
  final List<ImpactRow> sinceStart;

  /// « Cette bande, par rapport au parcours » : réel / objectif.
  final List<ImpactRow> batchVsTarget;

  /// Jour du parcours quand la bande est en cours (valeurs provisoires).
  final int? provisionalDay;
  final ExecutionSummary execution;
}
