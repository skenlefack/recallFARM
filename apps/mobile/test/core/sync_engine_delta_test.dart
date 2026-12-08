import 'dart:convert';
import 'dart:io' show HttpDate, gzip;
import 'dart:math' show Random;
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/session/session.dart';
import 'package:recallfarm/core/sync/connectivity_service.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';

import 'memory_db.dart';

/// Scripted API: records every request, answers push / pull / me.
class _FakeApi implements HttpClientAdapter {
  final requests = <({String method, String path, Map<String, dynamic> query, Object? body})>[];
  Map<String, dynamic> Function(Map<String, dynamic> body) onPush = (_) => {'applied': [], 'conflicts': [], 'rejected': []};
  Map<String, dynamic> pullResponse = {'changes': [], 'server_version': 10, 'has_more': false};

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final bytes = <int>[];
    if (requestStream != null) {
      await for (final c in requestStream) {
        bytes.addAll(c);
      }
    }
    Object? body;
    if (bytes.isNotEmpty) {
      final raw = o.headers['Content-Encoding'] == 'gzip' ? gzip.decode(bytes) : bytes;
      body = jsonDecode(utf8.decode(raw));
    }
    requests.add((method: o.method, path: o.uri.path, query: o.uri.queryParameters, body: body));
    final path = o.uri.path;
    final (int status, Object payload) = path.endsWith('/sync/push')
        ? (200, onPush(Map<String, dynamic>.from(body! as Map)))
        : path.endsWith('/sync/pull')
            ? (200, pullResponse)
            : path.endsWith('/me')
                ? (200, <String, dynamic>{})
                : (404, {'error': {'code': 'NOT_FOUND', 'message': 'absent'}});
    return ResponseBody.fromString(jsonEncode(payload), status, headers: {
      Headers.contentTypeHeader: ['application/json'],
    });
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized(); // SyncEngine.dispose() unregisters its lifecycle observer
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  Future<({SyncEngine engine, _FakeApi fake, AppSession session})> build(
      [_FakeApi? adapter, DateTime Function()? clock, Random? random]) async {
    final db = await memoryLocalDb();
    final tokens = TokenStore();
    await tokens.save(access: 'a', refresh: 'r');
    final session = AppSession(db, tokens);
    await session.load();
    await session.signedIn(userId: 'u1', phone: '+237690000001');
    final api = ApiClient(tokens: tokens, baseUrl: 'https://api.test/v1');
    final fake = adapter ?? _FakeApi();
    api.dio.httpClientAdapter = fake;
    final entitlements = EntitlementsService(db);
    await entitlements.load();
    final engine = SyncEngine(
      db: db,
      api: api,
      session: session,
      connectivity: ConnectivityService(),
      params: ParamsRepository(db, api),
      entitlements: entitlements,
      clock: clock,
      random: random,
    );
    return (engine: engine, fake: fake, session: session);
  }

  // Request 2026-11-13 (api, P0.1 sync-perf) : device_id in the pull AND server_fields merged, together.
  test('pull sends the device_id of the push: the server skips the rows this device just pushed', () async {
    final t = await build();
    await t.engine.db.saveLocal('daily_logs', {'id': '00000000-0000-4000-8000-000000000001', 'mortality': 2});
    t.fake.onPush = (b) => {
          'applied': [for (final c in b['changes'] as List) {'id': (c as Map)['id'], 'sync_version': 7}],
          'conflicts': [],
          'rejected': [],
        };
    expect(await t.engine.sync(), isTrue);
    final push = t.fake.requests.firstWhere((r) => r.path.endsWith('/sync/push'));
    final pull = t.fake.requests.firstWhere((r) => r.path.endsWith('/sync/pull'));
    expect((push.body! as Map)['device_id'], t.session.deviceId);
    expect(pull.query['device_id'], t.session.deviceId, reason: 'same device id as the push');
    expect(t.session.deviceId, isNotEmpty);
  });

