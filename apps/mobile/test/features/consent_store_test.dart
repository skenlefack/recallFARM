import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/features/onboarding/consents_screen.dart';

import '../core/memory_db.dart';
import '../widgets/harness.dart' show FakeApi, offlineError;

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
