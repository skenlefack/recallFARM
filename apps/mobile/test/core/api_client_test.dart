import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';

import 'fake_secure_storage.dart';

/// Scripted server: [route] answers (status, body, headers) per request.
class _Server implements HttpClientAdapter {
  _Server(this.route);
  final ({int status, Object? body, Map<String, String> headers}) Function(RequestOptions o) route;
  final List<RequestOptions> seen = [];
  final List<String?> auth = [];

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? c) async {
    seen.add(o);
    auth.add(o.headers['Authorization']?.toString());
    final r = route(o);
    return ResponseBody.fromString(jsonEncode(r.body), r.status, headers: {
      Headers.contentTypeHeader: ['application/json'],
      for (final e in r.headers.entries) e.key: [e.value],
    });
  }

  @override
  void close({bool force = false}) {}
}

({int status, Object? body, Map<String, String> headers}) _ok(Object? body, [Map<String, String> h = const {}]) =>
    (status: 200, body: body, headers: h);

void main() {
  late TokenStore tokens;
  setUp(() async {
    tokens = TokenStore(FakeSecureStorage());
    await tokens.save(access: 'old', refresh: 'rt');
  });

  ApiClient client(_Server s, {void Function()? expired, void Function(DateTime)? onTime}) {
    final api = ApiClient(tokens: tokens, baseUrl: 'https://api.test/v1', onSessionExpired: expired, onServerTime: onTime);
    api.dio.httpClientAdapter = s;
    return api;
  }

  test('sends the bearer token and the interface language; noAuth omits the token', () async {
    final s = _Server((o) => _ok({'ok': true}));
    final api = client(s)..language = 'en';
    await api.get('/me');
    await api.get('/public', noAuth: true);
    expect(s.auth, ['Bearer old', null]);
    expect(s.seen.first.headers['Accept-Language'], 'en');
  });

  test('verbs: get/getList/post/patch/delete/send hit the right method and decode the body', () async {
    final s = _Server((o) => _ok(o.method == 'GET' && o.path == '/list' ? {'data': [{'a': 1}, 'x']} : {'m': o.method}));
    final api = client(s);
    expect(await api.getList('/list'), [{'a': 1}]);
    expect((await api.post('/x', {'a': 1}))['m'], 'POST');
    expect((await api.post('/x'))['m'], 'POST');
    expect((await api.patch('/x', {'a': 1}))['m'], 'PATCH');
    expect((await api.delete('/x'))['m'], 'DELETE');
    expect((await api.send('PUT', '/x', {'a': 1}))['m'], 'PUT');
    expect(ApiClient.asList(null), isEmpty);
    expect(ApiClient.asList([{'k': 1}]), hasLength(1));
    expect(ApiClient.asMap('nope'), isEmpty);
  });

  test('401 triggers a single refresh then retries once with the new token', () async {
    var meCalls = 0;
    var refreshes = 0;
    final s = _Server((o) {
      if (o.path == '/auth/refresh') {
        refreshes++;
        return _ok({'access_token': 'new', 'refresh_token': 'rt2'});
      }
      meCalls++;
      if (o.headers['Authorization'] == 'Bearer old') {
        return (status: 401, body: {'error': {'code': 'UNAUTHENTICATED', 'message': 'expire'}}, headers: const {});
      }
      return _ok({'id': 'u'});
    });
    final api = client(s);
    final results = await Future.wait([api.get('/me'), api.get('/me')]);
    expect(results.map((r) => r['id']), ['u', 'u']);
    expect(refreshes, 1, reason: 'single flight');
    expect(meCalls, 4);
    expect(tokens.accessToken, 'new');
    expect(tokens.refreshToken, 'rt2');
  });

  test('failed refresh: session expired callback, ApiException UNAUTHENTICATED', () async {
    var expired = 0;
    final s = _Server((o) {
      if (o.path == '/auth/refresh') return (status: 401, body: {'error': {'code': 'X', 'message': 'no'}}, headers: const {});
      return (status: 401, body: {'error': {'code': 'UNAUTHENTICATED', 'message': 'expire'}}, headers: const {});
    });
    final api = client(s, expired: () => expired++);
    await expectLater(api.get('/me'), throwsA(isA<ApiException>().having((e) => e.isUnauthenticated, 'unauth', isTrue)));
    expect(expired, 1);
  });

  test('no refresh token: straight to the expired callback', () async {
    final t = TokenStore(FakeSecureStorage());
    await t.save(access: 'a');
    var expired = 0;
    final api = ApiClient(tokens: t, baseUrl: 'https://api.test/v1', onSessionExpired: () => expired++);
    api.dio.httpClientAdapter = _Server((o) => (status: 401, body: null, headers: const {}));
    await expectLater(api.get('/me'), throwsA(isA<ApiException>()));
    expect(expired, 1);
  });

  test('refresh answer without an access token counts as a failure', () async {
    final s = _Server((o) => o.path == '/auth/refresh' ? _ok({'oops': 1}) : (status: 401, body: null, headers: const {}));
    final api = client(s);
    await expectLater(api.get('/me'), throwsA(isA<ApiException>()));
    expect(tokens.accessToken, 'old');
  });

  test('server Date header is reported for clock-tampering detection; a bad one is ignored', () async {
    final times = <DateTime>[];
    final s = _Server((o) => o.path == '/bad'
        ? _ok({}, {'date': 'garbage'})
        : _ok({}, {'date': 'Tue, 10 Nov 2026 08:00:00 GMT'}));
    final api = client(s, onTime: times.add);
    await api.get('/x');
    await api.get('/bad');
    expect(times, [DateTime.utc(2026, 11, 10, 8)]);
  });

  group('ApiException.fromDio', () {
    RequestOptions ro() => RequestOptions(path: '/x');
    test('error envelope keeps code, message, fields, details and status', () {
      final e = ApiException.fromDio(DioException(
        requestOptions: ro(),
        type: DioExceptionType.badResponse,
        response: Response(requestOptions: ro(), statusCode: 422, data: {
          'error': {'code': 'VALIDATION', 'message': 'm', 'fields': {'phone': 'x'}, 'details': {'d': 1}}
        }),
      ));
      expect(e.code, 'VALIDATION');
      expect(e.status, 422);
      expect(e.fields['phone'], 'x');
      expect(e.details['d'], 1);
      expect(e.isNetwork, isFalse);
    });

    test('connection errors are network, timeouts are network + isTimeout', () {
      final c = ApiException.fromDio(DioException(requestOptions: ro(), type: DioExceptionType.connectionError, message: 'down'));
      expect(c.isNetwork, isTrue);
      expect(c.isTimeout, isFalse);
      for (final t in [DioExceptionType.connectionTimeout, DioExceptionType.sendTimeout, DioExceptionType.receiveTimeout]) {
        final e = ApiException.fromDio(DioException(requestOptions: ro(), type: t));
        expect(e.isNetwork && e.isTimeout, isTrue, reason: '$t');
      }
    });

    test('no response: network; bare 401 and 500 map to UNAUTHENTICATED / SERVER_ERROR', () {
      expect(ApiException.fromDio(DioException(requestOptions: ro())).isNetwork, isTrue);
      final u = ApiException.fromDio(DioException(requestOptions: ro(), response: Response(requestOptions: ro(), statusCode: 401)));
      expect(u.code, 'UNAUTHENTICATED');
      final s = ApiException.fromDio(DioException(requestOptions: ro(), response: Response(requestOptions: ro(), statusCode: 500)));
      expect(s.code, 'SERVER_ERROR');
      expect(s.toString(), contains('500'));
    });

    test('predicates: plan required and conflict', () {
      expect(ApiException(code: 'PLAN_REQUIRED', message: '').isPlanRequired, isTrue);
      expect(ApiException(code: 'X', message: '', status: 409).isConflict, isTrue);
      expect(ApiException(code: 'CONFLICT', message: '').isConflict, isTrue);
    });
  });
}
