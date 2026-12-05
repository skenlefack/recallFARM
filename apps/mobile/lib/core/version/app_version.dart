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

  static final RegExp _semver = RegExp(r'^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$');

  /// `[major, minor, patch]` of `x.y.z` (a `+build` or `-pre` suffix is ignored), null otherwise.
  static List<int>? parse(String? value) {
    final m = _semver.firstMatch((value ?? '').trim());
    if (m == null) return null;
    return [for (var i = 1; i <= 3; i++) int.parse(m.group(i)!)];
  }

  /// True when [version] is strictly older than [minimum]; false when either cannot be read
  /// (the server decides with its 426, the phone never invents a refusal).
  static bool isOlder(String version, String minimum) {
    final a = parse(version);
    final b = parse(minimum);
    if (a == null || b == null) return false;
    for (var i = 0; i < 3; i++) {
      if (a[i] != b[i]) return a[i] < b[i];
    }
    return false;
  }
}