  test('server_fields of the push acknowledgement are merged in the local row (not pulled back any more)', () async {
    final t = await build();
    const id = '00000000-0000-4000-8000-000000000002';
    await t.engine.db.saveLocal('sales', {
      'id': id,
      'farm_id': 'f1',
      'quantity': 3,
      'unit_price': {'amount_minor': 3500, 'currency': 'XAF'},
      'currency': 'XAF',
    });
    t.fake.onPush = (b) => {
          'applied': [
            {
              'id': id,
              'sync_version': 12,
              'server_fields': {'amount_minor': 10500, 'param_version': 'global.core@1.0.0', 'created_at': '2026-11-29T10:00:00.000Z'},
            }
          ],
          'conflicts': [],
          'rejected': [],
        };
    expect(await t.engine.sync(), isTrue);
    final row = (await t.engine.db.get('sales', id))!;
    expect(row['amount_minor'], 10500, reason: 'computed by the server');
    expect(row['amount'], {'amount_minor': 10500, 'currency': 'XAF'}, reason: 'money map form, as after a pull');
    expect(row['param_version'], 'global.core@1.0.0');
    expect(row['created_at'], '2026-11-29T10:00:00.000Z');
    expect(row['quantity'], 3, reason: 'local fields kept');
    expect(row['_dirty'], isNot(true));
    expect(await t.engine.db.pendingCount(), 0);
  });

  // Review v11 B1: after a conflict the server row (raw `*_minor` columns) is no
  // longer pulled back (receipt excludes it): the local money maps must follow it.
  for (final (entity, local, merged, expected) in [
    (
      'expenses',
      {'amount': {'amount_minor': 1000, 'currency': 'XAF'}},
      {'amount_minor': 2500, 'currency': 'XAF'},
      {'amount': {'amount_minor': 2500, 'currency': 'XAF'}},
    ),
    (
      'sales',
      {'unit_price': {'amount_minor': 300, 'currency': 'XAF'}, 'amount': {'amount_minor': 900, 'currency': 'XAF'}, 'currency': 'XAF'},
      {'unit_price_minor': 350, 'amount_minor': 1050, 'currency': 'XAF'},
      {'unit_price': {'amount_minor': 350, 'currency': 'XAF'}, 'amount': {'amount_minor': 1050, 'currency': 'XAF'}},
    ),
    (
      'health_events',
      {'cost': {'amount_minor': 100, 'currency': 'XAF'}},
      {'cost_minor': 700, 'currency': 'XAF'},
      {'cost': {'amount_minor': 700, 'currency': 'XAF'}},
    ),
    (
      'stock_movements',
      {'unit_cost': {'amount_minor': 40, 'currency': 'XAF'}},
      {'unit_cost_minor': 45, 'currency': 'XAF'},
      {'unit_cost': {'amount_minor': 45, 'currency': 'XAF'}},
    ),
  ]) {
    test('conflict on $entity: the local money maps take the merged server amounts', () async {
      final t = await build();
      const id = '00000000-0000-4000-8000-0000000000b1';
      await t.engine.db.saveLocal(entity, {'id': id, 'farm_id': 'f1', ...local});
      t.fake.onPush = (b) => {
            'applied': [],
            'conflicts': [
              {'id': id, 'server_data': {}, 'merged_data': {'id': id, 'farm_id': 'f1', 'sync_version': 9, ...merged}}
            ],
            'rejected': [],
          };
      expect(await t.engine.sync(), isTrue);
      final row = (await t.engine.db.get(entity, id))!;
      expected.forEach((k, v) => expect(row[k], v, reason: '$entity.$k'));
      expect(row['sync_version'], 9);
      expect(await t.engine.db.pendingCount(), 0);
    });
  }

  // Contre-revue v11 mn4: an amount cleared on the server clears the local map.
  test('normaliseMoney: x_minor null clears the map x (with or without currency)', () {
    final a = <String, dynamic>{'cost': {'amount_minor': 100, 'currency': 'XAF'}, 'cost_minor': null, 'currency': 'XAF'};
    SyncEngine.normaliseMoney(a);
    expect(a['cost'], isNull);
    final b = <String, dynamic>{'cost': {'amount_minor': 100, 'currency': 'XAF'}, 'cost_minor': null};
    SyncEngine.normaliseMoney(b);
    expect(b['cost'], isNull);
    final c = <String, dynamic>{'cost': {'amount_minor': 100, 'currency': 'XAF'}};
    SyncEngine.normaliseMoney(c);
    expect(c['cost'], {'amount_minor': 100, 'currency': 'XAF'}, reason: 'no x_minor key: untouched');
  });

