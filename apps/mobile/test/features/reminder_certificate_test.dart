import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/features/health/certificate_screen.dart';
import 'package:recallfarm/features/health/reminder_detail_screen.dart';

import '../core/memory_db.dart';
import '../widgets/harness.dart';
import 'support.dart';

/// E21 / E23, EF-SAN, EF-CER : detail d'un rappel (confirmer, reporter, annuler) et certificat QR.
const _spec = ['volaille', 'chien'];
const _evId = '55555555-5555-4555-8555-555555555555';
const _pro = EntitlementState(plan: 'pro', features: {'certificat_qr', 'rappels_sms'}, quotas: {}, status: 'active', verified: true);

Rig _rig({EntitlementState? ent, bool online = true, ApiHandler? handler}) {
  final rig = Rig(speculations: _spec, entitlements: ent, online: online, api: FakeApi(handler ?? (m, p, b) => throw offlineError()));
  rig.db
    ..seed('dogs', [
      {'id': 'd1', 'farm_id': kFarmId, 'name': 'Rex', 'sex': 'M', 'breed': 'Berger', 'chip_number': '120093000418271', 'birth_date': '2026-09-01', 'created_at': '2026-09-02T08:00:00Z'},
    ])
    ..seed('health_events', [
      {'id': _evId, 'farm_id': kFarmId, 'subject_type': 'dog', 'subject_id': 'd1', 'event_type': 'vaccination', 'disease': 'rage', 'event_date': '2026-10-25', 'product': 'Rabisin', 'product_batch_no': 'L42', 'performed_by': 'Dr Ba', 'protocol_step': 'rage_m3'},
    ]);
  return rig;
}

