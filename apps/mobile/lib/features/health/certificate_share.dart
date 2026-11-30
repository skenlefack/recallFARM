import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:share_plus/share_plus.dart';

/// Partage d'un PDF par la feuille de partage du systeme (Android : `ACTION_SEND`, WhatsApp, e-mail, Bluetooth...).
/// Derriere une interface : les tests injectent un faux, aucun plugin n'est appele en test.
abstract class PdfSharer {
  Future<void> sharePdf(Uint8List bytes, {required String fileName, required String subject});
}

class SystemPdfSharer implements PdfSharer {
  const SystemPdfSharer();

  @override
  Future<void> sharePdf(Uint8List bytes, {required String fileName, required String subject}) async {
    await Share.shareXFiles(
      [XFile.fromData(bytes, mimeType: 'application/pdf', name: fileName)],
      fileNameOverrides: [fileName],
      subject: subject,
    );
  }
}

final pdfSharerProvider = Provider<PdfSharer>((ref) => const SystemPdfSharer());

/// `certificat-rage-rex.pdf` : ASCII minuscule, sans accent ni separateur douteux (noms de fichiers sur 2G, WhatsApp).
String certificateFileName(String prefix, String disease, String animal) {
  const from = 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿœæ';
  const to = 'aaaaaaceeeeiiiinooooouuuuyyoa';
  String slug(String s) {
    final b = StringBuffer();
    for (final r in s.toLowerCase().runes) {
      final c = String.fromCharCode(r);
      final i = from.indexOf(c);
      b.write(i >= 0 ? to[i] : c);
    }
    return b.toString().replaceAll(RegExp(r'[^a-z0-9]+'), '-').replaceAll(RegExp(r'^-+|-+$'), '');
  }

  final parts = [prefix, disease, animal].map(slug).where((p) => p.isNotEmpty);
  return '${parts.join('-')}.pdf';
}
