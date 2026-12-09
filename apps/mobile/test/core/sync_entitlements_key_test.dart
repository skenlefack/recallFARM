import 'dart:convert';

import 'package:cryptography/cryptography.dart';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';

import '../widgets/harness.dart';
import 'entitlements_fixtures.dart';
import 'memory_db.dart';

/// B1 (revue MS-01/MS-02) : la synchro et la cle publique des droits. Serveur actuel (jeton v1, statut gratuit) et
/// `GET /params/public-key` en 5xx : jamais de lecture seule ; kid du jeton different de la cle en cache : la cle est
/// relue avant de conclure.
class _Server implements HttpClientAdapter {
  _Server({required this.me, required this.keyBody, this.keyFailures = 0});
  final Map<String, dynamic> me;
  final Map<String, dynamic> keyBody;
  int keyFailures;
  final paths = <String>[];

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final path = options.uri.path.replaceFirst('/v1', '');
    paths.add(path);
    if (path == '/params/public-key' && keyFailures > 0) {
      keyFailures--;
      return ResponseBody.fromString('{"error":{"code":"INTERNAL","message":"x"}}', 503, headers: _json);
    }
    final Object body = switch (path) {
      '/sync/pull' => {'changes': [], 'server_version': 1, 'has_more': false},
      '/params/manifest' => <Object>[],
      '/params/public-key' => keyBody,
      '/me' => me,
      _ => <String, dynamic>{},
    };
    return ResponseBody.fromString(jsonEncode(body), 200, headers: _json);
  }

  static const _json = {Headers.contentTypeHeader: ['application/json']};

  @override
  void close({bool force = false}) {}
}

void main() {
  late LocalDb db;
  late SimpleKeyPair pair;
  late List<int> pub;
  setUp(() async {
    db = await memoryLocalDb();
    pair = await Ed25519().newKeyPair();
    pub = (await pair.extractPublicKey()).bytes;
  });
  tearDown(() => db.close());

  Future<(SyncEngine, EntitlementsService, _Server)> rig(_Server server) async {
    final api = ApiClient(tokens: TokenStore(), baseUrl: 'https://api.test/v1');
    api.dio.httpClientAdapter = server;
    final ent = EntitlementsService(db);
    await ent.load();
    final engine = SyncEngine(
        db: db, api: api, session: FakeSession(), connectivity: FakeConnectivity(), params: ParamsRepository(db, api), entitlements: ent);
    return (engine, ent, server);
  }

  Future<Map<String, dynamic>> v1Me() async => {
        'id': 'u1',
        'entitlements': {
          'plan': 'decouverte',
          'status': 'gratuit',
          'features': ['carnet'],
          'expires_at': null,
          'grace_until': null,
          'token': await jws({'plan': 'decouverte', 'features': ['carnet'], 'expires_at': null}, pair, kid: 'k1'),
        },
      };

  test('public key always 5xx, /me OK with the v1 token: writable, plan of the server, never aucun_droit', () async {
    final (engine, ent, server) = await rig(_Server(me: await v1Me(), keyBody: const {}, keyFailures: 99));
    await engine.sync();
    expect(server.paths, contains('/me'));
    expect(ent.state.readOnly, isFalse);
    expect(ent.state.plan, 'decouverte');
    expect(ent.state.verified, isFalse);
    expect(ent.needsKeyRefresh, isTrue, reason: 'tried again at the next cycle');
  });

  test('public key 5xx before /me then OK: fetched again after /me, the token is verified in the same cycle', () async {
    final keyBody = {'public_key': base64Url.encode(pub), 'kid': 'k1'};
    // Failures: the key before the push (no manifest) and the one of the params refresh.
    final (engine, ent, server) = await rig(_Server(me: await v1Me(), keyBody: keyBody, keyFailures: 2));
    await engine.sync();
    expect(server.paths.lastIndexOf('/params/public-key'), greaterThan(server.paths.indexOf('/me')));
    expect(ent.state.verified, isTrue);
    expect(ent.state.legacy, isTrue);
    expect(ent.has('carnet'), isTrue);
    expect(ent.needsKeyRefresh, isFalse);
  });

  test('kid of the token different from the cached key (rotation): the key is fetched again, then the rights are read', () async {
    final old = await Ed25519().newKeyPair();
    final keyBody = {'public_key': base64Url.encode(pub), 'kid': 'k2'};
    final me = {
      'id': 'u1',
      'entitlements': {
        'read_only': false,
        'grants': const [],
        'token': await jws(claimsV2(grants: [grant()]), pair, kid: 'k2'),
      },
    };
    final (engine, ent, server) = await rig(_Server(me: me, keyBody: keyBody));
    await ent.setPublicKey((await old.extractPublicKey()).bytes, kid: 'k1');
    // The key before the push and in the refresh answer k2 already; force the rotation case: they fail.
    server.keyFailures = 2;
    await engine.sync();
    expect(server.paths.where((p) => p == '/params/public-key').length, 3);
    expect(server.paths.lastIndexOf('/params/public-key'), greaterThan(server.paths.indexOf('/me')));
    expect(ent.state.token, TokenStatus.valid);
    expect(ent.has('genealogie'), isTrue);
  });
}
