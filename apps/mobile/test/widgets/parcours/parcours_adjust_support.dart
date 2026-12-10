// ME-PARC-02 — dépôt factice des réglages, de la situation de départ et des résultats : données réalistes du poulet
// de chair 45 j (lot B03, 10 déc. 2026). Le factice imite le REFUS du moteur (bornes, verrou, rappel d'une tâche
// indispensable) pour que les tests prouvent ce que l'écran affiche de la réponse ; la règle elle-même est testée
// avec les vecteurs du moteur côté socle.
import 'dart:async';

import 'package:recallfarm/features/parcours/parcours_adjust_models.dart';
import 'package:recallfarm/features/parcours/parcours_adjust_repository.dart';
import 'package:recallfarm/features/parcours/parcours_models.dart';

SettingItem itemAge({int value = 42, bool adjusted = true}) => SettingItem(
      code: 'age_vente',
      label: 'Âge de vente',
      kind: SettingKind.number,
      access: SettingAccess.adjustable,
      unit: 'jours',
      value: value,
      min: 35,
      max: 56,
      defaultValue: 45,
      adjusted: adjusted,
    );

SettingItem itemPrixVente({int value = 5000}) => SettingItem(
      code: 'prix_vente',
      label: "Prix de vente d'un poulet",
      kind: SettingKind.money,
      access: SettingAccess.adjustable,
      currency: 'XAF',
      value: value,
      min: 1500,
      max: 7000,
      step: 500,
    );

SettingItem itemPrixPoussin({int value = 500}) => SettingItem(
      code: 'prix_poussin',
      label: "Prix d'un poussin",
      kind: SettingKind.money,
      access: SettingAccess.adjustable,
      currency: 'XAF',
      value: value,
      min: 200,
      max: 1500,
      step: 50,
    );

const itemVide = SettingItem(
  code: 'vide_sanitaire',
  label: 'Durée du vide sanitaire',
  kind: SettingKind.number,
  access: SettingAccess.lockedByOrg,
  unit: 'jours',
  value: 21,
  lockedBy: 'Coop. avicole de Mfou',
);

SettingItem itemDate({bool hasRealisation = true}) => SettingItem(
      code: 'start_date',
      label: "Date d'arrivée des poussins",
      kind: SettingKind.date,
      access: SettingAccess.adjustable,
      dateValue: '2026-11-30',
      minDate: '2026-10-31',
      maxDate: '2027-02-28',
      hasRealisation: hasRealisation,
    );

const itemAliment = SettingItem(
  code: 'aliment_par_oiseau',
  label: 'Aliment par oiseau',
  kind: SettingKind.number,
  access: SettingAccess.fixed,
  unit: 'kg',
  value: 4.25,
);

SettingsView settingsB03({
  List<SettingItem>? items,
  List<ReminderItem>? reminders,
  List<TaskWindowItem>? windows,
  List<JournalEntryView>? journal,
  int personalCount = 0,
}) =>
    SettingsView(
      batchTitle: 'Lot B03',
      subtitle: 'Poulet de chair en 45 jours · 979 oiseaux',
      items: items ?? [itemAge(), itemPrixVente(), itemPrixPoussin(), itemVide, itemDate(), itemAliment],
      reminders: reminders ??
          const [
            ReminderItem(code: 'pesee', title: 'Rappel de pesée', detail: "Message dans l'application, la veille", enabled: true),
            ReminderItem(
                code: 'gumboro', title: 'Rappels des vaccins', detail: "Message dans l'application", enabled: true, canDisable: false),
          ],
      windows: windows ??
          const [
            TaskWindowItem(code: 'pesee', title: 'Peser 10 oiseaux', beforeDays: 1, afterDays: 2, maxBefore: 3, maxAfter: 3),
            TaskWindowItem(
                code: 'gumboro', title: 'Vaccin Gumboro dans l\'eau', beforeDays: 2, afterDays: 4, adjustable: false, critical: true),
          ],
      journal: journal ??
          const [
            JournalEntryView(
              id: 'e2',
              type: AdjustType.param,
              label: 'Âge de vente',
              fromText: '45 jours',
              toText: '42 jours',
              date: '2026-12-08',
              canRevert: true,
            ),
            JournalEntryView(
              id: 'e1',
              type: AdjustType.reminderOff,
              label: 'Rappel de pesée',
              date: '2026-12-02',
              canRevert: true,
            ),
          ],
      personalCount: personalCount,
    );

