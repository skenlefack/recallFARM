// Lot P1.4 mobfin (ME-01 to ME-04, MOB-MDP-01, E20, E14, E30): golden image of each new state at 360x640, text x1.3,
// no overflow, Android tap targets (48 dp) and labelled targets. Reference images are made on Linux (CI image):
// docker run --rm -v "$PWD:/w" -w /w/apps/mobile ghcr.io/cirruslabs/flutter:3.38.3 \
//   flutter test --update-goldens test/widgets/mobfin_golden_test.dart
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/trial_client.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/features/access/purge_notice.dart';
import 'package:recallfarm/features/health/reminder_detail_screen.dart';
import 'package:recallfarm/features/home/home_screen.dart';
import 'package:recallfarm/features/onboarding/account_screen.dart';
import 'package:recallfarm/features/settings/settings_screen.dart';
import 'package:recallfarm/features/subscription/subscription_screen.dart';

import 'access_read_only_test.dart' show kReadOnlyState, kReminderKey, kTrialState, rigWith;
import 'harness.dart';
import 'password_screens_test.dart' show FakePasswordAuth;
import 'purge_notice_test.dart' show FakePurgeNoticeClient, kRun;
import 'screens_golden_test.dart' show accountRig;
import 'trial_start_test.dart' show FakeTrialClient, kNoRightsState, plansWithTrial;

class GoldenCase {
  GoldenCase(this.name, this.build, this.rig, {this.before});
  final String name;
  final Widget Function() build;
  final Rig Function() rig;
  final Future<void> Function(WidgetTester t)? before;
}

Rig _trialRig(Rig rig, {Map<String, dynamic>? me}) {
  final previous = rig.api.handler;
  rig.api.handler = (m, p, b) {
    if (p == '/plans') return plansWithTrial();
    if (p == '/me') {
      return me ?? {'user': {'phone_verified': true, 'has_password': false}};
    }
    return previous(m, p, b);
  };
  rig.extraOverrides.add(trialClientProvider.overrideWithValue(FakeTrialClient(const [TrialAlreadyUsed()])));
  return rig;
}

OutboxEntry _held(int seq, String entity, String reason) => OutboxEntry(
    seq: seq,
    entity: entity,
    entityId: 'e$seq',
    op: 'upsert',
    clientRev: 1,
    payload: const {'farm_id': kFarmId},
    attempts: 0,
    status: 'held',
    lastError: reason);

/// The new states of lot P1.4 mobfin (also rendered with the real fonts for docs/screenshots/mobfin).
List<GoldenCase> mobfinCases() => <GoldenCase>[
      GoldenCase('ME01_E10_trial_banner', () => const HomeScreen(), () => rigWith(kTrialState)),
      GoldenCase('ME01_E10_read_only', () => const HomeScreen(), () => rigWith(kReadOnlyState)),
      GoldenCase('ME01_E21_read_only', () => const ReminderDetailScreen(reminderKey: kReminderKey),
          () => rigWith(kReadOnlyState)),
      GoldenCase('ME03_E10_read_only_trial_button', () => const HomeScreen(), () => _trialRig(rigWith(kNoRightsState))),
      GoldenCase('ME02_E50_trial_card', () => const SubscriptionScreen(), () => _trialRig(rigWith(kNoRightsState))),
      GoldenCase('ME02_E81_held_entries', () => const SettingsScreen(), () {
        final rig = rigWith(kReadOnlyState);
        rig.db.held.addAll([_held(1, 'daily_logs', 'essai_termine'), _held(2, 'health_events', 'essai_termine')]);
        return rig;
      }),
      GoldenCase('ME04_E10_purge_notice', () => const HomeScreen(), () {
        final rig = _trialRig(rigWith(kNoRightsState));
        rig.extraOverrides.addAll([
          purgeNoticeClientProvider.overrideWithValue(FakePurgeNoticeClient()),
          pendingPurgeNoticeProvider.overrideWithValue(const PurgeNotice(runId: kRun, deleteOn: '2026-12-10')),
        ]);
        return rig;
      }),
      GoldenCase('MDP_E02_password_login', () => const AccountScreen(), () {
        final rig = accountRig();
        rig.extraOverrides.add(passwordAuthClientProvider.overrideWithValue(FakePasswordAuth()));
        return rig;
      }, before: (t) async {
        await t.tap(find.text('Mot de passe').first);
        await t.pump();
      }),
      GoldenCase('MDP_E81_settings_connexion', () => const SettingsScreen(), () {
        final rig = _trialRig(rigWith(kTrialState), me: {'has_password': false, 'phone_verified': true});
        rig.extraOverrides.add(passwordAuthClientProvider.overrideWithValue(FakePasswordAuth()));
        return rig;
      }),
    ];

void main() {
  setUpAll(() {
    RfType.useBundledFonts = false;
    Dates.clock = () => DateTime(2026, 11, 10, 12);
  });
  tearDownAll(() => Dates.clock = DateTime.now);

  for (final c in mobfinCases()) {
    testWidgets('${c.name} @ 360x640 x1.3: no overflow, tap targets, golden', (t) async {
      final handle = t.ensureSemantics();
      await pumpScreen(t, c.build(), c.rig());
      await t.pump(const Duration(milliseconds: 400));
      if (c.before != null) {
        await c.before!(t);
        await t.pump(const Duration(milliseconds: 300));
      }
      expect(t.takeException(), isNull, reason: 'exception or overflow in ${c.name}');
      await expectLater(t, meetsGuideline(androidTapTargetGuideline));
      await expectLater(t, meetsGuideline(labeledTapTargetGuideline));
      await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/${c.name}_360x640.png'));
      handle.dispose();
      await t.pumpWidget(const SizedBox());
      await t.pump(const Duration(seconds: 1));
    });
  }
}
