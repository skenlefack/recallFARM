// ME-PARC-01 — support des tests d'écrans parcours : dépôt factice (données réalistes du poulet de chair 45 j,
// lot B03, 10 déc. 2026) et amorçage d'un écran dans le vrai tableau de routes parcours.
// Le dépôt factice joue le rôle du moteur : c'est lui (jamais l'écran) qui décide des actions permises.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:recallfarm/core/theme/app_theme.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/features/parcours/parcours_adjust_repository.dart';
import 'package:recallfarm/features/parcours/parcours_models.dart';
import 'package:recallfarm/features/parcours/parcours_repository.dart';
import 'package:recallfarm/features/parcours/parcours_routes.dart';

import 'parcours_adjust_support.dart';

const kBatch = 'b0000000-0000-4000-8000-000000000003';
const kToday = '2026-12-10';

Future<void> setUpParcours() async {
  await initializeDateFormatting('fr');
  await initializeDateFormatting('en');
  RfType.useBundledFonts = false;
  Dates.clock = () => DateTime(2026, 12, 10, 8, 42);
}

void tearDownParcours() => Dates.clock = DateTime.now;

// Codes EXACTS de l'énumération `reason` du contrat (TaskEntryDto) ; libellés du pack.
const _reasonsPostpone = [
  ReasonOption('produit_indisponible', 'Pas de produit ou de copeaux'),
  ReasonOption('materiel_indisponible', 'Matériel en panne'),
  ReasonOption('avis_veterinaire', 'Avis du vétérinaire'),
];

/// Tâche telle que le dépôt la livre. `open` : le moteur la dit ouvrable (réalisable, reportable, annulable sauf critique).
PlanTask mk(
  String key,
  String title,
  TaskStatusKind status,
  String due, {
  String? windowStart,
  String? windowEnd,
  bool critical = false,
  bool adjusted = false,
  bool? complete,
  bool? postpone,
  bool? cancel,
  String? hint,
  String? reportedTo,
  String? reason,
  String? doneNote,
  int? ecart,
  bool postponed = false,
  String? from,
  String? to,
}) {
  final open = status == TaskStatusKind.aFaire ||
      status == TaskStatusKind.enRetard ||
      status == TaskStatusKind.aVenir ||
      status == TaskStatusKind.reportee;
  final end = windowEnd ?? due;
  return PlanTask(
    key: key,
    title: title,
    status: status,
    dueDate: due,
    windowStart: windowStart ?? due,
    windowEnd: end,
    critical: critical,
    adjusted: adjusted,
    hint: hint,
    reportedTo: reportedTo,
    reason: reason,
    doneNote: doneNote,
    ecartDays: ecart,
    postponed: postponed,
    canComplete: complete ?? open,
    canPostpone: postpone ?? open,
    canCancel: cancel ?? (open && !critical),
    postponeFrom: from ?? '2026-12-11',
    postponeTo: to ?? (critical ? end : '2027-01-14'),
    batchLabel: 'Bande B03',
    postponeReasons: _reasonsPostpone,
    cancelReasons: const [
      ReasonOption('lot_vendu', 'Lot vendu'),
      ReasonOption('deja_fait_ailleurs', 'Déjà fait ailleurs'),
    ],
  );
}

PlanTask taskGumboro({bool critical = true, TaskStatusKind status = TaskStatusKind.aFaire}) => PlanTask(
      key: 'gumboro#1',
      title: 'Vaccin Gumboro dans l\'eau',
      status: status,
      dueDate: '2026-12-10',
      windowStart: '2026-12-08',
      windowEnd: '2026-12-14',
      critical: critical,
      hint: 'eau sans chlore',
      instruction: 'Assoiffez 1 à 2 h. Eau sans chlore. Tout doit être bu en 2 h.',
      measure: const MeasureSpec(
        label: 'Oiseaux vaccinés',
        unit: 'oiseaux',
        required: true,
        suggested: '979',
        hint: 'Effectif du jour : 979.',
        linkLabel: 'les soins de la bande',
      ),
      postponeReasons: const [
        ReasonOption('produit_indisponible', 'Vaccin pas encore reçu'),
        ReasonOption('avis_veterinaire', 'Avis du vétérinaire'),
      ],
      cancelReasons: const [],
      vetName: 'Dr Ngono',
      vetPhone: '+237600000000',
      canComplete: true,
      canPostpone: true,
      canCancel: false, // critique : le dépôt ne permet jamais l'annulation
      postponeFrom: '2026-12-11',
      postponeTo: '2026-12-14',
      batchLabel: 'Bande B03',
      observationExample: 'Ex. : vaccin bien bu en 1 h 30',
    );

PlanTask taskLitiere() => mk('litiere#3', 'Retourner la litière', TaskStatusKind.aFaire, '2026-12-10',
    windowStart: '2026-12-09', windowEnd: '2026-12-12');

