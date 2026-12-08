// EF-ANA-01 (route POST /v1/analytics/events, AnalyticsDto of apps/api/openapi.json): usage events recorded offline in
// a bounded buffer, sent after a sync, pseudonymised device id, local off switch (nothing recorded, buffer erased);
// a server opt-out (403) turns the switch off.
import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/analytics/analytics_service.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/util/dates.dart';

import '../widgets/harness.dart' show FakeApi, FakeSession, FakeSync;
import 'fake_secure_storage.dart';
import 'memory_db.dart';

class _Server implements HttpClientAdapter {
  int status = 202;
  Object? body = {'accepted': 0};
  bool down = false;
  final List<Object?> bodies = [];
  final List<String> paths = [];

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? c) async {
    final bytes = <int>[];
    if (s != null) {
      await for (final chunk in s) {
        bytes.addAll(chunk);
      }
    }
    paths.add(o.uri.path);
    bodies.add(bytes.isEmpty ? null : jsonDecode(utf8.decode(bytes)));
    if (down) throw DioException.connectionError(requestOptions: o, reason: 'down');
    return ResponseBody.fromString(jsonEncode(body), status, headers: {
      Headers.contentTypeHeader: ['application/json'],
    });
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  late LocalDb db;
  late _Server server;
  late AnalyticsService analytics;

  Future<AnalyticsService> build() async {
    final tokens = TokenStore(FakeSecureStorage());
    await tokens.save(access: 'a', refresh: 'r');
    final api = ApiClient(tokens: tokens, baseUrl: 'https://api.test/v1')
      ..gzipEnabled = false
      ..dio.httpClientAdapter = server;
    final s = AnalyticsService(db: db, api: api, deviceId: () => 'device-1');
    await s.load();
    return s;
  }

  setUp(() async {
    db = await memoryLocalDb();
    server = _Server();
    Dates.clock = () => DateTime.utc(2026, 12, 8, 10);
    analytics = await build();
  });
  tearDown(() async {
    Dates.clock = DateTime.now;
    await db.close();
  });

  providerTests();

  test('enabled by default; track buffers offline-first, flush sends one request with the pseudonymised device', () async {
    expect(analytics.enabled, isTrue);
    await analytics.track('app_opened');
    await analytics.track('reminder_confirmed', {'channel': 'app'});
    expect(server.paths, isEmpty, reason: 'nothing sent by track');
    expect(await analytics.buffered(), 2);
    expect(await analytics.flush(), 2);
    expect(server.paths.single, '/v1/analytics/events');
    final body = server.bodies.single! as Map;
    expect(body['device_id_hash'], sha256.convert(utf8.encode('device-1')).toString().substring(0, 16));
    expect(body['events'], [
      {'name': 'app_opened', 'ts': '2026-12-08T10:00:00.000Z', 'props': {}},
      {'name': 'reminder_confirmed', 'ts': '2026-12-08T10:00:00.000Z', 'props': {'channel': 'app'}},
    ]);
    expect(await analytics.buffered(), 0);
    expect(await analytics.flush(), 0, reason: 'empty buffer: no request');
    expect(server.paths, hasLength(1));
  });

  test('buffer survives a restart and a network failure; bounded to the most recent events', () async {
    await analytics.track('app_opened');
    server.down = true;
    expect(await analytics.flush(), 0);
    final again = await build();
    expect(await again.buffered(), 1);
    for (var i = 0; i < AnalyticsService.maxBuffered + 5; i++) {
      await again.track('screen_view', {'n': i});
    }
    expect(await again.buffered(), AnalyticsService.maxBuffered);
    server.down = false;
    await again.flush();
    final events = (server.bodies.last! as Map)['events'] as List;
    expect((events.first as Map)['props'], {'n': 5}, reason: 'oldest dropped');
  });

  test('off switch: nothing recorded, buffer erased, nothing sent; persisted', () async {
    await analytics.track('app_opened');
    var notified = 0;
    analytics.addListener(() => notified++);
    await analytics.setEnabled(false);
    expect(notified, 1);
    expect(analytics.enabled, isFalse);
    expect(await analytics.buffered(), 0);
    await analytics.track('app_opened');
    expect(await analytics.buffered(), 0);
    expect(await analytics.flush(), 0);
    expect(server.paths, isEmpty);
    final again = await build();
    expect(again.enabled, isFalse);
    await again.setEnabled(true);
    expect(again.enabled, isTrue);
  });

  test('403 (opted out on the server): switch turned off, buffer erased', () async {
    await analytics.track('app_opened');
    server
      ..status = 403
      ..body = {'error': {'code': 'FORBIDDEN', 'message': 'Analytique desactivee'}};
    expect(await analytics.flush(), 0);
    expect(analytics.enabled, isFalse);
    expect(await analytics.buffered(), 0);
  });

  test('422 (names outside the server catalogue): the batch is dropped, never resent; 5xx keeps it', () async {
    await analytics.track('unknown_event');
    server
      ..status = 500
      ..body = {'error': {'code': 'SERVER_ERROR', 'message': 'x'}};
    expect(await analytics.flush(), 0);
    expect(await analytics.buffered(), 1);
    server
      ..status = 422
      ..body = {'error': {'code': 'VALIDATION_ERROR', 'message': 'x', 'fields': {'events': 'Noms non reconnus'}}};
    expect(await analytics.flush(), 0);
    expect(await analytics.buffered(), 0);
    expect(analytics.enabled, isTrue);
  });

  test('events tracked while a flush is in flight are kept', () async {
    await analytics.track('app_opened');
    final f = analytics.flush();
    await analytics.track('app_backgrounded');
    await f;
    expect(await analytics.buffered(), 1);
  });
}

/// Sync engine of the provider test: only what analyticsProvider touches.
class _Sync extends FakeSync {
  final List<Future<void> Function()> _tasks = [];
  @override
  List<Future<void> Function()> get afterSyncTasks => _tasks;
}

void providerTests() {
  test('analyticsProvider: one service per scope, its flush registered once on the engine, removed on dispose',
      () async {
    final db = await memoryLocalDb();
    addTearDown(db.close);
    final sync = _Sync();
    final container = ProviderContainer(overrides: [
      localDbProvider.overrideWithValue(db),
      apiClientProvider.overrideWithValue(FakeApi((m, p, b) => {})),
      sessionProvider.overrideWith((ref) => FakeSession()),
      syncEngineProvider.overrideWith((ref) => sync),
    ]);
    final first = container.read(analyticsProvider);
    expect(sync.afterSyncTasks, hasLength(1));
    sync.notifyListeners(); // every sync cycle notifies: the service must survive it
    await Future<void>.delayed(Duration.zero);
    expect(container.read(analyticsProvider), same(first));
    expect(sync.afterSyncTasks, hasLength(1));
    container.dispose();
    expect(sync.afterSyncTasks, isEmpty);
  });
}