  test('server_fields money: the currency comes from a pushed money map when the row has no currency column', () {
    final f = SyncEngine.serverFieldsOf(
      {'server_fields': {'amount_minor': 2500}},
      {'amount': {'amount_minor': 1000, 'currency': 'XAF'}},
    )!;
    expect(f['amount'], {'amount_minor': 2500, 'currency': 'XAF'});
    expect(f.containsKey('currency'), isFalse);
  });

  // 2G (P0.1) : what the server overwrites anyway is not sent. `id` repeats the
  // change id, `created_at` is server-owned; `updated_at` is kept (dossier 04 §4.4).
  test('push data carries neither the repeated id nor the local created_at', () async {
    final t = await build();
    const id = '00000000-0000-4000-8000-000000000004';
    await t.engine.db.saveLocal('daily_logs', {'id': id, 'farm_id': 'f1', 'log_date': '2026-11-28', 'mortality': 1});
    t.fake.onPush = (b) => {
          'applied': [for (final c in b['changes'] as List) {'id': (c as Map)['id'], 'sync_version': 3}],
          'conflicts': [],
          'rejected': [],
        };
    expect(await t.engine.sync(), isTrue);
    final change = (((t.fake.requests.firstWhere((r) => r.path.endsWith('/sync/push')).body! as Map)['changes'] as List).single as Map);
    expect(change['id'], id);
    final data = change['data'] as Map;
    expect(data.containsKey('id'), isFalse);
    expect(data.containsKey('created_at'), isFalse);
    expect(data['updated_at'], isNotNull, reason: 'kept: last write per field');
    expect(data['mortality'], 1);
    expect(data['farm_id'], 'f1');
    final local = (await t.engine.db.get('daily_logs', id))!;
    expect(local['created_at'], isNotNull, reason: 'the local row keeps it');
  });

  test('pushData: deletions keep deleted_at', () {
    final out = SyncEngine.pushData({'id': 'x', 'created_at': 'a', 'updated_at': 'b', 'deleted_at': 'c', 'name': 'n'});
    expect(out, {'updated_at': 'b', 'deleted_at': 'c', 'name': 'n'});
  });

  // Requests 2026-11-13 + review v11 M1/m4/m7 : 409 SYNC-BUSY / 503 = « same batch later ».
  for (final status in [409, 503]) {
    test('$status on push: same batch resent after the wait, growing back-off, never rejected nor counted', () async {
      var now = DateTime.utc(2026, 11, 29, 10);
      final busy = _BusyApi(status: status, retryAfter: '7');
      final t = await build(busy, () => now, _ZeroRandom());
      await t.engine.db.saveLocal('daily_logs', {'id': '00000000-0000-4000-8000-000000000005', 'mortality': 1});
      final size = t.engine.pushBatchSize;
      expect(await t.engine.sync(), isFalse);
      expect(t.engine.scheduledRetry, const Duration(seconds: 7), reason: 'Retry-After > first back-off (5 s)');
      // m4: no request before the end of the wait, whatever triggers the sync
      expect(await t.engine.sync(manual: true), isFalse);
      expect(busy.pushes, 1);
      now = now.add(const Duration(seconds: 7));
      expect(await t.engine.sync(), isFalse);
      expect(t.engine.scheduledRetry, const Duration(seconds: 10), reason: 'back-off 5, 10, 20 s... wins over Retry-After');
      now = now.add(const Duration(seconds: 10));
      expect(await t.engine.sync(), isFalse);
      expect(t.engine.scheduledRetry, const Duration(seconds: 20));
      expect(busy.pushes, 3);
      expect(t.engine.phase, SyncPhase.idle);
      expect(t.engine.lastError, isNull);
      expect(t.engine.pushBatchSize, size, reason: 'batch not shrunk');
      final left = await t.engine.db.pendingChanges();
      expect(left.single.status, 'pending', reason: 'never markRejected');
      expect(left.single.attempts, 0);
      final bodies = [for (final r in busy.requests.where((r) => r.path.endsWith('/sync/push'))) jsonEncode(r.body)];
      expect(bodies, hasLength(3));
      expect(bodies.toSet(), hasLength(1), reason: 'the very same batch (ids, client_rev, data) each time');
      t.engine.dispose();
    });
  }

