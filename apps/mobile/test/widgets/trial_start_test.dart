// Lot P1.4 ME-02 (E50 trial card instead of Decouverte, writes waiting for payment in Settings) and ME-03 (« Demarrer
// mon essai gratuit » on E50, on the read-only banner; online only; 201, 200, 409, 422 by reason, no proven
// identifier, no offer -> no button), EF-ABO-01, D-11 points 3, 4 and 10.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/trial_client.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/core/widgets/common.dart';
import 'package:recallfarm/features/access/account_profile.dart';
import 'package:recallfarm/features/access/held_entries_panel.dart';
import 'package:recallfarm/features/access/trial_start.dart';
import 'package:recallfarm/features/home/home_screen.dart';
import 'package:recallfarm/features/settings/settings_screen.dart';
import 'package:recallfarm/features/subscription/subscription_screen.dart';

import 'access_read_only_test.dart' show kTrialState;
import 'harness.dart';
import 'subscription_test.dart' show plansBody;
import 'usage_events_test.dart' show optedIn, recorded;

/// `GET /v1/plans` after the trial (contract 0.4.0): Decouverte is no longer listed, `trial` is the country's offer.
Map<String, dynamic> plansWithTrial({bool trial = true}) {
  final body = plansBody();
  body['data'] = [for (final p in body['data'] as List) if ((p as Map)['code'] != 'decouverte') p];
  body['trial'] = trial
      ? {'code': 'essai_standard', 'plan': 'pro', 'duration_days': 5, 'features': ['carnet'], 'quotas': {'sms_per_month': 10, 'farms': 1}}
      : null;
  return body;
}

/// Records the calls; answers with [results] in order (the last one repeats).
class FakeTrialClient implements TrialClient {
  FakeTrialClient(this.results);
  final List<TrialStartResult> results;
  int calls = 0;

