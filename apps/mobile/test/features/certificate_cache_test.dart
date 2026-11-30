import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/data/models.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/core/i18n/strings.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/core/util/temp_files.dart';
import 'package:recallfarm/features/health/certificate_compose.dart';
import 'package:recallfarm/features/health/certificate_pdf.dart';
import 'package:recallfarm/features/health/certificate_screen.dart';
import 'package:recallfarm/features/health/certificate_share.dart';

import '../core/memory_db.dart';
import '../widgets/harness.dart';
import 'support.dart';

/// EF-VAC-06 : cache du certificat (rafraichi, invalide, jamais perime), fichiers temporaires, proprietaire, expiration.
const _ev = '55555555-5555-4555-8555-555555555555';
const _pro = EntitlementState(plan: 'pro', features: {'certificat_qr'}, quotas: {}, status: 'active', verified: true);
Map<String, dynamic> _cert(String payload, {String until = '2027-10-25'}) => {'qr_payload': payload, 'valid_until': until, 'verify_url': 'https://v.rf/$payload'};

class _SlowSharer implements PdfSharer {
  int started = 0;
  final done = Completer<void>();
  @override
  Future<void> sharePdf(Uint8List bytes, {required String fileName, required String subject}) {
    started++;
    return done.future;
  }
}

void main() {
  setUpAll(() async {
    Dates.clock = () => DateTime(2026, 11, 10, 12);
    await initializeDateFormatting('fr');
  });
  tearDownAll(() => Dates.clock = DateTime.now);

  group('watchCertificate (M1)', () {
    test('online: serves the cache first, then the server answer which replaces it (stale-while-revalidate)', () async {
      final db = await memoryLocalDb();
      await db.setKvJson('cert.e', {..._cert('OLD'), 'event_date': '2026-10-25'});
      final api = FakeApi((m, p, b) => _cert('NEW', until: '2026-12-31'));
      final seen = await watchCertificate(db, api, 'e', eventDate: '2026-10-25').toList();
      expect(seen.map((c) => c!.payload), ['OLD', 'NEW']);
      expect((await db.getKvJson('cert.e'))!['qr_payload'], 'NEW');
      expect((await db.getKvJson('cert.e'))!['event_date'], '2026-10-25');
      expect((await db.getKvJson('cert.e'))!['fetched_at'], isNotNull);
      await db.close();
    });

    test('a cache issued for another date of the act, or by an older version (no event_date), is never served', () async {
      final db = await memoryLocalDb();
      await db.setKvJson('cert.e', {..._cert('OLD'), 'event_date': '2026-10-20'});
      final off = FakeApi((m, p, b) => throw offlineError());
      expect(await loadCertificate(db, off, 'e', online: false, eventDate: '2026-10-25'), isNull);
      await db.setKvJson('cert.e', _cert('LEGACY'));
      expect(await loadCertificate(db, off, 'e', online: false, eventDate: '2026-10-25'), isNull);
      await db.close();
    });

    test('404/403 from the server (act deleted, access withdrawn) drops the cache; a 500 keeps it', () async {
      final db = await memoryLocalDb();
      await db.setKvJson('cert.e', {..._cert('KEEP'), 'event_date': '2026-10-25'});
      final err = FakeApi((m, p, b) => throw ApiException(code: 'X', message: 'x', status: 500));
      expect((await watchCertificate(db, err, 'e', eventDate: '2026-10-25').toList()).map((c) => c!.payload), ['KEEP']);
      expect(await db.getKvJson('cert.e'), isNotNull);
      for (final status in [404, 403]) {
        await db.setKvJson('cert.e', {..._cert('KEEP'), 'event_date': '2026-10-25'});
        final gone = FakeApi((m, p, b) => throw ApiException(code: 'X', message: 'x', status: status));
        expect((await watchCertificate(db, gone, 'e', eventDate: '2026-10-25').toList()).map((c) => c?.payload), ['KEEP', null]);
        expect(await db.getKvJson('cert.e'), isNull);
      }
      await db.close();
    });

    test('a malformed answer keeps what is cached', () async {
      final db = await memoryLocalDb();
      await db.setKvJson('cert.e', {..._cert('KEEP'), 'event_date': '2026-10-25'});
      final api = FakeApi((m, p, b) => {'nope': 1});
      expect((await watchCertificate(db, api, 'e', eventDate: '2026-10-25').toList()).map((c) => c!.payload), ['KEEP']);
      await db.close();
    });

    test('a pulled change of the act drops its certificate cache; other acts keep theirs', () async {
      final db = await memoryLocalDb();
      await db.setKvJson('cert.$_ev', {..._cert('A'), 'event_date': '2026-10-25'});
      await db.setKvJson('cert.other', {..._cert('B'), 'event_date': '2026-10-25'});
      final row = {'id': _ev, 'farm_id': 'f', 'subject_type': 'dog', 'subject_id': 'd', 'event_type': 'vaccination', 'event_date': '2026-10-26'};
      await db.applyRemote('health_events', row, syncVersion: 3);
      expect(await db.getKvJson('cert.$_ev'), isNull);
      expect(await db.getKvJson('cert.other'), isNotNull);
      await db.setKvJson('cert.$_ev', {..._cert('A'), 'event_date': '2026-10-26'});
      await db.applyRemote('health_events', {...row, 'deleted_at': '2026-11-01T00:00:00Z'}, syncVersion: 4, deleted: true);
      expect(await db.getKvJson('cert.$_ev'), isNull);
      await db.close();
    });

    test('certificateMatchesEvent / expiredOn', () {
      final e = HealthEvent({'id': 'e', 'event_date': '2026-10-25'});
      expect(certificateMatchesEvent(const CertificateData(payload: 'p', validUntil: null, eventDate: '2026-10-25'), e), isTrue);
      expect(certificateMatchesEvent(const CertificateData(payload: 'p', validUntil: null, eventDate: '2026-10-24'), e), isFalse);
      expect(certificateMatchesEvent(const CertificateData(payload: 'p', validUntil: null), e), isFalse);
      const c = CertificateData(payload: 'p', validUntil: '2026-11-09');
      expect(c.expiredOn('2026-11-10'), isTrue);
      expect(c.expiredOn('2026-11-09'), isFalse);
      expect(const CertificateData(payload: 'p', validUntil: null).expiredOn('2026-11-10'), isFalse);
    });
  });

  group('temporary files (M3)', () {
    late Directory tmp;
    setUp(() {
      tmp = Directory.systemTemp.createTempSync('rf-cert-test');
      CertTempFiles.root = () => tmp;
    });
    tearDown(() {
      CertTempFiles.root = () => Directory.systemTemp;
      tmp.deleteSync(recursive: true);
    });

    test('the PDF is written under certs/, shared by path, then deleted even when the share fails', () async {
      String? seen;
      List<int>? content;
      final ok = SystemPdfSharer(send: (path, {required mimeType, required subject}) async {
        seen = path;
        content = File(path).readAsBytesSync();
        expect(mimeType, 'application/pdf');
        expect(path, contains('certs'));
      });
      await ok.sharePdf(Uint8List.fromList([1, 2, 3]), fileName: 'c.pdf', subject: 's');
      expect(content, [1, 2, 3]);
      expect(File(seen!).existsSync(), isFalse);
      final ko = SystemPdfSharer(send: (path, {required mimeType, required subject}) async {
        seen = path;
        throw Exception('cancelled');
      });
      await expectLater(ko.sharePdf(Uint8List.fromList([9]), fileName: 'd.pdf', subject: 's'), throwsException);
      expect(File(seen!).existsSync(), isFalse);
    });

    test('wipeUserData (logout) purges the certs directory', () async {
      final db = await memoryLocalDb();
      await CertTempFiles.write('left-over.pdf', [1]);
      expect(CertTempFiles.dir.listSync(), isNotEmpty);
      await db.wipeUserData();
      expect(CertTempFiles.dir.existsSync(), isFalse);
      await CertTempFiles.purge(); // nothing left: no error
      await db.close();
    });

    test('delete tolerates a missing file', () async {
      await CertTempFiles.delete(File('${tmp.path}/absent.pdf'));
    });
  });

  group('owner on the phone (m1)', () {
    test('only the owner phone says "owner"; an empty owner_id is not "me" on an agent or vet phone', () {
      expect(farmOwnedByUser('u1', 'u1', const []), isTrue);
      expect(farmOwnedByUser('u2', 'u1', const []), isFalse);
      expect(farmOwnedByUser(null, 'u1', const []), isTrue, reason: 'farm created here, not acknowledged yet');
      expect(farmOwnedByUser('', 'u1', const []), isTrue);
      expect(farmOwnedByUser(null, 'u1', [{'role': 'agent'}]), isFalse);
      expect(farmOwnedByUser('', 'u1', [{'role': 'veterinaire'}]), isFalse);
      expect(farmOwnedByUser(null, 'u1', [{'role': 'admin'}]), isTrue);
    });
  });

  group('compose (m2, m7)', () {
    CertificatePdfData make({String? validUntil = '2027-10-25', String? by = 'Dr Ba', String? owner = 'Awa Nkoa Mballa'}) {
      const s = S('fr');
      return composeCertificate(
        tr: (k, [p = const {}]) => s.t(k, p),
        lang: 'fr',
        event: HealthEvent({'id': 'e', 'event_date': '2026-10-25', 'performed_by': by}),
        subject: Dog({'id': 'd', 'name': 'Rex'}),
        diseaseLabel: 'Rage',
        cert: CertificateData(payload: 'p', validUntil: validUntil),
        today: '2026-11-10',
        ownerName: owner,
      );
    }

    test('a past validity is announced as expired', () {
      expect(make(validUntil: '2026-11-09').validUntilText, startsWith('Expiré depuis le'));
      expect(make().validUntilText, startsWith('Valide jusqu'));
    });

    test('performed_by carrying the owner full name is reduced to initials; a vet name stays', () {
      expect(make(by: 'Awa Nkoa Mballa (moi)').plainText, isNot(contains('Nkoa')));
      expect(make(by: 'Awa Nkoa Mballa').rows, contains(('Réalisé par', 'A. N. M.')));
      expect(make().rows, contains(('Réalisé par', 'Dr Ba')));
      expect(make(owner: null, by: 'Awa').rows, contains(('Réalisé par', 'Awa')));
    });
  });

  group('screen (M1, m5, m7)', () {
    Rig rig({bool online = true, Map<String, dynamic>? cache, ApiHandler? api}) {
      final r = Rig(entitlements: _pro, online: online, api: FakeApi(api ?? (m, p, b) => throw offlineError()));
      r.db
        ..seed('dogs', [
          {'id': 'd1', 'farm_id': kFarmId, 'name': 'Rex', 'sex': 'M', 'created_at': '2026-09-02T08:00:00Z'},
        ])
        ..seed('health_events', [
          {'id': _ev, 'farm_id': kFarmId, 'subject_type': 'dog', 'subject_id': 'd1', 'event_type': 'vaccination', 'disease': 'rage', 'event_date': '2026-10-25'},
        ]);
      if (cache != null) r.db.kv['cert.$_ev'] = jsonEncode(cache);
      return r;
    }

    testWidgets('offline with a cache issued for another date of the act: no QR, no share', (t) async {
      await pumpRouted(t, const CertificateScreen(eventId: _ev), rig(online: false, cache: {..._cert('OLD'), 'event_date': '2026-10-20'}), size: const Size(400, 1600));
      expect(find.byType(CertificateQr), findsNothing);
      expect(find.text('Partager le certificat (PDF)'), findsNothing);
    });

    testWidgets('an expired certificate says so on screen', (t) async {
      await pumpRouted(t, const CertificateScreen(eventId: _ev), rig(online: false, cache: {..._cert('P', until: '2026-11-01'), 'event_date': '2026-10-25'}), size: const Size(400, 1600));
      expect(find.textContaining('Expiré depuis le'), findsOneWidget);
    });

    testWidgets('online: the QR encodes the verification url (qrData), not the raw payload', (t) async {
      await pumpRouted(t, const CertificateScreen(eventId: _ev), rig(api: (m, p, b) => _cert('abc.def')), size: const Size(400, 1600));
      final qr = t.widget<CertificateQr>(find.byType(CertificateQr));
      expect(qr.payload, 'https://v.rf/abc.def');
    });

    testWidgets('busy: a second tap during the share does not share twice', (t) async {
      final sharer = _SlowSharer();
      await pumpRouted(t, const CertificateScreen(eventId: _ev), rig(api: (m, p, b) => _cert('abc.def')), size: const Size(400, 1600), extraOverrides: [pdfSharerProvider.overrideWithValue(sharer)]);
      await t.runAsync(() async {
        await t.tap(find.text('Partager le certificat (PDF)'));
        await Future<void>.delayed(const Duration(seconds: 2)); // the PDF is built, the share sheet is "open"
      });
      await t.pump();
      expect(sharer.started, 1);
      // Busy: the label gives way to a spinner and the button no longer reacts (a double tap used to build two PDFs).
      expect(find.text('Partager le certificat (PDF)'), findsNothing);
      expect(find.byType(CircularProgressIndicator), findsWidgets);
      expect(sharer.started, 1);
      sharer.done.complete();
      await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 100)));
      await t.pump();
    });
  });
}
