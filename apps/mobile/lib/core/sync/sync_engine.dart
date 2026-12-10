import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/widgets.dart';

import '../analytics/analytics_catalogue.dart';
import '../analytics/usage_recorder.dart';
import '../api/api_client.dart';
import '../config/app_config.dart';
import '../db/local_db.dart';
import '../data/models.dart' show Farm;
import '../entitlements/entitlements.dart';
import '../entitlements/write_gate.dart' show WriteGate, decideWrite;
import '../i18n/strings.dart';
import '../params/params_repository.dart';
import '../session/purge_notice_source.dart';
import '../session/session.dart';
import '../version/version_gate.dart';
import 'connectivity_service.dart';
import 'held_entries.dart';

/// `busy`: the server answered « retry later » (409 SYNC-BUSY / 503) for 10 min
/// in a row. Not an error: entries are kept and sent as soon as it answers.
/// `upgradeRequired`: the server refuses this app version (426, MS-05); nothing
/// is sent but a probe until the app is updated, the queue is kept as is.
enum SyncPhase { idle, syncing, error, offline, busy, upgradeRequired }

/// The active farm was no longer shared with this user and was purged (EF-CON-02, D3): its name, and the farm
/// the session switched to (null: no farm left on this phone).
class FarmRevocation {
  const FarmRevocation({required this.seq, required this.farmName, this.switchedTo, this.switchedToName});
  final int seq;
  final String farmName;
  final String? switchedTo;
  final String? switchedToName;
}

/// Delta sync (dossier 04 §4, 05 §20):
/// 1. push the outbox in batches of 200, parents first, idempotent by (id, client_rev);
/// 2. replay queued REST actions (confirm, snooze, ack…);
/// 3. pull changes since the last `server_version`;
/// 4. refresh the parameter manifest and entitlements.
/// Triggered on connectivity regain, every 15 min in the foreground, and manually.
class SyncEngine extends ChangeNotifier with WidgetsBindingObserver {
  SyncEngine({
    required this.db,
    required this.api,
    required this.session,
    required this.connectivity,
    required this.params,
    required this.entitlements,
    DateTime Function()? clock,
    Random? random,
    VersionGate? versionGate,
  })  : _clock = clock ?? DateTime.now,
        _random = random ?? Random(),
        versionGate = versionGate ?? VersionGate.shared;

  /// « Update the app » state (MS-05), shared with the API client and the router.
  final VersionGate versionGate;

  final DateTime Function() _clock;
  final Random _random;

  final LocalDb db;
  final ApiClient api;
  final AppSession session;
  final ConnectivityService connectivity;
  final ParamsRepository params;
  final EntitlementsService entitlements;

  /// Called after each successful sync (e.g. reschedule notifications).
  VoidCallback? onSynced;

  /// Background tasks run (not awaited) after each successful cycle, e.g. sending the usage events (EF-ANA-01); a
  /// failure is logged and never fails the sync.
  final List<Future<void> Function()> afterSyncTasks = [];

  /// Called for every pulled alert row (critical alert notification).
  void Function(Map<String, dynamic> alert)? onAlertPulled;

  /// Last purge of the ACTIVE farm (revoked share), for the app to tell the user; null if none yet.
  FarmRevocation? lastRevocation;

  SyncPhase phase = SyncPhase.idle;
  DateTime? lastSyncAt;
  String? lastError;
  int pending = 0;

  /// Entries held because their farm or the account is read-only (MS-03, MS-06): kept, not sent, not counted in
  /// [pending]; released by [rightsChanged].
  int held = 0;

  /// Everything typed on this phone and not accepted by the server yet: [pending] + [held]. The sign-out warning and
  /// the update screen count this (revue B1), never [pending] alone.
  int get unsent => pending + held;
  int conflictsMerged = 0;

  Timer? _timer;
  Timer? _retry;
  int _failures = 0;
  bool _running = false;
  int _batchSize = AppConfig.pushBatchSize;
  int _pullLimit = AppConfig.pullLimit;

  /// Current push batch size (adapts to the network, see [nextPushBatchSize]).
  int get pushBatchSize => _batchSize;
  bool _disposed = false;
  bool _wasOnline = true;
  StreamSubscription<String>? _dbSub;

  static const _kCursor = 'sync.server_version';
  static const _kLastSync = 'sync.last_at';
  static const _kLastMe = 'sync.last_me_at';
  static const _kLastManifest = 'sync.last_manifest_at';

  /// `/me` applied by this engine (this opening of the app). The first successful cycle of an opening always reads it,
  /// whatever the 6 h window: `purge_notice` (MS-09) and the rights must be current at each opening
  /// (`x-purge-notice-source.query` of inscription-essai 0.5.0 counts one `GET /v1/me` per opening).
  bool _meReadThisOpening = false;

  /// Usage events of the socle (MS-08, EF-ANA-01): `app_opened`, `app_backgrounded`, `sync_completed`, sent after each
  /// successful cycle. Recorded only when the farmer turned the measurement on (off by default).
  UsageRecorder get usage => UsageRecorder.of(db);

  /// The app went to the background since it was opened: the next `resumed` is an opening (not a notification shade).
  bool _backgrounded = false;

  /// Changes accepted by the server (applied or merged) and pulled, in the current cycle (`sync_completed`).
  int _cyclePushed = 0;
  int _cyclePulled = 0;