  @override
  Future<TrialStartResult> startTrial() async {
    calls++;
    await Future<void>.delayed(const Duration(milliseconds: 10));
    return results[(calls - 1).clamp(0, results.length - 1)];
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError('${invocation.memberName}');
}

/// Read-only of an account that never had a trial nor a subscription (former free account, server enforcing).
const kNoRightsState = EntitlementState(
  plan: null,
  features: {},
  quotas: {},
  status: 'lecture_seule',
  verified: true,
  readOnly: true,
  readOnlyReason: 'aucun_droit',
);

Rig e50Rig({
  bool online = true,
  EntitlementState? state,
  bool trial = true,
  Map<String, dynamic>? me,
  required FakeTrialClient client,
}) {
  final rig = Rig(
    online: online,
    entitlements: state,
    api: FakeApi((m, p, b) {
      if (!online) throw offlineError();
      if (p == '/plans') return plansWithTrial(trial: trial);
      if (p == '/me') return me ?? {'user': {'phone_verified': true, 'email_verified': false, 'has_password': false}};
      throw offlineError();
    }),
  );
  rig.extraOverrides.add(trialClientProvider.overrideWithValue(client));
  return rig;
}

const kBig = Size(400, 1600);
const kCta = 'Démarrer mon essai gratuit';

PillButton? ctaButton(WidgetTester t, [String label = kCta]) {
  final f = find.ancestor(of: find.text(label), matching: find.byType(PillButton));
  return f.evaluate().isEmpty ? null : t.widget<PillButton>(f.first);
}

Future<void> pumpE50(WidgetTester t, Rig rig) async {
  await pumpScreen(t, const SubscriptionScreen(), rig, size: kBig, textScale: 1.0);
  await t.pump(const Duration(milliseconds: 300));
}

Future<void> tapCta(WidgetTester t, [String label = kCta]) async {
  await t.tap(find.text(label));
  await t.pump();
  await t.pump(const Duration(milliseconds: 50));
}

void main() {
  setUpAll(() {
    RfType.useBundledFonts = false;
    Dates.clock = () => DateTime(2026, 11, 10, 12);
  });
  tearDownAll(() => Dates.clock = DateTime.now);

  group('ME-02 E50 trial card', () {
    testWidgets('replaces Decouverte: title, price after the trial, features and quotas of the offer', (t) async {
      await pumpE50(t, e50Rig(client: FakeTrialClient(const [TrialAlreadyUsed()])));
      expect(find.text('Essai gratuit 5 jours'), findsOneWidget);
      expect(find.textContaining('Gratuit pendant 5 jours, puis'), findsOneWidget);
      expect(find.text('• Toutes les fonctions Pro'), findsOneWidget);
      expect(find.text('• 10 SMS de rappel pendant l\'essai'), findsOneWidget);
      expect(find.text('• 1 exploitation'), findsOneWidget);
      expect(find.text('• Sans carte, sans engagement'), findsOneWidget);
      expect(find.text('Découverte'), findsNothing);
      expect(t.takeException(), isNull);
    });

    testWidgets('no offer (trial: null) -> no trial card, no button', (t) async {
      await pumpE50(t, e50Rig(trial: false, client: FakeTrialClient(const [TrialAlreadyUsed()])));
      expect(find.text('Essai gratuit 5 jours'), findsNothing);
      expect(find.text(kCta), findsNothing);
    });

    testWidgets('offline: the offer comes from the packs, Decouverte (retired) is not offered', (t) async {
      final client = FakeTrialClient(const [TrialAlreadyUsed()]);
      await pumpE50(t, e50Rig(online: false, client: client));
      expect(find.text('Essai gratuit 5 jours'), findsOneWidget);
      expect(find.text('Découverte'), findsNothing);
    });

    testWidgets('during a trial: running line on the card, Pro can be bought', (t) async {
      await pumpE50(t, e50Rig(state: kTrialState, client: FakeTrialClient(const [TrialAlreadyUsed()])));
      expect(find.text('Essai gratuit jusqu\'au 12 décembre 2026 inclus'), findsOneWidget);
      expect(find.text(kCta), findsNothing);
      expect(ctaButton(t, 'Choisir Pro')?.onPressed, isNotNull);
    });

    testWidgets('360x640 x1.3: no overflow, 48 dp targets', (t) async {
      final handle = t.ensureSemantics();
      await pumpScreen(t, const SubscriptionScreen(), e50Rig(client: FakeTrialClient(const [TrialAlreadyUsed()])));
      await t.pump(const Duration(milliseconds: 300));
      expect(t.takeException(), isNull);
      await expectLater(t, meetsGuideline(androidTapTargetGuideline));
      handle.dispose();
    });
  });

  group('ME-03 trial start', () {
    testWidgets('201: one call, the trial line replaces the button (last day of the answer)', (t) async {
      final client = FakeTrialClient(const [
        TrialStarted(created: true, entitlements: {'status': 'essai', 'trial': {'last_day': '2026-11-15'}}),
      ]);
      await pumpE50(t, e50Rig(client: client));
      expect(ctaButton(t)?.onPressed, isNotNull);
      await tapCta(t);
      expect(client.calls, 1);
      expect(find.text('Essai gratuit jusqu\'au 15 novembre 2026 inclus'), findsOneWidget);
      expect(find.text(kCta), findsNothing);
    });

    testWidgets('200 (trial already running on this account): same line', (t) async {
      final client = FakeTrialClient(const [
        TrialStarted(created: false, entitlements: {'trial': {'last_day': '2026-11-14'}}),
      ]);
      await pumpE50(t, e50Rig(client: client));
      await tapCta(t);
      expect(find.text('Essai gratuit jusqu\'au 14 novembre 2026 inclus'), findsOneWidget);
    });

    testWidgets('double tap: one call only', (t) async {
      final client = FakeTrialClient(const [TrialStarted(created: true, entitlements: {})]);
      await pumpE50(t, e50Rig(client: client));
      await t.tap(find.text(kCta));
      await t.tap(find.text(kCta), warnIfMissed: false);
      await t.pump(const Duration(milliseconds: 50));
      expect(client.calls, 1);
    });

    testWidgets('409: « Votre essai gratuit a deja ete utilise. Choisissez une formule. »', (t) async {
      final client = FakeTrialClient(const [TrialAlreadyUsed()]);
      await pumpE50(t, e50Rig(client: client));
      await tapCta(t);
      expect(find.text('Votre essai gratuit a déjà été utilisé. Choisissez une formule.'), findsOneWidget);
      expect(find.text(kCta), findsNothing);
    });

    for (final (reason, text) in const [
      ('pays_sans_essai', 'L\'essai gratuit n\'est pas proposé dans votre pays. Choisissez une formule.'),
      ('aucun_identifiant_prouve', 'Confirmez votre numéro ou votre adresse e-mail pour démarrer l\'essai'),
      ('compte_inconnu', 'Votre compte est introuvable. Déconnectez-vous puis reconnectez-vous.'),
      ('fenetre_impossible', 'L\'essai ne peut pas démarrer pour le moment. Réessayez plus tard ou choisissez une formule.'),
      ('motif_futur', 'L\'essai gratuit n\'est pas disponible pour ce compte. Choisissez une formule.'),
    ]) {
      testWidgets('422 $reason: button hidden, text of the reason', (t) async {
        await pumpE50(t, e50Rig(client: FakeTrialClient([TrialUnavailable(reason)])));
        await tapCta(t);
        expect(find.text(text), findsOneWidget);
        expect(find.text(kCta), findsNothing);
      });
    }

    testWidgets('offline (E50): readable inactive button (opacity 0.6), reason under it, no call', (t) async {
      final client = FakeTrialClient(const [TrialStarted(created: true, entitlements: {})]);
      await pumpE50(t, e50Rig(online: false, client: client));
      expect(find.text(kCta), findsOneWidget);
      expect(t.widget<Opacity>(find.ancestor(of: find.text(kCta), matching: find.byType(Opacity)).first).opacity, 0.6);
      await t.tap(find.text(kCta), warnIfMissed: false);
      await t.pump();

      expect(find.text('Il faut du réseau pour démarrer l\'essai'), findsOneWidget);
      expect(client.calls, 0);
    });

    testWidgets('no proven identifier (GET /me): proof text instead of the button', (t) async {
      final client = FakeTrialClient(const [TrialStarted(created: true, entitlements: {})]);
      await pumpE50(t, e50Rig(client: client, me: {'user': {'phone_verified': false, 'email_verified': false}}));
      expect(find.text('Confirmez votre numéro ou votre adresse e-mail pour démarrer l\'essai'), findsOneWidget);
      expect(find.text(kCta), findsNothing);
    });

    testWidgets('429: message, button inactive during the wait (no second call), active again after it', (t) async {
      final client = FakeTrialClient(const [TrialRateLimited(Duration(milliseconds: 300))]);
      await pumpE50(t, e50Rig(client: client));
      await tapCta(t);
      expect(find.text('Trop de demandes. Réessayez dans 1 min.'), findsOneWidget);
      expect(ctaButton(t)?.onPressed, isNull);
      await t.tap(find.text(kCta), warnIfMissed: false);
      await t.pump();
      expect(client.calls, 1);
      await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 350)));
      await t.pump(const Duration(milliseconds: 350));
      expect(ctaButton(t)?.onPressed, isNotNull);
    });

