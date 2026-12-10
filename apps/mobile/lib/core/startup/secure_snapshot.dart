import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// The keystore of the app (EncryptedSharedPreferences on Android, Keychain on iOS): database key, its key-mode marker,
/// session tokens.
const FlutterSecureStorage kSecureStorage =
    FlutterSecureStorage(aOptions: AndroidOptions(encryptedSharedPreferences: true));

/// Reads every startup secret in ONE keystore round trip.
///
/// On Android, flutter_secure_storage 9.2 rebuilds its EncryptedSharedPreferences (master key, Tink keysets) on every
/// call: four separate reads at startup (database key, key marker, two tokens) cost about 1.9 s on a 2 GB device, one
/// `readAll` costs the price of the first. The values never leave memory. Null when the snapshot cannot be read: the
/// callers then fall back to the individual reads they made before (same behaviour, same errors).
Future<Map<String, String>?> readSecureSnapshot(FlutterSecureStorage storage) async {
  try {
    return await storage.readAll();
  } on Exception catch (e) {
    debugPrint('readSecureSnapshot: snapshot unavailable, individual reads (${e.runtimeType})');
    return null;
  }
}
