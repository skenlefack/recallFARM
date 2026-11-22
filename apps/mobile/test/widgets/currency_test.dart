// Regle non negociable : jamais de devise ni de pays en dur (EF-ECO / EF-ONB-02).
// La devise vient de l'exploitation (API) ou du pack pays ; sinon aucune valeur inventee
// et aucune saisie de montant possible.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/data/models.dart';
import 'package:recallfarm/core/params/resolution.dart';
import 'package:recallfarm/core/widgets/common.dart';
import 'package:recallfarm/features/economy/expenses_screen.dart';
import 'package:recallfarm/features/economy/sales_screen.dart';
import 'package:recallfarm/features/home/home_data.dart';
import 'package:recallfarm/features/onboarding/farm_setup_screen.dart';

import 'harness.dart';

Map<String, dynamic> farmWithout({bool country = false, bool currency = false}) => {
      ...farmRow(),
      if (!country) 'country': null,
      if (!currency) 'currency': null,
    };

void main() {
  test('Farm: no country and no currency are invented', () {
    final f = Farm({'id': 'x', 'name': 'F'});
    expect(f.country, isNull);
    expect(f.currency, isNull);
  });

  testWidgets('expense form without known currency: no XAF, amount locked, save disabled', (t) async {
    final rig = Rig(farm: farmWithout());
    await pumpScreen(t, const ExpenseFormScreen(), rig);
    expect(find.textContaining('XAF'), findsNothing);
    expect(find.textContaining('FCFA'), findsNothing);
    expect(find.textContaining('Devise inconnue'), findsOneWidget);
    final amount = t.widget<TextField>(find.byType(TextField).at(1));
    expect(amount.enabled, isFalse);
    expect(t.widget<PillButton>(find.byType(PillButton).first).onPressed, isNull);
  });

  testWidgets('sale form without known currency: price locked, save disabled', (t) async {
    final rig = Rig(farm: farmWithout());
    await pumpScreen(t, const SaleFormScreen(), rig);
    expect(find.textContaining('XAF'), findsNothing);
    expect(find.textContaining('Devise inconnue'), findsOneWidget);
    expect(t.widget<PillButton>(find.byType(PillButton).first).onPressed, isNull);
  });

  testWidgets('expense form with the farm currency from the API: amount editable', (t) async {
    final rig = Rig(farm: {...farmRow(), 'currency': 'XOF'});
    await pumpScreen(t, const ExpenseFormScreen(), rig);
    expect(find.textContaining('Devise inconnue'), findsNothing);
    expect(t.widget<PillButton>(find.byType(PillButton).first).onPressed, isNotNull);
  });

  testWidgets('currency falls back to the resolved country pack, never to a constant', (t) async {
    final rig = Rig(farm: farmWithout(country: true));
    final pack = jsonDecode(File('assets/packs/pays.CM.json').readAsStringSync()) as Map<String, dynamic>;
    final packed = {...pack, 'currency': 'ZZZ'}; // sentinel proves it is read from the pack
    rig.db.seed('param_packs', [
      {'id': 'pays.CM@1', 'content': jsonEncode(packed)}
    ]);
    late WidgetRef captured;
    await pumpScreen(
        t,
        Consumer(builder: (c, ref, _) {
          captured = ref;
          return const SizedBox();
        }),
        rig);
    final cur = await captured.read(farmCurrencyProvider.future);
    expect(cur?.code, 'ZZZ');
  });

  testWidgets('no currency anywhere: farmCurrencyProvider is null', (t) async {
    final rig = Rig(farm: farmWithout());
    late WidgetRef captured;
    await pumpScreen(
        t,
        Consumer(builder: (c, ref, _) {
          captured = ref;
          return const SizedBox();
        }),
        rig);
    expect(await captured.read(farmCurrencyProvider.future), isNull);
  });

  testWidgets('farm setup: no country preselected, none saved without a choice', (t) async {
    final rig = Rig();
    rig.db.seed('param_packs', [
      for (final c in const ['pays.CM'])
        {'id': '$c@1', 'content': File('assets/packs/$c.json').readAsStringSync()}
    ]);
    await pumpScreen(t, const FarmSetupScreen(), rig);
    await t.pumpAndSettle();
    expect(find.text('Cameroun'), findsNothing);
    expect(find.textContaining('Devise :'), findsNothing);
    await t.tap(find.byType(DropdownButtonFormField<String>));
    await t.pumpAndSettle();
    expect(find.text('Cameroun'), findsOneWidget); // offered by the published country pack
    await t.tapAt(const Offset(5, 5));
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextFormField).first, 'Ferme de Mfou');
    await t.tap(find.byType(PillButton).last);
    await t.pumpAndSettle();
    expect(find.text('Choisissez un pays.'), findsOneWidget);
    expect(rig.db.tables['farms']!.where((f) => f['name'] == 'Ferme de Mfou'), isEmpty);
  });

  testWidgets('m7: known farm currency survives a failed pack resolution (symbol = code)', (t) async {
    final rig = Rig(farm: {...farmRow(), 'currency': 'XOF'}, resolutionError: true);
    late WidgetRef captured;
    await pumpScreen(
        t,
        Consumer(builder: (c, ref, _) {
          captured = ref;
          return const SizedBox();
        }),
        rig);
    final cur = await captured.read(farmCurrencyProvider.future);
    expect(cur?.code, 'XOF');
    expect(cur?.symbol, 'XOF');
  });

  test('m6: the latest published country pack decides the currency', () {
    ParamPack p(String v, String? cur) =>
        ParamPack(code: 'pays.CM', version: v, level: 'pays', objects: const [], country: 'CM', currency: cur);
    expect(countryCurrency([p('1.0.0', 'AAA'), p('1.10.0', 'BBB'), p('1.2.0', 'CCC')], 'CM'), 'BBB');
    expect(countryCurrency([p('1.0.0', 'AAA'), p('2.0.0', null)], 'CM'), isNull);
    expect(countryCurrency([p('1.0.0', 'AAA')], 'SN'), isNull);
  });

  testWidgets('m6: E04 refuses a country pack without currency (button off, message)', (t) async {
    final rig = Rig();
    final pack = jsonDecode(File('assets/packs/pays.CM.json').readAsStringSync()) as Map<String, dynamic>;
    rig.db.seed('param_packs', [
      {'id': 'pays.CM@1', 'content': jsonEncode({...pack, 'currency': null})}
    ]);
    await pumpScreen(t, const FarmSetupScreen(), rig);
    await t.pumpAndSettle();
    await t.tap(find.byType(DropdownButtonFormField<String>));
    await t.pumpAndSettle();
    await t.tap(find.text('Cameroun').last);
    await t.pumpAndSettle();
    expect(find.textContaining('Devise inconnue'), findsOneWidget);
    expect(t.widget<PillButton>(find.byType(PillButton).last).onPressed, isNull);
  });
}