  test('busy for more than 10 min: busy phase; success resets everything', () async {
    var now = DateTime.utc(2026, 11, 29, 10);
    final busy = _BusyApi(status: 503, retryAfter: '120');
    final t = await build(busy, () => now, _ZeroRandom());
    await t.engine.db.saveLocal('daily_logs', {'id': '00000000-0000-4000-8000-000000000007', 'mortality': 1});
    var waited = Duration.zero;
    while (waited < SyncEngine.busyAlertAfter) {
      expect(await t.engine.sync(), isFalse);
      expect(t.engine.phase, SyncPhase.idle);
      waited += t.engine.scheduledRetry!;
      now = now.add(t.engine.scheduledRetry!);
    }
    expect(await t.engine.sync(), isFalse);
    expect(t.engine.phase, SyncPhase.busy);
    expect(t.engine.lastError, isNull);
    busy.status = 200;
    now = now.add(t.engine.scheduledRetry!);
    expect(await t.engine.sync(), isTrue);
    expect(t.engine.phase, SyncPhase.idle);
    expect(t.engine.lastError, isNull);
    t.engine.dispose();
  });

  // Contre-revue v11 mn1: the « busy » streak only counts consecutive busy answers.
  test('one 503, 6 h offline, then one 503: no false alert, back-off starts over', () async {
    var now = DateTime.utc(2026, 11, 29, 8);
    final busy = _BusyApi(status: 503, retryAfter: '9');
    final t = await build(busy, () => now, _ZeroRandom());
    await t.engine.db.saveLocal('daily_logs', {'id': '00000000-0000-4000-8000-0000000000c1', 'mortality': 1});
    expect(await t.engine.sync(), isFalse);
    now = now.add(const Duration(hours: 6));
    expect(await t.engine.sync(), isFalse);
    expect(t.engine.phase, SyncPhase.idle, reason: 'not busy for 10 min in a row');
    expect(t.engine.serverBusy, isFalse);
    expect(t.engine.scheduledRetry, const Duration(seconds: 9), reason: 'first answer of a new streak');
    t.engine.dispose();
  });

  test('a network failure ends the busy streak', () async {
    var now = DateTime.utc(2026, 11, 29, 8);
    final busy = _BusyApi(status: 503, retryAfter: '9');
    final t = await build(busy, () => now, _ZeroRandom());
    await t.engine.db.saveLocal('daily_logs', {'id': '00000000-0000-4000-8000-0000000000c2', 'mortality': 1});
    expect(await t.engine.sync(), isFalse); // busy #1 (9 s)
    now = now.add(const Duration(seconds: 9));
    expect(await t.engine.sync(), isFalse); // busy #2 (10 s)
    expect(t.engine.scheduledRetry, const Duration(seconds: 10));
    busy.offline = true;
    now = now.add(const Duration(seconds: 10));
    expect(await t.engine.sync(), isFalse); // network failure
    busy.offline = false;
    now = now.add(const Duration(minutes: 1));
    expect(await t.engine.sync(), isFalse);
    expect(t.engine.scheduledRetry, const Duration(seconds: 9), reason: 'streak restarted');
    t.engine.dispose();
  });

  test('a batch acknowledged during the cycle ends the busy streak (503 on the pull afterwards)', () async {
    var now = DateTime.utc(2026, 11, 29, 8);
    final busy = _BusyApi(status: 503, retryAfter: '9');
    final t = await build(busy, () => now, _ZeroRandom());
    await t.engine.db.saveLocal('daily_logs', {'id': '00000000-0000-4000-8000-0000000000c3', 'mortality': 1});
    expect(await t.engine.sync(), isFalse);
    now = now.add(const Duration(seconds: 9));
    expect(await t.engine.sync(), isFalse);
    expect(t.engine.scheduledRetry, const Duration(seconds: 10));
    busy.path = '/sync/pull'; // the push now goes through, the pull is busy
    t.fake.onPush = (b) => {
          'applied': [for (final c in b['changes'] as List) {'id': (c as Map)['id'], 'sync_version': 4}],
          'conflicts': [],
          'rejected': [],
        };
    now = now.add(const Duration(seconds: 10));
    expect(await t.engine.sync(), isFalse);
    expect(await t.engine.db.pendingCount(), 0);
    expect(t.engine.scheduledRetry, const Duration(seconds: 9), reason: 'progress made: back-off starts over');
    t.engine.dispose();
  });

