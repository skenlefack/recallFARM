// D-16 « En-tête global »: the bar of every signed-in screen (sync state, bell, account menu, back, hidden routes).
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:recallfarm/core/data/models.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';
import 'package:recallfarm/core/theme/app_theme.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/widgets/common.dart';
import 'package:recallfarm/features/settings/settings_screen.dart';
import 'package:recallfarm/features/shell/top_bar.dart';
import 'package:recallfarm/features/shell/top_bar_frame.dart';

import '../features/support.dart' show location;
import 'harness.dart';

ReminderView _rem(String status) => ReminderView(
      key: 's:$status',
      subjectType: 'dog',
      subjectId: 's',
      subjectName: 'Rex',
      step: 'p1',
      disease: 'rage',
      dueDate: '2026-12-10',
      status: status,
      priority: 'normale',
      kind: 'vaccin',
    );

Future<GoRouter> pumpBar(
  WidgetTester t,
  Rig rig, {
  List<ReminderView> reminders = const [],
  List<Map<String, dynamic>> alerts = const [],
  Size size = const Size(360, 640),
  double scale = 1.0,
  String start = '/home',
}) async {
  RfType.useBundledFonts = false;
  t.view.physicalSize = size;
  t.view.devicePixelRatio = 1.0;
  addTearDown(t.view.reset);
  final rootKey = GlobalKey<NavigatorState>();
  final modals = RfModalObserver();
  Widget stub(GoRouterState s) => Scaffold(body: Center(child: Text('STUB ${s.uri.path}')));
  final router = GoRouter(
    navigatorKey: rootKey,
    observers: [modals],
    initialLocation: start,
    routes: [
      GoRoute(
        path: '/form',
        builder: (c, s) => PopScope(
          canPop: false,
          onPopInvokedWithResult: (didPop, _) {
            if (didPop) return;
            showDialog<void>(
              context: c,
              builder: (d) => AlertDialog(
                title: const Text('Quitter la saisie ?'),
                actions: [TextButton(onPressed: () => Navigator.pop(d), child: const Text('Rester'))],
              ),
            );
          },
          child: const Scaffold(body: TextField(key: Key('champ'))),
        ),
      ),
      GoRoute(path: '/header', builder: (c, s) => const Scaffold(body: ScreenHeader(title: 'Titre'))),
      GoRoute(path: '/settings', builder: (c, s) => const SettingsScreen()),
      GoRoute(path: '/:a', builder: (c, s) => stub(s)),
      GoRoute(path: '/:a/:b', builder: (c, s) => stub(s)),
      GoRoute(path: '/:a/:b/:c', builder: (c, s) => stub(s)),
    ],
  );
  addTearDown(router.dispose);
  await t.pumpWidget(ProviderScope(
    overrides: [
      ...rig.overrides,
      remindersProvider.overrideWith((ref) async => reminders),
      alertsProvider.overrideWith((ref) async => alerts),
    ],
    child: MaterialApp.router(
      routerConfig: router,
      theme: AppTheme.dark(),
      locale: const Locale('fr'),
      supportedLocales: const [Locale('fr'), Locale('en')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      builder: (context, c) => MediaQuery(
        data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(scale)),
        child: RfTopBarFrame(router: router, navigatorKey: rootKey, modalObserver: modals, child: c!),
      ),
    ),
  ));
  await t.pumpAndSettle();
  return router;
}

/// testWidgets with the semantics tree on (labels are what TalkBack reads), released before the end of the test.
void barTest(String name, Future<void> Function(WidgetTester t) body) {
  testWidgets(name, (t) async {
    final handle = t.ensureSemantics();
    try {
      await body(t);
    } finally {
      handle.dispose();
    }
  });
}

Finder sem(String label) => find.bySemanticsLabel(label);

