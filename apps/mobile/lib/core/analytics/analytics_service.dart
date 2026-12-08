import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../api/api_client.dart';
import '../db/local_db.dart';
import '../util/dates.dart';
import '../util/ids.dart';
import 'analytics_catalogue.dart';

/// Usage events (EF-ANA-01 ; route `POST /v1/analytics/events`, `AnalyticsDto` of apps/api/openapi.json, 202).
/// OFF BY DEFAULT (Q-MOBFIN-05, tranchee par securite-conformite : donnees liees au compte, loi 2024/017, aucune case
/// pre-cochee) : nothing is recorded nor sent until the farmer turns it on ([setEnabled]). The choice belongs to one
/// person: a sign-out erases it with the buffer (back to « off »), the service re-reads it at once. Hors ligne d'abord: [track] stores the event in kv (bounded buffer); [flush]
/// sends the buffer in one request (the app runs it after each successful sync), one flush at a time. Turning it off
/// erases the buffer (local switch; the server opt-out route is missing: docs/plan/requests.md). Only the events and
/// props of the closed catalogue ([AnalyticsEvent]) are recorded, so nothing refused by the server's catalogue is ever
/// sent. No device identifier is sent: the server already ties the events to the account of the token, a device id
/// would add linkable data that EF-ANA-01 does not need.
class AnalyticsService extends ChangeNotifier {
  AnalyticsService({required LocalDb db, required ApiClient api})
      : _db = db,
        _api = api {
    // A sign-out wipes the kv: the choice in memory must follow (the next person starts « off »).
    _kvSub = db.changes.where((t) => t == 'kv').listen((_) => unawaited(_reload()));
  }

  StreamSubscription<String>? _kvSub;

  /// Bumped by every explicit choice: a re-read started before it never overrides it.
  int _choice = 0;

  Future<void> _reload() async {
    if (!_loaded) return;
    final choice = _choice;
    final on = await _db.getKv(kEnabledKey) == '1';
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

  /// Path of the route (under the `/v1` base URL).
  static const String path = '/analytics/events';

  /// Events kept while offline; the oldest are dropped beyond.
  static const int maxBuffered = 200;

  /// kv key of the farmer's choice (kept on sign-out).
  static const kEnabledKey = LocalDb.kvAnalyticsEnabled;
  static const _kBuffer = 'analytics.buffer';

  /// `details.rule` of a 403 meaning « this account opted out » (the only 403 that turns the switch off).
  static const String ruleOptedOut = 'ANALYTICS-OPT-OUT';

  bool _enabled = false;
  bool _loaded = false;

  /// Buffer mutations run one after the other (track during a flush keeps its event).
  Future<void> _serial = Future<void>.value();

  /// The flush in flight, shared by concurrent callers (one request at a time).
  Future<int>? _flushing;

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
    _enabled = await _db.getKv(kEnabledKey) == '1';
    _loaded = true;
    notifyListeners();
  }

  /// Usage measurement allowed on this phone (false until the farmer turns it on).
  bool get enabled => _enabled;

  /// Turns the measurement on or off (off erases the buffer).
  Future<void> setEnabled(bool value) async {
    _choice++;
    _enabled = value;
    _loaded = true;
    await _db.setKv(kEnabledKey, value ? '1' : '0');
    if (!value) await _locked(() => _db.setKv(_kBuffer, null));
    notifyListeners();
  }

  /// Number of events waiting to be sent.
  Future<int> buffered() async => (await _read()).length;

  /// Buffered events (each with its local `id`); entries without id (never released) are ignored.
  Future<List<Map<String, dynamic>>> _read() async {
    final raw = await _db.getKv(_kBuffer);
    if (raw == null) return [];
    final list = jsonDecode(raw);
    return [
      if (list is List)
        for (final e in list)
          if (e is Map && e['id'] is String) Map<String, dynamic>.from(e),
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
    final record = {'id': Ids.newId(), 'name': event.wireName, 'ts': Dates.nowIso(), 'props': props};
    await _locked(() async {
      final events = await _read()..add(record);
      final overflow = events.length - maxBuffered;
      await _write(overflow > 0 ? events.sublist(overflow) : events);
    });
    return true;
  }

  /// Sends the buffer (one request; a second call while one runs gets the same result). Keeps it on any failure (the
  /// buffer stays bounded). Returns the number of events sent.
  Future<int> flush() => _flushing ??= _flush().whenComplete(() => _flushing = null);

  Future<int> _flush() async {
    if (!_loaded) await load();
    if (!_enabled) return 0;
    final batch = await _read();
    if (batch.isEmpty) return 0;
    try {
      await _api.post(path, {
        'events': [
          for (final e in batch) {'name': e['name'], 'ts': e['ts'], 'props': e['props']},
        ],
      });
    } on ApiException catch (e) {
      if (e.status == 403 && e.rule == ruleOptedOut) {
        // The account opted out on the server: respected here too.
        await setEnabled(false);
      } else {
        debugPrint('AnalyticsService: batch kept (${e.status} ${e.code})');
      }
      return 0;
    }
    final sent = {for (final e in batch) e['id']};
    // Removed by identity: events tracked meanwhile, or the oldest dropped by an overflow, are handled right.
    await _locked(() async => _write([for (final e in await _read()) if (!sent.contains(e['id'])) e]));
    return batch.length;
  }
}
