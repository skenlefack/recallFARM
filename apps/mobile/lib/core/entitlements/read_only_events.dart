import 'dart:async';

import 'package:flutter/foundation.dart';

import '../api/api_client.dart';
import 'write_gate.dart';

/// Central read-only signal (lot P1.4 mobfin, ME-01): ONE place where every refused write is announced, whoever
/// refused it. Screens never catch [ReadOnlyException] one by one: they listen here (banner, snack bar, « Payer »
/// / « Demarrer mon essai » action) or wrap a write in [ReadOnlyEvents.run].
///
/// Sources:
/// - [ReadOnlySource.localGate]: [WriteGate.ensure] refused the write before anything was written (MS-02);
/// - [ReadOnlySource.server]: a direct API call answered 403 `PLAN_REQUIRED` / `details.rule = SUB-READ-ONLY`
///   (contract `x-read-only-policy`, `ReadOnlyErrorView`). Queued actions replayed by the sync engine never land
///   here: they are held silently (MS-06) and listed by `heldEntriesProvider`.

/// Who refused the write.
enum ReadOnlySource { localGate, server }

/// One refused write.
@immutable
class ReadOnlyEvent {
  const ReadOnlyEvent({
    required this.source,
    required this.at,
    this.reason,
    this.scope,
    this.since,
    this.farmId,
  });

  /// From the local gate's decision.
  factory ReadOnlyEvent.fromCheck(WriteCheck check, {String? farmId, DateTime? at}) => ReadOnlyEvent(
        source: ReadOnlySource.localGate,
        at: at ?? DateTime.now().toUtc(),
        reason: check.reason,
        scope: check.scope,
        since: check.readOnlySince,
        farmId: farmId,
      );

  /// From a 403 SUB-READ-ONLY answer (`details.reason`, `details.scope`, `details.read_only_since`).
  factory ReadOnlyEvent.fromApi(ApiException e, {DateTime? at}) {
    final since = e.details['read_only_since'];
    return ReadOnlyEvent(
      source: ReadOnlySource.server,
      at: at ?? DateTime.now().toUtc(),
      reason: e.details['reason']?.toString(),
      scope: e.details['scope']?.toString(),
      since: since is String ? DateTime.tryParse(since)?.toUtc() : null,
    );
  }

  final ReadOnlySource source;

  /// When the refusal happened (UTC).
  final DateTime at;

  /// `essai_termine` | `abonnement_termine` | `aucun_droit` | `compte_provisoire` (MS-04); null when unknown.
  final String? reason;

  /// `ferme` | `organisation` | `compte` | `provisoire`; null when unknown.
  final String? scope;
  final DateTime? since;
  final String? farmId;

  /// i18n key of the text to show: « Vos donnees restent visibles. Payez pour continuer a saisir. » (ME-01), or the
  /// provisional-account text (MS-04).
  String get messageKey => reason == kReasonProvisional ? 'provisional_write_closed' : 'read_only_blocked';

  @override
  String toString() => 'ReadOnlyEvent($source, reason: $reason, scope: $scope)';
}

/// Reason of a refusal by the provisional-account window (MS-04, EF-AUT-02): local only, never sent by the server.
const String kReasonProvisional = 'compte_provisoire';

/// Bus of [ReadOnlyEvent]s. [last] + [ChangeNotifier] for widgets (ListenableBuilder), [events] for one-shot UI
/// (snack bar). Reached by `readOnlyEventsProvider`; [shared] is the instance of the app (API client, write gate).
class ReadOnlyEvents extends ChangeNotifier {
  ReadOnlyEvents();

  /// Default instance of the app: the API client and the write gate report here, `readOnlyEventsProvider` returns
  /// it (tests override the provider with their own instance).
  static final ReadOnlyEvents shared = ReadOnlyEvents();

  final StreamController<ReadOnlyEvent> _events = StreamController<ReadOnlyEvent>.broadcast();
  ReadOnlyEvent? _last;
  int _count = 0;

  /// Every refusal, as it happens.
  Stream<ReadOnlyEvent> get events => _events.stream;

  /// Last refusal seen since launch; null when none.
  ReadOnlyEvent? get last => _last;

  /// Number of refusals since launch (a screen can show its message once per new refusal).
  int get count => _count;

  /// Announces a refusal.
  void report(ReadOnlyEvent event) {
    _last = event;
    _count++;
    if (!_events.isClosed) _events.add(event);
    notifyListeners();
  }

  /// Runs [write]; a [ReadOnlyException] (reported here unless its source already did) or an [ApiException] with
  /// [ApiException.isReadOnly] (already announced by the API client) is swallowed: the result is null. Any other
  /// error is rethrown as is.
  Future<T?> run<T>(Future<T> Function() write) async {
    try {
      return await write();
    } on ReadOnlyException catch (e) {
      if (!e.reported) report(ReadOnlyEvent.fromCheck(e.check));
      return null;
    } on ApiException catch (e) {
      if (e.isReadOnly) return null;
      rethrow;
    }
  }

  /// A refused write, from the gate or the server.
  static bool isReadOnlyError(Object error) =>
      error is ReadOnlyException || (error is ApiException && error.isReadOnly);

  /// For the app's uncaught-error hook (`PlatformDispatcher.instance.onError`): a [ReadOnlyException] that reached
  /// it is announced (if not already) and handled (true); anything else is not ours (false).
  bool handleUncaught(Object error) {
    if (error is ReadOnlyException) {
      if (!error.reported) report(ReadOnlyEvent.fromCheck(error.check));
      return true;
    }
    return error is ApiException && error.isReadOnly;
  }

  @override
  void dispose() {
    _events.close();
    super.dispose();
  }
}

/// Installs [events] in front of the app's uncaught-error hook (`PlatformDispatcher.onError`, task 5): a refused write
/// that no screen caught is announced (if not already) and handled; any other error goes to the previous hook (or is
/// left unhandled when there is none). Returns a function that puts the previous hook back.
VoidCallback installReadOnlyErrorHook(PlatformDispatcher dispatcher, ReadOnlyEvents events) {
  final previous = dispatcher.onError;
  dispatcher.onError = (Object error, StackTrace stack) {
    if (events.handleUncaught(error)) return true;
    return previous?.call(error, stack) ?? false;
  };
  return () => dispatcher.onError = previous;
}
