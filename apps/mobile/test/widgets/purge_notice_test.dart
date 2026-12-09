// Lot P1.4 ME-04 (D-11 point 10, EF-CON-04): acknowledgement of the purge notice when it is ACTUALLY displayed, once
// per run; received but not displayed -> nothing sent; second display -> no second send. Offline queueing with
// X-RF-Replay is the socle's (`PurgeNoticeClient`, MS-06; test/core/purge_notice_client_test.dart). The notice comes
// from `purgeNoticeProvider` (MS-09), overridden here with a stream.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/purge_notice_client.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/core/widgets/shell.dart';
import 'package:recallfarm/core/session/purge_notice_source.dart';
import 'package:recallfarm/features/access/trial_start.dart';
import 'package:recallfarm/features/home/home_screen.dart';

import 'access_read_only_test.dart' show rigWith;
import 'harness.dart';
import 'trial_start_test.dart' show FakeTrialClient, plansWithTrial, kNoRightsState;
import 'package:recallfarm/core/api/trial_client.dart';

const kRun = '9b2f4c1e-3a5d-4e7f-8a9b-0c1d2e3f4a5b';
const kNotice = PurgeNoticeView(runId: kRun, deleteNotBefore: '2027-01-08');

/// Records `markSeen`; remembers the runs like the socle (once per run).
class FakePurgeNoticeClient implements PurgeNoticeClient {
  final List<String> marked = [];
  final Set<String> seen = {};

  @override
  Future<void> markSeen(String runId) async {
    marked.add(runId);
    seen.add(runId);
  }

  @override
  Future<bool> wasSeen(String runId) async => seen.contains(runId);

  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError('${invocation.memberName}');
}

Rig purgeRig(FakePurgeNoticeClient client, {PurgeNoticeView? notice = kNotice, bool online = true}) {
  final rig = Rig(
    online: online,
    entitlements: kNoRightsState,
    api: FakeApi((m, p, b) {
      if (!online) throw offlineError();
      if (p == '/plans') return plansWithTrial();
      if (p == '/me') return {'user': {'phone_verified': true}};
      throw offlineError();
    }),
  );
  rig.extraOverrides.addAll([
    purgeNoticeClientProvider.overrideWithValue(client),
    trialClientProvider.overrideWithValue(FakeTrialClient(const [TrialAlreadyUsed()])),
    purgeNoticeProvider.overrideWith((ref) => Stream.value(notice)),
  ]);
  return rig;
}

Future<void> openFull(WidgetTester t) async {
  await t.tap(find.byIcon(Icons.info_outline));
  await t.pumpAndSettle();
}

