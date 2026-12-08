import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/i18n/strings_fr.dart';
import 'package:recallfarm/core/notifications/notification_service.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';
import 'package:recallfarm/features/my_data/my_data_screen.dart';
import 'package:recallfarm/features/onboarding/consents_screen.dart' show consentItems;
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
    testWidgets('consents: CGU cannot be withdrawn; changing one scope records only that scope and triggers a sync', (t) async {
      final rig = Rig();
      rig.session.memberships = [orgMembership()];
      rig.db.kv['consents'] = jsonEncode({for (final i in consentItems(rig.session.memberships)) i.key: true});
      await pumpRouted(t, const MyDataScreen(), rig, size: const Size(400, 2000));
      final switches = find.byType(SwitchListTile);
      await t.tap(switches.first); // withdrawing the CGU is refused
      await t.pumpAndSettle();
      expect(find.text(fr('cgu_required')), findsOneWidget);
      expect(rig.db.queued, isEmpty);

      await t.tap(switches.at(1));
      await t.pumpAndSettle();
      expect(rig.db.queued, hasLength(1), reason: 'only the changed scope is recorded');
      expect(rig.db.queued.single.$2, '/me/consents');
      expect((rig.db.queued.single.$3 as Map)['scope'], 'partage_veterinaire');
      expect((rig.db.queued.single.$3 as Map)['organisation_id'], kOrgId, reason: 'organisation scope: one consent per organisation');
      expect((rig.db.queued.single.$3 as Map)['granted'], isFalse);
      expect(rig.sync.syncCalls, [false]);
    });

    testWidgets('new phone, empty local state: one toggle records ONE POST for that scope, nothing withdrawn', (t) async {
      // The kv `consents` is empty; the server (offline here) may already hold consents granted elsewhere.
      final rig = Rig();
      rig.session.memberships = [orgMembership()];
      rig.db.kv.remove('consents_synced');
      await pumpRouted(t, const MyDataScreen(), rig, size: const Size(400, 2000));
      expect(find.text(fr('consents_unsynced')), findsOneWidget, reason: 'never read from the server');
      await t.tap(find.byType(SwitchListTile).at(1)); // activate ONE scope
      await t.pumpAndSettle();
      final posts = [for (final q in rig.db.queued) q.$3 as Map];
      expect(posts, hasLength(1));
      expect(posts.single['scope'], 'partage_veterinaire');
      expect(posts.single['organisation_id'], kOrgId);
      expect(posts.single['granted'], isTrue);
      expect(posts.where((p) => p['granted'] == false), isEmpty);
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
        if (m == 'GET' && p == '/me') return {'has_password': false}; // known: no password -> SMS code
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
      // GET /me: has the account a password? (read on opening; known « no » -> SMS code, MOB-MDP-01, revue M-1);
      // GET /me/consents: consents refresh on opening.
      expect(calls, ['GET /me', 'GET /me/consents', 'POST /auth/otp/request', 'DELETE /me']);
      expect(rig.api.calls.last.$3, {'otp_code': '123456'});
      expect(find.text('2026-12-10'), findsOneWidget);
    });

    testWidgets('account deletion offline: no dialog, clear message', (t) async {
      final rig = Rig(online: false);
      await pumpRouted(t, const MyDataScreen(), rig, size: const Size(400, 2000));
      await t.ensureVisible(find.text(fr('delete_account')).last);
      await t.tap(find.text(fr('delete_account')).last);
      await t.pumpAndSettle();
      expect(find.text(fr('needs_network')), findsOneWidget);
      expect(find.byType(AlertDialog), findsNothing);
    });

    testWidgets('account deletion cancelled in the dialog: nothing deleted', (t) async {
      final rig = Rig(api: FakeApi((m, p, b) => m == 'GET' && p == '/me' ? {'has_password': false} : {}));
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
