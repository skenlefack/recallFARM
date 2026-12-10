import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/startup/startup_gate.dart';
import 'package:recallfarm/core/widgets/loader.dart';
import 'package:recallfarm/core/widgets/logo.dart';

Widget _app(String v) => Directionality(textDirection: TextDirection.ltr, child: Text('APP $v'));

Finder get _loaderTransform => find.descendant(of: find.byType(RfLoader), matching: find.byType(Transform));

void main() {
  setUp(() {
    // A French phone: the loading screen speaks the phone language (the session language is not known yet).
    TestWidgetsFlutterBinding.ensureInitialized().platformDispatcher.localeTestValue = const Locale('fr', 'CM');
  });
  tearDown(() => TestWidgetsFlutterBinding.instance.platformDispatcher.clearLocaleTestValue());

  testWidgets('first frame: animated loader at the splash size and place, labelled for screen readers', (tester) async {
    final init = Completer<String>();
    final semantics = tester.ensureSemantics();
    await tester.pumpWidget(StartupGate<String>(init: () => init.future, builder: (_, v) => _app(v)));

    expect(find.byType(RfLoader), findsOneWidget);
    final logo = tester.widget<RfLogoMark>(find.byType(RfLogoMark));
    expect(logo.size, kSplashMarkSize);
    expect(logo.dotTurn, 0, reason: 'starts exactly like the native splash');
    expect(tester.getCenter(find.byType(RfLogoMark)), tester.getCenter(find.byType(StartupLoading)));
    expect(tester.getSize(find.byType(StartupLoading)), tester.view.physicalSize / tester.view.devicePixelRatio);
    expect(find.bySemanticsLabel('Chargement de RecallFarm'), findsOneWidget);

    // The dot orbits (0.35 s = a quarter turn) and the logo grows.
    await tester.pump(const Duration(milliseconds: 350));
    expect(tester.widget<RfLogoMark>(find.byType(RfLogoMark)).dotTurn, closeTo(0.25, 0.01));
    expect(tester.widget<Transform>(_loaderTransform).transform.getMaxScaleOnAxis(), greaterThan(1.0));
    expect(tester.hasRunningAnimations, isTrue);

    init.complete('ok');
    await tester.pumpAndSettle();
    semantics.dispose();
  });

  testWidgets('reduce motion: still logo, no running animation', (tester) async {
    tester.platformDispatcher.accessibilityFeaturesTestValue = const FakeAccessibilityFeatures(disableAnimations: true);
    addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
    final init = Completer<String>();
    await tester.pumpWidget(StartupGate<String>(init: () => init.future, builder: (_, v) => _app(v)));
    await tester.pump(const Duration(milliseconds: 700));

    expect(tester.widget<RfLogoMark>(find.byType(RfLogoMark)).dotTurn, 0);
    expect(tester.widget<Transform>(_loaderTransform).transform.getMaxScaleOnAxis(), 1.0);
    expect(tester.hasRunningAnimations, isFalse);
    init.complete('ok');
    await tester.pumpAndSettle();
  });

  testWidgets('init done: fades to the app, disposes the loader, then calls onReady once', (tester) async {
    final init = Completer<String>();
    final ready = <String>[];
    var appShownWhenReady = false;
    await tester.pumpWidget(StartupGate<String>(
      init: () => init.future,
      builder: (_, v) => _app(v),
      onReady: (v) {
        ready.add(v);
        appShownWhenReady = find.text('APP v1').evaluate().isNotEmpty;
      },
    ));
    await tester.pump(const Duration(milliseconds: 100));
    expect(ready, isEmpty);

    init.complete('v1');
    await tester.pump();
    expect(find.text('APP v1'), findsOneWidget);
    expect(ready, ['v1']);
    expect(appShownWhenReady, isTrue, reason: 'onReady (first sync) runs after the first frame of the app');

    await tester.pumpAndSettle(); // settles only because the loader (repeating animation) is gone
    expect(find.byType(RfLoader), findsNothing);
    expect(find.text('APP v1'), findsOneWidget);
    expect(ready, ['v1']);
  });

  testWidgets('fast init (< 300 ms): no artificial wait, a short fade only', (tester) async {
    await tester.pumpWidget(StartupGate<String>(init: () async => 'fast', builder: (_, v) => _app(v)));
    await tester.pump(); // init resolved
    expect(find.text('APP fast'), findsOneWidget);
    await tester.pump(StartupGate.fade);
    await tester.pump(StartupGate.fade);
    expect(find.byType(RfLoader), findsNothing);
    expect(StartupGate.fade, lessThan(const Duration(milliseconds: 300)));
  });

  testWidgets('init error: short message and retry, which starts init again', (tester) async {
    var calls = 0;
    Future<String> init() async {
      calls++;
      if (calls == 1) throw StateError('encrypted database: neither key opens it');
      return 'second';
    }

    await tester.pumpWidget(StartupGate<String>(init: init, builder: (_, v) => _app(v)));
    await tester.pump();
    expect(tester.takeException(), isA<StateError>(), reason: 'reported to FlutterError (crash reporting), library startup');
    await tester.pump(StartupGate.fade);
    expect(find.text('RecallFarm n\'a pas pu démarrer'), findsOneWidget);
    expect(find.textContaining('Vos données restent sur le téléphone'), findsOneWidget);
    expect(find.textContaining('neither key'), findsNothing, reason: 'no technical detail on screen');
    expect(tester.getSize(find.byType(InkWell).first).height, greaterThanOrEqualTo(44));

    await tester.tap(find.text('Réessayer'));
    await tester.pumpAndSettle();
    expect(calls, 2);
    expect(find.text('APP second'), findsOneWidget);
  });

  testWidgets('error screen fits 360x640 at 1.3x text', (tester) async {
    tester.view.physicalSize = const Size(360, 640);
    tester.view.devicePixelRatio = 1;
    tester.platformDispatcher.textScaleFactorTestValue = 1.3;
    addTearDown(tester.view.reset);
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    await tester.pumpWidget(
        StartupGate<String>(init: () async => throw StateError('x'), builder: (_, v) => _app(v)));
    await tester.pump();
    expect(tester.takeException(), isA<StateError>());
    await tester.pump(StartupGate.fade);
    expect(tester.takeException(), isNull, reason: 'no overflow at 360x640 and 1.3x');
    expect(find.text('Réessayer'), findsOneWidget);
  });
}