    testWidgets('server error: short message, button stays', (t) async {
      final client = FakeTrialClient([TrialFailed(ApiException(code: 'SERVER_ERROR', message: 'x', status: 500))]);
      await pumpE50(t, e50Rig(client: client));
      await tapCta(t);
      expect(find.text('Le service ne répond pas. Réessayez dans un moment.'), findsOneWidget);
      expect(ctaButton(t)?.onPressed, isNotNull);
    });

    testWidgets('rights alone exclude the button: no GET /plans for the offer, no GET /me', (t) async {
      final client = FakeTrialClient(const [TrialAlreadyUsed()]);
      final rig = e50Rig(state: kTrialState, client: client);
      await pumpScreen(t, const Scaffold(body: TrialStartAction()), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 200));
      expect(rig.api.count('GET', '/plans'), 0);
      expect(rig.api.count('GET', '/me'), 0);
    });

    testWidgets('offline (E50, read-only banner): inactive button announced disabled, reason as live region', (t) async {
      final handle = t.ensureSemantics();
      await pumpE50(t, e50Rig(online: false, client: FakeTrialClient(const [TrialAlreadyUsed()])));
      expect(find.byIcon(Icons.wifi_off_rounded), findsNothing);
      expect(t.getSemantics(find.bySemanticsLabel(kCta)), containsSemantics(isButton: true, hasEnabledState: true, isEnabled: false));
      expect(t.getSemantics(find.text("Il faut du réseau pour démarrer l'essai")), containsSemantics(isLiveRegion: true));
      handle.dispose();
    });

    testWidgets('ME-05: 201 emits subscription_started {trial: true} once', (t) async {
      final rig = optedIn(e50Rig(client: FakeTrialClient(const [TrialStarted(created: true, entitlements: {})])));
      await pumpE50(t, rig);
      await tapCta(t);
      expect(recorded(rig).where((e) => e.startsWith('subscription_started')), ['subscription_started {"trial":true}']);
    });

    testWidgets('ME-05: 200 (trial already running) emits nothing', (t) async {
      final rig200 = optedIn(e50Rig(client: FakeTrialClient(const [TrialStarted(created: false, entitlements: {})])));
      await pumpE50(t, rig200);
      await tapCta(t);
      expect(recorded(rig200).where((e) => e.startsWith('subscription_started')), isEmpty);
    });

    testWidgets('read-only banner (E10) carries the button for an account without trial nor subscription', (t) async {
      final client = FakeTrialClient(const [TrialStarted(created: true, entitlements: {'trial': {'last_day': '2026-11-15'}})]);
      await pumpScreen(t, const HomeScreen(), e50Rig(state: kNoRightsState, client: client), size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 300));
      expect(find.text('Vos données restent visibles. Payez pour continuer à saisir.'), findsOneWidget);
      await tapCta(t);
      expect(client.calls, 1);
      expect(find.text('Essai gratuit jusqu\'au 15 novembre 2026 inclus'), findsOneWidget);
    });

    test('rule of the conditions (no trial, no subscription, offer known)', () {
      const offer = TrialOffer(code: 'e', plan: 'pro', durationDays: 5, quotas: {}, fromServer: true);
      expect(trialOfferStatus(ent: kNoRightsState, offer: null), TrialOfferStatus.hidden);
      expect(trialOfferStatus(ent: kNoRightsState, offer: offer), TrialOfferStatus.available);
      expect(trialOfferStatus(ent: kLegacyFreeState, offer: offer), TrialOfferStatus.available);
      expect(trialOfferStatus(ent: kTrialState, offer: offer), TrialOfferStatus.running);
      expect(trialOfferStatus(ent: EntitlementState.unsynced, offer: offer), TrialOfferStatus.hidden);
      const paid = EntitlementState(plan: 'pro', features: {}, quotas: {}, status: 'actif', verified: true);
      expect(trialOfferStatus(ent: paid, offer: offer), TrialOfferStatus.hidden);
      const pastTrial = EntitlementState(
          plan: 'pro', features: {}, quotas: {}, status: 'lecture_seule', verified: true, readOnly: true, readOnlyReason: 'essai_termine');
      expect(trialOfferStatus(ent: pastTrial, offer: offer), TrialOfferStatus.hidden);
      const pastSub = EntitlementState(
          plan: 'pro', features: {}, quotas: {}, status: 'lecture_seule', verified: true, readOnly: true, readOnlyReason: 'abonnement_termine');
      expect(trialOfferStatus(ent: pastSub, offer: offer), TrialOfferStatus.hidden);
      expect(
        trialOfferStatus(ent: kNoRightsState, offer: offer, profile: const AccountProfile(phoneVerified: false, emailVerified: false)),
        TrialOfferStatus.needsProof,
      );
      expect(
        trialOfferStatus(ent: kNoRightsState, offer: offer, profile: const AccountProfile(phoneVerified: true, emailVerified: false)),
        TrialOfferStatus.available,
      );
    });
  });

  group('ME-02 writes waiting for payment (Settings)', () {
    OutboxEntry held(int seq, String entity, {String? reason, Map<String, dynamic>? payload}) => OutboxEntry(
          seq: seq,
          entity: entity,
          entityId: 'e$seq',
          op: entity == '_action' ? 'call' : 'upsert',
          clientRev: 1,
          payload: payload ?? {'farm_id': kFarmId},
          attempts: 0,
          status: 'held',
          lastError: reason,
        );

    testWidgets('listed with their kind and reason, way to the plans', (t) async {
      final rig = Rig();
      rig.db.held.addAll([
        held(1, 'daily_logs', reason: 'essai_termine'),
        held(2, '_action', payload: {'method': 'POST', 'path': '/reminders/r1/snooze'}),
      ]);
      await pumpScreen(t, const SettingsScreen(), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 300));
      expect(find.text('Saisies en attente de paiement'), findsOneWidget);
      expect(find.text('2 saisies en attente'), findsOneWidget);
      expect(find.text('Journal du jour · Essai terminé'), findsOneWidget);
      expect(find.text('Action sur un rappel ou une alerte'), findsOneWidget);
      expect(find.text('Voir les formules'), findsOneWidget);
    });

    testWidgets('more than 5: counted', (t) async {
      final rig = Rig();
      rig.db.held.addAll([for (var i = 0; i < 7; i++) held(i, 'tasks')]);
      await pumpScreen(t, const Scaffold(body: SingleChildScrollView(child: HeldEntriesPanel())), rig, size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 100));
      expect(find.text('7 saisies en attente'), findsOneWidget);
      expect(find.text('Tâche'), findsNWidgets(5));
      expect(find.text('et 2 autres'), findsOneWidget);
    });

    testWidgets('none: nothing shown', (t) async {
      await pumpScreen(t, const SettingsScreen(), Rig(), size: kBig, textScale: 1.0);
      await t.pump(const Duration(milliseconds: 300));
      expect(find.text('Saisies en attente de paiement'), findsNothing);
    });
  });
}