/// Tâche reportée : son statut est `reportee` mais elle reste ouvrable (se réalise, se reporte encore).
PlanTask taskReportee() => mk('litiere#4', 'Retourner la litière', TaskStatusKind.reportee, '2026-12-16',
    windowStart: '2026-12-15', windowEnd: '2026-12-18', reportedTo: '2026-12-16', reason: 'pas de copeaux');

PlanView planB03({List<PlanNotice> notices = const [], int upcomingCount = 12}) {
  final upcoming = <PlanTask>[
    mk('u1#1', 'Passer à l\'aliment croissance', TaskStatusKind.aVenir, '2026-12-14'),
    mk('u2#1', 'Peser 10 oiseaux', TaskStatusKind.aVenir, '2026-12-14', adjusted: true),
    taskReportee(),
    for (var i = 0; i < upcomingCount - 3; i++)
      mk('far#$i', 'Contrôle lointain ${i + 1}', TaskStatusKind.aVenir, '2027-01-${(10 + i).toString().padLeft(2, '0')}'),
  ];
  return PlanView(
    batchTitle: 'Bande B03',
    subtitle: 'Poulet de chair en 45 jours · 979 oiseaux',
    today: kToday,
    dayNumber: 10,
    totalDays: 45,
    phaseName: 'Démarrage',
    phaseTip: 'Poussins au chaud, qui mangent et boivent bien',
    phases: const [
      PlanPhase('Préparation', PhaseState.done),
      PlanPhase('Démarrage', PhaseState.current),
      PlanPhase('Croissance', PhaseState.next, startsInDays: 4),
    ],
    alerts: const [PlanAlert(title: 'Plus de morts que prévu', detail: '2,1 % au jour 10 · prévu moins de 1,6 %')],
    notices: notices,
    overdue: [mk('o1#1', 'Agrandir le cercle', TaskStatusKind.enRetard, '2026-12-07', windowStart: '2026-12-06', windowEnd: '2026-12-08')],
    todayTasks: [
      taskGumboro(),
      mk('t2#1', 'Relevé du jour', TaskStatusKind.aFaire, '2026-12-10', critical: true, hint: 'Morts, aliment, eau'),
      mk('t3#1', 'Vérifier la chaleur · matin', TaskStatusKind.faiteATemps, '2026-12-10', doneNote: '31 °C noté à 7 h 10'),
    ],
    upcoming: upcoming,
  );
}

ParcoursOption optGlobal({ValidatedBy? validatedBy}) => ParcoursOption(
      ref: 'poulet_chair_45j@3',
      title: 'Poulet de chair en 45 jours',
      durationDays: 45,
      marginMinor: 259,
      currency: 'XAF',
      currencyMinorUnit: 0,
      subjectNoun: 'poulet',
      difficulty: Difficulty.moyen,
      validatedBy: validatedBy ?? const ValidatedBy(name: 'Dr Aline Ngono', quality: ExpertQuality.veterinaire),
    );

const optOrg = ParcoursOption(
  ref: 'poulet_chair_42j_mfou@1',
  title: 'Poulet de chair · Coop. de Mfou',
  durationDays: 42,
  marginMinor: 310,
  currency: 'XAF',
  currencyMinorUnit: 0,
  subjectNoun: 'poulet',
  difficulty: Difficulty.moyen,
  validatedBy: ValidatedBy(name: 'Paul Tchoffo', quality: ExpertQuality.zootechnicien),
  orgName: 'Coop. de Mfou',
  orgAdapted: true,
);

const optLocal = ParcoursOption(
  ref: 'poulet_local_84j@2',
  title: 'Poulet local amélioré en 84 jours',
  durationDays: 84,
  marginMinor: 640,
  currency: 'XAF',
  currencyMinorUnit: 0,
  subjectNoun: 'poulet',
  difficulty: Difficulty.facile,
  validatedBy: ValidatedBy(quality: ExpertQuality.veterinaire), // sans accord de diffusion
);

/// Parcours à ancre `cible` (embouche : on vise une date de vente).
const optTarget = ParcoursOption(
  ref: 'embouche_120j@1',
  title: 'Embouche bovine en 120 jours',
  durationDays: 120,
  currency: 'XAF',
  currencyMinorUnit: 0,
  anchor: ParcoursAnchor.cible,
);

class FakeParcoursRepository implements ParcoursRepository {
  FakeParcoursRepository({
    CatalogueView? catalogueView,
    PlanView? plan,
    PlanTask? taskValue,
    this.refuse,
  })  : catalogueView = catalogueView ??
            CatalogueView(
              status: CatalogueStatus.ok,
              batchLabel: 'Nouveau lot B03 · poulets de chair',
              options: [optGlobal(), optOrg, optLocal],
            ),
        plan = plan ?? planB03(),
        taskValue = taskValue ?? taskGumboro();

  CatalogueView catalogueView;
  PlanView plan;
  PlanTask taskValue;
  ParcoursRefused? refuse;
  Object? previewError;
  Completer<void>? gate;
  final calls = <String>[];
  CompletionInput? lastCompletion;
  final planController = StreamController<PlanView>.broadcast();

