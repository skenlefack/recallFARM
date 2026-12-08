// Widget-test harness: in-memory fakes of the socle services (no plugin, no
// network, no SQLCipher). Business logic stays in the real engines/repositories;
// only the I/O edges are faked.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/data/species.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/params/resolution.dart';
import 'package:recallfarm/core/session/session.dart';
import 'package:recallfarm/core/sync/connectivity_service.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';
import 'package:recallfarm/core/theme/app_theme.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/version/version_gate.dart';

const kFarmId = '11111111-1111-4111-8111-111111111111';
const kUserId = '22222222-2222-4222-8222-222222222222';

/// In-memory LocalDb: tables of JSON rows + kv. Unused methods fail loudly.
class FakeDb implements LocalDb {
  final Map<String, List<Map<String, dynamic>>> tables = {};
  final Map<String, String> kv = {};
  final List<(String, String, Map<String, dynamic>?)> queued = [];
  final StreamController<String> _changes = StreamController<String>.broadcast();

  @override
  Stream<String> get changes => _changes.stream;

  void seed(String table, List<Map<String, dynamic>> rows) => tables[table] = [for (final r in rows) {...r}];

  @override
  Future<List<Map<String, Object?>>> packs() async => [
        for (final r in tables['param_packs'] ?? const <Map<String, dynamic>>[]) {...r}
      ];

  @override
  Future<String?> getKv(String key) async => kv[key];

  @override
  Future<void> setKv(String key, String? value, {bool notify = true}) async {
    if (value == null) {
      kv.remove(key);
    } else {
      kv[key] = value;
    }
    // Like LocalDb: a kv write bumps the revision, so a provider that rebuilds itself after writing is visible in tests.
    if (notify) _changes.add('kv');
  }

  /// All or nothing, like `LocalDb.setKvAll` (one SQLite transaction).
  @override
  Future<void> setKvAll(Map<String, String?> entries) async {
    for (final e in entries.entries) {
      await setKv(e.key, e.value);
    }
  }

  @override
  Future<Map<String, dynamic>?> getKvJson(String key) async {
    final v = kv[key];
    return v == null ? null : jsonDecode(v) as Map<String, dynamic>;
  }

  @override
  Future<void> setKvJson(String key, Object? value, {bool notify = true}) => setKv(key, value == null ? null : jsonEncode(value), notify: notify);

  @override
  Future<Map<String, dynamic>?> get(String table, String id) async {
    for (final r in tables[table] ?? const <Map<String, dynamic>>[]) {
      if (r['id'] == id) return {...r};
    }
    return null;
  }

  @override
  Future<List<Map<String, dynamic>>> list(
    String table, {
    String? farmId,
    String? subjectId,
    String? dateFrom,
    String? dateTo,
    bool includeDeleted = false,
    String orderBy = 'date_key DESC, updated_at DESC',
    int? limit,
  }) async {
    final out = [
      for (final r in tables[table] ?? const <Map<String, dynamic>>[])
        if ((farmId == null || r['farm_id'] == farmId) &&
            (subjectId == null || r['subject_id'] == subjectId) &&
            (includeDeleted || r['deleted_at'] == null))
          {...r}
    ];
    return limit == null ? out : out.take(limit).toList();
  }

  @override
  Future<Map<String, dynamic>> saveLocal(String table, Map<String, dynamic> input) async {
    final rows = tables.putIfAbsent(table, () => []);
    final id = (input['id'] ?? 'gen-${rows.length}').toString();
    final saved = {...input, 'id': id};
    rows.removeWhere((r) => r['id'] == id);
    rows.add(saved);
    _changes.add(table);
    return saved;
  }

  @override
  Future<void> applyRemote(String table, Map<String, dynamic> remote, {required int syncVersion, bool deleted = false}) async {
    final rows = tables.putIfAbsent(table, () => []);
    final id = remote['id'].toString();
    rows.removeWhere((r) => r['id'] == id);
    rows.add({...remote, 'sync_version': syncVersion, if (deleted) 'deleted_at': '2026-01-01T00:00:00Z'});
    _changes.add(table);
  }

  @override
  Future<void> queueAction(String method, String path, [Map<String, dynamic>? body]) async {
    queued.add((method, path, body));
  }

