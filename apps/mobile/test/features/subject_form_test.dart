import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/features/livestock/subject_form_screen.dart';

import '../widgets/harness.dart';
import 'support.dart';

/// E12 / EF-ELV : formulaire adaptatif lot et chien, rendu depuis le pack.
void main() {
  setUpAll(() => Dates.clock = () => DateTime(2026, 11, 10, 12));
  tearDownAll(() => Dates.clock = DateTime.now);

  final res = loadResolution(speculations: const ['volaille', 'chien']);
  Finder dropdown(int i) => find.byWidgetPredicate((w) => w is DropdownButtonFormField).at(i);

  Future<void> pick(WidgetTester t, int dropdownIndex, String label) async {
    await t.ensureVisible(dropdown(dropdownIndex));
    await t.tap(dropdown(dropdownIndex));
    await t.pumpAndSettle();
    await t.tap(find.text(label).last);
    await t.pumpAndSettle();
  }

  testWidgets('batch: missing required fields show errors and nothing is saved', (t) async {
    final rig = Rig();
    await pumpRouted(t, const SubjectFormScreen(type: 'batch'), rig);
    expect(find.text('Ajouter un lot'), findsOneWidget);
    expect(find.text('Lot / bande'), findsOneWidget);
    await t.tap(find.text('Enregistrer'));
    await t.pumpAndSettle();
    expect(rig.db.tables['batches'] ?? const [], isEmpty);
    expect(find.text('Champ obligatoire'), findsWidgets);
  });

  testWidgets('batch: filled form is saved locally with species and status, then closes with a confirmation', (t) async {
    final rig = Rig();
    final router = await pumpRouted(t, const SubjectFormScreen(type: 'batch'), rig);
    await pick(t, 0, res.label('chair', 'fr'));
    await t.enterText(find.byType(TextField).at(2), '500');
    await t.pump();
    await t.tap(find.text('Enregistrer'));
    await t.pumpAndSettle();
    final rows = rig.db.tables['batches']!;
    expect(rows, hasLength(1));
    expect(rows.single['name'], 'B01');
    expect(rows.single['species'], 'volaille');
    expect(rows.single['status'], 'en_cours');
    expect(rows.single['initial_count'], 500);
    expect(rows.single['start_date'], '2026-11-10');
    expect(rows.single['farm_id'], kFarmId);
    expect(find.text('Enregistré'), findsOneWidget);
    expect(location(router), '/');
  });

  testWidgets('batch edit: existing values are loaded; a future start date is refused', (t) async {
    final rig = Rig();
    rig.db.seed('batches', [
      {'id': 'b1', 'farm_id': kFarmId, 'name': 'Bande Z', 'species': 'volaille', 'production_type': 'chair', 'initial_count': 100, 'start_date': '2099-01-01', 'status': 'en_cours'}
    ]);
    await pumpRouted(t, const SubjectFormScreen(type: 'batch', editId: 'b1'), rig);
    expect(find.text('Modifier'), findsOneWidget);
    expect(find.widgetWithText(TextField, 'Bande Z'), findsOneWidget);
    await t.tap(find.text('Enregistrer'));
    await t.pumpAndSettle();
    expect(find.text('La date ne peut pas être dans le futur.'), findsOneWidget);
    expect(rig.db.tables['batches']!.single['start_date'], '2099-01-01', reason: 'not overwritten');
  });

  testWidgets('date picker: a stored date outside the bounds is clamped, no assertion', (t) async {
    final rig = Rig();
    rig.db.seed('batches', [
      {'id': 'b1', 'farm_id': kFarmId, 'name': 'Bande Z', 'species': 'volaille', 'production_type': 'chair', 'initial_count': 100, 'start_date': '2099-01-01', 'status': 'en_cours'}
    ]);
    await pumpRouted(t, const SubjectFormScreen(type: 'batch', editId: 'b1'), rig, size: const Size(400, 1600));
    await t.tap(find.byIcon(Icons.calendar_today_outlined).first);
    await t.pumpAndSettle();
    expect(t.takeException(), isNull, reason: 'initialDate 2099 is after lastDate (business day + 3 years)');
    await t.tap(find.text('OK'));
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
    expect(find.textContaining('2029'), findsOneWidget, reason: 'clamped to the last allowed day (business day + 3 years)');
    expect(find.textContaining('2099'), findsNothing);
  });

  testWidgets('dog: saved with its sex, pedigree and a first rabies vaccination that fulfils the primo step', (t) async {
    final rig = Rig(speculations: const ['volaille', 'chien']);
    rig.db.seed('dogs', [
      {'id': 'sire1', 'farm_id': kFarmId, 'name': 'Papa', 'sex': 'M', 'created_at': '2020-01-01T00:00:00Z'},
      {'id': 'dam1', 'farm_id': kFarmId, 'name': 'Maman', 'sex': 'F', 'created_at': '2020-01-01T00:00:00Z'},
    ]);
    await pumpRouted(t, const SubjectFormScreen(type: 'dog'), rig);
    expect(find.text('Ajouter un chien'), findsOneWidget);
    await t.enterText(find.byType(TextField).at(0), 'Rex');
    await pick(t, 0, res.label('M', 'fr'));
    // last rabies vaccination: default date of the picker, confirmed
    await t.ensureVisible(find.text('Dernière vaccination antirabique'));
    await t.tap(find.text('Dernière vaccination antirabique'));
    await t.pumpAndSettle();
    await t.tap(find.text('OK'));
    await t.pumpAndSettle();
    expect(find.textContaining('Prochain rappel calculé'), findsWidgets);
    await pick(t, 2, 'Papa');
    await pick(t, 3, 'Maman');
    await t.ensureVisible(find.text('Enregistrer'));
    await t.tap(find.text('Enregistrer'));
    await t.pumpAndSettle();
    final dog = rig.db.tables['dogs']!.firstWhere((d) => d['name'] == 'Rex');
    expect(dog['sex'], 'M');
    expect(dog['sire_id'], 'sire1');
    expect(dog['dam_id'], 'dam1');
    final ev = rig.db.tables['health_events']!.single;
    expect(ev['disease'], 'rage');
    expect(ev['protocol_step'], 'rage_m3');
    expect(ev['subject_id'], dog['id']);
    expect(Dates.daysBetween(ev['event_date'] as String, ev['next_due'] as String), 365);
  });

  test('findForm: species filter and unknown kinds', () {
    expect(findForm(res, 'dog', 'chien'), isNotNull);
    expect(findForm(res, 'dog', 'volaille'), isNull);
    expect(findForm(res, 'batch', 'volaille'), isNotNull);
    expect(findForm(res, 'batch', null), isNull, reason: 'null = unknown species, never any form (R-SPEC-9, revue R-SPEC-8 m1)');
    expect(findForm(res, 'nothing', null), isNull);
  });
}
