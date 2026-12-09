import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../api/api_client.dart';
import '../db/local_db.dart';
import '../util/dates.dart';
import '../util/ids.dart';
import 'analytics_catalogue.dart';

/// Outcome of [UsageRecorder.flush].
enum FlushOutcome { sent, nothing, kept, optedOut }

/// Result of [UsageRecorder.flush]: its outcome and the number of events sent.
typedef FlushResult = ({FlushOutcome outcome, int sent});

/// Offline buffer of usage events (EF-ANA-01, docs/contracts/analytique-usage.openapi.json 0.1.0), ONE per database
/// ([UsageRecorder.of]): the sync engine (socle events), the sign-in client and `AnalyticsService` (screens, switch)
/// share it, so that buffer writes never race. The kv switch `analytics.enabled` is the truth, read at each event:
/// nothing is recorded while it is not '1' (OFF by default, Q-MOBFIN-05). Only the events and props of the closed
/// catalogue are recorded. No device identifier.
class UsageRecorder {
  UsageRecorder._(this._db);

  static final Expando<UsageRecorder> _byDb = Expando<UsageRecorder>('UsageRecorder');

  /// The recorder of [db] (created on first use).
  static UsageRecorder of(LocalDb db) => _byDb[db] ??= UsageRecorder._(db);

  final LocalDb _db;

  /// Path of the route (under the `/v1` base URL).
  static const String path = '/analytics/events';

  /// Events kept while offline (and `AnalyticsDto.events.maxItems`); the oldest are dropped beyond.
  static const int maxBuffered = 200;

  /// `details.rule` of a 403 meaning « this account opted out » (the only 403 that turns the switch off).
  static const String ruleOptedOut = 'ANALYTICS-OPT-OUT';

  static const kEnabledKey = LocalDb.kvAnalyticsEnabled;
  static const _kBuffer = 'analytics.buffer';

  /// Buffer mutations run one after the other (an event tracked during a flush is kept).
  Future<void> _serial = Future<void>.value();

  /// The flush in flight, shared by concurrent callers (one request at a time).
  Future<FlushResult>? _flushing;

  /// Events started without being awaited (lifecycle, end of a sync cycle): [idle] waits for them.
  final Set<Future<void>> _inFlight = {};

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

  /// Measurement turned on by the farmer on this phone.
  Future<bool> enabled() async => await _db.getKv(kEnabledKey) == '1';

  /// Records [event] with [props] at the current UTC time. False (nothing recorded) when the measurement is off or a
  /// prop is not allowed for this event (unknown key, value not a short allowed scalar).
  Future<bool> track(AnalyticsEvent event, [Map<String, Object?> props = const {}]) async {
    final refused = event.refusedProp(props);
    if (refused != null) {
      debugPrint('UsageRecorder: ${event.wireName} not recorded, prop refused: $refused');
      return false;
    }
    final record = {'id': Ids.newId(), 'name': event.wireName, 'ts': Dates.nowIso(), 'props': props};
    return _locked(() async {
      if (!await enabled()) return false; // read inside the lock: a switch-off before it is never overtaken
      final events = await _read()..add(record);
      final overflow = events.length - maxBuffered;
      await _write(overflow > 0 ? events.sublist(overflow) : events);
      return true;
    });
  }

  /// [track] without waiting (lifecycle callbacks, end of a sync cycle): a failure is logged, never thrown.
  void trackLater(AnalyticsEvent event, [Map<String, Object?> props = const {}]) => _later(track(event, props));

  /// [flush] without waiting.
  void flushLater(ApiClient api) => _later(flush(api));

  void _later(Future<Object?> f) {
    late final Future<void> done;
    done = f.then<void>((_) {}, onError: (Object e, StackTrace st) {
      debugPrint('UsageRecorder: $e\n$st');
    }).whenComplete(() => _inFlight.remove(done));
    _inFlight.add(done);
  }

  /// Completes when the events and flushes started without waiting are done (tests, before closing the database).
  Future<void> idle() async {
    while (_inFlight.isNotEmpty) {
      await Future.wait([..._inFlight]);
    }
    await _locked(() async {});
  }

  /// Number of events waiting to be sent.
  Future<int> buffered() async => (await _read()).length;

  /// Events waiting to be sent (name, ts, props), oldest first.
  Future<List<Map<String, dynamic>>> pending() async =>
      [for (final e in await _read()) {'name': e['name'], 'ts': e['ts'], 'props': e['props']}];

  /// Erases the buffer (measurement turned off).
  Future<void> clear() => _locked(() => _db.setKv(_kBuffer, null));

  /// Turns the switch off after the server's opt-out (no PATCH: the server already knows) and erases the buffer.
  Future<void> _optedOut() => _locked(() async {
        await _db.setKv(_kBuffer, null, notify: false);
        await _db.setKv(kEnabledKey, '0');
      });

  /// Buffered events (each with its local `id`); entries without id are ignored.
  Future<List<Map<String, dynamic>>> _read() async {
    final raw = await _db.getKv(_kBuffer);
    if (raw == null) return [];
    final Object? list;
    try {
      list = jsonDecode(raw);
    } on FormatException catch (e) {
      debugPrint('UsageRecorder: buffer unreadable, dropped: ${e.message}');
      return [];
    }
    return [
      if (list is List)
        for (final e in list)
          if (e is Map && e['id'] is String) Map<String, dynamic>.from(e),
    ];
  }

  Future<void> _write(List<Map<String, dynamic>> events) =>
      _db.setKv(_kBuffer, events.isEmpty ? null : jsonEncode(events), notify: false);

  /// Sends the buffer in one request (a second call while one runs gets the same result). Kept on any failure but the
  /// opt-out (revue m4 / A3: a 422 or a 5xx is never a reason to drop events; the buffer stays bounded).
  Future<FlushResult> flush(ApiClient api) => _flushing ??= _flush(api).whenComplete(() => _flushing = null);

  static const FlushResult _nothing = (outcome: FlushOutcome.nothing, sent: 0);

  Future<FlushResult> _flush(ApiClient api) async {
    // Taken in the lock: the events tracked after this call are not in the batch (kept for the next one).
    final batch = await _locked(() async => await enabled() ? await _read() : const <Map<String, dynamic>>[]);
    if (batch.isEmpty) return _nothing;
    try {
      await api.post(path, {
        'events': [
          for (final e in batch) {'name': e['name'], 'ts': e['ts'], 'props': e['props']},
        ],
      });
    } on ApiException catch (e) {
      if (e.status == 403 && e.rule == ruleOptedOut) {
        await _optedOut();
        return (outcome: FlushOutcome.optedOut, sent: 0);
      }
      debugPrint('UsageRecorder: batch kept (${e.status} ${e.code})');
      return (outcome: FlushOutcome.kept, sent: 0);
    }
    final sent = {for (final e in batch) e['id']};
    // Removed by identity: events tracked meanwhile, or the oldest dropped by an overflow, are handled right.
    await _locked(() async => _write([for (final e in await _read()) if (!sent.contains(e['id'])) e]));
    return (outcome: FlushOutcome.sent, sent: batch.length);
  }
}
