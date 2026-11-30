import '../../core/data/models.dart';
import '../../core/util/format.dart';
import 'certificate_pdf.dart';
import 'certificate_screen.dart' show CertificateData;

typedef Tr = String Function(String key, [Map<String, Object?> params]);

/// Assemble le contenu du PDF a partir des donnees LOCALES (acte, sujet, QR en cache).
///
/// Confidentialite (GOV-06, T-35) : le telephone n'est jamais lu ; le proprietaire n'apparait que par ses initiales
/// (`ownerName` n'est fourni que si le telephone appartient au proprietaire) ; la puce est masquee.
/// `diseaseLabel` vient du pack resolu (jamais d'un libelle code en dur) et `cert.validUntil` du serveur, qui applique
/// la regle de validite du pack (`validity_rule`) ; a defaut, le prochain rappel de l'acte.
CertificatePdfData composeCertificate({
  required Tr tr,
  required String lang,
  required HealthEvent event,
  required Subject subject,
  required String diseaseLabel,
  required CertificateData cert,
  required String today,
  String? ownerName,
}) {
  final dog = subject is Dog ? subject : null;
  final validUntil = cert.validUntil ?? event.nextDue;
  final owner = ownerInitials(ownerName);
  String orDash(String? v) => v == null || v.isEmpty ? '—' : v;
  return CertificatePdfData(
    brand: 'RecallFarm',
    title: tr('certificate'),
    disease: diseaseLabel,
    rows: [
      (tr('animal'), orDash(subject.name)),
      if (dog != null) (tr('race'), orDash(dog.breed)),
      if (dog != null) (tr('chip'), maskChip(dog.chipNumber)),
      if (owner.isNotEmpty) (tr('cert_owner'), owner),
      (tr('vaccine'), orDash(event.product)),
      (tr('product_lot'), orDash(event.productBatchNo)),
      (tr('date'), Fmt.date(event.eventDate, lang)),
      (tr('performed_by'), orDash(event.str('performed_by'))),
    ],
    validUntilText: validUntil == null ? '${tr('cert_valid_until_label')} —' : tr('valid_until', {'date': Fmt.date(validUntil, lang)}),
    qrData: cert.qrData,
    qrCaption: tr('cert_qr_caption'),
    privacyNote: tr('cert_privacy_note'),
    generatedText: tr('cert_generated_on', {'date': Fmt.date(today, lang)}),
    language: lang,
  );
}
