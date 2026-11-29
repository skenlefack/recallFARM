import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/params/params_repository.dart';

import '../memory_db.dart';

/// `/params/manifest` answers [entries]; downloads are refused (signature never checked in these tests).
class _Manifest implements HttpClientAdapter {
  _Manifest(this.entries);
  List<Map<String, String>> entries;

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final body = options.path.endsWith('/params/manifest') ? entries : {'error': 'not here'};
    return ResponseBody.fromString(jsonEncode(body), 200, headers: {Headers.contentTypeHeader: ['application/json']});
  }

  @override
  void close({bool force = false}) {}
}

Future<void> _install(LocalDb db, String code, String version, String level, Map<String, dynamic> extra) => db.savePack(
      code: code,
      version: version,
      level: level,
      content: jsonEncode({'pack': code, 'version': version, 'level': level, 'objects': [], ...extra}),
      source: 'bundled',
    );

/// The phone resolves with the versions of the LAST manifest received for the farm (ENGINES.md §4.6,
/// contre-revue v11 N-M1, Q-PAR-SPEC-01); bundled packs only bootstrap. Fictitious codes.
void main() {
  late LocalDb db;
  late _Manifest server;
  late ParamsRepository repo;

  setUp(() async {
    db = await memoryLocalDb();
    final api = ApiClient(tokens: TokenStore(), baseUrl: 'https://api.test/v1');
    server = _Manifest([]);
    api.dio.httpClientAdapter = server;
    repo = ParamsRepository(db, api);
    await _install(db, 'global.g', '1.0.0', 'global', {});
    await _install(db, 'filiere.f', '1.0.0', 'filiere', {'speculations': ['f']});
    await _install(db, 'filiere.f', '1.2.0', 'filiere', {'speculations': ['f']});
    await _install(db, 'filiere.d', '1.0.0', 'filiere', {
      'speculations': ['d'],
      'entities': {'dog': {'species': 'esp_d'}},
    });
  });

  test('no manifest received for the farm: highest installed version per code (bootstrap)', () async {
    final r = await repo.resolve(country: 'XA', speculations: ['f'], farmId: 'farm-1');
    expect(r.paramVersion, 'global.g@1.0.0+filiere.f@1.2.0');
    expect(await repo.lastManifest('farm-1'), isNull);
  });

  test('after a pull: the manifest versions (lower than installed), packs outside it excluded from resolution and fallback', () async {
    server.entries = [
      {'pack': 'global.g', 'version': '1.0.0'},
      {'pack': 'filiere.f', 'version': '1.0.0'},
      {'pack': 'bad', 'version': '1.0'},
    ];
    final pulled = await repo.pullManifest(farmId: 'farm-1', publicKey: null);
    expect(pulled, (installed: 0, rejected: 1));
    expect(await repo.lastManifest('farm-1'), [(pack: 'global.g', version: '1.0.0'), (pack: 'filiere.f', version: '1.0.0')]);
    final r = await repo.resolve(country: 'XA', speculations: ['f'], farmId: 'farm-1');
    expect(r.paramVersion, 'global.g@1.0.0+filiere.f@1.0.0');
    expect([for (final p in await repo.availableFor('farm-1')) p.label], ['filiere.f@1.0.0', 'global.g@1.0.0']);
    // Another farm without manifest keeps the bootstrap versions.
    expect((await repo.resolve(country: 'XA', speculations: ['f'], farmId: 'farm-2')).paramVersion, 'global.g@1.0.0+filiere.f@1.2.0');
  });

  test('a manifest version not downloaded yet: highest installed meanwhile; next pull replaces the manifest', () async {
    server.entries = [{'pack': 'filiere.f', 'version': '1.3.0'}];
    await repo.pullManifest(farmId: 'farm-1', publicKey: null);
    expect([for (final p in await repo.availableFor('farm-1')) p.label], ['filiere.f@1.2.0']);
    server.entries = [{'pack': 'filiere.d', 'version': '1.0.0'}];
    await repo.pullManifest(farmId: 'farm-1', publicKey: null);
    expect([for (final p in await repo.availableFor('farm-1')) p.label], ['filiere.d@1.0.0']);
  });

  test('a manifest pulled without farm pins the farmless resolution; an unreadable stored manifest counts as none', () async {
    server.entries = [{'pack': 'global.g', 'version': '1.0.0'}];
    await repo.pullManifest(publicKey: null);
    expect([for (final p in await repo.availableFor(null)) p.label], ['global.g@1.0.0']);
    await db.setKv(ParamsRepository.manifestKey('farm-3'), '{not json');
    expect(await repo.lastManifest('farm-3'), isNull);
    await db.setKv(ParamsRepository.manifestKey('farm-3'), '{"a":1}');
    expect(await repo.lastManifest('farm-3'), isNull);
  });

  test('org packs: only the one of the farm manifest applies (organisation of the farm), none before any manifest', () async {
    await _install(db, 'org.o1', '1.0.0', 'org', {});
    await _install(db, 'org.o2', '1.0.0', 'org', {});
    expect((await repo.resolve(country: 'XA', speculations: ['f'], farmId: 'farm-1', organisationId: 'o2')).paramVersion,
        'global.g@1.0.0+filiere.f@1.2.0');
    server.entries = [
      {'pack': 'global.g', 'version': '1.0.0'},
      {'pack': 'filiere.f', 'version': '1.2.0'},
      {'pack': 'org.o2', 'version': '1.0.0'},
    ];
    await repo.pullManifest(farmId: 'farm-1', publicKey: null);
    expect((await repo.resolve(country: 'XA', speculations: ['f'], farmId: 'farm-1', organisationId: 'o2')).paramVersion,
        'global.g@1.0.0+filiere.f@1.2.0+org.o2@1.0.0');
  });
}
