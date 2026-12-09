import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:qr_flutter/qr_flutter.dart';

import '../../core/api/api_client.dart';
import '../../core/data/models.dart';
import '../../core/data/providers.dart';
import '../../core/db/local_db.dart';
import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/util/dates.dart';
import '../../core/util/format.dart';
import '../../core/widgets/common.dart';
import 'certificate_compose.dart';
import 'certificate_pdf.dart';
import 'certificate_share.dart';
import '../usage_events.dart';

/// Certificate QR data: `GET /health-events/:id/certificate.json` → `{qr_payload, valid_until, verify_url}`,
/// cached locally (`cert.<eventId>`) so the QR stays available offline once fetched.
///
/// The cache only serves what still matches the act: it records the `event_date` it was issued for (a corrected date
/// or a shorter validity would otherwise leave a QR and a « valid until » that contradict the act, revue M1). Online,
/// the server answer always replaces it (stale-while-revalidate); a pulled change of the act drops it (LocalDb).
class CertificateData {
  const CertificateData({required this.payload, required this.validUntil, this.verifyUrl, this.eventDate});
  final String payload;
  final String? validUntil;

  /// URL publique de verification (API `verify_url`) : ce que le QR du PDF encode, pour qu'un tiers l'ouvre avec
  /// n'importe quel lecteur de QR. A defaut (cache ancien), la charge utile signee.
  final String? verifyUrl;

  /// Date of the act this certificate was issued for (null: cache written by an older version, never trusted).
  final String? eventDate;
  String get qrData => verifyUrl ?? payload;

  /// True when [validUntil] is before [today] (`YYYY-MM-DD`).
  bool expiredOn(String today) => validUntil != null && validUntil!.compareTo(today) < 0;
}

/// The certificate may only be printed when it was issued for the act as it is NOW.
bool certificateMatchesEvent(CertificateData cert, HealthEvent event) => cert.eventDate != null && cert.eventDate == event.eventDate;

/// `event_date` of the act as the SERVER signed it: read in the signed payload (base64url JSON before the dot), never taken
/// from the local act (an offline correction not pushed yet would otherwise be recorded as if signed, revue M-A).
String? signedEventDate(String payload) {
  try {
    final body = payload.split('.').first;
    final j = jsonDecode(utf8.decode(base64Url.decode(base64Url.normalize(body))));
    final d = j is Map ? j['event_date'] : null;
    return d is String ? d : null;
  } on FormatException {
    return null;
  }
}

/// A payload issued before the chip left the signed data still carries `chip_number` in its readable base64url body: such
/// a certificate is never shown, shared or put in a PDF (GOV-06). Undecodable payloads are refused too.
bool _payloadLeaksChip(String payload) {
  try {
    final j = jsonDecode(utf8.decode(base64Url.decode(base64Url.normalize(payload.split('.').first))));
    return j is! Map || j.containsKey('chip_number');
  } on FormatException {
    return true;
  }
}

CertificateData? _fromJson(Map<String, dynamic> j) => j['qr_payload'] is! String || _payloadLeaksChip(j['qr_payload'] as String)
    ? null
    : CertificateData(
        payload: j['qr_payload'] as String,
        validUntil: j['valid_until']?.toString(),
        verifyUrl: j['verify_url']?.toString(),
        eventDate: signedEventDate(j['qr_payload'] as String),
      );

/// Cached certificate first (when it matches the act), then the server's (online). A 404/403 from the server (act deleted,
/// access withdrawn) drops the cache; any other failure keeps serving it.
Stream<CertificateData?> watchCertificate(LocalDb db, ApiClient api, String eventId, {bool online = true, String? eventDate}) async* {
  final raw = await db.getKvJson('cert.$eventId');
  // A cache without `fetched_at` was written by an older version (before the chip left the QR): never trusted.
  var cached = raw == null || raw['fetched_at'] == null ? null : _fromJson(raw);
  if (cached != null && eventDate != null && cached.eventDate != eventDate) cached = null;
  if (cached != null) yield cached;
  if (!online) {
    if (cached == null) yield null;
    return;
  }
  try {
    final j = await api.get('/health-events/$eventId/certificate.json');
    final fresh = _fromJson(j);
    if (fresh == null) {
      if (cached == null) yield null;
      return;
    }
    // Quiet write: no global revision bump, or the providers that watch the db would re-run this fetch forever (B-A).
    await db.setKvJson('cert.$eventId', {...j, 'fetched_at': Dates.nowIso()}, notify: false);
    yield fresh;
  } on ApiException catch (e) {
    if (e.status == 404 || e.status == 403) {
      await db.setKvJson('cert.$eventId', null, notify: false);
      yield null;
    } else if (cached == null) {
      yield null;
    }
  }
}

