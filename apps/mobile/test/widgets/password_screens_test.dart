// MOB-MDP-01 (D-13, auth-mot-de-passe 0.2.0), screen side: sign-in with an identifier and a password (one text for
// any wrong credential), « Mot de passe oublie » opens the web page, « Creer mon mot de passe » and « Ajouter mon
// adresse » in Settings, account deletion with the password in E65 for an account that has one.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/password_auth_client.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/features/access/account_security.dart';
import 'package:recallfarm/features/my_data/my_data_screen.dart';
import 'package:recallfarm/features/onboarding/account_screen.dart';
import 'package:recallfarm/features/settings/settings_screen.dart';

import 'harness.dart';
import 'screens_golden_test.dart' show accountRig, consentRig;

/// Records the calls (never the passwords outside the test); answers with [next].
class FakePasswordAuth implements PasswordAuthClient {
  AuthResult next = const AuthOk();
  final List<(String, Map<String, Object?>)> calls = [];

  @override
  Future<AuthResult> login({required String identifier, required String password}) async {
    calls.add(('login', {'identifier': identifier, 'password': password}));
    return next;
  }

  @override
  Future<AuthResult> createPassword({required String newPassword, String? currentPassword}) async {
    calls.add(('createPassword', {'new': newPassword, 'current': currentPassword}));
    return next;
  }

  @override
  Future<AuthResult> addEmail({required String email, String? currentPassword}) async {
    calls.add(('addEmail', {'email': email, 'current': currentPassword}));
    return next;
  }

  @override
  Future<AuthResult> deleteAccount({String? password, String? otpCode}) async {
    calls.add(('deleteAccount', {'password': password, 'otp': otpCode}));
    return next;
  }

  @override
  Uri get forgotPasswordUri => Uri.parse('https://exemple.test/mot-de-passe-oublie');

  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError('${invocation.memberName}');
}

Rig withAuth(Rig rig, FakePasswordAuth auth, {Map<String, dynamic>? me}) {
  final previous = rig.api.handler;
  rig.api.handler = (m, p, b) {
    if (p == '/me' && me != null) return me;
    return previous(m, p, b);
  };
  rig.extraOverrides.add(passwordAuthClientProvider.overrideWithValue(auth));
  return rig;
}

const kBig = Size(400, 1600);

Future<void> enterLogin(WidgetTester t, String id, String pwd) async {
  await t.tap(find.text('Mot de passe').first);
  await t.pump();
  await t.enterText(find.widgetWithText(TextField, 'Numéro ou adresse e-mail'), id);
  await t.enterText(find.widgetWithText(TextField, 'Mot de passe'), pwd);
  await t.tap(find.text('Se connecter'));
  await t.pump();
  await t.pump(const Duration(milliseconds: 50));
}

