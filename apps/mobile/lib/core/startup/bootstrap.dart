import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:intl/date_symbol_data_local.dart';

import '../api/api_client.dart';
import '../api/token_store.dart';
import '../data/providers.dart';
import '../db/local_db.dart';
import '../entitlements/entitlements.dart';
import '../entitlements/read_only_events.dart';
import '../notifications/notification_service.dart';
import '../params/params_repository.dart';
import '../session/session.dart';
import '../sync/connectivity_service.dart';
import '../sync/sync_engine.dart';
import 'secure_snapshot.dart';
import 'startup_trace.dart';

/// The services of the socle, built once at startup and handed to the provider scope.
class AppServices {
  AppServices({
    required this.db,
    required this.tokens,
    required this.api,
    required this.notifications,
    required this.params,
    required this.session,
    required this.connectivity,
    required this.entitlements,
    required this.sync,
  });

  final LocalDb db;
  final TokenStore tokens;
  final ApiClient api;
  final NotificationService notifications;
  final ParamsRepository params;
  final AppSession session;
  final ConnectivityService connectivity;
  final EntitlementsService entitlements;
  final SyncEngine sync;

  List<Override> get overrides => [
        localDbProvider.overrideWithValue(db),
        tokenStoreProvider.overrideWithValue(tokens),
        apiClientProvider.overrideWithValue(api),
        notificationServiceProvider.overrideWithValue(notifications),
        paramsRepositoryProvider.overrideWithValue(params),
        sessionProvider.overrideWith((ref) => session),
        connectivityProvider.overrideWith((ref) => connectivity),
        entitlementsProvider.overrideWith((ref) => entitlements),
        syncEngineProvider.overrideWith((ref) => sync),
      ];

  /// Work left for after the first screen of the app (offline first: the display never waits for the network).
  void startBackgroundWork() => sync.startDeferred();
}

/// Builds the socle with the shortest critical path (ENF cold start < 3 s), every step timed by [StartupTrace]:
/// - one keystore round trip for all secrets ([readSecureSnapshot]);
/// - what does not need the database (date symbols, notifications plugin, connectivity) runs while it opens;
/// - session, entitlements and bundled packs load together once the database is open;
/// - no network: the first sync is started by [AppServices.startBackgroundWork] once the app is shown.
/// The database stays encrypted (SQLCipher, key in the keystore) and packs keep their signature checks: only the order
/// and the number of round trips change. On failure, what was started is released before the error is rethrown, so
/// that a retry starts from scratch.
///
/// [openDb] replaces the SQLCipher database in host tests (same schema through FFI); never set in the app.
Future<AppServices> bootstrap({
  FlutterSecureStorage storage = kSecureStorage,
  @visibleForTesting Future<LocalDb> Function(Map<String, String>? secrets)? openDb,
  @visibleForTesting ConnectivityService? connectivityService,
}) async {
  LocalDb.trace = StartupTrace.step;
  final notifications = NotificationService();
  final connectivity = connectivityService ?? ConnectivityService();
  LocalDb? db;
  // Work started before the database opens: always awaited before anything is released (see catch).
  final started = <Future<void>>[];
  try {
    final secrets = StartupTrace.step('secure_snapshot', () => readSecureSnapshot(storage));
    final dates = StartupTrace.step('date_formatting', () async {
      await initializeDateFormatting('fr');
      await initializeDateFormatting('en');
    });
    final notificationsReady = StartupTrace.step('notifications_init', notifications.init);
    final connectivityReady = StartupTrace.step('connectivity_start', connectivity.start);
    started.addAll([dates, notificationsReady, connectivityReady]);

    final snapshot = await secrets;
    final database = await StartupTrace.step(
        'db_open', () => openDb != null ? openDb(snapshot) : LocalDb.open(storage: storage, secrets: snapshot));
    db = database;
    final tokens = TokenStore(storage);
    if (snapshot != null) tokens.preload(snapshot);
    final session = AppSession(database, tokens);
    final entitlements = EntitlementsService(database);
    final api = ApiClient(
      tokens: tokens,
      readOnlyEvents: ReadOnlyEvents.shared, // the instance of the shell and of readOnlyEventsProvider
      onServerTime: (t) => unawaited(entitlements.recordServerTime(t)),
      onSessionExpired: () => debugPrint('session expired: OTP needed at next online action'),
    );
    final params = ParamsRepository(database, api);
    await Future.wait([
      StartupTrace.step('session_load', session.load),
      StartupTrace.step('entitlements_load', entitlements.load),
      StartupTrace.step('packs_bundled', () => params.ensureBundled()),
      dates,
      notificationsReady,
      connectivityReady,
    ]);
    api.language = session.language;
    session.addListener(() => api.language = session.language);

    final sync = SyncEngine(
      db: database,
      api: api,
      session: session,
      connectivity: connectivity,
      params: params,
      entitlements: entitlements,
    );
    sync.onAlertPulled = (alert) {
      if (alert['severity'] == 'critique' && alert['status'] == 'ouverte') {
        unawaited(notifications.showCriticalAlert(
          alert['id'].toString(),
          (alert['title'] ?? 'Alerte critique').toString(),
          (alert['message'] ?? alert['rule'] ?? '').toString(),
        ));
      }
    };
    await StartupTrace.step('sync_start', () => sync.start(syncNow: false));

    return AppServices(
      db: database,
      tokens: tokens,
      api: api,
      notifications: notifications,
      params: params,
      session: session,
      connectivity: connectivity,
      entitlements: entitlements,
      sync: sync,
    );
  } catch (_) {
    // Let what was started finish first (their own errors are secondary to the one rethrown): connectivity would
    // otherwise subscribe after its release, and a date-symbol failure would surface as an unhandled async error.
    await Future.wait(started.map((f) => f.catchError((Object _) {})));
    connectivity.dispose();
    await db?.close();
    rethrow;
  }
}
