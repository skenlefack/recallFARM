import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/i18n/strings_fr.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/features/home/home_screen.dart';
import 'package:recallfarm/features/home/quick_entry_sheet.dart';
import 'package:recallfarm/features/tasks/tasks_screen.dart';

import '../widgets/harness.dart';
import 'support.dart';

/// E10 / E44, EF-ACC, EF-TAC : accueil (a faire aujourd'hui), saisie rapide, taches.
String fr(String k) => kStringsFr[k]!;

Rig _rig({bool withBatch = true, bool critical = false, List<Map<String, dynamic>> tasks = const []}) {
  final rig = Rig(speculations: const ['volaille', 'chien']);
  rig.session.name = 'Awa Kamga';
  if (withBatch) {
    rig.db.seed('batches', [
      {'id': 'b1', 'farm_id': kFarmId, 'name': 'Bande A', 'species': 'volaille', 'production_type': 'chair', 'initial_count': 100, 'start_date': '2026-11-01', 'status': 'en_cours', 'created_at': '2026-11-01T08:00:00Z'},
    ]);
  }
  rig.db.seed('tasks', tasks);
  if (critical) {
    rig.db.seed('alerts', [
      {'id': 'a1', 'farm_id': kFarmId, 'severity': 'critique', 'status': 'ouverte', 'title': 'Chaleur excessive'},
    ]);
  }
  return rig;
}

Map<String, dynamic> _task(String id, String title, String due, {String? category, String? recurrence, String status = 'a_faire'}) => {
      'id': id, 'farm_id': kFarmId, 'title': title, 'due_date': due, 'category': category, 'recurrence': recurrence, 'status': status, 'date_key': due
    };

