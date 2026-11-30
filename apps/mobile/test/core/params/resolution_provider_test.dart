import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/data/repository.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/session/session.dart';

import '../memory_db.dart';

const _farmId = '00000000-0000-4000-8000-0000000000aa';

class _Session extends ChangeNotifier implements AppSession {
  @override
  String? farmId = _farmId;
  @override
  List<String> speculations = const ['f'];
  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError('${invocation.memberName}');
}

class _Manifest implements HttpClientAdapter {
  _Manifest(this.body);
  Object body;

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async =>
      body is String
          ? ResponseBody.fromString(body as String, 200, headers: {Headers.contentTypeHeader: ['text/html']})
          : ResponseBody.fromString(jsonEncode(body), 200, headers: {Headers.contentTypeHeader: ['application/json']});

  @override
  void close({bool force = false}) {}
}

Future<void> _install(LocalDb db, String code, String version, String level) => db.savePack(
      code: code,
      version: version,
      level: level,
      content: jsonEncode({'pack': code, 'version': version, 'level': level, 'speculations': level == 'filiere' ? ['f'] : null, 'objects': []}),
      source: 'bundled',
    );

/// Real path of the app (revue v11 B1): resolutionProvider resolves the active farm with ITS last manifest
/// (pinned versions, the org pack of its organisation), ENGINES.md §4.6. Fictitious codes.
void main() {
  late LocalDb db;
  late _Manifest server;
  late ParamsRepository params;
  late ProviderContainer container;

  setUp(() async {
    db = await memoryLocalDb();
    final api = ApiClient(tokens: TokenStore(), baseUrl: 'https://api.test/v1');
    server = _Manifest(const []);
    api.dio.httpClientAdapter = server;
    params = ParamsRepository(db, api);
    for (final p in [('global.g', '1.0.0', 'global'), ('filiere.f', '1.0.0', 'filiere'), ('filiere.f', '1.2.0', 'filiere'), ('pays.XA', '1.0.0', 'pays'), ('org.o1', '1.0.0', 'org'), ('org.o2', '1.0.0', 'org')]) {
      await _install(db, p.$1, p.$2, p.$3);
    }
    await FarmRepository(db).saveFarm({'id': _farmId, 'name': 'F', 'country': 'XA', 'speculations': ['f'], 'organisation_id': 'o2'});
    container = ProviderContainer(overrides: [
      localDbProvider.overrideWithValue(db),
      paramsRepositoryProvider.overrideWithValue(params),
      sessionProvider.overrideWith((ref) => _Session()),
    ]);
  });

  tearDown(() => container.dispose());

  test('before any manifest: bootstrap versions, no org pack', () async {
    expect((await container.read(resolutionProvider.future)).paramVersion, 'global.g@1.0.0+filiere.f@1.2.0+pays.XA@1.0.0');
  });

  test('after the pull of the farm manifest: its versions and only the org pack of its organisation', () async {
    server.body = [
      {'pack': 'global.g', 'version': '1.0.0'},
      {'pack': 'filiere.f', 'version': '1.0.0'},
      {'pack': 'pays.XA', 'version': '1.0.0'},
      {'pack': 'org.o2', 'version': '1.0.0'},
    ];
    await params.pullManifest(farmId: _farmId, publicKey: null);
    expect((await container.read(resolutionProvider.future)).paramVersion, 'global.g@1.0.0+filiere.f@1.0.0+pays.XA@1.0.0+org.o2@1.0.0');
  });

  test('B2: a 200 that is not the manifest (HTML portal, empty list) is refused and the previous manifest kept', () async {
    server.body = [
      {'pack': 'global.g', 'version': '1.0.0'},
      {'pack': 'org.o2', 'version': '1.0.0'},
    ];
    await params.pullManifest(farmId: _farmId, publicKey: null);
    final kept = await params.lastManifest(_farmId);
    for (final body in <Object>[
      '<html><body>Portail wifi</body></html>',
      const <Object>[],
      {'data': []},
      ['x'],
      [{'status': 'ok'}],
      [{'pack': 'global.g', 'version': '1.0'}],
    ]) {
      server.body = body;
      await expectLater(params.pullManifest(farmId: _farmId, publicKey: null), throwsA(isA<FormatException>()));
      expect(await params.lastManifest(_farmId), kept);
    }
  });
}
