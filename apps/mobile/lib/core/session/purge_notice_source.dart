import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../db/local_db.dart';

/// Purge notice of the account (`PurgeNoticeView` of docs/contracts/inscription-essai.openapi.json 0.5.0, D-11 point 10,
/// purge-decouverte `notice.app_message`). [runId] goes back as is in `POST /v1/me/purge-notice/seen`
/// (`PurgeNoticeClient.markSeen`); [deleteNotBefore] is a country date (YYYY-MM-DD) BEFORE which the account will not
/// be deleted: the text says « pas avant le {date} », never a certain date.
@immutable
class PurgeNoticeView {
  const PurgeNoticeView({required this.runId, required this.deleteNotBefore});

  final String runId;
  final String deleteNotBefore;

  static final RegExp _runId = RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
  static final RegExp _date = RegExp(r'^(\d{4})-(\d{2})-(\d{2})$');

  /// The view, or null when [json] is null or does not match the contract (run_id not a lower-case UUID v4, date not a
  /// real YYYY-MM-DD day, field missing): a notice that cannot be acknowledged nor dated is never shown.
  static PurgeNoticeView? fromJson(Object? json) {
    if (json is! Map) return null;
    final run = json['run_id'];
    final date = json['delete_not_before'];
    if (run is! String || !_runId.hasMatch(run)) return null;
    if (date is! String || !_isDay(date)) return null;
    return PurgeNoticeView(runId: run, deleteNotBefore: date);
  }

  static bool _isDay(String s) {
    final m = _date.firstMatch(s);
    if (m == null) return false;
    final y = int.parse(m[1]!), mo = int.parse(m[2]!), d = int.parse(m[3]!);
    final t = DateTime.utc(y, mo, d);
    return t.year == y && t.month == mo && t.day == d;
  }

  Map<String, String> toJson() => {'run_id': runId, 'delete_not_before': deleteNotBefore};

  @override
  bool operator ==(Object other) =>
      other is PurgeNoticeView && other.runId == runId && other.deleteNotBefore == deleteNotBefore;

  @override
  int get hashCode => Object.hash(runId, deleteNotBefore);

  @override
  String toString() => 'PurgeNoticeView($runId, $deleteNotBefore)';
}

/// Source of the purge notice (MS-09, Q-MOBFIN-E01, `x-purge-notice-source.mobile` of inscription-essai 0.5.0): the last
/// `purge_notice` of `GET /v1/me` kept in kv, so that the notice is shown offline at each opening during the notice
/// period, and erased as soon as `/me` answers null (trial started, run over, account excluded). Written by the sync
/// engine at every `/me` it applies; read by `purgeNoticeProvider`. The kv is wiped on sign-out (the next person on a
/// shared phone never sees it).
class PurgeNoticeSource {
  PurgeNoticeSource(this._db);

  final LocalDb _db;

  /// kv key of the last notice read (JSON of [PurgeNoticeView]).
  static const String kvKey = 'purge_notice.current';

  /// Field of the `GET /v1/me` answer.
  static const String meField = 'purge_notice';

  /// Last notice read, or null (none, or an unreadable kv value).
  Future<PurgeNoticeView?> read() async {
    final raw = await _db.getKv(kvKey);
    if (raw == null) return null;
    try {
      return PurgeNoticeView.fromJson(jsonDecode(raw));
    } on FormatException catch (e) {
      debugPrint('PurgeNoticeSource: stored notice unreadable, ignored: ${e.message}');
      return null;
    }
  }

  /// Applies a `GET /v1/me` answer. Field absent (server before 0.5.0): nothing changes. Null: erased. A value that does
  /// not match the contract is erased too (logged): an older notice must not stay on screen when the server says
  /// something else. The same value is not written again (no needless rebuild of the screens).
  Future<void> applyMe(Map<String, dynamic> me) async {
    if (!me.containsKey(meField)) return;
    final raw = me[meField];
    final view = PurgeNoticeView.fromJson(raw);
    if (raw != null && view == null) debugPrint('PurgeNoticeSource: purge_notice does not match the contract, erased');
    final value = view == null ? null : jsonEncode(view.toJson());
    if (await _db.getKv(kvKey) == value) return;
    await _db.setKv(kvKey, value);
  }
}
