import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/features/health/health_event_form_screen.dart';

import '../widgets/harness.dart';
import 'support.dart';

/// E41 / EF-SAN, RG-VAC-01 : enregistrement d'un acte et confirmation d'un rappel, hors ligne.
const _spec = ['volaille', 'chien'];

Rig _rig() {
  final rig = Rig(speculations: _spec);
  rig.db
    ..seed('batches', [
      {'id': 'b1', 'farm_id': kFarmId, 'name': 'Bande A', 'species': 'volaille', 'production_type': 'chair', 'initial_count': 100, 'start_date': '2026-11-01', 'status': 'en_cours', 'created_at': '2026-11-01T08:00:00Z'},
    ])
    ..seed('dogs', [
      {'id': 'd1', 'farm_id': kFarmId, 'name': 'Rex', 'sex': 'M', 'birth_date': '2026-09-01', 'created_at': '2026-09-02T08:00:00Z', 'attributes': {'role': 'garde'}},
    ]);
  return rig;
}

void main() {
  setUpAll(() => Dates.clock = () => DateTime(2026, 11, 10, 12));
  tearDownAll(() => Dates.clock = DateTime.now);

  group('parseSubjectRef', () {
    test('batch:<id> and dog:<id>, anything else is null', () {
      expect(parseSubjectRef('batch:abc'), ('batch', 'abc'));
      expect(parseSubjectRef('dog:x:y'), ('dog', 'x:y'));
      expect(parseSubjectRef('nocolon'), isNull);
      expect(parseSubjectRef(':x'), isNull);
      expect(parseSubjectRef(null), isNull);
    });
  });

  Future<void> choose(WidgetTester t, Finder dropdown, String label) async {
    await t.ensureVisible(dropdown);
    await t.tap(dropdown);
    await t.pumpAndSettle();
    await t.tap(find.text(label).last);
    await t.pumpAndSettle();
  }

  Finder dd(int i) => find.byWidgetPredicate((w) => w is DropdownButtonFormField).at(i);
  final res = loadResolution(speculations: _spec);

  testWidgets('vaccination without a disease is refused with a clear message', (t) async {
    final rig = _rig();
    await pumpRouted(t, const HealthEventFormScreen(subjectRef: 'batch:b1'), rig);
    await t.tap(find.text('Enregistrer & programmer le rappel'));
    await t.pumpAndSettle();
    expect(find.text('La maladie est obligatoire pour une vaccination.'), findsOneWidget);
    expect(rig.db.tables['health_events'] ?? const [], isEmpty);
  });

  testWidgets('a dog rabies vaccination computes the yearly next due and records the act', (t) async {
    final rig = _rig();
    final router = await pumpRouted(t, const HealthEventFormScreen(subjectRef: 'dog:d1'), rig);
    await choose(t, dd(1), res.label('rage', 'fr'));
    await t.enterText(find.widgetWithText(TextField, 'Produit'), 'Rabisin');
    await t.enterText(find.widgetWithText(TextField, 'N° de lot'), 'L42');
    await t.enterText(find.widgetWithText(TextField, 'Réalisé par'), 'Dr Ba');
    await t.pumpAndSettle();
    expect(find.textContaining('Rappel envoyé à J-7'), findsOneWidget);
    await t.ensureVisible(find.text('Enregistrer & programmer le rappel'));
    await t.tap(find.text('Enregistrer & programmer le rappel'));
    await t.pumpAndSettle();
    final ev = rig.db.tables['health_events']!.single;
    expect(ev['disease'], 'rage');
    expect(ev['event_type'], 'vaccination');
    expect(ev['product'], 'Rabisin');
    expect(ev['product_batch_no'], 'L42');
    expect(ev['performed_by'], 'Dr Ba');
    expect(ev['event_date'], '2026-11-10');
    expect(ev['next_due'], '2027-11-10');
    expect(ev['subject_id'], 'd1');
    expect(find.text('Acte enregistré, rappels recalculés.'), findsOneWidget);
    expect(location(router), '/');
  });

  testWidgets('a treatment shows the withdrawal dates; stock consumption writes an outgoing movement', (t) async {
    final rig = _rig();
    await pumpRouted(t, const HealthEventFormScreen(subjectRef: 'batch:b1'), rig);
    expect(find.text("Délai d'attente viande jusqu'au"), findsNothing);
    await t.tap(find.text('Traitement'));
    await t.pumpAndSettle();
    expect(find.text("Délai d'attente viande jusqu'au"), findsOneWidget);
    await t.ensureVisible(find.text('Sortie de stock du produit'));
    await t.tap(find.text('Sortie de stock du produit'));
    await t.pumpAndSettle();
    await choose(t, dd(2), res.label('vaccin_newcastle', 'fr'));
    await t.ensureVisible(find.text('Enregistrer & programmer le rappel'));
    await t.tap(find.text('Enregistrer & programmer le rappel'));
    await t.pumpAndSettle();
    final mv = rig.db.tables['stock_movements']!.single;
    expect(mv['direction'], 'sortie');
    expect(mv['item_id'], 'vaccin_newcastle');
    expect(mv['quantity'], 1);
    expect(rig.db.tables['health_events']!.single['stock_movement_id'], mv['id']);
    expect(rig.db.tables['health_events']!.single['event_type'], 'traitement');
  });

  testWidgets('from a reminder: subject locked, protocol step kept, event recorded and the reminder confirmed', (t) async {
    final rig = _rig();
    await pumpRouted(t, const HealthEventFormScreen(reminderKey: 'd1:rage_m3'), rig);
    expect(find.text('Confirmer le rappel'), findsOneWidget);
    expect(find.text('Rex'), findsWidgets);
    await t.ensureVisible(find.text('Enregistrer & programmer le rappel'));
    await t.tap(find.text('Enregistrer & programmer le rappel'));
    await t.pumpAndSettle();
    final ev = rig.db.tables['health_events']!.single;
    expect(ev['protocol_step'], 'rage_m3');
    expect(ev['disease'], 'rage');
    expect(ev['subject_id'], 'd1');
  });

  testWidgets('no active subject: explains instead of showing a form', (t) async {
    final rig = Rig(speculations: _spec);
    await pumpRouted(t, const HealthEventFormScreen(), rig);
    expect(find.text('Aucun lot ou animal actif.'), findsOneWidget);
    final save = find.widgetWithText(ElevatedButton, 'Enregistrer & programmer le rappel');
    expect(save, findsNothing);
  });
}
