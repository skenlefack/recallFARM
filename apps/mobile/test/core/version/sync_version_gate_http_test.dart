import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';
import 'package:recallfarm/core/version/version_gate.dart';

import '../../widgets/harness.dart';
import '../fake_secure_storage.dart';
import '../memory_db.dart';

const _b1 = '33333333-3333-4333-8333-333333333333';

/// HTTP server faked at the dio adapter: the real ApiClient (interceptors,
/// refresh, error typing) runs between it and the sync engine.
class _Server implements HttpClientAdapter {
  _Server(this.route);
  (int, Object?) Function(RequestOptions o) route;
  final List<RequestOptions> seen = [];

  List<String> get paths => [for (final o in seen) '${o.method} ${o.path}'];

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

Map<String, dynamic> _upgrade() => {
      'error': {
        'code': 'BUSINESS_RULE',
        'message': 'Version trop ancienne',
        'details': {'rule': VersionGate.rule, 'min_version': '0.3.0', 'platform': 'android'},
      }
    };

const Map<String, dynamic> _unauthenticated = {
  'error': {'code': 'UNAUTHENTICATED', 'message': 'expired'}
};

/// MS-05 with the real ApiClient: a 426 answered anywhere (manifest, refresh after a
/// 401) suspends the sync as « update the app », never as an error with back-off.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late LocalDb db;
  late _Server server;
  late VersionGate gate;
  late SyncEngine engine;
  late int expired;

  Future<void> setUpEngine((int, Object?) Function(RequestOptions o) route) async {
    db = await memoryLocalDb();
    final tokens = TokenStore(FakeSecureStorage());
    await tokens.save(access: 'a', refresh: 'r');
    gate = VersionGate(currentVersion: '0.2.0');
    await gate.load(db);
    expired = 0;
    final api = ApiClient(
        tokens: tokens, baseUrl: 'https://api.test/v1', versionGate: gate, onSessionExpired: () => expired++);
    server = _Server(route);
    api.dio.httpClientAdapter = server;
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

  Future<void> addBatch() => db.saveLocal('batches', {'id': _b1, 'farm_id': kFarmId, 'name': 'A'});

  test('426 to the manifest pulled before the push: the interceptor closes the gate, no push body is sent',
      () async {
    await setUpEngine((o) => o.path == '/params/manifest' ? (426, _upgrade()) : (200, {'public_key': null}));
    await addBatch();
    expect(await engine.sync(manual: true), isFalse);
    expect(engine.phase, SyncPhase.upgradeRequired);
    expect(gate.required, isTrue);
    expect(gate.minVersion, '0.3.0');
    expect(server.paths, ['GET /params/public-key', 'GET /params/manifest']);
    expect(server.paths.where((p) => p.contains('/sync/push')), isEmpty);
    final pending = await db.pendingChanges();
    expect(pending.single.attempts, 0);
    expect(engine.scheduledRetry, isNull);
  });

  test('gate closed, probe GET /me answered 401 then /auth/refresh 426: upgradeRequired, no back-off, session kept',
      () async {
    await setUpEngine((o) => o.path == '/auth/refresh' ? (426, _upgrade()) : (401, _unauthenticated));
    await gate.require(minVersion: '0.3.0');
    await addBatch();
    expect(await engine.sync(), isFalse);
    expect(engine.phase, SyncPhase.upgradeRequired);
    expect(engine.lastError, isNull);
    expect(engine.scheduledRetry, isNull, reason: 'no back-off: the periodic timer probes');
    expect(expired, 0);
    expect(server.paths, ['GET /me', 'POST /auth/refresh']);
    expect((await db.pendingChanges()).single.attempts, 0);
  });

  test('gate open, push answered 401 then /auth/refresh 426: upgradeRequired, change kept with no attempt', () async {
    await setUpEngine((o) {
      if (o.path == '/auth/refresh') return (426, _upgrade());
      if (o.path == '/sync/push') return (401, _unauthenticated);
      if (o.path == '/params/manifest') return (200, {'data': []});
      return (200, {'public_key': null});
    });
    await addBatch();
    expect(await engine.sync(manual: true), isFalse);
    expect(engine.phase, SyncPhase.upgradeRequired);
    expect(gate.required, isTrue);
    expect(engine.scheduledRetry, isNull);
    expect(expired, 0);
    final pending = await db.pendingChanges();
    expect(pending.single.attempts, 0);
    expect(await db.rejectedEntries(), isEmpty);
  });
}