void main() {
  setUpAll(() => Dates.clock = () => DateTime(2026, 11, 10, 12));
  tearDownAll(() => Dates.clock = DateTime.now);

  group('ReminderDetailScreen', () {
    // d1 born 2026-09-01 : chppil_s12 is due on 2026-11-24, the rabies primo on 2026-11-30.
    const key = 'd1:chppil_s12';

    testWidgets('shows the due date, status and planned sends; SMS is a Pro hint on the free plan', (t) async {
      await pumpRouted(t, const ReminderDetailScreen(reminderKey: key), _rig(), size: const Size(400, 1600));
      expect(find.textContaining('24'), findsWidgets);
      expect(find.text('Confirmer'), findsOneWidget);
      expect(find.text('Reporter'), findsOneWidget);
      expect(find.textContaining('inclus dans la formule Pro'), findsOneWidget);
    });

    testWidgets('Pro plan hides the SMS upsell', (t) async {
      await pumpRouted(t, const ReminderDetailScreen(reminderKey: key), _rig(ent: _pro), size: const Size(400, 1600));
      expect(find.textContaining('inclus dans la formule Pro'), findsNothing);
    });

    testWidgets('Confirmer opens the act form prefilled with the reminder', (t) async {
      final rig = _rig();
      final router = await pumpRouted(t, const ReminderDetailScreen(reminderKey: key), rig, size: const Size(400, 1600));
      await t.tap(find.text('Confirmer'));
      await t.pumpAndSettle();
      expect(location(router), '/health/new');
    });

    testWidgets('Reporter: snooze within 14 days is stored as an override and the reminder moves', (t) async {
      final rig = _rig();
      await pumpRouted(t, const ReminderDetailScreen(reminderKey: key), rig, size: const Size(400, 1600));
      await t.tap(find.text('Reporter'));
      await t.pumpAndSettle();
      await t.tap(find.text('OK'));
      await t.pumpAndSettle();
      final overrides = rig.db.kv['reminder_overrides']!;
      expect(overrides, contains('snoozed_until'));
      expect(find.text('Rappel reporté'), findsOneWidget);
    });

    testWidgets('Annuler requires a reason, then cancels the reminder and leaves', (t) async {
      final rig = _rig();
      final router = await pumpRouted(t, const ReminderDetailScreen(reminderKey: key), rig, size: const Size(400, 1600));
      await t.tap(find.text('Annuler le rappel'));
      await t.pumpAndSettle();
      await t.tap(find.text('Confirmer').last);
      await t.pumpAndSettle();
      expect(rig.db.kv['reminder_overrides'], isNull, reason: 'empty reason keeps the dialog open');
      await t.enterText(find.byType(TextField), 'Animal vendu');
      await t.tap(find.text('Confirmer').last);
      await t.pumpAndSettle();
      expect(rig.db.kv['reminder_overrides'], contains('Animal vendu'));
      expect(location(router), '/');
    });

    testWidgets('"Demander un vétérinaire" is announced as a V1 feature; closed reminder shows an explanation', (t) async {
      await pumpRouted(t, const ReminderDetailScreen(reminderKey: key), _rig(), size: const Size(400, 1600));
      await t.tap(find.text('Demander un vétérinaire'));
      await t.pump();
      expect(find.textContaining('prochaine version'), findsOneWidget);
    });

    testWidgets('unknown reminder key', (t) async {
      await pumpRouted(t, const ReminderDetailScreen(reminderKey: 'zzz:none'), _rig());
      expect(find.text('Ce rappel est clos ou introuvable.'), findsOneWidget);
    });
  });

  group('CertificateScreen', () {
    testWidgets('free plan: locked', (t) async {
      await pumpRouted(t, const CertificateScreen(eventId: _evId), _rig());
      expect(find.byType(CertificateQr), findsNothing);
    });

    testWidgets('Pro plan online: fetches the QR payload, caches it, masks the chip, offers the PDF share and the link copy', (t) async {
      final rig = _rig(ent: _pro, handler: (m, p, b) {
        if (p == '/health-events/$_evId/certificate.json') return {'qr_payload': signedPayload('2026-10-25'), 'valid_until': '2027-10-25', 'verify_url': 'https://v.rf/abc'};
        throw offlineError();
      });
      await pumpRouted(t, const CertificateScreen(eventId: _evId), rig, size: const Size(400, 1600));
      expect(find.byType(CertificateQr), findsOneWidget);
      expect(find.text('120 ••• ••• 271'), findsOneWidget);
      expect(find.text('Rabisin'), findsOneWidget);
      expect(find.text('Dr Ba'), findsOneWidget);
      expect(rig.db.kv['cert.$_evId'], contains('https://v.rf/abc'));
      expect(rig.db.kv['cert.$_evId'], contains('fetched_at'));
      expect(find.text('Partager le certificat (PDF)'), findsOneWidget);
      expect(find.text('Copier le lien de vérification'), findsOneWidget);
      await t.tap(find.text('Copier le lien de vérification'));
      await t.pumpAndSettle();
    });

    testWidgets('Pro plan offline without cache: explains the QR comes after the next sync', (t) async {
      await pumpRouted(t, const CertificateScreen(eventId: _evId), _rig(ent: _pro, online: false), size: const Size(400, 1600));
      expect(find.byType(CertificateQr), findsNothing);
      expect(find.textContaining('synchronisation'), findsOneWidget);
    });
  });

  group('loadCertificate', () {
    test('cache serves offline only, no request offline, tolerant to server failures and malformed answers', () async {
      final db = await memoryLocalDb();
      final api = FakeApi((m, p, b) => throw ApiException(code: 'X', message: 'x', status: 500));
      expect(await loadCertificate(db, api, 'e', online: false), isNull);
      expect(api.calls, isEmpty);
      expect(await loadCertificate(db, api, 'e'), isNull);
      api.handler = (m, p, b) => {'nope': 1};
      expect(await loadCertificate(db, api, 'e'), isNull);
      api.handler = (m, p, b) => {'qr_payload': signedPayload('2026-10-25', 'P'), 'valid_until': '2027-01-01'};
      final c = (await loadCertificate(db, api, 'e', eventDate: '2026-10-25'))!;
      expect([c.payload, c.validUntil, c.eventDate], [signedPayload('2026-10-25', 'P'), '2027-01-01', '2026-10-25']);
      api.calls.clear();
      expect((await loadCertificate(db, api, 'e', online: false, eventDate: '2026-10-25'))!.payload, signedPayload('2026-10-25', 'P'));
      expect(api.calls, isEmpty, reason: 'offline: served from the cache');
      await db.close();
    });
  });
}
