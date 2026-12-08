// D3 (revue de securite v7, EF-CON-02): farms no longer shared are purged from the encrypted local store at each
// pull (`revoked_farm_ids`), their queued calls are dropped, the active farm switches; a change refused because
// the owner deleted the row (409 DELETED) is shown in Settings and never resent; the vétérinaire is not offered
// stock. Real SQLite in memory (same schema and SQL as the phone, ADR-004).
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/data/farm_access.dart';
import 'package:recallfarm/core/data/models.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/session/session.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';

import '../widgets/harness.dart';
import 'fake_secure_storage.dart';
import 'memory_db.dart';

const _fA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; // shared by another owner, then revoked
const _fB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'; // shared by another owner, still visible
const _fOwn = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'; // owned by the user
const _fNew = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'; // created on this phone, owner unknown yet

/// Raw Dio of the API answers a one-entry manifest (as in sync_engine_test.dart).
class _Adapter implements HttpClientAdapter {
  @override
  void close({bool force = false}) {}
  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? c) async =>
      ResponseBody.fromString(jsonEncode([{'pack': 'global.g', 'version': '1.0.0'}]), 200, headers: {
        Headers.contentTypeHeader: ['application/json']
      });
}

class _DioApi extends FakeApi {
  _DioApi(super.handler);

  /// MS-06: queued actions are replayed with `X-RF-Replay: 1` (header tested in sync_held_test); recorded as `send`.
  @override
  Future<Map<String, dynamic>> replay(String method, String path, [Object? body]) => send(method, path, body);
  final Dio _dio = Dio()..httpClientAdapter = _Adapter();
  @override
  Dio get dio => _dio;
}

/// Rows of the farm [farm] in every synced table (+ one act linked only by its subject).
Future<void> _seedFarm(LocalDb db, String farm, {required String? owner, required String created, String p = 'x'}) async {
  Future<void> pulled(String table, Map<String, dynamic> data) =>
      db.applyRemote(table, data, syncVersion: 1);
  await pulled('farms', {'id': farm, 'name': 'Ferme $p', if (owner != null) 'owner_id': owner, 'created_at': created});
  await pulled('batches', {'id': '$p-b1', 'farm_id': farm, 'name': 'Lot', 'start_date': '2026-01-01'});
  await pulled('dogs', {'id': '$p-d1', 'farm_id': farm, 'name': 'Rex'});
  await pulled('daily_logs', {'id': '$p-l1', 'farm_id': farm, 'subject_id': '$p-b1', 'log_date': '2026-01-02'});
  await pulled('health_events', {'id': '$p-h1', 'farm_id': farm, 'subject_id': '$p-d1', 'event_date': '2026-01-03'});
  await pulled('health_events', {'id': '$p-h2', 'subject_id': '$p-d1', 'event_date': '2026-01-04'}); // no farm_id
  await pulled('tasks', {'id': '$p-t1', 'farm_id': farm, 'due_date': '2026-01-05'});
  await pulled('stock_movements', {'id': '$p-s1', 'farm_id': farm, 'movement_date': '2026-01-06'});
  await pulled('sales', {'id': '$p-v1', 'farm_id': farm, 'sale_date': '2026-01-07'});
  await pulled('expenses', {'id': '$p-e1', 'farm_id': farm, 'expense_date': '2026-01-08'});
  await pulled('reminders', {'id': '$p-r1', 'farm_id': farm, 'subject_id': '$p-d1', 'due_date': '2026-02-01'});
  await pulled('alerts', {'id': '$p-a1', 'farm_id': farm, 'opened_at': '2026-01-09'});
  // unsent local writes and queued calls about this farm
  await db.saveLocal('batches', {'id': '$p-b2', 'farm_id': farm, 'name': 'Lot local'});
  await db.saveLocal('health_events', {'id': '$p-h3', 'subject_id': '$p-b1', '_local': {'farm_id': farm}, 'event_date': '2026-01-10'});
  await db.queueAction('POST', '/reminders/$p-r1/confirm', {'health_event': {'subject_id': '$p-d1'}});
  await db.queueAction('POST', '/alerts/$p-a1/ack', {'note': 'vu'});
  await db.setKv('live.$farm', '{}');
  await db.setKv('params_manifest:$farm', '[]');
}

