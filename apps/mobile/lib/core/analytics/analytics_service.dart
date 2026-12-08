import 'package:flutter/foundation.dart';

import '../api/api_client.dart';
import '../db/local_db.dart';

/// Usage events (EF-ANA-01 ; route `POST /v1/analytics/events`, `AnalyticsDto` of apps/api/openapi.json, 202).
/// Hors ligne d'abord: [track] stores the event in kv (bounded buffer); [flush] sends the buffer when online
/// (called by the sync cycle owner). Off switch: [setEnabled] (false = nothing recorded, buffer erased, nothing sent;
/// local only, the server opt-out route is missing: docs/plan/requests.md). A 403 of the server (account opted out)
/// turns the switch off. Never personal data in [track] props (identifiers of farms or animals excluded by callers).
class AnalyticsService extends ChangeNotifier {
  AnalyticsService({required LocalDb db, required ApiClient api})
      : _db = db,
        _api = api;

  final LocalDb _db;
  final ApiClient _api;

  /// Path of the route (under the `/v1` base URL).
  static const String path = '/analytics/events';

  /// Events kept while offline; the oldest are dropped beyond.
  static const int maxBuffered = 200;

  /// Loads the switch and the buffer.
  Future<void> load() => _todo();

  /// Usage measurement allowed on this phone (default true until the farmer turns it off).
  bool get enabled => throw UnimplementedError('EF-ANA-01: implementation in the next commits');

  /// Turns the measurement on or off (off erases the buffer).
  Future<void> setEnabled(bool value) => _todo();

  /// Records the event [name] (catalogue of the server) with [props] at the current UTC time; no-op when disabled.
  Future<void> track(String name, [Map<String, Object?> props = const {}]) => _todo();

  /// Sends the buffer (one request); keeps it on a network failure. Returns the number of events accepted.
  Future<int> flush() => _todo();

  Future<T> _todo<T>() => throw UnimplementedError('EF-ANA-01: implementation in the next commits ($_db $_api)');
}
