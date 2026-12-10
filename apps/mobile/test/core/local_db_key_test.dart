import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/db/local_db.dart';

import 'fake_secure_storage.dart';

/// Keystore that counts direct reads and writes (the snapshot path must not read again, a lost key must never be
/// replaced).
class _Keystore extends FakeSecureStorage {
  int reads = 0;
  int writes = 0;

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
  Future<void> write(
      {required String key,
      required String? value,
      IOSOptions? iOptions,
      AndroidOptions? aOptions,
      LinuxOptions? lOptions,
      WebOptions? webOptions,
      MacOsOptions? mOptions,
      WindowsOptions? wOptions}) {
    writes++;
    return super.write(key: key, value: value);
  }
}

const _keyName = 'rf_db_key_v1';
const _stored = 'c3RvcmVkLWtleS0zMi1ieXRlcy1sb25nLXh4eHh4eHg=';

void main() {
  group('LocalDb.readSecret (startup snapshot, else the keystore)', () {
    test('key in the snapshot: no keystore read', () async {
      final k = _Keystore();
      expect(await LocalDb.readSecret(k, {_keyName: 'snap'}, _keyName), 'snap');
      expect(k.reads, 0);
    });

    test('empty snapshot {} but key in the keystore: read directly, never taken as absent', () async {
      final k = _Keystore()..data[_keyName] = _stored;
      expect(await LocalDb.readSecret(k, const {}, _keyName), _stored);
      expect(k.reads, 1);
    });

    test('snapshot null (readAll failed): read directly', () async {
      final k = _Keystore()..data[_keyName] = _stored;
      expect(await LocalDb.readSecret(k, null, _keyName), _stored);
      expect(k.reads, 1);
    });

    test('snapshot with the marker but without the key: the key is read directly', () async {
      final k = _Keystore()..data[_keyName] = _stored;
      final snapshot = {LocalDb.keyModeMarker('/data/recallfarm.db'): 'raw'};
      expect(await LocalDb.readSecret(k, snapshot, _keyName), _stored);
      expect(await LocalDb.readSecret(k, snapshot, LocalDb.keyModeMarker('/data/recallfarm.db')), 'raw');
      expect(k.reads, 1, reason: 'only the key missing from the snapshot is read');
    });
  });

  group('LocalDb.resolveKey (C1: a lost key is never replaced while the database exists)', () {
    for (final snapshot in <Map<String, String>?>[null, const {}]) {
      test('existing database, key in the keystore, snapshot $snapshot: same key, nothing written', () async {
        final k = _Keystore()..data[_keyName] = _stored;
        expect(await LocalDb.resolveKey(k, snapshot, databaseExists: true), _stored);
        expect(k.writes, 0);
      });

      test('existing database, keystore answers nothing (silent fallback), snapshot $snapshot: error, nothing written',
          () async {
        final k = _Keystore();
        await expectLater(LocalDb.resolveKey(k, snapshot, databaseExists: true), throwsStateError);
        expect(k.writes, 0);
        expect(k.data, isEmpty, reason: 'no new key that could later overwrite the real one');
      });
    }

    test('no database yet and no key: a new 32-byte key is generated and written once', () async {
      final k = _Keystore();
      final key = await LocalDb.resolveKey(k, const {}, databaseExists: false);
      expect(base64Url.decode(key), hasLength(32));
      expect(k.data[_keyName], key);
      expect(k.writes, 1);
      expect(k.reads, 1, reason: 'absence confirmed by a direct read before generating');
    });

    test('no database yet but a key already stored: it is reused', () async {
      final k = _Keystore()..data[_keyName] = _stored;
      expect(await LocalDb.resolveKey(k, null, databaseExists: false), _stored);
      expect(k.writes, 0);
    });

    test('the error says nothing of the key', () async {
      try {
        await LocalDb.resolveKey(_Keystore(), null, databaseExists: true);
        fail('StateError expected');
      } on StateError catch (e) {
        expect(e.message, isNot(contains('rf_db_key')));
      }
    });
  });
}
