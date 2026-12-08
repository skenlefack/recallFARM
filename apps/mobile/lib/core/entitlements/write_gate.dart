import 'package:flutter/foundation.dart';

import '../data/models.dart';
import '../db/local_db.dart';
import '../params/entitlement_engine.dart' as engine;
import '../params/resolution.dart';
import '../util/dates.dart';
import 'entitlements.dart';
import 'read_only_events.dart';

/// Local write gate per farm (lot P1.4 MS-02, D-11 points 4 and 6, ADR-018 annexe C). The server stays the authority
/// (403 SUB-READ-ONLY, `held[]`): this gate only spares the farmer an entry the server would refuse. API for the
/// screens: apps/mobile/README.md « Droits et lecture seule ».

/// Business action of a write (`WriteTarget.action` of the shared rule). [reminderDone] is the action of the
/// contract enum `allowed_actions`; whether it passes in read-only comes from the policy (token and packs), never
/// from this file.
abstract final class WriteActions {
  /// Any entry (add, edit, delete).
  static const write = 'ecriture';

  /// « Fait » on a reminder: the act that closes it (D-11 point 6).
  static const reminderDone = 'rappel_fait';
}

/// `x-read-only-policy.allowed_actions` of the contract (enumeration of EntitlementsView.allowed_actions): used only
/// while the packs of the active farm are not resolved yet, so that « Fait » never depends on loading them (B1).
const List<String> kContractReadOnlyActions = [WriteActions.reminderDone];

/// Decision for one write.
@immutable
class WriteCheck {
  const WriteCheck({required this.allowed, required this.scope, required this.readOnly, this.status, this.reason, this.readOnlySince});

  final bool allowed;

  /// Rights evaluated: `ferme` (the farm's), `compte` (the account's), `serveur` (unknown here: allowed locally,
  /// the server may hold the change or answer 403).
  final String scope;
  final bool readOnly;

  /// Status of the evaluated rights (`essai`, `actif`, `grace`, `lecture_seule`, ...); null for scope `serveur`.
  final String? status;

  /// `essai_termine` | `abonnement_termine` | `aucun_droit` when [readOnly].
  final String? reason;
  final DateTime? readOnlySince;

  @override
  String toString() => 'WriteCheck(allowed: $allowed, scope: $scope, readOnly: $readOnly, reason: $reason)';
}

/// A write refused by the gate: nothing was written. [messageKey] is the i18n key to show.
class ReadOnlyException implements Exception {
  const ReadOnlyException(this.check, {this.reported = false});
  final WriteCheck check;

  /// Already announced on `ReadOnlyEvents` by its source (the gate): not announced again.
  final bool reported;
  String get messageKey => check.reason == kReasonProvisional ? 'provisional_write_closed' : 'read_only_blocked';

  @override
  String toString() => 'ReadOnlyException($check)';
}

/// Annexe C for one target, from a state of [EntitlementsService.state] (pure). Allowed actions = those of the token
/// plus [packAllowedActions] (`entitlement_policy.read_only_allowed_actions` of the packs).
WriteCheck decideWrite(
  EntitlementState s, {
  required String? farmId,
  required bool owned,
  String action = WriteActions.write,
  Iterable<String> packAllowedActions = const [],
}) {
  if (s.token == TokenStatus.unsynced) {
    // Never synced (fresh install, provisional account): the server decides at the first sync (MS-04 bounds it).
    return WriteCheck(allowed: true, scope: 'serveur', readOnly: false, status: s.status);
  }
  if (s.legacy) return WriteCheck(allowed: true, scope: 'compte', readOnly: false, status: s.status);
  // M3: rights of a server whose TRIAL_ENFORCEMENT is off (signed claim `enforcement` not "on"): never read-only.
  if (!s.enforced) return WriteCheck(allowed: true, scope: 'compte', readOnly: false, status: s.status);
  final actions = {...s.allowedActions, ...packAllowedActions};
  final r = s.rights;
  if (r == null) {
    return WriteCheck(
      allowed: !s.readOnly || actions.contains(action),
      scope: 'compte',
      readOnly: s.readOnly,
      status: s.status,
      reason: s.readOnlyReason,
      readOnlySince: s.readOnlySince,
    );
  }
  final d = engine.writeDecisions(
    now: r.now,
    grants: r.grants,
    account: r.account,
    farms: r.farms,
    targets: [engine.WriteTarget(farmId, owned: owned, action: action)],
    allowedActions: actions.toList(),
  ).single;
  final since = engine.parseInstant(d.state?.readOnlySince);
  return WriteCheck(
    allowed: d.allowed,
    scope: d.scope,
    readOnly: d.readOnly,
    status: d.status,
    reason: d.state?.readOnlyReason,
    readOnlySince: since == null ? null : DateTime.fromMillisecondsSinceEpoch(since, isUtc: true),
  );
}

