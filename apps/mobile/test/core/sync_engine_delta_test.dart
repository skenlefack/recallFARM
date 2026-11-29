import 'dart:convert';
import 'dart:io' show HttpDate, gzip;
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

  Future<({SyncEngine engine, _FakeApi fake, AppSession session})> build([_FakeApi? adapter]) async {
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

  for (final (status, header) in [(409, '7'), (503, '7')]) {
    test('$status on push: same batch later, after Retry-After, never rejected nor counted as a failure', () async {
      final busy = _BusyApi(status, header);
      final t = await build(busy);
      await t.engine.db.saveLocal('daily_logs', {'id': '00000000-0000-4000-8000-000000000005', 'mortality': 1});
      final size = t.engine.pushBatchSize;
      for (var i = 0; i < 3; i++) {
        expect(await t.engine.sync(), isFalse);
        expect(t.engine.scheduledRetry, const Duration(seconds: 7), reason: 'Retry-After, not the growing back-off');
      }
      expect(t.engine.phase, isNot(SyncPhase.error));
      expect(t.engine.lastError, isNull);
      expect(t.engine.pushBatchSize, size, reason: 'batch not shrunk');
      final left = await t.engine.db.pendingChanges();
      expect(left.single.status, 'pending', reason: 'never markRejected');
      expect(left.single.attempts, 0);
      expect(busy.pushes, 3);
      t.engine.dispose();
    });
  }

  test('Retry-After missing or absurd: bounded wait (5 s default, at most 15 min)', () {
    expect(SyncEngine.retryLaterDelay(null), const Duration(seconds: 5));
    expect(SyncEngine.retryLaterDelay(const Duration(seconds: 0)), const Duration(seconds: 1));
    expect(SyncEngine.retryLaterDelay(const Duration(days: 2)), const Duration(minutes: 15));
  });

  test('503 from a proxy (HTML body, no API error shape): still « retry later », Retry-After read', () {
    final e = ApiException.fromDio(DioException(
      requestOptions: RequestOptions(path: '/sync/push'),
      type: DioExceptionType.badResponse,
      response: Response(
        requestOptions: RequestOptions(path: '/sync/push'),
        statusCode: 503,
        headers: Headers.fromMap({'retry-after': ['9']}),
        data: '<html>503 Service Temporarily Unavailable</html>',
      ),
    ));
    expect(e.isRetryLater, isTrue);
    expect(e.retryAfter, const Duration(seconds: 9));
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

  test('ApiException reads Retry-After (seconds or HTTP date)', () {
    ApiException fromHeaders(String value) => ApiException.fromDio(DioException(
          requestOptions: RequestOptions(path: '/sync/push'),
          type: DioExceptionType.badResponse,
          response: Response(
            requestOptions: RequestOptions(path: '/sync/push'),
            statusCode: 503,
            headers: Headers.fromMap({'retry-after': [value]}),
            data: {'error': {'code': 'SERVICE_UNAVAILABLE', 'message': 'x'}},
          ),
        ));
    expect(fromHeaders('12').retryAfter, const Duration(seconds: 12));
    final date = fromHeaders(HttpDate.format(DateTime.now().toUtc().add(const Duration(seconds: 30)))).retryAfter!;
    expect(date.inSeconds, inInclusiveRange(28, 30));
    expect(fromHeaders('n/a').retryAfter, isNull);
    expect(fromHeaders('12').isRetryLater, isTrue);
  });
}

/// Requests 2026-11-13 (api) : 409 SYNC-BUSY and 503 on /sync/push mean « try again later
/// with the same batch » : no markRejected, no smaller batch, no failure count, Retry-After honoured.
class _BusyApi extends _FakeApi {
  _BusyApi(this.status, this.retryAfter);
  final int status;
  final String? retryAfter;
  int pushes = 0;

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    if (!o.uri.path.endsWith('/sync/push')) return super.fetch(o, requestStream, cancelFuture);
    pushes++;
    final body = status == 409
        ? {'error': {'code': 'CONFLICT', 'message': 'occupe', 'details': {'rule': 'SYNC-BUSY', 'retry_after_s': 7}}}
        : {'error': {'code': 'SERVICE_UNAVAILABLE', 'message': 'base saturee'}};
    return ResponseBody.fromString(jsonEncode(body), status, headers: {
      Headers.contentTypeHeader: ['application/json'],
      if (retryAfter != null) 'retry-after': [retryAfter!],
    });
  }
}

/// No network at all (connection refused).
class _OfflineApi extends _FakeApi {
  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async =>
      throw DioException.connectionError(requestOptions: o, reason: 'offline');
}
