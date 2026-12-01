import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:recallfarm/core/data/models.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/core/i18n/strings.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/features/health/certificate_compose.dart';
import 'package:recallfarm/features/health/certificate_pdf.dart';
import 'package:recallfarm/features/health/certificate_screen.dart';
import 'package:recallfarm/features/health/certificate_share.dart';

import '../widgets/harness.dart';
import 'support.dart';

/// EF-VAC-06 / T-35 / GOV-06 : certificat PDF produit sur le telephone, partage par la feuille du systeme,
/// sans telephone ni nom complet du proprietaire.
const _evId = '55555555-5555-4555-8555-555555555555';
const _pro = EntitlementState(plan: 'pro', features: {'certificat_qr', 'rappels_sms'}, quotas: {}, status: 'active', verified: true);
const _verifyUrl = 'https://verify.recallfarm.app/v1/certificates/verify?payload=abc.def';

class _FakeSharer implements PdfSharer {
  final shared = <({Uint8List bytes, String fileName, String subject})>[];
  bool fail = false;

  @override
  Future<void> sharePdf(Uint8List bytes, {required String fileName, required String subject}) async {
    if (fail) throw Exception('share cancelled');
    shared.add((bytes: bytes, fileName: fileName, subject: subject));
  }
}

Tr _tr(String lang) {
  final s = S(lang);
  return (k, [p = const {}]) => s.t(k, p);
}

CertificatePdfData _data({String? verifyUrl = _verifyUrl}) => composeCertificate(
      tr: _tr('fr'),
      lang: 'fr',
      event: HealthEvent({'id': _evId, 'event_date': '2026-10-25', 'disease': 'rage', 'product': 'Rabisin', 'product_batch_no': 'L42', 'performed_by': 'Dr Ba'}),
      subject: Dog({'id': 'd1', 'name': 'Rex', 'breed': 'Berger', 'chip_number': '120093000418271'}),
      diseaseLabel: 'Rage',
      cert: CertificateData(payload: 'abc.def', validUntil: '2027-10-25', verifyUrl: verifyUrl),
      today: '2026-11-10',
      ownerName: 'Awa Nkoa Mballa',
    );

Future<void> _tapShare(WidgetTester t) async {
  await t.runAsync(() async {
    await t.tap(find.text('Partager le certificat (PDF)'));
    await Future<void>.delayed(const Duration(seconds: 2));
  });
  await t.pump();
}

