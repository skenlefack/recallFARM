// Revue B1 (P1.4 mobfin): sign-out counts the entries not accepted by the server (pending + held while read-only);
// held entries are erased only after an explicit confirmation (signOutDiscardingHeld); the rights are erased only
// after a successful sign-out. The sync banner shows the held entries apart.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/widgets/common.dart';
import 'package:recallfarm/features/settings/settings_screen.dart';

import '../features/support.dart';
import 'harness.dart';

Future<void> tapLogout(WidgetTester t) async {
  await t.ensureVisible(find.widgetWithText(PillButton, 'Se déconnecter'));
  await t.tap(find.widgetWithText(PillButton, 'Se déconnecter'));
  await t.pumpAndSettle();
}

void main() {
  setUpAll(() => RfType.useBundledFonts = false);

  testWidgets('held entries: dedicated warning, explicit erase, then signOutDiscardingHeld and rights cleared', (t) async {
    final rig = Rig();
    rig.sync
      ..held = 3
      ..pending = 0;
    rig.session.heldOnPhone = 3;
    final router = await pumpRouted(t, const SettingsScreen(), rig);
    await tapLogout(t);
    expect(find.text('3 saisies en attente de paiement seront effacées de ce téléphone.'), findsOneWidget);
    await t.tap(find.text('Effacer et me déconnecter'));
    await t.pumpAndSettle();
    expect(rig.session.signedOutDiscarding, 1);
    expect(rig.session.discardConfirmed, [3], reason: 'the number shown in the dialog is the one confirmed');
    expect(rig.session.signedOut, 0);
    expect(rig.entitlements.cleared, 1);
    expect(location(router), '/onboarding/speculation');
  });

  testWidgets('cancel: nothing erased, rights kept', (t) async {
    final rig = Rig();
    rig.sync.held = 1;
    rig.session.heldOnPhone = 1;
    await pumpRouted(t, const SettingsScreen(), rig);
    await tapLogout(t);
    expect(find.text('1 saisie en attente de paiement sera effacée de ce téléphone.'), findsOneWidget);
    await t.tap(find.text('Annuler'));
    await t.pumpAndSettle();
    expect(rig.session.signedOutDiscarding + rig.session.signedOut, 0);
    expect(rig.entitlements.cleared, 0);
  });

  testWidgets('entries held after the dialog: signOut refuses, a second confirmation with their number', (t) async {
    final rig = Rig();
    rig.session.heldOnPhone = 2; // the engine count was still 0 when the dialog opened
    await pumpRouted(t, const SettingsScreen(), rig);
    await tapLogout(t);
    await t.tap(find.text('Se déconnecter').last);
    await t.pumpAndSettle();
    expect(rig.entitlements.cleared, 0, reason: 'rights are kept while the sign-out is refused');
    expect(rig.session.discardConfirmed, isEmpty);
    expect(find.text('2 saisies en attente de paiement seront effacées de ce téléphone.'), findsOneWidget);
    await t.tap(find.text('Effacer et me déconnecter'));
    await t.pumpAndSettle();
    expect(rig.session.signedOutDiscarding, 1);
    expect(rig.entitlements.cleared, 1);
  });

  testWidgets('no held entry: ordinary sign-out', (t) async {
    final rig = Rig();
    await pumpRouted(t, const SettingsScreen(), rig);
    await tapLogout(t);
    expect(find.text('Effacer et me déconnecter'), findsNothing);
    await t.tap(find.text('Se déconnecter').last);
    await t.pumpAndSettle();
    expect(rig.session.signedOut, 1);
    expect(rig.entitlements.cleared, 1);
  });

  testWidgets('sync banner: held entries shown apart', (t) async {
    final rig = Rig();
    rig.sync.held = 2;
    await pumpScreen(t, const Scaffold(body: PendingSyncBanner()), rig);
    expect(find.text('2 saisies attendent le paiement.'), findsOneWidget);
    rig.sync.pending = 1;
    await pumpScreen(t, const Scaffold(body: PendingSyncBanner()), rig);
    expect(find.textContaining('1 saisie attend'), findsNothing);
    expect(find.textContaining('2 saisies attendent le paiement.'), findsOneWidget);
  });

  OutboxEntry stuckEntry(int seq) => OutboxEntry(
      seq: seq, entity: '_action', entityId: 'a$seq', op: 'call', clientRev: 0,
      payload: const {'method': 'POST', 'path': '/reminders/r1/snooze'}, attempts: 9, status: 'pending');

  testWidgets('stuck actions (server refuses > 24 h): listed in Settings, counted in the sign-out warning', (t) async {
    final rig = Rig();
    rig.sync
      ..stuck = 2
      ..pending = 2
      ..stuckEntries.addAll([stuckEntry(1), stuckEntry(2)]);
    await pumpRouted(t, const SettingsScreen(), rig);
    expect(find.text("2 saisies n'arrivent pas à partir. Elles sont gardées et seront renvoyées."), findsOneWidget);
    expect(find.text('• Action sur un rappel ou une alerte'), findsNWidgets(2));
    await tapLogout(t);
    expect(find.textContaining('2 saisies ne sont pas encore synchronisées'), findsOneWidget);
    expect(find.text("Parmi elles, 2 n'arrivent pas à partir depuis plus d'un jour."), findsOneWidget);
  });

  testWidgets('no stuck action: no panel', (t) async {
    await pumpRouted(t, const SettingsScreen(), Rig());
    expect(find.textContaining("n'arrive"), findsNothing);
  });

  testWidgets('more entries held than the dialog showed: refused, asked again with the new number, then confirmed',
      (t) async {
    final rig = Rig();
    rig.sync.held = 2;
    rig.session.heldOnPhone = 4; // 2 more held while the dialog was open
    await pumpRouted(t, const SettingsScreen(), rig);
    await tapLogout(t);
    expect(find.text('2 saisies en attente de paiement seront effacées de ce téléphone.'), findsOneWidget);
    await t.tap(find.text('Effacer et me déconnecter'));
    await t.pumpAndSettle();
    expect(rig.entitlements.cleared, 0);
    expect(find.text('4 saisies en attente de paiement seront effacées de ce téléphone.'), findsOneWidget);
    await t.tap(find.text('Effacer et me déconnecter'));
    await t.pumpAndSettle();
    expect(rig.session.discardConfirmed, [2, 4]);
    expect(rig.session.signedOutDiscarding, 1);
    expect(rig.entitlements.cleared, 1);
  });
}