  /// Loads the sync state and starts listening. [syncNow] false: the first network cycle is left to [startDeferred]
  /// (called once the first screen of the app is shown, so that no network work competes with the cold start); until
  /// then a return to the foreground, a network coming back or the periodic timer start no sync.
  Future<void> start({bool syncNow = true}) async {
    _deferred = !syncNow;
    await versionGate.load(db); // before the first sync and the first frame of the app
    final last = await db.getKv(_kLastSync);
    if (last != null) lastSyncAt = DateTime.tryParse(last);
    pending = await db.pendingCount();
    held = await db.heldCount();
    await db.deleteKvPrefix(_kObsoleteFailurePrefix);
    _wasOnline = connectivity.online;
    connectivity.addListener(_onConnectivity);
    WidgetsBinding.instance.addObserver(this);
    _dbSub = db.changes.where((t) => t == 'outbox').listen((_) => _refreshPending());
    usage.trackLater(AnalyticsEvent.appOpened, {'cold': true});
    _startTimer();
    if (syncNow) unawaited(sync());
  }

  /// True between `start(syncNow: false)` and [startDeferred].
  bool get deferred => _deferred;
  bool _deferred = false;

  /// Ends the startup deferral and runs the first cycle.
  void startDeferred() {
    if (_disposed) return;
    _deferred = false;
    unawaited(sync());
  }

