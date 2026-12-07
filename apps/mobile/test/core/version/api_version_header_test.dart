import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/version/app_version.dart';
import 'package:recallfarm/core/version/version_gate.dart';

import '../fake_secure_storage.dart';

class _Server implements HttpClientAdapter {
  _Server(this.route);
  final (int, Object?) Function(RequestOptions o) route;
  final List<RequestOptions> seen = [];

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? c) async {
    seen.add(o);
    final (status, body) = route(o);
    return ResponseBody.fromString(jsonEncode(body), status, headers: {
      Headers.contentTypeHeader: ['application/json'],
    });
  }

  @override
  void close({bool force = false}) {}
}

Map<String, dynamic> _upgrade({String min = '0.3.0', String? url}) => {
      'error': {
        'code': 'BUSINESS_RULE',
        'message': 'Version trop ancienne',
        'details': {'rule': 'APP-VERSION-UNSUPPORTED', 'min_version': min, 'platform': 'android', if (url != null) 'update_url': url},
      }
    };

/// MS-05 : en-tete de version sur chaque requete ; 426 APP-VERSION-UNSUPPORTED ferme la porte de version.
void main() {
  late TokenStore tokens;
  setUp(() async {
    tokens = TokenStore(FakeSecureStorage());
    await tokens.save(access: 'a', refresh: 'r');
  });

  (ApiClient, _Server, VersionGate) client((int, Object?) Function(RequestOptions o) route) {
    final gate = VersionGate(currentVersion: AppVersion.current);
    final api = ApiClient(tokens: tokens, baseUrl: 'https://api.test/v1', versionGate: gate);
    final s = _Server(route);
    api.dio.httpClientAdapter = s;
    return (api, s, gate);
  }

  test('every request carries the app version and platform, authenticated or not', () async {
    final (api, s, _) = client((_) => (200, {'ok': true}));
    await api.get('/me');
    await api.post('/auth/otp/request', {'phone': '+237'}, true);
    await api.send('POST', '/reminders/r1/confirm');
    for (final o in s.seen) {
      expect(o.headers[AppVersion.headerVersion], AppVersion.current);
      expect(o.headers[AppVersion.headerPlatform], 'android');
    }
    expect(s.seen, hasLength(3));
  });

  test('426 APP-VERSION-UNSUPPORTED: typed error and the gate is closed with the server details', () async {
    final (api, _, gate) = client((_) => (426, _upgrade(url: 'https://dl.test/rf.apk')));
    final e = await api.get('/me').then<ApiException?>((_) => null, onError: (Object e) => e as ApiException);
    expect(e, isNotNull);
    expect(e!.isUpgradeRequired, isTrue);
    expect(e.status, 426);
    expect(e.isNetwork, isFalse);
    expect(e.isRetryLater, isFalse);
    expect(gate.required, isTrue);
    expect(gate.minVersion, '0.3.0');
    expect(gate.updateUrl, 'https://dl.test/rf.apk');
  });

  test('426 without a readable body (proxy) still closes the gate; the rule alone is enough too', () async {
    final (api, _, gate) = client((_) => (426, 'Upgrade Required'));
    final e = await api.get('/me').then<ApiException?>((_) => null, onError: (Object e) => e as ApiException);
    expect(e!.isUpgradeRequired, isTrue);
    expect(gate.required, isTrue);
    expect(gate.minVersion, isNull);
    expect(ApiException(code: 'BUSINESS_RULE', message: '', status: 422, details: const {'rule': VersionGate.rule}).isUpgradeRequired,
        isTrue);
  });

  test('401 then /auth/refresh answered 426: the 426 is raised (not the 401), the session is not expired', () async {
    var expired = 0;
    final gate = VersionGate(currentVersion: AppVersion.current);
    final api = ApiClient(
        tokens: tokens, baseUrl: 'https://api.test/v1', versionGate: gate, onSessionExpired: () => expired++);
    final s = _Server((o) => o.path.endsWith('/auth/refresh')
        ? (426, _upgrade(min: '0.4.0'))
        : (401, {
            'error': {'code': 'UNAUTHENTICATED', 'message': 'expired'}
          }));
    api.dio.httpClientAdapter = s;
    final e = await api.get('/me').then<ApiException?>((_) => null, onError: (Object e) => e as ApiException);
    expect(e!.isUpgradeRequired, isTrue, reason: 'the version refusal must not be hidden by the 401');
    expect(e.status, 426);
    expect(e.details['min_version'], '0.4.0');
    expect(e.isUnauthenticated, isFalse);
    expect(gate.required, isTrue);
    expect(expired, 0, reason: 'the session is still valid: only the version is refused');
    expect(tokens.refreshToken, 'r', reason: 'tokens kept for after the update');
    expect(s.seen.map((o) => o.path), ['/me', '/auth/refresh']);
  });

  test('401 then refresh refused for another reason: still a 401 and the session expires', () async {
    var expired = 0;
    final gate = VersionGate(currentVersion: AppVersion.current);
    final api = ApiClient(
        tokens: tokens, baseUrl: 'https://api.test/v1', versionGate: gate, onSessionExpired: () => expired++);
    api.dio.httpClientAdapter = _Server((o) => (401, {
          'error': {'code': 'UNAUTHENTICATED', 'message': 'expired'}
        }));
    final e = await api.get('/me').then<ApiException?>((_) => null, onError: (Object e) => e as ApiException);
    expect(e!.isUnauthenticated, isTrue);
    expect(e.isUpgradeRequired, isFalse);
    expect(gate.required, isFalse);
    expect(expired, 1);
  });

  test('other errors do not touch the gate', () async {
    final (api, _, gate) = client((o) => (403, {
          'error': {'code': 'PLAN_REQUIRED', 'message': 'x', 'details': {'rule': 'SUB-READ-ONLY'}}
        }));
    final e = await api.get('/me').then<ApiException?>((_) => null, onError: (Object e) => e as ApiException);
    expect(e!.isUpgradeRequired, isFalse);
    expect(gate.required, isFalse);
  });

  test('without an injected gate the shared one is used', () {
    final api = ApiClient(tokens: tokens, baseUrl: 'https://api.test/v1');
    expect(identical(api.versionGate, VersionGate.shared), isTrue);
  });
}
