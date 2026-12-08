import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/widgets.dart';

import 'package:cryptography/cryptography.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/data/models.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/data/reminder_writes.dart';
import 'package:recallfarm/core/data/repository.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/core/entitlements/write_gate.dart';
import 'package:recallfarm/core/params/resolution.dart';
import 'package:recallfarm/core/session/session.dart';
import 'package:recallfarm/features/health/reminder_actions.dart';

import 'entitlements_fixtures.dart';
import 'fake_secure_storage.dart';
import 'memory_db.dart';

/// MS-02 (lot P1.4, D-11 points 4 et 6, ADR-018 annexe C) : porte d'ecriture locale par ferme dans les depots.
/// Lecture seule = aucune saisie ; « fait » sur un rappel toujours permis (politique du pack et du jeton) ; export et
/// suppression du compte toujours permis ; un veterinaire sans abonnement ecrit sur la ferme d'un client qui a des
/// droits ; une ferme absente du jeton et non possedee : le serveur decide.
const _me = 'u-me';
const _own = 'f-own';
const _client = 'f-client';
const _unknown = 'f-unknown';

ReminderView reminder({String? serverId, String kind = 'protocole', String subject = 's'}) => ReminderView(
      key: '$subject:2',
      subjectType: 'batch',
      subjectId: subject,
      subjectName: 'Chair',
      step: '2',
      disease: 'newcastle',
      dueDate: '2026-12-08',
      status: 'aujourdhui',
      priority: 'normale',
      kind: kind,
      serverId: serverId,
    );

/// The policy of the bundled global.core pack (entitlement_policy), as a resolution.
Resolution bundledPolicy() {
  final pack = jsonDecode(File('assets/packs/global.core.json').readAsStringSync()) as Map<String, dynamic>;
  final objects = <String, Map<String, dynamic>>{
    for (final o in (pack['objects'] as List).cast<Map<String, dynamic>>())
      if (o['kind'] == 'entitlement_policy') 'entitlement_policy:${o['code']}': o,
  };
  return Resolution(objects: objects, provenance: const {}, rejected: const [], paramVersion: '', i18n: const {});
}