  @override
  void dispose() {
    _disposed = true;
    _timer?.cancel();
    _retry?.cancel();
    _dbSub?.cancel();
    connectivity.removeListener(_onConnectivity);
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  void _startTimer() {
    _timer?.cancel();
    _timer = Timer.periodic(AppConfig.syncPeriod, (_) {
      if (!_deferred) unawaited(sync());
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      if (_backgrounded) {
        _backgrounded = false;
        usage.trackLater(AnalyticsEvent.appOpened, {'cold': false});
      }
      _startTimer();
      if (!_deferred) unawaited(sync());
    } else if (state == AppLifecycleState.paused) {
      _timer?.cancel();
      if (!_backgrounded) {
        _backgrounded = true;
        usage.trackLater(AnalyticsEvent.appBackgrounded);
      }
    }
  }

  void _onConnectivity() {
    final now = connectivity.osOnline;
    if (now && !_wasOnline && !_deferred) unawaited(sync());
    if (!now) {
      // MS-05: the update is still needed offline (shown by the pill and the banner).
      phase = versionGate.required ? SyncPhase.upgradeRequired : SyncPhase.offline;
      _notify();
    }
    _wasOnline = now;
  }

  Future<void> _refreshPending() async {
    final c = await db.pendingCount();
    final h = await db.heldCount();
    if (c != pending || h != held) {
      pending = c;
      held = h;
      _notify();
    }
  }

  /// A sync still in flight when the engine is disposed (app closed, account
  /// switched) must neither notify nor schedule a retry.
  void _notify() {
    if (!_disposed) notifyListeners();
  }

  void _scheduleRetry() {
    if (_disposed) return;
    _failures++;
    final seconds = min(15 * 60, 30 * pow(2, _failures - 1).toInt());
    _retryIn(Duration(seconds: seconds));
  }

  void _retryIn(Duration delay) {
    if (_disposed) return;
    scheduledRetry = delay;
    _retry?.cancel();
    _retry = Timer(delay, () {
      _notBefore = null; // the wait is over (a timer never fires before its delay)
      unawaited(sync());
    });
  }

  /// Delay of the next automatic retry (null: none scheduled yet).
  @visibleForTesting
  Duration? scheduledRetry;

  /// Consecutive « retry later » answers (409 SYNC-BUSY / 503) and since when.
  int _busyRetries = 0;
  DateTime? _busySince;
  DateTime? _lastBusyAt;

  /// Two busy answers further apart than this are not the same streak (the
  /// longest wait is 15 min): a busy answer, 6 h offline, a busy answer = 1 + 1.
  static const Duration busyStreakGap = Duration(minutes: 20);

  /// The server answered « retry later » for [busyAlertAfter] in a row.
  bool get serverBusy => phase == SyncPhase.busy;

  /// Server failures (5xx other than 503) of a queued action, in kv: `{n, first}`. Never an attempt nor a rejection
  /// (revue A5); past [stuckAfterFailures] failures AND [stuckAfter] since the first, the action is « stuck »: still in
  /// the queue and tried at every cycle, but it no longer fails the cycle (revue C2: no endless error phase, the sync
  /// time moves on, the after-sync tasks run) and is listed by [stuckActions]. 429, 503 and 409 SYNC-BUSY have no
  /// threshold (« retry later »).
  static const int stuckAfterFailures = 8;
  static const Duration stuckAfter = Duration(hours: 24);
  static const String _kFailurePrefix = 'outbox.server_failures.';
  static String _failureKey(int seq) => '$_kFailurePrefix$seq';

  /// Obsolete keys of earlier versions (first 5xx of an action), removed at start.
  static const String _kObsoleteFailurePrefix = 'outbox.first_failure.';

  /// Queued actions the server keeps failing (5xx past the threshold), oldest first: still queued, shown to the farmer.
  int stuck = 0;

  /// The stuck actions (see [stuckAfterFailures]).
  Future<List<OutboxEntry>> stuckActions() async {
    final out = <OutboxEntry>[];
    final now = _clock();
    for (final a in await db.pendingActions()) {
      if (_isStuck(await _serverFailures(a.seq), now)) out.add(a);
    }
    return out;
  }

  Future<({int n, DateTime? first})> _serverFailures(int seq) async {
    final raw = await db.getKv(_failureKey(seq));
    if (raw == null) return (n: 0, first: null);
    final j = jsonDecode(raw);
    if (j is! Map) return (n: 0, first: null);
    final n = j['n'];
    return (n: n is int ? n : 0, first: DateTime.tryParse(j['first']?.toString() ?? ''));
  }

  static bool _isStuck(({int n, DateTime? first}) f, DateTime now) =>
      f.n >= stuckAfterFailures && f.first != null && now.difference(f.first!) >= stuckAfter;

  /// Records one more server failure of action [seq]; returns whether it is now stuck.
  Future<bool> _recordFailure(int seq) async {
    final now = _clock();
    final f = await _serverFailures(seq);
    final next = (n: f.n + 1, first: f.first ?? now);
    await db.setKv(_failureKey(seq), jsonEncode({'n': next.n, 'first': next.first.toUtc().toIso8601String()}));
    return _isStuck(next, now);
  }

  /// Resource of a queued call (`/reminders/r1/confirm` -> `/reminders/r1`): the
  /// calls of one resource keep their order, so a deferred call defers the next
  /// calls of the same resource within the cycle.
  @visibleForTesting
  static String actionResource(String path) {
    final parts = path.split('/').where((p) => p.isNotEmpty).toList();
    return '/${parts.take(2).join('/')}';
  }

  void _endBusyStreak() {
    _busyRetries = 0;
    _busySince = null;
    _lastBusyAt = null;
  }

  /// No sync request before this time (Retry-After), whatever triggers the sync
  /// (timer, network back, app resumed, pull-to-refresh).
  DateTime? _notBefore;

  /// After this long of consecutive « server busy » answers the farmer is told.
  static const Duration busyAlertAfter = Duration(minutes: 10);

  /// Wait before resending after 409 SYNC-BUSY / 503 (review v11 M1): the
  /// larger of the server's Retry-After (5 s without one) and a back-off that
  /// doubles from 5 s with each consecutive answer, plus 0-20 % jitter so that
  /// devices do not all come back at once, at most 15 min. The 15-min cap wins
  /// over a longer Retry-After (a phone must not stay silent for hours on a
  /// wrong header); the server answers 409 again if it is still busy.
  static Duration retryLaterDelay(Duration? retryAfter, {int attempt = 1, double jitter = 0}) {
    const cap = Duration(minutes: 15);
    final backoffS = 5 * pow(2, (attempt - 1).clamp(0, 20)).toInt();
    var base = Duration(seconds: backoffS);
    final asked = retryAfter ?? const Duration(seconds: 5);
    if (asked > base) base = asked;
    final total = base + Duration(milliseconds: (base.inMilliseconds * 0.2 * jitter.clamp(0, 1)).round());
    return total > cap ? cap : total;
  }

  /// Runs a full sync cycle. Safe to call concurrently (single flight).
  Future<bool> sync({bool manual = false}) async {
    if (_running || _disposed) return false;
    final notBefore = _notBefore;
    if (notBefore != null && _clock().isBefore(notBefore)) return false; // Retry-After not over yet
    final run = _run(manual: manual);
    _inFlight = run;
    return run;
  }

  Future<bool>? _inFlight;

  /// Completes when no sync is running (call before closing the database:
  /// app shutdown, sign-out, tests).
  Future<void> idle() async {
    final f = _inFlight;
    if (f != null) await f;
  }

  Future<bool> _run({required bool manual}) async {
    if (!session.isAuthenticated) {
      await _refreshPending();
      return false;
    }
    if (!connectivity.osOnline) {
      phase = versionGate.required ? SyncPhase.upgradeRequired : SyncPhase.offline;
      _notify();
      return false;
    }
    _running = true;
    phase = SyncPhase.syncing;
    _notify();
    final watch = Stopwatch()..start();
    _cyclePushed = 0;
    _cyclePulled = 0;
    // MS-05: the gate was already closed when this cycle began (cleared below once
    // the probe is accepted). Only a gate closed DURING the cycle hides another error.
    var gateClosedBefore = versionGate.required;
    try {
      if (versionGate.required) {
        // MS-05: one small request to learn whether the server accepts this version
        // again (minimum lowered); a 426 ends the cycle below, the queue untouched.
        final me = await api.get('/me');
        await versionGate.clear();
        gateClosedBefore = false;
        await _applyMe(me, DateTime.now()); // the probe answer is the profile: not fetched again this cycle
      }
      // No manifest stored for the farm (update of an existing install): pulled before anything else (ENGINES.md §4.6).
      if (await params.lastManifest(session.farmId) == null) await _pullManifestFirst();
      // MS-05: a 426 answered to the manifest (swallowed there) already closed the gate: no push body in 2G.
      if (versionGate.required) throw _versionRefused();
      await _releaseHeldIfWritable();
      await _push();
      final deferred = await _replayActions();
      await _pull();
      await _refreshParamsAndEntitlements(force: manual);
      // an action kept for later: the cycle ends as « retry later » / failure,
      // after the pull (the queue never starves the pull)
      if (deferred != null) throw deferred;
      lastSyncAt = DateTime.now();
      await db.setKv(_kLastSync, lastSyncAt!.toUtc().toIso8601String());
      lastError = null;
      phase = SyncPhase.idle;
      _failures = 0;
      _endBusyStreak();
      _notBefore = null;
      _retry?.cancel();
      connectivity.reportSuccess();
      onSynced?.call();
      _reportCycle(watch, manual: manual);
      for (final task in [...afterSyncTasks]) {
        unawaited(task().catchError((Object e, StackTrace st) => debugPrint('SyncEngine: after-sync task failed: $e $st')));
      }
      return true;
    } on ApiException catch (e) {
      // MS-05: a 426 seen by the client on a concurrent call closed the gate during
      // this cycle: the error that reached the engine (e.g. a 500 of the push) ends
      // it as « update the app ». A non-426 failure of the probe itself (500, 403
      // suspended account) is a real error: shown and retried (the pill still says
      // « update needed », it follows the gate).
      final closedDuringCycle = !gateClosedBefore && versionGate.required;
      if (e.isUpgradeRequired || (closedDuringCycle && !e.isNetwork && !e.isRetryLater)) {
        // MS-05: not a failure of the data. No back-off retry: the periodic timer,
        // the network coming back and the app resuming send the probe.
        _endBusyStreak();
        if (e.isUpgradeRequired) await versionGate.requireFromDetails(e.details);
        lastError = null;
        phase = SyncPhase.upgradeRequired;
        _failures = 0;
        _retry?.cancel();
        scheduledRetry = null;
        return false;
      }
      if (e.isRetryLater) {
        // 409 SYNC-BUSY / 503 (push, actions, pull or /me): not a failure and not
        // a verdict on the changes. The whole cycle is run again later; the same
        // batch is resent (what was applied is replayed identically).
        final now = _clock();
        final last = _lastBusyAt;
        if (last != null && now.difference(last) > busyStreakGap) _endBusyStreak();
        _busyRetries++;
        _busySince ??= now;
        _lastBusyAt = now;
        final delay = retryLaterDelay(e.retryAfter, attempt: _busyRetries, jitter: _random.nextDouble());
        _notBefore = now.add(delay);
        // Shown from i18n keys at display time (sync_phase_busy, pastille, bandeau).
        lastError = null;
        phase = now.difference(_busySince!) >= busyAlertAfter ? SyncPhase.busy : SyncPhase.idle;
        _retryIn(delay);
        return false;
      }
      _endBusyStreak(); // any other outcome ends the « busy » streak
      lastError = e.isNetwork ? null : '${e.code}: ${e.message}';
      phase = e.isNetwork ? SyncPhase.offline : SyncPhase.error;
      if (e.isNetwork) connectivity.reportFailure();
      _scheduleRetry();
      return false;
    } catch (e) {
      _endBusyStreak();
      lastError = e.toString();
      phase = SyncPhase.error;
      _scheduleRetry();
      return false;
    } finally {
      _running = false;
      if (!_disposed) {
        pending = await db.pendingCount();
        held = await db.heldCount();
        _notify();
      }
    }
  }

  static ApiException _versionRefused() => ApiException(
      code: 'BUSINESS_RULE', message: 'app version refused', status: 426, details: const {'rule': VersionGate.rule});

  /// The rights changed (trial started, payment confirmed, new token): held entries go back to the queue and a sync
  /// is started (MS-03, MS-06). Safe to call offline (the entries wait for the network).
  Future<void> rightsChanged() async {
    final n = await db.releaseHeld();
    if (n > 0) await db.setKv(_kHeldRights, null);
    await _refreshPending();
    await idle(); // a cycle already running would skip the released entries: run a new one after it
    await sync(manual: true);
  }

  /// Signature of the rights when entries were last held: the next cycles release nothing while it is unchanged
  /// (no resend loop when the local token is stale and the server keeps holding).
  static const _kHeldRights = 'sync.held_rights';

  /// What the held entries depend on (status, read-only, signed grants of the account and of the farms), without the
  /// evaluation instant: a token refreshed with the same rights gives the same signature.
  @visibleForTesting
  static String rightsSignature(EntitlementState s) {
    final r = s.rights;
    return jsonEncode({
      'status': s.status,
      'read_only': s.readOnly,
      'reason': s.readOnlyReason,
      'plan': s.plan,
      'token': s.token.name,
      'legacy': s.legacy,
      'enforced': s.enforced,
      if (r != null) 'grants': r.grants,
      if (r != null) 'account': r.account,
      if (r != null) 'farms': [for (final f in r.farms) [f.farmId, f.grants]],
    });
  }

  /// Holds a queued entry (MS-03, MS-06) and records the rights it was held under.
  Future<void> _hold(int seq, Object? error) async {
    final details = error is Map ? error['details'] : null;
    final reason = details is Map ? details['reason']?.toString() : null;
    await db.markHeld(seq, reason);
    await db.setKv(_kHeldRights, rightsSignature(entitlements.state));
  }

  /// Puts back in the queue the held entries whose farm (or the account, for an action) can be written again, once the
  /// rights differ from those they were held under. The server stays the authority: a wrong local guess only costs
  /// one more `held` answer, never a loss.
  Future<void> _releaseHeldIfWritable() async {
    final entries = await db.heldEntries();
    if (entries.isEmpty) return;
    final state = entitlements.state;
    final sig = rightsSignature(state);
    if (await db.getKv(_kHeldRights) == sig) return;
    final release = <int>[];
    for (final e in entries) {
      final h = HeldEntry.fromOutbox(e);
      var owned = true;
      if (h.farmId != null) {
        final row = await db.get('farms', h.farmId!);
        if (row != null) owned = WriteGate.owns(Farm(row), session.userId);
      }
      if (decideWrite(state, farmId: h.farmId, owned: owned).allowed) release.add(e.seq);
    }
    await db.releaseHeld(seqs: release);
    // Remaining entries stay held under these rights: not evaluated again until they change.
    await db.setKv(_kHeldRights, sig);
  }

  // ------------------------------------------------------------------ push

  Future<void> _push() async {
    while (true) {
      final all = await db.pendingChanges();
      if (all.isEmpty) return;
      final chunk = all.take(_batchSize).toList();
      final byId = {for (final e in chunk) e.entityId: e};
      final body = {
        'device_id': session.deviceId,
        'changes': [
          for (final e in chunk)
            {
              'entity': e.entity,
              'op': e.op,
              'id': e.entityId,
              'client_rev': e.clientRev,
              'data': pushData(e.payload),
            }
        ],
      };
      final Map<String, dynamic> res;
      try {
        res = await api.post('/sync/push', body);
        _batchSize = nextPushBatchSize(_batchSize, timedOut: false);
      } on ApiException catch (e) {
        // Too slow or too big: smaller batches. Plain offline: keep the size.
        if (shouldShrinkBatch(e)) _batchSize = nextPushBatchSize(_batchSize, timedOut: true);
        rethrow;
      }
      final handled = <String>{};

      final acks = <PushAck>[];
      for (final a in ApiClient.asList(res['applied'])) {
        final id = a['id']?.toString();
        final entry = byId[id];
        if (id == null || entry == null) continue;
        handled.add(id);
        acks.add(PushAck(entry.entity, id, entry.clientRev, (a['sync_version'] as num?)?.toInt() ?? 0,
            serverData: serverFieldsOf(a, entry.payload)));
      }
      await db.markPushedAll(acks); // one transaction per batch of 200
      _cyclePushed += acks.length;
      if (acks.isNotEmpty) _endBusyStreak(); // the server answers again: progress
      for (final c in ApiClient.asList(res['conflicts'])) {
        final id = c['id']?.toString();
        final entry = byId[id];
        if (id == null || entry == null) continue;
        handled.add(id);
        conflictsMerged++;
        _cyclePushed++;
        final merged = c['merged_data'] is Map
            ? Map<String, dynamic>.from(c['merged_data'] as Map)
            : (c['server_data'] is Map ? Map<String, dynamic>.from(c['server_data'] as Map) : null);
        // The merged row is not pulled back (its receipt excludes it): local form now.
        if (merged != null) normaliseMoney(merged, fallbackCurrency: currencyOf(entry.payload));
        final version = (merged?['sync_version'] as num?)?.toInt() ?? 0;
        final mergedId = merged?['id']?.toString();
        if (merged != null && mergedId != null && mergedId != id) {
          // e.g. daily_logs (subject, date) merged into an existing server row
          await db.removeLocalRow(entry.entity, id);
          await db.applyRemote(entry.entity, merged, syncVersion: version);
        } else {
          await db.markPushed(entry.entity, id, entry.clientRev, version, serverData: merged);
        }
      }
      Map<String, dynamic>? versionRefused;
      for (final r in ApiClient.asList(res['rejected'])) {
        final id = r['id']?.toString();
        final entry = byId[id];
        if (id == null || entry == null) continue;
        handled.add(id);
        final error = r['error'];
        final details = error is Map ? error['details'] : null;
        if (details is Map && details['rule'] == VersionGate.rule) {
          // MS-05: this version is refused, not the change: kept as is, never counted.
          versionRefused = Map<String, dynamic>.from(details);
          continue;
        }
        if (details is Map && details['rule'] == 'DELETED') {
          // Deleted by the owner (409 DELETED): the local copy goes, the change is shown as refused for good.
          await db.markDeletedOnServer(entry.seq, entry.entity, id, S(session.language).t('rejected_deleted'));
          continue;
        }
        await db.markRejected(entry.seq, rejectionText(error));
      }
      if (versionRefused != null) {
        await versionGate.requireFromDetails(versionRefused);
        throw _versionRefused();
      }
      // MS-03 (D-11 point 4, SyncHeldEntryView): changes aimed at a farm in read-only, neither applied nor rejected.
      // Handled (otherwise counted as an attempt, and a batch entirely held would stop the cycle): kept in the queue
      // without attempt, not sent again until the rights change.
      for (final h in ApiClient.asList(res['held'])) {
        final id = h['id']?.toString();
        final entry = byId[id];
        if (id == null || entry == null) continue;
        handled.add(id);
        await _hold(entry.seq, h['error']);
      }
      // Anything the server did not mention: count an attempt; stop if no progress.
      final unhandled = chunk.where((e) => !handled.contains(e.entityId)).toList();
      for (final e in unhandled) {
        await db.markAttempt(e.seq, 'not acknowledged');
      }
      if (handled.isEmpty) return;
    }
  }

  /// Reason of a push rejection as stored in `last_error`: `CODE: message` for the API error object (so that screens
  /// can recognise a rule such as RG-CON-01), the text itself when the server sent a string.
  static String rejectionText(Object? error) {
    if (error is Map) {
      final code = error['code']?.toString();
      final message = error['message']?.toString();
      if (code != null && message != null) return '$code: $message';
      if (code != null) return code;
      if (message != null) return message;
    }
    return (error ?? 'rejected').toString();
  }

  // ------------------------------------------------------------------ actions

  /// Replays the queued REST calls. A call the server cannot take now (503,
  /// 409 SYNC-BUSY, other 5xx) is kept and skipped with the later calls of the
  /// same resource; the other calls and the pull go on. Returns the « retry
  /// later » / server error to report at the end of the cycle, if any.
  Future<ApiException?> _replayActions() async {
    ApiException? deferred;
    final blocked = <String>{};
    var stuckNow = 0;
    for (final a in await db.pendingActions()) {
      final method = (a.payload['method'] ?? 'POST').toString();
      final path = a.payload['path']?.toString();
      if (path == null) {
        await db.removeOutbox(a.seq);
        continue;
      }
      final resource = actionResource(path);
      if (blocked.contains(resource)) continue; // keep the order within a resource
      try {
        // MS-06: a replay of a write made earlier (x-read-only-policy.replay): applied within the drain window.
        await api.replay(method, path, a.payload['body']);
        await db.removeOutbox(a.seq);
        await db.setKv(_failureKey(a.seq), null);
      } on ApiException catch (e) {
        // No network: not counted, the cycle stops (offline). Version refused
        // (426, MS-05): kept as is, the cycle stops until the app is updated.
        if (e.isNetwork || e.status == null || e.isUpgradeRequired) rethrow;
        if (e.isReadOnly) {
          // MS-06 (revue M-1): read-only, not a verdict on the action. Held: neither rejected nor counted, not resent
          // until the rights change. It does not hold back the later calls of the resource (« Fait » always passes).
          await _hold(a.seq, {'details': e.details});
          continue;
        }
        if (e.isRetryLater) {
          // 503 / 409 SYNC-BUSY: kept, never counted, never given up.
          blocked.add(resource);
          deferred ??= e;
          continue;
        }
        if ((e.status ?? 500) >= 500) {
          // Revue A5: a server failure is never a verdict on the farmer's action: kept, never counted as an attempt
          // nor given up, retried at the next cycles; the later calls of the resource wait. Revue C2: once stuck, it
          // no longer fails the cycle (listed by stuckActions instead).
          blocked.add(resource);
          if (await _recordFailure(a.seq)) {
            stuckNow++;
          } else {
            deferred ??= e;
          }
          continue;
        }
        await db.setKv(_failureKey(a.seq), null);
        if (e.status == 409 && path == '/me/consents') {
          // A consent replayed with another content: not recorded, so it must stay visible (never a silent loss);
          // it is rejected, not retried by the cycle.
          await db.markRejected(a.seq, '${e.code}: ${e.message}');
        } else if (e.status == 409 || e.status == 404) {
          // already applied / no longer relevant
          await db.removeOutbox(a.seq);
        } else {
          await db.markRejected(a.seq, '${e.code}: ${e.message}');
        }
      }
    }
    if (stuck != stuckNow) {
      stuck = stuckNow;
      _notify();
    }
    return deferred;
  }

  // ------------------------------------------------------------------ pull

  Future<void> _pull() async {
    var since = int.tryParse(await db.getKv(_kCursor) ?? '') ?? 0;
    final entities = kSyncedEntities.join(',');
    final revoked = <String>{};
    for (var page = 0; page < 50; page++) {
      final Map<String, dynamic> res;
      try {
        res = await api.get('/sync/pull', query: {
          'since': since,
          'entities': entities,
          'limit': _pullLimit,
          // The server skips the rows this device pushed and got acknowledged at
          // their current version: their computed columns came in `server_fields`
          // (merged by markPushedAll). 2G: 500 own changes are not downloaded back.
          if (session.deviceId.isNotEmpty) 'device_id': session.deviceId,
        });
        _pullLimit = nextPageSize(_pullLimit, timedOut: false, minimum: 50, maximum: AppConfig.pullLimit);
      } on ApiException catch (e) {
        if (shouldShrinkBatch(e)) {
          _pullLimit = nextPageSize(_pullLimit, timedOut: true, minimum: 50, maximum: AppConfig.pullLimit);
        }
        rethrow;
      }
      for (final f in res['revoked_farm_ids'] is List ? res['revoked_farm_ids'] as List : const []) {
        if (f != null) revoked.add(f.toString());
      }
      final changes = res['changes'] is List ? res['changes'] as List : const [];
      final rows = <RemoteRow>[];
      final alerts = <Map<String, dynamic>>[];
      for (final raw in changes) {
        if (raw is! Map) continue;
        final c = Map<String, dynamic>.from(raw);
        final entity = c['entity']?.toString();
        if (entity == null || !kSyncedEntities.contains(entity)) continue;
        final data = c['data'] is Map ? Map<String, dynamic>.from(c['data'] as Map) : <String, dynamic>{};
        final id = (c['id'] ?? data['id'])?.toString();
        if (id == null) continue;
        data['id'] = id;
        normaliseMoney(data);
        final Object? version = c['sync_version'] ?? data['sync_version'];
        final deleted = c['op'] == 'delete' || data['deleted_at'] != null;
        rows.add(RemoteRow(entity, data, syncVersion: version is num ? version.toInt() : 0, deleted: deleted));
        if (entity == 'alerts' && !deleted) alerts.add(data);
      }
      await db.applyRemoteAll(rows); // one transaction per page
      _cyclePulled += rows.length;
      alerts.forEach(onAlertPulled ?? (_) {});
      final sv = res['server_version'];
      if (sv is num) since = sv.toInt();
      if (sv is String) since = int.tryParse(sv) ?? since;
      await db.setKv(_kCursor, since.toString());
      if (res['has_more'] != true) break;
    }
    await applyRevocations(revoked);
  }

  /// Purges the farms no longer shared with this user (sent at every pull until shared again: idempotent) and,
  /// when the active farm is one of them, switches to another farm of the phone or to no farm.
  @visibleForTesting
  Future<void> applyRevocations(Set<String> revoked) async {
    if (revoked.isEmpty) return;
    final active = session.farmId;
    final activeRow = active == null ? null : await db.get('farms', active);
    final purged = await db.purgeFarms(revoked, ownerUserId: session.userId);
    if (purged.isNotEmpty) debugPrint('SyncEngine: ${purged.length} farm(s) no longer shared, purged');
    // Switch when the active farm was purged now, or is revoked and already gone (purged by an earlier pull
    // whose switch did not complete). Nothing purged and the active farm untouched: nothing happens.
    if (active == null || !revoked.contains(active)) return;
    if (!purged.contains(active) && activeRow != null) return; // kept: owned by this user
    final others = await db.list('farms', orderBy: 'created_at ASC');
    final next = others.isEmpty ? null : others.first;
    final nextId = next?['id']?.toString();
    if (nextId != null) {
      await session.setFarm(nextId);
    } else {
      await session.clearFarm();
    }
    lastRevocation = FarmRevocation(
      seq: (lastRevocation?.seq ?? 0) + 1,
      farmName: activeRow?['name']?.toString() ?? '',
      switchedTo: nextId,
      switchedToName: next?['name']?.toString(),
    );
    _notify();
  }

  /// Row fields not sent in a push: the server overwrites them anyway (`id` is
  /// the change id, `created_at` is set by the server and comes back in
  /// `server_fields`). 2G: ~20 % fewer compressed bytes per change. The outbox
  /// and the local row keep them; `updated_at` and `deleted_at` are sent.
  static const Set<String> kNotPushed = {'id', 'created_at'};

  @visibleForTesting
  static Map<String, dynamic> pushData(Map<String, dynamic> payload) =>
      {for (final e in payload.entries) if (!kNotPushed.contains(e.key)) e.key: e.value};

  /// Columns the server computed or normalised for an applied change
  /// (`applied[].server_fields`), in the local form (money maps added as after a
  /// pull, the currency taken from what was pushed when the server did not
  /// repeat it). Null when the server sent none.
  @visibleForTesting
  static Map<String, dynamic>? serverFieldsOf(Map<String, dynamic> applied, Map<String, dynamic> pushed) {
    final raw = applied['server_fields'];
    if (raw is! Map || raw.isEmpty) return null;
    final fields = Map<String, dynamic>.from(raw);
    normaliseMoney(fields, fallbackCurrency: currencyOf(pushed));
    return fields;
  }

  /// The server sends raw table rows (`unit_price_minor` + `currency`); the app
  /// stores money as `{amount_minor, currency}` maps (`unit_price`). Each
  /// `*_minor` column of a server row (pull, conflict merge, push
  /// acknowledgement) REPLACES the map of the same name: the server amount is
  /// the truth, a stale local map must never survive it (review v11 B1).
  /// [fallbackCurrency]: when the row has no `currency` column.
  static void normaliseMoney(Map<String, dynamic> data, {String? fallbackCurrency}) {
    final currency = data['currency']?.toString() ?? fallbackCurrency;
    for (final key in data.keys.toList()) {
      if (!key.endsWith('_minor')) continue;
      final base = key.substring(0, key.length - '_minor'.length);
      final v = data[key];
      if (v == null) {
        data[base] = null; // amount cleared on the server: no stale local map
      } else if (v is num && currency != null) {
        data[base] = {'amount_minor': v.toInt(), 'currency': currency};
      }
    }
  }

  /// Currency of a pushed row: its `currency` column, else the first money map.
  static String? currencyOf(Map<String, dynamic> row) {
    final c = row['currency'];
    if (c is String && c.isNotEmpty) return c;
    for (final v in row.values) {
      if (v is Map && v['currency'] is String && v.containsKey('amount_minor')) return v['currency'] as String;
    }
    return null;
  }

  // ------------------------------------------------------------------ params & entitlements

  /// Public key and manifest only, before the push of a farm without stored manifest (update of an existing
  /// install, ENGINES.md §4.6). Never stops the push: any failure is logged and the push goes on (`/me` and the
  /// rest of the refresh stay after the pull).
  Future<void> _pullManifestFirst() async {
    try {
      final info = await params.fetchPublicKeyInfo();
      if (info != null) await entitlements.setPublicKey(info.key, kid: info.kid);
    } catch (e, st) {
      _logBeforePush('params public key before push failed', e, st);
    }
    try {
      await params.pullManifest(farmId: session.farmId, publicKey: entitlements.publicKey);
      await db.setKv(_kLastManifest, DateTime.now().toUtc().toIso8601String());
    } catch (e, st) {
      _logBeforePush('params manifest pull before push failed', e, st);
    }
  }

  /// A network failure is expected (2G): one line; any other error also gets its stack (a bug must be visible).
  static void _logBeforePush(String what, Object e, StackTrace st) {
    final network = e is ApiException && e.isNetwork;
    debugPrint(network ? '$what: $e' : '$what: $e\n$st');
  }

  Future<void> _refreshParamsAndEntitlements({bool force = false}) async {
    final now = DateTime.now();
    bool due(String? iso, Duration every) {
      if (force || iso == null) return true;
      final t = DateTime.tryParse(iso);
      return t == null || now.difference(t) > every;
    }

    if (entitlements.publicKey == null || due(await db.getKv(_kLastManifest), const Duration(hours: 6))) {
      try {
        final info = await params.fetchPublicKeyInfo();
        if (info != null) await entitlements.setPublicKey(info.key, kid: info.kid);
      } on ApiException catch (e) {
        if (e.isNetwork) rethrow;
      }
      try {
        await params.pullManifest(farmId: session.farmId, publicKey: entitlements.publicKey);
        await db.setKv(_kLastManifest, now.toUtc().toIso8601String());
      } catch (e) {
        debugPrint('params manifest pull failed: $e');
      }
    }
    if (!_meReadThisOpening || due(await db.getKv(_kLastMe), const Duration(hours: 6))) {
      await _applyMe(await api.get('/me'), now);
    }
  }

  /// MS-08: `sync_completed` of a successful cycle (bounded counters of the catalogue), then the buffer is sent. Only a
  /// cycle that moved data or was asked by the farmer is reported: the periodic empty cycles (every 15 min in the
  /// foreground) would cost one request each in 2G for no information. Never awaited, never fails the cycle; nothing
  /// at all while the measurement is off.
  void _reportCycle(Stopwatch watch, {required bool manual}) {
    int bounded(int v, int max) => v < 0 ? 0 : (v > max ? max : v);
    if (manual || _cyclePushed > 0 || _cyclePulled > 0) {
      usage.trackLater(AnalyticsEvent.syncCompleted, {
        'pushed': bounded(_cyclePushed, 100000),
        'pulled': bounded(_cyclePulled, 100000),
        'held': bounded(held, 100000),
        'duration_ms': bounded(watch.elapsedMilliseconds, 3600000),
      });
    }
    usage.flushLater(api);
  }

  /// Applies a `GET /me` answer (profile, entitlements, purge notice) and records when it was read.
  Future<void> _applyMe(Map<String, dynamic> me, DateTime at) async {
    await session.applyMe(me);
    await PurgeNoticeSource(db).applyMe(me); // MS-09: last notice kept for offline openings, erased by a null
    if (me['entitlements'] is Map) {
      await entitlements.update(Map<String, dynamic>.from(me['entitlements'] as Map));
      await _refreshKeyIfNeeded();
    }
    await db.setKv(_kLastMe, at.toUtc().toIso8601String());
    _meReadThisOpening = true;
  }

  /// B1: the token of `/me` could not be verified with the cached key (key missing, or another kid: rotation): fetch the
  /// key once more before the rights conclude « absent ». A failure is logged and never stops the cycle (the rights stay
  /// « unsynced »: writes allowed, no paid feature, until the next cycle).
  Future<void> _refreshKeyIfNeeded() async {
    if (!entitlements.needsKeyRefresh) return;
    try {
      final info = await params.fetchPublicKeyInfo();
      if (info != null) await entitlements.setPublicKey(info.key, kid: info.kid);
    } catch (e, st) {
      _logBeforePush('entitlements public key refresh failed', e, st);
    }
  }
}

/// Push batch size after a push: halved after a network failure (2G: each
/// request must finish within the timeouts, and what was sent is kept when the
/// link drops), doubled back after a success, between 25 and
/// [AppConfig.pushBatchSize].
int nextPushBatchSize(int current, {required bool timedOut}) =>
    nextPageSize(current, timedOut: timedOut, minimum: 25, maximum: AppConfig.pushBatchSize);

/// Generic adaptive page size (push batches, pull pages): halved after a
/// network failure, doubled after a success, kept within [minimum, maximum].
/// The pull cursor is saved after every page, so smaller pages keep progress.
int nextPageSize(int current, {required bool timedOut, required int minimum, required int maximum}) {
  final next = timedOut ? current ~/ 2 : current * 2;
  return next.clamp(minimum, maximum);
}

/// A failure that calls for smaller batches/pages: timeout (slow link) or
/// 413 (payload too large). Not plain « no network » (airplane mode).
bool shouldShrinkBatch(ApiException e) => e.isTimeout || e.status == 413;
