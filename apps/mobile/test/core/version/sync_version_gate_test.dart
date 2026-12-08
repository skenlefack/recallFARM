import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';
import 'package:recallfarm/core/version/version_gate.dart';

import '../../widgets/harness.dart';
import '../memory_db.dart';

const _b1 = '33333333-3333-4333-8333-333333333333';

/// MS-06: queued actions are replayed through [ApiClient.replay] (`X-RF-Replay: 1`); recorded as `send` here.
class _ReplayApi extends FakeApi {
  _ReplayApi(super.handler);
  @override
  Future<Map<String, dynamic>> replay(String method, String path, [Object? body]) => send(method, path, body);
}

ApiException _upgrade() => ApiException(
      code: 'BUSINESS_RULE',
      message: 'Version trop ancienne',
      status: 426,
      details: const {'rule': 'APP-VERSION-UNSUPPORTED', 'min_version': '0.3.0'},
    );

/// MS-05 : quand le serveur exige une mise a jour, la synchro s'arrete sans jamais
/// rejeter, abandonner ni compter de tentative sur la file locale (hors ligne d'abord).
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late LocalDb db;
  late FakeApi api;
  late VersionGate gate;
  late SyncEngine engine;

  Future<void> setUpEngine(ApiHandler handler) async {
    db = await memoryLocalDb();
    api = _ReplayApi(handler);
    gate = VersionGate(currentVersion: '0.2.0');
    await gate.load(db);
    engine = SyncEngine(
      db: db,
      api: api,
      session: FakeSession(),
      connectivity: FakeConnectivity(isOnline: true),
      params: ParamsRepository(db, api),
      entitlements: FakeEntitlements(),
      versionGate: gate,
    );
  }

  tearDown(() async {
    await engine.idle();
    engine.dispose();
    await db.close();
  });

  Map<String, dynamic> ok(String m, String p, Object? b) {
    if (p == '/sync/pull') return {'changes': [], 'server_version': 3, 'has_more': false};
    if (p == '/sync/push') {
      final changes = (b as Map)['changes'] as List;
      return {
        'applied': [for (final c in changes) {'id': (c as Map)['id'], 'sync_version': 1}]
      };
    }
    if (p == '/me') return {'user': 'u'};
    return {};
  }

  Future<void> addBatch() => db.saveLocal('batches', {'id': _b1, 'farm_id': kFarmId, 'name': 'A'});

  test('push answered 426: changes kept with no attempt, phase upgradeRequired, gate closed, no fast retry', () async {
    await setUpEngine((m, p, b) => p == '/sync/push' ? throw _upgrade() : ok(m, p, b));
    await addBatch();
    expect(await engine.sync(manual: true), isFalse);
    expect(engine.phase, SyncPhase.upgradeRequired);
    expect(engine.lastError, isNull, reason: 'shown from i18n keys, not as an error');
    expect(gate.required, isTrue);
    expect(gate.minVersion, '0.3.0');
    final pending = await db.pendingChanges();
    expect(pending, hasLength(1));
    expect(pending.single.attempts, 0);
    expect(await db.rejectedEntries(), isEmpty);
    expect(engine.scheduledRetry, isNull, reason: 'the periodic timer probes; no back-off storm in 2G');
    expect(engine.pending, 1);
  });

  test('queued action answered 426: kept, never rejected nor counted; the pull is not run', () async {
    await setUpEngine((m, p, b) => p == '/reminders/r1/confirm' ? throw _upgrade() : ok(m, p, b));
    await db.queueAction('POST', '/reminders/r1/confirm', {'done_on': '2026-12-05'});
    expect(await engine.sync(manual: true), isFalse);
    expect(engine.phase, SyncPhase.upgradeRequired);
    final actions = await db.pendingActions();
    expect(actions, hasLength(1));
    expect(actions.single.attempts, 0);
    expect(await db.rejectedEntries(), isEmpty);
    expect(api.count('GET', '/sync/pull'), 0);
  });

  test('426 to the manifest pulled before the push (gate closed by the client): no push body is sent', () async {
    await setUpEngine((m, p, b) async {
      if (p == '/params/public-key') {
        await gate.require(minVersion: '0.3.0'); // what ApiClient's interceptor does on the 426
        throw _upgrade();
      }
      return ok(m, p, b);
    });
    await addBatch();
    expect(await engine.sync(manual: true), isFalse);
    expect(engine.phase, SyncPhase.upgradeRequired);
    expect(api.count('POST', '/sync/push'), 0);
    expect(gate.minVersion, '0.3.0', reason: 'the minimum already known is kept');
    expect((await db.pendingChanges()).single.attempts, 0);
  });

  test('pull answered 426 (empty queue): phase upgradeRequired', () async {
    await setUpEngine((m, p, b) => p == '/sync/pull' ? throw _upgrade() : ok(m, p, b));
    expect(await engine.sync(), isFalse);
    expect(engine.phase, SyncPhase.upgradeRequired);
    expect(gate.required, isTrue);
  });

  test('gate closed: one small probe (GET /me) and nothing else while the server still refuses', () async {
    await setUpEngine((m, p, b) => p == '/me' ? throw _upgrade() : ok(m, p, b));
    await gate.require(minVersion: '0.3.0');
    await addBatch();
    await db.queueAction('POST', '/reminders/r1/confirm');
    expect(await engine.sync(manual: true), isFalse);
    expect(api.calls.map((c) => '${c.$1} ${c.$2}'), ['GET /me']);
    expect(engine.phase, SyncPhase.upgradeRequired);
    expect(await db.pendingChanges(), hasLength(1));
    expect((await db.pendingActions()).single.attempts, 0);
  });

  test('gate closed then accepted again (server minimum lowered): gate opened, the whole queue leaves', () async {
    await setUpEngine(ok);
    await gate.require(minVersion: '0.3.0');
    await addBatch();
    expect(await engine.sync(manual: true), isTrue);
    expect(gate.required, isFalse);
    expect(engine.phase, SyncPhase.idle);
    expect(api.calls.first.$2, '/me');
    expect(api.count('POST', '/sync/push'), 1);
    expect(await db.pendingChanges(), isEmpty);
  });

  test('a network failure during the probe is offline, the gate stays closed', () async {
    await setUpEngine((m, p, b) => throw offlineError());
    await gate.require();
    expect(await engine.sync(), isFalse);
    expect(engine.phase, SyncPhase.offline);
    expect(gate.required, isTrue);
  });

  test('start() reads the requirement stored by a previous run', () async {
    await setUpEngine((m, p, b) => throw _upgrade());
    await db.setKvJson(VersionGate.kvKey, {'app_version': '0.2.0', 'min_version': '0.3.0'});
    final fresh = VersionGate(currentVersion: '0.2.0');
    engine.dispose();
    engine = SyncEngine(
      db: db,
      api: api,
      session: FakeSession(),
      connectivity: FakeConnectivity(isOnline: true),
      params: ParamsRepository(db, api),
      entitlements: FakeEntitlements(),
      versionGate: fresh,
    );
    await engine.start();
    await engine.idle();
    expect(fresh.required, isTrue);
    expect(api.calls.map((c) => c.$2), ['/me']);
  });

  test('gate closed during the cycle by a concurrent call, push answered 500: upgradeRequired, no back-off',
      () async {
    await setUpEngine((m, p, b) async {
      if (p == '/sync/push') {
        await gate.require(minVersion: '0.3.0'); // a 426 seen by the client on a concurrent call (alert ack)
        throw ApiException(code: 'SERVER_ERROR', message: 'boom', status: 500);
      }
      return ok(m, p, b);
    });
    await addBatch();
    expect(await engine.sync(manual: true), isFalse);
    expect(engine.phase, SyncPhase.upgradeRequired);
    expect(engine.lastError, isNull);
    expect(engine.scheduledRetry, isNull);
    expect((await db.pendingChanges()).single.attempts, 0);
  });

  test('probe accepted (gate reopened), then a concurrent call closes it again and the push gets 500: upgradeRequired',
      () async {
    await setUpEngine((m, p, b) async {
      if (p == '/sync/push') {
        await gate.require(minVersion: '0.4.0'); // a 426 seen by the client on a concurrent call
        throw ApiException(code: 'SERVER_ERROR', message: 'boom', status: 500);
      }
      return ok(m, p, b);
    });
    await gate.require(minVersion: '0.3.0'); // closed when the cycle begins
    await addBatch();
    expect(await engine.sync(), isFalse);
    expect(api.calls.first.$2, '/me', reason: 'probe accepted first');
    expect(engine.phase, SyncPhase.upgradeRequired);
    expect(engine.scheduledRetry, isNull);
    expect((await db.pendingChanges()).single.attempts, 0);
  });

  test('gate closed before the cycle, probe answered 500 (minimum maybe lowered): a real error, retried soon',
      () async {
    await setUpEngine((m, p, b) =>
        p == '/me' ? throw ApiException(code: 'SERVER_ERROR', message: 'boom', status: 500) : ok(m, p, b));
    await gate.require(minVersion: '0.3.0');
    expect(await engine.sync(), isFalse);
    expect(engine.phase, SyncPhase.error, reason: 'the true cause must stay visible');
    expect(engine.lastError, contains('SERVER_ERROR'));
    expect(engine.scheduledRetry, isNotNull);
    expect(gate.required, isTrue, reason: 'the pill keeps saying « update needed » from the gate');
  });

  test('gate closed before the cycle, probe answered 403 (account suspended): error, not hidden', () async {
    await setUpEngine((m, p, b) =>
        p == '/me' ? throw ApiException(code: 'FORBIDDEN', message: 'suspendu', status: 403) : ok(m, p, b));
    await gate.require(minVersion: '0.3.0');
    expect(await engine.sync(), isFalse);
    expect(engine.phase, SyncPhase.error);
    expect(engine.lastError, 'FORBIDDEN: suspendu');
    expect(gate.required, isTrue);
  });

  test('push answering the version rule in rejected[]: change neither rejected nor counted, gate closed', () async {
    await setUpEngine((m, p, b) {
      if (p == '/sync/push') {
        return {
          'applied': [],
          'rejected': [
            {
              'id': _b1,
              'error': {
                'code': 'BUSINESS_RULE',
                'message': 'Version trop ancienne',
                'details': {'rule': VersionGate.rule, 'min_version': '0.4.0'},
              }
            }
          ],
        };
      }
      return ok(m, p, b);
    });
    await addBatch();
    expect(await engine.sync(manual: true), isFalse);
    expect(engine.phase, SyncPhase.upgradeRequired);
    expect(gate.required, isTrue);
    expect(gate.minVersion, '0.4.0');
    final pending = await db.pendingChanges();
    expect(pending, hasLength(1));
    expect(pending.single.attempts, 0);
    expect(await db.rejectedEntries(), isEmpty);
    expect(api.count('GET', '/sync/pull'), 0);
  });

  test('network lost while the version is refused: the phase stays upgradeRequired', () async {
    db = await memoryLocalDb();
    api = _ReplayApi((m, p, b) => throw _upgrade());
    gate = VersionGate(currentVersion: '0.2.0');
    await gate.load(db);
    final connectivity = FakeConnectivity(isOnline: true);
    engine = SyncEngine(
      db: db,
      api: api,
      session: FakeSession(),
      connectivity: connectivity,
      params: ParamsRepository(db, api),
      entitlements: FakeEntitlements(),
      versionGate: gate,
    );
    await engine.start();
    await engine.idle();
    expect(engine.phase, SyncPhase.upgradeRequired);
    connectivity.set(false);
    expect(engine.phase, SyncPhase.upgradeRequired, reason: 'the update is still needed offline');
    expect(await engine.sync(), isFalse);
    expect(engine.phase, SyncPhase.upgradeRequired);
  });

  test('probe accepted: its GET /me answer is applied, not fetched a second time in the cycle', () async {
    final session = FakeSession();
    await setUpEngine(ok);
    engine.dispose();
    engine = SyncEngine(
      db: db,
      api: api,
      session: session,
      connectivity: FakeConnectivity(isOnline: true),
      params: ParamsRepository(db, api),
      entitlements: FakeEntitlements(),
      versionGate: gate,
    );
    await gate.require(minVersion: '0.3.0');
    expect(await engine.sync(), isTrue);
    expect(session.appliedMe, [
      {'user': 'u'}
    ]);
    expect(api.count('GET', '/me'), 1);
  });
}
