import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/i18n/strings_en.dart';
import 'package:recallfarm/core/i18n/strings_fr.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/features/economy/sales_screen.dart';
import 'package:recallfarm/features/home/home_data.dart';
import 'package:recallfarm/features/home/quick_entry_sheet.dart';
import 'package:recallfarm/features/livestock/livestock_screen.dart';

import '../widgets/harness.dart';
import 'support.dart';

/// Le chien (ou le lot) n'est propose que si la ferme a cette entite (pack), jamais par defaut.
String fr(String k) => kStringsFr[k]!;

const _poultry = ['volaille'];
const _dogOnly = ['chien'];
const _mixed = ['volaille', 'chien'];

Future<void> _openSheet(WidgetTester t, List<String> spec) async {
  await pumpRouted(
      t,
      Builder(builder: (c) => Scaffold(body: Center(child: TextButton(onPressed: () => showQuickEntrySheet(c), child: const Text('OPEN'))))),
      Rig(speculations: spec),
      size: const Size(400, 1000));
  await t.tap(find.text('OPEN'));
  await t.pumpAndSettle();
}

Future<HomeData> _home(WidgetTester t, List<String> spec) async {
  late WidgetRef captured;
  await pumpRouted(
      t,
      Consumer(builder: (c, ref, _) {
        captured = ref;
        return const SizedBox();
      }),
      Rig(speculations: spec));
  return captured.read(homeDataProvider.future);
}

void main() {
  setUpAll(() => Dates.clock = () => DateTime(2026, 11, 10, 12));
  tearDownAll(() => Dates.clock = DateTime.now);

  group('quick entry sheet', () {
    testWidgets('poultry only: lot yes, dog no', (t) async {
      await _openSheet(t, _poultry);
      expect(find.text(fr('qe_batch')), findsOneWidget);
      expect(find.text(fr('qe_dog')), findsNothing);
    });
    testWidgets('dog only: dog yes, lot no', (t) async {
      await _openSheet(t, _dogOnly);
      expect(find.text(fr('qe_dog')), findsOneWidget);
      expect(find.text(fr('qe_batch')), findsNothing);
    });
    testWidgets('mixed: both', (t) async {
      await _openSheet(t, _mixed);
      expect(find.text(fr('qe_dog')), findsOneWidget);
      expect(find.text(fr('qe_batch')), findsOneWidget);
    });
  });

  group('home KPI', () {
    testWidgets('poultry farm without lot: poultry KPI empty, never the dogs one', (t) async {
      final h = await _home(t, _poultry);
      expect(h.kpi.labelKey, 'kpi_mortality_7d');
      expect(h.kpi.value, isNull);
    });
    testWidgets('dog only farm: dogs KPI', (t) async {
      final h = await _home(t, _dogOnly);
      expect(h.kpi.labelKey, 'kpi_dogs_rabies_ok');
    });
    testWidgets('mixed farm without lot: existing logic (dogs KPI)', (t) async {
      final h = await _home(t, _mixed);
      expect(h.kpi.labelKey, 'kpi_dogs_rabies_ok');
    });
  });

  group('empty herd message', () {
    Future<void> pump(WidgetTester t, List<String> spec) => pumpRouted(t, const LivestockScreen(), Rig(speculations: spec));
    testWidgets('poultry only', (t) async {
      await pump(t, _poultry);
      expect(find.text(fr('livestock_empty_batch')), findsOneWidget);
      expect(find.textContaining('chien'), findsNothing);
    });
    testWidgets('dog only', (t) async {
      await pump(t, _dogOnly);
      expect(find.text(fr('livestock_empty_dog')), findsOneWidget);
      expect(find.textContaining('lot'), findsNothing);
    });
    testWidgets('mixed', (t) async {
      await pump(t, _mixed);
      expect(find.text(fr('livestock_empty')), findsOneWidget);
    });
  });

  group('sale product list', () {
    testWidgets('poultry only: no puppy product', (t) async {
      await pumpRouted(t, const SaleFormScreen(), Rig(speculations: _poultry));
      await t.tap(find.byType(DropdownButtonFormField<String>).first);
      await t.pumpAndSettle();
      expect(find.text(fr('product_chiot')), findsNothing);
      expect(find.text(fr('product_oeufs_plateau')), findsWidgets);
    });
    testWidgets('mixed: puppy product listed', (t) async {
      await pumpRouted(t, const SaleFormScreen(), Rig(speculations: _mixed));
      await t.tap(find.byType(DropdownButtonFormField<String>).first);
      await t.pumpAndSettle();
      expect(find.text(fr('product_chiot')), findsWidgets);
    });
  });

  test('i18n parity of the new keys', () {
    for (final k in ['livestock_empty_batch', 'livestock_empty_dog', 'livestock_empty_none']) {
      expect(kStringsFr.containsKey(k), isTrue, reason: k);
      expect(kStringsEn.containsKey(k), isTrue, reason: k);
    }
  });
}
