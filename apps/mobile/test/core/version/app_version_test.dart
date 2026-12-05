import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/version/app_version.dart';

/// MS-05 : la version envoyee a l'API est celle de pubspec.yaml, comparee numeriquement.
void main() {
  test('the version sent to the API is the pubspec version without the build number', () {
    final pubspec = File('pubspec.yaml').readAsLinesSync();
    final line = pubspec.firstWhere((l) => l.startsWith('version:'));
    final semver = line.substring('version:'.length).trim().split('+').first;
    expect(AppVersion.current, semver,
        reason: 'change AppVersion.current (or --dart-define=APP_VERSION) with pubspec.yaml');
    expect(AppVersion.parse(AppVersion.current), isNotNull);
  });

  test('platform is android or ios', () {
    expect(AppVersion.platform, anyOf('android', 'ios'));
  });

  test('parse: three numeric parts, build and pre-release suffix ignored, anything else null', () {
    expect(AppVersion.parse('1.2.3'), [1, 2, 3]);
    expect(AppVersion.parse(' 1.2.3+45 '), [1, 2, 3]);
    expect(AppVersion.parse('1.2.3-beta.1'), [1, 2, 3]);
    expect(AppVersion.parse('1.2'), isNull);
    expect(AppVersion.parse('1.2.x'), isNull);
    expect(AppVersion.parse(''), isNull);
    expect(AppVersion.parse(null), isNull);
    expect(AppVersion.parse('-1.0.0'), isNull);
  });

  test('isOlder: numeric comparison part by part, unreadable never older', () {
    expect(AppVersion.isOlder('0.9.0', '0.10.0'), isTrue, reason: 'numeric, not lexical');
    expect(AppVersion.isOlder('1.2.3', '1.2.4'), isTrue);
    expect(AppVersion.isOlder('1.2.3', '1.3.0'), isTrue);
    expect(AppVersion.isOlder('1.2.3', '2.0.0'), isTrue);
    expect(AppVersion.isOlder('1.2.3', '1.2.3'), isFalse);
    expect(AppVersion.isOlder('1.2.4', '1.2.3'), isFalse);
    expect(AppVersion.isOlder('2.0.0', '1.9.9'), isFalse);
    expect(AppVersion.isOlder('1.2.3', 'abc'), isFalse);
    expect(AppVersion.isOlder('abc', '1.2.3'), isFalse);
  });
}
