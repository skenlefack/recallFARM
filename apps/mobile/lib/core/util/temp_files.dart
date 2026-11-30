import 'dart:io';

import 'package:flutter/foundation.dart' show debugPrint, visibleForTesting;

/// Fichiers temporaires d'un certificat PDF partage : ecrits ici le temps du partage, supprimes ensuite, et purges a la
/// deconnexion (`LocalDb.wipeUserData`). Hors SQLCipher, ils contiennent des donnees de l'animal : jamais laisses sur un telephone partage.
class CertTempFiles {
  CertTempFiles._();

  /// Racine temporaire (remplacee dans les tests).
  @visibleForTesting
  static Directory Function() root = () => Directory.systemTemp;

  static Directory get dir => Directory('${root().path}${Platform.pathSeparator}certs');

  /// Ecrit [bytes] dans le dossier des certificats et renvoie le fichier.
  static Future<File> write(String fileName, List<int> bytes) async {
    await dir.create(recursive: true);
    return File('${dir.path}${Platform.pathSeparator}$fileName').writeAsBytes(bytes, flush: true);
  }

  static Future<void> delete(File f) async {
    try {
      if (await f.exists()) await f.delete();
    } on FileSystemException catch (e) {
      debugPrint('CertTempFiles: delete failed: $e');
    }
  }

  /// Supprime tout le dossier (deconnexion).
  static Future<void> purge() async {
    try {
      if (await dir.exists()) await dir.delete(recursive: true);
    } on FileSystemException catch (e) {
      debugPrint('CertTempFiles: purge failed: $e');
    }
  }
}
