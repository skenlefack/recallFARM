import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/startup/bootstrap.dart';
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

  test('a failure is rethrown untouched (the gate shows it and offers a retry)', () async {
    await expectLater(
      bootstrap(storage: _SnapshotStorage(), openDb: (_) async => throw StateError('neither key opens it')),
      throwsA(isA<StateError>()),
    );
  });

  test('a failure after the database opened is rethrown too (what was started is released)', () async {
    late LocalDb opened;
    final storage = _SnapshotStorage();
    await expectLater(
      bootstrap(storage: storage, openDb: (_) async {
        opened = await memoryLocalDb();
        await opened.close(); // the next step (session load) fails on the closed database
        return opened;
      }),
      throwsA(anything),
    );
  });
}