Future<int> _rowsOf(LocalDb db, String farm, String p) async {
  var n = 0;
  for (final t in kSyncedEntities) {
    for (final r in await db.list(t, includeDeleted: true)) {
      if (r['id'] == farm || r['farm_id'] == farm || r['id'].toString().startsWith('$p-')) n++;
    }
  }
  return n;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late LocalDb db;

  setUp(() async {
    db = await memoryLocalDb();
    await _seedFarm(db, _fA, owner: 'owner-a', created: '2026-01-01T00:00:00Z', p: 'a');
    await _seedFarm(db, _fB, owner: 'owner-b', created: '2026-01-03T00:00:00Z', p: 'b');
    await _seedFarm(db, _fOwn, owner: kUserId, created: '2026-01-02T00:00:00Z', p: 'o');
    await db.saveLocal('farms', {'id': _fNew, 'name': 'Ferme locale'});
    await db.queueAction('POST', '/me/consents', {'scope': 'messages_sms', 'granted': true});
  });

  tearDown(() => db.close());

  test('a revoked farm is purged entirely: rows of every table, its subjects\' acts, unsent writes, kv keys', () async {
    expect(await _rowsOf(db, _fA, 'a'), 14);
    expect(await db.purgeFarms({_fA}, ownerUserId: kUserId), {_fA});
    expect(await _rowsOf(db, _fA, 'a'), 0);
    expect(await db.getKv('live.$_fA'), isNull);
    expect(await db.getKv('params_manifest:$_fA'), isNull);
    // the other farms are untouched
    expect(await _rowsOf(db, _fB, 'b'), 14);
    expect(await _rowsOf(db, _fOwn, 'o'), 14);
    expect(await db.getKv('live.$_fB'), '{}');
  });

  test('a farm owned by the user, or created on this phone, is never purged', () async {
    expect(await db.purgeFarms({_fOwn, _fNew}, ownerUserId: kUserId), isEmpty);
    expect(await _rowsOf(db, _fOwn, 'o'), 14);
    expect(await db.get('farms', _fNew), isNotNull);
    final pendingOwn = [for (final e in await db.pendingChanges()) e.entityId];
    expect(pendingOwn, containsAll(['o-b2', 'o-h3', _fNew]));
  });

  test('the queued calls and unsent changes of the revoked farm are dropped, not sent; the others stay', () async {
    await db.purgeFarms({_fA}, ownerUserId: kUserId);
    final actions = [for (final a in await db.pendingActions()) a.payload['path']];
    expect(actions, isNot(contains('/reminders/a-r1/confirm')));
    expect(actions, isNot(contains('/alerts/a-a1/ack')));
    expect(actions, containsAll(['/me/consents', '/reminders/b-r1/confirm', '/alerts/b-a1/ack', '/reminders/o-r1/confirm']));
    final changes = [for (final e in await db.pendingChanges()) e.entityId];
    expect(changes.where((id) => id.startsWith('a-')), isEmpty);
    expect(changes, containsAll(['b-b2', 'b-h3', 'o-b2', 'o-h3']));
  });

  test('a queued call whose body lists a subject of the revoked farm is dropped too', () async {
    await db.queueAction('POST', '/batch-acts', {'items': [{'subject_id': 'a-b1'}]});
    await db.queueAction('POST', '/batch-acts', {'items': [{'subject_id': 'b-b1'}]});
    await db.purgeFarms({_fA}, ownerUserId: kUserId);
    final bodies = [for (final a in await db.pendingActions()) if (a.payload['path'] == '/batch-acts') a.payload['body']];
    expect(bodies, [{'items': [{'subject_id': 'b-b1'}]}]);
  });

  test('AppSession.clearFarm: no active farm, persisted', () async {
    final s = AppSession(db, TokenStore(FakeSecureStorage()));
    await s.load();
    await s.setFarm(_fA);
    await s.clearFarm();
    expect(s.farmId, isNull);
    expect((await db.getKvJson('session'))?['farm_id'], isNull);
  });

  test('m3: the same list at the next pull deletes nothing, returns nothing and notifies nothing', () async {
    expect(await db.purgeFarms({_fA}, ownerUserId: kUserId), {_fA});
    final seen = <String>[];
    final sub = db.changes.listen(seen.add);
    expect(await db.purgeFarms({_fA}, ownerUserId: kUserId), isEmpty);
    await Future<void>.delayed(Duration.zero);
    expect(seen, isEmpty);
    await sub.cancel();
    expect(await _rowsOf(db, _fA, 'a'), 0);
    expect(await _rowsOf(db, _fB, 'b'), 14);
  });

  test('m1: cached certificates of its acts and reminder overrides of its subjects go in the same purge', () async {
    for (final e in ['a-h1', 'a-h2', 'a-h3', 'b-h1']) {
      await db.setKv('cert.$e', '{"qr":"x"}');
    }
    await db.setKvJson(kReminderOverridesKey, {
      'a-d1:rage_1': {'snoozed_until': '2026-03-01'},
      'a-b1:newcastle_1': {'cancelled': true},
      'b-d1:rage_1': {'snoozed_until': '2026-03-02'},
    });
    await db.purgeFarms({_fA}, ownerUserId: kUserId);
    for (final e in ['a-h1', 'a-h2', 'a-h3']) {
      expect(await db.getKv('cert.$e'), isNull, reason: e);
    }
    expect(await db.getKv('cert.b-h1'), isNotNull);
    expect(await db.getKvJson(kReminderOverridesKey), {
      'b-d1:rage_1': {'snoozed_until': '2026-03-02'},
    });
  });


  group('SyncEngine', () {
    late FakeSession session;
    late SyncEngine engine;
    late List<Map<String, dynamic>> pushes;
    var revoked = <String>[];
    Map<String, dynamic> push = const {'applied': [], 'conflicts': [], 'rejected': []};

    setUp(() {
      session = FakeSession()..farmId = _fA;
      pushes = [];
      revoked = [];
      push = const {'applied': [], 'conflicts': [], 'rejected': []};
      final api = _DioApi((m, p, b) {
        if (p == '/sync/push') {
          pushes.add(Map<String, dynamic>.from(b as Map));
          return push;
        }
        if (p == '/sync/pull') return {'changes': [], 'server_version': 9, 'has_more': false, 'revoked_farm_ids': revoked};
        if (p == '/me') return {'entitlements': {'plan': 'free'}};
        return {};
      });
      engine = SyncEngine(
          db: db, api: api, session: session, connectivity: FakeConnectivity(isOnline: true), params: ParamsRepository(db, api), entitlements: FakeEntitlements());
    });

    tearDown(() async {
      await engine.idle();
      engine.dispose();
    });

    test('active farm revoked: purged, the session switches to the first other farm, the user is told', () async {
      revoked = [_fA];
      await engine.applyRevocations({_fA});
      expect(await db.get('farms', _fA), isNull);
      expect(session.farmId, _fOwn, reason: 'oldest remaining farm (created 2026-01-02)');
      final r = engine.lastRevocation!;
      expect([r.farmName, r.switchedTo, r.switchedToName], ['Ferme a', _fOwn, 'Ferme o']);
    });

    test('pull with revoked_farm_ids: purge during the sync; every other farm revoked too: no active farm', () async {
      // the queued calls of A are never sent
      revoked = [_fA, _fB];
      await db.purgeFarms({_fOwn}, ownerUserId: 'someone-else'); // remove the owned farm for this case
      await db.removeLocalRow('farms', _fNew);
      expect(await engine.sync(manual: true), isTrue);
      expect(await db.list('farms'), isEmpty);
      expect(session.farmId, isNull);
      expect(session.farmCleared, 1);
      expect(engine.lastRevocation!.switchedTo, isNull);
      // a second pull with the same list changes nothing and tells nothing new
      final seq = engine.lastRevocation!.seq;
      expect(await engine.sync(manual: true), isTrue);
      expect(engine.lastRevocation!.seq, seq);
    });

    test('m3: a second pull with the same id notifies nothing and switches nothing', () async {
      await engine.applyRevocations({_fA});
      final seq = engine.lastRevocation!.seq;
      var notified = 0;
      void count() => notified++;
      engine.addListener(count);
      final dbChanges = <String>[];
      final sub = db.changes.listen(dbChanges.add);
      session.farms.clear();
      await engine.applyRevocations({_fA});
      await Future<void>.delayed(Duration.zero);
      expect(notified, 0);
      expect(dbChanges, isEmpty);
      expect(session.farms, isEmpty, reason: 'no new switch');
      expect(engine.lastRevocation!.seq, seq);
      engine.removeListener(count);
      await sub.cancel();
    });

    test('m3: the active farm is revoked and already absent (earlier purge, switch not done): switch now', () async {
      await db.purgeFarms({_fA}, ownerUserId: kUserId);
      session.farmId = _fA;
      await engine.applyRevocations({_fA});
      expect(session.farmId, _fOwn);
      expect(engine.lastRevocation!.farmName, '', reason: 'name unknown: the app says « a farm »');
    });

    test('a revoked farm that is not the active one: purged, the session stays', () async {
      session.farmId = _fB;
      await engine.applyRevocations({_fA});
      expect(session.farmId, _fB);
      expect(engine.lastRevocation, isNull);
    });

    test('409 DELETED: local copy removed, entry shown as refused, never resent (no loop), even after Retry', () async {
      await db.purgeFarms({_fA}, ownerUserId: kUserId);
      push = {
        'applied': [],
        'conflicts': [],
        'rejected': [
          {
            'id': 'b-b2',
            'error': {'code': 'CONFLICT', 'message': 'Cette ligne a été supprimée', 'details': {'rule': 'DELETED'}},
          },
          {
            'id': 'b-h3',
            'error': {'code': 'FORBIDDEN', 'message': 'Votre rôle ne permet pas de décompter le stock'},
          },
        ],
      };
      session.farmId = _fB;
      await engine.sync(manual: true);
      expect(await db.get('batches', 'b-b2'), isNull, reason: 'local copy deleted');
      final rejected = {for (final e in await db.rejectedEntries()) e.entityId: e};
      expect(rejected['b-b2']!.status, 'deleted');
      expect(rejected['b-b2']!.lastError, 'Supprimé par le propriétaire : cette modification n\'a pas été envoyée.');
      expect(rejected['b-h3']!.status, 'rejected');
      expect(rejected['b-h3']!.lastError, 'FORBIDDEN: Votre rôle ne permet pas de décompter le stock');
      await db.retryRejected();
      push = const {'applied': [], 'conflicts': [], 'rejected': []};
      pushes.clear();
      await engine.sync(manual: true);
      final sent = [for (final p in pushes) for (final c in p['changes'] as List) (c as Map)['id']];
      expect(sent, isNot(contains('b-b2')));
      expect(sent, contains('b-h3'), reason: 'an ordinary refusal can still be retried');
      expect((await db.rejectedEntries()).where((e) => e.entityId == 'b-b2'), hasLength(1));
    });
  });

  test('rejectionText: CODE: message (Settings recognises RG-CON-01:), else code, else message, else raw', () {
    expect(SyncEngine.rejectionText({'code': 'X', 'message': 'Texte'}), 'X: Texte');
    expect(SyncEngine.rejectionText({'code': 'X'}), 'X');
    expect(SyncEngine.rejectionText({'message': 'Texte'}), 'Texte');
    expect(SyncEngine.rejectionText('brut'), 'brut');
    expect(SyncEngine.rejectionText(null), 'rejected');
  });

  test('canWriteFinance: the vétérinaire of the farm organisation is not offered stock; owner and others are', () {
    final shared = Farm({'id': _fA, 'owner_id': 'owner-a', 'organisation_id': 'org1'});
    final vet = [{'organisation_id': 'org1', 'role': 'veterinaire'}];
    expect(canWriteFinance(shared, userId: kUserId, memberships: vet), isFalse);
    expect(canWriteFinance(shared, userId: kUserId, memberships: [{'organisation_id': 'org1', 'role': 'agent'}]), isTrue);
    expect(canWriteFinance(shared, userId: kUserId, memberships: [{'organisation_id': 'org2', 'role': 'veterinaire'}]), isTrue);
    expect(canWriteFinance(Farm({'id': _fOwn, 'owner_id': kUserId, 'organisation_id': 'org1'}), userId: kUserId, memberships: vet), isTrue);
    expect(canWriteFinance(Farm({'id': _fNew, 'organisation_id': 'org1'}), userId: kUserId, memberships: vet), isTrue);
    expect(canWriteFinance(null, userId: kUserId, memberships: vet), isTrue);
  });
}
