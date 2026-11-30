import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:recallfarm/app.dart';
import 'package:recallfarm/core/data/models.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/notifications/notification_service.dart';
import 'package:recallfarm/core/session/session.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/core/widgets/common.dart';

import '../widgets/harness.dart';

/// Application shell : routes, navigation par onglets, replanification des rappels locaux (EF-NOT).
class _Notifs implements NotificationService {
  final StreamController<String> tapsCtrl = StreamController<String>.broadcast();
  final List<List<ReminderView>> scheduled = [];
  final List<String> titles = [];
  final List<String> bodies = [];

  @override
  Stream<String> get taps => tapsCtrl.stream;

  @override
  Future<int> scheduleReminders(List<ReminderView> reminders,
      {required String Function(ReminderView r, int offset) title, required String Function(ReminderView r, int offset) body}) async {
    scheduled.add(reminders);
    if (reminders.isNotEmpty) {
      titles.addAll([title(reminders.first, -7), title(reminders.first, 0)]);
      bodies.addAll([body(reminders.first, -7), body(reminders.first, 0), body(reminders.first, 3)]);
    }
    return reminders.length;
  }

  @override
  dynamic noSuchMethod(Invocation i) => throw UnimplementedError('${i.memberName}');
}

Rig _rig() {
  final rig = Rig(speculations: const ['volaille', 'chien']);
  rig.db
    ..seed('batches', [
      {'id': 'b1', 'farm_id': kFarmId, 'name': 'Bande A', 'species': 'volaille', 'production_type': 'chair', 'initial_count': 100, 'start_date': '2026-11-01', 'status': 'en_cours', 'created_at': '2026-11-01T08:00:00Z'},
    ])
    ..seed('dogs', [
      {'id': 'd1', 'farm_id': kFarmId, 'name': 'Rex', 'sex': 'M', 'created_at': '2026-01-01T00:00:00Z'},
    ]);
  return rig;
}

