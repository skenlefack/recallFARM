// Revue C5 and C6 (ME-01, D-11 point 6): « Fait » in read-only really writes and shows no read-only message (E10,
// E22); locks of the dog sheet « Enregistrer un acte », of the batch actions and of the SimpleListPage CTA; a double
// tap on a recurrent task completes it once (one next occurrence).
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/core/widgets/common.dart';
import 'package:recallfarm/features/dogs/dog_profile_screen.dart';
import 'package:recallfarm/features/economy/sales_screen.dart';
import 'package:recallfarm/features/health/health_event_form_screen.dart';
import 'package:recallfarm/features/home/home_screen.dart';
import 'package:recallfarm/features/livestock/batch_detail_screen.dart';
import 'package:recallfarm/features/tasks/tasks_screen.dart';

import '../features/support.dart';
import 'access_read_only_test.dart' show kReadOnlyState, kReminderKey, rigWith;
import 'harness.dart';
import 'screens_golden_test.dart' show kBatchId, kDogId, richRig;

const kBlocked = 'Vos données restent visibles. Payez pour continuer à saisir.';

int acts(Rig rig) => (rig.db.tables['health_events'] ?? const []).length;

void main() {
  setUpAll(() {
    RfType.useBundledFonts = false;
    Dates.clock = () => DateTime(2026, 11, 10, 12);
  });
  tearDownAll(() => Dates.clock = DateTime.now);

  testWidgets('E10 read-only: « C\'est fait » on a reminder writes the act, no read-only message', (t) async {
    final rig = rigWith(kReadOnlyState);
    await pumpScreen(t, const Scaffold(body: HomeScreen()), rig, size: const Size(400, 1600), textScale: 1.0);
    await t.pump(const Duration(milliseconds: 300));
    final before = acts(rig);
    final done = find.widgetWithText(PillButton, "C'est fait");
    expect(t.widget<PillButton>(done).onPressed, isNotNull);
    await t.tap(done);
    await t.pump();
    await t.pump(const Duration(milliseconds: 300));
    expect(acts(rig), before + 1, reason: 'the act of the reminder is written (rappel_fait allowed)');
    expect(find.text('Enregistré — sera synchronisé.'), findsOneWidget);
    expect(find.descendant(of: find.byType(SnackBar), matching: find.text(kBlocked)), findsNothing);
  });

  testWidgets('E22 read-only: confirming a reminder writes the act, no read-only message', (t) async {
    final rig = rigWith(kReadOnlyState);
    await pumpRouted(t, const HealthEventFormScreen(reminderKey: kReminderKey), rig);
    final before = acts(rig);
    final save = find.widgetWithText(PillButton, 'Enregistrer & programmer le rappel');
    await t.ensureVisible(save);
    await t.tap(save);
    await t.pumpAndSettle();
    expect(acts(rig), before + 1);
    expect(find.descendant(of: find.byType(SnackBar), matching: find.text(kBlocked)), findsNothing);
  });

  testWidgets('read-only locks: dog « Enregistrer un acte », batch actions, SimpleListPage CTA', (t) async {
    await pumpRouted(t, const DogProfileScreen(id: kDogId), rigWith(kReadOnlyState));
    // Visibly inactive: no button, a lock and the reason (fidelite 2).
    expect(find.widgetWithText(TextButton, 'Enregistrer un acte'), findsNothing);
    expect(find.text('Enregistrer un acte · Lecture seule'), findsOneWidget);
    expect(find.byIcon(Icons.lock_outline), findsWidgets);

    await pumpRouted(t, const BatchDetailScreen(id: kBatchId), rigWith(kReadOnlyState));
    for (final label in ['Journal du jour', 'Vacciner / soigner', 'Vendre']) {
      expect(t.widget<PillButton>(find.widgetWithText(PillButton, label)).onPressed, isNull, reason: label);
    }

    await pumpRouted(t, const SalesScreen(), rigWith(kReadOnlyState));
    expect(t.widget<PillButton>(find.widgetWithText(PillButton, 'Nouvelle vente')).onPressed, isNull);
    expect(find.text(kBlocked), findsOneWidget);
  });

  testWidgets('C5 double tap on a recurrent task: completed once, one next occurrence', (t) async {
    final rig = richRig();
    rig.db.tables['tasks'] = [
      {
        'id': 'task-r',
        'farm_id': kFarmId,
        'title': 'Changer la litière',
        'due_date': '2026-11-10',
        'status': 'a_faire',
        'recurrence': 'FREQ=WEEKLY',
        'date_key': '2026-11-10',
      }
    ];
    await pumpRouted(t, const TasksScreen(), rig);
    final box = find.byType(CheckboxListTile).first;
    await t.tap(box);
    await t.tap(box, warnIfMissed: false);
    await t.pump();
    await t.pumpAndSettle();
    final rows = rig.db.tables['tasks']!;
    expect(rows.where((r) => r['status'] == 'fait'), hasLength(1));
    expect(rows.where((r) => r['status'] == 'a_faire' && r['due_date'] == '2026-11-17'), hasLength(1));
  });
}
