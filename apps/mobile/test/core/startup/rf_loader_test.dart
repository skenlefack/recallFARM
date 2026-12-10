import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/widgets/loader.dart';
import 'package:recallfarm/core/widgets/logo.dart';

Widget _host(Widget child, {bool still = false}) => MediaQuery(
      data: MediaQueryData(disableAnimations: still),
      child: Directionality(textDirection: TextDirection.ltr, child: Center(child: child)),
    );

void main() {
  testWidgets('one turn of the dot in 1.4 s, one breath (1 -> 1.15 -> 1) in 2.8 s', (tester) async {
    await tester.pumpWidget(_host(const RfLoader(size: 40)));
    double turn() => tester.widget<RfLogoMark>(find.byType(RfLogoMark)).dotTurn;
    double scale() => tester.widget<Transform>(find.byType(Transform)).transform.getMaxScaleOnAxis();

    expect(turn(), 0);
    expect(scale(), 1.0);
    await tester.pump(const Duration(milliseconds: 700));
    expect(turn(), closeTo(0.5, 0.01));
    await tester.pump(const Duration(milliseconds: 700)); // 1.4 s: half a breath, top of the growth
    expect(turn(), anyOf(closeTo(0, 0.01), closeTo(1, 0.01)));
    expect(scale(), closeTo(1.15, 0.001));
    await tester.pump(const Duration(milliseconds: 1400)); // 2.8 s: back to rest
    expect(scale(), closeTo(1.0, 0.001));
  });

  testWidgets('decorative without label, labelled when asked', (tester) async {
    final semantics = tester.ensureSemantics();
    await tester.pumpWidget(_host(const RfLoader()));
    expect(find.bySemanticsLabel(RegExp('.')), findsNothing);
    await tester.pumpWidget(_host(const RfLoader(semanticsLabel: 'Chargement')));
    expect(find.bySemanticsLabel('Chargement'), findsOneWidget);
    semantics.dispose();
  });

  testWidgets('reduce motion switched on while it runs: stops at rest; switched off: runs again', (tester) async {
    await tester.pumpWidget(_host(const RfLoader()));
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pumpWidget(_host(const RfLoader(), still: true));
    expect(tester.widget<RfLogoMark>(find.byType(RfLogoMark)).dotTurn, 0);
    expect(tester.hasRunningAnimations, isFalse);
    await tester.pumpWidget(_host(const RfLoader()));
    expect(tester.hasRunningAnimations, isTrue);
  });

  testWidgets('the controller is released with the widget', (tester) async {
    await tester.pumpWidget(_host(const RfLoader()));
    await tester.pumpWidget(_host(const SizedBox()));
    expect(tester.hasRunningAnimations, isFalse);
  });

  testWidgets('the static logo is unchanged by the orbit parameter (dot in place at turn 0)', (tester) async {
    await tester.pumpWidget(_host(const RfLogoMark(size: 60)));
    expect(tester.widget<RfLogoMark>(find.byType(RfLogoMark)).dotTurn, 0);
  });

  test('the orbit keeps the dot on the outer ring', () {
    final r = (RfLogoMark.dot - RfLogoMark.centre).distance;
    expect(r, closeTo(12.7, 0.01));
    // Dot radius 2, outer ring r = 13.5 stroked 1.5: the dot overlaps the ring all along its orbit.
    expect(r + 2, greaterThan(13.5 - 0.75));
    expect(r - 2, lessThan(13.5 + 0.75));
  });
}
