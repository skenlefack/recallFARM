// Lot P1.4 mobfin, task 5 (ME-01): ONE central read-only signal. Refusals of the local gate (WriteGate.ensure) and
// 403 SUB-READ-ONLY answers of direct API calls are announced on ReadOnlyEvents; screens listen or wrap a write in
// run(); background replays (MS-06) stay silent.
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/core/entitlements/read_only_events.dart';
import 'package:recallfarm/core/entitlements/write_gate.dart';
import 'package:recallfarm/core/i18n/strings.dart';
import 'package:recallfarm/core/widgets/read_only_listener.dart';

import 'fake_secure_storage.dart';
import 'memory_db.dart';

const _readOnly = EntitlementState(
  plan: 'p1',
  features: {},
  quotas: {},
  status: 'lecture_seule',
  verified: true,
  readOnly: true,
  readOnlyReason: 'essai_termine',
);

Map<String, dynamic> _readOnlyBody() => {
      'error': {
        'code': 'PLAN_REQUIRED',
        'message': 'Lecture seule',
        'details': {
          'rule': 'SUB-READ-ONLY',
          'reason': 'abonnement_termine',
          'read_only_since': '2026-12-01T00:00:00Z',
          'scope': 'ferme'
        },
      }
    };

class _Server implements HttpClientAdapter {
  _Server(this.status, this.body);
  final int status;
  final Object body;
  final List<RequestOptions> seen = [];
  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? c) async {
    seen.add(o);
    return ResponseBody.fromString(jsonEncode(body), status, headers: {
      Headers.contentTypeHeader: ['application/json'],
    });
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  late ReadOnlyEvents events;
  setUp(() => events = ReadOnlyEvents());
  tearDown(() => events.dispose());

  test('report: last, count, stream and listeners', () async {
    var notified = 0;
    events.addListener(() => notified++);
    final seen = <ReadOnlyEvent>[];
    final sub = events.events.listen(seen.add);
    expect(events.last, isNull);
    expect(events.count, 0);
    final e = ReadOnlyEvent(source: ReadOnlySource.server, at: DateTime.utc(2026), reason: 'aucun_droit');
    events.report(e);
    await Future<void>.delayed(Duration.zero);
    expect(events.last, same(e));
    expect(events.count, 1);
    expect(seen, [e]);
    expect(notified, 1);
    expect(e.messageKey, 'read_only_blocked');
    await sub.cancel();
  });

  test('ReadOnlyEvent.fromApi reads reason, scope and since; fromCheck reads the gate decision', () {
    final api = ApiException(
        code: 'PLAN_REQUIRED', message: 'm', status: 403, details: Map<String, dynamic>.from(_readOnlyBody()['error']['details'] as Map));
    expect(api.isReadOnly, isTrue);
    final e = ReadOnlyEvent.fromApi(api);
    expect(e.source, ReadOnlySource.server);
    expect(e.reason, 'abonnement_termine');
    expect(e.scope, 'ferme');
    expect(e.since, DateTime.utc(2026, 12));
    final c = ReadOnlyEvent.fromCheck(
        WriteCheck(allowed: false, scope: 'compte', readOnly: true, reason: 'essai_termine', readOnlySince: DateTime.utc(2026)),
        farmId: 'f1');
    expect(c.source, ReadOnlySource.localGate);
    expect(c.farmId, 'f1');
    expect(c.reason, 'essai_termine');
    expect(ApiException(code: 'FORBIDDEN', message: 'm', status: 403).isReadOnly, isFalse);
  });

  group('run', () {
    test('a ReadOnlyException not yet reported is reported once and swallowed (null)', () async {
      const check = WriteCheck(allowed: false, scope: 'compte', readOnly: true, reason: 'essai_termine');
      expect(await events.run<int>(() async => throw const ReadOnlyException(check)), isNull);
      expect(events.count, 1);
      expect(await events.run<int>(() async => throw const ReadOnlyException(check, reported: true)), isNull);
      expect(events.count, 1, reason: 'already reported by its source');
    });

    test('a read-only ApiException is swallowed (the API client already announced it)', () async {
      final e = ApiException(code: 'PLAN_REQUIRED', message: 'm', status: 403, details: const {'rule': 'SUB-READ-ONLY'});
      expect(await events.run<int>(() async => throw e), isNull);
    });

    test('the value passes through; any other error is rethrown untouched', () async {
      expect(await events.run(() async => 7), 7);
      await expectLater(events.run<int>(() async => throw StateError('x')), throwsStateError);
      await expectLater(
          events.run<int>(() async => throw ApiException(code: 'X', message: 'm', status: 500)), throwsA(isA<ApiException>()));
      expect(events.count, 0);
    });

    test('isReadOnlyError and handleUncaught: for the app error hook', () {
      const check = WriteCheck(allowed: false, scope: 'compte', readOnly: true);
      expect(ReadOnlyEvents.isReadOnlyError(const ReadOnlyException(check)), isTrue);
      expect(ReadOnlyEvents.isReadOnlyError(StateError('x')), isFalse);
      expect(events.handleUncaught(const ReadOnlyException(check)), isTrue);
      expect(events.count, 1);
      expect(events.handleUncaught(StateError('x')), isFalse);
    });
  });

  test('WriteGate.ensure reports the refusal before throwing (marked reported)', () async {
    final LocalDb db = await memoryLocalDb();
    addTearDown(db.close);
    final gate = WriteGate(
      state: () => _readOnly,
      db: db,
      userId: () => 'u',
      packAllowedActions: () => const [],
      events: events,
    );
    Object? thrown;
    try {
      await gate.ensure(farmId: 'f1');
    } catch (e) {
      thrown = e;
    }
    expect(thrown, isA<ReadOnlyException>());
    expect((thrown! as ReadOnlyException).reported, isTrue);
    expect(events.count, 1);
    expect(events.last!.source, ReadOnlySource.localGate);
    expect(events.last!.farmId, 'f1');
    expect(events.last!.reason, 'essai_termine');
    await gate.ensure(farmId: 'f1', action: WriteActions.reminderDone).catchError((_) {});
  });

  group('ApiClient', () {
    Future<ApiClient> client(_Server s) async {
      final tokens = TokenStore(FakeSecureStorage());
      await tokens.save(access: 'a', refresh: 'r');
      return ApiClient(tokens: tokens, baseUrl: 'https://api.test/v1', readOnlyEvents: events)..dio.httpClientAdapter = s;
    }

    test('a direct call answered 403 SUB-READ-ONLY is announced, then thrown as an ApiException', () async {
      final api = await client(_Server(403, _readOnlyBody()));
      await expectLater(api.post('/farms/f1/batches', {'a': 1}), throwsA(isA<ApiException>().having((e) => e.isReadOnly, 'isReadOnly', true)));
      expect(events.count, 1);
      expect(events.last!.source, ReadOnlySource.server);
      expect(events.last!.scope, 'ferme');
    });

    test('a replay (MS-06) answered 403 SUB-READ-ONLY is silent', () async {
      final api = await client(_Server(403, _readOnlyBody()));
      await expectLater(api.replay('POST', '/reminders/r1/snooze'), throwsA(isA<ApiException>()));
      expect(events.count, 0);
    });

    test('another 403 is not a read-only refusal', () async {
      final api = await client(_Server(403, {'error': {'code': 'FORBIDDEN', 'message': 'non'}}));
      await expectLater(api.post('/x'), throwsA(isA<ApiException>()));
      expect(events.count, 0);
    });
  });

  testWidgets('ReadOnlyListener shows the message of each new refusal in a snack bar', (t) async {
    await t.pumpWidget(MaterialApp(
      home: Scaffold(body: ReadOnlyListener(events: events, child: const Text('ecran'))),
    ));
    events.report(ReadOnlyEvent(source: ReadOnlySource.localGate, at: DateTime.utc(2026)));
    await t.pump();
    await t.pump(const Duration(milliseconds: 100));
    expect(find.byType(SnackBar), findsOneWidget);
    expect(find.text(const S('en').t('read_only_blocked')), findsOneWidget, reason: 'locale of the test app: en');
  });

  testWidgets('ReadOnlyListener: a custom onEvent replaces the snack bar', (t) async {
    final got = <ReadOnlyEvent>[];
    await t.pumpWidget(MaterialApp(
      home: Scaffold(body: ReadOnlyListener(events: events, onEvent: (_, e) => got.add(e), child: const Text('ecran'))),
    ));
    events.report(ReadOnlyEvent(source: ReadOnlySource.server, at: DateTime.utc(2026), reason: kReasonProvisional));
    await t.pump();
    expect(got, hasLength(1));
    expect(find.byType(SnackBar), findsNothing);
    await t.pumpWidget(const SizedBox());
    events.report(ReadOnlyEvent(source: ReadOnlySource.server, at: DateTime.utc(2026)));
    await t.pump();
    expect(got, hasLength(1), reason: 'unsubscribed when removed');
    unawaited(Future<void>.value());
  });
}
