// P1.4 ME-05 (EF-ANA-01): events emitted by the screens through the existing AnalyticsService. One event per action,
// props of the closed catalogue only, nothing recorded while the farmer has not opted in (the switch belongs to the
// service), no personal data in props.
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/analytics/analytics_catalogue.dart';
import 'package:recallfarm/core/analytics/analytics_service.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/core/widgets/common.dart';
import 'package:recallfarm/features/economy/sales_screen.dart';
import 'package:recallfarm/features/genealogy/genealogy_screen.dart';
import 'package:recallfarm/features/health/certificate_screen.dart';
import 'package:recallfarm/features/health/health_event_form_screen.dart';
import 'package:recallfarm/features/livestock/subject_form_screen.dart';
import 'package:recallfarm/features/usage_events.dart';

import '../features/support.dart';
import 'access_read_only_test.dart' show kReminderKey, rigWith;
import 'trial_start_test.dart' show kNoRightsState;
import 'harness.dart';
import 'screens_golden_test.dart' show kBatchId, richRig;
import 'synthetic_packs.dart';

const _kBuffer = 'analytics.buffer';

/// Events recorded so far by the service of [rig] (name + props).
List<String> recorded(Rig rig) {
  final raw = rig.db.kv[_kBuffer];
  if (raw == null) return const [];
  return [for (final e in jsonDecode(raw) as List) '${(e as Map)['name']} ${jsonEncode(e['props'])}'];
}

List<String> names(Rig rig) => [for (final e in recorded(rig)) e.split(' ').first];

const _tall = Size(412, 2400);

Rig optedIn(Rig rig) {
  rig.db.kv[AnalyticsService.kEnabledKey] = '1';
  return rig;
}

Future<void> save(WidgetTester t, String label) async {
  final b = find.widgetWithText(PillButton, label);
  await t.ensureVisible(b);
  await t.tap(b);
  await t.pumpAndSettle();
}

Future<void> pickFirstDropdown(WidgetTester t, String option) async {
  await t.tap(find.byType(DropdownButtonFormField<String>).first);
  await t.pumpAndSettle();
  await t.tap(find.text(option).last);
  await t.pumpAndSettle();
}

Future<void> pickDropdown(WidgetTester t, String labelStart, String option) async {
  final f = find.byWidgetPredicate((w) =>
      w is DropdownButtonFormField<String> && (w.decoration.labelText ?? '').toLowerCase().startsWith(labelStart.toLowerCase()));
  await t.tap(f);
  await t.pumpAndSettle();
  await t.tap(find.text(option).last);
  await t.pumpAndSettle();
}

