import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';

import '../i18n/strings.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
import '../theme/typography.dart';
import '../widgets/common.dart' show PillButton;
import '../widgets/loader.dart';
import '../widgets/logo.dart';
import 'startup_trace.dart';

/// Size of the logo mark on the native splash (`android/app/src/main/res/drawable/splash_mark.xml`: 288 dp canvas,
/// mark drawn at 72 dp in its centre, used by `launch_background.xml` and by the Android 12+ splash). The loading
/// screen starts with the same mark, at the same size and place, on the same blue: no jump when Flutter takes over.
const double kSplashMarkSize = 72;

/// First widget of the app: shows the loading screen at once (first frame), runs [init] meanwhile, then fades to
/// [builder] (the app). An [init] failure shows a short message and "Réessayer"; nothing is waited for artificially.
class StartupGate<T> extends StatefulWidget {
  const StartupGate({super.key, required this.init, required this.builder, this.onReady});

  final Future<T> Function() init;
  final Widget Function(BuildContext context, T value) builder;

  /// Called after the first frame of the app (deferred work: first network sync).
  final void Function(T value)? onReady;

  static const Duration fade = Duration(milliseconds: 250);

  @override
  State<StartupGate<T>> createState() => _StartupGateState<T>();
}

class _StartupGateState<T> extends State<StartupGate<T>> {
  late T _value;
  bool _ready = false;
  bool _failed = false;
  int _attempt = 0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.waitUntilFirstFrameRasterized.then((_) => StartupTrace.mark('first_frame'));
    _run();
  }

  void _run() {
    final attempt = ++_attempt;
    widget.init().then((value) {
      if (!mounted || attempt != _attempt) return;
      setState(() {
        _value = value;
        _ready = true;
      });
      WidgetsBinding.instance.addPostFrameCallback((_) {
        StartupTrace.mark('ready');
        widget.onReady?.call(value);
      });
    }, onError: (Object error, StackTrace stack) {
      if (!mounted || attempt != _attempt) return;
      FlutterError.reportError(FlutterErrorDetails(
        exception: error,
        stack: stack,
        library: 'startup',
        context: ErrorDescription('while starting RecallFarm'),
      ));
      setState(() => _failed = true);
    });
  }

  void _retry() {
    setState(() => _failed = false);
    _run();
  }

  @override
  Widget build(BuildContext context) {
    final Widget child = _ready
        ? KeyedSubtree(key: const ValueKey('startup-app'), child: Builder(builder: (c) => widget.builder(c, _value)))
        : _StartupShell(key: const ValueKey('startup-shell'), failed: _failed, onRetry: _retry);
    return Directionality(
      textDirection: TextDirection.ltr,
      child: ColoredBox(
        color: RfColors.bg,
        child: AnimatedSwitcher(
          duration: StartupGate.fade,
          layoutBuilder: (current, previous) =>
              Stack(fit: StackFit.expand, children: [...previous, if (current != null) current]),
          child: child,
        ),
      ),
    );
  }
}

/// Loading and error screens, before the session (and its language) is known: the phone language is used.
class _StartupShell extends StatelessWidget {
  const _StartupShell({super.key, required this.failed, required this.onRetry});

  final bool failed;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final code = View.of(context).platformDispatcher.locale.languageCode;
    final lang = S.supported.contains(code) ? code : 'fr';
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: AppTheme.dark(),
      locale: Locale(lang),
      supportedLocales: const [Locale('fr'), Locale('en')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      color: RfColors.bg,
      builder: (context, _) => failed ? _StartupError(lang: lang, onRetry: onRetry) : StartupLoading(lang: lang),
    );
  }
}

/// The animated loading screen (logo that breathes, dot that orbits), same look as the native splash.
class StartupLoading extends StatelessWidget {
  const StartupLoading({super.key, required this.lang});

  final String lang;

  @override
  Widget build(BuildContext context) => ColoredBox(
        color: RfColors.bg,
        child: Center(child: RfLoader(size: kSplashMarkSize, semanticsLabel: S(lang).t('startup_loading'))),
      );
}

class _StartupError extends StatelessWidget {
  const _StartupError({required this.lang, required this.onRetry});

  final String lang;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final s = S(lang);
    final scaler = MediaQuery.textScalerOf(context).clamp(minScaleFactor: 1.0, maxScaleFactor: 1.3);
    return MediaQuery(
      data: MediaQuery.of(context).copyWith(textScaler: scaler),
      child: Scaffold(
        backgroundColor: RfColors.bg,
        body: SafeArea(
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(24),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const RfLogoMark(size: kSplashMarkSize, live: false),
                  const SizedBox(height: 24),
                  Semantics(
                    header: true,
                    child: Text(s.t('startup_error_title'),
                        textAlign: TextAlign.center, style: RfType.title(size: 20, color: RfColors.text)),
                  ),
                  const SizedBox(height: 8),
                  Text(s.t('startup_error_body'),
                      textAlign: TextAlign.center, style: RfType.body(color: RfColors.textMuted, height: 1.4)),
                  const SizedBox(height: 24),
                  PillButton(label: s.t('retry'), onPressed: onRetry),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
