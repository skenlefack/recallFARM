import 'dart:async';
import 'dart:developer' as developer;

import 'package:flutter/foundation.dart';

/// Startup instrumentation (ENF cold start < 3 s): times each bootstrap step from the entry of `main()`.
///
/// In debug and profile builds every step is printed as `[startup] <step> <start>-><end> ms (<duration> ms)` so that
/// `integration_test/scripts/measure_startup.sh` can read it from logcat; release builds print nothing. Every step is
/// also a Timeline event (DevTools, profile mode). No data, no identifier is ever logged: only step names and times.
class StartupTrace {
  StartupTrace._();

  static final Stopwatch _clock = Stopwatch();

  /// Lines already printed (tests, diagnostics).
  static final List<String> lines = [];

  /// Whether lines are printed (debug and profile only).
  static bool enabled = !kReleaseMode;

  /// Starts the clock: first statement of `main()`.
  static void begin() {
    lines.clear();
    _clock
      ..reset()
      ..start();
    mark('main');
  }

  static int get elapsedMs => _clock.elapsedMilliseconds;

  /// A point in time (first frame, home shown...).
  static void mark(String name) {
    developer.Timeline.instantSync('startup:$name');
    _log('[startup] $name @${_clock.elapsedMilliseconds} ms');
  }

  /// Times an asynchronous step; the error, if any, is rethrown untouched.
  static Future<T> step<T>(String name, FutureOr<T> Function() body) async {
    final task = developer.TimelineTask()..start('startup:$name');
    final start = _clock.elapsedMilliseconds;
    try {
      return await body();
    } finally {
      final end = _clock.elapsedMilliseconds;
      task.finish();
      _log('[startup] $name $start->$end ms (${end - start} ms)');
    }
  }

  static void _log(String line) {
    if (!enabled) return;
    lines.add(line);
    debugPrint(line);
  }
}
