import 'dart:async';

import 'package:flutter/foundation.dart' show listEquals;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../analytics/analytics_service.dart';
import '../analytics/usage_recorder.dart';
import '../api/api_client.dart';
import '../api/password_auth_client.dart';
import '../api/purge_notice_client.dart';
import '../api/token_store.dart';
import '../api/trial_client.dart';
import '../db/local_db.dart';
import '../entitlements/entitlements.dart';
import '../entitlements/provisional.dart';
import '../entitlements/read_only_events.dart';
import '../entitlements/write_gate.dart';
import '../notifications/notification_service.dart';
import '../params/params_repository.dart';
import '../params/resolution.dart';
import '../session/purge_notice_source.dart';
import '../session/session.dart';
import '../sync/connectivity_service.dart';
import '../sync/held_entries.dart';
import '../sync/sync_engine.dart';
import '../util/dates.dart';
import '../version/version_gate.dart';
import 'models.dart';
import 'reminder_service.dart';
import 'repository.dart';
import 'species.dart';

// ---------------------------------------------------------------------------
// Singletons created in main() and injected with overrides.

final localDbProvider = Provider<LocalDb>((ref) => throw UnimplementedError('override in main'));
final tokenStoreProvider = Provider<TokenStore>((ref) => throw UnimplementedError('override in main'));
final apiClientProvider = Provider<ApiClient>((ref) => throw UnimplementedError('override in main'));
final notificationServiceProvider =
    Provider<NotificationService>((ref) => throw UnimplementedError('override in main'));
final paramsRepositoryProvider =
    Provider<ParamsRepository>((ref) => throw UnimplementedError('override in main'));

final sessionProvider = ChangeNotifierProvider<AppSession>((ref) => throw UnimplementedError('override in main'));
final connectivityProvider =
    ChangeNotifierProvider<ConnectivityService>((ref) => throw UnimplementedError('override in main'));
final entitlementsProvider =
    ChangeNotifierProvider<EntitlementsService>((ref) => throw UnimplementedError('override in main'));
final syncEngineProvider = ChangeNotifierProvider<SyncEngine>((ref) => throw UnimplementedError('override in main'));

/// « Update the app » state (MS-05): the gate of the API client (the one its 426 interceptor closes), so that the
/// pill, the banner, the update screen and AlertActions read ONE instance, in the app ([VersionGate.shared], the
/// client default, also used by the sync engine and the router) and in tests (the gate of the fake client). A plain
/// Provider, not a ChangeNotifierProvider: the gate outlives the scope and must never be disposed by it (listen
/// with ListenableBuilder).
final versionGateProvider = Provider<VersionGate>((ref) => ref.watch(apiClientProvider).versionGate);

final Provider<FarmRepository> repositoryProvider =
    Provider<FarmRepository>((ref) => FarmRepository(ref.watch(localDbProvider), gate: ref.watch(writeGateProvider)));

/// Local write gate per farm (MS-02): current entitlements, user of the session, `entitlement_policy` of the active
/// resolution. Read at each call, never cached. API: apps/mobile/README.md « Droits et lecture seule ».
final Provider<WriteGate> writeGateProvider = Provider<WriteGate>((ref) => WriteGate(
      state: () => ref.read(entitlementsProvider).state,
      db: ref.watch(localDbProvider),
      userId: () => ref.read(sessionProvider).userId,
      packAllowedActions: () => WriteGate.policyActions(ref.read(resolutionProvider).valueOrNull),
      events: ref.watch(readOnlyEventsProvider),
      provisionalDeadline: () => _provisionalDeadline(ref),
    ));

/// MS-04: end of the write window of a provisional account (creation date + `duration_days` of the `trial` object of
/// the active resolution, bundled packs included). Packs not resolved yet: no bound (never blocks before loading). No
/// `trial` object for the country: the window ends with the creation day (Q-MOBFIN-01).
DateTime? _provisionalDeadline(Ref ref) {
  final session = ref.read(sessionProvider);
  if (!session.provisional) return null;
  final res = ref.read(resolutionProvider).valueOrNull;
  if (res == null) return null;
  return provisionalDeadline(session.provisionalCreatedOn ?? Dates.today(), trialDurationDays(res.ofKind('trial')) ?? 0);
}

// ---------------------------------------------------------------------------
// Reactivity: any DB write bumps the revision; data providers watch it.

class DbRevision extends Notifier<int> {
  @override
  int build() {
    final db = ref.watch(localDbProvider);
    final sub = db.changes.listen((_) => state = state + 1);
    ref.onDispose(sub.cancel);
    return 0;
  }
}

final dbRevisionProvider = NotifierProvider<DbRevision, int>(DbRevision.new);

String _requireFarmId(Ref ref) {
  final id = ref.watch(sessionProvider.select((s) => s.farmId));
  if (id == null) throw StateError('no active farm');
  return id;
}

