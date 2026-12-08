import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../api/api_client.dart';
import '../db/local_db.dart';
import '../util/dates.dart';
import 'analytics_catalogue.dart';

/// Usage events (EF-ANA-01 ; route `POST /v1/analytics/events`, `AnalyticsDto` of apps/api/openapi.json, 202).
/// OFF BY DEFAULT (Q-MOBFIN-05, tranchee par securite-conformite : donnees liees au compte, loi 2024/017, aucune case
/// pre-cochee) : nothing is recorded nor sent until the farmer turns it on ([setEnabled]). Hors ligne d'abord: [track]
/// stores the event in kv (bounded buffer); [flush] sends the buffer in one request (the app runs it after each
/// successful sync). Turning it off erases the buffer (local switch; the server opt-out route is missing:
/// docs/plan/requests.md). A 403 of the server (account opted out) turns the switch off. Only the events and props of
/// the closed catalogue ([AnalyticsEvent]) are recorded. No device identifier is sent: the server already ties the
/// events to the account of the token, a device id would add linkable data that EF-ANA-01 does not need.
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

  static const _kEnabled = 'analytics.enabled';
  static const _kBuffer = 'analytics.buffer';

  bool _enabled = false;
  bool _loaded = false;

  /// Buffer mutations run one after the other (track during a flush keeps its event).
  Future<void> _serial = Future<void>.value();

  Future<T> _locked<T>(Future<T> Function() f) {
    final c = Completer<T>();
    _serial = _serial.then((_) async {
      try {
        c.complete(await f());
      } catch (e, st) {
        c.completeError(e, st);
      }
    });
    return c.future;
  }

  /// Loads the switch: on only after an explicit choice of the farmer.
  Future<void> load() async {
    _enabled = await _db.getKv(_kEnabled) == '1';
    _loaded = true;
    notifyListeners();
  }

  /// Usage measurement allowed on this phone (false until the farmer turns it on).
  bool get enabled => _enabled;

  /// Turns the measurement on or off (off erases the buffer).
  Future<void> setEnabled(bool value) async {
    _enabled = value;
    await _db.setKv(_kEnabled, value ? '1' : '0');
    if (!value) await _locked(() => _db.setKv(_kBuffer, null));
    notifyListeners();
  }

  /// Number of events waiting to be sent.
  Future<int> buffered() async => (await _read()).length;

  Future<List<Map<String, dynamic>>> _read() async {
    final raw = await _db.getKv(_kBuffer);
    if (raw == null) return [];
    final list = jsonDecode(raw);
    return [
      if (list is List)
        for (final e in list)
          if (e is Map) Map<String, dynamic>.from(e),
    ];
  }

  Future<void> _write(List<Map<String, dynamic>> events) =>
      _db.setKv(_kBuffer, events.isEmpty ? null : jsonEncode(events), notify: false);

  /// Records [event] with [props] at the current UTC time. Returns false (nothing recorded) when the measurement is off
  /// or a prop is not allowed for this event by the catalogue (unknown key, value not a short allowed scalar).
  Future<bool> track(AnalyticsEvent event, [Map<String, Object?> props = const {}]) async {
    if (!_loaded) await load();
    if (!_enabled) return false;
    final refused = event.refusedProp(props);
    if (refused != null) {
      debugPrint('AnalyticsService: ${event.wireName} not recorded, prop refused: $refused');
      return false;
    }
    final record = {'name': event.wireName, 'ts': Dates.nowIso(), 'props': props};
    await _locked(() async {
      final events = await _read()..add(record);
      final overflow = events.length - maxBuffered;
      await _write(overflow > 0 ? events.sublist(overflow) : events);
    });
    return true;
  }

  /// Sends the buffer (one request); keeps it on a network or server failure. Returns the number of events sent.
  Future<int> flush() async {
    if (!_loaded) await load();
    if (!_enabled) return 0;
    final batch = await _read();
    if (batch.isEmpty) return 0;
    try {
      await _api.post(path, {'events': batch});
    } on ApiException catch (e) {
      if (e.status == 403) {
        // The account opted out on the server: respected here too.
        await setEnabled(false);
      } else if (e.status == 422) {
        // Names outside the closed catalogue of the server: resending would never pass.
        debugPrint('AnalyticsService: batch refused (422), dropped: ${e.message}');
        await _drop(batch.length);
      }
      return 0;
    }
    await _drop(batch.length);
    return batch.length;
  }

  /// Removes the first [n] events (those just sent); events tracked meanwhile are kept.
  Future<void> _drop(int n) => _locked(() async {
        final events = await _read();
        await _write(events.length <= n ? [] : events.sublist(n));
      });
}
