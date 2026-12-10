import 'dart:async';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/startup/bootstrap.dart';
import 'package:recallfarm/core/sync/connectivity_service.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';

import '../fake_secure_storage.dart';
import '../memory_db.dart';

class _SnapshotStorage extends FakeSecureStorage {
  int reads = 0;

  @override
  Future<String?> read(
      {required String key,
      IOSOptions? iOptions,
      AndroidOptions? aOptions,
      LinuxOptions? lOptions,
      WebOptions? webOptions,
      MacOsOptions? mOptions,
      WindowsOptions? wOptions}) {
    reads++;
    return super.read(key: key);
  }

  @override
  Future<Map<String, String>> readAll(
          {IOSOptions? iOptions,
          AndroidOptions? aOptions,
          LinuxOptions? lOptions,
          WebOptions? webOptions,
          MacOsOptions? mOptions,
          WindowsOptions? wOptions}) async =>
      Map.of(data);
}

/// connectivity_plus answering after [delay] (or failing), with a change stream whose listeners are observable.
class _SlowConnectivity implements Connectivity {
  _SlowConnectivity({this.fail = false});
  static const delay = Duration(milliseconds: 20);
  final bool fail;
  final changes = StreamController<List<ConnectivityResult>>.broadcast();

  @override
  Future<List<ConnectivityResult>> checkConnectivity() async {
    await Future<void>.delayed(delay);
    if (fail) throw StateError('connectivity plugin failure');
    return [ConnectivityResult.wifi];
  }

  @override
  Stream<List<ConnectivityResult>> get onConnectivityChanged => changes.stream;
}

/// Records its release.
class _SpyConnectivityService extends ConnectivityService {
  _SpyConnectivityService(this.plugin) : super(plugin);
  final _SlowConnectivity plugin;
  int disposed = 0;
  bool startFails = false;

  @override
  Future<void> start() async {
    await super.start();
    if (startFails) throw StateError('connectivity start failed after the database opened');
  }

  @override
  void dispose() {
    disposed++;
    super.dispose();
  }
}

Future<bool> _isClosed(LocalDb db) async {
  try {
    await db.getKv('x');
    return false;
  } catch (_) {
    return true;
  }
}

Future<void> _release(AppServices s) async {
  s.sync.dispose();
  s.connectivity.dispose();
  await s.db.close();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('builds the socle from one keystore snapshot, without starting a sync', () async {
    final storage = _SnapshotStorage()..data.addAll({'rf_access_token': 'a', 'rf_refresh_token': 'r'});
    Map<String, String>? given;
    final s = await bootstrap(storage: storage, openDb: (secrets) async {
      given = secrets;
      return memoryLocalDb();
    });
    addTearDown(() => _release(s));

    expect(given, {'rf_access_token': 'a', 'rf_refresh_token': 'r'}, reason: 'the database opener gets the snapshot');
    expect(storage.reads, 0, reason: 'tokens come from the snapshot');
    expect(s.tokens.refreshToken, 'r');
    expect(s.session.deviceId, isNotEmpty, reason: 'session loaded');
    expect(await s.params.allPacks(), isNotEmpty, reason: 'bundled packs installed (signature rules unchanged)');
    expect(s.sync.phase, SyncPhase.idle, reason: 'no network before the first screen');
    expect(s.overrides, hasLength(9));
  });

  test('openDb fails at once: rethrown, connectivity awaited then released, never left subscribed (C2)', () async {
    final plugin = _SlowConnectivity();
    final conn = _SpyConnectivityService(plugin);
    await expectLater(
      bootstrap(
        storage: _SnapshotStorage(),
        connectivityService: conn,
        openDb: (_) async => throw StateError('neither key opens it'),
      ),
      throwsA(isA<StateError>().having((e) => e.message, 'message', 'neither key opens it')),
    );
    expect(conn.disposed, 1);
    await Future<void>.delayed(const Duration(milliseconds: 50)); // nothing left running would subscribe later
    expect(plugin.changes.hasListener, isFalse, reason: 'no subscription on a released service');
  });

  test('a failure after the database opened: database closed and connectivity released (C3)', () async {
    final plugin = _SlowConnectivity();
    final conn = _SpyConnectivityService(plugin)..startFails = true;
    late LocalDb opened;
    await expectLater(
      bootstrap(
        storage: _SnapshotStorage(),
        connectivityService: conn,
        openDb: (_) async => opened = await memoryLocalDb(),
      ),
      throwsA(isA<StateError>()),
    );
    expect(await _isClosed(opened), isTrue, reason: 'the database opened by the failed attempt is closed');
    expect(conn.disposed, 1);
    expect(plugin.changes.hasListener, isFalse);
  });

  test('a released ConnectivityService never subscribes when its start ends afterwards', () async {
    final plugin = _SlowConnectivity();
    final conn = ConnectivityService(plugin);
    final starting = conn.start();
    conn.dispose();
    await starting;
    expect(plugin.changes.hasListener, isFalse);
  });

  test('connectivity plugin error during start: no subscription after release either', () async {
    final plugin = _SlowConnectivity(fail: true);
    final conn = ConnectivityService(plugin);
    final starting = conn.start();
    conn.dispose();
    await starting;
    expect(plugin.changes.hasListener, isFalse);
  });

  test('success: the engine waits for startBackgroundWork (deferred until the app is shown)', () async {
    final s = await bootstrap(
        storage: _SnapshotStorage(), connectivityService: _SpyConnectivityService(_SlowConnectivity()), openDb: (_) => memoryLocalDb());
    addTearDown(() => _release(s));
    expect(s.sync.deferred, isTrue);
  });
}
