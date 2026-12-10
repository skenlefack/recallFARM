// ME-PARC-01 — support des tests d'écrans parcours : dépôt factice (données réalistes du poulet de chair 45 j,
// bande B03, 10 déc. 2026) et amorçage d'un écran dans un routeur minimal.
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

const _reasonsPostpone = [
  ReasonOption('pas_de_produit', 'Pas de produit ou de copeaux'),
  ReasonOption('materiel', 'Matériel en panne'),
  ReasonOption('veto', 'Avis du vétérinaire'),
];

PlanTask taskGumboro({bool critical = true, TaskStatusKind status = TaskStatusKind.aFaire}) => PlanTask(
      key: 'poulet_chair_45j:gumboro:1',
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
        ReasonOption('pas_recu', 'Vaccin pas encore reçu'),
        ReasonOption('veto', 'Avis du vétérinaire'),
      ],
      cancelReasons: const [ReasonOption('vendue', 'Bande vendue')],
      vetName: 'Dr Ngono',
      vetPhone: '+237600000000',
    );

PlanTask taskLitiere() => const PlanTask(
      key: 'poulet_chair_45j:litiere:3',
      title: 'Retourner la litière',
      status: TaskStatusKind.aFaire,
      dueDate: '2026-12-10',
      windowStart: '2026-12-09',
      windowEnd: '2026-12-12',
      postponeReasons: _reasonsPostpone,
      cancelReasons: [ReasonOption('vendue', 'Bande vendue'), ReasonOption('deja', 'Déjà fait ailleurs')],
    );

PlanView planB03({List<PlanNotice> notices = const [], int upcomingCount = 12}) {
  final upcoming = <PlanTask>[
    const PlanTask(
      key: 'u1',
      title: 'Passer à l\'aliment croissance',
      status: TaskStatusKind.aVenir,
      dueDate: '2026-12-14',
      windowStart: '2026-12-13',
      windowEnd: '2026-12-15',
    ),
    const PlanTask(
      key: 'u2',
      title: 'Peser 10 oiseaux',
      status: TaskStatusKind.aVenir,
      dueDate: '2026-12-14',
      windowStart: '2026-12-13',
      windowEnd: '2026-12-15',
      adjusted: true,
    ),
    const PlanTask(
      key: 'u3',
      title: 'Retourner la litière',
      status: TaskStatusKind.reportee,
      dueDate: '2026-12-16',
      windowStart: '2026-12-15',
      windowEnd: '2026-12-18',
      reportedTo: '2026-12-16',
      reason: 'pas de copeaux',
    ),
    for (var i = 0; i < upcomingCount - 3; i++)
      PlanTask(
        key: 'far$i',
        title: 'Contrôle lointain ${i + 1}',
        status: TaskStatusKind.aVenir,
        dueDate: '2027-01-${(10 + i).toString().padLeft(2, '0')}',
        windowStart: '2027-01-10',
        windowEnd: '2027-01-20',
      ),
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
    overdue: const [
      PlanTask(
        key: 'o1',
        title: 'Agrandir le cercle',
        status: TaskStatusKind.enRetard,
        dueDate: '2026-12-07',
        windowStart: '2026-12-06',
        windowEnd: '2026-12-08',
      ),
    ],
    todayTasks: [
      taskGumboro(),
      const PlanTask(
        key: 't2',
        title: 'Relevé du jour',
        status: TaskStatusKind.aFaire,
        dueDate: '2026-12-10',
        windowStart: '2026-12-10',
        windowEnd: '2026-12-10',
        critical: true,
        hint: 'Morts, aliment, eau',
      ),
      const PlanTask(
        key: 't3',
        title: 'Vérifier la chaleur · matin',
        status: TaskStatusKind.faiteATemps,
        dueDate: '2026-12-10',
        windowStart: '2026-12-10',
        windowEnd: '2026-12-10',
        doneNote: '31 °C noté à 7 h 10',
      ),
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
  subjectNoun: 'poulet',
  difficulty: Difficulty.facile,
  validatedBy: ValidatedBy(quality: ExpertQuality.veterinaire), // sans accord de diffusion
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
              batchLabel: 'Nouvelle bande B03 · poulets de chair',
              options: [optGlobal(), optOrg, optLocal],
            ),
        plan = plan ?? planB03(),
        taskValue = taskValue ?? taskGumboro();

  CatalogueView catalogueView;
  PlanView plan;
  PlanTask taskValue;
  ParcoursRefused? refuse;
  final calls = <String>[];
  CompletionInput? lastCompletion;
  final planController = StreamController<PlanView>.broadcast();

  @override
  Future<CatalogueView> catalogue(String batchId) async => catalogueView;

  @override
  Future<StartPreview> preview({required String batchId, required String ref, required String startDate}) async =>
      StartPreview(
        parcoursTitle: 'Poulet de chair en 45 jours',
        batchLabel: 'BANDE B03',
        phaseNames: const ['préparation', 'démarrage', 'croissance', 'finition'],
        taskCount: 214,
        criticalCount: 9,
        firstTaskTitle: 'Désinfecter le bâtiment',
        firstTaskDate: startDate,
        subjectNoun: 'poussins',
      );

  @override
  Future<void> start({required String batchId, required String ref, required String startDate, required int count}) async {
    calls.add('start:$ref:$startDate:$count');
    if (refuse != null) throw refuse!;
  }

  @override
  Future<void> skip(String batchId) async => calls.add('skip');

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
  Future<void> postpone({required String batchId, required String taskKey, required String newDate, required String reason}) async {
    calls.add('postpone:$newDate:$reason');
    if (refuse != null) throw refuse!;
  }

  @override
  Future<void> cancel({required String batchId, required String taskKey, required String reason}) async =>
      calls.add('cancel:$reason');

  @override
  Future<void> answerVersion({required String batchId, required bool accept}) async => calls.add('version:$accept');
}

/// Amorce l'écran à `location` dans le vrai tableau de routes parcours (+ une page témoin pour `/livestock/...`).
Future<void> pumpParcours(
  WidgetTester t,
  String location, {
  required FakeParcoursRepository repo,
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
      proofPhotoPickerProvider.overrideWithValue(picker),
      parcoursAdjustRoutesProvider.overrideWithValue(adjustRoutes),
      parcoursAdjustRepositoryProvider.overrideWithValue(adjust ?? FakeAdjustRepository()),
    ],
    child: MaterialApp.router(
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
}
