import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:go_router/go_router.dart';

import '../../core/version/version_gate.dart' show updateRequiredPath;
import '../../core/widgets/top_bar_scope.dart';
import 'top_bar.dart';

/// Routes without the global bar: onboarding (own header with the logo), the no-farm empty state, the update screen
/// and the full-screen critical alert (D-16 « En-tête global »).
bool topBarHiddenFor(String location) =>
    location == '/' ||
    location.startsWith('/onboarding') ||
    location == '/no-farm' ||
    location == updateRequiredPath ||
    RegExp(r'^/alerts/[^/]+/critical$').hasMatch(location);

/// Wraps the app's Navigator (MaterialApp.router `builder`): the bar above, the screens below with the status bar
/// inset consumed by the bar. [navigatorKey] is the root navigator (sheets and dialogs open there).
class RfTopBarFrame extends StatefulWidget {
  const RfTopBarFrame(
      {super.key,
      required this.router,
      required this.navigatorKey,
      required this.child});

  final GoRouter router;
  final GlobalKey<NavigatorState> navigatorKey;
  final Widget child;

  @override
  State<RfTopBarFrame> createState() => _RfTopBarFrameState();
}

class _RfTopBarFrameState extends State<RfTopBarFrame> {
  @override
  void initState() {
    super.initState();
    widget.router.routerDelegate.addListener(_onRoute);
  }

  @override
  void didUpdateWidget(RfTopBarFrame old) {
    super.didUpdateWidget(old);
    if (old.router != widget.router) {
      old.router.routerDelegate.removeListener(_onRoute);
      widget.router.routerDelegate.addListener(_onRoute);
    }
  }

  @override
  void dispose() {
    widget.router.routerDelegate.removeListener(_onRoute);
    super.dispose();
  }

  /// The delegate also notifies while the Navigator below builds: never mark dirty in the middle of a build.
  void _onRoute() {
    if (!mounted) return;
    if (SchedulerBinding.instance.schedulerPhase ==
        SchedulerPhase.persistentCallbacks) {
      SchedulerBinding.instance.addPostFrameCallback((_) {
        if (mounted) setState(() {});
      });
    } else {
      setState(() {});
    }
  }

  String _location() {
    final cfg = widget.router.routerDelegate.currentConfiguration;
    return cfg.isEmpty ? '/' : cfg.last.matchedLocation;
  }

  @override
  Widget build(BuildContext context) {
    final hidden = topBarHiddenFor(_location());
    final mq = MediaQuery.of(context);
    final canBack = !hidden && widget.router.canPop();
    // canPop reads the Navigator, which is rebuilt below this widget: re-check once the frame is done.
    SchedulerBinding.instance.addPostFrameCallback((_) {
      if (mounted && (!hidden && widget.router.canPop()) != canBack) setState(() {});
    });
    // Stack, bar LAST: a modal route blocks the semantics of what was painted before it (BlockSemantics), so a bar
    // placed before the Navigator in a Column would vanish for TalkBack.
    // The structure is the same with or without the bar: the Navigator must never be re-created when it comes or goes.
    final barHeight = hidden ? 0.0 : mq.padding.top + kTopBarHeight;
    return RfTopBarScope(
      hasBack: canBack,
      child: Stack(
        children: [
          Positioned.fill(
            top: barHeight,
            child: MediaQuery(
              data: hidden
                  ? mq
                  : mq.copyWith(
                      padding: mq.padding.copyWith(top: 0),
                      viewPadding: mq.viewPadding.copyWith(top: 0)),
              child: widget.child,
            ),
          ),
          if (!hidden)
            Positioned(
              top: 0,
              left: 0,
              right: 0,
              child: RfTopBar(
                onBack: canBack ? () => widget.router.pop() : null,
                onNavigate: (p) => widget.router.push(p),
                navigatorContext: () => widget.navigatorKey.currentContext,
              ),
            ),
        ],
      ),
    );
  }
}
