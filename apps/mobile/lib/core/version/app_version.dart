import 'package:flutter/foundation.dart';

/// Version of this build, sent to the API on every request (MS-05, headers
/// [headerVersion] and [headerPlatform]) so that the server can ask for an
/// update before `TRIAL_ENFORCEMENT=on` (ADR-018, E15).
///
/// No package_info plugin (no new dependency): the value is a constant kept equal
/// to the `version:` of pubspec.yaml without the build number, which a test
/// checks; `--dart-define=APP_VERSION=x.y.z` overrides it for a test build.
class AppVersion {
  AppVersion._();

  static const String current = String.fromEnvironment('APP_VERSION', defaultValue: '0.2.0');

  static const String headerVersion = 'X-RF-App-Version';
  static const String headerPlatform = 'X-RF-App-Platform';

  /// `android` or `ios` (the server may ask a different minimum per store).
  static String get platform => defaultTargetPlatform == TargetPlatform.iOS ? 'ios' : 'android';
}
