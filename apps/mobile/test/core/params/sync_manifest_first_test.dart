import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';

import '../../widgets/harness.dart';
import '../memory_db.dart';

/// Records the requests; answers [fail] paths with a 500, the rest with minimal valid bodies.
class _Server implements HttpClientAdapter {
  _Server(this.fail);
  final Set<String> fail;
  final paths = <String>[];

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final path = options.uri.path.replaceFirst('/v1', '');
    paths.add(path);
    if (fail.contains(path)) return ResponseBody.fromString('{"error":{"code":"INTERNAL","message":"x"}}', 500, headers: _json);
    final Object body = switch (path) {
      '/sync/push' => {'applied': [{'id': _farmId, 'sync_version': 1}]},
      '/sync/pull' => {'changes': [], 'server_version': 1, 'has_more': false},
      '/params/manifest' => [{'pack': 'global.g', 'version': '1.0.0'}],
      _ => <String, dynamic>{},
    };
    return ResponseBody.fromString(jsonEncode(body), 200, headers: _json);
  }

  static const _json = {Headers.contentTypeHeader: ['application/json']};

  @override
  void close({bool force = false}) {}
}

const _farmId = '00000000-0000-4000-8000-0000000000bb';

class _Entitlements extends FakeEntitlements {
  List<int>? key;
  @override
  List<int>? get publicKey => key;
  @override
  Future<void> setPublicKey(List<int> k) async => key = k;
}

/// Update of an existing install without stored manifest (ENGINES.md §4.6, contre-revue v11 M4): the manifest is
/// pulled before the push, and neither a failing manifest nor a failing /me ever keeps the offline entries back.
void main() {
  late LocalDb db;
  late _Server server;

  Future<SyncEngine> engine(Set<String> fail) async {
    db = await memoryLocalDb();
    final api = ApiClient(tokens: TokenStore(), baseUrl: 'https://api.test/v1');
    server = _Server(fail);
    api.dio.httpClientAdapter = server;
    final session = FakeSession()..farmId = _farmId;
    await db.saveLocal('farms', {'id': _farmId, 'name': 'F', 'country': 'XA', 'speculations': ['f']});
    return SyncEngine(db: db, api: api, session: session, connectivity: FakeConnectivity(), params: ParamsRepository(db, api), entitlements: _Entitlements());
  }

  test('no manifest stored: manifest pulled before the push, recorded for the farm', () async {
    final s = await engine({'/me'});
    await s.sync();
    expect(server.paths.indexOf('/params/manifest'), lessThan(server.paths.indexOf('/sync/push')));
    expect(await ParamsRepository(db, ApiClient(tokens: TokenStore(), baseUrl: 'https://api.test/v1')).lastManifest(_farmId), [(pack: 'global.g', version: '1.0.0')]);
    expect(server.paths.where((p) => p == '/me'), isNotEmpty); // after the pull, not before the push
    expect(server.paths.indexOf('/me'), greaterThan(server.paths.indexOf('/sync/push')));
  });

  test('/me and the manifest failing (500): the push still leaves', () async {
    final s = await engine({'/me', '/params/manifest', '/params/public-key'});
    await s.sync();
    expect(server.paths, contains('/sync/push'));
    expect(await db.pendingCount(), 0);
  });
}