/// Last value of [watchCertificate] (one-shot callers and tests).
Future<CertificateData?> loadCertificate(LocalDb db, ApiClient api, String eventId, {bool online = true, String? eventDate}) async {
  CertificateData? last;
  await for (final c in watchCertificate(db, api, eventId, online: online, eventDate: eventDate)) {
    last = c;
  }
  return last;
}

final certificateProvider = StreamProvider.autoDispose.family<CertificateData?, String>((ref, eventId) async* {
  final online = ref.watch(connectivityProvider.select((c) => c.online));
  // Read ONCE, not watched: the acts list follows every db write, including the cache write below (infinite GET loop, B-A).
  final events = await ref.read(healthEventsProvider.future);
  String? date;
  for (final e in events) {
    if (e.id == eventId) date = e.eventDate;
  }
  yield* watchCertificate(ref.read(localDbProvider), ref.read(apiClientProvider), eventId, online: online, eventDate: date);
});

/// The QR block (also embedded in the dog profile rabies card).
class CertificateQr extends StatelessWidget {
  const CertificateQr({super.key, required this.payload, this.size = 76});
  final String payload;
  final double size;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      image: true,
      label: context.tr('qr_rabies_certificate'),
      child: Container(
        width: size + 16,
        height: size + 16,
        padding: const EdgeInsets.all(8),
        decoration: BoxDecoration(color: RfColors.cream, borderRadius: BorderRadius.circular(14)),
        child: QrImageView(
          data: payload,
          version: QrVersions.auto,
          size: size,
          padding: EdgeInsets.zero,
          backgroundColor: RfColors.cream,
          eyeStyle: const QrEyeStyle(eyeShape: QrEyeShape.square, color: RfColors.creamText),
          dataModuleStyle: const QrDataModuleStyle(dataModuleShape: QrDataModuleShape.square, color: RfColors.creamText),
        ),
      ),
    );
  }
}

/// E23 — vaccination certificate (⭐ Pro: `certificat_qr`).
class CertificateScreen extends ConsumerStatefulWidget {
  const CertificateScreen({super.key, required this.eventId});
  final String eventId;

  @override
  ConsumerState<CertificateScreen> createState() => _CertificateScreenState();
}

class _CertificateScreenState extends ConsumerState<CertificateScreen> {
  bool _busy = false;
  String get eventId => widget.eventId;

