// R-SPEC-9 (Q-PAR-SPEC-01): the screens read the species and the regulatory validity from the entities of the
// farm's resolution, never from a speculation name or a constant. An unknown species (null) means "unknown",
// not "all"; an unavailable provider is an error with a retry, never an endless skeleton nor a silent write.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:recallfarm/core/data/models.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/data/species.dart';
import 'package:recallfarm/core/params/resolution.dart';
import 'package:recallfarm/core/theme/app_theme.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/core/widgets/common.dart';
import 'package:recallfarm/features/dogs/dog_profile_screen.dart';
import 'package:recallfarm/features/economy/sales_screen.dart';
import 'package:recallfarm/features/health/health_event_form_screen.dart';
import 'package:recallfarm/features/journal/journal_screen.dart';
import 'package:recallfarm/features/livestock/livestock_screen.dart';
import 'package:recallfarm/features/livestock/subject_form_screen.dart';
import 'package:recallfarm/features/more/more_screen.dart';
import 'package:recallfarm/features/species_ui.dart';
import 'synthetic_packs.dart';

import 'harness.dart';
import 'screens_golden_test.dart' show kBatchId, kDogId, richRig;

const _tall = Size(412, 2400); // every row of a lazy list is built

const _kErrorText = 'Les règles de votre élevage n\'ont pas pu être chargées.';

List<ParamPack> _bundled() => [
      for (final n in const ['global.core', 'filiere.volaille', 'filiere.canin', 'pays.CM'])
        ParamPack.fromJson(jsonDecode(File('assets/packs/$n.json').readAsStringSync()) as Map<String, dynamic>),
    ];

SubjectSpecies _speciesOf(List<String> speculations, {List<ParamPack>? available}) => SubjectSpecies(
      resolution: loadResolution(speculations: speculations),
      speculations: speculations,
      available: available ?? _bundled(),
    );

Map<String, dynamic> _batchRow({String? species}) => {
      'id': kBatchId,
      'farm_id': kFarmId,
      'name': 'Bande A1',
      if (species != null) 'species': species,
      'production_type': 'chair',
      'initial_count': 500,
      'start_date': '2026-10-20',
      'status': 'en_cours',
      'attributes': {'age_at_start_days': 1},
      'date_key': '2026-10-20',
      'created_at': '2026-10-20T08:00:00Z',
    };

/// A farm whose species cannot be resolved: no speculation, a batch without species column.
Rig _unknownSpeciesRig() {
  final rig = Rig(speculations: const []);
  rig.db.seed('batches', [_batchRow()]);
  return rig;
}

Rig _failingRig() {
  final rig = richRig();
  rig.extraOverrides.add(subjectSpeciesProvider.overrideWith((ref) async => throw StateError('species down')));
  return rig;
}