  // Contre-revue v11 mn2: « server busy » is a state of its own (neutral), not an
  // error; the text is produced at display time from an i18n key.
  test('busy for 10 min: busy phase (not error), no frozen error text', () async {
    var now = DateTime.utc(2026, 11, 29, 10);
    final busy = _BusyApi(status: 503, retryAfter: '120');
    final t = await build(busy, () => now, _ZeroRandom());
    await t.engine.db.saveLocal('daily_logs', {'id': '00000000-0000-4000-8000-0000000000c4', 'mortality': 1});
    var waited = Duration.zero;
    while (waited < SyncEngine.busyAlertAfter) {
      expect(await t.engine.sync(), isFalse);
      waited += t.engine.scheduledRetry!;
      now = now.add(t.engine.scheduledRetry!);
    }
    expect(await t.engine.sync(), isFalse);
    expect(t.engine.phase, SyncPhase.busy);
    expect(t.engine.serverBusy, isTrue);
    expect(t.engine.lastError, isNull, reason: 'no technical text in Settings; the key sync_phase_busy is shown');
    t.engine.dispose();
  });

  // Orchestrator decision (mn3): 503 / 409 SYNC-BUSY never give an action up; the
  // blocked action no longer blocks the next actions nor the pull.
  test('action in 503 for 2 h: nothing given up nor counted, next actions and pull go on every cycle', () async {
    var now = DateTime.utc(2026, 11, 29, 10);
    final busy = _BusyApi(status: 503, retryAfter: '5', path: '/reminders/r1/confirm');
    final t = await build(busy, () => now, _ZeroRandom());
    await t.engine.db.queueAction('POST', '/reminders/r1/confirm', {'note': 'x'});
    final end = now.add(const Duration(hours: 2));
    var cycles = 0;
    var pulls = 0;
    while (now.isBefore(end)) {
      await t.engine.db.queueAction('POST', '/reminders/r2/confirm', {'n': cycles});
      final before = busy.requests.where((r) => r.path.endsWith('/sync/pull')).length;
      expect(await t.engine.sync(), isFalse);
      if (busy.requests.where((r) => r.path.endsWith('/sync/pull')).length > before) pulls++;
      expect([for (final a in await t.engine.db.pendingActions()) a.payload['path']], ['/reminders/r1/confirm'],
          reason: 'r2 sent in the same cycle');
      cycles++;
      now = now.add(t.engine.scheduledRetry!);
    }
    expect(pulls, cycles, reason: 'the pull ran in every cycle');
    expect(await t.engine.db.rejectedEntries(), isEmpty, reason: 'never given up on 503');
    expect((await t.engine.db.pendingActions()).single.attempts, 0, reason: '503 not counted');
    t.engine.dispose();
  });

  test('calls of one resource keep their order: a deferred call defers the next calls of that resource only', () async {
    final busy = _BusyApi(status: 503, retryAfter: '5', path: '/reminders/r1/confirm');
    final t = await build(busy, null, _ZeroRandom());
    await t.engine.db.queueAction('POST', '/reminders/r1/confirm', {'a': 1});
    await t.engine.db.queueAction('POST', '/reminders/r1/snooze', {'a': 2});
    await t.engine.db.queueAction('POST', '/reminders/r2/confirm', {'a': 3});
    expect(await t.engine.sync(), isFalse);
    expect(busy.requests.where((r) => r.path.endsWith('/reminders/r1/snooze')), isEmpty);
    expect([for (final a in await t.engine.db.pendingActions()) a.payload['path']],
        ['/reminders/r1/confirm', '/reminders/r1/snooze']);
    expect(SyncEngine.actionResource('/reminders/r1/confirm'), '/reminders/r1');
    t.engine.dispose();
  });

  // Revue A5 (orchestrateur, 2026-12-08): replaces the former « given up after 8 attempts AND 24 h » rule. A server
  // failure (5xx) or a rate limit (429) is never a verdict on the farmer's action: kept, never counted, never rejected.
  for (final status in [500, 502, 504, 429]) {
    test('action answered $status for 3 days: never counted nor rejected; the other resources and the pull go on',
        () async {
      var now = DateTime.utc(2026, 11, 29, 10);
      final busy = _BusyApi(status: status, retryAfter: null, path: '/reminders/r1/confirm');
      final t = await build(busy, () => now, _ZeroRandom());
      await t.engine.db.queueAction('POST', '/reminders/r1/confirm', {'note': 'x'});
      await t.engine.db.queueAction('POST', '/reminders/r2/confirm', {'note': 'y'});
      for (var i = 0; i < 20; i++) {
        await t.engine.sync();
        now = now.add(const Duration(hours: 4));
      }
      expect(await t.engine.db.rejectedEntries(), isEmpty, reason: 'never given up');
      final left = (await t.engine.db.pendingActions()).single;
      expect(left.payload['path'], '/reminders/r1/confirm', reason: 'r2 sent');
      expect(left.attempts, 0, reason: 'never counted');
      expect(t.fake.requests.where((r) => r.path.endsWith('/sync/pull')), isNotEmpty, reason: 'the pull still ran');
      t.engine.dispose();
    });
  }

