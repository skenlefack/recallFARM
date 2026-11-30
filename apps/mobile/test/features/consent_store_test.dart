import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/features/onboarding/consents_screen.dart';

import '../core/memory_db.dart';
import '../widgets/harness.dart' show FakeApi, FakeDb, offlineError;

void main() {
  // EF-CON / RG-CON-01: the queued body must match POST /me/consents (dossier 05):
  // the API refuses unknown fields with 422, so an extra field means no consent is ever stored.
  // (Cherry-picked from fix/ci-vague3 e5f49a3; uses a real in-memory LocalDb instead of FakeDb.)
  test('ConsentStore queues only contract fields, one record per change', () async {
    final db = await memoryLocalDb();
    final store = ConsentStore(db);

    await store.record({'cgu_confidentialite': true, 'messages_sms': false});
    await store.record({'cgu_confidentialite': true, 'messages_sms': true});

    final queued = await db.pendingActions();
    // 'messages_sms: false' on a scope never recorded is not a change: no implicit refusal queued.
    expect(queued, hasLength(2));
    for (final a in queued) {
      expect(a.payload['method'], 'POST');
      expect(a.payload['path'], '/me/consents');
      final body = Map<String, dynamic>.from(a.payload['body'] as Map);
      expect(body.keys.toSet(), {'id', 'scope', 'granted', 'text_version', 'channel'});
      expect(body['channel'], 'app');
    }
    expect([
      for (final a in queued) ((a.payload['body'] as Map)['scope'], (a.payload['body'] as Map)['granted'])
    ], [
      ('cgu_confidentialite', true),
      ('messages_sms', true),
    ]);
    expect(await store.load(), containsPair('messages_sms', true));
    await db.close();
  });

  // Dossier 05 §2: one POST /me/consents per real change (one scope toggled in E65 = one call).
  test('toggling one scope queues one POST, a revocation queues granted:false', () async {
    final db = await memoryLocalDb();
    final store = ConsentStore(db);
    // E65 sends the whole map: every scope false except the one just switched on.
    await store.record({for (final s in kConsentScopes) s: s == 'messages_sms'});
    expect(await db.pendingActions(), hasLength(1));
    await store.record({for (final s in kConsentScopes) s: false}); // revoke
    final bodies = [for (final a in await db.pendingActions()) Map<String, dynamic>.from(a.payload['body'] as Map)];
    expect(bodies, hasLength(2));
    expect(bodies.last['scope'], 'messages_sms');
    expect(bodies.last['granted'], false);
    await store.record({for (final s in kConsentScopes) s: false}); // unchanged
    expect(await db.pendingActions(), hasLength(2));
    await db.close();
  });

  // New phone: the server already holds consents granted elsewhere. They must be shown as
  // granted and never withdrawn by a toggle of another scope (EF-CON-01, RG-CON-01).
  test('new phone: server consents are adopted (newest per scope) and preserved by a toggle', () async {
    final db = await memoryLocalDb();
    final store = ConsentStore(db);
    final api = FakeApi((m, p, b) => {
          'data': [
            // newest first, as GET /me/consents
            {'scope': 'partage_veterinaire', 'granted': false},
            {'scope': 'cgu_confidentialite', 'granted': true},
            {'scope': 'partage_veterinaire', 'granted': true},
          ],
          'next_cursor': null,
        });
    expect(await store.refreshFromServer(api), isTrue);
    final shown = await store.load();
    expect(shown['cgu_confidentialite'], isTrue);
    expect(shown['partage_veterinaire'], isFalse);
    await store.record({...shown, 'messages_sms': true});
    final bodies = [for (final a in await db.pendingActions()) Map<String, dynamic>.from(a.payload['body'] as Map)];
    expect(bodies, hasLength(1));
    expect(bodies.single['scope'], 'messages_sms');
    expect(bodies.single['granted'], true);
    await db.close();
  });

  test('refreshFromServer: offline keeps the local copy; queued local changes win', () async {
    final db = await memoryLocalDb();
    final store = ConsentStore(db);
    await store.record({'messages_sms': true});
    expect(await store.refreshFromServer(FakeApi((m, p, b) => throw offlineError())), isFalse);
    // a change is still queued: the server copy (older) must not overwrite it
    final api = FakeApi((m, p, b) => {'data': <Map<String, dynamic>>[]});
    expect(await store.refreshFromServer(api), isFalse);
    expect(api.calls, isEmpty);
    expect((await store.load())['messages_sms'], isTrue);
    await db.close();
  });

  // The contract does not write the order of GET /me/consents: the latest is the greatest date.
  test('refreshFromServer: latest per scope by date (order-independent), follows next_cursor', () async {
    final db = await memoryLocalDb();
    final store = ConsentStore(db);
    final api = FakeApi((m, p, b) {
      final cursor = (b as Map?)?['cursor'];
      if (cursor == null) {
        return {
          'data': [
            // oldest first (ASC): a naive "first row wins" would adopt the old refusal
            {'scope': 'messages_sms', 'granted': false, 'created_at': '2026-01-01T00:00:00Z'},
            {'scope': 'messages_sms', 'granted': true, 'created_at': '2026-02-01T00:00:00Z'},
          ],
          'next_cursor': 'c2',
        };
      }
      return {
        'data': [
          {'scope': 'cgu_confidentialite', 'granted': true, 'granted_at': '2026-03-01T00:00:00Z'},
        ],
        'next_cursor': null,
      };
    });
    expect(await store.refreshFromServer(api), isTrue);
    expect(api.calls, hasLength(2));
    // Largest page of the API on every call (revue contrats v6 m2): 20 pages of 500 lines at most.
    expect([for (final c in api.calls) (c.$3 as Map)['limit']], [500, 500]);
    expect([for (final c in api.calls) (c.$3 as Map)['cursor']], [null, 'c2']);
    final shown = await store.load();
    expect(shown['messages_sms'], isTrue);
    expect(shown['cgu_confidentialite'], isTrue);
    expect(await store.isSynced(), isTrue);
    await db.close();
  });

  // Race: a toggle made while the GET is in flight is newer than the server's answer.
  test('refreshFromServer: a change made during the GET is not overwritten', () async {
    final db = await memoryLocalDb();
    final store = ConsentStore(db);
    final gate = Completer<void>();
    final api = FakeApi((m, p, b) async {
      await gate.future;
      return {
        'data': [
          {'scope': 'messages_sms', 'granted': false, 'created_at': '2026-01-01T00:00:00Z'}
        ],
        'next_cursor': null,
      };
    });
    final refresh = store.refreshFromServer(api);
    await Future<void>.delayed(Duration.zero);
    await store.record({'messages_sms': true}); // the farmer toggles meanwhile
    gate.complete();
    expect(await refresh, isFalse);
    expect((await store.load())['messages_sms'], isTrue);
    expect(await db.pendingActions(), hasLength(1));
    await db.close();
  });

  // POST and state in ONE transaction (LocalDb.setKvAndQueueAction): a failure writes neither, a retry
  // queues the change exactly once (atomicity on the real SQLite: test/core/local_db_kv_action_test.dart).
  test('record: transaction failure writes nothing, then retry queues the change exactly once', () async {
    final db = _Flaky(failTx: true);
    final store = ConsentStore(db);
    await expectLater(store.record({'cgu_confidentialite': true}), throwsStateError);
    expect(db.queued, isEmpty);
    expect((await store.load())['cgu_confidentialite'], isFalse);
    await store.record({'cgu_confidentialite': true});
    await store.record({'cgu_confidentialite': true}); // idempotent
    expect(db.queued, hasLength(1));
    expect((await store.load())['cgu_confidentialite'], isTrue);
  });

  // A POST queued without its state (installation updated from a version that wrote them separately):
  // the retry writes the state only, never a second POST.
  test('record: change already queued but state not written, then retry: still one POST', () async {
    final db = _Flaky();
    db.queued.add(('POST', '/me/consents', {'id': 'x', 'scope': 'messages_sms', 'granted': true, 'text_version': kConsentTextVersion, 'channel': 'app'}));
    final store = ConsentStore(db);
    expect((await store.load())['messages_sms'], isFalse);
    await store.record({'messages_sms': true});
    expect(db.queued, hasLength(1), reason: 'same change already queued: not queued again');
    expect((await store.load())['messages_sms'], isTrue);
  });

  test('record: grant, revoke, grant again before any sync queues the three changes', () async {
    final db = _Flaky();
    final store = ConsentStore(db);
    await store.record({'messages_sms': true});
    await store.record({'messages_sms': false});
    await store.record({'messages_sms': true});
    expect([for (final q in db.queued) (q.$3 as Map)['granted']], [true, false, true]);
  });

  test('refreshFromServer: a cursor that does not advance or endless pages are abandoned, not marked synced', () async {
    final db = await memoryLocalDb();
    final store = ConsentStore(db);
    final stuck = FakeApi((m, p, b) => {'data': <Map<String, dynamic>>[], 'next_cursor': 'same'});
    expect(await store.refreshFromServer(stuck), isFalse);
    var n = 0;
    final endless = FakeApi((m, p, b) => {'data': <Map<String, dynamic>>[], 'next_cursor': 'c${n++}'});
    expect(await store.refreshFromServer(endless), isFalse);
    expect(endless.calls.length, 20);
    expect(await store.isSynced(), isFalse);
    await db.close();
  });

  // EF-CON-01: every queued body is valid against ConsentDto of apps/api/openapi.json
  // (properties closed by the API's whitelist validation: an unknown field gives 422).
  test('queued POST /me/consents bodies match the OpenAPI ConsentDto schema', () async {
    final spec = jsonDecode(File('../api/openapi.json').readAsStringSync()) as Map<String, dynamic>;
    final dto = (spec['components'] as Map)['schemas']['ConsentDto'] as Map<String, dynamic>;
    final props = (dto['properties'] as Map).cast<String, Map<String, dynamic>>();
    final required = (dto['required'] as List).cast<String>();

    final db = await memoryLocalDb();
    await ConsentStore(db).record({for (final s in kConsentScopes) s: true});
    final queued = await db.pendingActions();
    expect(queued, hasLength(kConsentScopes.length));
    for (final a in queued) {
      final body = Map<String, dynamic>.from(a.payload['body'] as Map);
      expect(props.keys, containsAll(body.keys), reason: 'unknown field sent: $body');
      expect(body.keys, containsAll(required));
      expect(body['granted'], isA<bool>());
      expect(body['text_version'], isA<String>());
      for (final e in body.entries) {
        final enumValues = props[e.key]!['enum'];
        if (enumValues != null) expect(enumValues, contains(e.value), reason: e.key);
      }
      expect(body['id'], matches(RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')));
    }
    await db.close();
  });
}

/// The first transaction (state + POST) fails without writing anything, then behaves like the fake database.
class _Flaky extends FakeDb {
  _Flaky({this.failTx = false});
  bool failTx;

  @override
  Future<void> setKvAndQueueAction(String key, String? value, String method, String path,
      [Map<String, dynamic>? body]) async {
    if (failTx) {
      failTx = false;
      throw StateError('disk full');
    }
    return super.setKvAndQueueAction(key, value, method, path, body);
  }
}
