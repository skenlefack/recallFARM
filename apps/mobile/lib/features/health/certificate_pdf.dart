import 'dart:isolate';
import 'dart:typed_data';

import 'package:flutter/services.dart' show rootBundle;
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;

/// EF-VAC-06 — contenu du certificat PDF, deja traduit et sans donnee personnelle.
///
/// Le PDF est produit sur le telephone depuis les donnees locales (hors ligne). Le QR est celui signe par l'API
/// (cache local) : il reste verifiable par `GET /certificates/verify`. Rien ici ne connait une espece ou un pays :
/// libelles de maladie et validite viennent des packs (resolution) ou du serveur (`valid_until`).
class CertificatePdfData {
  const CertificatePdfData({
    required this.brand,
    required this.title,
    required this.disease,
    required this.rows,
    required this.validUntilText,
    required this.qrData,
    required this.qrCaption,
    required this.privacyNote,
    required this.generatedText,
    required this.language,
  });

  final String brand;
  final String title;

  /// Libelle de la maladie, tel que le pack le donne dans la langue (ex. « Rage »).
  final String disease;

  /// Paires libelle / valeur, dans l'ordre d'affichage. Valeurs deja formatees.
  final List<(String, String)> rows;

  /// « Valide jusqu'au 25 oct. 2027 » (T-35).
  final String validUntilText;

  /// URL de verification (ou, a defaut, charge utile signee) encodee dans le QR.
  final String qrData;
  final String qrCaption;
  final String privacyNote;
  final String generatedText;
  final String language;

  /// Texte brut du document, pour les tests de contenu (le PDF compresse n'est pas lisible).
  String get plainText => [brand, title, disease, ...rows.expand((r) => [r.$1, r.$2]), validUntilText, qrCaption, privacyNote, generatedText].join('\n');
}

/// « Marthe Nkoa » -> « M. N. » : le nom complet du proprietaire ne sort jamais dans un PDF partage (GOV-06, T-35).
String ownerInitials(String? fullName) {
  final parts = (fullName ?? '').trim().split(RegExp(r'\s+')).where((p) => p.isNotEmpty);
  return parts.map((p) => '${String.fromCharCode(p.runes.first).toUpperCase()}.').join(' ');
}

/// Minuscules sans accents (Latin-1 + oe/ae) : comparaison de noms et noms de fichiers.
String foldAccents(String s) {
  const from = 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿœæ';
  const to = 'aaaaaaceeeeiiiinooooouuuuyyoa';
  final b = StringBuffer();
  for (final r in s.toLowerCase().runes) {
    final c = String.fromCharCode(r);
    final i = from.indexOf(c);
    b.write(i >= 0 ? to[i] : c);
  }
  return b.toString();
}

/// Texte libre (`performed_by`) : chaque MOT du nom du proprietaire (3 lettres ou plus, sans casse ni accents) est ramene a son
/// initiale (« Mme Nkoa » -> « Mme N. », « Awa Nkoa » -> « A. N. ») ; les autres mots (« Dr Ba ») restent. Jumeau de maskNameWords (API).
String maskNameWords(String? text, String? fullName) {
  final words = {for (final w in RegExp(r'\p{L}+', unicode: true).allMatches(fullName ?? '')) if (w.group(0)!.length >= 3) foldAccents(w.group(0)!)};
  return (text ?? '').replaceAllMapped(RegExp(r'\p{L}+', unicode: true), (m) {
    final w = m.group(0)!;
    return words.contains(foldAccents(w)) ? '${String.fromCharCode(w.runes.first).toUpperCase()}.' : w;
  });
}

/// Identification masquee : `120 ••• ••• 271`.
String maskChip(String? chip) {
  if (chip == null || chip.isEmpty) return '—';
  if (chip.length < 6) return chip;
  return '${chip.substring(0, 3)} ••• ••• ${chip.substring(chip.length - 3)}';
}

const _fontRegular = 'assets/fonts/IBMPlexSans-Regular.ttf';
const _fontBold = 'assets/fonts/IBMPlexSans-Bold.ttf';

/// Polices embarquees (ADR-008) : aucun telechargement, accents et « • » rendus.
Future<(pw.Font, pw.Font)> loadCertificateFonts({Future<ByteData> Function(String)? load}) async {
  final l = load ?? rootBundle.load;
  return (pw.Font.ttf(await l(_fontRegular)), pw.Font.ttf(await l(_fontBold)));
}