void main() {
  late LocalDb db;
  late SimpleKeyPair pair;
  late List<int> pub;
  late DateTime now;
  late EntitlementsService ent;
  late List<String> packActions;
  late FarmRepository repo;

  setUp(() async {
    db = await memoryLocalDb();
    pair = await Ed25519().newKeyPair();
    pub = (await pair.extractPublicKey()).bytes;
    now = DateTime.fromMillisecondsSinceEpoch(DateTime.now().millisecondsSinceEpoch, isUtc: true);
    ent = EntitlementsService(db);
    await ent.setPublicKey(pub);
    packActions = WriteGate.policyActions(bundledPolicy());
    final seed = FarmRepository(db);
    await seed.saveFarm({'id': _own, 'name': 'Mienne', 'owner_id': _me});
    await seed.saveFarm({'id': _client, 'name': 'Client', 'owner_id': 'u-client'});
    await seed.saveFarm({'id': _unknown, 'name': 'Autre', 'owner_id': 'u-other'});
    repo = FarmRepository(db, gate: WriteGate(state: () => ent.state, db: db, userId: () => _me, packAllowedActions: () => packActions));
  });
  tearDown(() => db.close());

  Future<void> token(Map<String, dynamic> claims) async => ent.update({'token': await jws(claims, pair)});
  Map<String, dynamic> trialOver() => grant(kind: 'essai', expires: now.subtract(const Duration(hours: 2)));
  Map<String, dynamic> paid() => grant(expires: now.add(const Duration(days: 30)));

  Future<int> outbox() async => (await db.pendingChanges()).length;

  group('lecture seule du compte (essai termine)', () {
    setUp(() => token(claimsV2(grants: [trialOver()], farms: [
          {'farm_id': _own, 'grants': [0]}
        ])));

    test('any entry on the own farm is refused, nothing written, nothing queued', () async {
      final before = await outbox();
      await expectLater(
        repo.saveSubject('batch', {'id': 'b1', 'farm_id': _own, 'name': 'Chair'}),
        throwsA(isA<ReadOnlyException>()
            .having((e) => e.check.reason, 'reason', 'essai_termine')
            .having((e) => e.check.scope, 'scope', 'ferme')
            .having((e) => e.messageKey, 'messageKey', 'read_only_blocked')),
      );
      expect(await db.get('batches', 'b1'), isNull);
      expect(await outbox(), before);
    });

    test('every write of the repository goes through the gate', () async {
      final writes = <String, Future<Object?> Function()>{
        'saveFarm (edit)': () => repo.saveFarm({'id': _own, 'name': 'Renommee'}),
        'saveFarm (new)': () => repo.saveFarm({'name': 'Nouvelle'}),
        'saveSubject': () => repo.saveSubject('dog', {'farm_id': _own, 'name': 'Rex'}),
        'saveDailyLog': () => repo.saveDailyLog({'farm_id': _own, 'subject_id': 's', 'log_date': '2026-12-08'}),
        'saveHealthEvent': () => repo.saveHealthEvent(_own, {'subject_id': 's', 'event_type': 'vaccination'}),
        'saveTask': () => repo.saveTask({'farm_id': _own, 'title': 'T'}),
        'completeTask': () => repo.completeTask(TaskItem({'id': 't1', 'farm_id': _own, 'title': 'T', 'due_date': '2026-12-08'})),
        'saveSale': () => repo.saveSale({'farm_id': _own, 'quantity': 1}),
        'saveExpense': () => repo.saveExpense({'farm_id': _own, 'amount': {'amount_minor': 100, 'currency': 'XAF'}}),
        'saveStockMovement': () => repo.saveStockMovement({'farm_id': _own, 'quantity': 1, 'direction': 'entree'}),
      };
      final before = await outbox();
      for (final w in writes.entries) {
        await expectLater(w.value(), throwsA(isA<ReadOnlyException>()), reason: w.key);
      }
      expect(await outbox(), before, reason: 'no write reached the outbox');
      expect((await repo.farm(_own))!.name, 'Mienne');
    });

    test('« fait » on a reminder is always allowed: the act that closes it is saved and queued', () async {
      final saved = await repo.saveHealthEvent(_own, {'subject_id': 's', 'event_type': 'vaccination', 'protocol_step': 2},
          action: WriteActions.reminderDone);
      expect(await db.get('health_events', saved.id), isNotNull);
      expect((await db.pendingChanges()).any((c) => c.entityId == saved.id), isTrue);
    });

    test('the refusal is readable in logs (reason and scope, no personal data)', () async {
      final c = await repo.gate!.check(farmId: _own);
      expect(ReadOnlyException(c).toString(), 'ReadOnlyException(WriteCheck(allowed: false, scope: ferme, readOnly: true, reason: essai_termine))');
    });

    test('reads stay intact', () async {
      expect((await repo.farms()).map((f) => f.id), containsAll([_own, _client]));
    });

    test('M1 snooze and cancel are ordinary writes: refused, no override, nothing queued', () async {
      final w = ReminderWrites(repo, db);
      final r = reminder(serverId: 'r1');
      await expectLater(w.snooze(_own, r, '2026-12-20'), throwsA(isA<ReadOnlyException>()));
      await expectLater(w.cancel(_own, r, 'vendu'), throwsA(isA<ReadOnlyException>()));
      expect(await repo.reminderOverrides(), isEmpty);
      expect(await db.pendingActions(), isEmpty);
    });

    test('M2 « Fait » with a stock consumption: the consumption is skipped, the confirmation passes and is queued', () async {
      final w = ReminderWrites(repo, db);
      final saved = await w.confirm(_own, reminder(serverId: 'r1'), {'id': 'ev1', 'subject_id': 's', 'event_type': 'vaccination', 'protocol_step': '2'},
          stockMovement: {'id': 'sm1', 'farm_id': _own, 'quantity': 1, 'direction': 'sortie'});
      expect(await db.get('stock_movements', 'sm1'), isNull);
      expect(saved.data.containsKey('stock_movement_id'), isFalse);
      expect(await db.get('health_events', 'ev1'), isNotNull);
      expect((await db.pendingActions()).single.payload['path'], '/reminders/r1/confirm');
      expect((await repo.reminderOverrides())['s:2']?['confirmed_on'], isNotNull);
    });
  });

  group('par ferme (annexe C)', () {
    test('a vet without subscription writes on the client farm that has rights; not on a read-only one', () async {
      await token(claimsV2(grants: [paid(), trialOver()], account: const [], farms: [
        {'farm_id': _client, 'grants': [0]},
        {'farm_id': _own, 'grants': [1]},
      ]));
      expect(ent.state.readOnly, isTrue, reason: 'the account itself has no right');
      final ok = await repo.saveSubject('batch', {'id': 'b-client', 'farm_id': _client, 'name': 'Chair'});
      expect(ok['id'], 'b-client');
      final c = await repo.gate!.check(farmId: _client);
      expect(c.allowed, isTrue);
      expect(c.scope, 'ferme');
      expect(c.status, 'actif');
      await expectLater(repo.saveSubject('batch', {'farm_id': _own}), throwsA(isA<ReadOnlyException>()));
    });

    test('a Pro account cannot write on a farm whose own rights are read-only', () async {
      await token(claimsV2(grants: [paid(), trialOver()], account: const [0], farms: [
        {'farm_id': _client, 'grants': [1]}
      ]));
      expect(ent.state.readOnly, isFalse);
      await expectLater(repo.saveSale({'farm_id': _client, 'quantity': 1}), throwsA(isA<ReadOnlyException>()));
    });

    test('a farm absent from the token and not owned: allowed locally, the server decides (held or 403)', () async {
      await token(claimsV2(grants: [trialOver()], farms: const []));
      final c = await repo.gate!.check(farmId: _unknown);
      expect(c.allowed, isTrue);
      expect(c.scope, 'serveur');
      await repo.saveSale({'id': 's-x', 'farm_id': _unknown, 'quantity': 1});
      expect(await db.get('sales', 's-x'), isNotNull);
    });

    test('a farm created offline (absent from the token) follows the account rights', () async {
      await token(claimsV2(grants: [paid()], farms: const []));
      final f = await repo.saveFarm({'id': 'f-new', 'name': 'Neuve'});
      expect(f.id, 'f-new');
      final c = await repo.gate!.check(farmId: 'f-new');
      expect(c.scope, 'compte');
      expect(c.allowed, isTrue);
      await repo.saveSubject('batch', {'farm_id': 'f-new', 'name': 'Chair'});

      await token(claimsV2(grants: [trialOver()], farms: const []));
      await expectLater(repo.saveSubject('batch', {'farm_id': 'f-new'}), throwsA(isA<ReadOnlyException>()));
      await expectLater(repo.saveFarm({'name': 'Encore'}), throwsA(isA<ReadOnlyException>()),
          reason: 'creating a farm without farm id uses the account rights (C3)');
    });

    test('a farm row without owner (created on this phone, owner unknown yet) is owned', () async {
      await FarmRepository(db).saveFarm({'id': 'f-local', 'name': 'Locale'});
      await token(claimsV2(grants: [trialOver()], farms: const []));
      final c = await repo.gate!.check(farmId: 'f-local');
      expect(c.scope, 'compte');
      expect(c.allowed, isFalse);
    });

    test('checkFarm (screens, synchronous) gives the same decision from a Farm and the user id', () async {
      await token(claimsV2(grants: [paid(), trialOver()], account: const [1], farms: [
        {'farm_id': _client, 'grants': [0]}
      ]));
      final gate = repo.gate!;
      expect(gate.checkFarm(await repo.farm(_client), userId: _me).allowed, isTrue);
      expect(gate.checkFarm(await repo.farm(_own), userId: _me).allowed, isFalse);
      expect(gate.checkFarm(await repo.farm(_own), userId: _me, action: WriteActions.reminderDone).allowed, isTrue);
      expect(gate.checkFarm(await repo.farm(_unknown), userId: _me).scope, 'serveur');
      expect(gate.checkFarm(null, userId: _me).scope, 'compte');
    });
  });

  group('politique : jeton et pack', () {
    test('the bundled pack allows rappel_fait in read-only', () {
      expect(packActions, contains(WriteActions.reminderDone));
      expect(WriteGate.policyActions(null), kContractReadOnlyActions, reason: 'packs not resolved yet: the contract enumeration');
      expect(kContractReadOnlyActions, [WriteActions.reminderDone]);
      expect(WriteGate.policyActions(Resolution.empty()), isEmpty);
    });

    test('token without allowed_actions: the pack policy still allows « fait »; without either, refused', () async {
      await token(claimsV2(grants: [trialOver()], allowed: const []));
      expect((await repo.gate!.check(farmId: _own, action: WriteActions.reminderDone)).allowed, isTrue);
      packActions = const [];
      expect((await repo.gate!.check(farmId: _own, action: WriteActions.reminderDone)).allowed, isFalse);
    });

    test('an action of the token only is allowed too (union)', () async {
      packActions = const [];
      await token(claimsV2(grants: [trialOver()]));
      expect((await repo.gate!.check(farmId: _own, action: WriteActions.reminderDone)).allowed, isTrue);
      expect((await repo.gate!.check(farmId: _own, action: 'autre')).allowed, isFalse);
    });
  });

  group('etats du jeton', () {
    test('B1 former view without token or key (server of today): writable, never aucun_droit', () async {
      await ent.update({'status': 'gratuit', 'plan': 'decouverte'});
      final c = await repo.gate!.check(farmId: _own);
      expect(c.allowed, isTrue);
      expect(c.readOnly, isFalse);
    });

    test('absent token in a v2 view after a sync: read-only for entries, « fait » allowed by the pack', () async {
      await ent.update({'status': 'actif', 'read_only': false, 'grants': const [], 'enforcement': 'on'});
      final c = await repo.gate!.check(farmId: _own);
      expect(c.allowed, isFalse);
      expect(c.scope, 'compte');
      expect(c.reason, 'aucun_droit');
      expect((await repo.gate!.check(farmId: _own, action: WriteActions.reminderDone)).allowed, isTrue);
    });

    test('expired token: rights read by the rule (an alive paid grant still writes)', () async {
      await token(claimsV2(grants: [grant(expires: null)], exp: now.subtract(const Duration(days: 1)), farms: [
        {'farm_id': _own, 'grants': [0]}
      ]));
      expect(ent.state.token, TokenStatus.expired);
      expect((await repo.gate!.check(farmId: _own)).allowed, isTrue);
    });

    test('never synced (fresh install, provisional account): allowed, the server decides', () async {
      await ent.clear();
      final c = await repo.gate!.check(farmId: _own);
      expect(c.allowed, isTrue);
      expect(c.scope, 'serveur');
      await repo.saveSubject('batch', {'farm_id': _own, 'name': 'Chair'});
    });

    test('former shape (TRIAL_ENFORCEMENT=off): never read-only', () async {
      await ent.update({
        'status': 'gratuit',
        'token': await jws({'plan': 'decouverte', 'features': ['carnet']}, pair),
      });
      final c = await repo.gate!.check(farmId: _own);
      expect(c.allowed, isTrue);
      expect(c.readOnly, isFalse);
      await repo.saveSale({'farm_id': _own, 'quantity': 1});
    });

    test('a constructed read-only state without rights (fake of the screens): refused except allowed actions', () {
      const s = EntitlementState(plan: 'pro', features: {}, quotas: {}, status: 'lecture_seule', verified: true, readOnly: true,
          readOnlyReason: 'essai_termine', allowedActions: ['rappel_fait']);
      expect(decideWrite(s, farmId: _own, owned: true).allowed, isFalse);
      expect(decideWrite(s, farmId: _own, owned: true, action: WriteActions.reminderDone).allowed, isTrue);
      const w = EntitlementState(plan: 'pro', features: {}, quotas: {}, status: 'actif', verified: true);
      expect(decideWrite(w, farmId: _own, owned: false).allowed, isTrue);
    });
  });

  test('repositoryProvider applies the gate (entitlements, session, policy of the resolution)', () async {
    await token(claimsV2(grants: [trialOver()], allowed: const [], farms: [
      {'farm_id': _own, 'grants': [0]}
    ]));
    final session = AppSession(db, TokenStore(FakeSecureStorage()))..userId = _me;
    final container = ProviderContainer(overrides: [
      localDbProvider.overrideWithValue(db),
      entitlementsProvider.overrideWith((ref) => ent),
      sessionProvider.overrideWith((ref) => session),
      resolutionProvider.overrideWith((ref) async => bundledPolicy()),
    ]);
    addTearDown(container.dispose);
    await container.read(resolutionProvider.future);
    final r = container.read(repositoryProvider);
    await expectLater(r.saveSale({'farm_id': _own, 'quantity': 1}), throwsA(isA<ReadOnlyException>()));
    final act = await r.saveHealthEvent(_own, {'subject_id': 's', 'event_type': 'vaccination'}, action: WriteActions.reminderDone);
    expect(await db.get('health_events', act.id), isNotNull, reason: '« fait » allowed by the pack policy of the resolution');
  });

  test('B1(4) « Fait » allowed while the resolution of the packs is not loaded (no token rights, no pack)', () async {
    await ent.update({'read_only': true, 'grants': const [], 'enforcement': 'on'}); // v2 view, enforcement on, no token: read-only
    final session = AppSession(db, TokenStore(FakeSecureStorage()))..userId = _me;
    final never = Completer<Resolution>();
    final container = ProviderContainer(overrides: [
      localDbProvider.overrideWithValue(db),
      entitlementsProvider.overrideWith((ref) => ent),
      sessionProvider.overrideWith((ref) => session),
      resolutionProvider.overrideWith((ref) => never.future),
    ]);
    addTearDown(container.dispose);
    expect(container.read(resolutionProvider).isLoading, isTrue);
    final gate = container.read(writeGateProvider);
    expect((await gate.check(farmId: _own, action: WriteActions.reminderDone)).allowed, isTrue);
    expect((await gate.check(farmId: _own)).allowed, isFalse);
  });

  group('writable rights', () {
    setUp(() => token(claimsV2(grants: [paid()], farms: [
          {'farm_id': _own, 'grants': [0]}
        ])));

    test('M1 snooze and cancel write the override and queue the call', () async {
      final w = ReminderWrites(repo, db);
      await w.snooze(_own, reminder(serverId: 'r1'), '2026-12-20');
      await w.cancel(_own, reminder(serverId: 'r2', subject: 't'), 'vendu');
      final o = await repo.reminderOverrides();
      expect(o['s:2']?['snoozed_until'], '2026-12-20');
      expect(o['t:2']?['cancelled'], isTrue);
      expect((await db.pendingActions()).map((a) => a.payload['path']), ['/reminders/r1/snooze', '/reminders/r2/cancel']);
    });

    test('M2 « Fait » with a stock consumption on a writable farm: the movement is saved and linked', () async {
      final w = ReminderWrites(repo, db);
      final saved = await w.confirm(_own, reminder(kind: 'manuel'), {'id': 'ev2', 'subject_id': 's', 'event_type': 'vaccination'},
          stockMovement: {'id': 'sm2', 'farm_id': _own, 'quantity': 1, 'direction': 'sortie'});
      expect(await db.get('stock_movements', 'sm2'), isNotNull);
      expect(saved.data['stock_movement_id'], 'sm2');
      expect(await db.pendingActions(), isEmpty, reason: 'no server reminder: nothing queued');
      expect((await repo.reminderOverrides())['s:2']?['confirmed_on'], isNotNull);
    });
  });

  test('R1 v2 view enforcement off without token: writes allowed; on without token: read-only', () async {
    await ent.update({'read_only': true, 'grants': const [], 'enforcement': 'off'});
    expect((await repo.gate!.check(farmId: _own)).allowed, isTrue);
    await ent.update({'read_only': true, 'grants': const [], 'enforcement': 'on'});
    expect((await repo.gate!.check(farmId: _own)).allowed, isFalse);
  });

  test('M3 enforcement off: every write allowed even with read-only rights', () async {
    await token(claimsV2(grants: [trialOver()], farms: [
      {'farm_id': _own, 'grants': [0]}
    ], enforcement: 'off'));
    final c = await repo.gate!.check(farmId: _own);
    expect(c.allowed, isTrue);
    expect(c.readOnly, isFalse);
    await repo.saveSale({'farm_id': _own, 'quantity': 1});
    await token(claimsV2(grants: [trialOver()], enforcement: null));
    expect((await repo.gate!.check(farmId: _own)).allowed, isTrue, reason: 'absent claim = off');
  });

  testWidgets('M2 end to end: ReminderActions.confirm from a screen in read-only, with a stock consumption', (t) async {
    late WidgetRef widgetRef;
    final session = AppSession(db, TokenStore(FakeSecureStorage()))
      ..userId = _me
      ..farmId = _own;
    await t.runAsync(() => token(claimsV2(grants: [trialOver()], farms: [
          {'farm_id': _own, 'grants': [0]}
        ])));
    await t.pumpWidget(ProviderScope(
      overrides: [
        localDbProvider.overrideWithValue(db),
        entitlementsProvider.overrideWith((ref) => ent),
        sessionProvider.overrideWith((ref) => session),
        resolutionProvider.overrideWith((ref) async => bundledPolicy()),
      ],
      child: Consumer(builder: (context, ref, _) {
        widgetRef = ref;
        return const SizedBox();
      }),
    ));
    final saved = await t.runAsync(() => ReminderActions(widgetRef).confirm(reminder(serverId: 'r9'),
        extra: {'product': 'Vaccin'}, stockMovement: {'id': 'sm9', 'farm_id': _own, 'quantity': 1, 'direction': 'sortie'}));
    await t.runAsync(() async {
      expect(await db.get('health_events', saved!.id), isNotNull);
      expect(saved.data['product'], 'Vaccin');
      expect(saved.data['protocol_step'], '2');
      expect(await db.get('stock_movements', 'sm9'), isNull);
      expect((await db.pendingActions()).single.payload['path'], '/reminders/r9/confirm');
      await expectLater(ReminderActions(widgetRef).snooze(reminder(serverId: 'r9'), '2026-12-20'), throwsA(isA<ReadOnlyException>()));
    });
  });
}
