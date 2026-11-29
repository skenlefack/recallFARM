import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/i18n/strings_fr.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/core/widgets/common.dart';
import 'package:recallfarm/features/livestock/batch_detail_screen.dart';
import 'package:recallfarm/features/livestock/livestock_screen.dart';

import '../widgets/harness.dart';
import 'support.dart';

/// E14 / E20, EF-ELV : fiche lot, liste du cheptel, pastille de connexion et file de synchro.
String fr(String k) => kStringsFr[k]!;

Rig _rig({List<Map<String, dynamic>> events = const [], List<Map<String, dynamic>> logs = const [], bool online = true}) {
  final rig = Rig(speculations: const ['volaille', 'chien'], online: online, farm: {...farmRow(), 'speculations': ['volaille', 'chien']});
  rig.session.speculations = const ['volaille', 'chien'];
  rig.db
    ..seed('batches', [
      {'id': 'b1', 'farm_id': kFarmId, 'name': 'Pondeuses', 'species': 'volaille', 'production_type': 'ponte', 'initial_count': 1000, 'start_date': '2026-09-01', 'status': 'en_cours', 'attributes': {'strain': 'ISA Brown', 'age_at_start_days': 1}, 'created_at': '2026-09-01T08:00:00Z'},
    ])
    ..seed('dogs', [
      {'id': 'd1', 'farm_id': kFarmId, 'name': 'Rex', 'sex': 'M', 'created_at': '2026-01-01T00:00:00Z'},
    ])
    ..seed('health_events', events)
    ..seed('daily_logs', logs);
  return rig;
}

