// AppSession.setFarm(clearKv:) writes the session kv and erases the onboarding draft in ONE SQLite transaction
// (fix/P2-v6-mobile-socle2): a kill never leaves the farm set with its draft, nor the draft gone without the farm.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/session/session.dart';
import 'package:sqflite_common_ffi/sqflite_ffi.dart';

import 'fake_secure_storage.dart';

void main() {
  late Database raw;
  late LocalDb db;
  late AppSession session;

  setUp(() async {
    sqfliteFfiInit();
    raw = await databaseFactoryFfi.openDatabase(inMemoryDatabasePath, options: OpenDatabaseOptions(singleInstance: false));
    db = await LocalDb.forTesting(raw);
    session = AppSession(db, TokenStore(FakeSecureStorage()));
    await session.load();
    await db.setKv('farm_setup_draft', jsonEncode({'farm_id': 'f1'}));
  });

  tearDown(() => db.close());

  Future<String?> storedFarm() async => (await db.getKvJson('session'))?['farm_id'] as String?;

  test('farm set and draft erased together', () async {
    await session.setFarm('f1', clearKv: const ['farm_setup_draft']);
    expect(await storedFarm(), 'f1');
    expect(await db.getKv('farm_setup_draft'), isNull);
    expect(session.farmId, 'f1');
  });

  test('an error after the session write (while erasing the draft) writes nothing', () async {
    // The session row is written first in the transaction; the deletion of the draft then fails.
    await raw.execute("CREATE TRIGGER no_draft_delete BEFORE DELETE ON kv WHEN OLD.key = 'farm_setup_draft' "
        "BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    await expectLater(session.setFarm('f1', clearKv: const ['farm_setup_draft']), throwsA(anything));
    expect(await storedFarm(), isNull, reason: 'session kv rolled back');
    expect(await db.getKv('farm_setup_draft'), isNotNull, reason: 'draft kept: the next launch reuses its farm id');
    expect(session.farmId, isNull, reason: 'memory follows the database');
    await raw.execute('DROP TRIGGER no_draft_delete');
    await session.setFarm('f1', clearKv: const ['farm_setup_draft']);
    expect(await storedFarm(), 'f1');
    expect(await db.getKv('farm_setup_draft'), isNull);
  });

  test('setKvAll: several keys, null deletes, one change notification', () async {
    final seen = <String>[];
    final sub = db.changes.listen(seen.add);
    await db.setKvAll({'a': '1', 'b': '2', 'farm_setup_draft': null});
    await Future<void>.delayed(Duration.zero);
    expect([await db.getKv('a'), await db.getKv('b'), await db.getKv('farm_setup_draft')], ['1', '2', null]);
    expect(seen, ['kv']);
    await sub.cancel();
  });
}