/// Like `pumpScreen`, inside a router (screens that leave with `GoRouter` after saving).
Future<void> _pumpRouted(WidgetTester t, Widget screen, Rig rig) async {
  t.view.physicalSize = _tall;
  t.view.devicePixelRatio = 1.0;
  addTearDown(t.view.reset);
  final router = GoRouter(routes: [
    GoRoute(path: '/', builder: (c, s) => Material(child: screen)),
    GoRoute(path: '/sales', builder: (c, s) => const Material(child: SizedBox())),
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
}

void main() {
  setUpAll(() {
    RfType.useBundledFonts = false;
    Dates.clock = () => DateTime(2026, 11, 10, 12);
  });
  tearDownAll(() => Dates.clock = DateTime.now);

  group('choices follow the entities of the resolution, not the speculation names', () {
    testWidgets('a farm with the dog entity only (alias pension_canine): add a dog, no batch', (t) async {
      await pumpScreen(t, const LivestockScreen(), Rig(speculations: const ['pension_canine']));
      await t.pumpAndSettle();
      expect(find.text('Ajouter un chien'), findsOneWidget);
      expect(find.text('Ajouter un lot'), findsNothing);
    });

    testWidgets('a farm with the batch entity only: add a batch, no dog', (t) async {
      await pumpScreen(t, const LivestockScreen(), Rig(speculations: const ['aviculture']));
      await t.pumpAndSettle();
      expect(find.text('Ajouter un lot'), findsOneWidget);
      expect(find.text('Ajouter un chien'), findsNothing);
    });

    testWidgets('the genealogy menu exists for pension_canine (it had none before)', (t) async {
      await pumpScreen(t, const MoreScreen(), Rig(speculations: const ['pension_canine']), size: _tall);
      await t.pumpAndSettle();
      expect(find.text('Généalogie et consanguinité'), findsOneWidget);
    });

    testWidgets('no genealogy menu for a poultry farm', (t) async {
      await pumpScreen(t, const MoreScreen(), Rig(speculations: const ['aviculture']), size: _tall);
      await t.pumpAndSettle();
      expect(find.text('Généalogie et consanguinité'), findsNothing);
    });
  });

  group('species unknown means unknown, never all (revue R-SPEC-8 m1)', () {
    test('findForm without species finds no form', () {
      final res = loadResolution();
      expect(findForm(res, 'daily_log', null), isNull);
      expect(findForm(res, 'daily_log', 'volaille'), isNotNull);
      expect(findForm(res, 'dog', 'chien'), isNotNull);
    });

    testWidgets('journal of a subject of unknown species: form unavailable', (t) async {
      await pumpScreen(t, const JournalScreen(), _unknownSpeciesRig());
      await t.pumpAndSettle();
      expect(find.text('Formulaire indisponible pour cette filière.'), findsOneWidget);
    });

    List<String?> offeredDiseases(WidgetTester t) {
      final field = find.byWidgetPredicate(
          (w) => w is DropdownButtonFormField<String> && w.decoration.labelText?.startsWith('Maladie') == true);
      final button = find.descendant(of: field, matching: find.byType(DropdownButton<String>));
      return t.widget<DropdownButton<String>>(button).items!.map((i) => i.value).toList();
    }

    testWidgets('health act form of a subject of unknown species: no disease is offered', (t) async {
      await pumpScreen(t, const HealthEventFormScreen(), _unknownSpeciesRig(), size: _tall);
      await t.pumpAndSettle();
      expect(offeredDiseases(t), isEmpty, reason: 'an empty list, not every disease');
    });

    testWidgets('health act form of a known species lists its diseases only', (t) async {
      await pumpScreen(t, const HealthEventFormScreen(subjectRef: 'batch:$kBatchId'), richRig(), size: _tall);
      await t.pumpAndSettle();
      final codes = offeredDiseases(t);
      expect(codes, contains('newcastle'));
      expect(codes, isNot(contains('rage')), reason: 'a batch species has no rabies');
    });

    testWidgets('creating a subject whose species is unknown: fields.species message, no form', (t) async {
      await pumpScreen(t, const SubjectFormScreen(type: 'batch'), Rig(speculations: const []));
      await t.pumpAndSettle();
      expect(find.text('Espèce inconnue pour cet élevage : enregistrement impossible.'), findsOneWidget);
    });
  });

  group('a failing species provider is an error with a retry (revue R-SPEC-8 m2)', () {
    testWidgets('act form: error and retry, not an endless skeleton', (t) async {
      await pumpScreen(t, const HealthEventFormScreen(), _failingRig());
      await t.pumpAndSettle();
      expect(find.text(_kErrorText), findsOneWidget);
      expect(find.byType(SkeletonList), findsNothing);
      await t.tap(find.text('Réessayer'));
      await t.pumpAndSettle();
      expect(find.text(_kErrorText), findsOneWidget, reason: 'still failing: the error stays, no crash');
    });

    testWidgets('retry reloads the resolution too: once the packs are back the screen recovers', (t) async {
      final rig = richRig();
      var broken = true;
      rig.extraOverrides.add(resolutionProvider.overrideWith((ref) async {
        if (broken) throw StateError('packs unreadable');
        return rig.resolution;
      }));
      await pumpScreen(t, const LivestockScreen(), rig);
      await t.pumpAndSettle();
      expect(find.text(_kErrorText), findsOneWidget);
      expect(find.text('Ajouter un lot'), findsNothing);
      broken = false;
      await t.tap(find.text('Réessayer'));
      await t.pumpAndSettle();
      expect(find.text(_kErrorText), findsNothing);
      expect(find.text('Ajouter un lot'), findsOneWidget);
    });

    testWidgets('farm change then error: the error and the retry show, nothing of the previous farm', (t) async {
      final rig = richRig();
      rig.extraOverrides.add(subjectSpeciesProvider.overrideWith((ref) async {
        final farmId = ref.watch(sessionProvider.select((s) => s.farmId));
        if (farmId != kFarmId) throw StateError('packs of the new farm unreadable');
        return SubjectSpecies(
            resolution: await ref.watch(resolutionProvider.future), speculations: const ['volaille', 'canin'], available: const []);
      }));
      await pumpScreen(t, const LivestockScreen(), rig);
      await t.pumpAndSettle();
      expect(find.text('Ajouter un lot'), findsOneWidget, reason: 'first farm');
      rig.session.switchFarm('99999999-9999-4999-8999-999999999999');
      await t.pumpAndSettle();
      expect(find.text(_kErrorText), findsOneWidget);
      expect(find.text('Réessayer'), findsOneWidget);
      expect(find.text('Ajouter un lot'), findsNothing, reason: 'the previous farm is not shown');
    });

    testWidgets('freshSpecies is null when the provider fails, never a guessed species', (t) async {
      late WidgetRef captured;
      await pumpScreen(
          t,
          Consumer(builder: (c, ref, _) {
            captured = ref;
            return const SizedBox();
          }),
          _failingRig());
      expect(await freshSpecies(captured), isNull);
    });

    testWidgets('journal, livestock, subject form and dog profile show the error', (t) async {
      for (final screen in <Widget>[
        const JournalScreen(),
        const LivestockScreen(),
        const SubjectFormScreen(type: 'dog'),
        const DogProfileScreen(id: kDogId),
      ]) {
        await pumpScreen(t, screen, _failingRig());
        await t.pumpAndSettle();
        expect(find.text(_kErrorText), findsOneWidget, reason: '${screen.runtimeType}');
      }
    });

    testWidgets('sale of a subject is not saved while the species is unavailable', (t) async {
      final rig = _failingRig();
      await pumpScreen(t, const SaleFormScreen(subjectRef: 'batch:$kBatchId'), rig, size: _tall);
      await t.pumpAndSettle();
      expect(find.text(_kErrorText), findsOneWidget);
      await t.tap(find.byType(DropdownButtonFormField<String>).first);
      await t.pumpAndSettle();
      await t.tap(find.text('Poulet vif').last);
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextFormField).at(0), '3');
      await t.enterText(find.byType(TextFormField).at(1), '2500');
      await t.tap(find.widgetWithText(PillButton, 'Enregistrer'));
      await t.pumpAndSettle();
      expect(find.text(_kErrorText), findsWidgets, reason: 'an error, not loading');
      expect(rig.db.tables['sales'] ?? const [], isEmpty, reason: 'nothing saved with a missing species');
    });

    testWidgets('sale of a subject with the species resolved: saved with it', (t) async {
      final rig = richRig();
      await _pumpRouted(t, const SaleFormScreen(subjectRef: 'batch:$kBatchId'), rig);
      await t.pumpAndSettle();
      await t.tap(find.byType(DropdownButtonFormField<String>).first);
      await t.pumpAndSettle();
      await t.tap(find.text('Poulet vif').last);
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextFormField).at(0), '3');
      await t.enterText(find.byType(TextFormField).at(1), '2500');
      await t.tap(find.widgetWithText(PillButton, 'Enregistrer'));
      await t.pumpAndSettle();
      final sales = rig.db.tables['sales'] ?? const [];
      expect(sales, hasLength(1));
      expect(sales.single['species'], 'volaille');
    });
  });

  group('farmSpeciesProvider after a farm change (revue R-SPEC-8 m2)', () {
    testWidgets('does not hand out the previous farm species while the new one loads', (t) async {
      final rig = Rig();
      late WidgetRef captured;
      await pumpScreen(
          t,
          Consumer(builder: (c, ref, _) {
            captured = ref;
            return const SizedBox();
          }),
          rig);
      await captured.read(subjectSpeciesProvider.future);
      expect(captured.read(farmSpeciesProvider).hasValue, isTrue);
      rig.session.switchFarm('99999999-9999-4999-8999-999999999999');
      final during = captured.read(farmSpeciesProvider);
      expect(during.hasValue, isFalse, reason: 'old farm value is not exposed');
      expect(during.isLoading, isTrue);
      await captured.read(subjectSpeciesProvider.future);
      await t.pump();
      expect(captured.read(farmSpeciesProvider).hasValue, isTrue);
    });
  });

  group('regulatory validity of a dog: the disease comes from the entity rule', () {
    final dog = Dog({'id': kDogId, 'name': 'Rex', 'birth_date': '2023-04-02'});
    HealthEvent act(String disease, String date) =>
        HealthEvent({'id': 'e-$disease-$date', 'subject_type': 'dog', 'subject_id': kDogId, 'disease': disease, 'event_date': date});

    test('valid until the last act of the rule disease plus its recurrence', () {
      final sp = _speciesOf(const ['canin']);
      final disease = validityDisease(sp, 'dog')!;
      final last = act(disease, '2026-01-10');
      final st = RabiesState.of(dog, [act(disease, '2025-01-01'), last, act('autre_maladie', '2026-06-01')], sp, today: '2026-11-10');
      expect(st.status, 'a_jour');
      expect(st.disease, disease);
      expect(st.validUntil, '2027-01-10');
      expect(st.lastEvent?.id, last.id);
    });

    test('expired and unknown', () {
      final sp = _speciesOf(const ['canin']);
      final disease = validityDisease(sp, 'dog')!;
      expect(RabiesState.of(dog, [act(disease, '2025-01-10')], sp, today: '2026-11-10').status, 'expire');
      expect(RabiesState.of(dog, const [], sp, today: '2026-11-10').status, 'inconnu');
    });

    test('an entity without validity rule: unknown, no disease', () {
      final sp = _speciesOf(const ['aviculture'], available: const []);
      expect(validityDisease(sp, 'dog'), isNull);
      final st = RabiesState.of(dog, [act('rage', '2026-01-10')], sp, today: '2026-11-10');
      expect(st.status, 'inconnu');
      expect(st.disease, isNull);
    });

    test('a poultry farm keeps the validity of its dogs through the fallback filiere', () {
      final sp = _speciesOf(const ['aviculture']);
      expect(sp.entity('dog')?.from, 'base');
      expect(validityDisease(sp, 'dog'), isNotNull);
      expect(sp.paramVersionFor('dog'), contains('+filiere.canin@'), reason: 'RG-PAR-03');
    });

    test('the step after which the recurrence runs comes from the protocol', () {
      final sp = _speciesOf(const ['canin']);
      expect(primoStep(sp, 'dog', validityDisease(sp, 'dog')!), isNotNull);
      expect(primoStep(sp, 'dog', 'maladie_inconnue'), isNull);
    });
  });

  group('dog profile without validity rule', () {
    Future<void> pumpDog(WidgetTester t, {required bool withFiliere}) async {
      final rig = Rig(speculations: const [], packs: syntheticPacks(withFiliere: withFiliere));
      rig.db.seed('dogs', [
        {'id': kDogId, 'farm_id': kFarmId, 'name': 'Rex', 'sex': 'M', 'birth_date': '2026-07-25', 'created_at': '2026-01-02T08:00:00Z'}
      ]);
      await pumpScreen(t, const DogProfileScreen(id: kDogId), rig, size: _tall);
      await t.pumpAndSettle();
    }

    testWidgets('the regulatory card is hidden', (t) async {
      await pumpDog(t, withFiliere: false);
      expect(find.text('Rex'), findsWidgets);
      expect(find.textContaining('INCONNUE'), findsNothing);
      expect(find.text('Aucune vaccination antirabique enregistrée'), findsNothing);
    });

    testWidgets('with a rule the card is titled with the label of the rule disease', (t) async {
      await pumpDog(t, withFiliere: true);
      expect(find.textContaining('${kSynthDisease.toUpperCase()} · '), findsOneWidget);
    });
  });

  group('counts per species', () {
    testWidgets('the wording comes from the catalogue by species, a neutral one otherwise', (t) async {
      late BuildContext ctx;
      await pumpScreen(
          t,
          Builder(builder: (c) {
            ctx = c;
            return const SizedBox();
          }),
          Rig());
      expect(countLabel(ctx, 'volaille', '12'), '12 poulets');
      expect(countLabel(ctx, 'chien', '3'), '3 têtes');
      expect(countLabel(ctx, null, '3'), '3 têtes');
    });
  });
}
