// Lot P1.4 ME-01 (D-11 points 3, 4 and 6): trial banner, read-only banner and lock on every entry, « Fait » on a
// reminder always active, clear message when the gate refuses a write. 360x640, text x1.3, tap targets 48 dp.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/core/entitlements/write_gate.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/core/widgets/common.dart';
import 'package:recallfarm/features/access/access.dart';
import 'package:recallfarm/features/economy/sales_screen.dart';
import 'package:recallfarm/features/health/health_event_form_screen.dart';
import 'package:recallfarm/features/health/health_screen.dart';
import 'package:recallfarm/features/health/reminder_detail_screen.dart';
import 'package:recallfarm/features/home/home_screen.dart';
import 'package:recallfarm/features/journal/journal_screen.dart';
import 'package:recallfarm/features/livestock/livestock_screen.dart';
import 'package:recallfarm/features/tasks/tasks_screen.dart';

import 'harness.dart';
import 'screens_golden_test.dart' show richRig;

const kReminderKey = 'd1:chppil_s12';

/// Trial in progress (signed token v2), last day included given by the server in the country time zone.
const kTrialState = EntitlementState(
  plan: 'pro',
  features: {'carnet', 'rappels_locaux'},
  quotas: {},
  status: 'essai',
  verified: true,
  trial: TrialInfo(lastDay: '2026-12-12', timezone: 'Africa/Douala'),
);

/// Trial over without payment (TRIAL_ENFORCEMENT=on): read-only, « Fait » allowed by the policy of the packs.
const kReadOnlyState = EntitlementState(
  plan: 'pro',
  features: {},
  quotas: {},
  status: 'lecture_seule',
  verified: true,
  readOnly: true,
  readOnlyReason: 'essai_termine',
);

/// The rich rig of the goldens (a batch, an act, a task, an alert) with [state] as rights.
Rig rigWith(EntitlementState state, {bool online = true}) {
  final base = richRig(online: online);
  final rig = Rig(entitlements: state, api: base.api, online: online);
  rig.db.tables
    ..clear()
    ..addAll(base.db.tables);
  rig.db.kv.addAll(base.db.kv);
  // A puppy whose CHPPiL step is due on 2026-11-24 (open reminder `d1:chppil_s12`).
  rig.db.tables['dogs']!.add({
    'id': 'd1', 'farm_id': kFarmId, 'name': 'Rex', 'sex': 'M', 'breed': 'Berger', 'birth_date': '2026-09-01',
    'created_at': '2026-09-02T08:00:00Z',
  });
  return rig;
}

const kBlocked = 'Vos données restent visibles. Payez pour continuer à saisir.';

PillButton pill(WidgetTester t, String label) =>
    t.widget<PillButton>(find.ancestor(of: find.text(label), matching: find.byType(PillButton)).first);

