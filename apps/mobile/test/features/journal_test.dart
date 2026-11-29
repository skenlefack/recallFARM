import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/features/journal/journal_screen.dart';

import '../widgets/harness.dart';
import 'support.dart';

/// E13 / EF-JOU, RG-JOU-03, RG-JOU-05, RG-JOU-06 : journal quotidien hors ligne.
const _spec = ['volaille', 'chien'];

Map<String, dynamic> _batch(String id, String name, {String type = 'chair', int count = 100}) => {
      'id': id, 'farm_id': kFarmId, 'name': name, 'species': 'volaille', 'production_type': type,
      'initial_count': count, 'start_date': '2026-11-01', 'status': 'en_cours', 'created_at': '2026-11-01T08:00:00Z'
    };

Rig _rig({List<Map<String, dynamic>>? batches, List<Map<String, dynamic>> dogs = const []}) {
  final rig = Rig(speculations: _spec);
  rig.db
    ..seed('batches', batches ?? [_batch('b1', 'Bande A')])
    ..seed('dogs', dogs);
  return rig;
}

void main() {
  setUpAll(() => Dates.clock = () => DateTime(2026, 11, 10, 12));
  tearDownAll(() => Dates.clock = DateTime.now);

  testWidgets('no active subject: empty state with a way to add an animal', (t) async {
    final router = await pumpRouted(t, const JournalScreen(), _rig(batches: []));
    expect(find.text('Aucun lot ou animal actif.'), findsOneWidget);
    await t.tap(find.text('Ajouter un animal'));
    await t.pumpAndSettle();
    expect(location(router), '/livestock');
  });

  testWidgets('broiler batch: a 5 % daily mortality is saved then flagged by the local alert rule', (t) async {
    final rig = _rig();
    final router = await pumpRouted(t, const JournalScreen(), rig);
    expect(find.textContaining('Bande A'), findsWidgets);
    await t.enterText(find.byType(TextField).first, '5');
    await t.pump();
    await t.tap(find.text('Enregistrer'));
    await t.pumpAndSettle();
    final log = rig.db.tables['daily_logs']!.single;
    expect(log['mortality'], 5);
    expect(log['subject_id'], 'b1');
    expect(log['log_date'], '2026-11-10');
    expect(log['present_count'], 100);
    expect(find.text('Signal anormal'), findsOneWidget);
    await t.tap(find.text('Plus tard'));
    await t.pumpAndSettle();
    expect(find.text('Journal enregistré'), findsOneWidget);
    expect(location(router), '/');
  });

  testWidgets('low mortality: no alert dialog', (t) async {
    final rig = _rig(batches: [_batch('b1', 'Bande A', count: 1000)]);
    await pumpRouted(t, const JournalScreen(), rig);
    await t.enterText(find.byType(TextField).first, '2');
    await t.tap(find.text('Enregistrer'));
    await t.pumpAndSettle();
    expect(find.text('Signal anormal'), findsNothing);
    expect(rig.db.tables['daily_logs'], hasLength(1));
  });

  testWidgets('RG-JOU-03: mortality above the present count is refused and nothing is saved', (t) async {
    final rig = _rig(batches: [_batch('b1', 'Bande A', count: 3)]);
    await pumpRouted(t, const JournalScreen(), rig);
    await t.enterText(find.byType(TextField).first, '5');
    await t.tap(find.text('Enregistrer'));
    await t.pumpAndSettle();
    expect(find.textContaining('RG-JOU-03'), findsOneWidget);
    expect(rig.db.tables['daily_logs'] ?? const [], isEmpty);
  });

  testWidgets('RG-JOU-05: reopening the same day loads the entry and a second save updates it', (t) async {
    final rig = _rig();
    rig.db.seed('daily_logs', [
      {'id': 'l1', 'farm_id': kFarmId, 'subject_id': 'b1', 'subject_type': 'batch', 'log_date': '2026-11-10', 'mortality': 1, 'feed_kg': 12}
    ]);
    await pumpRouted(t, const JournalScreen(subjectRef: 'batch:b1'), rig);
    expect(find.widgetWithText(TextField, '1'), findsWidgets);
    await t.enterText(find.byType(TextField).first, '0');
    await t.tap(find.text('Enregistrer'));
    await t.pumpAndSettle();
    final logs = rig.db.tables['daily_logs']!;
    expect(logs, hasLength(1));
    expect(logs.single['id'], 'l1');
  });

  testWidgets('several subjects: chips switch the logged subject; layer batch asks for eggs', (t) async {
    final rig = _rig(batches: [_batch('b1', 'Bande A'), _batch('b2', 'Pondeuses', type: 'ponte', count: 2000)]);
    await pumpRouted(t, const JournalScreen(), rig);
    expect(find.text('Œufs ramassés *'), findsOneWidget, reason: 'the laying batch is preferred');
    await t.tap(find.text('Bande A'));
    await t.pumpAndSettle();
    expect(find.text('Œufs ramassés *'), findsNothing);
    await t.tap(find.text('Pondeuses'));
    await t.pumpAndSettle();
    await t.tap(find.bySemanticsLabel('Plus'));
    await t.pumpAndSettle();
    expect(find.textContaining('Taux de ponte'), findsOneWidget);
  });

  testWidgets('connected water meter value is offered from the cached live tiles', (t) async {
    final rig = _rig();
    rig.db.kv['live.$kFarmId'] = jsonEncode({
      'data': {'tiles': [{'metric': 'water', 'value': 412, 'unit': 'L'}]},
      'at': '2026-11-10T08:00:00Z'
    });
    await pumpRouted(t, const JournalScreen(), rig);
    expect(find.textContaining('412'), findsWidgets);
    expect(find.text('du compteur connecté'), findsOneWidget);
  });

  testWidgets('dog journal; date chip opens the date picker; voice note is announced as coming soon', (t) async {
    final rig = _rig(batches: [], dogs: [
      {'id': 'd1', 'farm_id': kFarmId, 'name': 'Rex', 'sex': 'M', 'created_at': '2026-01-01T00:00:00Z'}
    ]);
    await pumpRouted(t, const JournalScreen(subjectRef: 'dog:d1'), rig);
    expect(find.textContaining('Rex'), findsWidgets);
    await t.tap(find.textContaining('2026').first);
    await t.pumpAndSettle();
    await t.tap(find.text('OK'));
    await t.pumpAndSettle();
    await t.ensureVisible(find.text('Ajouter une note vocale'));
    await t.tap(find.text('Ajouter une note vocale'));
    await t.pump();
    expect(find.textContaining('bientôt disponible'), findsOneWidget);
  });
}
