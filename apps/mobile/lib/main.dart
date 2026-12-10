import 'dart:async';
import 'dart:ui' show PlatformDispatcher;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'app.dart';
import 'core/entitlements/read_only_events.dart';
import 'core/startup/bootstrap.dart';
import 'core/startup/startup_gate.dart';
import 'core/startup/startup_trace.dart';
import 'core/theme/typography.dart';

/// Cold start: the loading screen is the first frame, the socle is built meanwhile ([bootstrap]: keystore, encrypted
/// database, session, packs), then the app fades in; the first network sync starts once the app is shown.
void main() {
  StartupTrace.begin();
  WidgetsFlutterBinding.ensureInitialized();
  StartupTrace.mark('binding');
  // Task 5: a refused write no screen caught is announced (shell banner), never an unhandled error.
  installReadOnlyErrorHook(PlatformDispatcher.instance, ReadOnlyEvents.shared);
  RfType.registerFontLicenses();

  runApp(StartupGate<AppServices>(
    init: bootstrap,
    onReady: (services) {
      services.startBackgroundWork();
      unawaited(StartupTrace.reportFullyDrawn());
    },
    builder: (context, services) => ProviderScope(
      overrides: services.overrides,
      child: const RecallFarmApp(),
    ),
  ));
}
