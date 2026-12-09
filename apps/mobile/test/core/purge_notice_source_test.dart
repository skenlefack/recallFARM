// MS-09 (lot P1.4 vague 3, Q-MOBFIN-E01) : source of the purge notice. `GET /v1/me` -> `purge_notice`
// (`PurgeNoticeView | null`, docs/contracts/inscription-essai.openapi.json 0.5.0, `x-purge-notice-source.mobile`) : the
// last value read is kept in kv (shown offline at each opening), erased when the server answers null.
import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/session/purge_notice_source.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';

import '../widgets/harness.dart';
import 'memory_db.dart';

const _run = '0b6c1f3e-8d2a-4c5e-9f10-2a3b4c5d6e7f';
const _run2 = '1c7d2a4f-9e3b-4d6f-a021-3b4c5d6e7f80';
const _notice = {'run_id': _run, 'delete_not_before': '2027-01-08'};

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('PurgeNoticeView.fromJson (PurgeNoticeView of the contract)', () {
    test('valid view', () {
      final v = PurgeNoticeView.fromJson(_notice)!;
      expect(v.runId, _run);
      expect(v.deleteNotBefore, '2027-01-08');
      expect(v.toJson(), _notice);
      expect(v, PurgeNoticeView.fromJson(Map<String, dynamic>.from(_notice)));
    });

    test('null, not a map, run_id not a UUID v4, bad date or missing field: no notice', () {
      expect(PurgeNoticeView.fromJson(null), isNull);
      expect(PurgeNoticeView.fromJson('x'), isNull);
      expect(PurgeNoticeView.fromJson({'run_id': 'abc', 'delete_not_before': '2027-01-08'}), isNull);
      expect(PurgeNoticeView.fromJson({'run_id': _run.toUpperCase(), 'delete_not_before': '2027-01-08'}), isNull);
      expect(PurgeNoticeView.fromJson({'run_id': _run, 'delete_not_before': '08/01/2027'}), isNull);
      expect(PurgeNoticeView.fromJson({'run_id': _run, 'delete_not_before': '2027-02-30'}), isNull);
      expect(PurgeNoticeView.fromJson({'run_id': _run}), isNull);
    });
  });

  group('PurgeNoticeSource (kv)', () {
    late LocalDb db;
    late PurgeNoticeSource source;
    setUp(() async {
      db = await memoryLocalDb();
      source = PurgeNoticeSource(db);
    });
    tearDown(() => db.close());

    test('value: stored and read back', () async {
      expect(await source.read(), isNull);
      await source.applyMe({'id': 'u', 'purge_notice': _notice});
      expect(await source.read(), PurgeNoticeView.fromJson(_notice));
      expect(jsonDecode((await db.getKv(PurgeNoticeSource.kvKey))!), _notice);
    });

    test('null: the stored notice is erased', () async {
      await source.applyMe({'purge_notice': _notice});
      await source.applyMe({'purge_notice': null});
      expect(await source.read(), isNull);
      expect(await db.getKv(PurgeNoticeSource.kvKey), isNull);
    });

    test('field absent (server before 0.5.0): the stored value is left as it is', () async {
      await source.applyMe({'purge_notice': _notice});
      await source.applyMe({'id': 'u'});
      expect(await source.read(), PurgeNoticeView.fromJson(_notice));
    });

    test('invalid value: erased, never shown nor acknowledged', () async {
      await source.applyMe({'purge_notice': _notice});
      await source.applyMe({'purge_notice': {'run_id': 'not-a-uuid', 'delete_not_before': '2027-01-08'}});
      expect(await source.read(), isNull);
    });

    test('a new run replaces the previous one; the same value does not write again', () async {
      await source.applyMe({'purge_notice': _notice});
      var writes = 0;
      final sub = db.changes.where((t) => t == 'kv').listen((_) => writes++);
      await source.applyMe({'purge_notice': _notice});
      await Future<void>.delayed(Duration.zero);
      expect(writes, 0);
      await source.applyMe({'purge_notice': {'run_id': _run2, 'delete_not_before': '2027-01-09'}});
      await Future<void>.delayed(Duration.zero);
      expect(writes, 1);
      expect((await source.read())!.runId, _run2);
      await sub.cancel();
    });

    test('corrupt kv value: read as no notice', () async {
      await db.setKv(PurgeNoticeSource.kvKey, '{not json');
      expect(await source.read(), isNull);
    });

    test('sign-out wipe: the next person sees no notice', () async {
      await source.applyMe({'purge_notice': _notice});
      await db.wipeUserData();
      expect(await source.read(), isNull);
    });
  });

  group('sync engine: GET /me feeds the source', () {
    late LocalDb db;
    Map<String, dynamic>? purge = _notice;
    var withField = true;

    Map<String, dynamic> handler(String m, String p, Object? b) {
      if (p == '/sync/pull') return {'changes': [], 'server_version': 1, 'has_more': false};
      if (p == '/me') return {'id': 'u', if (withField) 'purge_notice': purge};
      return {};
    }

    SyncEngine engine(FakeApi api, {bool online = true}) => SyncEngine(
          db: db,
          api: api,
          session: FakeSession(),
          connectivity: FakeConnectivity(isOnline: online),
          params: ParamsRepository(db, api),
          entitlements: FakeEntitlements(),
        );

    setUp(() async {
      db = await memoryLocalDb();
      purge = _notice;
      withField = true;
    });
    tearDown(() => db.close());

    test('value from /me, kept offline, erased by a later null', () async {
      final e1 = engine(FakeApi(handler));
      expect(await e1.sync(manual: true), isTrue);
      e1.dispose();
      expect(await PurgeNoticeSource(db).read(), PurgeNoticeView.fromJson(_notice));

      // Offline opening: no request, the notice is still there.
      final offlineApi = FakeApi(handler);
      final e2 = engine(offlineApi, online: false);
      expect(await e2.sync(), isFalse);
      e2.dispose();
      expect(offlineApi.calls, isEmpty);
      expect(await PurgeNoticeSource(db).read(), PurgeNoticeView.fromJson(_notice));

      purge = null; // trial started, notice over
      final e3 = engine(FakeApi(handler));
      expect(await e3.sync(manual: true), isTrue);
      e3.dispose();
      expect(await PurgeNoticeSource(db).read(), isNull);
    });

    test('first cycle of an opening reads /me even within the 6 h window; the next cycles do not', () async {
      final e1 = engine(FakeApi(handler));
      expect(await e1.sync(), isTrue);
      e1.dispose();
      purge = null;
      final api = FakeApi(handler);
      final e2 = engine(api); // new process (opening), /me read less than 6 h ago
      expect(await e2.sync(), isTrue);
      expect(api.count('GET', '/me'), 1);
      expect(await PurgeNoticeSource(db).read(), isNull);
      expect(await e2.sync(), isTrue);
      expect(api.count('GET', '/me'), 1, reason: 'same opening: the 6 h window applies');
      e2.dispose();
    });
  });

  group('purgeNoticeProvider', () {
    test('emits the stored notice, follows /me updates and the sign-out wipe', () async {
      final db = await memoryLocalDb();
      final container = ProviderContainer(overrides: [localDbProvider.overrideWithValue(db)]);
      addTearDown(() async {
        container.dispose();
        await db.close();
      });
      final seen = <PurgeNoticeView?>[];
      container.listen(purgeNoticeProvider, (_, next) {
        if (next.hasValue) seen.add(next.value);
      }, fireImmediately: true);
      await container.read(purgeNoticeProvider.future);
      expect(container.read(purgeNoticeProvider).value, isNull);

      await PurgeNoticeSource(db).applyMe({'purge_notice': _notice});
      await pumpEventQueue();
      expect(container.read(purgeNoticeProvider).value, PurgeNoticeView.fromJson(_notice));

      await db.setKv('other.key', '1'); // another kv write: same value, nothing new emitted
      await pumpEventQueue();

      await db.wipeUserData();
      await pumpEventQueue();
      expect(container.read(purgeNoticeProvider).value, isNull);
      expect(seen, [null, PurgeNoticeView.fromJson(_notice), null]);
    });
  });
}
