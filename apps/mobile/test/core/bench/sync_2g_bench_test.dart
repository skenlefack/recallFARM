// Bench « 500 changements en 2G » (P0.1, cible de l'agent mobile-socle : < 10 s).
//
// Runs on the HOST (flutter test, Dart VM), not on a device: the real SyncEngine,
// ApiClient (dio, gzip) and LocalDb (same SQL, SQLite FFI) talk to a real API
// through [ThrottleProxy], a deterministic 2G link (rate per direction + latency,
// one radio shared by all connections). Unlike `adb emu network speed edge`, the
// result does not depend on the emulator or the host load, so before/after
// comparisons are meaningful. The figures are LOWER BOUNDS: TLS is modelled
// (not real), no radio wake-up, no packet loss, a PC CPU instead of a 2 GB phone
// (the client part must be measured on a device, D-10). Protocol:
// apps/mobile/README.md (Mesures).
//
//   flutter test test/core/bench/sync_2g_bench_test.dart \
//     --dart-define=BENCH_API=http://127.0.0.1:9781/v1 [--dart-define=BENCH_PROFILE=edge|gprs|none] \
//     [--dart-define=BENCH_N=500] [--dart-define=BENCH_RUNS=3]
//
// Without BENCH_API the test is skipped (no API, no measure).
import 'dart:convert';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/data/repository.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/session/session.dart';
import 'package:recallfarm/core/sync/connectivity_service.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/core/util/ids.dart';
import 'package:sqflite_common_ffi/sqflite_ffi.dart';

import '../../../integration_test/support/throttle_proxy.dart';

const String kApi = String.fromEnvironment('BENCH_API');
const String kProfile = String.fromEnvironment('BENCH_PROFILE', defaultValue: 'edge');
const int kN = int.fromEnvironment('BENCH_N', defaultValue: 500);
const int kRuns = int.fromEnvironment('BENCH_RUNS', defaultValue: 3);

/// One HTTP exchange as seen through the proxy (requests are sequential).
class _Exchange {
  _Exchange(this.label, this.ms, this.wire, this.serverMs);
  final String label;
  final int ms;
  final ProxyCounters wire;
  final int serverMs;
  Map<String, Object> toJson() => {'req': label, 'ms': ms, 'up_B': wire.up, 'down_B': wire.down, 'server_ms': serverMs};
}

/// Times every request and reads the proxy counters around it.
class _Recorder extends Interceptor {
  _Recorder(this.proxy);
  final ThrottleProxy proxy;
  final exchanges = <_Exchange>[];

  @override
  void onRequest(RequestOptions options, RequestInterceptorHandler handler) {
    options.extra['t0'] = DateTime.now();
    options.extra['c0'] = proxy.counters;
    proxy.beginExchange();
    handler.next(options);
  }

  void _done(RequestOptions o, int? status) {
    final t0 = o.extra['t0'] as DateTime?;
    final c0 = o.extra['c0'] as ProxyCounters?;
    if (t0 == null || c0 == null) return;
    final n = o.data is Map && (o.data as Map)['changes'] is List ? ' n=${((o.data as Map)['changes'] as List).length}' : '';
    final nz = o.extra['jsonBody'] is Map && (o.extra['jsonBody'] as Map)['changes'] is List
        ? ' n=${((o.extra['jsonBody'] as Map)['changes'] as List).length}'
        : n;
    exchanges.add(_Exchange('${o.method} ${o.uri.path}$nz -> $status', DateTime.now().difference(t0).inMilliseconds,
        proxy.counters - c0, proxy.lastServerMs));
  }

  @override
  void onResponse(Response<dynamic> response, ResponseInterceptorHandler handler) {
    _done(response.requestOptions, response.statusCode);
    handler.next(response);
  }

  @override
  void onError(DioException err, ErrorInterceptorHandler handler) {
    _done(err.requestOptions, err.response?.statusCode);
    handler.next(err);
  }
}

class _Stack {
  _Stack(this.db, this.session, this.tokens, this.entitlements);
  final LocalDb db;
  final AppSession session;
  final TokenStore tokens;
  final EntitlementsService entitlements;

  SyncEngine engine(ApiClient api) => SyncEngine(
        db: db,
        api: api,
        session: session,
        connectivity: ConnectivityService(),
        params: ParamsRepository(db, api),
        entitlements: entitlements,
      );
}

Future<_Stack> _stack() async {
  sqfliteFfiInit();
  final raw = await databaseFactoryFfi.openDatabase(inMemoryDatabasePath,
      options: OpenDatabaseOptions(singleInstance: false));
  final db = await LocalDb.forTesting(raw);
  final tokens = TokenStore();
  final session = AppSession(db, tokens);
  await session.load();
  final entitlements = EntitlementsService(db);
  await entitlements.load();
  return _Stack(db, session, tokens, entitlements);
}

