import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:cryptography/cryptography.dart';
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/params/signature.dart';

import 'fake_secure_storage.dart';
import 'memory_db.dart';

/// RG-PAR : packs signes (Ed25519), installation hors ligne des packs livres, resolution par ferme.
class _Server implements HttpClientAdapter {
  _Server(this.manifest, this.files);
  final List<Map<String, dynamic>> manifest;
  final Map<String, Object> files; // path suffix -> json body
  final List<String> downloads = [];

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? c) async {
    if (o.path.endsWith('/params/manifest')) return _json(manifest);
    downloads.add(o.path);
    final body = files.entries.firstWhere((e) => o.path.endsWith(e.key)).value;
    return _json(body);
  }

  ResponseBody _json(Object body) =>
      ResponseBody.fromString(jsonEncode(body), 200, headers: {Headers.contentTypeHeader: ['application/json']});

  @override
  void close({bool force = false}) {}
}

Future<String> _sign(SimpleKeyPair pair, String hash) async =>
    base64Url.encode((await Ed25519().sign(utf8.encode(hash), keyPair: pair)).bytes).replaceAll('=', '');

void main() {
  late LocalDb db;
  late ApiClient api;
  late ParamsRepository repo;
  setUp(() async {
    db = await memoryLocalDb();
    api = ApiClient(tokens: TokenStore(FakeSecureStorage()), baseUrl: 'https://api.test/v1');
    repo = ParamsRepository(db, api);
  });
  tearDown(() => db.close());

  Future<String> bundled(String code) async => File('assets/packs/$code.json').readAsStringSync();

  group('bundled packs', () {
    test('installed once (idempotent), marked bundled, available offline', () async {
      await repo.ensureBundled(load: bundled);
      await repo.ensureBundled(load: bundled);
      final rows = await db.packs();
      expect(rows, hasLength(ParamsRepository.bundledPacks.length));
      expect(rows.every((r) => r['source'] == 'bundled'), isTrue);
      expect((await repo.allPacks()).map((p) => p.code), containsAll(ParamsRepository.bundledPacks));
    });

    test('a bundled pack whose version is not MAJOR.MINOR.PATCH is skipped', () async {
      await repo.ensureBundled(load: (code) async {
        final raw = await bundled(code);
        if (code != 'pays.CM') return raw;
        final j = jsonDecode(raw) as Map<String, dynamic>;
        j['version'] = '1.0';
        return jsonEncode(j);
      });
      expect((await db.packs()).map((r) => r['code']), isNot(contains('pays.CM')));
    });

    test('a corrupted stored row is ignored instead of breaking every screen', () async {
      await repo.ensureBundled(load: bundled);
      await db.savePack(code: 'bad', version: '1.0.0', level: 'pays', content: '{not json', source: 'server');
      repo.invalidate();
      expect(await repo.allPacks(), hasLength(ParamsRepository.bundledPacks.length));
      expect(identical(await repo.allPacks(), await repo.allPacks()), isTrue, reason: 'cached until invalidated');
    });
  });

  group('resolve', () {
    test('selects the packs of the farm scope and caches by scope', () async {
      await repo.ensureBundled(load: bundled);
      final cm = await repo.resolve(country: 'CM', speculations: ['volaille']);
      expect(cm.ofKind('vaccination_protocol'), isNotEmpty);
      expect(identical(cm, await repo.resolve(country: 'CM', speculations: ['volaille'])), isTrue);
      final other = await repo.resolve(country: 'CM', speculations: ['volaille', 'chien']);
      expect(identical(cm, other), isFalse);
      expect(other.ofKind('form').length, greaterThan(cm.ofKind('form').length), reason: 'the dog pack adds its forms');
    });

    test('a farm setting changes the resolved object (and the cache key)', () async {
      // Farm closed by default (Q-PAR-WF-06, ADR-015): the setting goes through a pack policy (bounded threshold).
      await repo.ensureBundled(load: bundled);
      final a = await repo.resolve(country: 'CM', speculations: ['volaille']);
      final before = (a.get('alert_rule', 'mortalite_journaliere')!['params'] as Map)['seuil_mortalite_jour_pct'];
      final b = await repo.resolve(country: 'CM', speculations: ['volaille'], farmSettings: {
        'alert_rule:mortalite_journaliere': {
          'params': {'seuil_mortalite_jour_pct': 2}
        }
      });
      expect(identical(a, b), isFalse);
      expect((a.get('alert_rule', 'mortalite_journaliere')!['params'] as Map)['seuil_mortalite_jour_pct'], before,
          reason: 'the other resolution is untouched');
      expect((b.get('alert_rule', 'mortalite_journaliere')!['params'] as Map)['seuil_mortalite_jour_pct'], 2);
      // A property without policy is closed at the farm: rejected, the value stays.
      final c = await repo.resolve(country: 'CM', speculations: ['volaille'], farmSettings: {
        'stock_item:aliment_ponte': {'unit': 'sac'}
      });
      expect(c.get('stock_item', 'aliment_ponte')!['unit'], a.get('stock_item', 'aliment_ponte')!['unit']);
      expect(c.rejected.single.reason, 'verrouillee');
    });

    Future<void> org(String version, String unit) => db.savePack(
          code: 'org.coop',
          version: version,
          level: 'org',
          source: 'server',
          content: jsonEncode({
            'pack': 'org.coop',
            'version': version,
            'level': 'org',
            'requires': {},
            'objects': [
              {'kind': 'stock_item', 'code': 'org_item', 'category': 'aliment', 'unit': unit, 'species': ['volaille']}
            ],
          }),
        );

    /// Manifest of farm [farmId]: the bundled packs plus the org pack [orgVersion] (ENGINES.md section 4.6).
    Future<void> manifestWithOrg(String farmId, String orgVersion) async {
      final entries = <Map<String, String>>[];
      for (final c in const ['global.core', 'filiere.volaille', 'pays.CM']) {
        final j = jsonDecode(await bundled(c)) as Map<String, dynamic>;
        entries.add({'pack': c, 'version': j['version'] as String});
      }
      entries.add({'pack': 'org.coop', 'version': orgVersion});
      await db.setKv(ParamsRepository.manifestKey(farmId), jsonEncode(entries));
    }

    test('the org pack applied is the version named by the farm manifest, not the highest installed', () async {
      await repo.ensureBundled(load: bundled);
      await org('1.2.0', 'v-new');
      await org('1.0.0', 'v-old');
      await manifestWithOrg('f1', '1.0.0');
      repo.invalidate();
      final res = await repo.resolve(country: 'CM', speculations: ['volaille'], organisationId: 'o1', farmId: 'f1');
      expect(res.get('stock_item', 'org_item')!['unit'], 'v-old');
    });

    test('without a manifest no installed org pack applies (the pack does not name its organisation)', () async {
      await repo.ensureBundled(load: bundled);
      await org('1.0.0', 'v1');
      repo.invalidate();
      final res = await repo.resolve(country: 'CM', speculations: ['volaille']);
      expect(res.get('stock_item', 'org_item'), isNull);
    });
  });

  group('platform public key', () {
    test('fetched and parsed from the API', () async {
      final pair = await Ed25519().newKeyPair();
      final pub = (await pair.extractPublicKey()).bytes;
      api.dio.httpClientAdapter = _Server(const [], {'/params/public-key': {'x': base64Url.encode(pub).replaceAll('=', '')}});
      expect(await repo.fetchPublicKey(), pub);
    });
  });

  group('manifest', () {
    late SimpleKeyPair pair;
    late List<int> pub;
    setUp(() async {
      pair = await Ed25519().newKeyPair();
      pub = (await pair.extractPublicKey()).bytes;
    });

    Map<String, dynamic> content(String version) => {
          'pack': 'pays.XX', 'version': version, 'level': 'pays', 'country': 'XX', 'currency': 'XOF', 'objects': <Object>[]
        };

    Future<Map<String, dynamic>> entry(String version, {bool tamper = false}) async {
      final c = content(version);
      final hash = Ed25519Verifier.sha256Hex(utf8.encode(Ed25519Verifier.canonicalJson(c)));
      return {'pack': 'pays.XX', 'version': version, 'hash': hash, 'signature': await _sign(pair, tamper ? 'sha256:deadbeef' : hash)};
    }

    test('a pack with a valid signature is installed and becomes resolvable', () async {
      api.dio.httpClientAdapter = _Server([await entry('1.0.0')], {'/versions/1.0.0': {'content': content('1.0.0')}});
      final r = await repo.pullManifest(farmId: 'f1', publicKey: pub);
      expect((installed: r.installed, rejected: r.rejected), (installed: 1, rejected: 0));
      final stored = (await db.packs()).single;
      expect(stored['source'], 'server');
      expect(stored['code'], 'pays.XX');
      expect((await repo.allPacks()).single.version, '1.0.0');
    });

    test('a pack whose signature does not verify is rejected and not stored', () async {
      api.dio.httpClientAdapter = _Server([await entry('1.0.0', tamper: true)], {'/versions/1.0.0': {'content': content('1.0.0')}});
      final r = await repo.pullManifest(publicKey: pub);
      expect((installed: r.installed, rejected: r.rejected), (installed: 0, rejected: 1));
      expect(await db.packs(), isEmpty);
    });

    test('a pack altered after signing is rejected', () async {
      final e = await entry('1.0.0');
      final altered = content('1.0.0')..['currency'] = 'EUR';
      api.dio.httpClientAdapter = _Server([e], {'/versions/1.0.0': {'content': altered}});
      expect((await repo.pullManifest(publicKey: pub)).rejected, 1);
    });

    test('no public key yet: nothing is installed, the entry is counted as rejected', () async {
      api.dio.httpClientAdapter = _Server([await entry('1.0.0')], {'/versions/1.0.0': {'content': content('1.0.0')}});
      expect((await repo.pullManifest(publicKey: null)).rejected, 1);
      expect(await db.packs(), isEmpty);
    });

    test('an already installed version is not downloaded again; malformed entries are skipped', () async {
      await db.savePack(code: 'pays.XX', version: '1.0.0', level: 'pays', content: jsonEncode(content('1.0.0')), source: 'bundled');
      final server = _Server([
        await entry('1.0.0'),
        {'pack': null, 'version': '1.0.0'},
        {'pack': 'pays.XX', 'version': 'v2'},
      ], const {});
      api.dio.httpClientAdapter = server;
      final r = await repo.pullManifest(publicKey: pub);
      expect(server.downloads, isEmpty);
      expect((installed: r.installed, rejected: r.rejected), (installed: 0, rejected: 1), reason: 'only the invalid version counts');
    });

    test('a body that is neither a pack nor a content envelope is rejected', () async {
      api.dio.httpClientAdapter = _Server([await entry('1.0.0')], {'/versions/1.0.0': {'surprise': true}});
      expect((await repo.pullManifest(publicKey: pub)).rejected, 1);
      api.dio.httpClientAdapter = _Server([await entry('1.0.0')], {'/versions/1.0.0': <Object>[]});
      expect((await repo.pullManifest(publicKey: pub)).rejected, 1);
    });
  });
}