/// Gate used by [FarmRepository] and the screens. Reads the current state at each call (a trial that ends while the
/// app is open closes the gate at once).
class WriteGate {
  WriteGate({
    required EntitlementState Function() state,
    required LocalDb db,
    required String? Function() userId,
    required List<String> Function() packAllowedActions,
    ReadOnlyEvents? events,
    DateTime? Function()? provisionalDeadline,
  })  : _state = state,
        _db = db,
        _userId = userId,
        _packActions = packAllowedActions,
        _events = events,
        _provisionalDeadline = provisionalDeadline;

  final EntitlementState Function() _state;
  final LocalDb _db;
  final String? Function() _userId;
  final List<String> Function() _packActions;

  /// Central read-only signal: every refusal of [ensure] is announced here before the exception (task 5).
  final ReadOnlyEvents? _events;

  /// End of the write window of a provisional account never synced (MS-04, device local time); null: no window
  /// (not provisional, or its packs are not resolved yet).
  final DateTime? Function()? _provisionalDeadline;

  /// MS-04: a decision left to the server (rights never synced) is refused once the provisional window is over,
  /// except the actions allowed in read-only (« Fait »).
  WriteCheck _bounded(WriteCheck c, String action) {
    if (c.scope != 'serveur') return c;
    final deadline = _provisionalDeadline?.call();
    if (deadline == null || Dates.clock().isBefore(deadline)) return c;
    final actions = {...kContractReadOnlyActions, ..._packActions()};
    return WriteCheck(
      allowed: actions.contains(action),
      scope: 'provisoire',
      readOnly: true,
      status: c.status,
      reason: kReasonProvisional,
    );
  }

  /// `read_only_allowed_actions` of the `entitlement_policy` objects of [res]; while the packs load ([res] null), the
  /// enumeration of the contract ([kContractReadOnlyActions]).
  static List<String> policyActions(Resolution? res) => res == null
      ? kContractReadOnlyActions
      : [
          for (final p in res.ofKind('entitlement_policy'))
            if (p['read_only_allowed_actions'] is List)
              for (final a in p['read_only_allowed_actions'] as List)
                if (a is String) a,
      ];

  /// Does the account own [farm]? A farm without owner (created on this phone, owner not known yet) is owned.
  static bool owns(Farm? farm, String? userId) {
    final owner = farm?.ownerId;
    return owner == null || owner == userId;
  }

  /// Synchronous decision for a screen that already holds the [farm] (null: a write without farm, account rights).
  WriteCheck checkFarm(Farm? farm, {required String? userId, String action = WriteActions.write}) => _bounded(
      decideWrite(_state(), farmId: farm?.id, owned: owns(farm, userId), action: action, packAllowedActions: _packActions()),
      action);

  /// Decision for a write on [farmId] (null: a write without farm, such as creating a farm). A farm absent from this
  /// phone is being created here: owned (annexe C2).
  Future<WriteCheck> check({String? farmId, String action = WriteActions.write}) async {
    final s = _state();
    var owned = true;
    if (farmId != null && s.rights != null) {
      final row = await _db.get('farms', farmId);
      if (row != null) owned = owns(Farm(row), _userId());
    }
    return _bounded(decideWrite(s, farmId: farmId, owned: owned, action: action, packAllowedActions: _packActions()), action);
  }

  /// Throws [ReadOnlyException] when the write is refused, after announcing it on the central signal.
  Future<void> ensure({String? farmId, String action = WriteActions.write}) async {
    final c = await check(farmId: farmId, action: action);
    if (c.allowed) return;
    final events = _events;
    if (events == null) throw ReadOnlyException(c);
    events.report(ReadOnlyEvent.fromCheck(c, farmId: farmId));
    throw ReadOnlyException(c, reported: true);
  }
}