  @override
  Future<CatalogueView> catalogue(String batchId) async => catalogueView;

  @override
  Future<StartPreview> preview({required String batchId, required String ref, String? startDate, String? targetDate}) async {
    calls.add('preview:${startDate ?? '-'}:${targetDate ?? '-'}');
    if (previewError != null) throw previewError!;
    final target = targetDate != null;
    return StartPreview(
      parcoursTitle: 'Poulet de chair en 45 jours',
      batchLabel: 'LOT B03',
      phaseNames: const ['préparation', 'démarrage', 'croissance', 'finition'],
      taskCount: 214,
      criticalCount: 9,
      firstTaskTitle: 'Désinfecter le bâtiment',
      firstTaskDate: startDate ?? targetDate,
      subjectNoun: 'poussins',
      anchor: target ? ParcoursAnchor.cible : ParcoursAnchor.debut,
      // Ancre cible : le jour 0 vient du moteur (startFromTarget), ici cible - 10 jours (dans -30 / +90 de aujourd'hui).
      day0Date: target ? Dates.addDays(targetDate, -10) : startDate,
    );
  }

  @override
  Future<void> start(
      {required String batchId, required String ref, String? startDate, String? targetDate, required int count}) async {
    calls.add('start:$ref:${startDate ?? '-'}:${targetDate ?? '-'}:$count');
    if (refuse != null) throw refuse!;
  }

  @override
  Future<void> skip(String batchId) async {
    calls.add('skip');
    if (gate != null) await gate!.future;
    if (refuse != null) throw refuse!;
  }

  @override
  Stream<PlanView> watchPlan(String batchId) async* {
    yield plan;
    yield* planController.stream;
  }

  @override
  Future<PlanTask?> task(String batchId, String taskKey) async => taskValue;

  @override
  Future<TaskStatusKind> complete(CompletionInput input) async {
    calls.add('complete');
    lastCompletion = input;
    if (refuse != null) throw refuse!;
    return TaskStatusKind.faiteATemps;
  }

  @override
  Future<void> postpone(
      {required String batchId, required String taskKey, required String newDate, required String reason, String? note}) async {
    calls.add('postpone:$newDate:$reason${note == null ? '' : ':$note'}');
    if (refuse != null) throw refuse!;
  }

  @override
  Future<void> cancel({required String batchId, required String taskKey, required String reason, String? note}) async {
    calls.add('cancel:$reason${note == null ? '' : ':$note'}');
    if (refuse != null) throw refuse!;
  }

  @override
  Future<void> answerVersion({required String batchId, required bool accept}) async {
    calls.add('version:$accept');
    if (gate != null) await gate!.future;
    if (refuse != null) throw refuse!;
  }
}

/// Amorce l'écran à `location` dans le vrai tableau de routes parcours (+ une page témoin pour `/livestock/...`).
Future<GoRouter> pumpParcours(
  WidgetTester t,
  String location, {
  required ParcoursRepository repo,
  bool offline = false,
  double textScale = 1.0,
  ProofPhotoPicker? picker,
  Size size = const Size(360, 1600),
  Locale locale = const Locale('fr'),
  bool adjustRoutes = false,
  FakeAdjustRepository? adjust,
}) async {
  t.view.physicalSize = size;
  t.view.devicePixelRatio = 1.0;
  addTearDown(t.view.reset);
  final key = GlobalKey<NavigatorState>();
  final router = GoRouter(
    navigatorKey: key,
    initialLocation: '/livestock/batch/$kBatch',
    routes: [
      ...parcoursRoutes(key),
      GoRoute(path: '/livestock/batch/:id', builder: (_, s) => Scaffold(body: Text('lot ${s.pathParameters['id']}'))),
    ],
  );
  addTearDown(router.dispose);
  await t.pumpWidget(ProviderScope(
    overrides: [
      parcoursRepositoryProvider.overrideWithValue(repo),
      parcoursOfflineProvider.overrideWithValue(offline),
      parcoursTodayProvider.overrideWithValue(kToday),
      proofPhotoPickerProvider.overrideWithValue(picker),
      parcoursAdjustRoutesProvider.overrideWithValue(adjustRoutes),
      parcoursAdjustRepositoryProvider.overrideWithValue(adjust ?? FakeAdjustRepository()),
    ],
    child: MaterialApp.router(
      debugShowCheckedModeBanner: false,
      routerConfig: router,
      theme: AppTheme.dark(),
      locale: locale,
      supportedLocales: const [Locale('fr'), Locale('en')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      builder: (context, c) => MediaQuery(
        data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(textScale)),
        child: c!,
      ),
    ),
  ));
  await t.pumpAndSettle();
  // L'écran est empilé sur la fiche du lot, comme dans l'application (retour, pop).
  unawaited(router.push(location));
  await t.pumpAndSettle();
  return router;
}