BaselineForm baselinePoulet({num? deaths, bool unknownMargin = false}) => BaselineForm(
      title: "Vos lots d'avant",
      subtitle: 'Avant RecallFarm · poulets de chair',
      fields: [
        BaselineField(code: 'morts_sur_100', label: 'Sur 100 poussins, combien mouraient ?', kind: BaselineFieldKind.number, unit: 'poussins', min: 0, max: 100, value: deaths),
        const BaselineField(code: 'poids_vente', label: "Poids d'un poulet à la vente", kind: BaselineFieldKind.number, unit: 'kg', min: 0.3, max: 6),
        const BaselineField(code: 'age_vente', label: 'Âge à la vente', kind: BaselineFieldKind.number, unit: 'jours', min: 20, max: 200),
        BaselineField(
          code: 'gain_par_sujet',
          label: 'Ce qui vous restait par poulet vendu',
          kind: BaselineFieldKind.money,
          currency: 'XAF',
          hint: 'Après poussins, aliment et soins.',
          min: -100000,
          max: 100000,
          unknown: unknownMargin,
        ),
        const BaselineField(code: 'bandes_par_an', label: 'Bandes par an', kind: BaselineFieldKind.number, unit: 'bandes', min: 0, max: 24),
      ],
    );

ImpactView impactB03({bool baseline = true, int cycles = 2, int criticalMissed = 1, bool provisional = true}) => ImpactView(
      batchTitle: 'Lot B03',
      subtitle: 'Poulet de chair en 45 jours · 979 oiseaux',
      hasBaseline: baseline,
      cyclesClosed: baseline ? cycles : 0,
      provisionalDay: provisional ? 10 : null,
      sinceStart: const [
        ImpactRow(kpi: 'morts', label: 'Morts sur 100 poussins', before: 8, now: 4.2, higherIsBetter: false, evolution: ImpactEvolution.amelioration),
        ImpactRow(kpi: 'poids_vente', label: 'Poids à la vente', unit: 'kg', before: 1.9, now: 2.3, evolution: ImpactEvolution.amelioration),
        ImpactRow(kpi: 'gain', label: 'Gain par poulet', currency: 'XAF', before: 150, now: 259, evolution: ImpactEvolution.amelioration),
      ],
      batchVsTarget: const [
        ImpactRow(kpi: 'poids_moyen', label: 'Poids moyen', unit: 'g', now: 262, target: 300, gap: ImpactGap.proche),
        ImpactRow(kpi: 'morts_pct', label: 'Morts', unit: '%', now: 2.1, target: 1.6, higherIsBetter: false, gap: ImpactGap.ecart),
      ],
      execution: ExecutionSummary(
        byStatus: const {
          TaskStatusKind.aVenir: 211,
          TaskStatusKind.aFaire: 3,
          TaskStatusKind.faiteATemps: 31,
          TaskStatusKind.faiteEnRetard: 4,
          TaskStatusKind.pasFaite: 2,
          TaskStatusKind.annulee: 1,
          TaskStatusKind.reportee: 1,
          TaskStatusKind.sansObjet: 0,
        },
        onTimeBp: 8400,
        lateMeanTenths: 15,
        criticalMissed: criticalMissed == 0 ? const [] : const ['Désinfection du pédiluve du 4 déc.'],
        adjusted: 3,
      ),
    );

class FakeAdjustRepository implements ParcoursAdjustRepository {
  FakeAdjustRepository({
    SettingsView? settings,
    ImpactView? impact,
    BaselineForm? baseline,
    PersonalTasksView? personal,
  })  : settings = settings ?? settingsB03(),
        impactView = impact ?? impactB03(),
        baseline = baseline ?? baselinePoulet(),
        personal = personal ?? const PersonalTasksView(tasks: [PersonalTaskItem(code: 'f_chaux', label: 'Passer la chaux aux abords', schedule: 'Tous les 7 jours')]);

  SettingsView settings;
  ImpactView impactView;
  BaselineForm baseline;
  PersonalTasksView personal;
  final calls = <String>[];
  Map<String, num?>? savedBaseline;
  PersonalTaskInput? lastPersonal;

  bool resetFails = false;
  int resetCount = 2;
  int resetRefused = 0;

  /// Raison imposée au prochain ajustement (verrou posé entre-temps, jalon…).
  String? refuseNext;
  Map<String, String>? baselineErrors;
  final _ctl = StreamController<SettingsView>.broadcast();

  void _emit() => _ctl.add(settings);

  @override
  Stream<SettingsView> watchSettings(String batchId) async* {
    yield settings;
    yield* _ctl.stream;
  }

