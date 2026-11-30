// LocalDb.setKvAndQueueAction (requests.md, feat/P0-v5-mobile-ecrans-fix contre-revue B1): the kv and the
// queued REST call are written in ONE SQLite transaction. Real schema on an in-memory SQLite (ADR-004).
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';

import 'memory_db.dart';

void main() {
  test('both written: kv and the queued action, one change notification each', () async {
    final db = await memoryLocalDb();
    final seen = <String>[];
    final sub = db.changes.listen(seen.add);
    await db.setKvAndQueueAction('k', 'v1', 'POST', '/x', {'a': 1});
    await Future<void>.delayed(Duration.zero);
    expect(await db.getKv('k'), 'v1');
    final queued = await db.pendingActions();
    expect(queued.single.payload, {'method': 'POST', 'path': '/x', 'body': {'a': 1}});
    expect(seen, containsAll(['kv', 'outbox']));
    // null value deletes the key, still with its action; no body is allowed
    await db.setKvAndQueueAction('k', null, 'DELETE', '/x');
    expect(await db.getKv('k'), isNull);
    expect([for (final a in await db.pendingActions()) a.payload], [
      {'method': 'POST', 'path': '/x', 'body': {'a': 1}},
      {'method': 'DELETE', 'path': '/x'},
    ]);
    await sub.cancel();
    await db.close();
  });

  test('an error between the two writes (after the kv, while queueing) writes nothing', () async {
    final db = await memoryLocalDb();
    await db.setKv('k', 'before');
    // The kv is written first inside the transaction; the body cannot be encoded, so queueing throws.
    await expectLater(
      db.setKvAndQueueAction('k', 'after', 'POST', '/x', {'when': DateTime(2026)}),
      throwsA(isA<JsonUnsupportedObjectError>()),
    );
    expect(await db.getKv('k'), 'before', reason: 'kv rolled back');
    expect(await db.pendingActions(), isEmpty);
    expect(await db.pendingCount(), 0);
    // a new key is not created either
    await expectLater(db.setKvAndQueueAction('new', 'v', 'POST', '/x', {'when': DateTime(2026)}), throwsA(anything));
    expect(await db.getKv('new'), isNull);
    // the database is still usable afterwards
    await db.setKvAndQueueAction('k', 'after', 'POST', '/x');
    expect(await db.getKv('k'), 'after');
    expect(await db.pendingActions(), hasLength(1));
    await db.close();
  });
}