void main() {
  setUpAll(() {
    RfType.useBundledFonts = false;
    Dates.clock = () => DateTime(2026, 11, 10, 12);
  });
  tearDownAll(() => Dates.clock = DateTime.now);

  group('screen_view', () {
    testWidgets('one event per display, with the screen code only', (t) async {
      final rig = optedIn(Rig());
      await pumpRouted(t, const TrackedScreen('E50', SizedBox()), rig);
      expect(recorded(rig), ['screen_view {"screen":"E50"}']);
    });

    testWidgets('a form screen reports its own code', (t) async {
      final rig = optedIn(richRig());
      await pumpRouted(t, const HealthEventFormScreen(subjectRef: 'batch:$kBatchId'), rig, size: _tall);
      expect(recorded(rig).first, 'screen_view {"screen":"E22"}');
    });

    testWidgets('locked screens (genealogy, certificate) report their code too', (t) async {
      final rig = optedIn(Rig(entitlements: kNoRightsState));
      await pumpRouted(t, const GenealogyScreen(), rig);
      expect(recorded(rig), ['screen_view {"screen":"E16"}']);
      final rig2 = optedIn(Rig(entitlements: kNoRightsState));
      await pumpRouted(t, const CertificateScreen(eventId: 'e1'), rig2);
      expect(recorded(rig2), ['screen_view {"screen":"E23"}']);
    });

    testWidgets('opted out (default): nothing recorded, nothing sent', (t) async {
      final rig = richRig();
      await pumpRouted(t, const HealthEventFormScreen(subjectRef: 'batch:$kBatchId'), rig, size: _tall);
      expect(rig.db.kv.containsKey(_kBuffer), isFalse);
      expect(rig.api.calls, isEmpty);
    });
  });

  group('actions', () {
    testWidgets('a care act: health_event_created with offline=false when online', (t) async {
      final rig = optedIn(richRig());
      await pumpRouted(t, const HealthEventFormScreen(subjectRef: 'batch:$kBatchId'), rig, size: _tall);
      await pickDropdown(t, 'maladie', 'Newcastle');
      await save(t, 'Enregistrer & programmer le rappel');
      expect(names(rig), ['screen_view', 'health_event_created']);
      expect(recorded(rig).last.split(' ').last, '{"offline":false}');
    });

    testWidgets('a care act made offline carries offline=true', (t) async {
      final rig = richRig();
      rig.connectivity.isOnline = false;
      optedIn(rig);
      await pumpRouted(t, const HealthEventFormScreen(subjectRef: 'batch:$kBatchId'), rig, size: _tall);
      await pickDropdown(t, 'maladie', 'Newcastle');
      await save(t, 'Enregistrer & programmer le rappel');
      expect(recorded(rig).last, 'health_event_created {"offline":true}');
    });

    testWidgets('confirming a reminder: reminder_confirmed (channel app) and health_event_created', (t) async {
      final rig = optedIn(rigWith(kLegacyFreeState));
      await pumpRouted(t, const HealthEventFormScreen(reminderKey: kReminderKey), rig, size: _tall);
      await save(t, 'Enregistrer & programmer le rappel');
      expect(names(rig), containsAll(['health_event_created', 'reminder_confirmed']));
      expect(recorded(rig), contains('reminder_confirmed {"channel":"app","offline":false}'));
    });

    testWidgets('a batch created: batch_created, no identifier in the props', (t) async {
      final rig = optedIn(Rig(speculations: const [kSynthEntityBatch], packs: syntheticPacks()));
      await pumpRouted(t, const SubjectFormScreen(type: 'batch'), rig, size: _tall);
      await t.enterText(find.byWidgetPredicate((w) => w is TextField && w.keyboardType == TextInputType.number).first, '300');
      await save(t, 'Enregistrer');
      expect(names(rig), ['screen_view', 'batch_created']);
      expect(recorded(rig).last.split(' ').last, '{"offline":false}');
    });

    testWidgets('a dog added: animal_added', (t) async {
      final rig = optedIn(Rig(speculations: const [], packs: syntheticPacks()));
      await pumpRouted(t, const SubjectFormScreen(type: 'dog'), rig, size: _tall);
      await t.enterText(find.byType(TextField).at(0), 'Bella');
      await pickFirstDropdown(t, 'M');
      await save(t, 'Enregistrer');
      expect(names(rig), ['screen_view', 'animal_added']);
      expect(jsonEncode(recorded(rig)), isNot(contains('Bella')));
    });

    testWidgets('a sale recorded: sale_recorded without any amount or name', (t) async {
      final rig = optedIn(richRig());
      await pumpRouted(t, const SaleFormScreen(), rig, size: _tall);
      await pickFirstDropdown(t, 'Œufs (plateau)');
      await t.enterText(find.byType(TextFormField).at(0), '10');
      await t.enterText(find.byType(TextFormField).at(1), '500');
      await save(t, 'Enregistrer');
      expect(names(rig), ['sale_recorded']);
      expect(recorded(rig).last.split(' ').last, '{"offline":false}');
    });

    testWidgets('opted out: an action records nothing', (t) async {
      final rig = Rig(speculations: const [kSynthEntityBatch], packs: syntheticPacks());
      await pumpRouted(t, const SubjectFormScreen(type: 'batch'), rig, size: _tall);
      await t.enterText(find.byWidgetPredicate((w) => w is TextField && w.keyboardType == TextInputType.number).first, '300');
      await save(t, 'Enregistrer');
      expect(rig.db.tables['batches'], hasLength(1), reason: 'the action itself worked');
      expect(rig.db.kv.containsKey(_kBuffer), isFalse);
    });
  });

  group('helpers', () {
    testWidgets('snooze, subscription and signup events use catalogue props only', (t) async {
      final rig = optedIn(Rig());
      late WidgetRef ref;
      await pumpRouted(
          t,
          Consumer(builder: (c, r, _) {
            ref = r;
            return const SizedBox();
          }),
          rig);
      await UsageEvents.reminderSnoozed(ref, days: 3);
      await UsageEvents.reminderSnoozed(ref, days: 400); // clamped to the catalogue bound, never refused
      await UsageEvents.subscriptionStarted(ref);
      await UsageEvents.signup(ref);
      expect(recorded(rig), [
        'reminder_snoozed {"days":3}',
        'reminder_snoozed {"days":60}',
        'subscription_started {"trial":false}',
        'signup {}',
      ]);
    });

    test('every emitted event exists in the catalogue', () {
      for (final n in [
        'screen_view',
        'reminder_confirmed',
        'reminder_snoozed',
        'animal_added',
        'batch_created',
        'health_event_created',
        'sale_recorded',
        'subscription_started',
        'signup',
      ]) {
        expect(AnalyticsEvent.values.map((e) => e.wireName), contains(n));
      }
    });
  });
}
