import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/data/models.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/core/i18n/strings_fr.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/features/dogs/dog_profile_screen.dart';

import '../widgets/harness.dart';
import 'support.dart';

/// E30 / EF-CAN : fiche chien, etat de la rage, carnet, certificat Pro.
String fr(String k) => kStringsFr[k]!;

const _pro = EntitlementState(plan: 'pro', features: {'certificat_qr'}, quotas: {}, status: 'active', verified: true);

Map<String, dynamic> _dog({String sex = 'M', Map<String, dynamic>? attrs}) => {
      'id': 'd1', 'farm_id': kFarmId, 'name': 'Rex', 'sex': sex, 'breed': 'Berger', 'birth_date': '2023-04-02',
      'chip_number': '120093000418271', 'created_at': '2026-01-02T08:00:00Z', 'attributes': {'role': 'garde', 'weight_kg': 32.5, ...?attrs}
    };

Map<String, dynamic> _rabies(String date, {String id = 'h1'}) => {
      'id': id, 'farm_id': kFarmId, 'subject_type': 'dog', 'subject_id': 'd1', 'event_type': 'vaccination',
      'disease': 'rage', 'event_date': date, 'performed_by': 'Dr Ba', 'product_batch_no': 'L42'
    };

Rig _rig({List<Map<String, dynamic>> events = const [], EntitlementState? ent, Map<String, dynamic>? dog}) {
  final rig = Rig(speculations: const ['volaille', 'chien'], entitlements: ent);
  rig.db
    ..seed('dogs', [dog ?? _dog()])
    ..seed('health_events', events);
  return rig;
}

void main() {
  setUpAll(() => Dates.clock = () => DateTime(2026, 11, 10, 12));
  tearDownAll(() => Dates.clock = DateTime.now);

  group('RabiesState', () {
    final sp = speciesFor(const ['canin']);
    final dog = Dog({'id': 'd1'});
    HealthEvent ev(String date, {String disease = 'rage', String subject = 'd1'}) =>
        HealthEvent({'id': date, 'subject_id': subject, 'disease': disease, 'event_date': date});

    test('no rabies act: unknown', () {
      expect(RabiesState.of(dog, [ev('2026-01-01', disease: 'chppil'), ev('2026-01-01', subject: 'other')], sp, today: '2026-11-10').status, 'inconnu');
    });

    test('the latest act counts; valid until act + recurrence', () {
      final s = RabiesState.of(dog, [ev('2025-12-01'), ev('2026-06-01')], sp, today: '2026-11-10');
      expect(s.status, 'a_jour');
      expect(s.validUntil, '2027-06-01');
      expect(s.lastEvent!.eventDate, '2026-06-01');
    });

    test('expired once the validity date is past; valid on the last day', () {
      expect(RabiesState.of(dog, [ev('2025-11-09')], sp, today: '2026-11-10').status, 'expire');
      expect(RabiesState.of(dog, [ev('2025-11-10')], sp, today: '2026-11-10').status, 'a_jour');
    });
  });

  testWidgets('unknown dog', (t) async {
    await pumpRouted(t, const DogProfileScreen(id: 'zzz'), _rig());
    expect(find.text(fr('not_found')), findsOneWidget);
  });

  testWidgets('valid rabies on the free plan: card, header, health book and chips; certificate locked', (t) async {
    final rig = _rig(events: [_rabies('2026-06-01')]);
    await pumpRouted(t, const DogProfileScreen(id: 'd1'), rig, size: const Size(400, 1600));
    expect(find.text('Rex'), findsOneWidget);
    expect(find.textContaining('Berger'), findsOneWidget);
    expect(find.textContaining('120 093 000 418 271'), findsOneWidget);
    expect(find.textContaining(fr('rabies_a_jour').toUpperCase()), findsOneWidget);
    expect(find.text(fr('share_certificate')), findsNothing, reason: 'Pro only');
    expect(find.textContaining('32,5 kg'), findsOneWidget);
    expect(find.textContaining('L42'), findsOneWidget);
  });

  testWidgets('rabies due soon shows the countdown and the vet who did it', (t) async {
    final rig = _rig(events: [_rabies('2025-11-25')]);
    await pumpRouted(t, const DogProfileScreen(id: 'd1'), rig, size: const Size(400, 1600));
    expect(find.textContaining('Dr Ba'), findsWidgets);
  });

  testWidgets('expired rabies is flagged', (t) async {
    final rig = _rig(events: [_rabies('2024-01-01')]);
    await pumpRouted(t, const DogProfileScreen(id: 'd1'), rig, size: const Size(400, 1600));
    expect(find.textContaining(fr('rabies_expire').toUpperCase()), findsOneWidget);
  });

  testWidgets('no rabies record', (t) async {
    await pumpRouted(t, const DogProfileScreen(id: 'd1'), _rig(), size: const Size(400, 1600));
    expect(find.text(fr('rabies_no_record')), findsOneWidget);
    expect(find.textContaining(fr('rabies_inconnu').toUpperCase()), findsOneWidget);
  });

  testWidgets('Pro plan: share certificate opens the certificate screen', (t) async {
    final rig = _rig(events: [_rabies('2026-06-01')], ent: _pro);
    final router = await pumpRouted(t, const DogProfileScreen(id: 'd1'), rig, size: const Size(400, 1600));
    await t.tap(find.text(fr('share_certificate')));
    await t.pumpAndSettle();
    expect(location(router), '/health/certificate/h1');
  });

  testWidgets('boarding chip counts the day of the stay', (t) async {
    final rig = _rig(dog: _dog(attrs: {'boarding_start': '2026-11-08', 'boarding_end': '2026-11-15', 'box': 'B3'}));
    await pumpRouted(t, const DogProfileScreen(id: 'd1'), rig, size: const Size(400, 1600));
    expect(find.text('J3 / 8'), findsOneWidget);
    expect(find.text('B3'), findsOneWidget);
  });

  testWidgets('record act, invoice (announced), menu: edit, journal, genealogy by sex', (t) async {
    final rig = _rig();
    final router = await pumpRouted(t, const DogProfileScreen(id: 'd1'), rig, size: const Size(400, 1600));
    await t.tap(find.text(fr('invoice')));
    await t.pumpAndSettle();
    expect(find.text(fr('invoice_v1')), findsOneWidget);
    await t.tap(find.text(fr('ok')));
    await t.pumpAndSettle();

    for (final entry in {
      fr('edit'): '/livestock/add/dog',
      fr('daily_journal'): '/journal',
      fr('check_mating'): '/genealogy',
    }.entries) {
      await t.tap(find.byTooltip(fr('more_options')));
      await t.pumpAndSettle();
      await t.tap(find.text(entry.key));
      await t.pumpAndSettle();
      expect(location(router), entry.value);
      router.pop();
      await t.pumpAndSettle();
    }

    await t.tap(find.text(fr('record_act')));
    await t.pumpAndSettle();
    expect(location(router), '/health/new');
  });

  testWidgets('a female goes to the genealogy as the dam', (t) async {
    final rig = _rig(dog: _dog(sex: 'F'));
    await pumpRouted(t, const DogProfileScreen(id: 'd1'), rig, size: const Size(400, 1600));
    await t.tap(find.byTooltip(fr('more_options')));
    await t.pumpAndSettle();
    await t.tap(find.text(fr('check_mating')));
    await t.pumpAndSettle();
    expect(find.text('STUB /genealogy?dam=d1'), findsOneWidget);
  });
}
