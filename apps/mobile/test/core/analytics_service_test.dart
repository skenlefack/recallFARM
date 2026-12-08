// EF-ANA-01 (route POST /v1/analytics/events, AnalyticsDto of apps/api/openapi.json), revue securite de 9c995af :
// OFF by default (Q-MOBFIN-05), closed catalogue of events and props (aligned on the server), no device identifier,
// bounded offline buffer sent after a sync, a server opt-out (403) turns the switch off.
import 'dart:convert';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/analytics/analytics_catalogue.dart';
import 'package:recallfarm/core/analytics/analytics_service.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/session/session.dart';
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

/// Sync engine of the provider test: only what analyticsProvider touches.
class _Sync extends FakeSync {
  final List<Future<void> Function()> _tasks = [];
  @override
  List<Future<void> Function()> get afterSyncTasks => _tasks;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized(); // the sign-out wipe purges the certificate files (path_provider)
  late LocalDb db;
  late _Server server;
  late AnalyticsService analytics;

  Future<AnalyticsService> build() async {
    final tokens = TokenStore(FakeSecureStorage());
    await tokens.save(access: 'a', refresh: 'r');
    final api = ApiClient(tokens: tokens, baseUrl: 'https://api.test/v1')
      ..gzipEnabled = false
      ..dio.httpClientAdapter = server;
    final s = AnalyticsService(db: db, api: api);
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

  test('Q-MOBFIN-05: off by default, nothing recorded nor sent until the farmer turns it on', () async {
    expect(analytics.enabled, isFalse);
    expect(await analytics.track(AnalyticsEvent.appOpened), isFalse);
    expect(await analytics.track(AnalyticsEvent.login), isFalse);
    expect(await analytics.buffered(), 0);
    expect(await analytics.flush(), 0);
    expect(server.paths, isEmpty);
    expect(await db.getKv('analytics.buffer'), isNull, reason: 'nothing written on the phone either');
    final again = await build();
    expect(again.enabled, isFalse, reason: 'no stored choice: still off');
  });

  group('turned on', () {
    setUp(() => analytics.setEnabled(true));

    test('track buffers offline-first; flush sends one request, no device identifier', () async {
      expect(await analytics.track(AnalyticsEvent.appOpened), isTrue);
      expect(await analytics.track(AnalyticsEvent.reminderConfirmed, {'channel': 'app', 'offline': true}), isTrue);
      expect(server.paths, isEmpty, reason: 'nothing sent by track');
      expect(await analytics.buffered(), 2);
      expect(await analytics.flush(), 2);
      expect(server.paths.single, '/v1/analytics/events');
      final body = server.bodies.single! as Map;
      expect(body.keys, ['events'], reason: 'no device_id_hash: the account of the token is enough');
      expect(body['events'], [
        {'name': 'app_opened', 'ts': '2026-12-08T10:00:00.000Z', 'props': {}},
        {'name': 'reminder_confirmed', 'ts': '2026-12-08T10:00:00.000Z', 'props': {'channel': 'app', 'offline': true}},
      ]);
      expect(await analytics.buffered(), 0);
      expect(await analytics.flush(), 0, reason: 'empty buffer: no request');
      expect(server.paths, hasLength(1));
    });

    test('closed props: unknown key, identifier, free text, out-of-range counter, wrong type: refused, nothing recorded',
        () async {
      final refused = <(AnalyticsEvent, Map<String, Object?>)>[
        (AnalyticsEvent.appOpened, {'farm_id': '11111111-1111-4111-8111-111111111111'}),
        (AnalyticsEvent.screenView, {'screen': 'Ferme de Awa'}),
        (AnalyticsEvent.screenView, {'screen': 'E5'}),
        (AnalyticsEvent.reminderConfirmed, {'channel': 'telegram'}),
        (AnalyticsEvent.reminderSnoozed, {'days': 61}),
        (AnalyticsEvent.reminderSnoozed, {'days': -1}),
        (AnalyticsEvent.reminderSnoozed, {'days': 2.5}),
        (AnalyticsEvent.syncCompleted, {'pushed': '12'}),
        (AnalyticsEvent.animalAdded, {'offline': 'yes'}),
        (AnalyticsEvent.signup, {'phone': '+237690000001'}),
        (AnalyticsEvent.login, {'method': {'nested': true}}),
      ];
      for (final (e, props) in refused) {
        expect(await analytics.track(e, props), isFalse, reason: '${e.wireName} $props');
      }
      expect(await analytics.buffered(), 0);
      expect(await analytics.track(AnalyticsEvent.screenView, {'screen': 'E50'}), isTrue);
      expect(await analytics.track(AnalyticsEvent.reminderSnoozed, {'days': 60}), isTrue);
      expect(await analytics.track(AnalyticsEvent.syncCompleted, {'pushed': 500, 'pulled': 0, 'held': 2, 'duration_ms': 8000}),
          isTrue);
      expect(await analytics.buffered(), 3);
    });

    test('buffer survives a restart and a network failure; bounded to the most recent events', () async {
      await analytics.track(AnalyticsEvent.appOpened);
      server.down = true;
      expect(await analytics.flush(), 0);
      final again = await build();
      expect(again.enabled, isTrue, reason: 'the explicit choice is kept');
      expect(await again.buffered(), 1);
      for (var i = 0; i < AnalyticsService.maxBuffered + 5; i++) {
        await again.track(AnalyticsEvent.reminderSnoozed, {'days': i % 61});
      }
      expect(await again.buffered(), AnalyticsService.maxBuffered);
      server.down = false;
      await again.flush();
      final events = (server.bodies.last! as Map)['events'] as List;
      expect((events.first as Map)['props'], {'days': 5}, reason: 'oldest dropped');
    });

    test('turned off: buffer erased, nothing recorded nor sent; persisted', () async {
      await analytics.track(AnalyticsEvent.appOpened);
      var notified = 0;
      analytics.addListener(() => notified++);
      await analytics.setEnabled(false);
      expect(notified, 1);
      expect(analytics.enabled, isFalse);
      expect(await analytics.buffered(), 0);
      expect(await analytics.track(AnalyticsEvent.appOpened), isFalse);
      expect(await analytics.flush(), 0);
      expect(server.paths, isEmpty);
      expect((await build()).enabled, isFalse);
    });


    test('403 with the opt-out rule: switch turned off, buffer erased', () async {
      await analytics.track(AnalyticsEvent.appOpened);
      server
        ..status = 403
        ..body = {
          'error': {'code': 'FORBIDDEN', 'message': 'Analytique desactivee', 'details': {'rule': 'ANALYTICS-OPT-OUT'}}
        };
      expect(await analytics.flush(), 0);
      expect(analytics.enabled, isFalse);
      expect(await analytics.buffered(), 0);
    });

    test('revue m4 and A3: a 403 without the rule, a 422 or a 5xx never turn the switch off nor drop the batch', () async {
      await analytics.track(AnalyticsEvent.appOpened);
      for (final (status, body) in [
        (403, {'error': {'code': 'FORBIDDEN', 'message': 'non'}}),
        (422, {'error': {'code': 'VALIDATION_ERROR', 'message': 'x', 'fields': {'events': 'Noms non reconnus'}}}),
        (500, {'error': {'code': 'SERVER_ERROR', 'message': 'x'}}),
      ]) {
        server
          ..status = status
          ..body = body;
        expect(await analytics.flush(), 0);
        expect(await analytics.buffered(), 1, reason: '$status: kept');
        expect(analytics.enabled, isTrue, reason: '$status: still on');
      }
    });

    test('revue A2: one flush at a time (concurrent calls share one request), local ids never sent', () async {
      await analytics.track(AnalyticsEvent.appOpened);
      final a = analytics.flush();
      final b = analytics.flush();
      expect(await a, 1);
      expect(await b, 1);
      expect(server.paths, hasLength(1));
      final sent = (server.bodies.single! as Map)['events'] as List;
      expect((sent.single as Map).keys, ['name', 'ts', 'props']);
    });

    test('revue A2: overflow during a flush: removed by identity, newer events kept, nothing sent twice', () async {
      for (var i = 0; i < AnalyticsService.maxBuffered; i++) {
        await analytics.track(AnalyticsEvent.reminderSnoozed, {'days': i % 61});
      }
      final f = analytics.flush(); // takes the 200 buffered
      for (var i = 0; i < 50; i++) {
        await analytics.track(AnalyticsEvent.appBackgrounded); // pushes 50 of the sent ones out of the buffer
      }
      expect(await f, AnalyticsService.maxBuffered);
      expect(await analytics.buffered(), 50, reason: 'only the 50 newer events are left');
      server.bodies.clear();
      expect(await analytics.flush(), 50);
      final names = {for (final e in (server.bodies.single! as Map)['events'] as List) (e as Map)['name']};
      expect(names, {'app_backgrounded'});
    });

    test('events tracked while a flush is in flight are kept', () async {
      await analytics.track(AnalyticsEvent.appOpened);
      final f = analytics.flush();
      await analytics.track(AnalyticsEvent.appBackgrounded);
      await f;
      expect(await analytics.buffered(), 1);
    });
  });

  test('shared phone (Q-MOBFIN-05, each person decides): A turns it on and signs out; B starts off, nothing recorded '
      'nor sent; A refuses, signs out and in again: still off', () async {
    final tokens = TokenStore(FakeSecureStorage());
    final session = AppSession(db, tokens);
    await session.load();
    // The same service instance lives across sign-outs (one ProviderScope for the app).
    await session.signedIn(userId: 'user-a', phone: '+237690000001');
    await analytics.setEnabled(true);
    expect(await analytics.track(AnalyticsEvent.appOpened), isTrue);
    await session.signOutDiscardingHeld();
    await Future<void>.delayed(Duration.zero); // the kv change reaches the service

    await session.signedIn(userId: 'user-b', phone: '+237690000002');
    expect(analytics.enabled, isFalse, reason: 'B never inherits the choice of A');
    expect(await analytics.track(AnalyticsEvent.appOpened), isFalse);
    expect(await analytics.buffered(), 0, reason: 'the events of A were erased with the sign-out');
    expect(await analytics.flush(), 0);
    expect((await build()).enabled, isFalse, reason: 'also after a restart');
    await session.signOutDiscardingHeld();
    await Future<void>.delayed(Duration.zero);

    await session.signedIn(userId: 'user-a', phone: '+237690000001');
    await analytics.setEnabled(false); // A refuses
    await session.signOutDiscardingHeld();
    await Future<void>.delayed(Duration.zero);
    await session.signedIn(userId: 'user-a', phone: '+237690000001');
    expect(analytics.enabled, isFalse);
    expect((await build()).enabled, isFalse);
    expect(server.paths, isEmpty, reason: 'nothing ever sent');
  });

  test('catalogue = EVENT_CATALOGUE of the server (apps/api/src/analytics/analytics.service.ts)', () {
    final src = File('../api/src/analytics/analytics.service.ts').readAsStringSync();
    final block = RegExp(r'EVENT_CATALOGUE = \[([^\]]*)\]').firstMatch(src)!.group(1)!;
    final server = {for (final m in RegExp(r"'([a-z_]+)'").allMatches(block)) m.group(1)!};
    expect({for (final e in AnalyticsEvent.values) e.wireName}, server);
  });

  test('analyticsProvider: one service per scope, its flush registered once on the engine, removed on dispose',
      () async {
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
