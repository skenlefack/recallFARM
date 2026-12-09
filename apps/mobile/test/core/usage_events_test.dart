// MS-08 (lot P1.4 vague 3, EF-ANA-01, docs/contracts/analytique-usage.openapi.json 0.1.0) : events of the socle
// (app_opened, app_backgrounded, sync_completed, login) and opt-out by `PATCH /v1/me {analytics_opt_out}`, offline
// first (kv buffer, queued PATCH). Measurement stays OFF by default (Q-MOBFIN-05): nothing recorded until turned on.
import 'dart:ui' show AppLifecycleState;

import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/analytics/analytics_catalogue.dart';
import 'package:recallfarm/core/analytics/analytics_service.dart';
import 'package:recallfarm/core/analytics/usage_recorder.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/password_auth_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';
import 'package:recallfarm/core/util/dates.dart';

import '../widgets/harness.dart';
import 'fake_secure_storage.dart';
import 'memory_db.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late LocalDb db;

  setUp(() async {
    db = await memoryLocalDb();
    Dates.clock = () => DateTime.utc(2026, 12, 9, 8);
  });
  tearDown(() async {
    Dates.clock = DateTime.now;
    await db.close();
  });

  Future<List<Map<String, dynamic>>> queued() async => [for (final a in await db.pendingActions()) a.payload];

  group('opt-out by PATCH /v1/me (PatchMeAnalyticsDto)', () {
    late FakeApi api;
    late AnalyticsService analytics;
    setUp(() async {
      api = FakeApi((m, p, b) => {});
      analytics = AnalyticsService(db: db, api: api);
      await analytics.load();
    });
    tearDown(() => analytics.dispose());

    test('each explicit choice queues PATCH /me in order, with the switch in the same transaction; no direct call',
        () async {
      await analytics.setEnabled(true);
      await analytics.setEnabled(false);
      expect(await queued(), [
        {'method': 'PATCH', 'path': '/me', 'body': {'analytics_opt_out': false}},
        {'method': 'PATCH', 'path': '/me', 'body': {'analytics_opt_out': true}},
      ]);
      expect(await db.getKv(LocalDb.kvAnalyticsEnabled), '0');
      expect(api.calls, isEmpty, reason: 'replayed by the sync engine, in order (offline first)');
    });

    test('403 ANALYTICS-OPT-OUT: off locally, buffer erased, no PATCH queued (the server already knows)', () async {
      await analytics.setEnabled(true);
      final before = (await queued()).length;
      await analytics.track(AnalyticsEvent.appBackgrounded);
      api.handler = (m, p, b) => throw ApiException(code: 'FORBIDDEN', message: 'x', status: 403, details: {'rule': 'ANALYTICS-OPT-OUT'});
      expect(await analytics.flush(), 0);
      expect(analytics.enabled, isFalse);
      expect(await analytics.buffered(), 0);
      expect((await queued()).length, before);
      expect(await db.getKv(LocalDb.kvAnalyticsEnabled), '0');
    });
  });

  group('socle events through the sync engine', () {
    late FakeApi api;
    late SyncEngine engine;
    final posted = <Map<String, dynamic>>[];
    var serverOptedOut = false;

    Map<String, dynamic> handler(String m, String p, Object? b) {
      if (p == '/sync/pull') {
        return {
          'changes': [
            {'entity': 'batches', 'op': 'upsert', 'id': '33333333-3333-4333-8333-333333333333', 'sync_version': 2,
              'data': {'farm_id': kFarmId, 'name': 'L1'}},
          ],
          'server_version': 2,
          'has_more': false,
        };
      }
      if (p == '/sync/push') {
        final changes = (b! as Map)['changes'] as List;
        return {
          'applied': [for (final c in changes) {'id': (c as Map)['id'], 'sync_version': 1}],
        };
      }
      if (p == '/analytics/events') {
        if (serverOptedOut) throw ApiException(code: 'FORBIDDEN', message: 'x', status: 403, details: {'rule': 'ANALYTICS-OPT-OUT'});
        posted.add(Map<String, dynamic>.from(b! as Map));
        return {'accepted': ((b as Map)['events'] as List).length};
      }
      if (p == '/me') return {'id': 'u'};
      return {};
    }

    Future<void> build({bool on = true}) async {
      posted.clear();
      serverOptedOut = false;
      api = FakeApi(handler);
      engine = SyncEngine(
        db: db,
        api: api,
        session: FakeSession(),
        connectivity: FakeConnectivity(isOnline: true),
        params: ParamsRepository(db, api),
        entitlements: FakeEntitlements(),
      );
      if (on) await db.setKv(LocalDb.kvAnalyticsEnabled, '1');
    }

    tearDown(() async {
      await engine.idle();
      engine.dispose();
    });

    List<String> names(Map<String, dynamic> batch) => [for (final e in batch['events'] as List) (e as Map)['name'] as String];

    test('sync_completed with the counts of the cycle, sent at the end of the same cycle', () async {
      await build();
      await db.saveLocal('batches', {'id': '44444444-4444-4444-8444-444444444444', 'farm_id': kFarmId, 'name': 'L2'});
      expect(await engine.sync(manual: true), isTrue);
      await UsageRecorder.of(db).idle();
      final events = posted.single['events'] as List;
      final done = events.singleWhere((e) => (e as Map)['name'] == 'sync_completed') as Map;
      final props = done['props'] as Map;
      expect(props.keys.toSet(), {'pushed', 'pulled', 'held', 'duration_ms'});
      expect(props['pushed'], 1);
      expect(props['pulled'], 1);
      expect(props['held'], 0);
      expect(props['duration_ms'], isA<int>());
      expect(AnalyticsEvent.syncCompleted.refusedProp(Map<String, Object?>.from(props)), isNull);
      expect(done['ts'], '2026-12-09T08:00:00.000Z');
      expect(await UsageRecorder.of(db).buffered(), 0);
    });

    test('periodic cycle that moved nothing: no sync_completed (2G), the buffer is still sent', () async {
      await build();
      api.handler = (m, p, b) =>
          p == '/sync/pull' ? {'changes': [], 'server_version': 2, 'has_more': false} : handler(m, p, b);
      engine.didChangeAppLifecycleState(AppLifecycleState.paused);
      await UsageRecorder.of(db).idle();
      expect(await engine.sync(), isTrue);
      await UsageRecorder.of(db).idle();
      expect(names(posted.single), ['app_backgrounded']);
    });

    test('off by default: no event recorded, no analytics request', () async {
      await build(on: false);
      expect(await engine.sync(manual: true), isTrue);
      await UsageRecorder.of(db).idle();
      expect(api.count('POST', '/analytics/events'), 0);
      expect(await UsageRecorder.of(db).buffered(), 0);
    });

    test('app_opened cold at start, app_backgrounded on pause, app_opened warm only after a pause', () async {
      await build();
      await engine.start();
      engine.didChangeAppLifecycleState(AppLifecycleState.inactive);
      engine.didChangeAppLifecycleState(AppLifecycleState.resumed); // notification shade: not an opening
      engine.didChangeAppLifecycleState(AppLifecycleState.paused);
      engine.didChangeAppLifecycleState(AppLifecycleState.resumed);
      await engine.idle();
      await UsageRecorder.of(db).idle();
      final sent = [for (final b in posted) ...names(b)];
      final left = await UsageRecorder.of(db).pending();
      final all = [...sent, ...[for (final e in left) e['name'] as String]];
      expect(all.where((n) => n != 'sync_completed').toList(), ['app_opened', 'app_backgrounded', 'app_opened']);
      final opened = [
        for (final b in posted) for (final e in b['events'] as List) if ((e as Map)['name'] == 'app_opened') e['props'],
        for (final e in left) if (e['name'] == 'app_opened') e['props'],
      ];
      expect(opened, [{'cold': true}, {'cold': false}]);
    });

    test('offline: events kept in the buffer and sent after the next successful cycle', () async {
      await build();
      final offline = FakeConnectivity(isOnline: false);
      final e2 = SyncEngine(db: db, api: api, session: FakeSession(), connectivity: offline,
          params: ParamsRepository(db, api), entitlements: FakeEntitlements());
      e2.didChangeAppLifecycleState(AppLifecycleState.paused);
      expect(await e2.sync(), isFalse);
      e2.dispose();
      await UsageRecorder.of(db).idle();
      expect(api.calls, isEmpty);
      expect(await UsageRecorder.of(db).buffered(), 1);
      expect(await engine.sync(manual: true), isTrue);
      await UsageRecorder.of(db).idle();
      expect(names(posted.single), ['app_backgrounded', 'sync_completed']);
    });

    test('server opt-out answered to the flush of the engine: switch off, buffer erased', () async {
      await build();
      serverOptedOut = true;
      expect(await engine.sync(manual: true), isTrue);
      await UsageRecorder.of(db).idle();
      expect(await db.getKv(LocalDb.kvAnalyticsEnabled), '0');
      expect(await UsageRecorder.of(db).buffered(), 0);
      expect(await queued(), isEmpty);
    });
  });

  group('login', () {
    test('password sign-in tracks login {method: password} when the measurement is on; nothing when off', () async {
      final tokens = TokenStore(FakeSecureStorage());
      final api = FakeApi((m, p, b) => {
            'access_token': 'a',
            'refresh_token': 'r',
            'user': {'id': 'u', 'phone': '+237690000001'},
          });
      PasswordAuthClient client() => PasswordAuthClient(
            api: api,
            tokens: tokens,
            session: FakeSession(),
            entitlements: FakeEntitlements(),
            connectivity: FakeConnectivity(isOnline: true),
            usage: UsageRecorder.of(db),
          );
      expect(await client().login(identifier: '+237690000001', password: 'motdepasse1'), isA<AuthOk>());
      await UsageRecorder.of(db).idle();
      expect(await UsageRecorder.of(db).buffered(), 0, reason: 'off by default');
      await db.setKv(LocalDb.kvAnalyticsEnabled, '1');
      expect(await client().login(identifier: '+237690000001', password: 'motdepasse1'), isA<AuthOk>());
      await UsageRecorder.of(db).idle();
      final events = await UsageRecorder.of(db).pending();
      expect(events.single['name'], 'login');
      expect(events.single['props'], {'method': 'password'});
    });
  });

  test('UsageRecorder.of: one recorder per database', () async {
    expect(UsageRecorder.of(db), same(UsageRecorder.of(db)));
    final other = await memoryLocalDb();
    expect(UsageRecorder.of(other), isNot(same(UsageRecorder.of(db))));
    await other.close();
  });
}
