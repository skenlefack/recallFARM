import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/features/onboarding/consents_screen.dart';

import '../core/memory_db.dart';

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
    expect(queued, hasLength(3));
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
      ('messages_sms', false),
      ('messages_sms', true),
    ]);
    expect(await store.load(), containsPair('messages_sms', true));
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
