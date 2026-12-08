// MS-04 (lot P1.4, EF-AUT-02, ADR-018 « Consequences »): a provisional account never synced writes until midnight
// (device time zone) at the end of the day « local creation date + duration_days » of the `trial` pack object; then
// the local gate refuses entries (except the actions allowed in read-only, « Fait »). The server decides at the first
// sync.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/core/entitlements/provisional.dart';
import 'package:recallfarm/core/entitlements/read_only_events.dart';
import 'package:recallfarm/core/entitlements/write_gate.dart';
import 'package:recallfarm/core/params/resolution.dart';
import 'package:recallfarm/core/session/session.dart';
import 'package:recallfarm/core/util/dates.dart';

import 'fake_secure_storage.dart';
import 'memory_db.dart';

/// Trial objects of the bundled global.core pack.
List<Map<String, dynamic>> bundledTrials() {
  final pack = jsonDecode(File('assets/packs/global.core.json').readAsStringSync()) as Map<String, dynamic>;
  return [for (final o in (pack['objects'] as List).cast<Map<String, dynamic>>()) if (o['kind'] == 'trial') o];
}

void main() {
  late LocalDb db;
  setUp(() async => db = await memoryLocalDb());
  tearDown(() async {
    Dates.clock = DateTime.now;
    await db.close();
  });

  group('provisionalDeadline', () {
    test('midnight (device time) at the end of creation + duration_days', () {
      expect(provisionalDeadline('2026-12-08', 5), DateTime(2026, 12, 14));
      expect(provisionalDeadline('2026-12-30', 5), DateTime(2027, 1, 5), reason: 'last day 01-04, across the year');
      expect(provisionalDeadline('2026-12-08', 0), DateTime(2026, 12, 9), reason: 'end of the creation day');
    });

    test('unreadable creation date: null (no bound computed from garbage)', () {
      expect(provisionalDeadline('nope', 5), isNull);
    });

    test('duration_days of the trial pack object; none, negative or not an integer: null', () {
      expect(trialDurationDays(bundledTrials()), 5);
      expect(trialDurationDays(const []), isNull);
      expect(trialDurationDays(const [{'kind': 'trial', 'duration_days': -1}]), isNull);
      expect(trialDurationDays(const [{'kind': 'trial', 'duration_days': '5'}]), isNull);
      expect(trialDurationDays(const [{'kind': 'trial', 'duration_days': 3.0}]), 3);
    });
  });

  group('WriteGate with a provisional account', () {
    WriteGate gate(DateTime? Function() deadline, {ReadOnlyEvents? events}) => WriteGate(
          state: () => EntitlementState.unsynced,
          db: db,
          userId: () => 'local',
          packAllowedActions: () => const ['rappel_fait'],
          provisionalDeadline: deadline,
          events: events,
        );

    test('before the deadline: allowed (the server decides at the first sync)', () async {
      Dates.clock = () => DateTime(2026, 12, 13, 23, 59);
      final c = await gate(() => DateTime(2026, 12, 14)).check(farmId: 'f1');
      expect(c.allowed, isTrue);
      expect(c.scope, 'serveur');
    });

    test('at or after the deadline: refused, scope provisoire, « Fait » still allowed, event reported', () async {
      Dates.clock = () => DateTime(2026, 12, 14);
      final events = ReadOnlyEvents();
      final g = gate(() => DateTime(2026, 12, 14), events: events);
      final c = await g.check(farmId: 'f1');
      expect(c.allowed, isFalse);
      expect(c.readOnly, isTrue);
      expect(c.scope, 'provisoire');
      expect(c.reason, kReasonProvisional);
      expect((await g.check(farmId: 'f1', action: WriteActions.reminderDone)).allowed, isTrue);
      expect(g.checkFarm(null, userId: 'local').allowed, isFalse);
      await expectLater(g.ensure(farmId: 'f1'), throwsA(isA<ReadOnlyException>()));
      expect(events.last?.reason, kReasonProvisional);
      expect(events.last?.messageKey, 'provisional_write_closed');
    });

    test('no deadline (not provisional, packs loading): the gate is unchanged', () async {
      Dates.clock = () => DateTime(2030);
      expect((await gate(() => null).check(farmId: 'f1')).allowed, isTrue);
    });

    test('a synced account is never bound by the provisional window', () async {
      Dates.clock = () => DateTime(2030);
      final g = WriteGate(
        state: () => const EntitlementState(plan: 'p', features: {}, quotas: {}, status: 'essai', verified: true),
        db: db,
        userId: () => 'u',
        packAllowedActions: () => const [],
        provisionalDeadline: () => DateTime(2026),
      );
      expect((await g.check(farmId: 'f1')).allowed, isTrue);
    });
  });

  group('AppSession: local creation date of the provisional account', () {
    late TokenStore tokens;
    setUp(() => tokens = TokenStore(FakeSecureStorage()));

    test('set at creation (device date), kept on a second call, persisted, cleared at sign-in', () async {
      Dates.clock = () => DateTime(2026, 12, 8, 22);
      final s = AppSession(db, tokens);
      await s.load();
      expect(s.provisionalCreatedOn, isNull);
      await s.createProvisional(phone: '+237690000002');
      expect(s.provisionalCreatedOn, '2026-12-08');
      Dates.clock = () => DateTime(2026, 12, 10);
      await s.createProvisional(phone: '+237690000003');
      expect(s.provisionalCreatedOn, '2026-12-08', reason: 'the window starts once');
      final again = AppSession(db, tokens);
      await again.load();
      expect(again.provisionalCreatedOn, '2026-12-08');
      await again.signedIn(userId: 'u', phone: '+237690000003');
      expect(again.provisionalCreatedOn, isNull);
    });

    test('a provisional account saved before MS-04 (no date): its window starts at this load', () async {
      Dates.clock = () => DateTime(2026, 12, 9);
      await db.setKvJson('session', {'provisional': true, 'user_id': 'local', 'device_id': 'd'});
      final s = AppSession(db, tokens);
      await s.load();
      expect(s.provisionalCreatedOn, '2026-12-09');
    });
  });

  test('writeGateProvider: provisional session + trial of the resolution bound the gate', () async {
    Dates.clock = () => DateTime(2026, 12, 14, 0, 1);
    final tokens = TokenStore(FakeSecureStorage());
    final session = AppSession(db, tokens);
    await session.load();
    Dates.clock = () => DateTime(2026, 12, 8, 9);
    await session.createProvisional(phone: '+237690000002');
    Dates.clock = () => DateTime(2026, 12, 14, 0, 1);
    final ent = EntitlementsService(db);
    await ent.load();
    final res = Resolution(
      objects: {for (final t in bundledTrials()) 'trial:${t['code']}': t},
      provenance: const {},
      rejected: const [],
      paramVersion: '',
      i18n: const {},
    );
    final container = ProviderContainer(overrides: [
      localDbProvider.overrideWithValue(db),
      sessionProvider.overrideWith((ref) => session),
      entitlementsProvider.overrideWith((ref) => ent),
      resolutionProvider.overrideWith((ref) async => res),
      readOnlyEventsProvider.overrideWithValue(ReadOnlyEvents()),
    ]);
    addTearDown(container.dispose);
    await container.read(resolutionProvider.future);
    final c = await container.read(writeGateProvider).check(farmId: 'f1');
    expect(c.allowed, isFalse, reason: 'created on 12-08, 5 days: closed at 12-14 00:00');
    expect(c.reason, kReasonProvisional);
  });
}
