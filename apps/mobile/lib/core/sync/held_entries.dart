import 'package:flutter/foundation.dart';

import '../db/local_db.dart';

/// Writes waiting for payment (lot P1.4 MS-03, MS-06, D-11 point 4 ; contract `SyncHeldEntryView`,
/// `x-read-only-policy.replay`). A change pushed to a farm in read-only comes back in `held[]` of `/sync/push`; a
/// queued action answered 403 SUB-READ-ONLY is held too. Neither is rejected nor counted as an attempt: the entry
/// stays in the outbox with status [kOutboxHeld], is not sent again, and goes back to `pending` when the rights
/// change (payment, trial started, new token: `SyncEngine.rightsChanged`).
///
/// Screens: `heldEntriesProvider` (list, ME-02 « Saisies en attente de paiement » in Settings) and
/// `heldCountProvider` (counter).

/// Outbox status of a held entry.
const String kOutboxHeld = 'held';

/// A held entry as shown to the farmer.
@immutable
class HeldEntry {
  const HeldEntry({
    required this.seq,
    required this.entity,
    required this.entityId,
    required this.op,
    required this.payload,
    this.farmId,
    this.reason,
    this.method,
    this.path,
  });

  /// From an outbox row with status [kOutboxHeld].
  factory HeldEntry.fromOutbox(OutboxEntry e) {
    final isAction = e.entity == '_action';
    final farm = isAction ? null : e.payload['farm_id'];
    return HeldEntry(
      seq: e.seq,
      entity: e.entity,
      entityId: e.entityId,
      op: e.op,
      payload: e.payload,
      farmId: farm is String ? farm : null,
      reason: e.lastError,
      method: isAction ? e.payload['method']?.toString() : null,
      path: isAction ? e.payload['path']?.toString() : null,
    );
  }

  final int seq;

  /// Entity table (`batches`, `health_events`...) or `_action` for a queued REST call.
  final String entity;
  final String entityId;

  /// `upsert` (entity change) or `call` (action).
  final String op;

  /// Row pushed (entity change) or `{method, path, body}` (action).
  final Map<String, dynamic> payload;

  /// Farm of the change, when the row carries one.
  final String? farmId;

  /// `details.reason` of the refusal (`essai_termine`, `abonnement_termine`, `aucun_droit`) when known.
  final String? reason;
  final String? method;
  final String? path;

  bool get isAction => entity == '_action';
}
