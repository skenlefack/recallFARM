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

/// Counts the modal routes that are not pages (dialogs, bottom sheets, menus) open on the Navigator it observes: while
/// one is open the bar is inert and dimmed like the rest of the screen. Attach it to the root GoRouter `observers`.
class RfModalObserver extends NavigatorObserver {
  final ValueNotifier<int> open = ValueNotifier<int>(0);

  static bool _isModal(Route<dynamic> r) => r is ModalRoute && r is! PageRoute;

  int _count = 0;

  void _set(int delta) {
    _count = (_count + delta).clamp(0, 1 << 20);
    // Observers run while the Navigator updates: never notify in the middle of a build.
    if (SchedulerBinding.instance.schedulerPhase ==
        SchedulerPhase.persistentCallbacks) {
      SchedulerBinding.instance
          .addPostFrameCallback((_) => open.value = _count);
    } else {
      open.value = _count;
    }
  }

  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) {
    if (_isModal(route)) _set(1);
  }

  @override
  void didPop(Route<dynamic> route, Route<dynamic>? previousRoute) {
    if (_isModal(route)) _set(-1);
  }

  @override
  void didRemove(Route<dynamic> route, Route<dynamic>? previousRoute) {
    if (_isModal(route)) _set(-1);
  }
}

/// Wraps the app's Navigator (MaterialApp.router `builder`): the bar above, the screens below with the status bar
/// inset consumed by the bar. [navigatorKey] is the root navigator (sheets and dialogs open there).
class RfTopBarFrame extends StatefulWidget {
  const RfTopBarFrame({
    super.key,
    required this.router,
    required this.navigatorKey,
    required this.child,
    this.modalObserver,
  });

  final RfModalObserver? modalObserver;

  final GoRouter router;
  final GlobalKey<NavigatorState> navigatorKey;
  final Widget child;

  @override
  State<RfTopBarFrame> createState() => _RfTopBarFrameState();
}

final ValueNotifier<int> _noModal = ValueNotifier<int>(0);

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
      if (mounted && (!hidden && widget.router.canPop()) != canBack) {
        setState(() {});
      }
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
              child: ValueListenableBuilder<int>(
                valueListenable: widget.modalObserver?.open ?? _noModal,
                // Same structure with or without a modal: the bar (and its open menu) must never be re-created.
                builder: (context, modals, bar) => Stack(children: [
                  ExcludeSemantics(excluding: modals > 0, child: IgnorePointer(ignoring: modals > 0, child: bar)),
                  // Same scrim as the dialog barrier: the bar is covered, not reachable.
                  if (modals > 0) const Positioned.fill(child: AbsorbPointer(child: ColoredBox(color: Colors.black54))),
                ]),
                child: RfTopBar(
                  // maybePop: honours PopScope / canPop (exit confirmation of a form), like the system back button.
                  onBack: canBack
                      ? () => widget.navigatorKey.currentState?.maybePop()
                      : null,
                  onNavigate: (p) => widget.router.push(p),
                  navigatorContext: () => widget.navigatorKey.currentContext,
                ),
              ),
            ),
        ],
      ),
    );
  }
}