  /// Both writes or neither, like `LocalDb.setKvAndQueueAction` (one SQLite transaction).
  @override
  Future<void> setKvAndQueueAction(String key, String? value, String method, String path,
      [Map<String, dynamic>? body]) async {
    await setKv(key, value);
    queued.add((method, path, body));
  }

  @override
  Future<int> pendingCount() async => queued.length;

  @override
  Future<List<OutboxEntry>> pendingActions() async => [
        for (var i = 0; i < queued.length; i++)
          OutboxEntry(
            seq: i,
            entity: '_action',
            entityId: 'a$i',
            op: 'call',
            clientRev: 0,
            payload: {'method': queued[i].$1, 'path': queued[i].$2, if (queued[i].$3 != null) 'body': queued[i].$3},
            attempts: 0,
            status: 'pending',
          ),
      ];

  final List<OutboxEntry> rejected = [];

  /// Entries held by the server while read-only (MS-03, MS-06).
  final List<OutboxEntry> held = [];

  @override
  Future<List<OutboxEntry>> heldEntries() async => [...held];

  @override
  Future<int> heldCount() async => held.length;

  /// Holds the outbox entry [seq] (MS-03): kept with its reason, never sent.
  @override
  Future<void> markHeld(int seq, String? reason) async {
    if (seq < 0 || seq >= queued.length) return;
    final q = queued.removeAt(seq); // out of the queue: never sent while held
    held.add(OutboxEntry(
      seq: seq,
      entity: '_action',
      entityId: 'a$seq',
      op: 'call',
      clientRev: 0,
      payload: {'method': q.$1, 'path': q.$2, if (q.$3 != null) 'body': q.$3},
      attempts: 0,
      status: 'held',
      lastError: reason,
    ));
  }

  /// Puts held entries back in the queue (all, or [seqs]); returns how many.
  @override
  Future<int> releaseHeld({Iterable<int>? seqs}) async {
    final keep = seqs?.toSet();
    final before = held.length;
    held.removeWhere((e) => keep == null || keep.contains(e.seq));
    if (before != held.length) _changes.add('outbox');
    return before - held.length;
  }
  int retried = 0;

  @override
  Future<List<OutboxEntry>> rejectedEntries() async => [...rejected];

  @override
  Future<void> retryRejected() async {
    retried++;
    rejected.clear();
  }

  @override
  dynamic noSuchMethod(Invocation invocation) =>
      throw UnimplementedError('FakeDb.${invocation.memberName} not faked');
}

typedef ApiHandler = FutureOr<Map<String, dynamic>> Function(String method, String path, Object? body);

/// Records every call; [handler] answers or throws ApiException.
class FakeApi implements ApiClient {
  FakeApi(this.handler);
  ApiHandler handler;
  final List<(String, String, Object?)> calls = [];

  int count(String method, String path) => calls.where((c) => c.$1 == method && c.$2 == path).length;

  Future<Map<String, dynamic>> _call(String m, String p, Object? b) async {
    calls.add((m, p, b));
    return await handler(m, p, b);
  }

  @override
  Future<Map<String, dynamic>> get(String path, {Map<String, dynamic>? query, bool noAuth = false}) =>
      _call('GET', path, query);

  @override
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async =>
      ApiClient.asList(await _call('GET', path, query));

  @override
  Future<Map<String, dynamic>> post(String path, [Object? body, bool noAuth = false]) => _call('POST', path, body);

  @override
  Future<Map<String, dynamic>> patch(String path, Object? body) => _call('PATCH', path, body);

  @override
  Future<Map<String, dynamic>> delete(String path, [Object? body]) => _call('DELETE', path, body);

  @override
  Future<Map<String, dynamic>> send(String method, String path, [Object? body]) => _call(method, path, body);

  /// Queued action replayed with `X-RF-Replay: 1` (MS-06); recorded in [replays], answered by [handler].
  final List<(String, String)> replays = [];

  @override
  Future<Map<String, dynamic>> replay(String method, String path, [Object? body]) {
    replays.add((method, path));
    return _call(method, path, body);
  }

  /// POST with its status: [statusFor] gives it (default 200).
  int Function(String path) statusFor = (_) => 200;

