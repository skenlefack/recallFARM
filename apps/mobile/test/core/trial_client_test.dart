// MS-07 (lot P1.4, EF-ABO-01, D-11 points 3 and 10 ; contract inscription-essai 0.4.0 `Trial_start`): POST /v1/me/trial
// online only, never queued; 201 and 200 apply the v2 token of the answer and release the held writes; 409, 422 and
// 429 are typed results.
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/api/trial_client.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';

import '../widgets/harness.dart' show FakeConnectivity;
import 'fake_secure_storage.dart';

class _Server implements HttpClientAdapter {
  _Server(this.status, this.body, {this.headers = const {}, this.connectionError = false});
  final int status;
  final Object? body;
  final Map<String, String> headers;
  final bool connectionError;
  final List<RequestOptions> seen = [];

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? c) async {
    seen.add(o);
    if (connectionError) throw DioException.connectionError(requestOptions: o, reason: 'down');
    return ResponseBody.fromString(jsonEncode(body), status, headers: {
      Headers.contentTypeHeader: ['application/json'],
      for (final e in headers.entries) e.key: [e.value],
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

class _FailingEnt extends ChangeNotifier implements EntitlementsService {
  @override
  Future<void> update(Map<String, dynamic>? entitlements) async => throw StateError('database closed');
  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError('${invocation.memberName}');
}

Map<String, dynamic> _view() => {
      'plan': 'pro',
      'status': 'essai',
      'read_only': false,
      'enforcement': 'on',
      'token': 'h.p.s',
      'trial': {'last_day': '2026-12-13', 'timezone': 'Africa/Douala'},
    };

Map<String, dynamic> _error(String code, String rule, [Map<String, Object?> extra = const {}]) => {
      'error': {
        'code': code,
        'message': 'm',
        'details': {'rule': rule, ...extra},
      }
    };

void main() {
  late _Ent ent;
  late FakeConnectivity conn;
  late int rightsChanged;

  Future<(TrialClient, _Server)> client(_Server server) async {
    final tokens = TokenStore(FakeSecureStorage());
    await tokens.save(access: 'a', refresh: 'r');
    final api = ApiClient(tokens: tokens, baseUrl: 'https://api.test/v1');
    api.dio.httpClientAdapter = server;
    return (
      TrialClient(api: api, entitlements: ent, connectivity: conn, onRightsChanged: () async => rightsChanged++),
      server,
    );
  }

  setUp(() {
    ent = _Ent();
    conn = FakeConnectivity(isOnline: true);
    rightsChanged = 0;
  });

  test('201: trial started by this call, token applied, held writes released', () async {
    final (c, s) = await client(_Server(201, _view()));
    final r = await c.startTrial();
    expect(r, isA<TrialStarted>());
    expect((r as TrialStarted).created, isTrue);
    expect(r.entitlements['status'], 'essai');
    expect(ent.updates.single, _view(), reason: 'the v2 view of the answer is applied as is');
    await Future<void>.delayed(Duration.zero);
    expect(rightsChanged, 1);
    expect(s.seen.single.method, 'POST');
    expect(s.seen.single.uri.path, '/v1/me/trial');
    expect(s.seen.single.headers.containsKey(ApiClient.replayHeader), isFalse, reason: 'never a replay');
  });

  test('200: already running on this account (idempotent): same handling, created false', () async {
    final (c, _) = await client(_Server(200, _view()));
    final r = await c.startTrial();
    expect((r as TrialStarted).created, isFalse);
    expect(ent.updates, hasLength(1));
    await Future<void>.delayed(Duration.zero);
    expect(rightsChanged, 1);
  });

  test('409 SIGNUP-TRIAL-USED: TrialAlreadyUsed, nothing applied', () async {
    final (c, _) = await client(_Server(409, _error('CONFLICT', 'SIGNUP-TRIAL-USED')));
    expect(await c.startTrial(), isA<TrialAlreadyUsed>());
    expect(ent.updates, isEmpty);
    expect(rightsChanged, 0);
  });

  test('422 TRIAL-UNAVAILABLE: the reason of the contract is given', () async {
    for (final reason in TrialUnavailable.reasons) {
      final (c, _) = await client(_Server(422, _error('BUSINESS_RULE', 'TRIAL-UNAVAILABLE', {'reason': reason})));
      final r = await c.startTrial();
      expect(r, isA<TrialUnavailable>());
      expect((r as TrialUnavailable).reason, reason);
    }
    expect(ent.updates, isEmpty);
  });

  test('offline: no call, nothing queued, TrialNeedsNetwork', () async {
    conn.isOnline = false;
    final (c, s) = await client(_Server(201, _view()));
    expect(await c.startTrial(), isA<TrialNeedsNetwork>());
    expect(s.seen, isEmpty);
    expect(ent.updates, isEmpty);
  });

  test('no answer (connection error): TrialNeedsNetwork, never queued', () async {
    final (c, s) = await client(_Server(0, null, connectionError: true));
    expect(await c.startTrial(), isA<TrialNeedsNetwork>());
    expect(s.seen, hasLength(1));
    expect(ent.updates, isEmpty);
  });

  test('429: TrialRateLimited with retry_after_s, else Retry-After', () async {
    var (c, _) = await client(_Server(429, _error('RATE_LIMITED', 'RATE', {'retry_after_s': 120})));
    var r = await c.startTrial();
    expect((r as TrialRateLimited).retryAfter, const Duration(seconds: 120));
    (c, _) = await client(_Server(429, {'error': {'code': 'RATE_LIMITED', 'message': 'm'}}, headers: {'retry-after': '30'}));
    r = await c.startTrial();
    expect((r as TrialRateLimited).retryAfter, const Duration(seconds: 30));
  });

  test('500, 401, a 409 or 422 without the rule, or an empty answer: TrialFailed', () async {
    for (final s in [
      _Server(500, _error('SERVER_ERROR', 'X')),
      _Server(409, _error('CONFLICT', 'OTHER')),
      _Server(422, _error('VALIDATION_ERROR', 'OTHER')),
      _Server(201, <String, dynamic>{}),
    ]) {
      final (c, _) = await client(s);
      expect(await c.startTrial(), isA<TrialFailed>(), reason: '${s.status} ${s.body}');
    }
    expect(ent.updates, isEmpty);
  });

  test('revue m2: the rights cannot be applied after 201: still TrialStarted (never throws), release still asked',
      () async {
    final tokens = TokenStore(FakeSecureStorage());
    final api = ApiClient(tokens: tokens, baseUrl: 'https://api.test/v1')..dio.httpClientAdapter = _Server(201, _view());
    final c = TrialClient(
        api: api, entitlements: _FailingEnt(), connectivity: conn, onRightsChanged: () async => rightsChanged++);
    final r = await c.startTrial();
    expect((r as TrialStarted).created, isTrue);
    await Future<void>.delayed(Duration.zero);
    expect(rightsChanged, 1);
  });

  test('a failure of the release after success does not change the result', () async {
    final tokens = TokenStore(FakeSecureStorage());
    final api = ApiClient(tokens: tokens, baseUrl: 'https://api.test/v1')..dio.httpClientAdapter = _Server(201, _view());
    final c = TrialClient(
        api: api, entitlements: ent, connectivity: conn, onRightsChanged: () async => throw StateError('db closed'));
    expect(await c.startTrial(), isA<TrialStarted>());
    await Future<void>.delayed(Duration.zero);
  });
}
