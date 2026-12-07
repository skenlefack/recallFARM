import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/version/app_version.dart';

/// MS-05 : la version envoyee a l'API est celle de pubspec.yaml, au format x.y.z.
void main() {
  test('the version sent to the API is the pubspec version without the build number', () {
    final pubspec = File('pubspec.yaml').readAsLinesSync();
    final line = pubspec.firstWhere((l) => l.startsWith('version:'));
    final semver = line.substring('version:'.length).trim().split('+').first;
    expect(AppVersion.current, semver,
        reason: 'change AppVersion.current (or --dart-define=APP_VERSION) with pubspec.yaml');
    expect(AppVersion.current, matches(RegExp(r'^\d+\.\d+\.\d+$')), reason: 'x.y.z, as the server compares it');
  });

  test('platform is android or ios', () {
    expect(AppVersion.platform, anyOf('android', 'ios'));
  });
}
