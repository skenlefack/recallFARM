// MOB-MDP-01 socle (D-13 phase 3 ; contract auth-mot-de-passe 0.2.0 ; BE-MDP-08a for DELETE /v1/me {password}):
// password sign-in (« login sans oracle »: every 401 is the same result), « Creer mon mot de passe » after a code
// sign-in, « Ajouter mon adresse », account deletion with the password, forgotten password = web page.
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/password_auth_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/core/session/session.dart';

import '../widgets/harness.dart' show FakeConnectivity;
import 'fake_secure_storage.dart';
import 'memory_db.dart';

typedef _Route = (int, Object?) Function(RequestOptions o, Object? body);

class _Server implements HttpClientAdapter {
  _Server(this.route);
  _Route route;
  final List<(RequestOptions, Object?)> seen = [];
  bool down = false;

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? c) async {
    final bytes = <int>[];
    if (s != null) {
      await for (final chunk in s) {
        bytes.addAll(chunk);
      }
    }
    final body = bytes.isEmpty ? null : jsonDecode(utf8.decode(bytes));
    seen.add((o, body));
    if (down) throw DioException.connectionError(requestOptions: o, reason: 'down');
    final (status, payload) = route(o, body);
    return ResponseBody.fromString(jsonEncode(payload), status, headers: {
      Headers.contentTypeHeader: ['application/json'],
    });
  }

  @override
  void close({bool force = false}) {}
}

class _Ent extends ChangeNotifier implements EntitlementsService {
  final List<Map<String, dynamic>?> updates = [];
  @override
  Future<void> update(Map<String, dynamic>? entitlements) async => updates.add(entitlements);
  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError('${invocation.memberName}');
}

Map<String, dynamic> _err(String code, String? rule, [Map<String, Object?> extra = const {}, Map<String, String>? fields]) => {
      'error': {
        'code': code,
        'message': 'm',
        if (fields != null) 'fields': fields,
        'details': {if (rule != null) 'rule': rule, ...extra},
      }
    };

Map<String, dynamic> _tokens({String access = 'acc', String refresh = 'ref'}) => {
      'access_token': access,
      'refresh_token': refresh,
      'token_type': 'Bearer',
      'expires_in': 900,
      'user': {
        'id': 'u-1',
        'phone': '+237690000001',
        'name': 'Awa',
        'language': 'fr',
        'has_password': true,
        'email_verified': true,
        'phone_verified': false,
        'entitlements': {'status': 'essai', 'read_only': false},
      },
    };