  test('revue C2: an action failing with 5xx past 8 failures AND 24 h no longer fails the cycle; still queued, listed, '
      'sent when the server answers again', () async {
    var now = DateTime.utc(2026, 11, 29, 10);
    final busy = _BusyApi(status: 500, retryAfter: null, path: '/reminders/r1/confirm');
    final t = await build(busy, () => now, _ZeroRandom());
    await t.engine.db.setKv('outbox.first_failure.7', '2026-01-01T00:00:00Z'); // obsolete key of an earlier version
    await t.engine.db.setKv('outbox.first_failures_other', 'kept'); // another key with a close name
    await t.engine.start();
    await t.engine.idle();
    expect(await t.engine.db.getKv('outbox.first_failure.7'), isNull, reason: 'obsolete keys removed at start');
    expect(await t.engine.db.getKv('outbox.first_failures_other'), 'kept');
    await t.engine.db.queueAction('POST', '/reminders/r1/confirm', {'note': 'x'});
    for (var i = 0; i < SyncEngine.stuckAfterFailures - 1; i++) {
      now = now.add(const Duration(hours: 4));
      expect(await t.engine.sync(), isFalse, reason: 'below the threshold the cycle reports the failure');
    }
    expect(t.engine.stuck, 0);
    now = now.add(const Duration(hours: 4)); // 8th failure, 32 h after the first
    expect(await t.engine.sync(), isTrue, reason: 'stuck: the cycle ends idle');
    expect(t.engine.phase, SyncPhase.idle);
    final last = t.engine.lastSyncAt;
    expect(last, isNotNull);
    expect(t.engine.stuck, 1);
    expect((await t.engine.stuckActions()).single.payload['path'], '/reminders/r1/confirm');
    final queued = (await t.engine.db.pendingActions()).single;
    expect(queued.attempts, 0, reason: 'never an attempt');
    expect(await t.engine.db.rejectedEntries(), isEmpty, reason: 'never rejected');
    now = now.add(const Duration(hours: 1));
    expect(await t.engine.sync(), isTrue);
    expect(t.engine.lastSyncAt!.isBefore(last!), isFalse, reason: 'the sync time moves on');

    busy.status = 200; // the server answers again
    expect(await t.engine.sync(), isTrue);
    expect(await t.engine.db.pendingActions(), isEmpty, reason: 'sent');
    expect(t.engine.stuck, 0);
    expect(await t.engine.stuckActions(), isEmpty);
    expect(await t.engine.db.getKv('outbox.server_failures.${queued.seq}'), isNull, reason: 'failure record cleared');
    t.engine.dispose();
  });

  test('revue C2: 503 and 429 have no threshold: they always report « retry later »', () async {
    for (final status in [503, 429]) {
      var now = DateTime.utc(2026, 11, 29, 10);
      final busy = _BusyApi(status: status, retryAfter: null, path: '/reminders/r1/confirm');
      final t = await build(busy, () => now, _ZeroRandom());
      await t.engine.db.queueAction('POST', '/reminders/r1/confirm', {'note': 'x'});
      for (var i = 0; i < 12; i++) {
        now = now.add(const Duration(hours: 4));
        expect(await t.engine.sync(), isFalse, reason: '$status cycle $i');
      }
      expect(t.engine.stuck, 0);
      t.engine.dispose();
    }
  });

  test('an action failing because the network is down is not counted', () async {
    final t = await build(_OfflineApi());
    await t.engine.db.queueAction('POST', '/reminders/r1/confirm', {'note': 'x'});
    for (var i = 0; i < 10; i++) {
      expect(await t.engine.sync(), isFalse);
    }
    expect(await t.engine.db.rejectedEntries(), isEmpty);
    expect((await t.engine.db.pendingActions()).single.attempts, 0);
    t.engine.dispose();
  });

