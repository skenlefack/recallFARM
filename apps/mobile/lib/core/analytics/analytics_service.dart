import 'dart:async';

import 'package:flutter/foundation.dart';

import '../api/api_client.dart';
import '../db/local_db.dart';
import 'analytics_catalogue.dart';
import 'usage_recorder.dart';

/// Usage events for the screens and the « Mesure d'usage » switch (EF-ANA-01 ; docs/contracts/analytique-usage.openapi.json
/// 0.1.0, `POST /v1/analytics/events`, 202). OFF BY DEFAULT (Q-MOBFIN-05, tranchee par securite-conformite : donnees
/// liees au compte, loi 2024/017, aucune case pre-cochee): nothing is recorded nor sent until the farmer turns it on
/// ([setEnabled]). The choice belongs to one person: a sign-out erases it with the buffer (back to « off »), the service
/// re-reads it at once. Each explicit choice is also told to the server (MS-08): `PATCH /v1/me {analytics_opt_out}`
/// queued in the same transaction as the switch, replayed in order by the sync engine (offline first). Hors ligne
/// d'abord: [track] stores the event in the shared buffer ([UsageRecorder.of]); the sync engine sends it after each
/// successful cycle, [flush] sends it now. Only the events and props of the closed catalogue ([AnalyticsEvent]) are
/// recorded. No device identifier is sent: the server ties the events to the account of the token.
class AnalyticsService extends ChangeNotifier {
  AnalyticsService({required LocalDb db, required ApiClient api})
      : _db = db,
        _api = api,
        _recorder = UsageRecorder.of(db) {
    // A sign-out wipes the kv, a server opt-out turns the switch off: the choice in memory must follow.
    _kvSub = db.changes.where((t) => t == 'kv').listen((_) => unawaited(_reload()));
  }

  StreamSubscription<String>? _kvSub;

  /// Bumped by every explicit choice: a re-read started before it never overrides it.
  int _choice = 0;

  Future<void> _reload() async {
    if (!_loaded) return;
    final choice = _choice;
    final on = await _recorder.enabled();
    if (choice == _choice && on != _enabled) {
      _enabled = on;
      notifyListeners();
    }
  }

  @override
  void dispose() {
    _kvSub?.cancel();
    super.dispose();
  }

  final LocalDb _db;
  final ApiClient _api;
  final UsageRecorder _recorder;

  /// Path of the route (under the `/v1` base URL).
  static const String path = UsageRecorder.path;

  /// Path of the opt-out (`PATCH /v1/me`, `PatchMeAnalyticsDto`).
  static const String optOutPath = '/me';

  /// Events kept while offline; the oldest are dropped beyond.
  static const int maxBuffered = UsageRecorder.maxBuffered;

  /// kv key of the farmer's choice (erased on sign-out).
  static const kEnabledKey = LocalDb.kvAnalyticsEnabled;

  /// `details.rule` of a 403 meaning « this account opted out » (the only 403 that turns the switch off).
  static const String ruleOptedOut = UsageRecorder.ruleOptedOut;

  bool _enabled = false;
  bool _loaded = false;

  /// Loads the switch: on only after an explicit choice of the farmer.
  Future<void> load() async {
    _enabled = await _recorder.enabled();
    _loaded = true;
    notifyListeners();
  }

  /// Usage measurement allowed on this phone (false until the farmer turns it on).
  bool get enabled => _enabled;

  /// Turns the measurement on or off (off erases the buffer). The choice is told to the server
  /// (`PATCH /v1/me {analytics_opt_out: !value}`), queued with the switch in one transaction: replayed in order by the
  /// next sync, so that the last choice wins even when made offline.
  Future<void> setEnabled(bool value) async {
    _choice++;
    _enabled = value;
    _loaded = true;
    await _db.setKvAndQueueAction(kEnabledKey, value ? '1' : '0', 'PATCH', optOutPath, {'analytics_opt_out': !value});
    if (!value) await _recorder.clear();
    notifyListeners();
  }

  /// Number of events waiting to be sent.
  Future<int> buffered() => _recorder.buffered();

  /// Records [event] with [props] at the current UTC time. Returns false (nothing recorded) when the measurement is off
  /// or a prop is not allowed for this event by the catalogue (unknown key, value not a short allowed scalar).
  Future<bool> track(AnalyticsEvent event, [Map<String, Object?> props = const {}]) async {
    if (!_loaded) await load();
    if (!_enabled) return false;
    return _recorder.track(event, props);
  }

  /// Sends the buffer now (one request; a second call while one runs gets the same result). Kept on any failure but
  /// the server's opt-out (403 ANALYTICS-OPT-OUT: switch off, buffer erased). Returns the number of events sent.
  Future<int> flush() async {
    if (!_loaded) await load();
    if (!_enabled) return 0;
    final r = await _recorder.flush(_api);
    if (r.outcome == FlushOutcome.optedOut && _enabled) {
      _choice++;
      _enabled = false;
      notifyListeners();
    }
    return r.sent;
  }
}