void main() {
  setUpAll(() => Dates.clock = () => DateTime(2026, 11, 10, 12));
  tearDownAll(() => Dates.clock = DateTime.now);

  group('HomeScreen', () {
    testWidgets('no animal: friendly empty card leading to the herd', (t) async {
      final router = await pumpRouted(t, const Scaffold(body: HomeScreen()), _rig(withBatch: false), size: const Size(400, 1600));
      expect(find.text('Bonjour Awa'), findsOneWidget);
      expect(find.text(fr('home_empty')), findsOneWidget);
      await t.tap(find.text(fr('add_animal')));
      await t.pumpAndSettle();
      expect(location(router), '/livestock');
    });

    testWidgets('overdue vaccination first: card shows how late it is; "C\'est fait" records the act offline', (t) async {
      final rig = _rig();
      await pumpRouted(t, const Scaffold(body: HomeScreen()), rig, size: const Size(400, 1600));
      expect(find.textContaining('En retard depuis'), findsOneWidget);
      await t.tap(find.text(fr('done')));
      await t.pumpAndSettle();
      expect(rig.db.tables['health_events'], hasLength(1));
      expect(rig.db.tables['health_events']!.single['subject_id'], 'b1');
      expect(find.text(fr('saved_offline_short')), findsOneWidget);
    });

    testWidgets('"Reporter" pushes the reminder to tomorrow', (t) async {
      final rig = _rig();
      await pumpRouted(t, const Scaffold(body: HomeScreen()), rig, size: const Size(400, 1600));
      await t.tap(find.text(fr('postpone')));
      await t.pumpAndSettle();
      expect(rig.db.kv['reminder_overrides'], contains('2026-11-11'));
    });

    testWidgets('several items: the counter cycles; the card opens the task list', (t) async {
      final rig = _rig(withBatch: false, tasks: [
        _task('t1', 'Tâche A', '2026-11-10', category: 'hygiene'),
        _task('t2', 'Tâche B', '2026-11-10'),
      ]);
      final router = await pumpRouted(t, const Scaffold(body: HomeScreen()), rig, size: const Size(400, 1600));
      expect(find.text('1 / 2'), findsOneWidget);
      expect(find.text('Tâche A'), findsOneWidget);
      await t.tap(find.text('1 / 2'));
      await t.pumpAndSettle();
      expect(find.text('2 / 2'), findsOneWidget);
      expect(find.text('Tâche B'), findsOneWidget);
      await t.tap(find.text('Tâche B'));
      await t.pumpAndSettle();
      expect(location(router), '/tasks');
    });

    testWidgets('a pending reminder card opens the reminder detail', (t) async {
      final router = await pumpRouted(t, const Scaffold(body: HomeScreen()), _rig(), size: const Size(400, 1600));
      await t.tap(find.textContaining('Bande A').first);
      await t.pumpAndSettle();
      expect(location(router), startsWith('/health/reminder/'));
    });

    testWidgets('a task of the day is completed from the card; a recurring one reappears later', (t) async {
      final rig = _rig(withBatch: false, tasks: [_task('t1', 'Pesée', '2026-11-10', recurrence: 'FREQ=WEEKLY')]);
      await pumpRouted(t, const Scaffold(body: HomeScreen()), rig, size: const Size(400, 1600));
      await t.tap(find.text(fr('done')));
      await t.pumpAndSettle();
      final tasks = rig.db.tables['tasks']!;
      expect(tasks.firstWhere((x) => x['id'] == 't1')['status'], 'fait');
      expect(tasks.where((x) => x['due_date'] == '2026-11-17'), hasLength(1));
    });

    testWidgets('a task of the day can be postponed to tomorrow', (t) async {
      final rig = _rig(withBatch: false, tasks: [_task('t1', 'Pesée', '2026-11-10')]);
      await pumpRouted(t, const Scaffold(body: HomeScreen()), rig, size: const Size(400, 1600));
      await t.tap(find.text(fr('postpone')));
      await t.pumpAndSettle();
      expect(rig.db.tables['tasks']!.single['due_date'], '2026-11-11');
    });

    testWidgets('open critical alert strip leads to the full-screen alert', (t) async {
      final router = await pumpRouted(t, const Scaffold(body: HomeScreen()), _rig(critical: true), size: const Size(400, 1600));
      await t.tap(find.text('Chaleur excessive'));
      await t.pumpAndSettle();
      expect(location(router), '/alerts/a1/critical');
    });

    testWidgets('pull to refresh triggers a manual sync', (t) async {
      final rig = _rig();
      await pumpRouted(t, const Scaffold(body: HomeScreen()), rig, size: const Size(400, 1600));
      await t.fling(find.byType(ListView).first, const Offset(0, 400), 1000);
      await t.pumpAndSettle();
      expect(rig.sync.syncCalls, contains(true));
    });
  });

  group('QuickEntrySheet', () {
    testWidgets('lists the eight quick actions; each opens its form', (t) async {
      final targets = {
        'qe_journal': '/journal',
        'qe_health': '/health/new',
        'qe_sale': '/sales/new',
        'qe_expense': '/expenses/new',
        'qe_stock': '/stocks/new',
        'qe_task': '/tasks/new',
        'qe_batch': '/livestock/add/batch',
        'qe_dog': '/livestock/add/dog',
      };
      for (final e in targets.entries) {
        final router = await pumpRouted(
            t,
            Builder(builder: (c) => Scaffold(body: Center(child: TextButton(onPressed: () => showQuickEntrySheet(c), child: const Text('OPEN'))))),
            Rig(speculations: const ['volaille', 'chien']),
            size: const Size(400, 1000));
        await t.tap(find.text('OPEN'));
        await t.pumpAndSettle();
        expect(find.text(fr('qe_title')), findsOneWidget);
        await t.tap(find.text(fr(e.key)));
        await t.pumpAndSettle();
        expect(location(router), e.value, reason: e.key);
        await t.pumpWidget(const SizedBox());
      }
    });
  });

  group('TasksScreen', () {
    testWidgets('empty', (t) async {
      await pumpRouted(t, const TasksScreen(), _rig());
      expect(find.text(fr('no_tasks')), findsOneWidget);
    });

    testWidgets('sections overdue / today / this week; checking a task completes it', (t) async {
      final rig = _rig(tasks: [
        _task('t1', 'Retard un', '2026-11-05'),
        _task('t2', 'Aujourd hui', '2026-11-10', category: 'eau'),
        _task('t3', 'Semaine', '2026-11-14', recurrence: 'FREQ=WEEKLY'),
        _task('t4', 'Trop loin', '2026-12-30'),
        _task('t5', 'Deja faite', '2026-11-10', status: 'fait'),
      ]);
      final router = await pumpRouted(t, const TasksScreen(), rig);
      expect(find.text('Retard un'), findsOneWidget);
      expect(find.text('Aujourd hui'), findsOneWidget);
      expect(find.text('Semaine'), findsOneWidget);
      expect(find.text('Trop loin'), findsNothing);
      expect(find.text('Deja faite'), findsNothing);
      await t.tap(find.text('Aujourd hui'));
      await t.pumpAndSettle();
      expect(rig.db.tables['tasks']!.firstWhere((x) => x['id'] == 't2')['status'], 'fait');
      await t.tap(find.text(fr('new_task')));
      await t.pumpAndSettle();
      expect(location(router), '/tasks/new');
    });

    testWidgets('form: a title is required; a weekly task is saved with its rule and subject', (t) async {
      final rig = _rig();
      final router = await pumpRouted(t, const TaskFormScreen(), rig, size: const Size(400, 1600));
      await t.ensureVisible(find.text(fr('save')));
      await t.tap(find.text(fr('save')));
      await t.pumpAndSettle();
      expect(find.text(fr('err_required')), findsOneWidget);
      expect(rig.db.tables['tasks'] ?? const [], isEmpty);

      await t.enterText(find.byType(TextFormField).first, 'Désinfecter');
      final dd = find.byWidgetPredicate((w) => w is DropdownButtonFormField);
      await t.tap(dd.at(0));
      await t.pumpAndSettle();
      await t.tap(find.text(fr('task_cat_hygiene')).last);
      await t.pumpAndSettle();
      await t.tap(dd.at(1));
      await t.pumpAndSettle();
      await t.tap(find.text('Bande A').last);
      await t.pumpAndSettle();
      await t.ensureVisible(find.text(fr('recur_weekly')));
      await t.tap(find.text(fr('recur_weekly')));
      await t.pumpAndSettle();
      await t.ensureVisible(find.text(fr('save')));
      await t.tap(find.text(fr('save')));
      await t.pumpAndSettle();
      final task = rig.db.tables['tasks']!.single;
      expect(task['title'], 'Désinfecter');
      expect(task['category'], 'hygiene');
      expect(task['recurrence'], 'FREQ=WEEKLY');
      expect(task['subject_id'], 'b1');
      expect(task['due_date'], '2026-11-10');
      expect(location(router), '/');
    });
  });
}
