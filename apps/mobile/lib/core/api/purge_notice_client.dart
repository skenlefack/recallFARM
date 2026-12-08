import 'package:flutter/foundation.dart';

import '../db/local_db.dart';
import '../sync/connectivity_service.dart';
import 'api_client.dart';

/// Acknowledgement that the purge notice was SHOWN on screen (lot P1.4 ME-04, D-11 point 10 ; contract
/// `PurgeNotice_seen`, `POST /v1/me/purge-notice/seen { run_id }`, 204 for any valid body, allowed in read-only).
/// Once per purge run ([runId]): a second call for the same run sends nothing. Offline (or no answer): queued and
/// replayed by the sync engine with `X-RF-Replay: 1` (MS-06); the server timestamps the reception.
class PurgeNoticeClient {
  PurgeNoticeClient({required ApiClient api, required LocalDb db, required ConnectivityService connectivity})
      : _api = api,
        _db = db,
        _connectivity = connectivity;

  final ApiClient _api;
  final LocalDb _db;
  final ConnectivityService _connectivity;

  /// Path of the route (under the `/v1` base URL).
  static const String path = '/me/purge-notice/seen';

  /// `PurgeNoticeSeenDto.run_id`: UUID v4, lower case.
  static final RegExp runIdPattern = RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');

  static String _key(String runId) => 'purge_notice.seen.$runId';

  /// Call when the notice of run [runId] (UUID v4, given with the notice) is actually displayed. Never throws for a
  /// network failure (queued instead). A run id that is not a UUID v4 is ignored (the server would answer 422).
  Future<void> markSeen(String runId) async {
    final id = runId.trim().toLowerCase();
    if (!runIdPattern.hasMatch(id)) {
      debugPrint('PurgeNoticeClient: run_id ignored, not a UUID v4');
      return;
    }
    if (await wasSeen(id)) return;
    if (_connectivity.online) {
      try {
        await _api.post(path, {'run_id': id});
        await _db.setKv(_key(id), 'sent');
        return;
      } on ApiException catch (e) {
        if (e.status == 422) {
          // Body refused for good (contract: run_id absent or not a UUID): resending would never succeed.
          debugPrint('PurgeNoticeClient: acknowledgement refused (422), not queued: ${e.code}');
          await _db.setKv(_key(id), 'refused');
          return;
        }
        // No answer, server busy or failing, rate limit, session lost: replayed later from the queue.
      }
    }
    await _db.setKvAndQueueAction(_key(id), 'queued', 'POST', path, {'run_id': id});
  }

  /// The notice of [runId] was already acknowledged (sent or queued) from this phone.
  Future<bool> wasSeen(String runId) async => await _db.getKv(_key(runId.trim().toLowerCase())) != null;
}
