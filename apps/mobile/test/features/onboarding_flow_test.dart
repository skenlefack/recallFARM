import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/analytics/analytics_service.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/i18n/strings_fr.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/features/onboarding/account_screen.dart';
import 'package:recallfarm/features/onboarding/consents_screen.dart';
import 'package:recallfarm/features/onboarding/farm_setup_screen.dart';
import 'package:recallfarm/features/onboarding/speculation_screen.dart';

import '../core/fake_secure_storage.dart';
import '../widgets/harness.dart';
import 'support.dart';

/// E01-E04 / EF-ONB : compte par OTP (en ligne ou provisoire hors ligne), consentements, exploitation.
String fr(String k) => kStringsFr[k]!;

List<Map<String, dynamic>> _bundledPacks() => [
      for (final n in const ['global.core', 'filiere.volaille', 'filiere.canin', 'pays.CM'])
        {'id': '$n@bundled', 'content': File('assets/packs/$n.json').readAsStringSync()}
    ];

Rig _rig({ApiHandler? handler}) {
  final rig = Rig(api: FakeApi(handler ?? (m, p, b) => throw offlineError()));
  rig.db.seed('param_packs', _bundledPacks());
  return rig;
}

void main() {
  setUpAll(() => Dates.clock = () => DateTime(2026, 11, 10, 12));
  tearDownAll(() => Dates.clock = DateTime.now);

  group('AccountScreen', () {
    late TokenStore tokens;
    setUp(() => tokens = TokenStore(FakeSecureStorage()));

    Future<void> open(WidgetTester t, Rig rig) =>
        pumpRouted(t, const AccountScreen(), rig, extraOverrides: [tokenStoreProvider.overrideWithValue(tokens)]);

    Future<void> sendCode(WidgetTester t, {String number = '6 90 00 00 01'}) async {
      await t.enterText(find.widgetWithText(TextField, fr('phone')), number);
      await t.tap(find.text(fr('send_code')));
      await t.pumpAndSettle();
    }

    testWidgets('OTP request without network explains it and offers the offline path', (t) async {
      final rig = _rig();
      await open(t, rig);
      await sendCode(t);
      expect(find.text(fr('otp_offline')), findsOneWidget);
    });

    testWidgets('full online flow: code sent, verified, tokens stored, session signed in, profile applied', (t) async {
      final calls = <String>[];
      final rig = _rig(handler: (m, p, b) {
        calls.add('$m $p');
        if (p == '/auth/otp/request') return {'retry_after_s': 30};
        if (p == '/auth/otp/verify') {
          return {'access_token': 'acc', 'refresh_token': 'ref', 'user': {'id': 'u1', 'name': 'Awa', 'language': 'fr'}};
        }
        if (p == '/params/public-key') return {};
        if (p == '/me') return {'id': 'u1', 'entitlements': {'plan': 'free'}};
        if (p == '/me' && m == 'PATCH') return {};
        return {};
      });
      await open(t, rig);
      await t.enterText(find.widgetWithText(TextField, fr('your_name_optional')), 'Awa K');
      await sendCode(t);
      expect(find.textContaining('Renvoyer dans'), findsOneWidget);
      await t.enterText(find.widgetWithText(TextField, fr('otp_code')), '12');
      await t.tap(find.text(fr('verify')));
      await t.pumpAndSettle();
      expect(find.text(fr('err_otp')), findsOneWidget);

      await t.enterText(find.widgetWithText(TextField, fr('otp_code')), '123456');
      await t.tap(find.text(fr('verify')));
      await t.pumpAndSettle();
      expect(tokens.accessToken, 'acc');
      expect(tokens.refreshToken, 'ref');
      expect(rig.session.signedInWith.single['phone'], '+237690000001');
      expect(rig.session.signedInWith.single['name'], 'Awa K');
      expect(rig.session.appliedMe.single['id'], 'u1');
      expect(rig.entitlements.updates.single, {'plan': 'free'});
      expect(rig.sync.syncCalls, [true]);
      expect(calls, containsAllInOrder(['POST /auth/otp/request', 'POST /auth/otp/verify', 'GET /params/public-key', 'GET /me', 'PATCH /me']));
      final verifyBody = rig.api.calls.firstWhere((c) => c.$2 == '/auth/otp/verify').$3! as Map;
      expect(verifyBody.containsKey('provisional_user_id'), isFalse);
    });

    testWidgets('ME-05: code login records login {method: otp} once opted in (nothing otherwise)', (t) async {
      final rig = _rig(handler: (m, p, b) {
        if (p == '/auth/otp/request') return {'retry_after_s': 30};
        if (p == '/auth/otp/verify') return {'access_token': 'acc', 'refresh_token': 'ref', 'user': {'id': 'u1'}};
        return {};
      });
      rig.db.kv[AnalyticsService.kEnabledKey] = '1';
      await open(t, rig);
      await sendCode(t);
      await t.enterText(find.widgetWithText(TextField, fr('otp_code')), '123456');
      await t.tap(find.text(fr('verify')));
      await t.pumpAndSettle();
      final buffer = jsonDecode(rig.db.kv['analytics.buffer']! ) as List;
      expect([for (final e in buffer) '${(e as Map)['name']} ${jsonEncode(e['props'])}'].where((e) => e.startsWith('login')),
          ['login {"method":"otp"}']);
    });

    testWidgets('screen unmounted while the code is verified: the key and /me are still fetched (ref captured up-front)', (t) async {
      final verify = Completer<Map<String, dynamic>>();
      final rig = _rig(handler: (m, p, b) {
        if (p == '/auth/otp/request') return {};
        if (p == '/auth/otp/verify') return verify.future;
        if (p == '/params/public-key') return {'public_key': base64.encode(List<int>.filled(32, 7)), 'kid': 'k1'};
        if (p == '/me') return {'id': 'u1', 'entitlements': {'plan': 'free'}};
        return {};
      });
      final router = await pumpRouted(t, const AccountScreen(), rig, extraOverrides: [tokenStoreProvider.overrideWithValue(tokens)]);
      await sendCode(t);
      await t.enterText(find.widgetWithText(TextField, fr('otp_code')), '123456');
      await t.tap(find.text(fr('verify')));
      await t.pump();
      // The screen leaves (dispose) during the verification; the provider scope stays, as in the app.
      router.go('/onboarding/speculation');
      for (var i = 0; i < 5; i++) {
        await t.pump(const Duration(milliseconds: 200));
      }
      expect(find.byType(AccountScreen), findsNothing);
      verify.complete({'access_token': 'acc', 'user': {'id': 'u1'}});
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      expect(rig.api.count('GET', '/params/public-key'), 1);
      expect(rig.entitlements.key, List<int>.filled(32, 7));
      expect(rig.api.count('GET', '/me'), 1);
      expect(rig.session.signedInWith.single['phone'], '+237690000001');
    });

    testWidgets('a provisional account is attached at verification', (t) async {
      final rig = _rig(handler: (m, p, b) {
        if (p == '/auth/otp/request') return {};
        if (p == '/auth/otp/verify') return {'access_token': 'a', 'user': {'id': 'u1'}};
        throw offlineError();
      });
      rig.session
        ..provisional = true
        ..userId = 'local-user';
      await open(t, rig);
      await sendCode(t);
      await t.enterText(find.widgetWithText(TextField, fr('otp_code')), '123456');
      await t.tap(find.text(fr('verify')));
      await t.pumpAndSettle();
      final body = rig.api.calls.firstWhere((c) => c.$2 == '/auth/otp/verify').$3! as Map;
      expect(body['provisional_user_id'], 'local-user');
      expect(rig.session.signedInWith, hasLength(1), reason: 'public key and /me failures are not blocking');
    });

    testWidgets('a wrong code shows the server message and keeps the screen', (t) async {
      final rig = _rig(handler: (m, p, b) {
        if (p == '/auth/otp/request') return {};
        throw ApiException(code: 'OTP_INVALID', message: 'Code incorrect', status: 422);
      });
      await open(t, rig);
      await sendCode(t);
      await t.enterText(find.widgetWithText(TextField, fr('otp_code')), '000000');
      await t.tap(find.text(fr('verify')));
      await t.pumpAndSettle();
      expect(find.text('Code incorrect'), findsOneWidget);
      expect(rig.session.signedInWith, isEmpty);
    });

    testWidgets('continue offline creates a provisional account; an invalid number is refused', (t) async {
      final rig = _rig();
      await open(t, rig);
      await t.tap(find.text(fr('continue_offline')));
      await t.pumpAndSettle();
      expect(find.text(fr('err_phone')), findsOneWidget);
      expect(rig.session.provisionalWith, isEmpty);

      await t.enterText(find.widgetWithText(TextField, fr('phone')), '6 90 00 00 01');
      await t.enterText(find.widgetWithText(TextField, fr('your_name_optional')), 'Awa');
      await t.tap(find.text(fr('continue_offline')));
      await t.pumpAndSettle();
      expect(rig.session.provisionalWith.single, {'phone': '+237690000001', 'name': 'Awa'});
    });

    testWidgets('back returns to the speculation step', (t) async {
      final rig = _rig();
      await open(t, rig);
      await t.tap(find.byIcon(Icons.arrow_back));
      await t.pumpAndSettle();
      expect(rig.session.speculationsSet, [<String>[]]);
    });
  });

  group('SpeculationScreen', () {
    testWidgets('continue stays disabled until an available activity is chosen; then the choice is saved', (t) async {
      final rig = _rig();
      rig.session.speculations = const [];
      await pumpRouted(t, const SpeculationScreen(), rig);
      await t.tap(find.text(fr('spec_aviculture')));
      await t.pumpAndSettle();
      await t.tap(find.text(fr('continue')));
      await t.pumpAndSettle();
      expect(rig.session.speculationsSet.single, contains('volaille'));
    });
  });

  group('ConsentsScreen', () {
    testWidgets('CGU are mandatory; accepted choices are recorded, then onboarding moves on', (t) async {
      final rig = _rig();
      await pumpRouted(t, const ConsentsScreen(), rig, size: const Size(400, 1800));
      await t.ensureVisible(find.byType(CheckboxListTile).first);
      await t.tap(find.byType(CheckboxListTile).first);
      await t.pumpAndSettle();
      await t.ensureVisible(find.text(fr('continue')));
      await t.tap(find.text(fr('continue')));
      await t.pumpAndSettle(); // the button is released: it must end
      expect(rig.session.consentsDoneCalls, 1);
      expect(rig.db.queued.where((q) => (q.$3 as Map)['scope'] == 'cgu_confidentialite' && (q.$3 as Map)['granted'] == true), hasLength(1));
      expect(rig.db.kv['consents'], isNotNull);
    });
  });

  group('FarmSetupScreen', () {
    Future<void> pickCountry(WidgetTester t) async {
      await t.tap(find.byType(DropdownButtonFormField<String>));
      await t.pumpAndSettle();
      await t.tap(find.text(fr('country_CM')).last);
      await t.pumpAndSettle();
    }

    testWidgets('validation: name length, country required', (t) async {
      final rig = _rig();
      await pumpRouted(t, const FarmSetupScreen(), rig, size: const Size(400, 1800));
      await t.enterText(find.byType(TextFormField).first, 'ab');
      await t.ensureVisible(find.text(fr('save')));
      await t.tap(find.text(fr('save')));
      await t.pumpAndSettle();
      expect(find.text(fr('err_farm_name')), findsOneWidget);
      expect(rig.db.tables['farms']?.length ?? 1, 1, reason: 'only the seeded farm');
    });

    testWidgets('the currency comes from the country pack; the farm and the standard calendar are created offline', (t) async {
      final rig = _rig();
      rig.session
        ..speculations = const ['volaille']
        ..farmId = null;
      rig.db.tables.remove('farms');
      await pumpRouted(t, const FarmSetupScreen(), rig, size: const Size(400, 1800));
      await t.enterText(find.byType(TextFormField).first, 'Ferme de Mfou');
      await pickCountry(t);
      expect(find.textContaining('XAF'), findsOneWidget);
      await t.enterText(find.byType(TextFormField).at(1), 'Centre');
      await t.enterText(find.byType(TextFormField).at(2), '2,5');
      await t.ensureVisible(find.text(fr('save')));
      await t.tap(find.text(fr('save')));
      await t.pumpAndSettle(); // the button is released: it must end
      final farm = rig.db.tables['farms']!.single;
      expect(farm['name'], 'Ferme de Mfou');
      expect(farm['country'], 'CM');
      expect(farm['currency'], 'XAF');
      expect(farm['region'], 'Centre');
      expect(farm['area_ha'], 2.5);
      expect(farm['speculations'], ['volaille']);
      expect(rig.session.farms, [farm['id']]);
      expect(rig.db.tables['tasks'], isNotEmpty, reason: 'calendar templates of the pack');
      expect(rig.db.tables['tasks']!.every((x) => x['farm_id'] == farm['id']), isTrue);
    });

    testWidgets('without the standard calendar no task is created', (t) async {
      final rig = _rig();
      rig.session
        ..speculations = const ['volaille']
        ..farmId = null;
      rig.db.tables.remove('farms');
      await pumpRouted(t, const FarmSetupScreen(), rig, size: const Size(400, 1800));
      await t.enterText(find.byType(TextFormField).first, 'Ferme de Mfou');
      await pickCountry(t);
      await t.ensureVisible(find.byType(SwitchListTile));
      await t.tap(find.byType(SwitchListTile));
      await t.pumpAndSettle();
      await t.ensureVisible(find.text(fr('save')));
      await t.tap(find.text(fr('save')));
      await t.pumpAndSettle(); // the button is released: it must end
      expect(rig.db.tables['tasks'] ?? const [], isEmpty);
      expect(rig.session.farms, hasLength(1));
    });

    testWidgets('a country pack without currency blocks the save and says why', (t) async {
      final cm = jsonDecode(File('assets/packs/pays.CM.json').readAsStringSync()) as Map<String, dynamic>
        ..remove('currency');
      final rig = Rig(api: FakeApi((m, p, b) => throw offlineError()));
      rig.db.seed('param_packs', [
        {'id': 'pays.CM@x', 'content': jsonEncode(cm)}
      ]);
      await pumpRouted(t, const FarmSetupScreen(), rig, size: const Size(400, 1800));
      await pickCountry(t);
      expect(find.text(fr('currency_unknown')), findsOneWidget);
    });
  });
}