  test('retryLaterDelay: 5 s floor, doubling, jitter at most +20 %, capped at 15 min', () {
    expect(SyncEngine.retryLaterDelay(null), const Duration(seconds: 5));
    expect(SyncEngine.retryLaterDelay(Duration.zero), const Duration(seconds: 5));
    expect(SyncEngine.retryLaterDelay(null, attempt: 3), const Duration(seconds: 20));
    expect(SyncEngine.retryLaterDelay(const Duration(seconds: 30), attempt: 2), const Duration(seconds: 30));
    expect(SyncEngine.retryLaterDelay(null, attempt: 1, jitter: 1), const Duration(seconds: 6));
    expect(SyncEngine.retryLaterDelay(const Duration(days: 2)), const Duration(minutes: 15));
    expect(SyncEngine.retryLaterDelay(null, attempt: 40, jitter: 1), const Duration(minutes: 15));
  });

  test('409 without the SYNC-BUSY rule stays an error (not « retry later »)', () async {
    final busy = _BusyApi(status: 409, retryAfter: null, rule: 'OTHER');
    final t = await build(busy);
    await t.engine.db.saveLocal('daily_logs', {'id': '00000000-0000-4000-8000-000000000008', 'mortality': 1});
    expect(await t.engine.sync(), isFalse);
    expect(t.engine.phase, SyncPhase.error);
    expect(t.engine.lastError, isNotNull);
    expect(t.engine.scheduledRetry, const Duration(seconds: 30), reason: 'ordinary failure back-off');
    t.engine.dispose();
  });

  // Review v11 m5: decided — a 503 of the API on any request of the cycle (push,
  // actions, pull, /me) stops the cycle and retries later; nothing is lost.
  for (final path in ['/sync/pull', '/me', '/reminders/r1/confirm']) {
    test('503 on $path: retry later, queued action kept, nothing lost', () async {
      final busy = _BusyApi(status: 503, retryAfter: '9', path: path);
      final t = await build(busy, null, _ZeroRandom());
      await t.engine.db.queueAction('POST', '/reminders/r1/confirm', {'note': 'x'});
      expect(await t.engine.sync(), isFalse);
      expect(t.engine.scheduledRetry, const Duration(seconds: 9));
      expect(t.engine.phase, SyncPhase.idle);
      expect(await t.engine.db.rejectedEntries(), isEmpty);
      final actions = await t.engine.db.pendingActions();
      if (path.startsWith('/reminders')) {
        expect(actions, hasLength(1), reason: 'never removed nor rejected');
        expect(await t.engine.db.getKv('sync.server_version'), isNotNull, reason: 'the pull still ran');
      } else {
        expect(actions, isEmpty, reason: 'the action passed before $path');
      }
      if (path == '/sync/pull') {
        expect(await t.engine.db.getKv('sync.server_version'), isNull, reason: 'no page applied');
      }
      t.engine.dispose();
    });
  }

  test('503 from a proxy without Retry-After (HTML body): a network failure, not « retry later »', () {
    ApiException fromBody(Object data, Map<String, List<String>> headers) => ApiException.fromDio(DioException(
          requestOptions: RequestOptions(path: '/sync/push'),
          type: DioExceptionType.badResponse,
          response: Response(
            requestOptions: RequestOptions(path: '/sync/push'),
            statusCode: 503,
            headers: Headers.fromMap(headers),
            data: data,
          ),
        ));
    final portal = fromBody('<html>503</html>', {});
    expect(portal.isNetwork, isTrue);
    expect(portal.isRetryLater, isFalse);
    final proxyWithHeader = fromBody('<html>503</html>', {'retry-after': ['9']});
    expect(proxyWithHeader.isRetryLater, isTrue);
    expect(proxyWithHeader.retryAfter, const Duration(seconds: 9));
    final api = fromBody({'error': {'code': 'SERVICE_UNAVAILABLE', 'message': 'x'}}, {});
    expect(api.isRetryLater, isTrue, reason: 'an API error body is the API');
  });

