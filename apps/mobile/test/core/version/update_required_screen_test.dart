import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/config/app_config.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/router/app_router.dart';
import 'package:recallfarm/core/session/session.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';
import 'package:recallfarm/core/theme/app_theme.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/version/app_version.dart';
import 'package:recallfarm/core/version/update_required_screen.dart';
import 'package:recallfarm/core/version/version_gate.dart';
import 'package:recallfarm/core/widgets/common.dart';

import '../../widgets/harness.dart';
import '../memory_db.dart';

/// FakeSync with the held entries of MS-03 (unsentSyncProvider = pending + held).
class _Sync extends FakeSync {
  int _held = 0;
  @override
  int get held => _held;
  @override
  set held(int v) => _held = v;
}

/// MS-05 : ecran « Mettez a jour » (fr/en, AA), ouvert PAR-DESSUS l'ecran courant :
/// une saisie en cours et la file locale ne sont jamais perdues.
void main() {
  late VersionGate gate;
  late _Sync sync;
  late List<Uri> opened;
  var openResult = true;

  setUp(() {
    RfType.useBundledFonts = false;
    gate = VersionGate(currentVersion: AppVersion.current);
    sync = _Sync();
    opened = [];
    openResult = true;
  });

  Future<bool> opener(Uri u) async {
    opened.add(u);
    return openResult;
  }

  /// A small router: a form at /form (a text being typed), the update screen, and the gate attached as in the app.
  GoRouter testRouter({String initial = '/form'}) {
    final router = GoRouter(
      initialLocation: initial,
      redirect: (_, s) => versionGateRedirect(gate, s.matchedLocation),
      routes: [
        GoRoute(path: '/home', builder: (_, __) => const Scaffold(body: Text('Accueil test'))),
        GoRoute(
          path: '/form',
          builder: (_, __) =>
              const Scaffold(body: Padding(padding: EdgeInsets.all(20), child: TextField(key: Key('field')))),
        ),
        GoRoute(path: updateRequiredPath, builder: (_, __) => UpdateRequiredScreen(openUrl: opener)),
      ],
    );
    final detach = attachVersionGate(router, gate);
    addTearDown(() {
      detach();
      router.dispose();
    });
    return router;
  }

  Future<void> pumpApp(WidgetTester t, GoRouter router, {String lang = 'fr'}) async {
    t.view.physicalSize = const Size(360, 640);
    t.view.devicePixelRatio = 1.0;
    addTearDown(t.view.reset);
    await t.pumpWidget(ProviderScope(
      overrides: [
        versionGateProvider.overrideWithValue(gate),
        syncEngineProvider.overrideWith((ref) => sync),
      ],
      child: MaterialApp.router(
        theme: AppTheme.dark(),
        locale: Locale(lang),
        supportedLocales: const [Locale('fr'), Locale('en')],
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        routerConfig: router,
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context).copyWith(textScaler: const TextScaler.linear(1.3)),
          child: child!,
        ),
      ),
    ));
    await t.pumpAndSettle();
  }

  testWidgets('French texts, versions and the number of entries kept on the phone; AA guidelines', (t) async {
    final handle = t.ensureSemantics();
    await gate.require(minVersion: '9.0.0');
    sync
      ..pending = 2
      ..held = 1; // revue B1: held entries are on the phone too
    await pumpApp(t, testRouter(initial: updateRequiredPath));
    expect(find.text('Mettez à jour RecallFarm'), findsOneWidget);
    expect(find.text('Vos saisies restent sur ce téléphone. Rien n’est perdu.'), findsOneWidget);
    expect(find.text('3 saisies attendent l’envoi.'), findsOneWidget);
    expect(find.text('Votre version : ${AppVersion.current} · Version demandée : 9.0.0'), findsOneWidget);
    expect(find.text('Mettre à jour'), findsOneWidget);
    expect(find.text('Plus tard'), findsOneWidget);
    expect(find.bySemanticsLabel('Mettez à jour RecallFarm'), findsOneWidget);
    await expectLater(t, meetsGuideline(textContrastGuideline));
    await expectLater(t, meetsGuideline(androidTapTargetGuideline));
    await expectLater(t, meetsGuideline(labeledTapTargetGuideline));
    handle.dispose();
  });

  testWidgets('English texts; one entry; minimum unknown', (t) async {
    await gate.require();
    sync.pending = 1;
    await pumpApp(t, testRouter(initial: updateRequiredPath), lang: 'en');
    expect(find.text('Update RecallFarm'), findsOneWidget);
    expect(find.text('1 entry is waiting to be sent.'), findsOneWidget);
    expect(find.text('Your version: ${AppVersion.current}'), findsOneWidget);
    expect(find.text('Later'), findsOneWidget);
  });

  testWidgets('no pending entry: no count line', (t) async {
    await gate.require(minVersion: '9.0.0');
    await pumpApp(t, testRouter(initial: updateRequiredPath));
    expect(find.textContaining('attend'), findsNothing);
  });

  testWidgets('« Mettre à jour » opens the URL given by the server, else the configured one; failure is said', (t) async {
    await gate.require(minVersion: '9.0.0', updateUrl: 'https://dl.recallfarm.test/rf.apk');
    await pumpApp(t, testRouter(initial: updateRequiredPath));
    await t.tap(find.text('Mettre à jour'));
    await t.pumpAndSettle();
    expect(opened, [Uri.parse('https://dl.recallfarm.test/rf.apk')]);
    expect(find.textContaining('Impossible d’ouvrir le lien'), findsNothing);

    await gate.clear();
    await gate.require(minVersion: '9.0.0');
    openResult = false;
    await t.pumpAndSettle();
    await t.tap(find.text('Mettre à jour'));
    await t.pumpAndSettle();
    expect(opened.last, Uri.parse(AppConfig.updateUrl));
    expect(find.text('Impossible d’ouvrir le lien. Demandez la nouvelle version à votre conseiller.'), findsOneWidget);
  });

  testWidgets('a link that is not https is never opened', (t) async {
    await gate.require(updateUrl: 'javascript:alert(1)');
    await pumpApp(t, testRouter(initial: updateRequiredPath));
    await t.tap(find.text('Mettre à jour'));
    await t.pumpAndSettle();
    expect(opened, isEmpty);
    expect(find.textContaining('Impossible d’ouvrir le lien'), findsOneWidget);
  });

  testWidgets('426 while a form is being filled: screen on top, « Plus tard » brings the typed text back', (t) async {
    await pumpApp(t, testRouter());
    await t.enterText(find.byKey(const Key('field')), '12 poussins morts');
    await gate.require(minVersion: '9.0.0'); // what ApiClient does on a 426 answered to a background sync
    await t.pumpAndSettle();
    expect(find.text('Mettez à jour RecallFarm'), findsOneWidget);

    await t.tap(find.text('Plus tard'));
    await t.pumpAndSettle();
    expect(find.text('Mettez à jour RecallFarm'), findsNothing);
    expect(find.text('12 poussins morts'), findsOneWidget, reason: 'the entry being typed is never lost');
    expect(gate.required, isTrue, reason: 'sync stays paused');
    expect(gate.mustShow, isFalse);

    await gate.require(minVersion: '9.1.0'); // another 426 later in the same run: not shown again
    await t.pumpAndSettle();
    expect(find.text('Mettez à jour RecallFarm'), findsNothing);
  });

  testWidgets('system back on the update screen = « Plus tard »', (t) async {
    await pumpApp(t, testRouter());
    await gate.require(minVersion: '9.0.0');
    await t.pumpAndSettle();
    expect(find.text('Mettez à jour RecallFarm'), findsOneWidget);
    await t.binding.handlePopRoute();
    await t.pumpAndSettle();
    expect(find.byKey(const Key('field')), findsOneWidget);
    expect(gate.mustShow, isFalse);
  });

  testWidgets('the server accepts the version again while the screen is shown: the screen goes away', (t) async {
    await pumpApp(t, testRouter());
    await t.enterText(find.byKey(const Key('field')), 'note');
    await gate.require(minVersion: '9.0.0');
    await t.pumpAndSettle();
    await gate.clear();
    await t.pumpAndSettle();
    expect(find.text('Mettez à jour RecallFarm'), findsNothing);
    expect(find.text('note'), findsOneWidget);
  });

  testWidgets('cold start on the update screen: « Plus tard » goes home; the route redirects when not required', (t) async {
    await gate.require(minVersion: '9.0.0');
    final router = testRouter(initial: updateRequiredPath);
    await pumpApp(t, router);
    await t.tap(find.text('Plus tard'));
    await t.pumpAndSettle();
    expect(find.text('Accueil test'), findsOneWidget);
    await gate.clear();
    router.go(updateRequiredPath);
    await t.pumpAndSettle();
    expect(find.text('Accueil test'), findsOneWidget);
  });

  test('versionGateRedirect: only the update route, only while required', () async {
    final g = VersionGate(currentVersion: '0.2.0');
    expect(versionGateRedirect(g, '/home'), isNull);
    expect(versionGateRedirect(g, updateRequiredPath), '/home');
    await g.require();
    expect(versionGateRedirect(g, updateRequiredPath), updateRequiredPath);
    expect(versionGateRedirect(g, '/journal'), isNull);
  });

  test('buildRouter: starts on the update screen of a refused version; dispose detaches the gate', () async {
    final db = await memoryLocalDb();
    final g = VersionGate(currentVersion: '0.2.0');
    final session = AppSession(db, TokenStore());
    final plain = buildRouter(session, GlobalKey<NavigatorState>(), versionGate: g);
    expect(plain.routeInformationProvider.value.uri.path, '/home');
    plain.dispose();
    await g.require(minVersion: '9.0.0');
    final router = buildRouter(session, GlobalKey<NavigatorState>(), versionGate: g);
    expect(router.routeInformationProvider.value.uri.path, updateRequiredPath);
    // ignore: invalid_use_of_protected_member, invalid_use_of_visible_for_testing_member
    expect(g.hasListeners, isTrue);
    router.dispose();
    // ignore: invalid_use_of_protected_member, invalid_use_of_visible_for_testing_member
    expect(g.hasListeners, isFalse);
    await db.close();
  });

  testWidgets('home pill and pending banner say « update needed », the banner opens the screen', (t) async {
    sync
      ..phase = SyncPhase.upgradeRequired
      ..pending = 2;
    await gate.require(minVersion: '9.0.0');
    final router = GoRouter(initialLocation: '/home', routes: [
      GoRoute(
          path: '/home',
          builder: (_, __) => const Scaffold(body: Column(children: [ConnectionBadge(), PendingSyncBanner()]))),
      GoRoute(path: updateRequiredPath, builder: (_, __) => UpdateRequiredScreen(openUrl: opener)),
    ]);
    addTearDown(router.dispose);
    await t.pumpWidget(ProviderScope(
      overrides: [
        versionGateProvider.overrideWithValue(gate),
        syncEngineProvider.overrideWith((ref) => sync),
        connectivityProvider.overrideWith((ref) => FakeConnectivity(isOnline: true)),
      ],
      child: MaterialApp.router(
        theme: AppTheme.dark(),
        locale: const Locale('fr'),
        supportedLocales: const [Locale('fr'), Locale('en')],
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        routerConfig: router,
      ),
    ));
    await t.pumpAndSettle();
    expect(find.text('Mise à jour requise'), findsOneWidget);
    expect(find.text('2 saisies seront envoyées après la mise à jour.'), findsOneWidget);
    await t.tap(find.text('2 saisies seront envoyées après la mise à jour.'));
    await t.pumpAndSettle();
    expect(find.text('Mettez à jour RecallFarm'), findsOneWidget);
  });

  testWidgets('pill and banner follow the gate itself, whatever the sync phase (probe in flight, offline)',
      (t) async {
    final connectivity = FakeConnectivity(isOnline: true);
    sync
      ..phase = SyncPhase.syncing // the probe is in flight
      ..pending = 1;
    await t.pumpWidget(ProviderScope(
      overrides: [
        versionGateProvider.overrideWithValue(gate),
        syncEngineProvider.overrideWith((ref) => sync),
        connectivityProvider.overrideWith((ref) => connectivity),
      ],
      child: MaterialApp(
        theme: AppTheme.dark(),
        locale: const Locale('fr'),
        supportedLocales: const [Locale('fr'), Locale('en')],
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        home: const Scaffold(body: Column(children: [ConnectionBadge(), PendingSyncBanner()])),
      ),
    ));
    expect(find.text('Mise à jour requise'), findsNothing);
    expect(find.text('1 saisie sera envoyée au retour du réseau.'), findsOneWidget);

    await gate.require(minVersion: '9.0.0'); // closed by the client, the phase not yet updated
    await t.pump();
    expect(find.text('Mise à jour requise'), findsOneWidget);
    expect(find.text('1 saisie sera envoyée après la mise à jour.'), findsOneWidget);

    connectivity.set(false);
    sync.phase = SyncPhase.offline;
    sync.notifyListeners();
    await t.pump();
    expect(find.text('Mise à jour requise'), findsOneWidget, reason: 'offline does not make the app forget it');
    expect(find.text('1 saisie sera envoyée après la mise à jour.'), findsOneWidget);

    await gate.clear(); // the server accepts this version again
    await t.pump();
    expect(find.text('Mise à jour requise'), findsNothing);
    expect(find.text('Hors ligne'), findsOneWidget);
  });

  test('one gate: versionGateProvider is the gate of the API client (closing one closes the other)', () async {
    final api = FakeApi((m, p, b) => throw offlineError());
    final container = ProviderContainer(overrides: [apiClientProvider.overrideWithValue(api)]);
    addTearDown(container.dispose);
    final gate = container.read(versionGateProvider);
    expect(identical(gate, api.versionGate), isTrue);
    await gate.require(minVersion: '0.3.0');
    expect(api.versionGate.required, isTrue, reason: 'what AlertActions reads');
  });

  testWidgets('a screen whose client sees a 426 shows « Mise à jour requise » (rig, no gate override)', (t) async {
    final rig = Rig();
    await pumpScreen(t, const Column(children: [ConnectionBadge()]), rig);
    expect(find.text('Mise à jour requise'), findsNothing);
    await rig.api.versionGate.require(minVersion: '0.3.0'); // what ApiClient's interceptor does on a 426
    await t.pump();
    expect(find.text('Mise à jour requise'), findsOneWidget);
  });
}