  @override
  Future<ApiResponse> postResponse(String path, [Object? body]) async =>
      ApiResponse(statusFor(path), await _call('POST', path, body));

  @override
  String language = 'fr';

  /// « Update the app » state of this client (MS-05); a fresh one per fake, never [VersionGate.shared].
  @override
  final VersionGate versionGate = VersionGate(currentVersion: '0.2.0');

  @override
  dynamic noSuchMethod(Invocation invocation) =>
      throw UnimplementedError('FakeApi.${invocation.memberName} not faked');
}

ApiException offlineError() => ApiException(code: 'NETWORK', message: 'network');

class FakeConnectivity extends ChangeNotifier implements ConnectivityService {
  FakeConnectivity({this.isOnline = true});
  bool isOnline;
  void set(bool v) {
    isOnline = v;
    notifyListeners();
  }

  @override
  bool get online => isOnline;
  @override
  bool get osOnline => isOnline;
  @override
  String get kind => isOnline ? 'wifi' : '';
  @override
  Future<void> start() async {}
  @override
  void reportFailure() {}
  @override
  void reportSuccess() {}
  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError('${invocation.memberName}');
}

/// Default rights of the widget tests: the shape a server without the trial still sends (TRIAL_ENFORCEMENT=off,
/// status `gratuit`, legacy token, never read-only), as before MS-01; the goldens keep showing the current plan.
const kLegacyFreeState =
    EntitlementState(plan: 'decouverte', features: {}, quotas: {}, status: 'gratuit', verified: true, legacy: true);

class FakeEntitlements extends ChangeNotifier implements EntitlementsService {
  FakeEntitlements([EntitlementState? s]) : _state = s ?? kLegacyFreeState;
  final EntitlementState _state;
  final List<Map<String, dynamic>?> updates = [];

  @override
  EntitlementState get state => _state;
  @override
  bool has(String feature) => _state.has(feature);
  @override
  Future<void> update(Map<String, dynamic>? entitlements) async {
    updates.add(entitlements);
    notifyListeners();
  }

  int cleared = 0;
  List<int>? key;

  @override
  List<int>? get publicKey => key;

  @override
  Future<void> setPublicKey(List<int> k, {String? kid}) async => key = k;

  @override
  bool get needsKeyRefresh => false;

  @override
  Future<void> clear() async => cleared++;

  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError('${invocation.memberName}');
}

class FakeSession extends ChangeNotifier implements AppSession {
  @override
  List<String> speculations = const ['volaille', 'canin'];
  @override
  String? userId = kUserId;
  @override
  String? phone = '+237690000001';
  @override
  String? name = 'Awa';
  @override
  bool provisional = false;
  @override
  bool consentsDone = true;
  @override
  String? farmId = kFarmId;

  /// Local creation day of a provisional account (MS-04).
  @override
  String? provisionalCreatedOn;

  /// Simulates an interruption (app killed) at `setFarm`.
  bool failSetFarm = false;

  /// Switches the active farm and notifies listeners (what `AppSession.setFarm` does).
  void switchFarm(String? id) {
    farmId = id;
    notifyListeners();
  }

  @override
  String language = 'fr';
  @override
  String deviceId = 'dev';
  @override
  List<String> platformRoles = const [];
  @override
  List<Map<String, dynamic>> memberships = const [];
  @override
  bool get isAuthenticated => true;
  @override
  OnboardingStage get stage => stageOf?.call(this) ?? OnboardingStage.ready;

  /// Stage computed from the fake's state (journeys through the real router); ready when unset.
  OnboardingStage Function(FakeSession s)? stageOf;

  final List<String> languages = [];
  int signedOut = 0;
  final List<String> farms = [];
  final List<Map<String, Object?>> signedInWith = [];
  final List<Map<String, Object?>> provisionalWith = [];
  final List<Map<String, dynamic>> appliedMe = [];

  @override
  Future<void> signedIn({required String userId, required String phone, String? name, String? language}) async {
    signedInWith.add({'userId': userId, 'phone': phone, 'name': name, 'language': language});
    this.userId = userId;
    this.phone = phone;
    notifyListeners();
  }

