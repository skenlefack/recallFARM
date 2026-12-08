import 'dart:async';
import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';

import '../api/api_client.dart';
import '../db/local_db.dart';
import '../util/dates.dart';

/// Usage events (EF-ANA-01 ; route `POST /v1/analytics/events`, `AnalyticsDto` of apps/api/openapi.json, 202).
/// Hors ligne d'abord: [track] stores the event in kv (bounded buffer); [flush] sends the buffer in one request (the
/// app runs it after each successful sync). Off switch: [setEnabled] (false = nothing recorded, buffer erased,
/// nothing sent; local only, the server opt-out route is missing: docs/plan/requests.md). A 403 of the server
/// (account opted out) turns the switch off. Never personal data in [track] props (no names, numbers, identifiers of
/// farms or animals); the device is sent as a truncated SHA-256 (`device_id_hash`).
class AnalyticsService extends ChangeNotifier {
  AnalyticsService({required LocalDb db, required ApiClient api, String Function()? deviceId})
      : _db = db,
        _api = api,
        _deviceId = deviceId;

  final LocalDb _db;
  final ApiClient _api;
  final String Function()? _deviceId;

  /// Path of the route (under the `/v1` base URL).
  static const String path = '/analytics/events';

  /// Events kept while offline; the oldest are dropped beyond.
  static const int maxBuffered = 200;

  static const _kEnabled = 'analytics.enabled';
  static const _kBuffer = 'analytics.buffer';

  bool _enabled = true;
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

  /// Loads the switch.
  Future<void> load() async {
    _enabled = await _db.getKv(_kEnabled) != '0';
    _loaded = true;
    notifyListeners();
  }

  /// Usage measurement allowed on this phone (default true until the farmer turns it off).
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

  /// Records the event [name] (catalogue of the server) with [props] at the current UTC time; no-op when disabled.
  Future<void> track(String name, [Map<String, Object?> props = const {}]) async {
    if (!_loaded) await load();
    if (!_enabled) return;
    final event = {'name': name, 'ts': Dates.nowIso(), 'props': props};
    await _locked(() async {
      final events = await _read()..add(event);
      final overflow = events.length - maxBuffered;
      await _write(overflow > 0 ? events.sublist(overflow) : events);
    });
  }

  /// Sends the buffer (one request); keeps it on a network or server failure. Returns the number of events sent.
  Future<int> flush() async {
    if (!_loaded) await load();
    if (!_enabled) return 0;
    final batch = await _read();
    if (batch.isEmpty) return 0;
    final device = _deviceId?.call();
    try {
      await _api.post(path, {
        if (device != null && device.isNotEmpty)
          'device_id_hash': sha256.convert(utf8.encode(device)).toString().substring(0, 16),
        'events': batch,
      });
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