void main() {
  setUpAll(() {
    RfType.useBundledFonts = false;
    Dates.clock = () => DateTime(2026, 11, 10, 12);
  });
  tearDownAll(() => Dates.clock = DateTime.now);

  group('trial banner', () {
    testWidgets('E10 shows « Essai gratuit jusqu\'au {last_day} inclus » with the date of the token', (t) async {
      await pumpScreen(t, const HomeScreen(), rigWith(kTrialState));
      await t.pump(const Duration(milliseconds: 300));
      expect(find.text('Essai gratuit jusqu\'au 12 décembre 2026 inclus'), findsOneWidget);
      expect(find.text(kBlocked), findsNothing);
      expect(t.takeException(), isNull);
    });

    testWidgets('no banner for a server without the trial (legacy rights)', (t) async {
      await pumpScreen(t, const HomeScreen(), richRig());
      await t.pump(const Duration(milliseconds: 300));
      expect(find.textContaining('Essai gratuit'), findsNothing);
      expect(find.text(kBlocked), findsNothing);
    });

    testWidgets('English text', (t) async {
      await pumpScreen(t, const Scaffold(body: TrialBanner(lastDay: '2026-12-12')), richRig(), locale: const Locale('en'));
      expect(find.textContaining('Free trial until'), findsOneWidget);
      expect(find.textContaining('inclusive'), findsOneWidget);
    });
  });

  group('read-only', () {
    testWidgets('E10: banner with the way to the plans, 48 dp targets, no overflow at x1.3', (t) async {
      final handle = t.ensureSemantics();
      await pumpScreen(t, const HomeScreen(), rigWith(kReadOnlyState));
      await t.pump(const Duration(milliseconds: 300));
      expect(find.text(kBlocked), findsOneWidget);
      expect(find.text('Vous pouvez toujours cocher « Fait » sur un rappel.'), findsOneWidget);
      expect(find.text('Voir les formules'), findsOneWidget);
      expect(t.takeException(), isNull);
      await expectLater(t, meetsGuideline(androidTapTargetGuideline));
      await expectLater(t, meetsGuideline(labeledTapTargetGuideline));
      handle.dispose();
    });

    testWidgets('E21: « Confirmer » stays active, « Reporter » and « Annuler le rappel » are locked', (t) async {
      await pumpScreen(t, const ReminderDetailScreen(reminderKey: kReminderKey), rigWith(kReadOnlyState));
      await t.pump(const Duration(milliseconds: 300));
      expect(find.text(kBlocked), findsOneWidget);
      expect(pill(t, 'Confirmer').onPressed, isNotNull);
      expect(pill(t, 'Reporter').onPressed, isNull);
      final cancel = t.widget<TextButton>(find.ancestor(of: find.text('Annuler le rappel'), matching: find.byType(TextButton)));
      expect(cancel.onPressed, isNull);
      expect(t.takeException(), isNull);
    });

    testWidgets('E21 in trial: nothing locked', (t) async {
      await pumpScreen(t, const ReminderDetailScreen(reminderKey: kReminderKey), rigWith(kTrialState));
      await t.pump(const Duration(milliseconds: 300));
      expect(pill(t, 'Reporter').onPressed, isNotNull);
    });

    testWidgets('E22 confirming a reminder (« Fait ») is allowed, without stock consumption', (t) async {
      await pumpScreen(t, const HealthEventFormScreen(reminderKey: kReminderKey), rigWith(kReadOnlyState));
      await t.pump(const Duration(milliseconds: 300));
      expect(pill(t, 'Enregistrer & programmer le rappel').onPressed, isNotNull);
      // The stock consumption (an entry) is not offered in read-only.
      expect(find.text('Sortie de stock du produit'), findsNothing);
    });

    testWidgets('E22 an ordinary act is locked', (t) async {
      await pumpScreen(t, const HealthEventFormScreen(), rigWith(kReadOnlyState));
      await t.pump(const Duration(milliseconds: 300));
      expect(pill(t, 'Enregistrer & programmer le rappel').onPressed, isNull);
      expect(find.text('Saisie bloquée : payez pour continuer.'), findsOneWidget);
    });

    testWidgets('E13 journal: save locked with its reason', (t) async {
      final rig = rigWith(kReadOnlyState);
      await pumpScreen(t, const JournalScreen(), rig);
      await t.pump(const Duration(milliseconds: 300));
      expect(find.text(kBlocked), findsOneWidget);
      expect(pill(t, 'Enregistrer').onPressed, isNull);
      expect(find.text('Saisie bloquée : payez pour continuer.'), findsOneWidget);
      expect(t.takeException(), isNull);
    });

    testWidgets('forms of the simple pages (sale) are locked', (t) async {
      await pumpScreen(t, const SaleFormScreen(), rigWith(kReadOnlyState));
      await t.pump(const Duration(milliseconds: 300));
      expect(pill(t, 'Enregistrer').onPressed, isNull);
      expect(t.takeException(), isNull);
    });

    testWidgets('lists: add buttons locked (cheptel, santé, tâches)', (t) async {
      await pumpScreen(t, const LivestockScreen(), rigWith(kReadOnlyState));
      await t.pump(const Duration(milliseconds: 300));
      expect(pill(t, 'Journal du jour').onPressed, isNull);
      expect(find.text(kBlocked), findsOneWidget);

      await pumpScreen(t, const HealthScreen(), rigWith(kReadOnlyState));
      await t.pump(const Duration(milliseconds: 300));
      expect(find.byWidgetPredicate((w) => w is PillButton && w.onPressed == null && w.expand), findsOneWidget);

      await pumpScreen(t, const TasksScreen(), rigWith(kReadOnlyState));
      await t.pump(const Duration(milliseconds: 300));
      expect(pill(t, 'Nouvelle tâche').onPressed, isNull);
      final box = t.widget<CheckboxListTile>(find.byType(CheckboxListTile).first);
      expect(box.onChanged, isNull);
    });
  });

  group('guardWrite', () {
    testWidgets('a write refused by the gate shows the read-only message, nothing else', (t) async {
      bool? result;
      await pumpScreen(
        t,
        Scaffold(
          body: Builder(
            builder: (c) => TextButton(
              onPressed: () async => result = await guardWrite(c, () async {
                throw const ReadOnlyException(WriteCheck(allowed: false, scope: 'ferme', readOnly: true));
              }),
              child: const Text('go'),
            ),
          ),
        ),
        richRig(),
      );
      await t.tap(find.text('go'));
      await t.pump();
      await t.pump(const Duration(milliseconds: 100));
      expect(result, isFalse);
      expect(find.text(kBlocked), findsOneWidget);
    });

    testWidgets('an allowed write returns true without message', (t) async {
      bool? result;
      await pumpScreen(
        t,
        Scaffold(
          body: Builder(
            builder: (c) => TextButton(onPressed: () async => result = await guardWrite(c, () async {}), child: const Text('go')),
          ),
        ),
        richRig(),
      );
      await t.tap(find.text('go'));
      await t.pump();
      expect(result, isTrue);
      expect(find.byType(SnackBar), findsNothing);
    });
  });
}
