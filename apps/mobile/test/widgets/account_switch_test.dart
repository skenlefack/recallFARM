// Revue N-B1: account data cached by the screens (profile of GET /v1/me, trial offer, 429 wait) belong to ONE
// account: after a sign-out and the sign-in of another account, nothing of the first one is shown or used.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/features/my_data/my_data_screen.dart';
import 'package:recallfarm/features/settings/settings_screen.dart';

import 'harness.dart';
import 'password_screens_test.dart' show FakePasswordAuth;

const kUserB = '33333333-aaaa-4aaa-8aaa-333333333333';

Rig switchRig() {
  late Rig rig;
  rig = Rig(api: FakeApi((m, p, b) {
    if (m == 'GET' && p == '/me') {
      return rig.session.userId == kUserB
          ? {'has_password': false, 'email': 'b@exemple.cm', 'email_verified': true}
          : {'has_password': true, 'email': 'a@exemple.cm', 'email_verified': true};
    }
    if (p == '/auth/otp/request') return {'sent': true};
    if (p == '/me/consents') return {'data': []};
    throw offlineError();
  }));
  rig.extraOverrides.add(passwordAuthClientProvider.overrideWithValue(FakePasswordAuth()));
  return rig;
}

void main() {
  setUpAll(() => RfType.useBundledFonts = false);

  testWidgets('Settings: after A signs out and B signs in, the address shown is B\'s', (t) async {
    final rig = switchRig();
    await pumpScreen(t, const Scaffold(body: SettingsScreen()), rig, size: const Size(400, 2000), textScale: 1.0);
    await t.pump(const Duration(milliseconds: 200));
    expect(find.text('Adresse : a@exemple.cm'), findsOneWidget);
    await rig.session.signedIn(userId: kUserB, phone: '+237690000002');
    await t.pump();
    await t.pump(const Duration(milliseconds: 200));
    expect(find.text('Adresse : a@exemple.cm'), findsNothing);
    expect(find.text('Adresse : b@exemple.cm'), findsOneWidget);
  });

  testWidgets('E65: the deletion path is the one of the account signed in (B: no password -> SMS code)', (t) async {
    final rig = switchRig();
    await pumpScreen(t, const Scaffold(body: MyDataScreen()), rig, size: const Size(400, 2000), textScale: 1.0);
    await t.pump(const Duration(milliseconds: 200));
    await rig.session.signedIn(userId: kUserB, phone: '+237690000002');
    await t.pump();
    await t.pump(const Duration(milliseconds: 200));
    await t.ensureVisible(find.widgetWithText(TextButton, 'Supprimer mon compte'));
    await t.tap(find.widgetWithText(TextButton, 'Supprimer mon compte'));
    await t.pumpAndSettle();
    expect(find.text('Entrez votre mot de passe pour confirmer.'), findsNothing, reason: "A's password path not used");
    expect(rig.api.count('POST', '/auth/otp/request'), 1);
  });
}