Future<void> _signIn(ApiClient api, _Stack s, String phone) async {
  final req = await api.post('/auth/otp/request', {'phone': phone}, true);
  final r = await api.post('/auth/otp/verify', {'phone': phone, 'code': req['dev_code']}, true);
  final t = r['tokens'] is Map ? r['tokens'] as Map : r;
  await s.tokens.save(access: (t['access_token'] ?? t['access']).toString(), refresh: (t['refresh_token'] ?? t['refresh'])?.toString());
  final user = r['user'] is Map ? r['user'] as Map : const {};
  await s.session.signedIn(userId: (user['id'] ?? '').toString(), phone: phone);
}

String _phone(int run) {
  final n = (DateTime.now().millisecondsSinceEpoch ~/ 10 + run) % 10000000;
  return '+2376${(90000000 + n).toString().substring(0, 8)}';
}

/// Country of the bench farm (CM): Africa/Douala = UTC+1, no daylight saving.
/// Fixed here as long as the country pack carries no `timezone` (Q-SYNC-05).
const Duration kCountryUtcOffset = Duration(hours: 1);

/// Wall clock of the country. Business dates (Dates.today) follow it; the local
/// timestamps (Dates.nowIso) are shifted by the same offset, which the server
/// ignores (it sets created_at / updated_at itself).
DateTime countryNow() => DateTime.now().toUtc().add(kCountryUtcOffset);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() => Dates.clock = countryNow);
  tearDown(() => Dates.clock = DateTime.now);
  // flutter_test answers every HttpClient request with 400: this bench needs the real network.
  HttpOverrides.global = null;
  FlutterSecureStorage.setMockInitialValues({});

  final uri = Uri.tryParse(kApi);
  test('Synchro de $kN changements en 2G simulee ($kProfile) : file videe, aucune perte', () async {
    final profile = LinkProfile.byName(kProfile);
    final runs = <Map<String, Object>>[];
    for (var run = 0; run < kRuns; run++) {
      final proxy = ThrottleProxy(upstreamHost: uri!.host, upstreamPort: uri.port, profile: profile);
      await proxy.start();
      final s = await _stack();
      final direct = ApiClient(tokens: s.tokens, baseUrl: kApi);
      final slow = ApiClient(tokens: s.tokens, baseUrl: uri.replace(port: proxy.port).toString());
      final rec = _Recorder(proxy);
      slow.dio.interceptors.insert(0, rec);

      // ---- set-up at full speed: account, farm, batch, first sync (params, /me)
      await _signIn(direct, s, _phone(run));
      final repo = FarmRepository(s.db);
      final farmId = Ids.newId();
      await repo.saveFarm({'id': farmId, 'name': 'Ferme bench 2G', 'speculations': ['volaille'], 'country': 'CM', 'currency': 'XAF'});
      await s.session.setFarm(farmId);
      final batchId = Ids.newId();
      await repo.saveSubject('batch', {
        'id': batchId, 'farm_id': farmId, 'name': 'Lot bench', 'species': 'volaille', 'production_type': 'chair',
        'start_date': Dates.addDays(Dates.today(), -kN - 2), 'initial_count': 100000, 'status': 'en_cours',
        'attributes': <String, dynamic>{},
      });
      // other entity types through the same push (slim data, server_fields merged).
      // Entries of TODAY, dated in the country time zone (Dates.clock, see main):
      // the host may be ahead of the country (Q-SYNC-05, contre-revue v11 MA1).
      final today = Dates.today();
      final expenseId = Ids.newId();
      await repo.saveExpense({'id': expenseId, 'farm_id': farmId, 'category': 'aliment',
          'amount': {'amount_minor': 12525, 'currency': 'XAF'}, 'payment_method': 'especes', 'expense_date': today,
          'attributes': <String, dynamic>{}});
      final saleId = Ids.newId();
      await repo.saveSale({'id': saleId, 'farm_id': farmId, 'product': 'poulet_vif', 'quantity': 3, 'unit': 'tete',
          'unit_price': {'amount_minor': 3500, 'currency': 'XAF'}, 'currency': 'XAF', 'sale_date': today});
      await repo.saveTask({'id': Ids.newId(), 'farm_id': farmId, 'title': 'Tache bench', 'due_date': Dates.today()});
      await repo.saveHealthEvent(farmId, {'subject_type': 'batch', 'subject_id': batchId, 'event_type': 'traitement',
          'event_date': today, 'product': 'Oxytetracycline'});
      final warm = s.engine(direct);
      expect(await warm.sync(manual: true), isTrue, reason: 'warm-up sync (${warm.lastError})');
      expect(await s.db.pendingCount(), 0);
      expect([for (final e in await s.db.rejectedEntries()) '${e.entity}: ${e.lastError}'], isEmpty,
          reason: 'farm, batch, expense, sale, task, health event accepted');
      final sale = (await s.db.get('sales', saleId))!;
      debugPrint('SYNC-2G-BENCH-WARM sale after ack: amount=${sale['amount']} created_at=${sale['created_at']}');
      final expense = (await s.db.get('expenses', expenseId))!;
      expect((expense['amount'] as Map)['amount_minor'], 12525, reason: 'amount kept to the minor unit');

      // ---- offline entries, as in integration_test/offline_sync_test.dart
      final expectedMortality = <String, int>{};
      for (var i = 1; i <= kN; i++) {
        expectedMortality[Dates.addDays(Dates.today(), -i)] = i % 3;
        await repo.saveDailyLog({
          'id': Ids.newId(), 'farm_id': farmId, 'subject_type': 'batch', 'subject_id': batchId,
          'log_date': Dates.addDays(Dates.today(), -i), 'mortality': i % 3, 'feed_kg': 20,
        });
      }
      expect(await s.db.pendingCount(), kN);
      final outbox = await s.db.pendingChanges();
      final rawBytes = utf8.encode(jsonEncode([for (final e in outbox) {'entity': e.entity, 'op': e.op, 'id': e.entityId, 'client_rev': e.clientRev, 'data': e.payload}])).length;

      // ---- measured: network back, one sync cycle through the 2G link
      final engine = s.engine(slow);
      final sw = Stopwatch()..start();
      var drainedMs = -1;
      s.db.changes.where((t) => t == 'outbox').listen((_) async {
        if (drainedMs < 0 && await s.db.pendingCount() == 0) drainedMs = sw.elapsedMilliseconds;
      });
      // Like integration_test/offline_sync_test.dart (_waitDrained): a failed cycle
      // (2G timeout: the batch shrinks) is retried at once, as a pull-to-refresh would.
      var cycles = 0;
      var ok = false;
      final failures = <String>[];
      // manual: a catch-up cycle after days offline also refreshes /me, the public
      // key and the pack manifest (review v11 M4): they are part of the measure.
      while (!ok && cycles < 10) {
        cycles++;
        ok = await engine.sync(manual: true);
        if (!ok) {
          failures.add('${engine.phase.name}: ${engine.lastError ?? 'network/timeout'} (batch ${engine.pushBatchSize})');
          if (engine.phase == SyncPhase.idle && engine.scheduledRetry != null) {
            // 409 SYNC-BUSY / 503: the engine waits Retry-After; so does the measure
            await Future<void>.delayed(engine.scheduledRetry! + const Duration(milliseconds: 50));
            await engine.idle();
          }
        }
      }
      sw.stop();
      expect(ok, isTrue, reason: 'sync through the 2G link: $failures');
      expect(await s.db.pendingCount(), 0);
      expect(await s.db.rejectedEntries(), isEmpty);

      // ---- server truth, at full speed
      var since = 0;
      final serverMortality = <String, int>{};
      var serverLogs = 0;
      for (var page = 0; page < 100; page++) {
        final r = await direct.get('/sync/pull', query: {'since': since, 'entities': 'daily_logs', 'limit': 1000});
        for (final c in (r['changes'] as List).cast<Map>()) {
          final d = c['data'] as Map;
          if (d['subject_id'] != batchId) continue;
          serverLogs++;
          serverMortality[d['log_date'].toString().substring(0, 10)] = (d['mortality'] as num).toInt();
        }
        since = (r['server_version'] as num).toInt();
        if (r['has_more'] != true) break;
      }
      expect(serverLogs, kN, reason: 'every entry is on the server, once');
      expect(serverMortality, expectedMortality, reason: 'values exact, per date');
      final local = await s.db.list('daily_logs', subjectId: batchId);
      expect(local, hasLength(kN));
      expect(local.where((r) => r['_dirty'] == true), isEmpty, reason: 'every local row acknowledged');
      expect(local.where((r) => (r['sync_version'] as int? ?? 0) <= 0), isEmpty);
      expect(local.where((r) => r['param_version'] == null), isEmpty, reason: 'server_fields merged (not pulled back)');

      final pushes = rec.exchanges.where((e) => e.label.contains('/sync/push')).toList();
      final pulls = rec.exchanges.where((e) => e.label.contains('/sync/pull')).toList();
      int sum(Iterable<_Exchange> xs, int Function(_Exchange) f) => xs.fold(0, (a, e) => a + f(e));
      final report = <String, Object>{
        'run': run + 1,
        'profile': profile.toString(),
        'changes': kN,
        'outbox_json_B': rawBytes,
        'drained_ms': drainedMs,
        'cycle_ms': sw.elapsedMilliseconds,
        'sync_cycles': cycles,
        'failed_cycles': failures,
        'requests': rec.exchanges.length,
        'push_ms': sum(pushes, (e) => e.ms),
        'push_server_ms': sum(pushes, (e) => e.serverMs),
        'push_up_B': sum(pushes, (e) => e.wire.up),
        'push_down_B': sum(pushes, (e) => e.wire.down),
        'pull_ms': sum(pulls, (e) => e.ms),
        'pull_down_B': sum(pulls, (e) => e.wire.down),
        'wire_up_B': sum(rec.exchanges, (e) => e.wire.up),
        'wire_down_B': sum(rec.exchanges, (e) => e.wire.down),
        'connections': proxy.counters.connections,
        'exchanges': [for (final e in rec.exchanges) e.toJson()],
      };
      debugPrint('SYNC-2G-BENCH ${jsonEncode(report)}');
      runs.add(report);
      engine.dispose();
      warm.dispose();
      await proxy.close();
      await s.db.close();
    }
    final drained = [for (final r in runs) r['drained_ms'] as int]..sort();
    final cycle = [for (final r in runs) r['cycle_ms'] as int]..sort();
    debugPrint('SYNC-2G-BENCH-SUMMARY ${jsonEncode({
          'profile': kProfile,
          'changes': kN,
          'runs': kRuns,
          'drained_ms_median': drained[drained.length ~/ 2],
          'cycle_ms_median': cycle[cycle.length ~/ 2],
          'drained_ms': drained,
          'cycle_ms': cycle,
        })}');
  }, skip: uri == null || kApi.isEmpty ? 'BENCH_API non fourni : pas d API, pas de mesure' : false, timeout: const Timeout(Duration(minutes: 30)));

  // DEFAUT CONNU (Q-SYNC-05, contre-revue v11 MA1) : a phone whose clock / time
  // zone is ahead of the country dates a today entry « tomorrow » for the server,
  // which answers 422 « date future interdite » : the entry is rejected and only
  // visible in Settings. This test documents the CURRENT behaviour; it must turn
  // red (and be inverted) when the fix lands (Dates.today in the country time
  // zone of the pack + server tolerance, requests.md 2026-11-30).
  test('DEFAUT CONNU Q-SYNC-05 : saisie du jour d un telephone en avance sur le pays rejetee (422 date future)', () async {
    final s = await _stack();
    final direct = ApiClient(tokens: s.tokens, baseUrl: kApi);
    await _signIn(direct, s, _phone(97));
    final repo = FarmRepository(s.db);
    final farmId = Ids.newId();
    await repo.saveFarm({'id': farmId, 'name': 'Ferme fuseau', 'speculations': ['volaille'], 'country': 'CM', 'currency': 'XAF'});
    await s.session.setFarm(farmId);
    final batchId = Ids.newId();
    await repo.saveSubject('batch', {
      'id': batchId, 'farm_id': farmId, 'name': 'Lot fuseau', 'species': 'volaille', 'production_type': 'chair',
      'start_date': Dates.addDays(Dates.today(), -30), 'initial_count': 100, 'status': 'en_cours',
      'attributes': <String, dynamic>{},
    });
    final engine = s.engine(direct);
    expect(await engine.sync(manual: true), isTrue);
    // the phone believes it is already tomorrow in the country (zone ahead)
    Dates.clock = () => countryNow().add(const Duration(days: 1));
    await repo.saveHealthEvent(farmId, {'subject_type': 'batch', 'subject_id': batchId, 'event_type': 'traitement',
        'event_date': Dates.today(), 'product': 'Oxytetracycline'});
    await engine.sync();
    final rejected = await s.db.rejectedEntries();
    expect([for (final e in rejected) e.entity], ['health_events'],
        reason: 'DEFAUT CONNU Q-SYNC-05 : la saisie du jour du telephone est rejetee par le serveur');
    expect(rejected.single.lastError, contains('date future interdite'));
    engine.dispose();
    await s.db.close();
  }, skip: uri == null || kApi.isEmpty ? 'BENCH_API non fourni : pas d API' : false, timeout: const Timeout(Duration(minutes: 5)));
}
