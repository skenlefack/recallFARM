import 'dart:convert';
import 'dart:typed_data';
import 'dart:ui' show AppLifecycleState;

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';
import 'package:recallfarm/features/onboarding/consents_screen.dart' show ConsentStore;

import '../widgets/harness.dart';
import 'memory_db.dart';

/// RG-SYN-01 / EF-SYN : cycle de synchro complet (push, actions rejouees, pull,
/// manifeste) sur une vraie LocalDb en memoire et une API simulee.
class _Session extends FakeSession {
  final List<Map<String, dynamic>> applied = [];
  @override
  Future<void> applyMe(Map<String, dynamic> me) async => applied.add(me);
}

class _Unauth extends _Session {
  @override
  bool get isAuthenticated => false;
}

class _Adapter implements HttpClientAdapter {
  @override
  void close({bool force = false}) {}
  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? c) async =>
      ResponseBody.fromString(jsonEncode([{'pack': 'global.g', 'version': '1.0.0'}]), 200, headers: {
        Headers.contentTypeHeader: ['application/json']
      });
}

/// FakeApi whose raw Dio answers a one-entry manifest: an empty or unreadable answer no longer replaces the
/// stored manifest (revue v11 B2) and fails the pull, so the 6 h pull of the key would run again.
class _DioApi extends FakeApi {
  _DioApi(super.handler);

  /// MS-06: queued actions are replayed with `X-RF-Replay: 1` (header tested in sync_held_test); recorded as `send`.
  @override
  Future<Map<String, dynamic>> replay(String method, String path, [Object? body]) => send(method, path, body);
  final Dio _dio = Dio()..httpClientAdapter = _Adapter();
  @override
  Dio get dio => _dio;
}

