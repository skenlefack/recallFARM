import '../../core/data/models.dart';
import '../../core/session/session.dart' show kRolesOnSharedFarms;
import '../../core/util/format.dart';
import 'certificate_pdf.dart';
import 'certificate_screen.dart' show CertificateData;

typedef Tr = String Function(String key, [Map<String, Object?> params]);

/// Assemble le contenu du PDF a partir des donnees LOCALES (acte, sujet, QR en cache).
///
/// Confidentialite (GOV-06, T-35) : le telephone n'est jamais lu ; le proprietaire n'apparait que par ses initiales
/// (`ownerName` n'est fourni que si le telephone appartient au proprietaire) ; la puce est masquee.
/// `diseaseLabel` vient du pack resolu (jamais d'un libelle code en dur) et `cert.validUntil` du serveur, qui le calcule
/// depuis le pack (`validity_rule` / protocole recurrent, comme `entityValidity`), sinon `next_due` de l'acte, sinon rien.
/// Une date passee est annoncee « Expire ». `performed_by` est un texte libre : s'il contient le nom du proprietaire, seules
/// ses initiales sortent.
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
  final name = (ownerName ?? '').trim().toLowerCase();
  final by = event.str('performed_by');
  final performedBy = name.isNotEmpty && by != null && by.toLowerCase().contains(name) ? owner : by;
  final expired = validUntil != null && validUntil.compareTo(today) < 0;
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
      (tr('performed_by'), orDash(performedBy)),
    ],
    validUntilText: validUntil == null
        ? '${tr('cert_valid_until_label')} —'
        : tr(expired ? 'cert_expired' : 'valid_until', {'date': Fmt.date(validUntil, lang)}),
    qrData: cert.qrData,
    qrCaption: tr('cert_qr_caption'),
    privacyNote: tr('cert_privacy_note'),
    generatedText: tr('cert_generated_on', {'date': Fmt.date(today, lang)}),
    language: lang,
  );
}

/// Ce telephone est-il celui du proprietaire de l'exploitation ? Un `owner_id` vide n'est « moi » que pour une ferme creee ici
/// et pas encore acquittee, jamais sur le telephone d'un agent ou d'un veterinaire (leurs initiales sortiraient sous « Proprietaire »).
bool farmOwnedByUser(String? ownerId, String? userId, List<Map<String, dynamic>> memberships) {
  if (ownerId != null && ownerId.isNotEmpty) return ownerId == userId;
  return !memberships.any((m) => kRolesOnSharedFarms.contains(m['role']?.toString()));
}
