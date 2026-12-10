import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../theme/tokens.dart';

/// RecallFarm mark: concentric rings (vaccination cycle) and a live dot. Single definition,
/// same geometry as `LogoMark` of the website (apps/web/src/components/Logo.tsx, viewBox 30x30).
class RfLogoMark extends StatelessWidget {
  const RfLogoMark({super.key, this.size = 30, this.live = true});

  final double size;
  final bool live;

  @override
  Widget build(BuildContext context) => ExcludeSemantics(
        child: SizedBox(width: size, height: size, child: CustomPaint(painter: _LogoPainter(live))),
      );
}

class _LogoPainter extends CustomPainter {
  _LogoPainter(this.live);

  final bool live;

  @override
  void paint(Canvas canvas, Size size) {
    final k = size.width / 30;
    canvas.scale(k);
    const c = Offset(15, 15);
    final stroke = Paint()
      ..color = RfColors.lime
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.5
      ..isAntiAlias = true;
    canvas.drawCircle(c, 13.5, stroke);
    // Dashed ring r=7.5: dash 3, gap 3 (user units), starting at 3 o'clock like SVG.
    const r = 7.5;
    const dash = 3 / r;
    final rect = Rect.fromCircle(center: c, radius: r);
    for (var a = 0.0; a < 2 * math.pi - 1e-6; a += 2 * dash) {
      canvas.drawArc(rect, a, dash, false, stroke);
    }
    canvas.drawCircle(c, 2.6, Paint()..color = RfColors.lime);
    if (live) canvas.drawCircle(const Offset(26.2, 9), 2, Paint()..color = RfColors.cyan);
  }

  @override
  bool shouldRepaint(_LogoPainter old) => old.live != live;
}