void main() {
  setUpAll(() {
    RfType.useBundledFonts = false;
    Dates.clock = () => DateTime(2026, 11, 10, 12);
  });
  tearDownAll(() => Dates.clock = DateTime.now);

  testWidgets('displayed: message, « Garder mes donnees : essai gratuit », export, one acknowledgement', (t) async {
    final client = FakePurgeNoticeClient();
    await pumpScreen(t, const HomeScreen(), purgeRig(client), size: const Size(400, 1600), textScale: 1.0);
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('Pas avant le 8 janvier 2027.'), findsOneWidget);
    // Contract notice.app_message: the message is shown WITH the trial button (one tap) and the export.
    expect(find.text('Garder mes données : essai gratuit'), findsOneWidget);
    expect(find.text('Exporter mes données'), findsOneWidget);
    expect(client.marked, [kRun], reason: 'the compact notice is the one on screen: it is acknowledged');
    for (final label in ['Garder mes données : essai gratuit', 'Exporter mes données']) {
      expect(t.getRect(find.widgetWithText(TextButton, label)).height, greaterThanOrEqualTo(48));
    }
    expect(t.getRect(find.byIcon(Icons.info_outline)).height, greaterThanOrEqualTo(22));
    expect(t.getSize(find.byType(IconButton)).height, greaterThanOrEqualTo(48));
    // Rebuilds (data changes, scroll) never send it again.
    await t.pump(const Duration(seconds: 1));
    expect(client.marked, [kRun]);
  });

  testWidgets('second display (app opened again): no second acknowledgement', (t) async {
    final client = FakePurgeNoticeClient()..seen.add(kRun);
    await pumpScreen(t, const HomeScreen(), purgeRig(client), size: const Size(400, 1600), textScale: 1.0);
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('Pas avant le 8 janvier 2027.'), findsOneWidget);
    expect(client.marked, isEmpty);
  });

  testWidgets('received but not displayed (screen under another route): nothing sent, sent once shown', (t) async {
    final client = FakePurgeNoticeClient();
    final nav = GlobalKey<NavigatorState>();
    await pumpScreen(
      t,
      Navigator(
        key: nav,
        // The notice is received (home built, below) but another screen is on top: not displayed.
        onGenerateInitialRoutes: (_, __) => [
          MaterialPageRoute<void>(builder: (_) => const HomeScreen()),
          MaterialPageRoute<void>(builder: (_) => const Scaffold(body: Text('autre'))),
        ],
      ),
      purgeRig(client),
      size: const Size(400, 1600),
      textScale: 1.0,
    );
    await t.pumpAndSettle();
    expect(client.marked, isEmpty);
    nav.currentState!.pop();
    await t.pumpAndSettle();
    expect(client.marked, [kRun]);
  });

  testWidgets('no notice (null): nothing shown, nothing sent', (t) async {
    final client = FakePurgeNoticeClient();
    await pumpScreen(t, const HomeScreen(), purgeRig(client, notice: null), size: const Size(400, 1600), textScale: 1.0);
    await t.pump(const Duration(milliseconds: 300));
    expect(find.textContaining('va être supprimé'), findsNothing);
    expect(find.text('COMPTE GRATUIT'), findsNothing);
    expect(client.marked, isEmpty);
  });

  testWidgets('offline: acknowledgement queued by the real client; trial button replaced by its reason, export active',
      (t) async {
    final rig = purgeRig(FakePurgeNoticeClient(), online: false);
    final real = PurgeNoticeClient(api: rig.api, db: rig.db, connectivity: rig.connectivity);
    rig.extraOverrides.add(purgeNoticeClientProvider.overrideWithValue(real));
    await pumpScreen(t, const HomeScreen(), rig, size: const Size(400, 1600), textScale: 1.0);
    await t.pump(const Duration(milliseconds: 300));
    final queued = (await rig.db.pendingActions()).single;
    expect(queued.payload['method'], 'POST');
    expect(queued.payload['path'], PurgeNoticeClient.path);
    expect(queued.payload['body'], {'run_id': kRun});
    expect(find.text("Il faut du réseau pour démarrer l'essai"), findsOneWidget);
    expect(find.text('Garder mes données : essai gratuit'), findsNothing, reason: 'text only offline (MobilePreavis)');
    final export = find.widgetWithText(TextButton, 'Exporter mes données');
    expect(t.widget<TextButton>(export).onPressed, isNotNull);
  });

  testWidgets('mock-up: label, title, « Pas avant le », body, two stacked full-width buttons of 48 dp', (t) async {
    await pumpScreen(t, const HomeScreen(), purgeRig(FakePurgeNoticeClient()), size: const Size(400, 1600), textScale: 1.0);
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('COMPTE GRATUIT'), findsNothing, reason: 'sheet only (the compact notice keeps the home short)');
    await openFull(t);
    expect(find.text('COMPTE GRATUIT'), findsOneWidget);
    expect(t.widget<Text>(find.text('Votre compte gratuit va être supprimé').last).style!.fontSize, 17);
    expect(find.text('Pas avant le 8 janvier 2027.'), findsNWidgets(2));
    expect(t.widget<Text>(find.text('Pour garder vos données, démarrez votre essai gratuit ou exportez-les.')).style!.fontSize, 14);
    final trial = find.widgetWithText(TextButton, 'Garder mes données : essai gratuit').last; // the sheet's
    final export = find.widgetWithText(TextButton, 'Exporter mes données').last;
    final a = t.getRect(trial);
    final b = t.getRect(export);
    expect(a.width, b.width);
    expect(a.height, greaterThanOrEqualTo(48));
    expect(b.height, greaterThanOrEqualTo(48));
    expect(b.top, greaterThan(a.bottom - 1), reason: 'stacked, trial first');
    expect(t.widget<Text>(find.descendant(of: trial, matching: find.byType(Text))).style!.fontSize, 15);
    final close = find.widgetWithText(TextButton, 'Fermer');
    expect(t.getRect(close).height, greaterThanOrEqualTo(48));
    await t.tap(close);
    await t.pumpAndSettle();
    expect(find.text('COMPTE GRATUIT'), findsNothing, reason: 'sheet closed');
  });

  testWidgets('trial not offered (already used): the body does not promise the trial', (t) async {
    final rig = purgeRig(FakePurgeNoticeClient());
    rig.extraOverrides.add(trialOfferProvider.overrideWith((ref) async => null));
    await pumpScreen(t, const HomeScreen(), rig, size: const Size(400, 1600), textScale: 1.0);
    await t.pump(const Duration(milliseconds: 300));
    await openFull(t);
    expect(find.text('Pour garder vos données, exportez-les.'), findsOneWidget);
    expect(find.textContaining('démarrez votre essai'), findsNothing);
  });

  testWidgets('trial started from the sheet (201): the sheet closes', (t) async {
    final rig = purgeRig(FakePurgeNoticeClient());
    rig.extraOverrides.add(trialClientProvider.overrideWithValue(
        FakeTrialClient(const [TrialStarted(created: true, entitlements: {'trial': {'last_day': '2026-11-15'}})])));
    await pumpScreen(t, const HomeScreen(), rig, size: const Size(400, 1600), textScale: 1.0);
    await t.pump(const Duration(milliseconds: 300));
    await openFull(t);
    await t.tap(find.widgetWithText(TextButton, 'Garder mes données : essai gratuit').last);
    await t.pumpAndSettle();
    expect(find.text('COMPTE GRATUIT'), findsNothing, reason: 'sheet closed on TrialStarted');
  });

  testWidgets('english', (t) async {
    await pumpScreen(t, const HomeScreen(), purgeRig(FakePurgeNoticeClient()),
        size: const Size(400, 1600), textScale: 1.0, locale: const Locale('en'));
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('Your free account is going to be deleted'), findsOneWidget);
    expect(find.text('Not before January 8, 2027.'), findsOneWidget);
    await openFull(t);
    expect(find.text('FREE ACCOUNT'), findsOneWidget);
    expect(find.text('Close'), findsOneWidget);
    expect(find.text('Your free account is going to be deleted'), findsNWidgets(2));
  });

  testWidgets('360x640 x1.3: no overflow', (t) async {
    await pumpScreen(t, const HomeScreen(), purgeRig(FakePurgeNoticeClient()));
    await t.pump(const Duration(milliseconds: 300));
    expect(t.takeException(), isNull);
  });

  testWidgets("360x640 x1.3, AppShell (tab bar), notice + read-only, real fonts: « C'est fait » above the tab bar",
      (t) async {
    // The test font draws every glyph 1 em wide: the check is made with the fonts the app ships (assets/fonts).
    await t.runAsync(() async {
      for (final family in const ['BricolageGrotesque', 'IBMPlexSans', 'IBMPlexMono']) {
        final loader = FontLoader(family);
        for (final f in Directory('assets/fonts').listSync().whereType<File>()) {
          if (f.path.contains(family)) loader.addFont(Future.value(ByteData.view(f.readAsBytesSync().buffer)));
        }
        await loader.load();
      }
    });
    final base = rigWith(kNoRightsState);
    final rig = purgeRig(FakePurgeNoticeClient());
    rig.db.tables
      ..clear()
      ..addAll(base.db.tables);
    addTearDown(() => RfType.useBundledFonts = false);
    await pumpScreen(t, const AppShell(location: '/home', child: HomeScreen()), rig, bundledFonts: true);
    await t.pump(const Duration(milliseconds: 300));
    final done = find.text("C'est fait");
    expect(done, findsOneWidget);
    expect(find.text('Pas avant le 8 janvier 2027.'), findsOneWidget);
    expect(find.text('Exporter mes données'), findsOneWidget);
    final navTop = t.getRect(find.byType(RfBottomNav)).top;
    debugPrint("C'est fait bottom ${t.getRect(done).bottom}, tab bar top $navTop");
    expect(t.getRect(done).bottom, lessThanOrEqualTo(navTop));
    expect(find.text('Lecture seule'), findsNothing, reason: 'no read-only banner on the home with the notice');
  });
}