  test('network failure: growing back-off (30 s, 60 s), unlike Retry-After', () async {
    final t = await build(_OfflineApi());
    await t.engine.db.saveLocal('daily_logs', {'id': '00000000-0000-4000-8000-000000000006', 'mortality': 1});
    expect(await t.engine.sync(), isFalse);
    expect(t.engine.scheduledRetry, const Duration(seconds: 30));
    expect(await t.engine.sync(), isFalse);
    expect(t.engine.scheduledRetry, const Duration(seconds: 60));
    t.engine.dispose();
  });

  test('Retry-After: seconds; HTTP date against the Date header of the response, at least 5 s', () {
    ApiException fromHeaders(Map<String, List<String>> h) => ApiException.fromDio(DioException(
          requestOptions: RequestOptions(path: '/sync/push'),
          type: DioExceptionType.badResponse,
          response: Response(
            requestOptions: RequestOptions(path: '/sync/push'),
            statusCode: 503,
            headers: Headers.fromMap(h),
            data: {'error': {'code': 'SERVICE_UNAVAILABLE', 'message': 'x'}},
          ),
        ));
    expect(fromHeaders({'retry-after': ['12']}).retryAfter, const Duration(seconds: 12));
    // phone clock years off: irrelevant, the server Date is the reference
    final server = DateTime.utc(2020, 1, 1, 12);
    expect(
        fromHeaders({
          'retry-after': [HttpDate.format(server.add(const Duration(seconds: 30)))],
          'date': [HttpDate.format(server)],
        }).retryAfter,
        const Duration(seconds: 30));
    expect(
        fromHeaders({
          'retry-after': [HttpDate.format(server.add(const Duration(seconds: 1)))],
          'date': [HttpDate.format(server)],
        }).retryAfter,
        const Duration(seconds: 5),
        reason: 'floor for the date form');
    expect(fromHeaders({'retry-after': ['n/a']}).retryAfter, isNull);
    expect(ApiException.parseRetryAfter(HttpDate.format(DateTime.now().toUtc().add(const Duration(minutes: 2))))!.inSeconds,
        inInclusiveRange(118, 120), reason: 'no Date header: phone clock');
  });
}

/// Answers [status] on [path] (push by default) with an API error body; the
/// normal fake otherwise (queued actions answer 200).
class _BusyApi extends _FakeApi {
  _BusyApi({required this.status, required this.retryAfter, this.path = '/sync/push', this.rule = 'SYNC-BUSY'});
  int status;
  final String? retryAfter;
  String path;
  bool offline = false;
  final String rule;
  int pushes = 0;

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    if (offline) throw DioException.connectionError(requestOptions: o, reason: 'offline');
    if (o.uri.path.endsWith('/sync/push')) pushes++;
    if (status == 200 || !o.uri.path.endsWith(path)) {
      if (o.uri.path.contains('/reminders/')) {
        requests.add((method: o.method, path: o.uri.path, query: o.uri.queryParameters, body: null));
        return ResponseBody.fromString('{}', 200, headers: {Headers.contentTypeHeader: ['application/json']});
      }
      return super.fetch(o, requestStream, cancelFuture);
    }
    final bytes = <int>[];
    if (requestStream != null) {
      await for (final c in requestStream) {
        bytes.addAll(c);
      }
    }
    final raw = bytes.isEmpty ? null : (o.headers['Content-Encoding'] == 'gzip' ? gzip.decode(bytes) : bytes);
    requests.add((
      method: o.method,
      path: o.uri.path,
      query: o.uri.queryParameters,
      body: raw == null ? null : jsonDecode(utf8.decode(raw)),
    ));
    final body = status == 409
        ? {'error': {'code': 'CONFLICT', 'message': 'occupe', 'details': {'rule': rule, 'retry_after_s': 7}}}
        : {'error': {'code': 'SERVICE_UNAVAILABLE', 'message': 'base saturee'}};
    return ResponseBody.fromString(jsonEncode(body), status, headers: {
      Headers.contentTypeHeader: ['application/json'],
      if (retryAfter != null) 'retry-after': [retryAfter!],
    });
  }
}

/// Jitter off: deterministic delays.
class _ZeroRandom implements Random {
  @override
  double nextDouble() => 0;
  @override
  int nextInt(int max) => 0;
  @override
  bool nextBool() => false;
}

/// No network at all (connection refused).
class _OfflineApi extends _FakeApi {
  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async =>
      throw DioException.connectionError(requestOptions: o, reason: 'offline');
}
