// MS-06 and MS-03 (lot P1.4, D-11 point 4, revue M-1 ; contract x-read-only-policy.replay, SyncHeldEntryView):
// queued actions are replayed with `X-RF-Replay: 1`; a 403 SUB-READ-ONLY action and a change returned in `held[]` of
// /sync/push are HELD (never rejected, no attempt counted, not resent) and released after a payment or a trial.
import 'dart:convert';
import 'dart:io' show gzip;

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/core/params/entitlement_engine.dart' show FarmGrants;
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/session/session.dart';
import 'package:recallfarm/core/sync/connectivity_service.dart';
import 'package:recallfarm/core/sync/held_entries.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';

import 'entitlements_fixtures.dart' show grant;
import 'memory_db.dart';

typedef _Req = ({String method, String path, Map<String, dynamic> headers, Object? body});
typedef _Res = (int, Object?);

/// Scripted server behind a REAL ApiClient: [handler] answers each request; every request is recorded.
class _Server implements HttpClientAdapter {
  _Server(this.handler);
  _Res? Function(_Req r) handler;
  final List<_Req> requests = [];

  List<_Req> to(String suffix) => requests.where((r) => r.path.endsWith(suffix)).toList();

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? c) async {
    final bytes = <int>[];
    if (s != null) {
      await for (final chunk in s) {
        bytes.addAll(chunk);
      }
    }
    Object? body;
    if (bytes.isNotEmpty) {
      final raw = o.headers['Content-Encoding'] == 'gzip' ? gzip.decode(bytes) : bytes;
      body = jsonDecode(utf8.decode(raw));
    }
    final r = (method: o.method, path: o.uri.path, headers: Map<String, dynamic>.from(o.headers), body: body);
    requests.add(r);
    final (status, payload) = handler(r) ?? _default(r);
    return ResponseBody.fromString(jsonEncode(payload), status, headers: {
      Headers.contentTypeHeader: ['application/json'],
    });
  }

  static _Res _default(_Req r) {
    if (r.path.endsWith('/sync/push')) {
      final changes = (r.body! as Map)['changes'] as List;
      return (200, {
        'applied': [for (final c in changes) {'id': (c as Map)['id'], 'sync_version': 1}],
        'conflicts': [],
        'rejected': [],
      });
    }
    if (r.path.endsWith('/sync/pull')) return (200, {'changes': [], 'server_version': 1, 'has_more': false});
    if (r.path.endsWith('/me')) return (200, <String, dynamic>{});
    if (r.method == 'POST') return (200, {'ok': true});
    return (404, {'error': {'code': 'NOT_FOUND', 'message': 'absent'}});
  }

  @override
  void close({bool force = false}) {}
}

/// Rights whose state the test changes.
class _Ent extends ChangeNotifier implements EntitlementsService {
  _Ent(this.current);
  EntitlementState current;
  @override
  EntitlementState get state => current;
  @override
  bool has(String feature) => current.has(feature);
  @override
  Future<void> update(Map<String, dynamic>? entitlements) async {}
  @override
  List<int>? get publicKey => const [1];
  @override
  Future<void> setPublicKey(List<int> k, {String? kid}) async {}
  @override
  bool get needsKeyRefresh => false;
  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError('${invocation.memberName}');
}

const _readOnly = EntitlementState(
  plan: 'p1',
  features: {},
  quotas: {},
  status: 'lecture_seule',
  verified: true,
  readOnly: true,
  readOnlyReason: 'essai_termine',
);
const _trial = EntitlementState(plan: 'p1', features: {}, quotas: {}, status: 'essai', verified: true);

Map<String, dynamic> _readOnlyError([String reason = 'essai_termine']) => {
      'error': {
        'code': 'PLAN_REQUIRED',
        'message': 'Lecture seule',
        'details': {'rule': 'SUB-READ-ONLY', 'reason': reason, 'read_only_since': '2026-12-01T00:00:00Z', 'scope': 'compte'},
      }
    };