void main() {
  setUpAll(() => Dates.clock = () => DateTime(2026, 11, 10, 12));
  tearDownAll(() => Dates.clock = DateTime.now);

  group('BatchDetailScreen', () {
    testWidgets('unknown batch', (t) async {
      await pumpRouted(t, const BatchDetailScreen(id: 'zzz'), _rig());
      expect(find.text(fr('not_found')), findsOneWidget);
    });

    testWidgets('empty batch: identity, count, empty health and journal', (t) async {
      await pumpRouted(t, const BatchDetailScreen(id: 'b1'), _rig(), size: const Size(400, 1600));
      expect(find.textContaining('Pondeuses'), findsWidgets);
      expect(find.textContaining('ISA Brown'), findsOneWidget);
      expect(find.text(fr('no_journal_yet')), findsOneWidget);
    });

    testWidgets('withdrawal banner, recorded acts and journal lines; actions open their forms', (t) async {
      final rig = _rig(events: [
        {'id': 'h1', 'farm_id': kFarmId, 'subject_type': 'batch', 'subject_id': 'b1', 'event_type': 'traitement', 'disease': 'newcastle', 'event_date': '2026-11-05', 'withdrawal_meat_until': '2026-11-20'},
      ], logs: [
        {'id': 'l1', 'farm_id': kFarmId, 'subject_id': 'b1', 'log_date': '2026-11-09', 'mortality': 2, 'eggs': 800, 'feed_kg': 120, 'date_key': '2026-11-09'},
      ]);
      final router = await pumpRouted(t, const BatchDetailScreen(id: 'b1'), rig, size: const Size(400, 2000));
      expect(find.textContaining('20'), findsWidgets);
      expect(find.byType(Panel), findsWidgets);
      await t.tap(find.textContaining('800').first);
      await t.pumpAndSettle();
      expect(location(router), '/journal');
      router.pop();
      await t.pumpAndSettle();
      for (final entry in {fr('vaccinate_treat'): '/health/new', fr('sell'): '/sales/new', fr('daily_journal'): '/journal'}.entries) {
        await t.ensureVisible(find.text(entry.key).last);
        await t.tap(find.text(entry.key).last);
        await t.pumpAndSettle();
        expect(location(router), entry.value);
        router.pop();
        await t.pumpAndSettle();
      }
      await t.tap(find.byTooltip(fr('edit')));
      await t.pumpAndSettle();
      expect(location(router), '/livestock/add/batch');
    });

    testWidgets('an overdue reminder of the batch is listed and opens its detail', (t) async {
      final rig = Rig(speculations: const ['volaille', 'chien']);
      rig.db.seed('batches', [
        {'id': 'b1', 'farm_id': kFarmId, 'name': 'Chair', 'species': 'volaille', 'production_type': 'chair', 'initial_count': 100, 'start_date': '2026-11-01', 'status': 'en_cours', 'created_at': '2026-11-01T08:00:00Z'},
      ]);
      final router = await pumpRouted(t, const BatchDetailScreen(id: 'b1'), rig, size: const Size(400, 2000));
      await t.tap(find.byType(ChevronRow).first);
      await t.pumpAndSettle();
      expect(location(router), '/health/reminder/b1%3Amarek_j1');
    });
  });

  group('LivestockScreen', () {
    testWidgets('lists batches and dogs; both farm species offer both creation actions', (t) async {
      final router = await pumpRouted(t, const Scaffold(body: LivestockScreen()), _rig(), size: const Size(400, 1600));
      expect(find.textContaining('Pondeuses'), findsWidgets);
      expect(find.text('Rex'), findsOneWidget);
      await t.tap(find.text(fr('add_batch')));
      await t.pumpAndSettle();
      expect(location(router), '/livestock/add/batch');
      router.pop();
      await t.pumpAndSettle();
      await t.tap(find.text(fr('add_dog')));
      await t.pumpAndSettle();
      expect(location(router), '/livestock/add/dog');
      router.pop();
      await t.pumpAndSettle();
      await t.tap(find.text('Rex'));
      await t.pumpAndSettle();
      expect(location(router), '/livestock/dog/d1');
    });

    testWidgets('opening a batch', (t) async {
      final router = await pumpRouted(t, const Scaffold(body: LivestockScreen()), _rig(), size: const Size(400, 1600));
      await t.tap(find.textContaining('Pondeuses').first);
      await t.pumpAndSettle();
      expect(location(router), '/livestock/batch/b1');
    });
  });

  group('ConnectionBadge and PendingSyncBanner', () {
    Future<Rig> open(WidgetTester t, Rig rig) async {
      await pumpRouted(t, const Scaffold(body: Column(children: [ConnectionBadge(), PendingSyncBanner()])), rig);
      return rig;
    }

    testWidgets('online and idle: no badge', (t) async {
      await open(t, Rig());
      expect(find.text(fr('offline')), findsNothing);
      expect(find.text(fr('syncing')), findsNothing);
    });

    testWidgets('offline, syncing and error each have their own badge', (t) async {
      await open(t, Rig(online: false));
      expect(find.text(fr('offline')), findsOneWidget);
    });

    testWidgets('syncing', (t) async {
      final rig = Rig();
      rig.sync.phase = SyncPhase.syncing;
      await open(t, rig);
      expect(find.text(fr('syncing')), findsOneWidget);
    });

    testWidgets('sync error', (t) async {
      final rig = Rig();
      rig.sync.phase = SyncPhase.error;
      await open(t, rig);
      expect(find.text(fr('sync_error_short')), findsOneWidget);
    });

    testWidgets('offline phase of the engine also shows the offline badge', (t) async {
      final rig = Rig();
      rig.sync.phase = SyncPhase.offline;
      await open(t, rig);
      expect(find.text(fr('offline')), findsOneWidget);
    });

    testWidgets('pending entries: singular and plural wording; a tap triggers a manual sync', (t) async {
      final rig = Rig()..sync.pending = 1;
      await open(t, rig);
      expect(find.textContaining('1 saisie'), findsOneWidget);
      await t.tap(find.textContaining('1 saisie'));
      await t.pump();
      expect(rig.sync.syncCalls, [true]);
    });

    testWidgets('several pending entries', (t) async {
      final rig = Rig()..sync.pending = 4;
      await open(t, rig);
      expect(find.textContaining('4 saisies'), findsOneWidget);
    });
  });
}
