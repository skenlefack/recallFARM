// ME-04 socle (D-11 point 10, EF-CON-04 ; contract PurgeNotice_seen): POST /v1/me/purge-notice/seen { run_id } once
// per purge run, when the notice is shown; offline (or no answer): queued, replayed with X-RF-Replay: 1 (MS-06).
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/purge_notice_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/db/local_db.dart';

import '../widgets/harness.dart' show FakeConnectivity;
import 'fake_secure_storage.dart';
import 'memory_db.dart';

class _Server implements HttpClientAdapter {
  int status = 204;
  Object? body;
  bool down = false;
  final List<(RequestOptions, Object?)> seen = [];

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? c) async {
    final bytes = <int>[];
    if (s != null) {
      await for (final chunk in s) {
        bytes.addAll(chunk);
      }
    }
    seen.add((o, bytes.isEmpty ? null : jsonDecode(utf8.decode(bytes))));
    if (down) throw DioException.connectionError(requestOptions: o, reason: 'down');
    return status == 204
        ? ResponseBody.fromString('', 204)
        : ResponseBody.fromString(jsonEncode(body), status, headers: {
            Headers.contentTypeHeader: ['application/json'],
          });
  }

  @override
  void close({bool force = false}) {}
}

const _run = '0b6f1c2e-6a1d-4c3b-9f7e-2a4b5c6d7e8f';
const _run2 = '1b6f1c2e-6a1d-4c3b-8f7e-2a4b5c6d7e8f';

void main() {
  late LocalDb db;
  late _Server server;
  late FakeConnectivity conn;
  late PurgeNoticeClient client;

  setUp(() async {
    db = await memoryLocalDb();
    server = _Server();
    conn = FakeConnectivity(isOnline: true);
    final tokens = TokenStore(FakeSecureStorage());
    await tokens.save(access: 'a', refresh: 'r');
    final api = ApiClient(tokens: tokens, baseUrl: 'https://api.test/v1')..dio.httpClientAdapter = server;
    client = PurgeNoticeClient(api: api, db: db, connectivity: conn);
  });
  tearDown(() => db.close());

  test('online: one POST { run_id } answered 204; a second display of the same run sends nothing', () async {
    expect(await client.wasSeen(_run), isFalse);
    await client.markSeen(_run);
    final (req, body) = server.seen.single;
    expect(req.method, 'POST');
    expect(req.uri.path, '/v1/me/purge-notice/seen');
    expect(body, {'run_id': _run});
    expect(await client.wasSeen(_run), isTrue);
    await client.markSeen(_run);
    expect(server.seen, hasLength(1));
    expect(await db.pendingCount(), 0, reason: 'nothing queued when sent');
  });

  test('another run is acknowledged again (once per run)', () async {
    await client.markSeen(_run);
    await client.markSeen(_run2);
    expect(server.seen, hasLength(2));
  });

  test('offline: queued (no call), counted as seen, replayed later as a queued action', () async {
    conn.isOnline = false;
    await client.markSeen(_run);
    expect(server.seen, isEmpty);
    expect(await client.wasSeen(_run), isTrue);
    final a = (await db.pendingActions()).single;
    expect(a.payload['method'], 'POST');
    expect(a.payload['path'], PurgeNoticeClient.path);
    expect(a.payload['body'], {'run_id': _run});
    await client.markSeen(_run);
    expect(await db.pendingActions(), hasLength(1), reason: 'never queued twice');
  });

  test('no answer, server busy or error, rate limit, session lost: queued', () async {
    server.down = true;
    await client.markSeen(_run);
    expect(await db.pendingActions(), hasLength(1));
    server.down = false;
    for (final (i, status) in [503, 500, 429, 401].indexed) {
      server
        ..status = status
        ..body = {'error': {'code': 'X', 'message': 'm'}};
      final id = 'a${i}6f1c2e-6a1d-4c3b-9f7e-2a4b5c6d7e8f';
      await client.markSeen(id);
      expect(await client.wasSeen(id), isTrue);
    }
    expect(await db.pendingActions(), hasLength(5));
  });

  test('422 (run id refused by the server): nothing more to do, not queued', () async {
    server
      ..status = 422
      ..body = {'error': {'code': 'VALIDATION_ERROR', 'message': 'm', 'fields': {'run_id': 'uuid'}}};
    await client.markSeen(_run);
    expect(await db.pendingActions(), isEmpty);
    expect(await client.wasSeen(_run), isTrue);
  });

  test('a run id that is not a UUID v4 is never sent nor queued', () async {
    await client.markSeen('not-a-uuid');
    await client.markSeen('0b6f1c2e-6a1d-1c3b-9f7e-2a4b5c6d7e8f');
    expect(server.seen, isEmpty);
    expect(await db.pendingActions(), isEmpty);
  });
}
