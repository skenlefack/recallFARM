// E02 (account): calling codes and countries come from the installed country
// packs, never from a table in the code (Q-MOB-CTRY-01).
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/features/onboarding/account_screen.dart';

import '../widgets/harness.dart';

Map<String, dynamic> bundledCm() => jsonDecode(File('assets/packs/pays.CM.json').readAsStringSync()) as Map<String, dynamic>;

Map<String, dynamic> otherCountry() => {
      'pack': 'pays.BJ',
      'version': '1.0.0',
      'level': 'pays',
      'country': 'BJ',
      'currency': 'XOF',
      'objects': const [],
      'phone': {'calling_code': '229', 'national_numbers': [{'prefixes': ['9'], 'length': 8}], 'national_example': '90 00 00 01'},
    };

Rig rigWith(List<Map<String, dynamic>> packs) {
  final rig = Rig(api: FakeApi((m, p, b) async => {'sent': true, 'retry_after_s': 60}));
  rig.db.seed('param_packs', [
    for (final p in packs) {'id': '${p['pack']}@${p['version']}', 'content': jsonEncode(p)}
  ]);
  return rig;
}

Future<void> typeAndSend(WidgetTester t, String number) async {
  await t.enterText(find.widgetWithText(TextField, 'Téléphone'), number);
  await t.tap(find.text('Recevoir le code'));
  await t.pumpAndSettle();
}

List<Object?> otpBodies(Rig rig) => [
      for (final c in rig.api.calls)
        if (c.$2 == '/auth/otp/request') (c.$3 as Map)['phone']
    ];

void main() {
  testWidgets('a single installed country pack is preselected because it is the only one', (t) async {
    final rig = rigWith([bundledCm()]);
    await pumpScreen(t, const AccountScreen(), rig);
    await t.pumpAndSettle();
    expect(find.text('CM +237'), findsOneWidget);
    expect(find.text('6 90 00 00 01'), findsOneWidget, reason: 'hint from the pack national_example');
    await typeAndSend(t, '6 90 00 00 01');
    expect(otpBodies(rig), ['+237690000001']);
  });

  testWidgets('several country packs: nothing preselected, the user must choose', (t) async {
    final rig = rigWith([bundledCm(), otherCountry()]);
    await pumpScreen(t, const AccountScreen(), rig);
    await t.pumpAndSettle();
    expect(find.text('CM +237'), findsNothing);
    await typeAndSend(t, '90000001');
    expect(find.text('Choisissez un pays.'), findsOneWidget);
    expect(otpBodies(rig), isEmpty);

    await t.tap(find.byType(DropdownButtonFormField<String>));
    await t.pumpAndSettle();
    await t.tap(find.text('BJ +229').last);
    await t.pumpAndSettle();
    await t.tap(find.text('Recevoir le code'));
    await t.pumpAndSettle();
    expect(otpBodies(rig), ['+22990000001']);
  });

  testWidgets('a number that is not of the national shape of the country is refused', (t) async {
    final rig = rigWith([bundledCm()]);
    await pumpScreen(t, const AccountScreen(), rig);
    await t.pumpAndSettle();
    await typeAndSend(t, '7 90 00 00 01');
    expect(find.text('Numéro invalide (format international).'), findsOneWidget);
    expect(otpBodies(rig), isEmpty);
  });

  testWidgets('no country pack with a phone block: no country, an international number still works', (t) async {
    final cm = bundledCm()..remove('phone');
    final rig = rigWith([cm]);
    await pumpScreen(t, const AccountScreen(), rig);
    await t.pumpAndSettle();
    expect(find.textContaining('+237'), findsNothing);
    await typeAndSend(t, '690000001');
    expect(otpBodies(rig), isEmpty);
    await typeAndSend(t, '+237 690 00 00 01');
    expect(otpBodies(rig), ['+237690000001']);
  });
}