void main() {
  setUpAll(() => Dates.clock = () => DateTime(2026, 11, 10, 12));
  tearDownAll(() => Dates.clock = DateTime.now);

  Future<GoRouter> boot(WidgetTester t, Rig rig, _Notifs notifs) async {
    RfType.useBundledFonts = false;
    t.view.physicalSize = const Size(400, 900);
    t.view.devicePixelRatio = 1.0;
    addTearDown(t.view.reset);
    await t.pumpWidget(ProviderScope(
      overrides: [...rig.overrides, notificationServiceProvider.overrideWithValue(notifs)],
      child: const RecallFarmApp(),
    ));
    await t.pump(const Duration(milliseconds: 500));
    return GoRouter.of(t.element(find.byType(Scaffold).first));
  }

  testWidgets('boots on the home tab of a ready account, with the four tabs', (t) async {
    final notifs = _Notifs();
    await boot(t, _rig(), notifs);
    expect(find.text('Accueil'), findsWidgets);
    expect(find.text('Cheptel'), findsWidgets);
    expect(find.text('Ferme'), findsWidgets);
    expect(find.text('Plus'), findsWidgets);
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 3));
  });

  testWidgets('every route of the router renders without error', (t) async {
    final notifs = _Notifs();
    final router = await boot(t, _rig(), notifs);
    const routes = [
      '/livestock', '/farm-live', '/more', '/home',
      '/livestock/add/batch', '/livestock/add/dog', '/livestock/add/dog?id=d1', '/livestock/batch/b1', '/livestock/dog/d1',
      '/journal', '/journal?subject=batch:b1', '/health', '/health/new', '/health/new?subject=dog:d1',
      '/health/reminder/b1%3Amarek_j1', '/health/certificate/h1',
      '/sales', '/sales/new', '/sales/new?subject=batch:b1', '/expenses', '/expenses/new',
      '/stocks', '/stocks/new', '/stocks/new?item=aliment_ponte', '/tasks', '/tasks/new',
      '/alerts', '/alerts/a1/critical', '/genealogy', '/genealogy?sire=d1', '/genealogy?dam=d1',
      '/subscription', '/my-data', '/settings',
    ];
    for (final r in routes) {
      router.go(r);
      await t.pump();
      await t.pump(const Duration(milliseconds: 400));
      expect(t.takeException(), isNull, reason: r);
    }
    // an unknown deep link must not crash the app
    router.go('/');
    await t.pump(const Duration(milliseconds: 400));
    expect(t.takeException(), isNull);
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 31));
  });

  testWidgets('a tapped notification opens its route, only once an exploitation exists', (t) async {
    final notifs = _Notifs();
    final rig = _rig();
    final router = await boot(t, rig, notifs);
    notifs.tapsCtrl.add('/tasks');
    await t.pump(const Duration(milliseconds: 500));
    expect(router.routerDelegate.currentConfiguration.last.matchedLocation, '/tasks');
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 3));
  });

  testWidgets('local reminder notifications are rescheduled (debounced) with translated texts', (t) async {
    final notifs = _Notifs();
    await boot(t, _rig(), notifs);
    await t.pump(const Duration(seconds: 3));
    expect(notifs.scheduled, isNotEmpty);
    expect(notifs.scheduled.last, isNotEmpty);
    expect(notifs.titles.first, contains('Bande A'));
    expect(notifs.bodies.first, contains('Prévu le'));
    expect(notifs.bodies[1], contains("C'est aujourd'hui"));
    expect(notifs.bodies[2], contains('En retard'));
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 3));
  });

  testWidgets('D3: active farm no longer shared: the user is told (fr), reminders cancelled when no farm is left', (t) async {
    final notifs = _Notifs();
    final rig = _rig();
    await boot(t, rig, notifs);
    await t.pump(const Duration(seconds: 3));
    rig.sync.lastRevocation = const FarmRevocation(seq: 1, farmName: 'Ferme Awa', switchedTo: 'f2', switchedToName: 'Ferme Bello');
    rig.sync.notifyListeners();
    await t.pump();
    expect(find.text("La ferme « Ferme Awa » n'est plus partagée avec vous : ses données ont été retirées de ce téléphone. Ferme affichée : Ferme Bello."), findsOneWidget);
    final before = notifs.scheduled.length;
    rig.sync.notifyListeners(); // same revocation: not told twice
    await t.pump();
    // The user closes it: a duplicate (same revocation told twice) would show next and hide the next message.
    ScaffoldMessenger.of(t.element(find.textContaining('Ferme Awa'))).removeCurrentSnackBar();
    await t.pump();
    expect(find.textContaining('Ferme Awa'), findsNothing);
    rig.sync.lastRevocation = const FarmRevocation(seq: 2, farmName: 'Ferme Bello');
    rig.sync.notifyListeners();
    await t.pump();
    expect(find.text("La ferme « Ferme Bello » n'est plus partagée avec vous : ses données ont été retirées de ce téléphone."), findsOneWidget);
    expect(notifs.scheduled.length, greaterThan(before));
    expect(notifs.scheduled.last, isEmpty, reason: 'no farm left: every reminder notification is cancelled');
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 9));
  });

  testWidgets('/no-farm -> « Créer ma propre ferme » -> farm saved -> home, no loop back to /no-farm', (t) async {
    final notifs = _Notifs();
    final rig = Rig();
    rig.db.seed('param_packs', [
      for (final c in const ['global.core', 'filiere.volaille', 'filiere.canin', 'pays.CM'])
        {'id': '$c@1', 'content': File('assets/packs/$c.json').readAsStringSync()}
    ]);
    rig.session
      ..farmId = null
      ..memberships = const [{'organisation_id': 'o1', 'role': 'veterinaire'}]
      ..stageOf = (s) => s.farmId == null ? OnboardingStage.noSharedFarm : OnboardingStage.ready;
    final router = await boot(t, rig, notifs);
    await t.pumpAndSettle();
    expect(router.routerDelegate.currentConfiguration.last.matchedLocation, '/no-farm');
    await t.tap(find.text('Créer ma propre ferme'));
    await t.pumpAndSettle();
    expect(router.routerDelegate.currentConfiguration.last.matchedLocation, '/onboarding/farm', reason: 'not sent back to /no-farm');
    await t.tap(find.byType(DropdownButtonFormField<String>));
    await t.pumpAndSettle();
    await t.tap(find.text('Cameroun').last);
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextFormField).first, 'Ferme du vétérinaire');
    await t.ensureVisible(find.byType(PillButton).last);
    await t.tap(find.byType(PillButton).last);
    await t.pumpAndSettle();
    expect(rig.session.farms, hasLength(1));
    expect(rig.db.tables['farms']!.where((f) => f['name'] == 'Ferme du vétérinaire'), hasLength(1));
    expect(router.routerDelegate.currentConfiguration.last.matchedLocation, '/home');
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 3));
  });
}