  AdjustOutcome? _forced() {
    final r = refuseNext;
    refuseNext = null;
    return r == null ? null : AdjustOutcome.refused(r);
  }

  @override
  Future<AdjustOutcome> setParam(String batchId, String code, num value) async {
    calls.add('param:$code:$value');
    final forced = _forced();
    if (forced != null) return forced;
    final item = settings.items.firstWhere((i) => i.code == code);
    if (item.access == SettingAccess.lockedByOrg) return const AdjustOutcome.refused('verrouille_structure');
    if (item.access != SettingAccess.adjustable) return const AdjustOutcome.refused('non_ajustable');
    if ((item.max != null && value > item.max!) || (item.min != null && value < item.min!)) {
      return const AdjustOutcome.refused('hors_bornes');
    }
    settings = SettingsView(
      batchTitle: settings.batchTitle,
      subtitle: settings.subtitle,
      items: [
        for (final i in settings.items)
          i.code == code
              ? SettingItem(
                  code: i.code, label: i.label, kind: i.kind, access: i.access, unit: i.unit, currency: i.currency,
                  minorUnit: i.minorUnit, value: value, min: i.min, max: i.max, step: i.step, defaultValue: i.defaultValue,
                  adjusted: value != i.defaultValue)
              : i,
      ],
      windows: settings.windows,
      reminders: settings.reminders,
      journal: settings.journal,
      personalCount: settings.personalCount,
    );
    _emit();
    return const AdjustOutcome.accepted();
  }

  /// Tâches dont la fenêtre se fermerait avec la date proposée (aperçu du moteur).
  List<String> closingOnDateChange = const [];

  @override
  Future<StartDatePreview> previewStartDate(String batchId, String date) async {
    calls.add('preview:$date');
    return StartDatePreview(closingTasks: closingOnDateChange);
  }

  @override
  Future<AdjustOutcome> setStartDate(String batchId, String date) async {
    calls.add('date:$date');
    return _forced() ?? const AdjustOutcome.accepted();
  }

  @override
  Future<AdjustOutcome> setWindow(String batchId, String taskCode, {required int beforeDays, required int afterDays}) async {
    calls.add('window:$taskCode:$beforeDays:$afterDays');
    return _forced() ?? const AdjustOutcome.accepted();
  }

  @override
  Future<AdjustOutcome> setReminder(String batchId, String taskCode, bool enabled) async {
    calls.add('reminder:$taskCode:$enabled');
    final forced = _forced();
    if (forced != null) return forced;
    final r = settings.reminders.firstWhere((x) => x.code == taskCode);
    if (!r.canDisable && !enabled) return const AdjustOutcome.refused('non_ajustable');
    settings = SettingsView(
      batchTitle: settings.batchTitle,
      subtitle: settings.subtitle,
      items: settings.items,
      windows: settings.windows,
      reminders: [
        for (final x in settings.reminders)
          x.code == taskCode ? ReminderItem(code: x.code, title: x.title, detail: x.detail, enabled: enabled, canDisable: x.canDisable) : x,
      ],
      journal: settings.journal,
      personalCount: settings.personalCount,
    );
    _emit();
    return const AdjustOutcome.accepted();
  }

  @override
  Future<AdjustOutcome> revert(String batchId, String entryId) async {
    calls.add('revert:$entryId');
    return _forced() ?? const AdjustOutcome.accepted();
  }

  @override
  Future<ResetOutcome> resetToParcours(String batchId) async {
    calls.add('reset');
    if (resetFails) throw Exception('reset');
    return ResetOutcome(reverted: resetCount, refused: resetRefused);
  }

  @override
  Future<PersonalTasksView> personalTasks(String batchId) async => personal;

  @override
  Future<AdjustOutcome> addPersonalTask(String batchId, PersonalTaskInput input) async {
    calls.add('personal:${input.label}');
    lastPersonal = input;
    return _forced() ?? const AdjustOutcome.accepted();
  }

  @override
  Future<AdjustOutcome> removePersonalTask(String batchId, String code) async {
    calls.add('personal_remove:$code');
    personal = const PersonalTasksView();
    return const AdjustOutcome.accepted();
  }

  @override
  Future<BaselineForm> baselineForm(String batchId) async => baseline;

  @override
  Future<BaselineSaveResult> saveBaseline(String batchId, Map<String, num?> answers) async {
    calls.add('baseline');
    savedBaseline = answers;
    final e = baselineErrors;
    return e == null ? const BaselineSaveResult.saved() : BaselineSaveResult.refused(e);
  }

  @override
  Future<ImpactView> impact(String batchId) async => impactView;
}
