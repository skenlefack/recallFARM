// Lot P1.4 ME-04 (D-11 point 10, EF-CON-04): acknowledgement of the purge notice when it is ACTUALLY displayed, once
// per run; received but not displayed -> nothing sent; second display -> no second send. Offline queueing with
// X-RF-Replay is the socle's (`PurgeNoticeClient`, MS-06) and is NOT proven here. ME-04 stays OPEN: no source of the
// notice exists yet (Q-MOBFIN-E01), these tests use an injected notice.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/purge_notice_client.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/core/widgets/shell.dart';
import 'package:recallfarm/features/access/purge_notice.dart';
import 'package:recallfarm/features/home/home_screen.dart';

import 'access_read_only_test.dart' show rigWith;
import 'harness.dart';
import 'trial_start_test.dart' show FakeTrialClient, plansWithTrial, kNoRightsState;
import 'package:recallfarm/core/api/trial_client.dart';

const kRun = '9b2f4c1e-3a5d-4e7f-8a9b-0c1d2e3f4a5b';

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

Rig purgeRig(FakePurgeNoticeClient client, {PurgeNotice? notice, bool online = true}) {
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
    pendingPurgeNoticeProvider.overrideWithValue(notice ?? const PurgeNotice(runId: kRun, deleteOn: '2026-12-10')),
  ]);
  return rig;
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
    expect(find.text('Votre compte gratuit sera supprimé le 10 déc. 2026'), findsOneWidget);
    expect(find.text('Garder mes données : essai gratuit'), findsOneWidget);
    expect(find.text('Exporter mes données'), findsOneWidget);
    expect(client.marked, [kRun]);
    // Rebuilds (data changes, scroll) never send it again.
    await t.pump(const Duration(seconds: 1));
    expect(client.marked, [kRun]);
  });

  testWidgets('second display (app opened again): no second acknowledgement', (t) async {
    final client = FakePurgeNoticeClient()..seen.add(kRun);
    await pumpScreen(t, const HomeScreen(), purgeRig(client), size: const Size(400, 1600), textScale: 1.0);
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('Votre compte gratuit sera supprimé le 10 déc. 2026'), findsOneWidget);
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

  testWidgets('no notice: nothing shown, nothing sent', (t) async {
    final client = FakePurgeNoticeClient();
    final rig = Rig();
    rig.extraOverrides.add(purgeNoticeClientProvider.overrideWithValue(client));
    await pumpScreen(t, const HomeScreen(), rig, size: const Size(400, 1600), textScale: 1.0);
    await t.pump(const Duration(milliseconds: 300));
    expect(find.textContaining('sera supprimé'), findsNothing);
    expect(client.marked, isEmpty);
  });

  testWidgets('offline: the screen still hands the acknowledgement to the socle client (its queueing is tested in test/core)', (t) async {
    final client = FakePurgeNoticeClient();
    await pumpScreen(t, const HomeScreen(), purgeRig(client, online: false), size: const Size(400, 1600), textScale: 1.0);
    await t.pump(const Duration(milliseconds: 300));
    expect(client.marked, [kRun]);
    expect(find.text('Il faut du réseau pour démarrer l\'essai'), findsOneWidget);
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
    final navTop = t.getRect(find.byType(RfBottomNav)).top;
    debugPrint("C'est fait bottom ${t.getRect(done).bottom}, tab bar top $navTop");
    expect(t.getRect(done).bottom, lessThanOrEqualTo(navTop));
    expect(find.text('Lecture seule'), findsNothing, reason: 'no read-only banner on the home with the notice');
    expect(find.text('Exporter mes données'), findsOneWidget);
  });
}
