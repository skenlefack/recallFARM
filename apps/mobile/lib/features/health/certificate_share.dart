import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/foundation.dart' show debugPrint;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:share_plus/share_plus.dart';

import '../../core/util/temp_files.dart';
import 'certificate_pdf.dart' show foldAccents;

/// Partage d'un PDF par la feuille de partage du systeme (Android : `ACTION_SEND`, WhatsApp, e-mail, Bluetooth...).
/// Derriere une interface : les tests injectent un faux, aucun plugin n'est appele en test.
abstract class PdfSharer {
  Future<void> sharePdf(Uint8List bytes, {required String fileName, required String subject});
}

/// Envoi d'un fichier a la feuille de partage (remplace dans les tests).
typedef ShareFile = Future<void> Function(String path, {required String mimeType, required String subject});

Future<void> _systemShare(String path, {required String mimeType, required String subject}) async {
  await Share.shareXFiles([XFile(path, mimeType: mimeType)], subject: subject);
}

/// Ecrit le PDF dans `<tmp>/certs/`, le partage par son chemin et le SUPPRIME dans tous les cas : `XFile.fromData` laissait
/// une copie en clair dans le cache que rien ne nettoyait (revue M3).
class SystemPdfSharer implements PdfSharer {
  const SystemPdfSharer({this.send = _systemShare});
  final ShareFile send;

  @override
  Future<void> sharePdf(Uint8List bytes, {required String fileName, required String subject}) async {
    final file = await CertTempFiles.write(fileName, bytes);
    try {
      await send(file.path, mimeType: 'application/pdf', subject: subject);
    } finally {
      await CertTempFiles.delete(file);
      // share_plus keeps its own copy in cacheDir/share_plus: removed too (it is rebuilt at the next share).
      try {
        if (await CertTempFiles.sharePlusCache.exists()) await CertTempFiles.sharePlusCache.delete(recursive: true);
      } on FileSystemException catch (e) {
        debugPrint('Certificate share: share_plus cache not removed: $e');
      }
    }
  }
}

final pdfSharerProvider = Provider<PdfSharer>((ref) => const SystemPdfSharer());

/// `certificat-rage-rex.pdf` : ASCII minuscule, sans accent ni separateur douteux (noms de fichiers sur 2G, WhatsApp).
String certificateFileName(String prefix, String disease, String animal) {
  String slug(String s) => foldAccents(s).replaceAll(RegExp(r'[^a-z0-9]+'), '-').replaceAll(RegExp(r'^-+|-+$'), '');

  final parts = [prefix, disease, animal].map(slug).where((p) => p.isNotEmpty);
  return '${parts.join('-')}.pdf';
}