  @override
  Widget build(BuildContext context) {
    final ent = ref.watch(entitlementsProvider);
    final lang = context.lang;
    if (!ent.has('certificat_qr')) {
      return TrackedScreen('E23', Scaffold(
        body: SafeArea(
          child: Column(children: [
            ScreenHeader(title: context.tr('certificate')),
            LockedFeature(feature: 'certificat_qr', onUpgrade: () => context.push('/subscription')),
          ]),
        ),
      ));
    }
    final cert = ref.watch(certificateProvider(eventId));
    final events = ref.watch(healthEventsProvider).valueOrNull ?? const <HealthEvent>[];
    final subjects = ref.watch(subjectsProvider).valueOrNull ?? const <Subject>[];
    final res = ref.watch(resolutionProvider).valueOrNull;
    HealthEvent? event;
    for (final e in events) {
      if (e.id == eventId) event = e;
    }
    Subject? subject;
    for (final s in subjects) {
      if (s.id == event?.subjectId) subject = s;
    }
    final dog = subject is Dog ? subject : null;
    return TrackedScreen('E23', Scaffold(
      body: SafeArea(
        child: Column(
          children: [
            ScreenHeader(
              title: context.tr('certificate'),
              subtitle: event?.disease == null ? null : (res?.label(event!.disease!, lang) ?? event!.disease),
            ),
            Expanded(
              child: ListView(
                padding: const EdgeInsets.fromLTRB(RfSpace.gutter, 8, RfSpace.gutter, 24),
                children: [
                  Center(
                    child: AsyncBuilder<CertificateData?>(
                      value: cert,
                      loading: const SizedBox(height: 220, child: Center(child: CircularProgressIndicator())),
                      builder: (c) => c == null || (event != null && !certificateMatchesEvent(c, event))
                          ? Panel(
                              child: Text(context.tr('qr_after_sync'),
                                  textAlign: TextAlign.center,
                                  style: RfType.body(size: 13, color: RfColors.textSoft)),
                            )
                          : Column(
                              children: [
                                CertificateQr(payload: c.qrData, size: 200),
                                const SizedBox(height: 10),
                                Text(
                                  c.expiredOn(Dates.today())
                                      ? context.tr('cert_expired', {'date': Fmt.date(c.validUntil, lang)})
                                      : context.tr('valid_until', {'date': Fmt.date(c.validUntil, lang)}),
                                  style: RfType.title(size: 20, color: c.expiredOn(Dates.today()) ? RfColors.coral : RfColors.text),
                                ),
                                const SizedBox(height: 12),
                                PillButton(
                                  label: context.tr('cert_share_pdf'),
                                  busy: _busy,
                                  onPressed: event == null || subject == null || _busy
                                      ? null
                                      : () => _sharePdf(context, c, event!, subject!),
                                ),
                                const SizedBox(height: 8),
                                PillButton(
                                  label: context.tr('cert_copy_link'),
                                  kind: PillKind.outline,
                                  onPressed: () async {
                                    final messenger = ScaffoldMessenger.of(context);
                                    final msg = context.tr('payload_copied');
                                    await Clipboard.setData(ClipboardData(text: c.qrData));
                                    messenger.showSnackBar(SnackBar(content: Text(msg)));
                                  },
                                ),
                              ],
                            ),
                    ),
                  ),
                  const SizedBox(height: RfSpace.gap),
                  Panel(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        _row(context.tr('animal'), subject?.name ?? '—'),
                        if (dog != null) _row(context.tr('race'), dog.breed ?? '—'),
                        if (dog != null) _row(context.tr('chip'), maskChip(dog.chipNumber)),
                        _row(context.tr('vaccine'), event?.product ?? '—'),
                        _row(context.tr('product_lot'), event?.productBatchNo ?? '—'),
                        _row(context.tr('date'), Fmt.date(event?.eventDate, lang)),
                        _row(context.tr('performed_by'), event?.str('performed_by') ?? '—'),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    ));
  }

  /// EF-VAC-06 : PDF produit ici, depuis les donnees locales (aucun appel reseau), puis feuille de partage Android.
  Future<void> _sharePdf(BuildContext context, CertificateData cert, HealthEvent event, Subject subject) async {
    final messenger = ScaffoldMessenger.of(context);
    final tr = context.tr;
    final lang = context.lang;
    final res = ref.read(resolutionProvider).valueOrNull;
    final session = ref.read(sessionProvider);
    final farm = ref.read(currentFarmProvider).valueOrNull;
    // Le nom n'est lu que si ce telephone est celui du proprietaire (pas d'agent ni de veterinaire).
    final mine = farm != null && farmOwnedByUser(farm.ownerId, session.userId, session.memberships);
    final diseaseLabel = event.disease == null ? tr('vaccine') : (res?.label(event.disease!, lang) ?? event.disease!);
    if (!certificateMatchesEvent(cert, event)) {
      messenger.showSnackBar(SnackBar(content: Text(tr('cert_stale'))));
      return;
    }
    setState(() => _busy = true);
    try {
      final data = composeCertificate(
        tr: (k, [p = const {}]) => tr(k, p),
        lang: lang,
        event: event,
        subject: subject,
        diseaseLabel: diseaseLabel,
        cert: cert,
        today: Dates.today(),
        ownerName: mine ? session.name : null,
      );
      // Built off the UI isolate: a low-end phone must not freeze (fonts are read here, the document is laid out there).
      final bytes = await buildCertificatePdfInIsolate(data, await loadCertificateFontBytes());
      await ref.read(pdfSharerProvider).sharePdf(
            bytes,
            fileName: certificateFileName(tr('cert_pdf_name'), diseaseLabel, subject.name),
            subject: tr('cert_share_subject', {'animal': subject.name}),
          );
    } on Exception catch (e, st) {
      debugPrint('Certificate PDF: share failed: $e $st');
      messenger.showSnackBar(SnackBar(content: Text(tr('cert_pdf_error'))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _row(String k, String v) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(child: Text(k, style: RfType.body(size: 13, color: RfColors.textMuted))),
            Expanded(child: Text(v, textAlign: TextAlign.end, style: RfType.mono(size: 13, color: RfColors.text))),
          ],
        ),
      );
}