final currentFarmProvider = FutureProvider<Farm?>((ref) async {
  ref.watch(dbRevisionProvider);
  final id = ref.watch(sessionProvider.select((s) => s.farmId));
  if (id == null) return null;
  return ref.read(repositoryProvider).farm(id);
});

/// Resolved parameters for the active farm (falls back to the session speculations
/// while the farm row is being created).
final resolutionProvider = FutureProvider<Resolution>((ref) async {
  ref.watch(dbRevisionProvider.select((v) => v)); // packs table changes too
  final farm = await ref.watch(currentFarmProvider.future);
  final session = ref.read(sessionProvider);
  final params = ref.read(paramsRepositoryProvider);
  return params.resolve(
    country: farm?.country ?? '',
    speculations: farm?.speculations ?? session.speculations,
    organisationId: farm?.organisationId,
    farmId: farm?.id ?? session.farmId, // last manifest of the farm (ENGINES.md §4.6): pinned versions, its org pack
  );
});

/// Species of the active farm's subjects (ENGINES.md §4.3, R-SPEC-8): its resolution, speculations and
/// the packs of its last manifest (§4.6, fallback filieres of `entityOf`). `species.of(subject)`,
/// `species.entity('dog')`, `species.forType('batch', column: ...)`, `species.paramVersionFor(type)`.
/// Not rebuilt on every DB write: the same instance is kept while the resolution instance is the same
/// (`ParamsRepository` caches it until packs or the farm manifest change), so the manifest is not re-read
/// and an unknown species is logged once per type.
final subjectSpeciesProvider = FutureProvider<SubjectSpecies>((ref) async {
  final res = await ref.watch(resolutionProvider.future);
  final farm = await ref.watch(currentFarmProvider.future);
  final session = ref.read(sessionProvider);
  final farmId = farm?.id ?? session.farmId;
  final speculations = farm?.speculations ?? session.speculations;
  final memo = ref.read(_subjectSpeciesMemoProvider);
  final last = memo.last;
  if (last != null && identical(last.resolution, res) && memo.farmId == farmId && listEquals(last.speculations, speculations)) {
    return last;
  }
  final built = SubjectSpecies(
    resolution: res,
    speculations: speculations,
    available: await ref.read(paramsRepositoryProvider).availableFor(farmId),
  );
  memo
    ..last = built
    ..farmId = farmId;
  return built;
});

class _SubjectSpeciesMemo {
  SubjectSpecies? last;
  String? farmId;
}

final _subjectSpeciesMemoProvider = Provider<_SubjectSpeciesMemo>((ref) => _SubjectSpeciesMemo());

final subjectsProvider = FutureProvider<List<Subject>>((ref) async {
  ref.watch(dbRevisionProvider);
  return ref.read(repositoryProvider).subjects(_requireFarmId(ref));
});

final batchesProvider = FutureProvider<List<Batch>>((ref) async {
  ref.watch(dbRevisionProvider);
  return ref.read(repositoryProvider).batches(_requireFarmId(ref));
});

final dogsProvider = FutureProvider<List<Dog>>((ref) async {
  ref.watch(dbRevisionProvider);
  return ref.read(repositoryProvider).dogs(_requireFarmId(ref));
});

final healthEventsProvider = FutureProvider<List<HealthEvent>>((ref) async {
  ref.watch(dbRevisionProvider);
  return ref.read(repositoryProvider).healthEvents(_requireFarmId(ref));
});

final tasksProvider = FutureProvider<List<TaskItem>>((ref) async {
  ref.watch(dbRevisionProvider);
  return ref.read(repositoryProvider).tasks(_requireFarmId(ref));
});

/// All open reminders of the farm, merged (engine + server + overrides).
final remindersProvider = FutureProvider<List<ReminderView>>((ref) async {
  ref.watch(dbRevisionProvider);
  final farmId = _requireFarmId(ref);
  final repo = ref.read(repositoryProvider);
  final res = await ref.watch(resolutionProvider.future);
  final species = await ref.watch(subjectSpeciesProvider.future);
  final subjects = await repo.subjects(farmId);
  final events = await repo.healthEvents(farmId);
  final server = await repo.serverReminders(farmId);
  final overrides = await repo.reminderOverrides();
  return ReminderService.build(
    res: res,
    species: species,
    subjects: subjects,
    events: events,
    serverReminders: server,
    overrides: overrides,
    today: Dates.today(),
  );
});

final alertsProvider = FutureProvider<List<Map<String, dynamic>>>((ref) async {
  ref.watch(dbRevisionProvider);
  return ref.read(repositoryProvider).alerts(_requireFarmId(ref));
});

final pendingSyncProvider = Provider<int>((ref) => ref.watch(syncEngineProvider).pending);

/// Entries typed on this phone and not accepted by the server yet: pending + held (revue B1). For the sign-out warning
/// and the update screen: held entries are lost by a sign-out too.
final unsentSyncProvider = Provider<int>((ref) {
  final sync = ref.watch(syncEngineProvider);
  return sync.pending + sync.held;
});