void main() {
  late LocalDb db;
  late TokenStore tokens;
  late AppSession session;
  late _Ent ent;
  late FakeConnectivity conn;
  late _Server server;
  late PasswordAuthClient client;
  late int signedInCalls;

  setUp(() async {
    db = await memoryLocalDb();
    tokens = TokenStore(FakeSecureStorage());
    session = AppSession(db, tokens);
    await session.load();
    ent = _Ent();
    conn = FakeConnectivity(isOnline: true);
    server = _Server((o, b) => (200, _tokens()));
    signedInCalls = 0;
    final api = ApiClient(tokens: tokens, baseUrl: 'https://api.test/v1', onSessionExpired: () {})
      ..dio.httpClientAdapter = server;
    client = PasswordAuthClient(
      api: api,
      tokens: tokens,
      session: session,
      entitlements: ent,
      connectivity: conn,
      webBaseUrl: 'https://site.test',
      onSignedIn: () async => signedInCalls++,
    );
  });
  tearDown(() => db.close());

  group('login', () {
    test('200: tokens saved securely, session signed in, profile and rights applied, sync started', () async {
      final r = await client.login(identifier: ' +237 690 000 001 ', password: 'secret pass');
      expect(r, isA<AuthOk>());
      expect((r as AuthOk).data['id'], 'u-1');
      final (req, body) = server.seen.single;
      expect(req.uri.path, '/v1/auth/login');
      expect(body, {'identifier': '+237690000001', 'password': 'secret pass'}, reason: 'spaces removed from a number');
      expect(req.headers['Authorization'], isNull, reason: 'no bearer on login');
      expect(tokens.accessToken, 'acc');
      expect(tokens.refreshToken, 'ref');
      expect(session.userId, 'u-1');
      expect(session.isAuthenticated, isTrue);
      expect(session.name, 'Awa');
      expect(ent.updates.single, {'status': 'essai', 'read_only': false});
      await Future<void>.delayed(Duration.zero);
      expect(signedInCalls, 1);
    });

    test('an e-mail identifier is trimmed and lower-cased', () async {
      await client.login(identifier: '  Awa.K@Example.ORG ', password: 'x');
      expect((server.seen.single.$2! as Map)['identifier'], 'awa.k@example.org');
    });

    test('a provisional account signing in is no longer provisional', () async {
      await session.createProvisional(phone: '+237690000001');
      expect(await client.login(identifier: '+237690000001', password: 'x'), isA<AuthOk>());
      expect(session.provisional, isFalse);
    });

    test('login sans oracle: every 401, whatever its body, is AuthInvalidCredentials; nothing saved', () async {
      for (final body in [
        _err('UNAUTHENTICATED', 'AUTH-INVALID-CREDENTIALS'),
        _err('UNAUTHENTICATED', 'SOMETHING-ELSE'),
        {'error': {'code': 'UNAUTHENTICATED', 'message': 'Compte inconnu'}},
        null,
      ]) {
        server.route = (o, b) => (401, body);
        expect(await client.login(identifier: 'a@b.cm', password: 'x'), isA<AuthInvalidCredentials>(), reason: '$body');
      }
      expect(tokens.accessToken, isNull);
      expect(session.userId, isNull);
      expect(server.seen.where((s) => s.$1.uri.path.endsWith('/auth/refresh')), isEmpty, reason: 'no refresh on login');
    });

    test('403 after a right password: unconfirmed, inactive; other 403: failed', () async {
      server.route = (o, b) => (403, _err('FORBIDDEN', 'AUTH-EMAIL-UNVERIFIED'));
      expect(await client.login(identifier: 'a@b.cm', password: 'x'), isA<AuthUnconfirmed>());
      server.route = (o, b) => (403, _err('FORBIDDEN', 'AUTH-ACCOUNT-INACTIVE'));
      expect(await client.login(identifier: 'a@b.cm', password: 'x'), isA<AuthInactive>());
      server.route = (o, b) => (403, _err('FORBIDDEN', null));
      expect(await client.login(identifier: 'a@b.cm', password: 'x'), isA<AuthFailed>());
    });

    test('form checked before any call: identifier neither E.164 nor an address, empty or too long password', () async {
      var r = await client.login(identifier: '690000001', password: 'x');
      expect((r as AuthInvalidInput).fields.keys, ['identifier']);
      r = await client.login(identifier: 'a@b.cm', password: '');
      expect((r as AuthInvalidInput).fields.keys, ['password']);
      r = await client.login(identifier: 'a@b.cm', password: 'x' * 129);
      expect((r as AuthInvalidInput).fields, {'password': 'auth_password_too_long'}, reason: 'revue m3: the length is said');
      expect(server.seen, isEmpty);
    });

    test('422 from the server: fields; 429: retry_after_s; offline and no answer: needs network', () async {
      server.route = (o, b) => (422, _err('VALIDATION_ERROR', null, const {}, {'identifier': 'format'}));
      expect((await client.login(identifier: 'a@b.cm', password: 'x') as AuthInvalidInput).fields, {'identifier': 'format'});
      server.route = (o, b) => (429, _err('RATE_LIMITED', 'AUTH-RATE', {'retry_after_s': 60}));
      expect((await client.login(identifier: 'a@b.cm', password: 'x') as AuthRateLimited).retryAfter,
          const Duration(seconds: 60));
      server.route = (o, b) => (500, _err('SERVER_ERROR', null));
      expect(await client.login(identifier: 'a@b.cm', password: 'x'), isA<AuthFailed>());
      server.down = true;
      expect(await client.login(identifier: 'a@b.cm', password: 'x'), isA<AuthNeedsNetwork>());
      final calls = server.seen.length;
      conn.isOnline = false;
      expect(await client.login(identifier: 'a@b.cm', password: 'x'), isA<AuthNeedsNetwork>());
      expect(server.seen, hasLength(calls), reason: 'offline: nothing sent');
    });

    test('revue m3: the session cannot be applied on the phone: tokens removed, AuthFailed', () async {
      await db.close(); // the session write fails
      final r = await client.login(identifier: 'a@b.cm', password: 'x');
      expect(r, isA<AuthFailed>());
      expect(tokens.accessToken, isNull);
      expect(tokens.refreshToken, isNull);
      db = await memoryLocalDb(); // for tearDown
    });

    test('a 200 without tokens is a failure, nothing saved', () async {
      server.route = (o, b) => (200, {'user': {'id': 'u'}});
      expect(await client.login(identifier: 'a@b.cm', password: 'x'), isA<AuthFailed>());
      expect(tokens.accessToken, isNull);
    });
  });

  group('createPassword', () {
    setUp(() => tokens.save(access: 'old', refresh: 'old-r'));

    test('« Creer mon mot de passe » after a code: no current password sent; the new pair is saved', () async {
      server.route = (o, b) => (200, _tokens(access: 'new', refresh: 'new-r'));
      expect(await client.createPassword(newPassword: 'un mot de passe'), isA<AuthOk>());
      final (req, body) = server.seen.single;
      expect(req.uri.path, '/v1/me/password');
      expect(req.headers['Authorization'], 'Bearer old');
      expect(body, {'new_password': 'un mot de passe'});
      expect(tokens.accessToken, 'new');
      expect(tokens.refreshToken, 'new-r');
    });

    test('change: current password sent', () async {
      await client.createPassword(newPassword: 'nouveau mdp 1', currentPassword: 'ancien');
      expect(server.seen.single.$2, {'new_password': 'nouveau mdp 1', 'current_password': 'ancien'});
    });

    test('length checked locally (8 to 128 characters, counted as characters), the server decides the rest', () async {
      expect((await client.createPassword(newPassword: '1234567') as AuthPasswordPolicy).reason, 'too_short');
      expect((await client.createPassword(newPassword: 'é' * 129) as AuthPasswordPolicy).reason, 'too_long');
      expect(server.seen, isEmpty);
      expect(await client.createPassword(newPassword: 'é' * 8), isA<AuthOk>(), reason: '8 characters, 16 bytes');
    });

    test('server refusals: policy reason, current password, reauth, no password', () async {
      server.route = (o, b) => (422, _err('VALIDATION_ERROR', 'AUTH-PASSWORD-POLICY', {'reason': 'too_common'}));
      expect((await client.createPassword(newPassword: 'password1') as AuthPasswordPolicy).reason, 'too_common');
      server.route = (o, b) => (403, _err('FORBIDDEN', 'AUTH-CURRENT-PASSWORD'));
      expect(await client.createPassword(newPassword: 'abcdefgh', currentPassword: 'x'), isA<AuthCurrentPasswordWrong>());
      server.route = (o, b) => (403, _err('FORBIDDEN', 'AUTH-REAUTH-REQUIRED'));
      expect(await client.createPassword(newPassword: 'abcdefgh'), isA<AuthReauthRequired>());
      server.route = (o, b) => (422, _err('BUSINESS_RULE', 'AUTH-NO-PASSWORD'));
      expect(await client.createPassword(newPassword: 'abcdefgh', currentPassword: 'x'), isA<AuthNoPassword>());
      expect(tokens.accessToken, 'old');
    });
  });

  group('addEmail', () {
    setUp(() => tokens.save(access: 'old', refresh: 'old-r'));

    test('202: link sent; address trimmed and lower-cased; current password when given', () async {
      server.route = (o, b) => (202, {'sent': true, 'retry_after_s': 60});
      expect(await client.addEmail(email: ' Awa@Example.org ', currentPassword: 'mdp'), isA<AuthOk>());
      expect(server.seen.single.$1.uri.path, '/v1/me/email');
      expect(server.seen.single.$2, {'email': 'awa@example.org', 'current_password': 'mdp'});
    });

    test('invalid address refused locally; 403 current password; offline', () async {
      expect((await client.addEmail(email: 'pas une adresse') as AuthInvalidInput).fields.keys, ['email']);
      expect(server.seen, isEmpty);
      server.route = (o, b) => (403, _err('FORBIDDEN', 'AUTH-CURRENT-PASSWORD'));
      expect(await client.addEmail(email: 'a@b.cm', currentPassword: 'x'), isA<AuthCurrentPasswordWrong>());
      conn.isOnline = false;
      expect(await client.addEmail(email: 'a@b.cm'), isA<AuthNeedsNetwork>());
    });
  });

  group('deleteAccount (BE-MDP-08a)', () {
    setUp(() => tokens.save(access: 'old', refresh: 'old-r'));

    test('DELETE /v1/me { password }: 202, the request is returned', () async {
      server.route = (o, b) => (202, {'id': 'req-1', 'status': 'programmee'});
      final r = await client.deleteAccount(password: 'mon mdp');
      expect((r as AuthOk).data['id'], 'req-1');
      final (req, body) = server.seen.single;
      expect(req.method, 'DELETE');
      expect(req.uri.path, '/v1/me');
      expect(body, {'password': 'mon mdp'});
    });

    test('with the SMS code instead; neither or both: refused locally', () async {
      server.route = (o, b) => (202, {'id': 'req-2'});
      await client.deleteAccount(otpCode: '123456');
      expect(server.seen.single.$2, {'otp_code': '123456'});
      expect(await client.deleteAccount(), isA<AuthInvalidInput>());
      expect(await client.deleteAccount(password: 'x', otpCode: '1'), isA<AuthInvalidInput>());
      expect(server.seen, hasLength(1));
    });

    test('wrong password: 403 AUTH-CURRENT-PASSWORD; 6 failures: 429', () async {
      server.route = (o, b) => (403, _err('FORBIDDEN', 'AUTH-CURRENT-PASSWORD'));
      expect(await client.deleteAccount(password: 'faux'), isA<AuthCurrentPasswordWrong>());
      server.route = (o, b) => (429, _err('RATE_LIMITED', 'AUTH-RATE', {'retry_after_s': 900}));
      expect(await client.deleteAccount(password: 'faux'), isA<AuthRateLimited>());
    });
  });

  test('forgotten password: the web page of the site', () {
    expect(client.forgotPasswordUri.toString(), 'https://site.test/mot-de-passe-oublie');
  });
}
