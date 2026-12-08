// E20 (dossier 02): reminders and history filtered by subject and by disease; labels from the packs; 360x640 x1.3.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/features/health/health_screen.dart';

import 'harness.dart';
import 'screens_golden_test.dart' show richRig;

Rig filtersRig() {
  final rig = richRig();
  rig.db.tables['dogs']!.add({
    'id': 'd1', 'farm_id': kFarmId, 'name': 'Bobi', 'sex': 'M', 'breed': 'Berger', 'birth_date': '2026-09-01',
    'created_at': '2026-09-02T08:00:00Z',
  });
  return rig;
}

Future<void> choose(WidgetTester t, String fieldLabel, String option) async {
  await t.tap(find.widgetWithText(DropdownButtonFormField<String?>, fieldLabel));
  await t.pumpAndSettle();
  await t.tap(find.text(option).last);
  await t.pumpAndSettle();
}

void main() {
  setUpAll(() {
    RfType.useBundledFonts = false;
    Dates.clock = () => DateTime(2026, 11, 10, 12);
  });
  tearDownAll(() => Dates.clock = DateTime.now);

  testWidgets('by subject: only the reminders and acts of that subject', (t) async {
    await pumpScreen(t, const HealthScreen(), filtersRig(), size: const Size(420, 2400), textScale: 1.0);
    await t.pump(const Duration(milliseconds: 300));
    expect(find.textContaining('« Bobi »'), findsWidgets);
    expect(find.textContaining('Bande A1'), findsWidgets);
    await choose(t, 'Sujet', 'Bobi');
    expect(find.textContaining('« Bobi »'), findsWidgets);
    expect(find.textContaining('Bande A1'), findsNothing);
    await choose(t, 'Sujet', 'Tous');
    expect(find.textContaining('Bande A1'), findsWidgets);
  });

  testWidgets('by disease: label of the pack, other diseases hidden, empty message', (t) async {
    await pumpScreen(t, const HealthScreen(), filtersRig(), size: const Size(420, 2400), textScale: 1.0);
    await t.pump(const Duration(milliseconds: 300));
    await choose(t, 'Maladie', 'Newcastle');
    expect(find.textContaining('Bobi'), findsNothing);
    await choose(t, 'Sujet', 'Bobi');
    expect(find.text('Rien pour ce filtre.'), findsWidgets);
  });

  testWidgets('360x640 x1.3: filters one per line, no overflow', (t) async {
    await pumpScreen(t, const HealthScreen(), filtersRig());
    await t.pump(const Duration(milliseconds: 300));
    expect(t.takeException(), isNull);
  });
}
