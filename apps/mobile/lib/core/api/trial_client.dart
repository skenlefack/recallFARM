import 'dart:async';

import 'package:flutter/foundation.dart';

import '../entitlements/entitlements.dart';
import '../sync/connectivity_service.dart';
import 'api_client.dart';

/// `POST /v1/me/trial` (lot P1.4 MS-07, BE-09 ; contract docs/contracts/inscription-essai.openapi.json 0.4.0,
/// `Trial_start`, `x-trial-start`). An existing account without trial nor paid subscription starts its free trial in
/// one tap. ONLINE ONLY, NEVER QUEUED (the right is granted by the server, anti-abuse; assumed deviation from
/// « hors ligne d'abord », lot P1.4). On success the v2 token of the answer is applied at once in
/// [EntitlementsService] (read-only lifted) and the writes held while read-only are released (MS-03, MS-06).

/// Outcome of [TrialClient.startTrial]; screens switch on it (ME-03).
sealed class TrialStartResult {
  const TrialStartResult();
}

/// 201 (started by this call, [created]) or 200 (this account already has a running trial: same state, nothing
/// written). [entitlements] = `EntitlementsView` of the answer, already applied.
final class TrialStarted extends TrialStartResult {
  const TrialStarted({required this.created, required this.entitlements});
  final bool created;
  final Map<String, dynamic> entitlements;
}

/// 409 CONFLICT `SIGNUP-TRIAL-USED`: a proven identifier of the account already had a trial, or a paid subscription
/// is running. « Votre essai gratuit a deja ete utilise. Choisissez une formule. »
final class TrialAlreadyUsed extends TrialStartResult {
  const TrialAlreadyUsed();
}

/// 422 BUSINESS_RULE `TRIAL-UNAVAILABLE`: [reason] = `details.reason` (one of [TrialUnavailable.reasons]; any other
/// value is kept as sent). The button is hidden, the text follows the reason.
final class TrialUnavailable extends TrialStartResult {
  const TrialUnavailable(this.reason);
  final String reason;

  static const String countryWithoutTrial = 'pays_sans_essai';
  static const String noProvenIdentifier = 'aucun_identifiant_prouve';
  static const String unknownAccount = 'compte_inconnu';
  static const String impossibleWindow = 'fenetre_impossible';
  static const List<String> reasons = [countryWithoutTrial, noProvenIdentifier, unknownAccount, impossibleWindow];
}

/// No network (device offline, or the request could not reach the server): nothing was sent or queued.
/// « Il faut du reseau pour demarrer l'essai »
final class TrialNeedsNetwork extends TrialStartResult {
  const TrialNeedsNetwork();
}

/// 429: more than 10 calls per hour for this account; [retryAfter] from `details.retry_after_s` or `Retry-After`.
final class TrialRateLimited extends TrialStartResult {
  const TrialRateLimited(this.retryAfter);
  final Duration? retryAfter;
}

/// Anything else (401 session lost, 500 server, unexpected answer). [error] carries the API error.
final class TrialFailed extends TrialStartResult {
  const TrialFailed(this.error);
  final ApiException error;
}

/// Client of `POST /v1/me/trial`. [onRightsChanged] is called after a success (the app passes
/// `SyncEngine.rightsChanged`: held writes released, then a sync).
class TrialClient {
  TrialClient({
    required ApiClient api,
    required EntitlementsService entitlements,
    required ConnectivityService connectivity,
    Future<void> Function()? onRightsChanged,
  })  : _api = api,
        _entitlements = entitlements,
        _connectivity = connectivity,
        _onRightsChanged = onRightsChanged;

  final ApiClient _api;
  final EntitlementsService _entitlements;
  final ConnectivityService _connectivity;
  final Future<void> Function()? _onRightsChanged;

  /// Path of the route (under the `/v1` base URL).
  static const String path = '/me/trial';

  /// Starts the trial. Never throws an [ApiException]: every answer of the contract is a [TrialStartResult].
  /// Returns as soon as the rights are applied; the release of held writes and the sync run in the background.
  Future<TrialStartResult> startTrial() async {
    if (!_connectivity.online) return const TrialNeedsNetwork(); // never queued
    final ApiResponse r;
    try {
      r = await _api.postResponse(path);
    } on ApiException catch (e) {
      return _failure(e);
    }
    final view = r.data;
    if (view.isEmpty) {
      return TrialFailed(ApiException(code: 'SERVER_ERROR', message: 'empty answer to POST $path', status: r.status));
    }
    try {
      await _entitlements.update(view);
    } catch (e, st) {
      // m2: the trial IS started on the server; the rights are read again at the next sync.
      debugPrint('TrialClient: trial started but the rights could not be applied now: $e $st');
    }
    final release = _onRightsChanged;
    if (release != null) {
      unawaited(release().catchError((Object e, StackTrace st) {
        // The trial is started and applied; held writes are released by the next cycle anyway.
        debugPrint('TrialClient: release of held writes failed: $e $st');
      }));
    }
    return TrialStarted(created: r.status == 201, entitlements: view);
  }

  static TrialStartResult _failure(ApiException e) {
    if (e.isNetwork) return const TrialNeedsNetwork();
    if (e.status == 409 && e.rule == ruleTrialUsed) return const TrialAlreadyUsed();
    if (e.status == 422 && e.rule == ruleUnavailable) {
      return TrialUnavailable(e.details['reason']?.toString() ?? '');
    }
    if (e.status == 429) {
      final s = e.details['retry_after_s'];
      return TrialRateLimited(s is num && s >= 0 ? Duration(seconds: s.toInt()) : e.retryAfter);
    }
    return TrialFailed(e);
  }

  /// `details.rule` of the 409.
  static const String ruleTrialUsed = 'SIGNUP-TRIAL-USED';

  /// `details.rule` of the 422.
  static const String ruleUnavailable = 'TRIAL-UNAVAILABLE';
}