  @override
  Future<void> createProvisional({required String phone, String? name}) async {
    provisionalWith.add({'phone': phone, 'name': name});
    provisional = true;
    notifyListeners();
  }

  @override
  Future<void> applyMe(Map<String, dynamic> me) async => appliedMe.add(me);

  int consentsDoneCalls = 0;

  @override
  Future<void> setConsentsDone() async {
    consentsDone = true;
    consentsDoneCalls++;
    notifyListeners();
  }

  final List<List<String>> speculationsSet = [];

  @override
  Future<void> setSpeculations(List<String> value) async {
    speculations = value;
    speculationsSet.add(value);
    notifyListeners();
  }

  /// Database of the rig: `setFarm(clearKv:)` erases those keys with the farm, all or nothing (one transaction).
  FakeDb? db;

  @override
  Future<void> setFarm(String id, {List<String> clearKv = const []}) async {
    if (failSetFarm) throw StateError('killed before setFarm completed');
    farmId = id;
    farms.add(id);
    for (final k in clearKv) {
      db?.kv.remove(k);
    }
    notifyListeners();
  }

  int farmCleared = 0;

  @override
  Future<void> clearFarm() async {
    farmId = null;
    farmCleared++;
    notifyListeners();
  }

  @override
  Future<void> setLanguage(String lang) async {
    language = lang;
    languages.add(lang);
    notifyListeners();
  }

  /// Held entries refused by [signOut] (like `AppSession`: `HeldEntriesNotDiscarded`, nothing erased).
  int heldOnPhone = 0;
  int signedOutDiscarding = 0;

  @override
  Future<void> signOut() async {
    if (heldOnPhone > 0) throw HeldEntriesNotDiscarded(heldOnPhone);
    signedOut++;
  }

  /// `confirmed` of each call (how many held entries the dialog showed).
  final List<int?> discardConfirmed = [];

  /// Like `AppSession.signOutDiscardingHeld`: more held entries than [confirmed] -> refused, nothing erased.
  @override
  Future<void> signOutDiscardingHeld({int? confirmed}) async {
    discardConfirmed.add(confirmed);
    if (confirmed != null && heldOnPhone > confirmed) throw HeldEntriesNotDiscarded(heldOnPhone);
    heldOnPhone = 0;
    signedOutDiscarding++;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError('${invocation.memberName}');
}

class FakeSync extends ChangeNotifier implements SyncEngine {
  @override
  int pending = 0;
  @override
  FarmRevocation? lastRevocation;
  @override
  SyncPhase phase = SyncPhase.idle;
  @override
  DateTime? lastSyncAt;
  @override
  String? lastError;
  @override
  int conflictsMerged = 0;

  /// Entries held while read-only (MS-03) and calls of [rightsChanged].
  @override
  int held = 0;
  int rightsChangedCalls = 0;

  @override
  Future<void> rightsChanged() async => rightsChangedCalls++;

  @override
  int get unsent => pending + held;

  /// Actions failing on the server for more than 24 h, still queued (revue C2 of the socle).
  @override
  int stuck = 0;
  final List<OutboxEntry> stuckEntries = [];

  @override
  Future<List<OutboxEntry>> stuckActions() async => [...stuckEntries];

