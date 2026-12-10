import 'dart:math' as math;

import 'package:flutter/material.dart';

import 'logo.dart';

/// RecallFarm loading indicator: the logo breathes (scale 1 -> 1.15 -> 1) while its live dot orbits the rings.
///
/// One controller drives both: one breath = two turns of the dot (1.4 s per turn). At rest the logo is exactly
/// [RfLogoMark] (scale 1, dot in place), so the first frame matches the native splash. "Reduce motion"
/// ([MediaQuery.disableAnimations]) shows the still logo. The controller lives only as long as the widget.
class RfLoader extends StatefulWidget {
  const RfLoader({super.key, this.size = 30, this.semanticsLabel});

  final double size;

  /// Read by screen readers (e.g. "Chargement de RecallFarm"); null: the indicator is decorative.
  final String? semanticsLabel;

  static const Duration turn = Duration(milliseconds: 1400);
  static const double breathScale = 0.15;

  @override
  State<RfLoader> createState() => _RfLoaderState();
}

class _RfLoaderState extends State<RfLoader> with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(vsync: this, duration: RfLoader.turn * 2);

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final still = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    if (still) {
      _controller
        ..stop()
        ..value = 0;
    } else if (!_controller.isAnimating) {
      _controller.repeat();
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final indicator = AnimatedBuilder(
      animation: _controller,
      builder: (context, _) {
        final t = _controller.value;
        // Smooth breath starting at rest: 1 at t=0, 1.15 at t=0.5, back to 1.
        final scale = 1 + RfLoader.breathScale * (1 - math.cos(2 * math.pi * t)) / 2;
        return Transform.scale(
          scale: scale,
          child: RfLogoMark(size: widget.size, dotTurn: (2 * t) % 1),
        );
      },
    );
    final label = widget.semanticsLabel;
    if (label == null) return ExcludeSemantics(child: indicator);
    return Semantics(label: label, container: true, child: indicator);
  }
}
