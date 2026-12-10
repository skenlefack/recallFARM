import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/startup/secure_snapshot.dart';
import 'package:recallfarm/core/startup/startup_gate.dart';

import '../fake_secure_storage.dart';

class _CountingStorage extends FakeSecureStorage {
  int reads = 0;
  int readAlls = 0;
  bool failReadAll = false;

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
      WindowsOptions? wOptions}) async {
    readAlls++;
    if (failReadAll) throw PlatformException(code: 'Exception encountered', message: 'readAll');
    return Map.of(data);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('readSecureSnapshot', () {
    test('one keystore round trip returns every secret', () async {
      final s = _CountingStorage()..data.addAll({'rf_refresh_token': 'r', 'rf_access_token': 'a', 'db': 'k'});
      final snap = await readSecureSnapshot(s);
      expect(snap, {'rf_refresh_token': 'r', 'rf_access_token': 'a', 'db': 'k'});
      expect(s.readAlls, 1);
      expect(s.reads, 0);
    });

    test('a failing snapshot gives null: callers fall back to individual reads', () async {
      final s = _CountingStorage()..failReadAll = true;
      expect(await readSecureSnapshot(s), isNull);
    });
  });

  group('TokenStore.preload', () {
    test('takes the tokens from the snapshot, load() then reads nothing', () async {
      final s = _CountingStorage();
      final tokens = TokenStore(s)..preload({'rf_access_token': 'a', 'rf_refresh_token': 'r'});
      await tokens.load();
      expect(tokens.accessToken, 'a');
      expect(tokens.refreshToken, 'r');
      expect(tokens.hasSession, isTrue);
      expect(s.reads, 0);
    });

    test('absent tokens: no session', () async {
      final tokens = TokenStore(_CountingStorage())..preload(const {});
      expect(tokens.hasSession, isFalse);
    });

    test('never overrides tokens already loaded', () async {
      final s = _CountingStorage()..data['rf_refresh_token'] = 'stored';
      final tokens = TokenStore(s);
      await tokens.load();
      tokens.preload({'rf_refresh_token': 'other'});
      expect(tokens.refreshToken, 'stored');
    });
  });

  test('the native splash mark is drawn at kSplashMarkSize (no jump to the Flutter loader)', () {
    final xml = File('android/app/src/main/res/drawable/splash_mark.xml').readAsStringSync();
    expect(xml, contains('android:viewportWidth="288"'));
    expect(xml, contains('android:width="288dp"'));
    // Outer ring of the 30-unit logo (r = 13.5) scaled to kSplashMarkSize, centred on the 288 dp canvas.
    const r = 13.5 * kSplashMarkSize / 30;
    expect(xml, contains('M${(144 - r).toStringAsFixed(3)},144.000a${r.toStringAsFixed(3)}'));
    for (final f in [
      'android/app/src/main/res/drawable-v21/launch_background.xml',
      'android/app/src/main/res/values-v31/styles.xml',
      'android/app/src/main/res/values-night-v31/styles.xml',
    ]) {
      expect(File(f).readAsStringSync(), contains('@drawable/splash_mark'), reason: f);
    }
  });
}