const _org = '55555555-0000-4000-8000-000000000001';
const _b1 = '33333333-3333-4333-8333-333333333333';
const _b2 = '44444444-4444-4444-8444-444444444444';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late LocalDb db;
  late FakeApi api;
  late FakeConnectivity conn;
  late _Session session;
  late FakeEntitlements ent;
  SyncEngine? built;
  var disposed = false;
  late SyncEngine engine;

  Future<void> setUpEngine(ApiHandler handler, {bool online = true, _Session? sess}) async {
    db = await memoryLocalDb();
    api = _DioApi(handler);
    conn = FakeConnectivity(isOnline: online);
    session = sess ?? _Session();
    ent = FakeEntitlements();
    disposed = false;
    built = engine = SyncEngine(
        db: db, api: api, session: session, connectivity: conn, params: ParamsRepository(db, api), entitlements: ent);
  }

  tearDown(() async {
    final e = built;
    if (e == null) return;
    await e.idle();
    if (!disposed) e.dispose();
    await db.close();
    built = null;
  });

  Map<String, dynamic> ok(String m, String p, Object? b) {
    if (p == '/sync/pull') return {'changes': [], 'server_version': 3, 'has_more': false};
    if (p == '/params/public-key') return {};
    if (p == '/me') return {'user': 'u', 'entitlements': {'plan': 'free'}};
    return {};
  }

  Future<void> addBatch(String id, String name) =>
      db.saveLocal('batches', {'id': id, 'farm_id': kFarmId, 'name': name}).then((_) {});

  test('empty cycle: pull cursor saved, /me applied, entitlements updated, onSynced called', () async {
    await setUpEngine(ok);
    var synced = 0;
    engine.onSynced = () => synced++;
    expect(await engine.sync(manual: true), isTrue);
    expect(engine.phase, SyncPhase.idle);
    expect(engine.lastSyncAt, isNotNull);
    expect(await db.getKv('sync.server_version'), '3');
    expect(await db.getKv('sync.last_at'), isNotNull);
    expect(session.applied, hasLength(1));
    expect(ent.updates.single, {'plan': 'free'});
    expect(synced, 1);
  });

  test('not authenticated: no network call, returns false', () async {
    await setUpEngine(ok, sess: _Unauth());
    expect(await engine.sync(), isFalse);
    expect(api.calls, isEmpty);
  });

  test('offline OS: phase offline, no request', () async {
    await setUpEngine(ok, online: false);
    expect(await engine.sync(), isFalse);
    expect(engine.phase, SyncPhase.offline);
    expect(api.calls, isEmpty);
  });

  test('push: applied, conflict merged under another id, rejected, and unacknowledged entries', () async {
    await setUpEngine((m, p, b) {
      if (p == '/sync/push') {
        return {
          'applied': [
            {'id': _b1, 'sync_version': 5}
          ],
          'conflicts': [
            {
              'id': _b2,
              'merged_data': {'id': 'server-b2', 'name': 'Serveur', 'sync_version': 8}
            }
          ],
          'rejected': [
            {'id': 'bad', 'error': 'invalid'}
          ],
        };
      }
      return ok(m, p, b);
    });
    await addBatch(_b1, 'A');
    await addBatch(_b2, 'B');
    await addBatch('bad', 'C');
    await addBatch('ignored', 'D');
    expect(await engine.sync(), isTrue);
    expect(engine.conflictsMerged, 1);
    expect((await db.rejectedEntries()).map((e) => e.entityId), ['bad']);
    expect(await db.get('batches', 'server-b2'), isNotNull, reason: 'merged row replaces the local one');
    expect(await db.get('batches', _b2), isNull);
    final push = api.calls.firstWhere((c) => c.$2 == '/sync/push').$3! as Map;
    expect(push['device_id'], 'dev');
    expect((push['changes'] as List).first['entity'], 'batches');
    final pending = await db.pendingChanges();
    expect(pending.map((e) => e.entityId), ['ignored']);
    // BOGUE CONNU (docs/plan/requests.md, 2026-11-29, sync_engine `_push`) : `attempts` est incremente
    // a chaque passe de la boucle de push, il devrait valoir 1 (une tentative par cycle). Ce test
    // documente le comportement actuel ; a mettre a 1 avec le correctif.
    expect(pending.single.attempts, 2, reason: 'BOGUE CONNU requests.md 2026-11-29 (sync_engine _push) : devrait valoir 1');
  });

  test('push: conflict with the same id acknowledges with the server version', () async {
    await setUpEngine((m, p, b) {
      if (p == '/sync/push') {
        return {
          'conflicts': [
            {
              'id': _b1,
              'server_data': {'id': _b1, 'name': 'Serveur', 'sync_version': 4}
            }
          ]
        };
      }
      return ok(m, p, b);
    });
    await addBatch(_b1, 'Local');
    expect(await engine.sync(), isTrue);
    expect(await db.pendingCount(), 0);
    final row = (await db.get('batches', _b1))!;
    expect(row['name'], 'Serveur', reason: 'the server version replaces the local one');
    expect(row['sync_version'], 4);
  });

  test('network failure while pushing: offline phase, no error text, batch size kept', () async {
    await setUpEngine((m, p, b) => throw offlineError());
    await addBatch(_b1, 'A');
    expect(await engine.sync(), isFalse);
    expect(engine.phase, SyncPhase.offline);
    expect(engine.lastError, isNull);
    expect(engine.pending, 1);
    expect(engine.pushBatchSize, 200);
  });

  test('timeout while pushing halves the batch size; server error sets the error phase', () async {
    await setUpEngine((m, p, b) => throw ApiException(code: 'NETWORK', message: 't', isTimeout: true));
    await addBatch(_b1, 'A');
    expect(await engine.sync(), isFalse);
    expect(engine.pushBatchSize, 100);

    api.handler = (m, p, b) => throw ApiException(code: 'BOOM', message: 'x', status: 500);
    expect(await engine.sync(), isFalse);
    expect(engine.phase, SyncPhase.error);
    expect(engine.lastError, 'BOOM: x');
  });

  test('unexpected exception: error phase with the message', () async {
    await setUpEngine((m, p, b) => throw StateError('kaput'));
    expect(await engine.sync(), isFalse);
    expect(engine.phase, SyncPhase.error);
    expect(engine.lastError, contains('kaput'));
  });

  test('queued actions: replayed, 404 dropped, 422 rejected; a 500 stops the cycle and keeps the action', () async {
    await setUpEngine((m, p, b) {
      if (p == '/gone') throw ApiException(code: 'NOT_FOUND', message: 'n', status: 404);
      if (p == '/invalid') throw ApiException(code: 'VALIDATION', message: 'v', status: 422);
      if (p == '/down') throw ApiException(code: 'X', message: 'x', status: 500);
      return ok(m, p, b);
    });
    await db.queueAction('POST', '/reminders/ok/confirm', {'a': 1});
    await db.queueAction('POST', '/gone');
    await db.queueAction('POST', '/invalid');
    expect(await engine.sync(), isTrue);
    expect(api.count('POST', '/reminders/ok/confirm'), 1);
    expect(await db.pendingCount(), 0);
    expect((await db.rejectedEntries()).single.lastError, contains('VALIDATION'));

    await db.queueAction('POST', '/down');
    expect(await engine.sync(), isFalse);
    expect(await db.pendingCount(), 1, reason: 'kept for the next cycle');
  });

  test('pull: money normalised, alerts reported, unknown/invalid entries skipped, paging, deletions', () async {
    var page = 0;
    await setUpEngine((m, p, b) {
      if (p == '/sync/pull') {
        page++;
        if (page == 1) {
          return {
            'server_version': '10',
            'has_more': true,
            'changes': [
              {
                'entity': 'sales',
                'id': 's1',
                'sync_version': 9,
                'data': {'farm_id': kFarmId, 'amount_minor': 5000, 'unit_price_minor': 250, 'currency': 'XAF'}
              },
              {'entity': 'alerts', 'id': 'a1', 'sync_version': 10, 'data': {'farm_id': kFarmId, 'severity': 'critical'}},
              {'entity': 'unknown', 'id': 'x', 'data': <String, dynamic>{}},
              {'entity': 'batches', 'data': <String, dynamic>{}},
              'garbage',
            ]
          };
        }
        return {
          'server_version': 12,
          'has_more': false,
          'changes': [
            {'entity': 'alerts', 'id': 'a2', 'op': 'delete', 'data': {'farm_id': kFarmId}}
          ]
        };
      }
      return ok(m, p, b);
    });
    final alerts = <Map<String, dynamic>>[];
    engine.onAlertPulled = alerts.add;
    expect(await engine.sync(), isTrue);
    final sale = (await db.get('sales', 's1'))!;
    expect((sale['amount'] as Map)['amount_minor'], 5000);
    expect((sale['unit_price'] as Map)['currency'], 'XAF');
    expect(alerts.map((a) => a['id']), ['a1']);
    expect(await db.getKv('sync.server_version'), '12');
    expect(page, 2);
    final deleted = await db.get('alerts', 'a2');
    expect(deleted == null || deleted['deleted_at'] != null, isTrue, reason: 'deleted on the server');
    expect((await db.list('alerts')).map((a) => a['id']), ['a1'], reason: 'a2 is not listed any more');
    expect(await db.list('batches'), isEmpty, reason: 'entry without id skipped');
    expect(alerts.map((a) => a['id']), isNot(contains('a2')));
  });

  test('consent replayed with another content (409): rejected once and visible, never looped', () async {
    await setUpEngine((m, p, b) {
      if (p == '/me/consents') {
        throw ApiException(code: 'CONFLICT', message: 'Identifiant de consentement deja utilise pour un autre contenu', status: 409);
      }
      return ok(m, p, b);
    });
    await ConsentStore(db).record({'partage_organisation@$_org': true});
    expect(await db.pendingActions(), hasLength(1));
    await engine.sync();
    await engine.sync();
    expect(api.count('POST', '/me/consents'), 1, reason: 'one attempt, then no replay: no loop');
    expect(await db.pendingActions(), isEmpty);
    final rejected = await db.rejectedEntries();
    expect(rejected, hasLength(1), reason: 'not recorded by the server: visible in Settings, never lost in silence');
    expect(rejected.single.lastError, startsWith('CONFLICT: '));
  });

  test('push rejection of an API error object is stored as CODE: message (RG-CON-01 recognisable), a string stays', () async {
    const farmId = '66666666-0000-4000-8000-000000000001';
    await setUpEngine((m, p, b) {
      if (p == '/sync/push') {
        return {
          'applied': [],
          'conflicts': [],
          'rejected': [
            {'id': farmId, 'error': {'code': 'RG-CON-01', 'message': 'Le consentement de partage avec cette organisation est requis avant le rattachement'}},
            {'id': 'bad', 'error': 'invalid'},
          ],
        };
      }
      return ok(m, p, b);
    });
    await db.saveLocal('farms', {'id': farmId, 'name': 'F', 'organisation_id': _org});
    await addBatch('bad', 'C');
    await engine.sync();
    final byEntity = {for (final e in await db.rejectedEntries()) e.entity: e.lastError};
    expect(byEntity['farms'], startsWith('RG-CON-01: Le consentement'));
    expect(byEntity['batches'], 'invalid');
  });

  test('manifest: public key fetched once, not refetched within 6 h unless manual', () async {
    await setUpEngine(ok);
    ent.key = [1, 2, 3];
    await engine.sync();
    expect(api.count('GET', '/params/public-key'), 1);
    expect(await db.getKv('sync.last_manifest_at'), isNotNull);
    await engine.sync();
    expect(api.count('GET', '/params/public-key'), 1, reason: 'cached for six hours');
    await engine.sync(manual: true);
    expect(api.count('GET', '/params/public-key'), 2);
    expect(api.count('GET', '/me'), 2);
  });

  test('start: loads state and syncs; connectivity regain re-syncs; losing the network flips the phase', () async {
    await setUpEngine(ok);
    await db.setKv('sync.last_at', '2026-11-10T08:00:00.000Z');
    await engine.start();
    expect(engine.lastSyncAt, DateTime.parse('2026-11-10T08:00:00.000Z'), reason: 'loaded from the kv before the first sync ends');
    await engine.idle();
    expect(engine.lastSyncAt!.isAfter(DateTime.parse('2026-11-10T08:00:00.000Z')), isTrue);
    expect(api.count('GET', '/sync/pull'), 1);
    conn.set(false);
    expect(engine.phase, SyncPhase.offline);
    conn.set(true);
    await engine.idle();
    expect(api.count('GET', '/sync/pull'), 2);
  });

  test('start(syncNow: false): resume, network regain and timer stay inert until startDeferred (cold start)', () async {
    await setUpEngine(ok, online: false);
    await engine.start(syncNow: false);
    expect(engine.deferred, isTrue);
    await engine.idle();
    expect(api.count('GET', '/sync/pull'), 0, reason: 'no sync at start');
    engine.didChangeAppLifecycleState(AppLifecycleState.resumed);
    conn.set(true); // network comes back while the loading screen is shown
    await engine.idle();
    expect(api.count('GET', '/sync/pull'), 0, reason: 'neither resume nor network regain syncs before the app is shown');
    conn.set(false);
    expect(engine.phase, SyncPhase.offline, reason: 'the offline phase is still tracked');
    conn.set(true);

    engine.startDeferred();
    expect(engine.deferred, isFalse);
    await engine.idle();
    expect(api.count('GET', '/sync/pull'), 1, reason: 'the first cycle runs once the app is shown');
    conn.set(false);
    conn.set(true);
    await engine.idle();
    expect(api.count('GET', '/sync/pull'), 2, reason: 'then network regain syncs again as usual');
  });

  test('disposed engine: sync is a no-op', () async {
    await setUpEngine(ok);
    engine.dispose();
    disposed = true;
    expect(await engine.sync(), isFalse);
    expect(api.calls, isEmpty);
  });

  test('lifecycle: resumed syncs again, paused stops the timer', () async {
    await setUpEngine(ok);
    engine.didChangeAppLifecycleState(AppLifecycleState.resumed);
    await engine.idle();
    expect(api.count('GET', '/sync/pull'), 1);
    engine.didChangeAppLifecycleState(AppLifecycleState.paused);
    await engine.idle();
    expect(api.count('GET', '/sync/pull'), 1, reason: 'pausing triggers no sync');
    engine.didChangeAppLifecycleState(AppLifecycleState.resumed);
    await engine.idle();
    expect(api.count('GET', '/sync/pull'), 2, reason: 'resuming syncs again');
  });

  group('shouldShrinkBatch', () {
    test('timeout and 413 shrink, plain offline does not', () {
      expect(shouldShrinkBatch(ApiException(code: 'NETWORK', message: '', isTimeout: true)), isTrue);
      expect(shouldShrinkBatch(ApiException(code: 'P', message: '', status: 413)), isTrue);
      expect(shouldShrinkBatch(offlineError()), isFalse);
    });
  });
}
