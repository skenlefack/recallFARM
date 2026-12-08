import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/params/reminder_engine.dart';
import 'package:recallfarm/core/params/resolution.dart';

import 'vectors.dart';

void main() {
  final base = loadBasePacks();
  final res = Resolver.resolve(Resolver.selectPacks(
    base,
    const FarmScope(country: 'CM', speculations: ['volaille', 'chien']),
  ));
  final diseases = <String, Map<String, dynamic>>{
    for (final d in res.ofKind('disease')) d['code'].toString(): d,
  };
  final vectors = loadJson('vectors/reminders.json');
  final cases = (vectors['cases'] as List).cast<Map<String, dynamic>>();

  group('reminders.json (shared vectors)', () {
    for (final c in cases) {
      test(c['name'] as String, () {
        // A case names a served protocol (`protocol`) or carries its own (`protocol_object`, Q-PAR-WF-08).
        final protocol = c['protocol_object'] is Map
            ? Map<String, dynamic>.from(c['protocol_object'] as Map)
            : res.get('vaccination_protocol', c['protocol'] as String);
        expect(protocol, isNotNull);
        if (c.containsKey('expected_issues')) {
          expect(ReminderEngine.protocolIssues(protocol), (c['expected_issues'] as List).map((x) => Map<String, Object?>.from(x as Map)).toList());
        }
        final out = ReminderEngine.compute(
          protocol: protocol!,
          diseases: diseases,
          subject: Map<String, dynamic>.from(c['subject'] as Map),
          events: [
            for (final e in (c['events'] as List))
              HealthEventInput.fromJson(Map<String, dynamic>.from(e as Map)),
          ],
          today: c['today'] as String,
        );
        expect(
          out.map((r) => r.toJson()).toList(),
          (c['expected'] as List).map((x) => Map<String, dynamic>.from(x as Map)).toList(),
        );
      });
    }
  });

  group('notification plan', () {
    final plan = vectors['notification_plan'] as Map<String, dynamic>;
    final reminderPlan = res.get('reminder_plan', 'plan_rappels_cm')!;
    test('with rappels_sms', () {
      final slots = ReminderEngine.notificationPlan(
        dueDate: plan['reminder_due_date'] as String,
        reminderPlan: reminderPlan,
        entitlements: (plan['entitlements'] as List).cast<String>(),
      );
      expect(slots.map((s) => s.toJson()).toList(),
          (plan['expected'] as List).map((x) => Map<String, dynamic>.from(x as Map)).toList());
    });
    test('without sms entitlement', () {
      final slots = ReminderEngine.notificationPlan(
        dueDate: plan['reminder_due_date'] as String,
        reminderPlan: reminderPlan,
        entitlements: const <String>[],
      );
      expect(slots.map((s) => s.toJson()).toList(),
          (plan['expected_without_sms'] as List).map((x) => Map<String, dynamic>.from(x as Map)).toList());
    });
  });

  // Rule 6 revised (D-14, MP-EM-01): `plan` names `base_plan` or carries its own object; `contact` may be absent.
  group('delivery_plan', () {
    final dp = vectors['delivery_plan'] as Map<String, dynamic>;
    final dpCases = (dp['cases'] as List).cast<Map<String, dynamic>>();
    test('has the 11 cases of the architect', () => expect(dpCases, hasLength(11)));
    for (final c in dpCases) {
      test(c['name'] as String, () {
        final plan = c['plan'] == 'base_plan' ? dp['base_plan'] : c['plan'];
        final contact = c['contact'];
        final slots = ReminderEngine.notificationPlan(
          dueDate: c['reminder_due_date'] as String,
          reminderPlan: Map<String, dynamic>.from(plan as Map),
          entitlements: (c['entitlements'] as List).cast<String>(),
          contact: contact is Map ? ReminderContact.fromJson(Map<String, dynamic>.from(contact)) : null,
        );
        expect(slots.map((s) => s.toJson()).toList(),
            (c['expected'] as List).map((x) => Map<String, dynamic>.from(x as Map)).toList());
      });
    }
  });

  group('rule 6 revised (D-14, MP-EM-01): branches outside the shared vectors', () {
    const due = '2026-03-10';
    List<Map<String, dynamic>> run(Map<String, dynamic> plan, List<String> ent, [ReminderContact? contact]) =>
        ReminderEngine.notificationPlan(dueDate: due, reminderPlan: plan, entitlements: ent, contact: contact)
            .map((s) => s.toJson())
            .toList();

    test('sms with rappels_sms, whatsapp with rappels_whatsapp, both with the wildcard; app always at the head', () {
      final plan = <String, dynamic>{
        'offsets_days': [0, -7, 3],
        'channels': {'-7': ['app', 'sms'], '0': ['sms'], '3': ['whatsapp']},
      };
      List<Object?> ch(List<String> ent) => run(plan, ent).map((s) => s['channels']).toList();
      expect(ch(['rappels_sms']), [['app', 'sms'], ['app', 'sms'], ['app']]);
      expect(ch(['rappels_whatsapp']), [['app'], ['app'], ['app', 'whatsapp']]);
      expect(ch(['*']), [['app', 'sms'], ['app', 'sms'], ['app', 'whatsapp']]);
    });

    test('a contact without email_verified never allows the e-mail; fromJson reads only a true boolean', () {
      final plan = <String, dynamic>{'offsets_days': [0], 'channels': {'0': ['email']}, 'channel_priority': ['email']};
      expect(run(plan, ['*'], const ReminderContact()), [
        {'offset': 0, 'send_date': due, 'channels': ['app']},
      ]);
      expect(ReminderContact.fromJson(const {}).emailVerified, isFalse);
      expect(ReminderContact.fromJson(const {'email_verified': 'true'}).emailVerified, isFalse);
      expect(ReminderContact.fromJson(const {'email_verified': true}).emailVerified, isTrue);
    });

    test('offsets_days or channels that are not of the expected type produce no crash', () {
      expect(run(<String, dynamic>{'offsets_days': 'x', 'channels': []}, const []), isEmpty);
      expect(run(<String, dynamic>{'channels': {'0': ['sms']}}, const ['*']), isEmpty);
      expect(run(<String, dynamic>{'offsets_days': [0], 'channels': ['sms']}, const ['*']), [
        {'offset': 0, 'send_date': due, 'channels': ['app']},
      ]);
      // 1.0 is a JSON integer (Number.isInteger(1) in TS): kept as offset 1, then deduplicated with 1.
      expect(run(<String, dynamic>{'offsets_days': [1.0, 1], 'channels': {}}, const []), [
        {'offset': 1, 'send_date': '2026-03-11', 'channels': ['app']},
      ]);
    });

    test('non-text channel values are ignored; an empty priority after reduction is absent', () {
      final plan = <String, dynamic>{
        'offsets_days': [0],
        'channels': {'0': [3, 'sms', null, 'email']},
        'channel_priority': ['fax', 7],
      };
      expect(run(plan, ['rappels_sms'], const ReminderContact(emailVerified: true)), [
        {'offset': 0, 'send_date': due, 'channels': ['app', 'sms', 'email']},
      ]);
    });

    test('a declared channel outside the priority leaves first, before the head of the chain', () {
      final plan = <String, dynamic>{
        'offsets_days': [0],
        'channels': {'0': ['sms', 'whatsapp', 'email']},
        'channel_priority': ['email', 'sms', 'email'],
      };
      expect(run(plan, ['*'], const ReminderContact(emailVerified: true)), [
        {'offset': 0, 'send_date': due, 'channels': ['app', 'whatsapp', 'email'], 'fallback': ['sms']},
      ]);
    });
  });

  test('manual reminder from an off-protocol act with next_due', () {
    final out = ReminderEngine.compute(
      protocol: const {'reference': 'birth_date', 'steps': <Map<String, dynamic>>[]},
      diseases: diseases,
      subject: const {'birth_date': '2024-01-01', 'created_at': '2024-01-02'},
      events: const [
        HealthEventInput(eventDate: '2026-10-01', disease: 'vermifugation', nextDue: '2027-01-01'),
      ],
      today: '2026-10-27',
    );
    expect(out.single.kind, 'manuel');
    expect(out.single.dueDate, '2027-01-01');
    expect(out.single.status, 'a_venir');
  });

  group('rule 8 (Q-PAR-WF-08): invalid elements ignored, never preventing the others', () {
    test('protocolIssues: steps (offset_days, code, disease) then the recurrence, step = code or null', () {
      Map<String, Object?> i(String? step, String field) => {'protocol': 'p', 'step': step, 'field': field, 'reason': 'invalide'};
      expect(ReminderEngine.protocolIssues({'code': 'p', 'steps': [{'code': 'a', 'disease': 'd', 'offset_days': 1}]}), isEmpty);
      expect(
          ReminderEngine.protocolIssues({
            'code': 'p',
            'steps': [
              7,
              {'code': '', 'disease': 5, 'offset_days': -36501},
              {'code': 3, 'disease': 'd', 'offset_days': 0},
            ],
          }),
          [i(null, 'offset_days'), i(null, 'code'), i(null, 'disease'), i('', 'offset_days'), i('', 'code'), i('', 'disease'), i(null, 'code')]);
      expect(ReminderEngine.protocolIssues({'code': 'p', 'recurring': {'disease': 'd', 'every_days': 365, 'after_step': 'a'}}), isEmpty);
      expect(ReminderEngine.protocolIssues({'code': 'p', 'recurring': {'every_days': 36501, 'after_step': null}}).map((x) => x['field']),
          ['recurring.every_days', 'recurring.disease', 'recurring.after_step']);
      expect(ReminderEngine.protocolIssues({'code': 'p', 'recurring': 'x'}).map((x) => x['field']), ['recurring.every_days', 'recurring.disease']);
      expect(ReminderEngine.protocolIssues({'code': 'p', 'recurring': null}), isEmpty);
      expect(ReminderEngine.protocolIssues({'steps': 'x'}), isEmpty);
      expect(ReminderEngine.protocolIssues(null), isEmpty);
      // 7.0 is a JSON integer for the API too (Number.isInteger(7) in TS): accepted.
      expect(ReminderEngine.protocolIssues({'code': 'p', 'steps': [{'code': 'a', 'disease': 'd', 'offset_days': 7.0}]}), isEmpty);
    });

    test('compute: invalid event dates and next_due ignored, non-object or code-less steps skipped, never throws', () {
      final protocol = {
        'code': 'p',
        'reference': 'birth_date',
        'steps': [null, {'disease': 'd', 'offset_days': 1}, {'code': 'ok', 'disease': 'd', 'offset_days': 10}],
      };
      final out = ReminderEngine.compute(
        protocol: protocol,
        diseases: const {},
        subject: const {'birth_date': '2026-01-01', 'created_at': '2026-01-01'},
        events: const [
          HealthEventInput(eventDate: 'abc', protocolStep: 'ok'),
          HealthEventInput(eventDate: '2026-01-02', disease: 'toux', nextDue: '2026-02-30'),
          HealthEventInput(eventDate: '2026-01-03T08:00:00Z', disease: 'grippe', nextDue: '2026-03-01'),
        ],
        today: '2026-01-05',
      );
      expect(out.map((r) => r.step), ['ok']);
      expect(
          ReminderEngine.compute(protocol: protocol, diseases: const {}, subject: const {'birth_date': '2026-02-30'}, events: const [], today: '2026-01-05'),
          isEmpty);
    });

    test('entityValidity ignores an invalid event_date and an every_days above 36500', () {
      const entity = EntityDecl(species: 's', validityRule: {'disease': 'r', 'default_every_days': 365}, pack: 'f@1.0.0', source: 'declaree');
      final v = entityValidity(entity, [
        {'species': 's', 'recurring': {'disease': 'r', 'every_days': 36501}},
      ], [
        {'disease': 'r', 'event_date': '1x'},
        {'disease': 'r', 'event_date': '2026-01-10'},
      ], '2026-11-29');
      expect(v!.toJson(), {'status': 'a_jour', 'valid_until': '2027-01-10', 'last_date': '2026-01-10', 'every_days': 365});
    });

    test('witness: every protocol of the served packs has no invalid element', () {
      final protocols = [for (final p in base) ...p.objects.where((o) => o['kind'] == 'vaccination_protocol')];
      expect(protocols.length, greaterThanOrEqualTo(3)); // volaille_chair_cm, volaille_ponte_cm, chien_cm
      for (final p in protocols) {
        expect([p['code'], ReminderEngine.protocolIssues(p)], [p['code'], isEmpty]);
      }
    });
  });
}