/// Octets des deux polices : lus sur le fil principal (`rootBundle`), le document est ensuite mis en page dans un isolate.
Future<(ByteData, ByteData)> loadCertificateFontBytes({Future<ByteData> Function(String)? load}) async {
  final l = load ?? rootBundle.load;
  return (await l(_fontRegular), await l(_fontBold));
}

/// Meme document que [buildCertificatePdf], construit hors du fil de l'interface (Android d'entree de gamme : pas de gel).
Future<Uint8List> buildCertificatePdfInIsolate(CertificatePdfData d, (ByteData, ByteData) fontBytes, {bool compress = true}) =>
    Isolate.run(() => buildCertificatePdf(d, fonts: (pw.Font.ttf(fontBytes.$1), pw.Font.ttf(fontBytes.$2)), compress: compress));

/// Construit le PDF (A5 portrait). `compress: false` pour les tests : le contenu reste inspectable (metadonnees).
Future<Uint8List> buildCertificatePdf(CertificatePdfData d, {required (pw.Font, pw.Font) fonts, bool compress = true}) async {
  final (regular, bold) = fonts;
  const ink = PdfColor.fromInt(0xFF111827);
  const soft = PdfColor.fromInt(0xFF4B5563);
  const brandColor = PdfColor.fromInt(0xFF0780D8);
  const rule = PdfColor.fromInt(0xFFD1D5DB);
  final doc = pw.Document(
    compress: compress,
    title: '${d.title} - ${d.disease}',
    author: d.brand,
    creator: d.brand,
    theme: pw.ThemeData.withFont(base: regular, bold: bold),
  );
  doc.addPage(
    pw.Page(
      pageFormat: PdfPageFormat.a5,
      margin: const pw.EdgeInsets.all(28),
      build: (ctx) => pw.Column(
        crossAxisAlignment: pw.CrossAxisAlignment.start,
        children: [
          pw.Text(d.brand, style: pw.TextStyle(font: bold, fontSize: 16, color: brandColor)),
          pw.SizedBox(height: 2),
          pw.Text(d.title, style: pw.TextStyle(font: bold, fontSize: 20, color: ink)),
          pw.Text(d.disease, style: pw.TextStyle(font: regular, fontSize: 13, color: soft)),
          pw.SizedBox(height: 10),
          pw.Divider(color: rule, thickness: 0.8, height: 1),
          pw.SizedBox(height: 8),
          for (final r in d.rows)
            pw.Padding(
              padding: const pw.EdgeInsets.symmetric(vertical: 3),
              child: pw.Row(crossAxisAlignment: pw.CrossAxisAlignment.start, children: [
                pw.SizedBox(width: 110, child: pw.Text(r.$1, style: pw.TextStyle(font: regular, fontSize: 10, color: soft))),
                pw.Expanded(child: pw.Text(r.$2, style: pw.TextStyle(font: bold, fontSize: 10.5, color: ink))),
              ]),
            ),
          pw.SizedBox(height: 8),
          pw.Container(
            width: double.infinity,
            padding: const pw.EdgeInsets.symmetric(horizontal: 10, vertical: 8),
            decoration: pw.BoxDecoration(border: pw.Border.all(color: brandColor, width: 1.2), borderRadius: pw.BorderRadius.circular(6)),
            child: pw.Text(d.validUntilText, style: pw.TextStyle(font: bold, fontSize: 14, color: ink)),
          ),
          pw.SizedBox(height: 10),
          pw.Row(crossAxisAlignment: pw.CrossAxisAlignment.center, children: [
            pw.BarcodeWidget(
              barcode: pw.Barcode.qrCode(errorCorrectLevel: pw.BarcodeQRCorrectionLevel.medium),
              data: d.qrData,
              width: 130,
              height: 130,
              color: PdfColors.black,
              drawText: false,
            ),
            pw.SizedBox(width: 12),
            pw.Expanded(child: pw.Text(d.qrCaption, style: pw.TextStyle(font: regular, fontSize: 9, color: soft))),
          ]),
          pw.Spacer(),
          pw.Text(d.privacyNote, style: pw.TextStyle(font: regular, fontSize: 8, color: soft)),
          pw.SizedBox(height: 2),
          pw.Text(d.generatedText, style: pw.TextStyle(font: regular, fontSize: 8, color: soft)),
        ],
      ),
    ),
  );
  return doc.save();
}