void main() {
  setUpAll(() => RfType.useBundledFonts = false);

  group('E02 sign-in with a password', () {
    testWidgets('identifier + password sent to the socle; a national number becomes E.164', (t) async {
      final auth = FakePasswordAuth();
      await pumpScreen(t, const AccountScreen(), withAuth(accountRig(), auth), size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 200));
      await enterLogin(t, '690000001', 'secret-123');
      expect(auth.calls.single.$1, 'login');
      expect(auth.calls.single.$2['identifier'], '+237690000001');
      await enterLogin(t, 'awa@exemple.cm', 'secret-123');
      expect(auth.calls.last.$2['identifier'], 'awa@exemple.cm');
    });

    testWidgets('after a successful password sign-in the consents of the server are read (EF-CON-01)', (t) async {
      final auth = FakePasswordAuth();
      final rig = withAuth(accountRig(), auth);
      await pumpScreen(t, const AccountScreen(), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 200));
      await enterLogin(t, 'awa@exemple.cm', 'secret-123');
      await t.pump(const Duration(milliseconds: 200));
      expect(rig.api.count('GET', '/me/consents'), greaterThan(0));
    });

    testWidgets('a failed password sign-in reads no consent', (t) async {
      final auth = FakePasswordAuth()..next = const AuthInvalidCredentials();
      final rig = withAuth(accountRig(), auth);
      await pumpScreen(t, const AccountScreen(), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 200));
      await enterLogin(t, 'awa@exemple.cm', 'mauvais');
      await t.pump(const Duration(milliseconds: 200));
      expect(rig.api.count('GET', '/me/consents'), 0);
    });

    testWidgets('any wrong credential: ONE text, password field cleared', (t) async {
      final auth = FakePasswordAuth()..next = const AuthInvalidCredentials();
      await pumpScreen(t, const AccountScreen(), withAuth(accountRig(), auth), size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 200));
      await enterLogin(t, 'awa@exemple.cm', 'mauvais');
      expect(find.text('Identifiant ou mot de passe incorrect.'), findsOneWidget);
      final pwd = t.widget<TextField>(find.widgetWithText(TextField, 'Mot de passe'));
      expect(pwd.controller!.text, isEmpty);
    });

    for (final (r, text) in [
      (const AuthUnconfirmed(), 'Ce compte n\'est pas encore confirmé. Utilisez le lien reçu par e-mail ou contactez le support.'),
      (const AuthInactive(), 'Ce compte est suspendu ou fermé. Contactez le support.'),
      (const AuthNeedsNetwork(), 'Il faut du réseau pour cette action.'),
      (const AuthRateLimited(Duration(minutes: 3)), "Trop d'essais. Réessayez dans 3 min."),
    ]) {
      testWidgets('${r.runtimeType}: its text', (t) async {
        final auth = FakePasswordAuth()..next = r;
        await pumpScreen(t, const AccountScreen(), withAuth(accountRig(), auth), size: kBig, textScale: 1.0);
        await t.pump(const Duration(milliseconds: 200));
        await enterLogin(t, 'awa@exemple.cm', 'x');
        expect(find.text(text), findsOneWidget);
      });
    }

    testWidgets('« Mot de passe oublie ? » is offered; the code sign-in stays the default', (t) async {
      final auth = FakePasswordAuth();
      await pumpScreen(t, const AccountScreen(), withAuth(accountRig(), auth), size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 200));
      expect(find.text('Recevoir le code'), findsOneWidget);
      await t.tap(find.text('Mot de passe').first);
      await t.pump();
      expect(find.text('Mot de passe oublié ?'), findsOneWidget);
      expect(find.text('Continuer hors ligne'), findsNothing);
    });

    testWidgets('360x640 x1.3, password mode: no overflow, 48 dp', (t) async {
      final handle = t.ensureSemantics();
      await pumpScreen(t, const AccountScreen(), withAuth(accountRig(), FakePasswordAuth()));
      await t.pump(const Duration(milliseconds: 200));
      await t.tap(find.text('Mot de passe').first);
      await t.pump();
      expect(t.takeException(), isNull);
      await expectLater(t, meetsGuideline(androidTapTargetGuideline));
      handle.dispose();
    });
  });

  group('Settings: password and address', () {
    testWidgets('account created by code: « Creer mon mot de passe » without current password', (t) async {
      final auth = FakePasswordAuth();
      final rig = withAuth(Rig(api: FakeApi((m, p, b) => throw offlineError())), auth,
          me: {'user': {'has_password': false, 'phone_verified': true, 'email_verified': false}});
      await pumpScreen(t, const SettingsScreen(), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 200));
      expect(find.text('Créer mon mot de passe'), findsOneWidget);
      await t.tap(find.text('Créer mon mot de passe'));
      await t.pumpAndSettle();
      expect(find.widgetWithText(TextField, 'Mot de passe actuel'), findsNothing);
      await t.enterText(find.widgetWithText(TextField, 'Nouveau mot de passe'), 'Mangue-2026');
      await t.enterText(find.widgetWithText(TextField, 'Confirmez le mot de passe'), 'Mangue-2026');
      await t.tap(find.text('Enregistrer'));
      await t.pumpAndSettle();
      expect(auth.calls.single.$1, 'createPassword');
      expect(auth.calls.single.$2, {'new': 'Mangue-2026', 'current': null});
      expect(find.text('Mot de passe enregistré.'), findsOneWidget);
    });

    testWidgets('local checks before any call: too short, mismatch', (t) async {
      final auth = FakePasswordAuth();
      final rig = withAuth(Rig(api: FakeApi((m, p, b) => throw offlineError())), auth, me: {'has_password': false});
      await pumpScreen(t, const SettingsScreen(), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 200));
      await t.tap(find.text('Créer mon mot de passe'));
      await t.pumpAndSettle();
      await t.enterText(find.widgetWithText(TextField, 'Nouveau mot de passe'), 'court');
      await t.tap(find.text('Enregistrer'));
      await t.pump();
      expect(find.text('Au moins 8 caractères.'), findsOneWidget);
      await t.enterText(find.widgetWithText(TextField, 'Nouveau mot de passe'), 'Mangue-2026');
      await t.enterText(find.widgetWithText(TextField, 'Confirmez le mot de passe'), 'Mangue-2027');
      await t.tap(find.text('Enregistrer'));
      await t.pump();
      expect(find.text('Les deux mots de passe sont différents.'), findsOneWidget);
      expect(auth.calls, isEmpty);
    });

    testWidgets('policy and re-authentication answers are explained', (t) async {
      final auth = FakePasswordAuth()..next = const AuthPasswordPolicy('too_common');
      final rig = withAuth(Rig(api: FakeApi((m, p, b) => throw offlineError())), auth, me: {'has_password': false});
      await pumpScreen(t, const SettingsScreen(), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 200));
      await t.tap(find.text('Créer mon mot de passe'));
      await t.pumpAndSettle();
      await t.enterText(find.widgetWithText(TextField, 'Nouveau mot de passe'), 'password1');
      await t.enterText(find.widgetWithText(TextField, 'Confirmez le mot de passe'), 'password1');
      await t.tap(find.text('Enregistrer'));
      await t.pump();
      expect(find.text('Ce mot de passe est trop courant. Choisissez-en un autre.'), findsOneWidget);
      auth.next = const AuthReauthRequired();
      await t.tap(find.text('Enregistrer'));
      await t.pump();
      expect(find.textContaining('reconnectez-vous d\'abord avec un code'), findsOneWidget);
    });

    testWidgets('account with a password: change asks the current one; forgotten password link', (t) async {
      final auth = FakePasswordAuth();
      final rig = withAuth(Rig(api: FakeApi((m, p, b) => throw offlineError())), auth,
          me: {'has_password': true, 'email': 'awa@exemple.cm', 'email_verified': true});
      await pumpScreen(t, const SettingsScreen(), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 200));
      expect(find.text('Mot de passe oublié ?'), findsOneWidget);
      expect(find.text('Adresse : awa@exemple.cm'), findsOneWidget);
      await t.tap(find.text('Changer mon mot de passe'));
      await t.pumpAndSettle();
      expect(find.widgetWithText(TextField, 'Mot de passe actuel'), findsOneWidget);
    });

    testWidgets('« Ajouter mon adresse »: a link is sent, same message whatever the answer', (t) async {
      final auth = FakePasswordAuth();
      final rig = withAuth(Rig(api: FakeApi((m, p, b) => throw offlineError())), auth, me: {'has_password': false});
      rig.extraOverrides.add(emailAddAvailableProvider.overrideWithValue(true));
      await pumpScreen(t, const SettingsScreen(), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 200));
      await t.tap(find.text('Ajouter mon adresse'));
      await t.pumpAndSettle();
      await t.enterText(find.widgetWithText(TextField, 'Adresse e-mail'), 'pas-une-adresse');
      await t.tap(find.text('Envoyer le lien'));
      await t.pump();
      expect(find.text('Entrez une adresse e-mail valide.'), findsOneWidget);
      await t.enterText(find.widgetWithText(TextField, 'Adresse e-mail'), 'awa@exemple.cm');
      await t.tap(find.text('Envoyer le lien'));
      await t.pumpAndSettle();
      expect(auth.calls.single.$1, 'addEmail');
      expect(auth.calls.single.$2, {'email': 'awa@exemple.cm', 'current': null});
      expect(find.text('Si cette adresse est valable, un lien de confirmation vient d\'y être envoyé.'), findsOneWidget);
    });

    testWidgets('route not delivered (BE-MDP-08): no add-address button nor hint', (t) async {
      final auth = FakePasswordAuth();
      final rig = withAuth(Rig(api: FakeApi((m, p, b) => throw offlineError())), auth, me: {'has_password': true});
      await pumpScreen(t, const SettingsScreen(), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 200));
      expect(find.text('Changer mon mot de passe'), findsOneWidget);
      expect(find.text('Ajouter mon adresse'), findsNothing);
      expect(find.text('Changer mon adresse'), findsNothing);
      expect(find.textContaining('Adresse e-mail facultative'), findsNothing);
    });

    testWidgets('email_verified alone tells the address is confirmed', (t) async {
      final auth = FakePasswordAuth();
      final rig = withAuth(Rig(api: FakeApi((m, p, b) => throw offlineError())), auth,
          me: {'has_password': true, 'email_verified': true});
      await pumpScreen(t, const SettingsScreen(), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 200));
      expect(find.text('Adresse e-mail confirmée.'), findsOneWidget);
      expect(find.text('Ajouter mon adresse'), findsNothing);
    });

    testWidgets('a 404 on the add-address route: final message, never « reessayez »', (t) async {
      final auth = FakePasswordAuth()..next = AuthFailed(ApiException(code: 'NOT_FOUND', message: 'x', status: 404));
      final rig = withAuth(Rig(api: FakeApi((m, p, b) => throw offlineError())), auth, me: {'has_password': false});
      rig.extraOverrides.add(emailAddAvailableProvider.overrideWithValue(true));
      await pumpScreen(t, const SettingsScreen(), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 200));
      await t.tap(find.text('Ajouter mon adresse'));
      await t.pumpAndSettle();
      await t.enterText(find.widgetWithText(TextField, 'Adresse e-mail'), 'awa@exemple.cm');
      await t.tap(find.text('Envoyer le lien'));
      await t.pumpAndSettle();
      expect(find.textContaining('Pas encore disponible'), findsOneWidget);
      expect(find.textContaining('Réessayez'), findsNothing);
    });

    testWidgets('offline: a short line, no action', (t) async {
      final rig = withAuth(Rig(online: false), FakePasswordAuth());
      await pumpScreen(t, const SettingsScreen(), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 200));
      expect(find.text('Il faut du réseau pour gérer votre mot de passe et votre adresse.'), findsOneWidget);
      expect(find.text('Créer mon mot de passe'), findsNothing);
    });
  });

  group('E65 deletion with the password', () {
    testWidgets('account with a password: password dialog, no SMS code requested', (t) async {
      final auth = FakePasswordAuth();
      final rig = withAuth(consentRig(), auth, me: {'has_password': true});
      await pumpScreen(t, const MyDataScreen(), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 300));
      await t.ensureVisible(find.widgetWithText(TextButton, 'Supprimer mon compte'));
      await t.tap(find.widgetWithText(TextButton, 'Supprimer mon compte'));
      await t.pumpAndSettle();
      expect(find.text('Entrez votre mot de passe pour confirmer.'), findsOneWidget);
      expect(rig.api.count('POST', '/auth/otp/request'), 0);
      await t.enterText(find.widgetWithText(TextField, 'Mot de passe'), 'Mangue-2026');
      auth.next = const AuthCurrentPasswordWrong();
      await t.tap(find.text('Supprimer'));
      await t.pump();
      expect(find.text('Mot de passe incorrect.'), findsOneWidget);
      auth.next = const AuthOk({'scheduled_for': '2027-01-07'});
      await t.enterText(find.widgetWithText(TextField, 'Mot de passe'), 'Mangue-2027');
      await t.tap(find.text('Supprimer'));
      await t.pumpAndSettle();
      expect(auth.calls.last.$1, 'deleteAccount');
      expect(auth.calls.last.$2, {'password': 'Mangue-2027', 'otp': null});
      expect(find.text("Suppression programmée le 7 janv. 2027. Vous pouvez l'annuler d'ici là."), findsOneWidget);
    });

    testWidgets('account without a password: the SMS code as before', (t) async {
      final auth = FakePasswordAuth();
      final rig = withAuth(consentRig(), auth, me: {'has_password': false});
      final previous = rig.api.handler;
      rig.api.handler = (m, p, b) => p == '/auth/otp/request' ? <String, dynamic>{'sent': true} : previous(m, p, b);
      await pumpScreen(t, const MyDataScreen(), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 300));
      await t.ensureVisible(find.widgetWithText(TextButton, 'Supprimer mon compte'));
      await t.tap(find.widgetWithText(TextButton, 'Supprimer mon compte'));
      await t.pumpAndSettle();
      expect(rig.api.count('POST', '/auth/otp/request'), 1);
      expect(find.text('Entrez votre mot de passe pour confirmer.'), findsNothing);
    });
  });

  group('revue M-1, f-2, fidelite 6', () {
    testWidgets('E65 profile unknown (GET /me in error): no code requested, no call, network message', (t) async {
      final auth = FakePasswordAuth();
      final rig = consentRig();
      rig.extraOverrides.add(passwordAuthClientProvider.overrideWithValue(auth));
      await pumpScreen(t, const Scaffold(body: MyDataScreen()), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 300));
      await t.ensureVisible(find.widgetWithText(TextButton, 'Supprimer mon compte'));
      await t.tap(find.widgetWithText(TextButton, 'Supprimer mon compte'));
      await t.pumpAndSettle();
      expect(rig.api.count('POST', '/auth/otp/request'), 0);
      expect(auth.calls, isEmpty);
      expect(find.byType(AlertDialog), findsNothing);
      expect(find.text('Impossible de vérifier votre compte pour le moment. Réessayez dans un moment.'), findsOneWidget);
    });

    testWidgets('429 in the password dialog: « Trop d essais » text', (t) async {
      final auth = FakePasswordAuth()..next = const AuthRateLimited(Duration(seconds: 90));
      final rig = withAuth(Rig(api: FakeApi((m, p, b) => throw offlineError())), auth, me: {'has_password': false});
      await pumpScreen(t, const SettingsScreen(), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 200));
      await t.tap(find.text('Créer mon mot de passe'));
      await t.pumpAndSettle();
      await t.enterText(find.widgetWithText(TextField, 'Nouveau mot de passe'), 'Mangue-2026');
      await t.enterText(find.widgetWithText(TextField, 'Confirmez le mot de passe'), 'Mangue-2026');
      await t.tap(find.text('Enregistrer'));
      await t.pump();
      expect(find.text("Trop d'essais. Réessayez dans 2 min."), findsOneWidget);
    });

    testWidgets('« Mot de passe oublie ? » that cannot open the page: network message', (t) async {
      final rig = withAuth(accountRig(), FakePasswordAuth());
      final opened = <Uri>[];
      rig.extraOverrides.add(forgotPasswordLauncherProvider.overrideWithValue((u) async {
        opened.add(u);
        return false;
      }));
      await pumpScreen(t, const Scaffold(body: AccountScreen()), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 200));
      await t.tap(find.text('Mot de passe').first);
      await t.pump();
      await t.tap(find.text('Mot de passe oublié ?'));
      await t.pump();
      await t.pump(const Duration(milliseconds: 100));
      expect(opened.single.path, '/mot-de-passe-oublie');
      expect(find.text('Il faut du réseau pour cette action.'), findsOneWidget);
    });
  });
}