const _farm = '11111111-1111-4111-8111-111111111111';
const _b1 = '33333333-3333-4333-8333-333333333331';
const _b2 = '33333333-3333-4333-8333-333333333332';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  late LocalDb db;
  late _Server server;
  late _Ent ent;
  late SyncEngine engine;

  Future<void> build({EntitlementState state = _readOnly}) async {
    db = await memoryLocalDb();
    final tokens = TokenStore();
    await tokens.save(access: 'a', refresh: 'r');
    final session = AppSession(db, tokens);
    await session.load();
    await session.signedIn(userId: 'u1', phone: '+237690000001');
    final api = ApiClient(tokens: tokens, baseUrl: 'https://api.test/v1');
    server = _Server((_) => null);
    api.dio.httpClientAdapter = server;
    ent = _Ent(state);
    engine = SyncEngine(
      db: db,
      api: api,
      session: session,
      connectivity: ConnectivityService(),
      params: ParamsRepository(db, api),
      entitlements: ent,
    );
  }

  tearDown(() async {
    await engine.idle();
    engine.dispose();
    await db.close();
  });

  group('MS-06 queued actions', () {
    test('every queued action is replayed with X-RF-Replay: 1', () async {
      await build(state: _trial);
      await db.queueAction('POST', '/reminders/r1/confirm', {'a': 1});
      await db.queueAction('POST', '/alerts/a1/ack');
      expect(await engine.sync(), isTrue);
      final calls = [...server.to('/reminders/r1/confirm'), ...server.to('/alerts/a1/ack')];
      expect(calls, hasLength(2));
      for (final c in calls) {
        expect(c.headers['X-RF-Replay'], '1');
      }
      expect(server.to('/me').single.headers.containsKey('X-RF-Replay'), isFalse, reason: 'only replays carry it');
      expect(await db.pendingCount(), 0);
    });

    test('403 SUB-READ-ONLY: held (not rejected, no attempt), not resent, the cycle succeeds', () async {
      await build();
      server.handler = (r) => r.path.endsWith('/reminders/r1/snooze') ? (403, _readOnlyError()) : null;
      await db.queueAction('POST', '/reminders/r1/snooze', {'days': 2});
      expect(await engine.sync(), isTrue, reason: 'a held action is not a failure');
      expect(await db.rejectedEntries(), isEmpty);
      expect(await db.pendingCount(), 0);
      final held = await db.heldEntries();
      expect(held, hasLength(1));
      expect(held.single.attempts, 0);
      expect(held.single.status, kOutboxHeld);
      final view = HeldEntry.fromOutbox(held.single);
      expect(view.isAction, isTrue);
      expect(view.path, '/reminders/r1/snooze');
      expect(view.reason, 'essai_termine');
      expect(engine.held, 1);
      expect(engine.pending, 0);

      expect(await engine.sync(), isTrue);
      expect(server.to('/reminders/r1/snooze'), hasLength(1), reason: 'held: never resent while read-only');
    });

    test('a 403 without the read-only rule is still a rejection', () async {
      await build();
      server.handler = (r) => r.path.endsWith('/x')
          ? (403, {'error': {'code': 'FORBIDDEN', 'message': 'non'}})
          : null;
      await db.queueAction('POST', '/x');
      expect(await engine.sync(), isTrue);
      expect(await db.heldCount(), 0);
      expect((await db.rejectedEntries()).single.lastError, contains('FORBIDDEN'));
    });

    test('a held action does not hold back the later calls of the same resource (« Fait » always passes)', () async {
      await build();
      server.handler = (r) => r.path.endsWith('/reminders/r1/snooze') ? (403, _readOnlyError()) : null;
      await db.queueAction('POST', '/reminders/r1/snooze', {'days': 2});
      await db.queueAction('POST', '/reminders/r1/confirm', {'a': 1});
      expect(await engine.sync(), isTrue);
      expect(server.to('/reminders/r1/confirm'), hasLength(1));
      expect(await db.heldCount(), 1);
      expect(await db.pendingCount(), 0);
    });

    test('rightsChanged (payment, trial): held actions go back to the queue and are sent', () async {
      await build();
      var refuse = true;
      server.handler = (r) => r.path.endsWith('/reminders/r1/snooze') && refuse ? (403, _readOnlyError()) : null;
      await db.queueAction('POST', '/reminders/r1/snooze', {'days': 2});
      await engine.sync();
      expect(await db.heldCount(), 1);

      refuse = false;
      await engine.rightsChanged();
      await engine.idle();
      expect(server.to('/reminders/r1/snooze'), hasLength(2));
      expect(server.to('/reminders/r1/snooze').last.headers['X-RF-Replay'], '1');
      expect(await db.heldCount(), 0);
      expect(await db.pendingCount(), 0);
      expect(engine.held, 0);
    });

    test('rights back to writable (new token): the next cycle releases and resends; same rights: nothing resent', () async {
      await build();
      var refuse = true;
      server.handler = (r) => r.path.endsWith('/reminders/r1/snooze') && refuse ? (403, _readOnlyError()) : null;
      await db.queueAction('POST', '/reminders/r1/snooze', {'days': 2});
      await engine.sync();
      await engine.sync();
      expect(server.to('/reminders/r1/snooze'), hasLength(1), reason: 'same rights: kept aside');

      refuse = false;
      ent.current = _trial;
      expect(await engine.sync(), isTrue);
      expect(server.to('/reminders/r1/snooze'), hasLength(2));
      expect(await db.heldCount(), 0);
    });

    test('rights still read-only but different (token refreshed): nothing released', () async {
      await build();
      server.handler = (r) => r.path.endsWith('/reminders/r1/snooze') ? (403, _readOnlyError()) : null;
      await db.queueAction('POST', '/reminders/r1/snooze', {'days': 2});
      await engine.sync();
      ent.current = const EntitlementState(
          plan: 'p1', features: {}, quotas: {}, status: 'lecture_seule', verified: true, readOnly: true, readOnlyReason: 'abonnement_termine');
      await engine.sync();
      expect(server.to('/reminders/r1/snooze'), hasLength(1));
      expect(await db.heldCount(), 1);
    });
  });

  group('MS-03 /sync/push held[]', () {
    Future<void> addBatch(String id) => db.saveLocal('batches', {'id': id, 'farm_id': _farm, 'name': id}).then((_) {});

    test('held[] counts as handled: kept without attempt, the cycle goes on and succeeds', () async {
      await build();
      server.handler = (r) {
        if (!r.path.endsWith('/sync/push')) return null;
        return (200, {
          'applied': [
            {'id': _b2, 'sync_version': 4}
          ],
          'conflicts': [],
          'rejected': [],
          'held': [
            {'id': _b1, 'entity': 'batches', 'error': (_readOnlyError('abonnement_termine')['error'])},
          ],
        });
      };
      await addBatch(_b1);
      await addBatch(_b2);
      expect(await engine.sync(), isTrue);
      expect(server.to('/sync/pull'), hasLength(1), reason: 'the pull still ran');
      expect(server.to('/sync/push'), hasLength(1), reason: 'nothing left pending: no second push');
      final held = await db.heldEntries();
      expect(held.single.entityId, _b1);
      expect(held.single.attempts, 0, reason: 'never counted as an attempt');
      final view = HeldEntry.fromOutbox(held.single);
      expect(view.farmId, _farm);
      expect(view.reason, 'abonnement_termine');
      expect(await db.rejectedEntries(), isEmpty);
      expect(await db.pendingCount(), 0);
      expect(engine.held, 1);

      await engine.sync();
      expect(server.to('/sync/push'), hasLength(1), reason: 'held: not pushed again while read-only');
    });

    test('a push entirely held ends the push loop: every change offered once, all kept', () async {
      await build();
      final pushed = <List<String>>[];
      server.handler = (r) {
        if (!r.path.endsWith('/sync/push')) return null;
        final ids = [for (final c in (r.body! as Map)['changes'] as List) (c as Map)['id'].toString()];
        pushed.add(ids);
        return (200, {
          'applied': [],
          'conflicts': [],
          'rejected': [],
          'held': [for (final id in ids) {'id': id, 'entity': 'batches', 'error': _readOnlyError()['error']}],
        });
      };
      for (var i = 0; i < 30; i++) {
        await addBatch('33333333-3333-4333-8333-3333333334${i.toString().padLeft(2, '0')}');
      }
      expect(await engine.sync(), isTrue);
      expect(pushed.expand((b) => b).toSet(), hasLength(30), reason: 'every change was offered once');
      expect(await db.heldCount(), 30);
      expect(await db.pendingCount(), 0);
    });

    test('farm writable again: held changes are released and pushed; rightsChanged releases all', () async {
      await build();
      var hold = true;
      server.handler = (r) {
        if (!r.path.endsWith('/sync/push') || !hold) return null;
        final ids = [for (final c in (r.body! as Map)['changes'] as List) (c as Map)['id'].toString()];
        return (200, {
          'applied': [],
          'conflicts': [],
          'rejected': [],
          'held': [for (final id in ids) {'id': id, 'entity': 'batches', 'error': _readOnlyError()['error']}],
        });
      };
      await addBatch(_b1);
      await engine.sync();
      expect(await db.heldCount(), 1);

      hold = false;
      ent.current = _trial;
      expect(await engine.sync(), isTrue);
      expect(server.to('/sync/push'), hasLength(2));
      expect(await db.heldCount(), 0);
      expect(await db.pendingCount(), 0);
      expect((await db.get('batches', _b1))!['sync_version'], 1);
    });

    test('a local edit of a held row replaces it with a pending change', () async {
      await build();
      server.handler = (r) {
        if (!r.path.endsWith('/sync/push')) return null;
        final ids = [for (final c in (r.body! as Map)['changes'] as List) (c as Map)['id'].toString()];
        return (200, {
          'applied': [],
          'conflicts': [],
          'rejected': [],
          'held': [for (final id in ids) {'id': id, 'entity': 'batches', 'error': _readOnlyError()['error']}],
        });
      };
      await addBatch(_b1);
      await engine.sync();
      expect(await db.heldCount(), 1);
      await db.saveLocal('batches', {'id': _b1, 'farm_id': _farm, 'name': 'renamed'});
      expect(await db.heldCount(), 0);
      expect(await db.pendingCount(), 1);
    });
  });

  test('revue A4: v2 rights per farm: farm A paid is released and pushed, farm B read-only stays held; '
      'a second cycle under the same rights sends nothing', () async {
    const farmA = '11111111-1111-4111-8111-11111111111a';
    const farmB = '11111111-1111-4111-8111-11111111111b';
    const a1 = '33333333-3333-4333-8333-3333333333a1';
    const b1 = '33333333-3333-4333-8333-3333333333b1';
    await build();
    final readOnlyFarms = <String>{farmA, farmB};
    final pushed = <List<String>>[];
    server.handler = (r) {
      if (!r.path.endsWith('/sync/push')) return null;
      final changes = [for (final c in (r.body! as Map)['changes'] as List) Map<String, dynamic>.from(c as Map)];
      pushed.add([for (final c in changes) c['id'].toString()]);
      bool held(Map<String, dynamic> c) => readOnlyFarms.contains((c['data'] as Map)['farm_id']);
      return (200, {
        'applied': [for (final c in changes) if (!held(c)) {'id': c['id'], 'sync_version': 3}],
        'conflicts': [],
        'rejected': [],
        'held': [for (final c in changes) if (held(c)) {'id': c['id'], 'entity': 'batches', 'error': _readOnlyError()['error']}],
      });
    };
    await db.saveLocal('batches', {'id': a1, 'farm_id': farmA, 'name': 'A'});
    await db.saveLocal('batches', {'id': b1, 'farm_id': farmB, 'name': 'B'});
    await engine.sync();
    expect(await db.heldCount(), 2);
    expect(engine.unsent, 2, reason: 'held entries are unsent entries (revue B1)');
    expect(engine.pending, 0);

    // The org pays for farm A: the signed rights list A with a paid grant, B with an ended trial.
    final now = DateTime.now().toUtc();
    final rights = EntitlementRights(
      grants: [grant(expires: now.add(const Duration(days: 30))), grant(kind: 'essai', expires: now.subtract(const Duration(days: 1)))],
      account: const [1],
      farms: const [FarmGrants(farmA, [0]), FarmGrants(farmB, [1])],
      allowedActions: const ['rappel_fait'],
      now: now,
    );
    ent.current = EntitlementState(
      plan: 'pro',
      features: const {},
      quotas: const {},
      status: 'lecture_seule',
      verified: true,
      readOnly: true,
      readOnlyReason: 'essai_termine',
      rights: rights,
    );
    readOnlyFarms.remove(farmA);
    expect(await engine.sync(), isTrue);
    expect(pushed.last, [a1], reason: 'only farm A released and pushed');
    expect([for (final e in await db.heldEntries()) e.entityId], [b1]);
    expect((await db.get('batches', a1))!['sync_version'], 3);

    final pushes = pushed.length;
    expect(await engine.sync(), isTrue);
    expect(pushed, hasLength(pushes), reason: 'same signature: nothing released, nothing sent');
    expect(await db.heldCount(), 1);
    expect(engine.unsent, 1);
  });

  test('afterSyncTasks (usage events, EF-ANA-01) run after a successful cycle only; a failing task is not fatal',
      () async {
    await build(state: _trial);
    var runs = 0;
    engine.afterSyncTasks
      ..add(() async => throw StateError('analytics down'))
      ..add(() async => runs++);
    expect(await engine.sync(), isTrue);
    await engine.idle();
    await Future<void>.delayed(Duration.zero);
    expect(runs, 1);
    server.handler = (r) => r.path.endsWith('/sync/pull') ? (500, {'error': {'code': 'SERVER_ERROR', 'message': 'x'}}) : null;
    expect(await engine.sync(), isFalse);
    await Future<void>.delayed(Duration.zero);
    expect(runs, 1, reason: 'not after a failed cycle');
  });

  test('LocalDb: releaseHeld of selected entries only, empty list releases nothing, markHeld only holds pending', () async {
    await build();
    await db.queueAction('POST', '/a');
    await db.queueAction('POST', '/b');
    final seqs = [for (final a in await db.pendingActions()) a.seq];
    await db.markHeld(seqs[0], 'essai_termine');
    await db.markHeld(seqs[1], null);
    expect(await db.heldCount(), 2);
    expect(await db.releaseHeld(seqs: const []), 0);
    expect(await db.releaseHeld(seqs: [seqs[1]]), 1);
    expect(await db.heldCount(), 1);
    await db.markRejected(seqs[1], 'x');
    await db.markHeld(seqs[1], 'y');
    expect((await db.rejectedEntries()).single.lastError, 'x', reason: 'a rejected entry is not held');
    expect(await db.releaseHeld(), 1);
    expect(await db.heldCount(), 0);
  });
}
