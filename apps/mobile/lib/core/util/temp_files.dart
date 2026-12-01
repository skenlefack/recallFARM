import 'dart:io';

import 'package:flutter/foundation.dart' show debugPrint, visibleForTesting;
import 'package:path_provider/path_provider.dart';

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

  /// Cache de l'application (Android : `getCacheDir()`, different de `Directory.systemTemp` qui vaut `code_cache`).
  @visibleForTesting
  static Future<Directory> Function() cacheRoot = getTemporaryDirectory;

  /// Copie que `share_plus` fait de chaque fichier partage : `<cache>/share_plus`, videe seulement au partage suivant.
  /// Jamais supprimee juste apres le partage (l'application cible peut ne pas avoir fini de la lire) : purgee a la deconnexion.
  static Future<Directory> sharePlusCache() async => Directory('${(await cacheRoot()).path}${Platform.pathSeparator}share_plus');

  /// Supprime nos fichiers et la copie de share_plus (deconnexion).
  static Future<void> purge() async {
    for (final get in [() async => dir, sharePlusCache]) {
      try {
        final d = await get();
        if (await d.exists()) await d.delete(recursive: true);
      } catch (e) {
        // FileSystemException, or no platform cache directory (plugin missing, binding not ready: an Error too): logged, never blocks the logout.
        debugPrint('CertTempFiles: purge failed: $e');
      }
    }
  }
}