void main() {
  setUpAll(() => RfType.useBundledFonts = false);

  test('sync state mapping', () {
    TopBarSync s(bool o, SyncPhase p, int n) => topBarSyncState(online: o, phase: p, unsent: n);
    expect(s(true, SyncPhase.idle, 0), TopBarSync.synced);
    expect(s(true, SyncPhase.idle, 3), TopBarSync.pending);
    expect(s(true, SyncPhase.syncing, 3), TopBarSync.syncing);
    expect(s(false, SyncPhase.idle, 3), TopBarSync.offline);
    expect(s(true, SyncPhase.offline, 0), TopBarSync.offline);
    expect(s(true, SyncPhase.error, 0), TopBarSync.error);
    expect(s(true, SyncPhase.upgradeRequired, 0), TopBarSync.error);
  });

  test('initials and masked contact', () {
    expect(initialsOf('Awa Kenlefack'), 'AK');
    expect(initialsOf('  awa '), 'A');
    expect(initialsOf(null), '');
    expect(maskContact('+237690000001'), '+237*******01');
    expect(maskContact('serge@mail.com'), 's***@mail.com');
    expect(maskContact('1234'), '1234');
    expect(maskContact(null), '');
  });

  barTest('synced, pending, offline and error are announced', (t) async {
    final rig = Rig();
    await pumpBar(t, rig);
    expect(sem('Synchronisé'), findsOneWidget);
    rig.sync
      ..pending = 3
      ..notifyListeners();
    await t.pumpAndSettle();
    expect(sem('3 en attente d’envoi'), findsOneWidget);
    expect(find.text('3'), findsOneWidget);
    rig.connectivity.isOnline = false;
    rig.connectivity.notifyListeners();
    await t.pumpAndSettle();
    expect(sem('Hors ligne'), findsOneWidget);
    rig.connectivity.isOnline = true;
    rig.sync
      ..phase = SyncPhase.error
      ..notifyListeners();
    rig.connectivity.notifyListeners();
    await t.pumpAndSettle();
    expect(sem('Erreur de synchronisation'), findsOneWidget);
  });

  barTest('sync tap: last sync and « Synchroniser maintenant »', (t) async {
    final rig = Rig();
    rig.sync.lastSyncAt = DateTime.utc(2026, 12, 9, 14, 32);
    await pumpBar(t, rig);
    await t.tap(sem('Synchronisé'));
    await t.pumpAndSettle();
    expect(find.textContaining('Dernière synchro'), findsOneWidget);
    await t.tap(find.text('Synchroniser maintenant'));
    await t.pump();
    expect(rig.sync.syncCalls, [true]);
  });

  barTest('bell: badge counts due/late reminders and open alerts; tap opens reminders', (t) async {
    final rig = Rig();
    final router = await pumpBar(t, rig, reminders: [
      _rem('en_retard'),
      _rem('aujourdhui'),
      _rem('a_venir')
    ], alerts: [
      {'id': 'a', 'status': 'ouverte'},
      {'id': 'b', 'status': 'resolue'}
    ]);
    expect(sem('Notifications, 3 à traiter'), findsOneWidget);
    expect(find.text('3'), findsOneWidget);
    await t.tap(sem('Notifications, 3 à traiter'));
    await t.pumpAndSettle();
    expect(location(router), '/health');
  });

  barTest('bell: no badge when nothing to do', (t) async {
    await pumpBar(t, Rig());
    expect(sem('Notifications, rien à traiter'), findsOneWidget);
    expect(find.text('0'), findsNothing);
  });

  barTest('bell: only alerts go to the alerts screen', (t) async {
    final router = await pumpBar(t, Rig(), alerts: [
      {'id': 'a', 'status': 'ouverte'}
    ]);
    await t.tap(sem('Notifications, 1 à traiter'));
    await t.pumpAndSettle();
    expect(location(router), '/alerts');
  });

  barTest('avatar: initials, menu with masked contact, account page', (t) async {
    final rig = Rig();
    rig.session.name = 'Awa Kenlefack';
    final router = await pumpBar(t, rig);
    expect(find.text('AK'), findsOneWidget);
    await t.tap(sem('Compte de Awa Kenlefack'));
    await t.pumpAndSettle();
    expect(find.text('Awa Kenlefack'), findsWidgets);
    expect(find.text('+237*******01'), findsOneWidget);
    expect(find.text('+237690000001'), findsNothing);
    await t.tap(find.text('Mon compte et paramètres'));
    await t.pumpAndSettle();
    expect(location(router), '/settings');
  });

  barTest('avatar without a name: person icon', (t) async {
    final rig = Rig();
    rig.session.name = null;
    await pumpBar(t, rig);
    expect(find.byIcon(Icons.person), findsOneWidget);
    expect(sem('Mon compte'), findsOneWidget);
  });

  barTest('logout from the menu runs the existing confirmation and sign-out', (t) async {
    final rig = Rig();
    final router = await pumpBar(t, rig);
    await t.tap(sem('Compte de Awa'));
    await t.pumpAndSettle();
    await t.tap(find.text('Se déconnecter'));
    await t.pumpAndSettle();
    expect(find.text('Les données locales seront effacées de ce téléphone.'), findsOneWidget);
    expect(rig.session.signedOut, 0, reason: 'nothing before the confirmation');
    await t.tap(find.descendant(of: find.byType(TextButton), matching: find.text('Se déconnecter')));
    await t.pumpAndSettle();
    expect(rig.session.signedOut, 1);
    expect(rig.entitlements.cleared, 1);
    expect(location(router), '/onboarding/speculation');
  });

  barTest('back button only when the route can pop', (t) async {
    final router = await pumpBar(t, Rig());
    expect(sem('Retour'), findsNothing);
    unawaited(router.push('/tasks'));
    await t.pumpAndSettle();
    expect(find.text('STUB /tasks'), findsOneWidget);
    await t.tap(sem('Retour'));
    await t.pumpAndSettle();
    expect(find.text('STUB /home'), findsOneWidget);
    expect(sem('Retour'), findsNothing);
  });

  barTest('a pushed screen with ScreenHeader has one back button, the bar one, and keeps its title', (t) async {
    final router = await pumpBar(t, Rig());
    unawaited(router.push('/header'));
    await t.pumpAndSettle();
    expect(find.byType(IconButton), findsNothing);
    expect(sem('Retour'), findsOneWidget);
    expect(find.text('Titre'), findsOneWidget);
  });

  barTest('bar back and system back respect PopScope: the confirmation shows, nothing is lost', (t) async {
    final router = await pumpBar(t, Rig());
    unawaited(router.push('/form'));
    await t.pumpAndSettle();
    await t.enterText(find.byKey(const Key('champ')), 'Bande de décembre');
    await t.tap(sem('Retour'));
    await t.pumpAndSettle();
    expect(find.text('Quitter la saisie ?'), findsOneWidget);
    await t.tap(find.text('Rester'));
    await t.pumpAndSettle();
    expect(find.text('Bande de décembre'), findsOneWidget);
    await t.binding.handlePopRoute(); // Android system back
    await t.pumpAndSettle();
    expect(find.text('Quitter la saisie ?'), findsOneWidget);
    await t.tap(find.text('Rester'));
    await t.pumpAndSettle();
    expect(find.text('Bande de décembre'), findsOneWidget);
  });

  barTest('while a dialog or sheet is open the bar is covered: bell, avatar and sync cannot be tapped', (t) async {
    final router = await pumpBar(t, Rig(), alerts: [
      {'id': 'a', 'status': 'ouverte'}
    ]);
    unawaited(router.push('/form'));
    await t.pumpAndSettle();
    await t.tap(sem('Retour')); // opens the confirmation dialog
    await t.pumpAndSettle();
    expect(find.text('Quitter la saisie ?'), findsOneWidget);
    expect(t.getSemantics(sem('Notifications, 1 à traiter')).owner, isNull,
        reason: 'detached from the semantics tree under the scrim');
    await t.tapAt(const Offset(300, 28)); // where the avatar / bell sit
    await t.pumpAndSettle();
    expect(find.text('Mon compte et paramètres'), findsNothing);
    expect(location(router), '/form');
    await t.tap(find.text('Rester'));
    await t.pumpAndSettle();
    expect(t.getSemantics(sem('Notifications, 1 à traiter')).label, 'Notifications, 1 à traiter',
        reason: 'back to normal once closed');
  });

  barTest('hidden on onboarding and on the critical alert', (t) async {
    final router = await pumpBar(t, Rig());
    expect(find.byType(RfTopBar), findsOneWidget);
    router.go('/onboarding/account');
    await t.pumpAndSettle();
    expect(find.byType(RfTopBar), findsNothing);
    router.go('/alerts/abc/critical');
    await t.pumpAndSettle();
    expect(find.byType(RfTopBar), findsNothing);
    expect(topBarHiddenFor('/alerts'), isFalse);
    expect(topBarHiddenFor('/home'), isFalse);
  });

  for (final size in [const Size(320, 568), const Size(360, 640)]) {
    barTest('${size.width.toInt()} px, text x1.3, badges: no overflow, targets >= 48 dp', (t) async {
      final rig = Rig();
      rig.session.name = 'Awa Kenlefack';
      rig.sync.pending = 120;
      final router = await pumpBar(t, rig, size: size, scale: 1.3, reminders: [
        for (var i = 0; i < 120; i++) _rem('en_retard')
      ], alerts: [
        {'id': 'a', 'status': 'ouverte'}
      ]);
      unawaited(router.push('/tasks'));
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      for (final label in ['Retour', '120 en attente d’envoi', 'Notifications, 121 à traiter', 'Compte de Awa Kenlefack']) {
        final r = t.getSemantics(sem(label)).rect;
        expect(r.width, greaterThanOrEqualTo(48), reason: label);
        expect(r.height, greaterThanOrEqualTo(48), reason: label);
      }
      expect(t.getSize(find.byType(RfTopBar)).height, 56);
      expect(find.text('99+'), findsWidgets);
    });
  }
}
