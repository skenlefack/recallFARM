// Shared helpers for screen tests that navigate (GoRouter) and show snack bars.
import 'dart:async' show unawaited;

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:recallfarm/core/theme/app_theme.dart';
import 'package:recallfarm/core/theme/typography.dart';

import '../widgets/harness.dart';
import 'dart:convert';

/// Pumps [screen] pushed over a stub home so `pop` works; every other route
/// renders `STUB <location>`. Returns the router to assert the location.
Future<GoRouter> pumpRouted(
  WidgetTester t,
  Widget screen,
  Rig rig, {
  Size size = const Size(400, 1400),
  double textScale = 1.0,
  bool settle = true,
  List<Override> extraOverrides = const [],
  Locale locale = const Locale('fr'),
}) async {
  RfType.useBundledFonts = false;
  t.view.physicalSize = size;
  t.view.devicePixelRatio = 1.0;
  addTearDown(t.view.reset);
  Widget stub(GoRouterState s) => Scaffold(body: Center(child: Text('STUB ${s.uri}')));
  final router = GoRouter(
    initialLocation: '/',
    routes: [
      GoRoute(path: '/', builder: (c, s) => stub(s)),
      GoRoute(path: '/screen', builder: (c, s) => screen),
      GoRoute(path: '/:a', builder: (c, s) => stub(s)),
      GoRoute(path: '/:a/:b', builder: (c, s) => stub(s)),
      GoRoute(path: '/:a/:b/:c', builder: (c, s) => stub(s)),
      GoRoute(path: '/:a/:b/:c/:d', builder: (c, s) => stub(s)),
    ],
  );
  addTearDown(router.dispose);
  await t.pumpWidget(
    ProviderScope(
      overrides: [...rig.overrides, ...extraOverrides],
      child: MaterialApp.router(
        routerConfig: router,
        theme: AppTheme.dark(),
        locale: locale,
        supportedLocales: const [Locale('fr'), Locale('en')],
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        builder: (context, c) => MediaQuery(
          data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(textScale)),
          child: c!,
        ),
      ),
    ),
  );
  await t.pump();
  unawaited(router.push('/screen'));
  await t.pump();
  await t.pump(const Duration(milliseconds: 300));
  if (settle) await t.pumpAndSettle();
  return router;
}

String location(GoRouter r) => r.routerDelegate.currentConfiguration.last.matchedLocation;

/// Charge utile « signee » de test : base64url(json {event_date, t}) + '.sig' (la signature n'est pas verifiee par le mobile).
String signedPayload(String eventDate, [String tag = 'x']) =>
    '${base64Url.encode(utf8.encode(jsonEncode({'event_date': eventDate, 't': tag}))).replaceAll('=', '')}.sig';