  @override
  final List<Future<void> Function()> afterSyncTasks = [];
  final List<bool> syncCalls = [];
  @override
  Future<bool> sync({bool manual = false}) async {
    syncCalls.add(manual);
    return true;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError('${invocation.memberName}');
}

const kOrgId = '55555555-0000-4000-8000-000000000001';
const kOrgId2 = '55555555-0000-4000-8000-000000000002';

/// `GET /me` membership of an organisation (organisation_id, organisation_name, role).
Map<String, dynamic> orgMembership([String id = kOrgId, String name = 'Coopérative de Mfou']) =>
    {'organisation_id': id, 'organisation_name': name, 'role': 'membre'};

/// The bundled packs (real ones), as available on a phone without manifest.
List<ParamPack> bundledPacks() => [
      for (final n in const ['global.core', 'filiere.volaille', 'filiere.canin', 'pays.CM'])
        ParamPack.fromJson(jsonDecode(File('assets/packs/$n.json').readAsStringSync()) as Map<String, dynamic>),
    ];

/// Species of the subjects of a farm with these speculations (bundled packs).
SubjectSpecies speciesFor(List<String> speculations) => SubjectSpecies(
      resolution: loadResolution(speculations: speculations),
      speculations: speculations,
      available: bundledPacks(),
    );

Resolution loadResolution({
  String country = 'CM',
  List<String> speculations = const ['volaille', 'canin'],
  List<ParamPack>? packs,
}) {
  packs ??= bundledPacks();
  final selected = Resolver.selectPacks(packs, FarmScope(country: country, speculations: speculations));
  return Resolver.resolve(selected);
}

Map<String, dynamic> farmRow() => {
      'id': kFarmId,
      'name': 'Ferme de test',
      'country': 'CM',
      'currency': 'XAF',
      'speculations': ['volaille', 'canin'],
      'created_at': '2026-01-01T00:00:00Z',
    };

class Rig {
  /// [speculations]: those of the farm row, of the session and of the resolution (default `volaille` + `canin`).
  Rig({
    this.resolutionError = false,
    FakeDb? db,
    FakeApi? api,
    bool online = true,
    EntitlementState? entitlements,
    Map<String, dynamic>? farm,
    List<String> speculations = const ['volaille', 'canin'],
    this.packs,
  })  : db = db ?? FakeDb(),
        resolution = loadResolution(speculations: speculations, packs: packs),
        api = api ?? FakeApi((m, p, b) => throw offlineError()),
        connectivity = FakeConnectivity(isOnline: online),
        entitlements = FakeEntitlements(entitlements),
        session = FakeSession()..speculations = speculations,
        sync = FakeSync() {
    session.db = this.db;
    this.db.seed('farms', [farm ?? {...farmRow(), 'speculations': speculations}]);
    this.db.kv['consents_synced'] = '1'; // normal state: consents read from the server once
  }

  final FakeDb db;
  final FakeApi api;
  final FakeConnectivity connectivity;
  final FakeEntitlements entitlements;
  final FakeSession session;
  final FakeSync sync;
  final Resolution resolution;
  final bool resolutionError;

  /// Packs of the farm's `lastManifest` instead of the bundled ones (synthetic species in tests): the resolution
  /// and the species provider are built from them, `speculations` select among them.
  final List<ParamPack>? packs;

  /// Extra provider overrides of a test (applied last).
  final List<Override> extraOverrides = [];

  List<Override> get overrides => [
        localDbProvider.overrideWithValue(db),
        paramsRepositoryProvider.overrideWithValue(ParamsRepository(db, api)),
        apiClientProvider.overrideWithValue(api),
        sessionProvider.overrideWith((ref) => session),
        connectivityProvider.overrideWith((ref) => connectivity),
        entitlementsProvider.overrideWith((ref) => entitlements),
        syncEngineProvider.overrideWith((ref) => sync),
        resolutionProvider.overrideWith((ref) async => resolutionError ? throw StateError('packs') : resolution),
        if (packs != null)
          subjectSpeciesProvider.overrideWith((ref) async => SubjectSpecies(
                resolution: await ref.watch(resolutionProvider.future),
                speculations: session.speculations,
                available: packs!,
              )),
        ...extraOverrides,
      ];
}

/// Pumps [screen] in a sized surface with the real theme, French locale and
/// the given text scale (default 1.3, the accessibility target).
Future<void> pumpScreen(
  WidgetTester tester,
  Widget screen,
  Rig rig, {
  Size size = const Size(360, 640),
  double textScale = 1.3,
  Locale locale = const Locale('fr'),
  bool debugBanner = true,
  bool bundledFonts = false,
}) async {
  // Screenshots (docs) load the shipped fonts and render with them; tests use the test font.
  RfType.useBundledFonts = bundledFonts;
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    ProviderScope(
      overrides: rig.overrides,
      child: MaterialApp(
        debugShowCheckedModeBanner: debugBanner,
        theme: AppTheme.dark(),
        locale: locale,
        supportedLocales: const [Locale('fr'), Locale('en')],
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        builder: (context, c) => MediaQuery(
          data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(textScale)),
          child: c!,
        ),
        home: Material(color: AppTheme.dark().scaffoldBackgroundColor, child: screen),
      ),
    ),
  );
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 50));
}
