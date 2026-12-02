import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/params/reminder_engine.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:recallfarm/core/data/models.dart';
import 'package:recallfarm/core/data/reminder_service.dart';
import 'package:recallfarm/core/data/repository.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/core/util/format.dart';
import 'package:recallfarm/features/home/home_data.dart' show currencyOf;

import '../widgets/harness.dart';
import 'memory_db.dart';

/// Depots hors ligne (RG-JOU-05, EF-STO, EF-ECO), modeles, dates et formats.
void main() {
  late LocalDb db;
  late FarmRepository repo;
  setUpAll(() async {
    await initializeDateFormatting('fr');
    await initializeDateFormatting('en');
  });
  setUp(() async {
    db = await memoryLocalDb();
    repo = FarmRepository(db);
    Dates.clock = () => DateTime.utc(2026, 11, 10, 12);
  });
  tearDown(() async {
    Dates.clock = DateTime.now;
    await db.close();
  });

  group('FarmRepository', () {
    test('farms: saved locally, listed in creation order, fetched by id, deleted ones hidden', () async {
      final f = await repo.saveFarm({'id': kFarmId, 'name': 'Ferme', 'country': 'CM', 'currency': 'XAF'});
      expect(f.name, 'Ferme');
      expect(f.country, 'CM');
      expect(f.currency, 'XAF');
      expect((await repo.farms()).single.id, kFarmId);
      expect((await repo.farm(kFarmId))!.name, 'Ferme');
      expect(await repo.farm('absent'), isNull);
      await db.deleteLocal('farms', kFarmId);
      expect(await repo.farm(kFarmId), isNull);
    });

    test('batches carry cumulative mortality and feed from the daily logs; active filter', () async {
      await repo.saveSubject('batch', {'id': 'b1', 'farm_id': kFarmId, 'name': 'Chair', 'initial_count': 100, 'status': 'en_cours'});
      await repo.saveSubject('batch', {'id': 'b2', 'farm_id': kFarmId, 'name': 'Vieux', 'initial_count': 10, 'status': 'termine'});
      await repo.saveDailyLog({'farm_id': kFarmId, 'subject_id': 'b1', 'log_date': '2026-11-08', 'mortality': 3, 'culled': 1, 'feed_kg': 20.5});
      await repo.saveDailyLog({'farm_id': kFarmId, 'subject_id': 'b1', 'log_date': '2026-11-09', 'mortality': 2, 'feed_kg': 10});
      await repo.saveDailyLog({'farm_id': kFarmId, 'subject_id': 'orphan-less', 'log_date': '2026-11-09'});
      final all = await repo.batches(kFarmId);
      expect(all, hasLength(2));
      final chair = all.firstWhere((b) => b.id == 'b1');
      expect(chair.cumulativeMortality, 6);
      expect(chair.currentCount, 94);
      expect(chair.cumulativeFeedKg, 30.5);
      expect((await repo.batches(kFarmId, activeOnly: true)).map((b) => b.id), ['b1']);
      expect((await repo.subject(kFarmId, 'batch', 'b1'))!.name, 'Chair');
      expect(await repo.subject(kFarmId, 'batch', 'zzz'), isNull);
    });

    test('dogs and generic subjects', () async {
      await repo.saveSubject('dog', {'id': 'd1', 'farm_id': kFarmId, 'name': 'Rex', 'attributes': {'role': 'reproducteur'}});
      await repo.saveSubject('batch', {'id': 'b1', 'farm_id': kFarmId, 'name': 'B'});
      expect((await repo.dogs(kFarmId)).single.name, 'Rex');
      expect(await repo.subjects(kFarmId), hasLength(2));
      final dog = (await repo.subject(kFarmId, 'dog', 'd1'))! as Dog;
      expect(dog.productionType, 'reproducteur');
      expect(dog.speciesColumn, isNull, reason: 'a dog has no species column: its species is the entity (R-SPEC-8)');
      expect(speciesFor(const ['canin']).of(dog), 'chien');
    });

    test('RG-JOU-05: a second entry the same day for the same subject updates the first', () async {
      final first = await repo.saveDailyLog({'farm_id': kFarmId, 'subject_id': 'b1', 'log_date': '2026-11-10', 'mortality': 1});
      final second = await repo.saveDailyLog({'farm_id': kFarmId, 'subject_id': 'b1', 'log_date': '2026-11-10', 'mortality': 4});
      expect(second['id'], first['id']);
      final logs = await repo.dailyLogs(kFarmId, subjectId: 'b1');
      expect(logs, hasLength(1));
      expect(logs.single['mortality'], 4);
      expect(await repo.dailyLogFor(kFarmId, 'b1', '2026-11-11'), isNull);
      await repo.saveDailyLog({'farm_id': kFarmId, 'subject_id': 'b1', 'log_date': '2026-11-11'});
      expect(await repo.dailyLogs(kFarmId, from: '2026-11-11'), hasLength(1));
    });

    test('health events: kept per subject of the farm, farm kept in the local bag', () async {
      await repo.saveSubject('dog', {'id': 'd1', 'farm_id': kFarmId, 'name': 'Rex'});
      final ev = await repo.saveHealthEvent(kFarmId, {'subject_id': 'd1', 'subject_type': 'dog', 'event_date': '2026-11-01', 'disease': 'rage'});
      expect(ev.data['_local'], {'farm_id': kFarmId});
      expect(ev.id, isNotEmpty);
      await repo.saveHealthEvent(kFarmId, {'subject_id': 'foreign', 'event_date': '2026-11-01'});
      expect((await repo.healthEvents(kFarmId)).map((e) => e.subjectId), ['d1']);
      expect(await repo.healthEvents(kFarmId, subjectId: 'd1'), hasLength(1));
      expect((await repo.healthEvent(ev.id))!.disease, 'rage');
      expect(await repo.healthEvent('nope'), isNull);
    });

    test('reminder overrides merge, and are removed with null', () async {
      await repo.setReminderOverride('b1:marek', {'snoozed_until': '2026-11-12'});
      await repo.setReminderOverride('b1:marek', {'note': 'x'});
      expect((await repo.reminderOverrides())['b1:marek'], {'snoozed_until': '2026-11-12', 'note': 'x'});
      await repo.setReminderOverride('b1:marek', null);
      expect(await repo.reminderOverrides(), isEmpty);
    });

    test('server reminders and alerts are read from their tables', () async {
      await db.applyRemote('reminders', {'id': 'r1', 'farm_id': kFarmId, 'date_key': '2026-11-12'}, syncVersion: 1);
      await db.applyRemote('alerts', {'id': 'a1', 'farm_id': kFarmId}, syncVersion: 1);
      expect(await repo.serverReminders(kFarmId), hasLength(1));
      expect(await repo.alerts(kFarmId), hasLength(1));
      expect((await repo.alert('a1'))!['id'], 'a1');
    });

    test('tasks: completing a recurring task spawns the next occurrence, a one-off does not', () async {
      final t = await repo.saveTask({'id': 't1', 'farm_id': kFarmId, 'title': 'Nettoyer', 'due_date': '2026-11-10', 'recurrence': 'FREQ=WEEKLY', 'category': 'hygiene'});
      await repo.completeTask(t);
      var all = await repo.tasks(kFarmId);
      expect(all, hasLength(2));
      expect(all.firstWhere((x) => x.id == 't1').isDone, isTrue);
      final next = all.firstWhere((x) => x.id != 't1');
      expect(next.dueDate, '2026-11-17');
      expect(next.status, 'a_faire');

      final once = await repo.saveTask({'id': 't2', 'farm_id': kFarmId, 'title': 'Appeler', 'due_date': '2026-11-10'});
      await repo.completeTask(once);
      all = await repo.tasks(kFarmId);
      expect(all, hasLength(3));
    });

    test('recurrence rules: daily, monthly, INTERVAL, unknown', () async {
      Future<String?> nextDue(String rrule) async {
        final id = 'r-$rrule';
        final t = await repo.saveTask({'id': id, 'farm_id': kFarmId, 'title': 'x', 'due_date': '2026-11-10', 'recurrence': rrule});
        await repo.completeTask(t);
        final spawned = (await repo.tasks(kFarmId)).where((x) => x.id != id && x.recurrence == rrule);
        return spawned.isEmpty ? null : spawned.first.dueDate;
      }

      expect(await nextDue('FREQ=DAILY'), '2026-11-11');
      expect(await nextDue('FREQ=MONTHLY'), '2026-12-10');
      expect(await nextDue('FREQ=WEEKLY;INTERVAL=2'), '2026-11-24');
      expect(await nextDue('FREQ=DAILY;INTERVAL=3'), '2026-11-13');
      expect(await nextDue('FREQ=YEARLY'), isNull);
    });

    test('economy: stock summary by direction, margin from amounts and unit price', () async {
      await repo.saveStockMovement({'id': 'm1', 'farm_id': kFarmId, 'item_id': 'aliment', 'quantity': 100, 'direction': 'entree'});
      await repo.saveStockMovement({'id': 'm2', 'farm_id': kFarmId, 'item_id': 'aliment', 'quantity': 30.5, 'direction': 'sortie'});
      await repo.saveStockMovement({'id': 'm3', 'farm_id': kFarmId, 'item_code': 'vaccin', 'quantity': 5});
      await repo.saveStockMovement({'id': 'm4', 'farm_id': kFarmId, 'quantity': 5});
      expect(await repo.stockSummary(kFarmId), {'aliment': 69.5, 'vaccin': 5.0});

      await repo.saveSale({'id': 's1', 'farm_id': kFarmId, 'sale_date': '2026-11-05', 'amount': {'amount_minor': 50000, 'currency': 'XAF'}});
      await repo.saveSale({'id': 's2', 'farm_id': kFarmId, 'sale_date': '2026-11-06', 'quantity': 10, 'unit_price': {'amount_minor': 2500, 'currency': 'XAF'}});
      await repo.saveExpense({'id': 'e1', 'farm_id': kFarmId, 'expense_date': '2026-11-07', 'amount': {'amount_minor': 20000, 'currency': 'XAF'}});
      expect(await repo.sales(kFarmId), hasLength(2));
      expect(await repo.expenses(kFarmId), hasLength(1));
      expect(await repo.margin(kFarmId, '2026-11-01', '2026-11-30'), 55000);
      expect(FarmRepository.amountMinor(1200), 1200);
      expect(FarmRepository.amountMinor('x'), 0);
      expect(FarmRepository.amountMinor({'amount_minor': null}), 0);
    });
  });

  group('models', () {
    test('Entity accessors', () {
      final f = Farm({'id': 'f', 'speculations': ['volaille', 'canin'], 'region': 'Ouest', 'organisation_id': 'o', 'attributes': {'k': 1}, '_dirty': true, 'n': '4.5'});
      expect(f.speculations, ['volaille', 'canin']);
      expect(f.region, 'Ouest');
      expect(f.organisationId, 'o');
      expect(f.name, '');
      expect(f.country, isNull);
      expect(f.isDirty, isTrue);
      expect(f.attributes, {'k': 1});
      expect(f.numOf('n'), 4.5);
      expect(f.numOf('missing'), isNull);
      expect(Farm({'id': 'g', 'n': 3}).numOf('n'), 3);
    });

    test('Batch: age includes the age at placement, count never negative', () {
      final b = Batch({'id': 'b', 'start_date': '2026-11-01', 'initial_count': 10, 'attributes': {'age_at_start_days': 2}, 'production_type': 'chair'}, cumulativeMortality: 50);
      expect(b.ageDays('2026-11-10'), 11);
      expect(b.currentCount, 0);
      expect(b.isActive, isTrue);
      expect(b.referenceDate, '2026-11-01');
      expect(b.toContext(species: 'volaille')['current_count'], 0);
      expect(b.toContext(species: 'volaille')['species'], 'volaille');
      expect(Batch({'id': 'x'}).ageDays(), 0);
      expect(Batch({'id': 'x', 'code': 'C-1'}).name, 'C-1');
    });

    test('Dog and HealthEvent accessors', () {
      final d = Dog({'id': 'd', 'name': 'Rex', 'breed': 'Berger', 'sex': 'M', 'birth_date': '2025-01-01', 'chip_number': '123', 'sire_id': 's', 'dam_id': 'm'});
      expect([d.breed, d.sex, d.birthDate, d.chipNumber, d.sireId, d.damId, d.referenceDate], ['Berger', 'M', '2025-01-01', '123', 's', 'm', '2025-01-01']);
      expect(d.createdDate, '2026-11-10');
      final e = HealthEvent({'id': 'e', 'product': 'p', 'product_batch_no': 'L1', 'next_due': '2027-01-01', 'protocol_step': 's'});
      expect([e.eventType, e.subjectType, e.product, e.productBatchNo, e.nextDue, e.protocolStep, e.eventDate], ['vaccination', 'batch', 'p', 'L1', '2027-01-01', 's', '2026-11-10']);
    });

    test('ReminderView openness and offsets; TodoItem priority', () {
      ReminderView v(String status, String priority) => ReminderView(
          key: 'k', subjectType: 'batch', subjectId: 's', subjectName: 'n', step: 'st', disease: null, dueDate: '2026-11-13', status: status, priority: priority, kind: 'k');
      expect(v('en_retard', 'normale').isOpen, isTrue);
      expect(v('confirme', 'normale').isOpen, isFalse);
      expect(v('a_venir', 'normale').daysFromToday(), 3);
      expect(TodoItem.reminder(v('a_venir', 'critique')).isHigh, isTrue);
      expect(TodoItem.reminder(v('a_venir', 'normale')).isHigh, isFalse);
      final t = TodoItem.task(TaskItem({'id': 't', 'title': 'x', 'due_date': '2026-11-20'}));
      expect(t.dueDate, '2026-11-20');
      expect(t.isHigh, isFalse);
      expect(TaskItem({'id': 't'}).title, '');
      expect(TaskItem({'id': 't', 'status': 'fait'}).isDone, isTrue);
    });
  });

  group('Dates', () {
    test('calendar arithmetic in whole days', () {
      expect(Dates.today(), '2026-11-10');
      expect(Dates.addDays('2026-12-30', 3), '2027-01-02');
      expect(Dates.daysBetween('2026-11-01', '2026-11-10'), 9);
      expect(Dates.toLocal('2026-11-10'), DateTime(2026, 11, 10));
      expect(Dates.toLocal(null), isNull);
      expect(Dates.toLocal('zz'), isNull);
      expect(Dates.nowIso(), '2026-11-10T12:00:00.000Z');
      expect(Dates.monthStart('2026-11-18'), '2026-11-01');
      expect(Dates.previousMonthStart('2026-01-18'), '2025-12-01');
    });

    test('age in whole years respects the birthday', () {
      expect(Dates.ageYears('2020-11-11', '2026-11-10'), 5);
      expect(Dates.ageYears('2020-11-10', '2026-11-10'), 6);
      expect(Dates.ageYears('2030-01-01', '2026-11-10'), 0);
      expect(Dates.ageYears('2020-12-01'), 5);
    });
  });

  group('Fmt', () {
    test('numbers and money follow the mock-ups (never a hard-coded currency)', () {
      expect(Fmt.integer(1512, 'fr').replaceAll(RegExp(r'\s'), ' '), '1 512');
      expect(Fmt.integer(null, 'fr'), '—');
      expect(Fmt.integer(1512, 'en'), '1,512');
      expect(Fmt.dec(76.4, 'fr'), '76,4');
      expect(Fmt.dec(null, 'fr'), '—');
      expect(Fmt.number(34.2, 'fr'), '34,2');
      expect(Fmt.number(236.0, 'fr'), '236');
      expect(Fmt.number(null, 'fr'), '—');
      expect(Fmt.pct(76.44, 'fr'), '76,4 %');
      expect(Fmt.pct(null, 'fr'), '—');
      final symbol = currencyOf(loadResolution(), 'XAF').symbol; // symbole du pack pays, jamais en dur
      expect(Fmt.money(50000, symbol, 'fr').endsWith(' $symbol'), isTrue);
      expect(Fmt.money(1250, '€', 'fr', minorUnit: 2), '12,50 €');
      expect(Fmt.money(null, 'X', 'fr'), '—');
    });

    test('dates, offsets and chip numbers', () {
      expect(Fmt.date('2026-10-30', 'fr'), contains('2026'));
      expect(Fmt.date(null, 'fr'), '—');
      expect(Fmt.date('not a date', 'fr'), 'not a date');
      expect(Fmt.dateShort('2026-10-30', 'fr'), '30/10/2026');
      expect(Fmt.dateShort(null, 'fr'), '—');
      expect(Fmt.dateShort('bad', 'fr'), 'bad');
      expect(Fmt.time(DateTime(2026, 11, 10, 8, 5), 'fr'), '08:05');
      expect(Fmt.dayOffset(0), 'J');
      expect(Fmt.dayOffset(3), 'J-3');
      expect(Fmt.dayOffset(-2), 'J+2');
      expect(Fmt.chip('120093000418271'), '120 093 000 418 271');
      expect(Fmt.chip(null), '—');
      expect(Fmt.chip(''), '—');
    });
  });

  group('ReminderService', () {
    final res = loadResolution();
    final batch = Batch({'id': 'b1', 'name': 'Chair A', 'species': 'volaille', 'production_type': 'chair', 'start_date': '2026-11-01', 'initial_count': 100, 'status': 'en_cours'});

    List<ReminderView> build({
      List<Subject>? subjects,
      List<HealthEvent> events = const [],
      List<Map<String, dynamic>> server = const [],
      Map<String, Map<String, dynamic>> overrides = const {},
      String today = '2026-11-10',
    }) =>
        ReminderService.build(res: res, species: speciesFor(const ['volaille', 'canin']), subjects: subjects ?? [batch], events: events, serverReminders: server, overrides: overrides, today: today);

    test('protocol resolution: exact production type, generic fallback, none', () {
      expect(ReminderService.protocolFor(res, batch, 'volaille')!['code'], 'volaille_chair_cm');
      final dog = Dog({'id': 'd'});
      expect(ReminderService.protocolFor(res, dog, 'chien')!['code'], 'chien_cm');
      final other = Batch({'id': 'x', 'species': 'volaille', 'production_type': 'inconnu'});
      expect(ReminderService.protocolFor(res, other, 'volaille'), isNull);
      expect(ReminderService.diseases(res), contains('newcastle'));
    });

    test('computes the batch schedule, overdue first, with the subject count', () {
      final out = build();
      expect(out, isNotEmpty);
      expect(out.first.status, anyOf('en_retard', 'aujourdhui'));
      expect(out.every((r) => r.subjectCount == 100), isTrue);
      expect(out.map((r) => r.key), contains('b1:marek_j1'));
    });

    test('an inactive batch yields nothing; a subject without protocol yields nothing', () {
      expect(build(subjects: [Batch({'id': 'z', 'species': 'volaille', 'status': 'termine'})]), isEmpty);
      expect(build(subjects: [Batch({'id': 'z', 'species': 'volaille', 'production_type': 'inconnu', 'start_date': '2026-11-01'})]), isEmpty);
    });

    test('isolation per protocol (Q-PAR-WF-08 (3)): an engine error on one subject never prevents the others', () {
      final other = Batch({'id': 'b2', 'name': 'Chair B', 'species': 'volaille', 'production_type': 'chair', 'start_date': '2026-11-01', 'initial_count': 50, 'status': 'en_cours'});
      List<ComputedReminder> flaky({
        required Map<String, dynamic> protocol,
        required Map<String, Map<String, dynamic>> diseases,
        required Map<String, dynamic> subject,
        required List<HealthEventInput> events,
        required String today,
      }) {
        if (subject['id'] == 'b1') throw StateError('moteur');
        return ReminderEngine.compute(protocol: protocol, diseases: diseases, subject: subject, events: events, today: today);
      }

      final out = ReminderService.build(
          res: res, species: speciesFor(const ['volaille']), subjects: [batch, other], events: const [], serverReminders: const [], overrides: const {}, today: '2026-11-10', compute: flaky);
      expect(out, isNotEmpty);
      expect(out.every((r) => r.subjectId == 'b2'), isTrue);
    });

    test('a recorded vaccination closes its step', () {
      final ev = HealthEvent({'id': 'e', 'subject_id': 'b1', 'subject_type': 'batch', 'event_date': '2026-11-02', 'protocol_step': 'marek_j1', 'disease': 'marek', 'event_type': 'vaccination'});
      expect(build(events: [ev]).map((r) => r.key), isNot(contains('b1:marek_j1')));
    });

    test('server rows: attach id, closed ones drop the step, server-only ones are added', () {
      final out = build(server: [
        {'id': 'srv1', 'subject_id': 'b1', 'protocol_step': 'newcastle_bi_j7', 'status': 'envoye'},
        {'id': 'srv2', 'subject_id': 'b1', 'protocol_step': 'marek_j1', 'status': 'confirme'},
        {'id': 'srv3', 'subject_id': 'b1', 'step': 'custom', 'due_date': '2026-11-20', 'priority': 'haute', 'disease': 'rage', 'source_type': 'veto'},
        {'id': 'srv4', 'subject_id': 'b1', 'step': 'nodue'},
        {'subject_id': null, 'step': 'x'},
      ]);
      expect(out.firstWhere((r) => r.key == 'b1:newcastle_bi_j7').serverId, 'srv1');
      expect(out.map((r) => r.key), isNot(contains('b1:marek_j1')));
      final custom = out.firstWhere((r) => r.key == 'b1:custom');
      expect(custom.priority, 'haute');
      expect(custom.kind, 'veto');
      expect(custom.subjectName, 'Chair A');
      expect(custom.status, 'a_venir');
      expect(out.map((r) => r.key), isNot(contains('b1:nodue')));
    });

    test('overrides: cancel and confirm hide, snooze moves the date forward only', () {
      final base = build();
      final out = build(overrides: {
        'b1:marek_j1': {'cancelled': true},
        'b1:newcastle_bi_j7': {'confirmed_on': '2026-11-10'},
        'b1:gumboro_j12': {'snoozed_until': '2026-12-31'},
        'b1:newcastle_rappel_j19': {'snoozed_until': '2020-01-01'},
      });
      final keys = out.map((r) => r.key);
      expect(base.map((r) => r.key), containsAll(['b1:marek_j1', 'b1:newcastle_bi_j7']));
      expect(keys, isNot(contains('b1:marek_j1')));
      expect(keys, isNot(contains('b1:newcastle_bi_j7')));
      final sn = out.firstWhere((r) => r.key == 'b1:gumboro_j12');
      expect(sn.dueDate, '2026-12-31');
      expect(sn.status, 'a_venir');
      expect(out.firstWhere((r) => r.key == 'b1:newcastle_rappel_j19').dueDate,
          base.firstWhere((r) => r.key == 'b1:newcastle_rappel_j19').dueDate,
          reason: 'a snooze earlier than the due date changes nothing');
    });

    test('dog rabies schedule is mandatory and certified', () {
      final dog = Dog({'id': 'd1', 'name': 'Rex', 'birth_date': '2026-09-01'});
      final out = build(subjects: [dog]);
      final rage = out.firstWhere((r) => r.step == 'rage_m3');
      expect(rage.certificate, isTrue);
      expect(rage.disease, 'rage');
    });
  });
}