void main() {
  setUpAll(() async {
    Dates.clock = () => DateTime(2026, 11, 10, 12);
    await initializeDateFormatting('fr');
    await initializeDateFormatting('en');
  });
  tearDownAll(() => Dates.clock = DateTime.now);

  group('pure helpers', () {
    test('ownerInitials keeps initials only', () {
      expect(ownerInitials('Awa Nkoa Mballa'), 'A. N. M.');
      expect(ownerInitials('  émilie  '), 'É.');
      expect(ownerInitials(null), '');
      expect(ownerInitials('   '), '');
    });

    test('maskChip', () {
      expect(maskChip('120093000418271'), '120 ••• ••• 271');
      expect(maskChip('12345'), '12345');
      expect(maskChip(null), '—');
      expect(maskChip(''), '—');
    });

    test('certificateFileName is a clean ascii slug', () {
      expect(certificateFileName('certificat', 'Rage', 'Rex'), 'certificat-rage-rex.pdf');
      expect(certificateFileName('certificat', 'Peste des petits ruminants', 'Bébé d\'Élise'), 'certificat-peste-des-petits-ruminants-bebe-d-elise.pdf');
      expect(certificateFileName('certificate', '', 'Rex'), 'certificate-rex.pdf');
    });
  });

  group('composeCertificate', () {
    test('T-35 GOV-06: no phone, no full name; initials, masked chip; validity and QR url; pack label', () {
      final d = _data();
      final text = d.plainText;
      expect(text, isNot(contains('+237')));
      expect(text, isNot(contains('690000001')));
      expect(text, isNot(contains('Nkoa')));
      expect(text, isNot(contains('Mballa')));
      expect(text, isNot(contains('120093000418271')));
      expect(d.rows, contains(('Propriétaire', 'A. N. M.')));
      expect(d.rows, contains(('Identification', '120 ••• ••• 271')));
      expect(d.disease, 'Rage');
      expect(d.validUntilText, startsWith('Valide jusqu\'au'));
      expect(d.validUntilText, contains('2027'));
      expect(d.qrData, _verifyUrl);
      expect(d.rows.map((r) => r.$1), containsAll(['Animal', 'Race', 'N° de lot', 'Réalisé par']));
    });

    test('falls back to the signed payload without verify url, to next_due without validity, hides owner when unknown', () {
      final d = composeCertificate(
        tr: _tr('en'),
        lang: 'en',
        event: HealthEvent({'id': 'e', 'event_date': '2026-10-25', 'next_due': '2027-01-10', 'disease': 'x'}),
        subject: Batch({'id': 'b', 'name': 'Lot 1'}),
        diseaseLabel: 'X',
        cert: const CertificateData(payload: 'abc.def', validUntil: null),
        today: '2026-11-10',
      );
      expect(d.qrData, 'abc.def');
      expect(d.validUntilText, startsWith('Valid until'));
      expect(d.validUntilText, contains('2027'));
      expect(d.rows.map((r) => r.$1), isNot(contains('Owner')));
      expect(d.rows.map((r) => r.$1), isNot(contains('Identification')));
      final none = composeCertificate(
        tr: _tr('en'),
        lang: 'en',
        event: HealthEvent({'id': 'e', 'event_date': '2026-10-25'}),
        subject: Batch({'id': 'b', 'name': 'Lot 1'}),
        diseaseLabel: 'X',
        cert: const CertificateData(payload: 'p', validUntil: null),
        today: '2026-11-10',
      );
      expect(none.validUntilText, 'Valid until —');
    });
  });

  group('buildCertificatePdf', () {
    Future<(ByteData, ByteData)> fontBytes() => loadCertificateFontBytes(load: (p) async => ByteData.sublistView(File(p).readAsBytesSync()));
    Future<(pw.Font, pw.Font)> fonts() => loadCertificateFonts(load: (p) async => ByteData.sublistView(File(p).readAsBytesSync()));

    test('produces a valid A5 PDF with the embedded fonts, a QR and the metadata; no network involved', () async {
      final bytes = await buildCertificatePdf(_data(), fonts: await fonts(), compress: false);
      final raw = latin1.decode(bytes, allowInvalid: true);
      expect(raw.startsWith('%PDF-'), isTrue);
      expect(raw.trimRight().endsWith('%%EOF'), isTrue);
      expect(raw, contains('/MediaBox[0 0 419.52'));
      expect(raw, contains('/FontFile2'), reason: 'TTF embedded (accents)');
      expect(raw, contains('Certificat de vaccination - Rage')); // metadata: disease and no personal data
      expect(raw, isNot(contains('Author(Awa')));
      // The text of the page is TrueType glyph ids, not searchable: what the document says is asserted on
      // CertificatePdfData.plainText (composeCertificate tests above), which is exactly what is laid out.
      // QR modules are drawn as filled rectangles (" re" operators): a QR for this URL has hundreds.
      expect(RegExp(r' re\b').allMatches(raw).length, greaterThan(200));
    });

    test('built in an isolate (off the UI thread) gives a valid PDF', () async {
      final bytes = await buildCertificatePdfInIsolate(_data(), await fontBytes());
      expect(latin1.decode(bytes.sublist(0, 5)), '%PDF-');
      expect(bytes.length, greaterThan(1000));
    });

    test('compressed output stays light; a long verification url still renders', () async {
      final f = await fonts();
      final small = await buildCertificatePdf(_data(), fonts: f);
      final long = CertificatePdfData(
          brand: 'RecallFarm',
          title: 't',
          disease: 'd',
          rows: const [('a', 'b')],
          validUntilText: 'v',
          qrData: 'x' * 700,
          qrCaption: 'c',
          privacyNote: 'p',
          generatedText: 'g',
          language: 'fr');
      final big = await buildCertificatePdf(long, fonts: f);
      expect(latin1.decode(small.sublist(0, 5)), '%PDF-');
      expect(latin1.decode(big.sublist(0, 5)), '%PDF-');
      expect(small.length, lessThan(200 * 1024), reason: 'light enough for WhatsApp over 2G');
    });
  });

  group('CertificateScreen sharing', () {
    Rig rig() {
      final r = Rig(
          entitlements: _pro,
          api: FakeApi((m, p, b) => p == '/health-events/$_evId/certificate.json'
              ? {'qr_payload': signedPayload('2026-10-25'), 'valid_until': '2027-10-25', 'verify_url': _verifyUrl}
              : throw offlineError()));
      r.db
        ..seed('dogs', [
          {'id': 'd1', 'farm_id': kFarmId, 'name': 'Rex', 'sex': 'M', 'breed': 'Berger', 'chip_number': '120093000418271', 'birth_date': '2026-09-01', 'created_at': '2026-09-02T08:00:00Z'},
        ])
        ..seed('health_events', [
          {'id': _evId, 'farm_id': kFarmId, 'subject_type': 'dog', 'subject_id': 'd1', 'event_type': 'vaccination', 'disease': 'rage', 'event_date': '2026-10-25', 'product': 'Rabisin', 'product_batch_no': 'L42', 'performed_by': 'Dr Ba'},
        ]);
      return r;
    }

    testWidgets('Partager (PDF): builds the PDF on the phone and hands it to the share sheet', (t) async {
      final sharer = _FakeSharer();
      await pumpRouted(t, const CertificateScreen(eventId: _evId), rig(), size: const Size(400, 1600), extraOverrides: [pdfSharerProvider.overrideWithValue(sharer)]);
      expect(find.text('Partager le certificat (PDF)'), findsOneWidget);
      await _tapShare(t);
      expect(sharer.shared, hasLength(1));
      final s = sharer.shared.single;
      expect(latin1.decode(s.bytes.sublist(0, 5)), '%PDF-');
      expect(s.fileName, 'certificat-rage-rex.pdf');
      expect(s.subject, 'Certificat de vaccination : Rex');
    });

    testWidgets('share failure shows a human message, no crash', (t) async {
      final sharer = _FakeSharer()..fail = true;
      await pumpRouted(t, const CertificateScreen(eventId: _evId), rig(), size: const Size(400, 1600), extraOverrides: [pdfSharerProvider.overrideWithValue(sharer)]);
      await _tapShare(t);
      expect(find.textContaining('PDF n\'a pas pu être créé'), findsOneWidget);
    });

    testWidgets('Copier le lien copies the verification url', (t) async {
      String? copied;
      t.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') copied = (call.arguments as Map)['text'] as String?;
        return null;
      });
      addTearDown(() => t.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));
      await pumpRouted(t, const CertificateScreen(eventId: _evId), rig(), size: const Size(400, 1600));
      await t.tap(find.text('Copier le lien de vérification'));
      await t.pumpAndSettle();
      expect(copied, _verifyUrl);
      expect(find.text('Lien du certificat copié.'), findsOneWidget);
    });

    testWidgets('offline with the QR cached: the PDF is still produced and shared', (t) async {
      final r = Rig(entitlements: _pro, online: false);
      r.db
        ..seed('dogs', [
          {'id': 'd1', 'farm_id': kFarmId, 'name': 'Rex', 'sex': 'M', 'created_at': '2026-09-02T08:00:00Z'},
        ])
        ..seed('health_events', [
          {'id': _evId, 'farm_id': kFarmId, 'subject_type': 'dog', 'subject_id': 'd1', 'event_type': 'vaccination', 'disease': 'rage', 'event_date': '2026-10-25'},
        ]);
      r.db.kv['cert.$_evId'] = jsonEncode({'qr_payload': signedPayload('2026-10-25'), 'valid_until': '2027-10-25', 'fetched_at': '2026-11-01T00:00:00Z'});
      final sharer = _FakeSharer();
      await pumpRouted(t, const CertificateScreen(eventId: _evId), r, size: const Size(400, 1600), extraOverrides: [pdfSharerProvider.overrideWithValue(sharer)]);
      await _tapShare(t);
      expect(r.api.calls, isEmpty);
      expect(sharer.shared, hasLength(1));
    });
  });
}
