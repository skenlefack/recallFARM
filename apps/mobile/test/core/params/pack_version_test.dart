import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/params/resolution.dart';

import '../../engines/vectors.dart';
import '../memory_db.dart';

/// Manifest server: `/params/manifest` lists [versions] of `pays.XX`; every pack download is recorded.
class _ManifestAdapter implements HttpClientAdapter {
  _ManifestAdapter(this.versions);
  final List<String> versions;
  final downloads = <String>[];

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    if (options.path.endsWith('/params/manifest')) {
      return _json([for (final v in versions) {'pack': 'pays.XX', 'version': v, 'hash': 'h', 'signature': 's'}]);
    }
    downloads.add(options.path);
    return _json({'pack': 'pays.XX', 'version': options.path.split('/').last, 'level': 'pays', 'objects': []});
  }

  ResponseBody _json(Object body) =>
      ResponseBody.fromString(jsonEncode(body), 200, headers: {Headers.contentTypeHeader: ['application/json']});

  @override
  void close({bool force = false}) {}
}

void main() {
  final v = loadJson('vectors/semver.json');

  group('shared vector semver.json (RG-PAR-02, Q-PAR-SEMVER-01)', () {
    test('kPackVersion is the pattern of the vector', () => expect(kPackVersion.pattern, v['pattern']));
    for (final x in (v['valid'] as List).cast<String>()) {
      test('valid: ${jsonEncode(x)}', () => expect(isPackVersion(x), isTrue));
    }
    for (final x in (v['invalid'] as List).cast<String>()) {
      test('invalid: ${jsonEncode(x)}', () => expect(isPackVersion(x), isFalse));
    }
    test('non-string versions are invalid', () {
      expect(isPackVersion(null), isFalse);
      expect(isPackVersion(100), isFalse);
    });
    test('compareSemver follows the ascending order of the vector (1.10.0 > 1.9.0)', () {
      final asc = (v['ascending'] as List).cast<String>();
      for (var i = 0; i < asc.length; i++) {
        for (var j = 0; j < asc.length; j++) {
          expect([asc[i], asc[j], compareSemver(asc[i], asc[j]).sign], [asc[i], asc[j], (i - j).sign]);
        }
      }
    });
  });

  group('a pack version outside MAJOR.MINOR.PATCH never enters the device', () {
    test('bundled pack with an invalid version is skipped, the valid ones are installed', () async {
      final db = await memoryLocalDb();
      final repo = ParamsRepository(db, ApiClient(tokens: TokenStore(), baseUrl: 'https://api.test/v1'));
      await repo.ensureBundled(load: (code) async {
        final doc = jsonDecode(File('$kParamsRoot/packs/$code.json').readAsStringSync()) as Map<String, dynamic>;
        return jsonEncode(code == 'pays.CM' ? {...doc, 'version': '1.1.0-rc.1'} : doc);
      });
      final codes = (await db.packs()).map((r) => r['code']).toList();
      expect(codes, containsAll(['global.core', 'filiere.volaille', 'filiere.canin']));
      expect(codes, isNot(contains('pays.CM')));
    });

    test('manifest entries with an invalid version are rejected without download', () async {
      final db = await memoryLocalDb();
      final api = ApiClient(tokens: TokenStore(), baseUrl: 'https://api.test/v1');
      final adapter = _ManifestAdapter(['1.0', '01.0.0', '1.0.0-rc.1']);
      api.dio.httpClientAdapter = adapter;
      final repo = ParamsRepository(db, api);
      // Every entry invalid: nothing retained, so no manifest is recorded (contre-revue v11 B2) and nothing is downloaded.
      await expectLater(repo.pullManifest(publicKey: List<int>.filled(32, 0)), throwsA(isA<FormatException>()));
      expect(adapter.downloads, isEmpty);
      expect(await db.packs(), isEmpty);
      expect(await repo.lastManifest(null), isNull);
    });
  });
}
