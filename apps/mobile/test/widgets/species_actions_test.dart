// R-SPEC-9 (Q-PAR-SPEC-01), RG-PAR-03: what the screens WRITE comes from the entities of the farm's
// resolution (species, validity disease, protocol step, next due date, param_version), not from constants.
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/data/species.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/core/theme/app_theme.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/core/widgets/common.dart';
import 'package:recallfarm/features/genealogy/genealogy_screen.dart';
import 'package:recallfarm/features/health/health_event_form_screen.dart';
import 'package:recallfarm/features/home/home_data.dart';
import 'package:recallfarm/features/journal/journal_screen.dart';
import 'package:recallfarm/features/livestock/subject_form_screen.dart';

import 'harness.dart';
import 'screens_golden_test.dart' show kBatchId, kDogId, richRig;

const _tall = Size(412, 2400);
const _kDam = '88888888-8888-4888-8888-888888888888';

Future<void> _pumpRouted(WidgetTester t, Widget screen, Rig rig) async {
  t.view.physicalSize = _tall;
  t.view.devicePixelRatio = 1.0;
  addTearDown(t.view.reset);
  final router = GoRouter(routes: [
    GoRoute(path: '/', builder: (c, s) => Material(child: screen)),
    for (final p in const ['/livestock', '/home', '/health', '/sales'])
      GoRoute(path: p, builder: (c, s) => const Material(child: SizedBox())),
  ]);
  await t.pumpWidget(ProviderScope(
    overrides: rig.overrides,
    child: MaterialApp.router(
      theme: AppTheme.dark(),
      locale: const Locale('fr'),
      supportedLocales: const [Locale('fr'), Locale('en')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      routerConfig: router,
    ),
  ));
  await t.pumpAndSettle();
}

/// The n-th text input of a form (labels of the adaptive forms are drawn above the fields).
Finder _input(int n) => find.byType(TextField).at(n);

Finder _dropdown(String labelStart) => find.byWidgetPredicate((w) =>
    w is DropdownButtonFormField<String> && (w.decoration.labelText ?? '').toLowerCase().startsWith(labelStart.toLowerCase()));

Future<void> _choose(WidgetTester t, Finder dropdown, String option) async {
  await t.tap(dropdown);
  await t.pumpAndSettle();
  await t.tap(find.text(option).last);
  await t.pumpAndSettle();
}

Future<void> _save(WidgetTester t) async {
  await t.tap(find.ancestor(of: find.textContaining('Enregistrer'), matching: find.byType(PillButton)).first);
  await t.pumpAndSettle();
}

void main() {
  setUpAll(() {
    RfType.useBundledFonts = false;
    Dates.clock = () => DateTime(2026, 11, 10, 12);
  });
  tearDownAll(() => Dates.clock = DateTime.now);

  group('subject form', () {
    testWidgets('a dog is saved with the farm param_version, without a species column', (t) async {
      final rig = richRig();
      await _pumpRouted(t, const SubjectFormScreen(type: 'dog'), rig);
      await t.enterText(_input(0), 'Bella');
      await _choose(t, find.byType(DropdownButtonFormField<String>).first, 'Mâle');
      await _save(t);
      final dogs = (rig.db.tables['dogs'] ?? const []).where((d) => d['name'] == 'Bella').toList();
      expect(dogs, hasLength(1));
      expect(dogs.single['param_version'], rig.resolution.paramVersion, reason: 'the entity is in the farm stack');
      expect(dogs.single.containsKey('species'), isFalse);
    });

    testWidgets('a first vaccination of the validity disease writes the protocol step and the next due date', (t) async {
      Dates.clock = DateTime.now; // the date picker proposes the real today
      addTearDown(() => Dates.clock = () => DateTime(2026, 11, 10, 12));
      final rig = richRig();
      final rule = rig.resolution.entities['dog']!.validityRule!;
      await _pumpRouted(t, const SubjectFormScreen(type: 'dog'), rig);
      await t.enterText(_input(0), 'Bella');
      await _choose(t, find.byType(DropdownButtonFormField<String>).first, 'Mâle');
      await t.tap(find.text('Dernière vaccination antirabique'));
      await t.pumpAndSettle();
      await t.tap(find.text('OK'));
      await t.pumpAndSettle();
      expect(find.textContaining('Prochain rappel calculé'), findsOneWidget);
      await _save(t);
      final bella = (rig.db.tables['dogs'] ?? const []).firstWhere((d) => d['name'] == 'Bella');
      final acts = (rig.db.tables['health_events'] ?? const []).where((e) => e['subject_id'] == bella['id']).toList();
      expect(acts, hasLength(1));
      expect(acts.single['disease'], rule['disease']);
      expect(acts.single['protocol_step'], isNotNull, reason: 'after_step of the recurring rule');
      expect(acts.single['next_due'], Dates.addDays(acts.single['event_date'] as String, rule['default_every_days'] as int));
    });

    testWidgets('a batch is saved with the species of its form and the farm param_version', (t) async {
      final rig = richRig();
      await _pumpRouted(t, const SubjectFormScreen(type: 'batch'), rig);
      await _choose(t, find.byType(DropdownButtonFormField<String>).first, 'Chair');
      await t.enterText(find.byWidgetPredicate((w) => w is TextField && w.keyboardType == TextInputType.number).first, '300');
      await _save(t);
      final created = (rig.db.tables['batches'] ?? const []).where((b) => b['id'] != kBatchId).toList();
      expect(created, hasLength(1));
      expect(created.single['species'], rig.resolution.entities['batch']!.species);
      expect(created.single['param_version'], rig.resolution.paramVersion);
    });
  });

  group('journal and acts', () {
    testWidgets('a daily log is saved once the species is resolved', (t) async {
      final rig = richRig();
      await _pumpRouted(t, const JournalScreen(), rig);
      await t.enterText(_input(2), '2');
      await _save(t);
      final logs = rig.db.tables['daily_logs'] ?? const [];
      expect(logs, hasLength(1));
      expect(logs.single['subject_id'], kBatchId);
      expect(logs.single['param_version'], rig.resolution.paramVersion);
    });

    testWidgets('an act is saved with its disease', (t) async {
      final rig = richRig();
      await _pumpRouted(t, const HealthEventFormScreen(subjectRef: 'batch:$kBatchId'), rig);
      await _choose(t, _dropdown('maladie'), 'Newcastle');
      await _save(t);
      final acts = (rig.db.tables['health_events'] ?? const []).where((e) => e['disease'] == 'newcastle').toList();
      expect(acts.length, greaterThanOrEqualTo(2), reason: 'the seeded one and the new one');
    });

    testWidgets('an act is not saved when the species provider fails after the form was shown', (t) async {
      final rig = richRig();
      var fail = false;
      rig.extraOverrides.add(subjectSpeciesProvider.overrideWith((ref) async {
        if (fail) throw StateError('down');
        final res = await ref.watch(resolutionProvider.future);
        return SubjectSpecies(resolution: res, speculations: const ['volaille', 'canin'], available: const []);
      }));
      await _pumpRouted(t, const HealthEventFormScreen(subjectRef: 'batch:$kBatchId'), rig);
      await _choose(t, _dropdown('maladie'), 'Newcastle');
      final before = (rig.db.tables['health_events'] ?? const []).length;
      fail = true;
      ProviderScope.containerOf(t.element(find.byType(HealthEventFormScreen))).invalidate(subjectSpeciesProvider);
      await t.pumpAndSettle();
      await _save(t);
      expect(find.textContaining('en cours de chargement'), findsOneWidget);
      expect((rig.db.tables['health_events'] ?? const []).length, before, reason: 'nothing written');
    });
  });

  group('genealogy', () {
    Rig pairRig({bool failing = false}) {
      final rig = Rig(entitlements: const EntitlementState(plan: 'pro', features: {'*'}, quotas: {}, status: 'active', verified: true));
      rig.db.seed('dogs', [
        {'id': kDogId, 'farm_id': kFarmId, 'name': 'Rex', 'sex': 'M', 'breed': 'Berger', 'created_at': '2026-01-02T08:00:00Z'},
        {'id': _kDam, 'farm_id': kFarmId, 'name': 'Luna', 'sex': 'F', 'breed': 'Berger', 'created_at': '2026-01-02T08:00:00Z'},
      ]);
      if (failing) rig.extraOverrides.add(subjectSpeciesProvider.overrideWith((ref) async => throw StateError('down')));
      return rig;
    }

    testWidgets('the mating check sends the species of the dog entity', (t) async {
      final rig = pairRig();
      await _pumpRouted(t, const GenealogyScreen(sireId: kDogId), rig);
      await t.tap(find.bySemanticsLabel(RegExp('^(Mère|Femelle|Dam).*')).first);
      await t.pumpAndSettle();
      await t.tap(find.text('Luna'));
      await t.pumpAndSettle();
      final calls = rig.api.calls.where((c) => c.$2 == '/mating-checks').toList();
      expect(calls, hasLength(1));
      expect((calls.single.$3 as Map)['species'], rig.resolution.entities['dog']!.species);
    });

    testWidgets('no server call without a resolved species: the local computation answers', (t) async {
      final rig = pairRig(failing: true);
      await _pumpRouted(t, const GenealogyScreen(sireId: kDogId), rig);
      await t.tap(find.bySemanticsLabel(RegExp('^(Mère|Femelle|Dam).*')).first);
      await t.pumpAndSettle();
      await t.tap(find.text('Luna'));
      await t.pumpAndSettle();
      expect(rig.api.calls.where((c) => c.$2 == '/mating-checks'), isEmpty);
    });
  });

  group('home', () {
    testWidgets('dogs KPI counts the overdue acts of the disease of the entity rule', (t) async {
      final rig = Rig(speculations: const ['canin']);
      rig.db.seed('dogs', [
        {'id': kDogId, 'farm_id': kFarmId, 'name': 'Rex', 'sex': 'M', 'birth_date': '2026-07-25', 'created_at': '2026-01-02T08:00:00Z'},
      ]);
      late WidgetRef captured;
      await pumpScreen(
          t,
          Consumer(builder: (c, ref, _) {
            captured = ref;
            return const SizedBox();
          }),
          rig);
      final home = await captured.read(homeDataProvider.future);
      expect(home.kpi.labelKey, 'kpi_dogs_rabies_ok');
      expect(home.kpi.unit, '/ 1');
      expect(home.kpi.value, 0, reason: 'its recurring act is overdue');
    });
  });
}
