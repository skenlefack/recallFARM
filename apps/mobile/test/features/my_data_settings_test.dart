import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/i18n/strings_fr.dart';
import 'package:recallfarm/core/notifications/notification_service.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';
import 'package:recallfarm/features/my_data/my_data_screen.dart';
import 'package:recallfarm/features/settings/settings_screen.dart';

import '../widgets/harness.dart';
import 'support.dart';

/// E81 / E82, EF-CON, RG-RGPD : reglages, synchro visible, consentements, export, suppression.
String fr(String k) => kStringsFr[k]!;

class _Notifs implements NotificationService {
  int asked = 0;
  @override
  Future<bool> requestPermission() async {
    asked++;
    return true;
  }

  @override
  dynamic noSuchMethod(Invocation i) => throw UnimplementedError('${i.memberName}');
}

void main() {
  group('MyDataScreen', () {
    testWidgets('consents: CGU cannot be withdrawn; another scope is recorded (queued) and a sync is triggered', (t) async {
      final rig = Rig();
      await pumpRouted(t, const MyDataScreen(), rig, size: const Size(400, 2000));
      final switches = find.byType(SwitchListTile);
      expect(switches, findsWidgets);
      await t.tap(switches.first); // grant the CGU
      await t.pumpAndSettle();
      final afterGrant = rig.db.queued.length;
      expect(rig.db.queued.where((q) => (q.$3 as Map)['scope'] == 'cgu_confidentialite' && (q.$3 as Map)['granted'] == true), hasLength(1));
      await t.tap(switches.first); // withdrawing them is refused
      await t.pumpAndSettle();
      expect(find.text(fr('cgu_required')), findsOneWidget);
      expect(rig.db.queued, hasLength(afterGrant));

      await t.tap(switches.at(1));
      await t.pumpAndSettle();
      expect(rig.db.queued.length, afterGrant + 1, reason: 'only the changed scope is recorded');
      expect(rig.db.queued.last.$2, '/me/consents');
      expect((rig.db.queued.last.$3 as Map)['granted'], isTrue);
      expect(rig.sync.syncCalls, [false, false]);
      expect(rig.db.kv['consents'], isNotNull);
    });

    testWidgets('export request: status shown and remembered; offline gives a clear message', (t) async {
      final rig = Rig(api: FakeApi((m, p, b) => p == '/me/export' ? {'status': 'en_cours'} : throw offlineError()));
      await pumpRouted(t, const MyDataScreen(), rig, size: const Size(400, 2000));
      await t.ensureVisible(find.text(fr('request_export')));
      await t.tap(find.text(fr('request_export')));
      await t.pumpAndSettle();
      expect(find.text(fr('export_status_en_cours')), findsOneWidget);
      expect(rig.db.kv['export_request'], contains('en_cours'));
    });

    testWidgets('export offline', (t) async {
      final rig = Rig();
      await pumpRouted(t, const MyDataScreen(), rig, size: const Size(400, 2000));
      await t.ensureVisible(find.text(fr('request_export')));
      await t.tap(find.text(fr('request_export')));
      await t.pumpAndSettle();
      expect(find.text(fr('needs_network')), findsOneWidget);
    });

    testWidgets('a pending export request is shown on opening', (t) async {
      final rig = Rig();
      rig.db.kv['export_request'] = '{"status":"prete"}';
      await pumpRouted(t, const MyDataScreen(), rig, size: const Size(400, 2000));
      expect(find.text(fr('export_status_prete')), findsOneWidget);
    });

    testWidgets('account deletion: OTP requested, code entered, deletion scheduled', (t) async {
      final calls = <String>[];
      final rig = Rig(api: FakeApi((m, p, b) {
        calls.add('$m $p');
        if (p == '/me') return {'scheduled_for': '2026-12-10'};
        return {};
      }));
      await pumpRouted(t, const MyDataScreen(), rig, size: const Size(400, 2000));
      await t.ensureVisible(find.widgetWithText(ElevatedButton, fr('delete_account')).evaluate().isEmpty
          ? find.text(fr('delete_account')).last
          : find.widgetWithText(ElevatedButton, fr('delete_account')));
      await t.tap(find.text(fr('delete_account')).last);
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField), '123456');
      await t.tap(find.text(fr('delete')));
      await t.pumpAndSettle();
      expect(calls, ['POST /auth/otp/request', 'DELETE /me']);
      expect(rig.api.calls.last.$3, {'otp_code': '123456'});
      expect(find.text('2026-12-10'), findsOneWidget);
    });

    testWidgets('account deletion offline: no dialog, clear message', (t) async {
      final rig = Rig();
      await pumpRouted(t, const MyDataScreen(), rig, size: const Size(400, 2000));
      await t.ensureVisible(find.text(fr('delete_account')).last);
      await t.tap(find.text(fr('delete_account')).last);
      await t.pumpAndSettle();
      expect(find.text(fr('needs_network')), findsOneWidget);
      expect(find.byType(AlertDialog), findsNothing);
    });

    testWidgets('account deletion cancelled in the dialog: nothing deleted', (t) async {
      final rig = Rig(api: FakeApi((m, p, b) => {}));
      await pumpRouted(t, const MyDataScreen(), rig, size: const Size(400, 2000));
      await t.ensureVisible(find.text(fr('delete_account')).last);
      await t.tap(find.text(fr('delete_account')).last);
      await t.pumpAndSettle();
      await t.tap(find.text(fr('cancel')));
      await t.pumpAndSettle();
      expect(rig.api.count('DELETE', '/me'), 0);
    });
  });

  group('SettingsScreen', () {
    final notifs = _Notifs();
    Future<GoRouter> open(WidgetTester t, {Rig? rig}) => pumpRouted(t, const SettingsScreen(), rig ?? Rig(),
        size: const Size(400, 2200), extraOverrides: [notificationServiceProvider.overrideWithValue(notifs)]);

    testWidgets('sync status: phase, pending count, never synced, sync now is manual', (t) async {
      final rig = Rig()..sync.pending = 3;
      await open(t, rig: rig);
      expect(find.text(fr('sync_phase_idle')), findsOneWidget);
      expect(find.textContaining(fr('never_synced')), findsOneWidget);
      await t.tap(find.text(fr('sync_now')));
      await t.pump();
      expect(rig.sync.syncCalls, [true]);
    });

    testWidgets('last error and last sync date are displayed', (t) async {
      final rig = Rig();
      rig.sync
        ..phase = SyncPhase.error
        ..lastError = 'SERVER_ERROR: 500'
        ..lastSyncAt = DateTime(2026, 11, 9, 14, 30);
      await open(t, rig: rig);
      expect(find.text(fr('sync_phase_error')), findsOneWidget);
      expect(find.text('SERVER_ERROR: 500'), findsOneWidget);
      expect(find.textContaining('14:30'), findsOneWidget);
    });

    testWidgets('rejected entries are listed with a retry that re-queues them and syncs', (t) async {
      final rig = Rig();
      rig.db.rejected.add(OutboxEntry(
          seq: 1, entity: 'sales', entityId: 's1', op: 'upsert', clientRev: 1, payload: const {}, attempts: 1, status: 'rejected', lastError: 'VALIDATION: montant'));
      await open(t, rig: rig);
      expect(find.textContaining('VALIDATION: montant'), findsOneWidget);
      await t.tap(find.text(fr('retry')));
      await t.pumpAndSettle();
      expect(rig.db.retried, 1);
      expect(rig.sync.syncCalls, [true]);
    });

    testWidgets('language switch persists and is pushed to the profile when online', (t) async {
      final rig = Rig(api: FakeApi((m, p, b) => {}));
      await open(t, rig: rig);
      await t.tap(find.text('English'));
      await t.pumpAndSettle();
      expect(rig.session.languages, ['en']);
      expect(rig.api.count('PATCH', '/me'), 1);
    });

    testWidgets('language switch survives a failing profile update', (t) async {
      final rig = Rig();
      await open(t, rig: rig);
      await t.tap(find.text('English'));
      await t.pumpAndSettle();
      expect(rig.session.languages, ['en']);
    });

    testWidgets('notifications permission is requested on tap; account and plan shown', (t) async {
      await open(t);
      await t.tap(find.text(fr('allow_notifications')));
      await t.pump();
      expect(notifs.asked, 1);
      expect(find.textContaining(fr('plan_decouverte')), findsOneWidget);
    });

    testWidgets('logout asks for confirmation, warns about unsynced entries, then wipes the session', (t) async {
      final rig = Rig()..sync.pending = 2;
      final router = await open(t, rig: rig);
      await t.ensureVisible(find.text(fr('logout')));
      await t.tap(find.text(fr('logout')));
      await t.pumpAndSettle();
      expect(find.textContaining('2 saisies ne sont pas encore synchronisées'), findsOneWidget);
      await t.tap(find.text(fr('cancel')));
      await t.pumpAndSettle();
      expect(rig.session.signedOut, 0);

      await t.tap(find.text(fr('logout')));
      await t.pumpAndSettle();
      await t.tap(find.text(fr('logout')).last);
      await t.pumpAndSettle();
      expect(rig.session.signedOut, 1);
      expect(rig.entitlements.cleared, 1);
      expect(location(router), '/onboarding/speculation');
    });

    testWidgets('logout without pending entries shows the plain confirmation', (t) async {
      await open(t);
      await t.ensureVisible(find.text(fr('logout')));
      await t.tap(find.text(fr('logout')));
      await t.pumpAndSettle();
      expect(find.text(fr('logout_confirm')), findsOneWidget);
    });
  });
}
