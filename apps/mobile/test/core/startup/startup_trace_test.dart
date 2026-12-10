import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/startup/startup_trace.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel('app.recallfarm/startup');
  final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  tearDown(() => messenger.setMockMethodCallHandler(channel, null));

  test('steps and marks are timed from main(), errors rethrown untouched, step names only', () async {
    StartupTrace.begin();
    expect(await StartupTrace.step('db_open', () async => 42), 42);
    await expectLater(StartupTrace.step('packs', () async => throw StateError('boom')), throwsStateError);
    StartupTrace.mark('ready');
    expect(StartupTrace.lines.first, startsWith('[startup] main @'));
    expect(StartupTrace.lines, contains(matches(RegExp(r'^\[startup\] db_open \d+->\d+ ms \(\d+ ms\)$'))));
    expect(StartupTrace.lines, contains(matches(RegExp(r'^\[startup\] packs \d+->\d+ ms'))));
    expect(StartupTrace.lines.last, startsWith('[startup] ready @'));
  });

  test('disabled (release): nothing is logged', () async {
    StartupTrace.enabled = false;
    addTearDown(() => StartupTrace.enabled = true);
    StartupTrace.begin();
    await StartupTrace.step('x', () => 1);
    expect(StartupTrace.lines, isEmpty);
  });

  test('reportFullyDrawn calls Activity.reportFullyDrawn through the startup channel', () async {
    final calls = <String>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call.method);
      return null;
    });
    await StartupTrace.reportFullyDrawn();
    expect(calls, ['reportFullyDrawn']);
  });

  test('reportFullyDrawn without native side (tests, iOS) or with a native error: no exception', () async {
    await StartupTrace.reportFullyDrawn();
    messenger.setMockMethodCallHandler(channel, (call) async => throw PlatformException(code: 'x'));
    await StartupTrace.reportFullyDrawn();
  });
}
