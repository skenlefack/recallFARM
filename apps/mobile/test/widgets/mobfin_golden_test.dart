// Lot P1.4 mobfin (ME-01 to ME-04, MOB-MDP-01, E20, E14, E30): golden image of each new state at 360x640, text x1.3,
// no overflow, Android tap targets (48 dp) and labelled targets. Reference images are made on Linux (CI image):
// docker run --rm -v "$PWD:/w" -w /w/apps/mobile ghcr.io/cirruslabs/flutter:3.38.3 \
//   flutter test --update-goldens test/widgets/mobfin_golden_test.dart
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/password_auth_client.dart';
import 'package:recallfarm/core/api/trial_client.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/core/widgets/shell.dart';
import 'package:recallfarm/features/access/account_security.dart' show emailAddAvailableProvider;
import 'package:recallfarm/features/access/purge_notice.dart';
import 'package:recallfarm/features/dogs/dog_profile_screen.dart';
import 'package:recallfarm/features/health/health_screen.dart';
import 'package:recallfarm/features/livestock/batch_detail_screen.dart';
import 'package:recallfarm/features/my_data/my_data_screen.dart';
import 'package:recallfarm/features/health/reminder_detail_screen.dart';
import 'package:recallfarm/features/home/home_screen.dart';
import 'package:recallfarm/features/onboarding/account_screen.dart';
import 'package:recallfarm/features/settings/settings_screen.dart';
import 'package:recallfarm/features/subscription/subscription_screen.dart';

import 'access_read_only_test.dart' show kReadOnlyState, kReminderKey, kTrialState, rigWith;
import 'harness.dart';
import 'password_screens_test.dart' show FakePasswordAuth;
import 'purge_notice_test.dart' show FakePurgeNoticeClient, kRun;
import 'screens_golden_test.dart' show accountRig, consentRig, kBatchId, kDogId, richRig;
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

Rig _e50(List<TrialStartResult> results, {bool online = true}) {
  final rig = rigWith(kNoRightsState, online: online);
  final previous = rig.api.handler;
  rig.api.handler = (m, p, b) {
    if (!online) throw offlineError();
    if (p == '/plans') return plansWithTrial();
    if (p == '/me') return {'user': {'phone_verified': true, 'has_password': false}};
    return previous(m, p, b);
  };
  rig.extraOverrides.add(trialClientProvider.overrideWithValue(FakeTrialClient(results)));
  return rig;
}

Rig _withMe(Rig rig, Map<String, dynamic> me, {PasswordAuthClient? auth}) {
  final previous = rig.api.handler;
  rig.api.handler = (m, p, b) => m == 'GET' && p == '/me' ? me : previous(m, p, b);
  rig.extraOverrides.add(passwordAuthClientProvider.overrideWithValue(auth ?? FakePasswordAuth()));
  return rig;
}

Future<void> _tapText(WidgetTester t, String text, {bool settle = true}) async {
  // Lazy list: scroll the screen's list until the item is built (the text may appear twice, e.g. title and button).
  for (var i = 0; i < 20 && find.text(text).evaluate().isEmpty; i++) {
    await t.drag(find.byType(Scrollable).first, const Offset(0, -200));
    await t.pump();
  }
  final f = find.text(text).last;
  await t.ensureVisible(f);
  await t.pump();
  await t.tap(f);
  if (settle) {
    await t.pumpAndSettle();
  } else {
    await t.pump();
    await t.pump(const Duration(milliseconds: 50));
  }
}

Future<void> _menu(WidgetTester t, String item) async {
  await t.tap(find.byTooltip("Plus d'options").first);
  await t.pumpAndSettle();
  await t.tap(find.text(item).last);
  await t.pumpAndSettle();
}

const _kCta = 'Démarrer mon essai gratuit';

Rig _dogRig() {
  final rig = richRig();
  rig.db.tables['dogs']!.add({
    'id': 'd1', 'farm_id': kFarmId, 'name': 'Bobi', 'sex': 'M', 'breed': 'Berger', 'birth_date': '2026-09-01',
    'created_at': '2026-09-02T08:00:00Z',
  });
  return rig;
}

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
      GoldenCase('ME04_E10_shell_purge_notice', () => const AppShell(location: '/home', child: HomeScreen()), () {
        final rig = _trialRig(rigWith(kNoRightsState));
        rig.extraOverrides.addAll([
          purgeNoticeClientProvider.overrideWithValue(FakePurgeNoticeClient()),
          pendingPurgeNoticeProvider.overrideWithValue(const PurgeNotice(runId: kRun, deleteOn: '2026-12-10')),
        ]);
        return rig;
      }),
      // Revue fidelite 5: dialogs, errors and trial answers.
      GoldenCase('E20_health_filters', () => const HealthScreen(), _dogRig),
      GoldenCase('ME03_E50_offline', () => const SubscriptionScreen(), () => _e50(const [TrialAlreadyUsed()], online: false)),
      GoldenCase('ME03_E50_409', () => const SubscriptionScreen(), () => _e50(const [TrialAlreadyUsed()]),
          before: (t) => _tapText(t, _kCta, settle: false)),
      GoldenCase('ME03_E50_422', () => const SubscriptionScreen(),
          () => _e50(const [TrialUnavailable(TrialUnavailable.countryWithoutTrial)]),
          before: (t) => _tapText(t, _kCta, settle: false)),
      GoldenCase('ME03_E50_429', () => const SubscriptionScreen(),
          () => _e50(const [TrialRateLimited(Duration(minutes: 2))]),
          before: (t) => _tapText(t, _kCta, settle: false)),
      GoldenCase('MDP_E02_login_error', () => const AccountScreen(), () {
        final rig = accountRig();
        rig.extraOverrides
            .add(passwordAuthClientProvider.overrideWithValue(FakePasswordAuth()..next = const AuthInvalidCredentials()));
        return rig;
      }, before: (t) async {
        await t.tap(find.text('Mot de passe').first);
        await t.pump();
        await t.enterText(find.widgetWithText(TextField, 'Numéro ou adresse e-mail'), 'awa@exemple.cm');
        await t.enterText(find.widgetWithText(TextField, 'Mot de passe'), 'mauvais');
        await _tapText(t, 'Se connecter', settle: false);
      }),
      GoldenCase('MDP_E81_password_dialog', () => const SettingsScreen(),
          () => _withMe(Rig(api: FakeApi((m, p, b) => throw offlineError())), {'has_password': false}),
          before: (t) => _tapText(t, 'Créer mon mot de passe')),
      GoldenCase('MDP_E81_email_dialog', () => const SettingsScreen(),
          () => _withMe(Rig(api: FakeApi((m, p, b) => throw offlineError())), {'has_password': true})
            ..extraOverrides.add(emailAddAvailableProvider.overrideWithValue(true)),
          before: (t) => _tapText(t, 'Ajouter mon adresse')),
      GoldenCase('MDP_E65_delete_password_dialog', () => const MyDataScreen(),
          () => _withMe(consentRig(), {'has_password': true}),
          before: (t) => _tapText(t, 'Supprimer mon compte')),
      GoldenCase('E14_archive_dialog', () => const BatchDetailScreen(id: kBatchId), richRig,
          before: (t) => _menu(t, 'Archiver')),
      GoldenCase('E30_transfer_dialog', () => const DogProfileScreen(id: kDogId), richRig,
          before: (t) => _menu(t, 'Céder')),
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