// ---------------------------------------------------------------------------
// Services for the screens, lot P1.4 mobfin (lib/core/README.md). Built from the singletons above: main.dart has
// nothing to wire. Widget tests override them with fakes.

/// Central read-only signal (refusals of the local gate and 403 SUB-READ-ONLY of direct calls): listen to it instead
/// of catching ReadOnlyException in each screen.
final readOnlyEventsProvider = Provider<ReadOnlyEvents>((ref) => ReadOnlyEvents.shared);

/// Writes waiting for payment (MS-03, MS-06), oldest first; rebuilt on every outbox change.
final heldEntriesProvider = FutureProvider<List<HeldEntry>>((ref) async {
  ref.watch(dbRevisionProvider);
  final rows = await ref.read(localDbProvider).heldEntries();
  return [for (final r in rows) HeldEntry.fromOutbox(r)];
});

/// Queued actions the server keeps failing (5xx past 8 failures and 24 h, revue C2): still queued and tried at every
/// cycle, never rejected; listed so the farmer sees them (Settings).
final stuckActionsProvider = FutureProvider<List<OutboxEntry>>((ref) async {
  ref.watch(dbRevisionProvider);
  ref.watch(syncEngineProvider.select((s) => s.stuck));
  return ref.read(syncEngineProvider).stuckActions();
});

/// Number of writes waiting for payment.
final heldCountProvider = FutureProvider<int>((ref) async {
  ref.watch(dbRevisionProvider);
  return ref.read(localDbProvider).heldCount();
});

/// `POST /v1/me/trial` (MS-07): online only, applies the v2 token, releases held writes.
final trialClientProvider = Provider<TrialClient>((ref) => TrialClient(
      api: ref.watch(apiClientProvider),
      entitlements: ref.read(entitlementsProvider),
      connectivity: ref.read(connectivityProvider),
      onRightsChanged: () => ref.read(syncEngineProvider).rightsChanged(),
    ));

/// Password sign-in, password creation, address, deletion (D-13, MOB-MDP-01).
final passwordAuthClientProvider = Provider<PasswordAuthClient>((ref) => PasswordAuthClient(
      api: ref.watch(apiClientProvider),
      tokens: ref.watch(tokenStoreProvider),
      session: ref.read(sessionProvider),
      entitlements: ref.read(entitlementsProvider),
      connectivity: ref.read(connectivityProvider),
      params: ref.read(paramsRepositoryProvider),
      onSignedIn: () => ref.read(syncEngineProvider).sync(manual: true),
      usage: UsageRecorder.of(ref.watch(localDbProvider)),
    ));

/// Acknowledgement of the purge notice (ME-04): once per run, queued offline.
final purgeNoticeClientProvider = Provider<PurgeNoticeClient>((ref) => PurgeNoticeClient(
      api: ref.watch(apiClientProvider),
      db: ref.watch(localDbProvider),
      connectivity: ref.read(connectivityProvider),
    ));

/// Pending purge notice of the account (MS-09, `purge_notice` of `GET /v1/me`, inscription-essai 0.5.0), or null. The
/// value is the last one read by the sync engine, kept in kv: available offline at each opening, null as soon as `/me`
/// answers null, and after a sign-out. Emits only when the notice changes (a kv write elsewhere emits nothing). Screens
/// read `ref.watch(purgeNoticeProvider).valueOrNull` (loading = no notice yet: nothing shown, nothing acknowledged).
final purgeNoticeProvider = StreamProvider<PurgeNoticeView?>((ref) async* {
  final db = ref.watch(localDbProvider);
  final source = PurgeNoticeSource(db);
  // Subscribed before the first read: a write between the read and the subscription is not missed.
  final kvChanges = db.changes.where((t) => t == 'kv');
  final queue = StreamController<void>();
  final sub = kvChanges.listen((_) => queue.add(null));
  ref.onDispose(() {
    unawaited(sub.cancel());
    unawaited(queue.close());
  });
  var last = await source.read();
  yield last;
  await for (final _ in queue.stream) {
    final next = await source.read();
    if (next == last) continue;
    last = next;
    yield next;
  }
});

/// Usage events of the screens with the off switch (EF-ANA-01, ME-05) ; `setEnabled` also queues the server opt-out
/// (`PATCH /v1/me {analytics_opt_out}`, MS-08). The buffer is shared with the socle events ([UsageRecorder.of]) and sent
/// by the sync engine after each successful cycle (the flush registered here joins the same single request).
final analyticsProvider = ChangeNotifierProvider<AnalyticsService>((ref) {
  final service = AnalyticsService(db: ref.watch(localDbProvider), api: ref.watch(apiClientProvider));
  unawaited(service.load());
  final sync = ref.read(syncEngineProvider); // read: the engine notifies at every cycle, the service must survive it
  Future<void> flush() => service.flush();
  sync.afterSyncTasks.add(flush);
  ref.onDispose(() => sync.afterSyncTasks.remove(flush));
  return service;
});
