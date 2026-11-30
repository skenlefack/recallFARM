// m4 (revue D3): an agent or a vétérinaire with no farm shared (none yet, or the last one withdrawn) gets an
// empty state with Settings and My data, never « create a farm » (reserved to accounts without such a
// membership). French and English texts, accessibility AA (contrast, tap targets, labels).
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/router/app_router.dart';
import 'package:recallfarm/core/session/session.dart';
import 'package:recallfarm/core/theme/app_theme.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/features/onboarding/no_shared_farm_screen.dart';

import 'fake_secure_storage.dart';
import 'memory_db.dart';

Future<void> _pump(WidgetTester t, {String lang = 'fr', List<String>? visited}) async {
  RfType.useBundledFonts = false;
  t.view.physicalSize = const Size(360, 640);
  t.view.devicePixelRatio = 1.0;
  addTearDown(t.view.reset);
  final router = GoRouter(initialLocation: '/no-farm', routes: [
    GoRoute(path: '/no-farm', builder: (_, __) => const NoSharedFarmScreen()),
    GoRoute(path: '/settings', builder: (_, __) {
      visited?.add('/settings');
      return const Scaffold(body: Text('settings page'));
    }),
    GoRoute(path: '/my-data', builder: (_, __) {
      visited?.add('/my-data');
      return const Scaffold(body: Text('my data page'));
    }),
  ]);
  addTearDown(router.dispose);
  await t.pumpWidget(MaterialApp.router(
    theme: AppTheme.dark(),
    locale: Locale(lang),
    supportedLocales: const [Locale('fr'), Locale('en')],
    localizationsDelegates: GlobalMaterialLocalizations.delegates,
    builder: (context, c) =>
        MediaQuery(data: MediaQuery.of(context).copyWith(textScaler: const TextScaler.linear(1.3)), child: c!),
    routerConfig: router,
  ));
  await t.pumpAndSettle();
}

void main() {
  group('stage', () {
    Future<AppSession> session(List<Map<String, dynamic>> memberships) async {
      final s = AppSession(await memoryLocalDb(), TokenStore(FakeSecureStorage()));
      await s.load();
      await s.setSpeculations(const ['volaille']);
      await s.signedIn(userId: 'u1', phone: '+237690000001');
      await s.setConsentsDone();
      await s.applyMe({'id': 'u1', 'memberships': memberships, 'farms': const []});
      return s;
    }

    test('agent or vétérinaire without farm: noSharedFarm; farmer (no such membership): farm', () async {
      expect((await session([{'organisation_id': 'o1', 'role': 'veterinaire'}])).stage, OnboardingStage.noSharedFarm);
      expect((await session([{'organisation_id': 'o1', 'role': 'agent'}])).stage, OnboardingStage.noSharedFarm);
      expect((await session([{'organisation_id': 'o1', 'role': 'proprietaire'}])).stage, OnboardingStage.farm);
      expect((await session(const [])).stage, OnboardingStage.farm);
    });

    test('a shared farm arrives (/me): ready', () async {
      final s = await session([{'organisation_id': 'o1', 'role': 'agent'}]);
      await s.applyMe({'id': 'u1', 'memberships': [{'organisation_id': 'o1', 'role': 'agent'}], 'farms': [{'id': 'f1', 'name': 'F'}]});
      expect(s.stage, OnboardingStage.ready);
    });
  });

  test('router: empty state instead of « create a farm », Settings and My data reachable', () {
    expect(onboardingRedirect(OnboardingStage.noSharedFarm, '/home'), '/no-farm');
    // never landed on by default (target above), reachable when chosen (« Create my own farm »)
    expect(onboardingRedirect(OnboardingStage.noSharedFarm, '/onboarding/farm'), isNull);
    expect(onboardingRedirect(OnboardingStage.noSharedFarm, '/onboarding/speculation'), isNull);
    expect(onboardingRedirect(OnboardingStage.noSharedFarm, '/'), '/no-farm');
    expect(onboardingRedirect(OnboardingStage.noSharedFarm, '/no-farm'), isNull);
    expect(onboardingRedirect(OnboardingStage.noSharedFarm, '/settings'), isNull);
    expect(onboardingRedirect(OnboardingStage.noSharedFarm, '/my-data'), isNull);
    expect(onboardingRedirect(OnboardingStage.noSharedFarm, '/onboarding/consents'), isNull, reason: 'earlier step');
    expect(onboardingRedirect(OnboardingStage.farm, '/settings'), '/onboarding/farm', reason: 'unchanged for farmers');
    expect(onboardingRedirect(OnboardingStage.ready, '/no-farm'), '/home');
    expect(onboardingAdvanceTarget(OnboardingStage.consents, OnboardingStage.noSharedFarm), '/no-farm');
    expect(onboardingAdvanceTarget(OnboardingStage.noSharedFarm, OnboardingStage.ready), '/home');
  });

  testWidgets('screen (fr): message, Settings and My data, no « create a farm »; AA guidelines', (t) async {
    final handle = t.ensureSemantics();
    final visited = <String>[];
    await _pump(t, visited: visited);
    expect(find.text("Aucune ferme ne vous est partagée pour l'instant"), findsOneWidget);
    expect(find.textContaining('Quand un éleveur partagera sa ferme'), findsOneWidget);
    // « create a farm » is never the main action: only the secondary link
    expect(find.textContaining('Créer'), findsOneWidget);
    expect(find.text('Créer ma propre ferme'), findsOneWidget);
    await expectLater(t, meetsGuideline(textContrastGuideline));
    await expectLater(t, meetsGuideline(androidTapTargetGuideline));
    await expectLater(t, meetsGuideline(labeledTapTargetGuideline));
    expect(t.getSemantics(find.text("Aucune ferme ne vous est partagée pour l'instant")).flagsCollection.isHeader, isTrue);
    await t.tap(find.text('Réglages'));
    await t.pumpAndSettle();
    expect(visited, ['/settings']);
    Navigator.of(t.element(find.text('settings page'))).pop();
    await t.pumpAndSettle();
    await t.tap(find.text('Mes données'));
    await t.pumpAndSettle();
    expect(visited, ['/settings', '/my-data']);
    handle.dispose();
  });

  testWidgets('screen (en)', (t) async {
    await _pump(t, lang: 'en');
    expect(find.text('No farm is shared with you yet'), findsOneWidget);
    expect(find.text('Settings'), findsOneWidget);
    expect(find.text('My data'), findsOneWidget);
    expect(find.text('Create my own farm'), findsOneWidget);
  });
}
