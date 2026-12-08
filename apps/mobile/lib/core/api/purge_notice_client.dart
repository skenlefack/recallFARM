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

  /// Call when the notice of run [runId] (UUID v4, given with the notice) is actually displayed. Never throws for a
  /// network failure (queued instead).
  Future<void> markSeen(String runId) =>
      throw UnimplementedError('MS-ME-04 socle: implementation in the next commits ($_api $_db $_connectivity)');

  /// The notice of [runId] was already acknowledged (sent or queued) from this phone.
  Future<bool> wasSeen(String runId) =>
      throw UnimplementedError('MS-ME-04 socle: implementation in the next commits');
}
