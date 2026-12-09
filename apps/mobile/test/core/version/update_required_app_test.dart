import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:recallfarm/app.dart';
import 'package:recallfarm/core/data/models.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/notifications/notification_service.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/core/version/version_gate.dart';

import '../../widgets/harness.dart';

class _Notifs implements NotificationService {
  final StreamController<String> _taps = StreamController<String>.broadcast();

  @override
  Stream<String> get taps => _taps.stream;

  @override
  Future<int> scheduleReminders(List<ReminderView> reminders,
          {required String Function(ReminderView r, int offset) title,
          required String Function(ReminderView r, int offset) body}) async =>
      reminders.length;

  @override
  dynamic noSuchMethod(Invocation i) => throw UnimplementedError('${i.memberName}');
}

/// MS-05, application entiere (main.dart inchange : routeur, client et synchro partagent VersionGate.shared) :
/// un 426 recu pendant une saisie ouvre l'ecran par-dessus, « Plus tard » rend la saisie intacte ; une version
/// refusee au demarrage a froid s'ouvre sur l'ecran de mise a jour.
void main() {
  setUpAll(() => Dates.clock = () => DateTime(2026, 11, 10, 12));
  tearDownAll(() => Dates.clock = DateTime.now);
  setUp(VersionGate.shared.resetForTesting);
  tearDown(VersionGate.shared.resetForTesting);

  Future<GoRouter> boot(WidgetTester t, Rig rig) async {
    RfType.useBundledFonts = false;
    t.view.physicalSize = const Size(400, 900);
    t.view.devicePixelRatio = 1.0;
    addTearDown(t.view.reset);
    await t.pumpWidget(ProviderScope(
      overrides: [
        ...rig.overrides,
        notificationServiceProvider.overrideWithValue(_Notifs()),
        // The rig's FakeSync has no `held` yet (requests.md, mobile-ecrans): unsent = its pending entries here.
        unsentSyncProvider.overrideWith((ref) => ref.watch(syncEngineProvider).pending),
      ],
      child: const RecallFarmApp(),
    ));
    await t.pump(const Duration(milliseconds: 500));
    return GoRouter.of(t.element(find.byType(Scaffold).first));
  }

  Future<void> shutdown(WidgetTester t) async {
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 31));
  }

  testWidgets('426 during a form: update screen on top, « Plus tard » gives the form back as typed', (t) async {
    final rig = Rig(speculations: const ['volaille']);
    rig.sync.pending = 4;
    final router = await boot(t, rig);
    router.push('/livestock/add/batch');
    await t.pumpAndSettle();
    final field = find.byType(TextField).first;
    await t.enterText(field, 'Bande de décembre');
    await t.pump();

    await VersionGate.shared.require(minVersion: '9.0.0'); // what ApiClient does on a 426
    await t.pumpAndSettle();
    expect(find.text('Mettez à jour RecallFarm'), findsOneWidget);
    expect(find.text('4 saisies attendent l’envoi.'), findsOneWidget);

    await t.tap(find.text('Plus tard'));
    await t.pumpAndSettle();
    expect(find.text('Mettez à jour RecallFarm'), findsNothing);
    expect(find.text('Bande de décembre'), findsOneWidget, reason: 'the form being filled is intact');
    expect(t.takeException(), isNull);
    await shutdown(t);
  });

  testWidgets('cold start of a refused version: the update screen first, « Plus tard » opens the app', (t) async {
    await VersionGate.shared.require(minVersion: '9.0.0');
    await boot(t, Rig(speculations: const ['volaille']));
    await t.pumpAndSettle();
    expect(find.text('Mettez à jour RecallFarm'), findsOneWidget);
    await t.tap(find.text('Plus tard'));
    await t.pumpAndSettle();
    expect(find.text('Mettez à jour RecallFarm'), findsNothing);
    expect(find.text('Accueil'), findsWidgets);
    expect(t.takeException(), isNull);
    await shutdown(t);
  });
}
