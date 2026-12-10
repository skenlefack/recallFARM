// packages/params/vectors/parcours.json (version 2), every group: ENGINES.md §9, D-17 P-1 to P-12, ADR-023, RG-PAR-02.
// Same reading rules as the oracle runner (tests/contract/parcours/vectors.contract.test.mjs, field `note` of the
// file) and as the TypeScript twin (apps/api/src/params/engine/parcours.spec.ts): a divergence fails one of them.
// Plus: SEC-PARC-28, 38, 41 outside the vectors, a cross test against the architect's oracle on a generated corpus
// (fails as soon as Dart and the oracle disagree on one case), and a timed budget (§9.15).
import 'dart:convert';
import 'dart:io';
import 'dart:math' show Random;

import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/params/parcours_engine.dart';

import 'vectors.dart';

typedef J = Map<String, dynamic>;

Object? _clone(Object? v) => v == null ? null : jsonDecode(jsonEncode(v));

void main() {
  final v = loadJson('vectors/parcours.json');
  final fixtures = v['fixtures'] as J;
  List<J> cases(String g) => (v[g] as List).cast<J>();

  J docOf(String name, [Object? patch]) {
    final d = _clone(fixtures[name]) as J;
    if (patch is Map) {
      patch.forEach((k, x) {
        if (x == null) {
          d.remove(k);
        } else {
          d[k as String] = _clone(x);
        }
      });
    }
    return d;
  }

  // Deep equality on the expected keys only (first level), strict below. An expected `null` requires the key.
  void subset(Object? actual, Object? expected, String label) {
    final a = actual as Map?;
    (expected as Map).forEach((k, x) {
      if (x == null) expect(a != null && a.containsKey(k), isTrue, reason: '$label : $k (present)');
      expect(a?[k], x, reason: '$label : $k');
    });
  }

  final gDefault = <String, Object?>{
    'doc': 'mini',
    'enrollment': {'start_date': '2026-03-01', 'start_day': 0},
    'journal': <Object?>[],
    'entries': <Object?>[],
    'ctx': {'today': '2026-03-04'},
  };
  J generate(Map spec) {
    final c = {...gDefault, ...spec};
    final doc = docOf(c['doc'] as String, c['patch']);
    final enr = Map<String, Object?>.from(c['enrollment'] as Map);
    final adj = ParcoursEngine.applyFarmAdjustments(doc, {
      'currency': 'XAF',
      'start_date': enr['start_date'],
      'start_day': enr['start_day'],
      'first_realisation_at': ParcoursEngine.firstRealisationAt(c['entries']),
      'utc_offset_minutes': (c['ctx'] as Map?)?['utc_offset_minutes'],
    }, c['journal']);
    final ok = adj['ok'] == true;
    final enr2 = {...enr, 'start_date': ok ? adj['start_date'] : enr['start_date']};
    // adj_patch: first-level properties of the adj replaced (forged adj, engine review (a)).
    final a2 = ok && c['adj_patch'] is Map ? {...adj, ..._clone(c['adj_patch']) as Map<String, dynamic>} : adj;
    return ParcoursEngine.generateTasks(doc, enr2, a2['ok'] == true ? a2 : null, c['entries'], c['ctx']);
  }

  J policyOf(J c) => {...(_clone(fixtures[c['policy']]) as J), ...((c['policy_patch'] as Map?) ?? const {})};

  test('version 2, every group of the vector is read by this file, unique names', () {
    expect(v['version'], 2);
    const groups = [
      'structure', 'phase', 'adjustments', 'generation', 'reminders', 'report', 'budget', 'targets', 'alerts', //
      'resolution', 'degree_days', 'withdrawal', 'anchor', 'health', 'task_log_id', 'business_date', 'first_realisation',
      'remap', 'start_preview', 'journal_order',
    ];
    expect(v.keys.toSet(), {'version', 'note', 'fixtures', ...groups});
    for (final g in groups) {
      final names = [for (final c in cases(g)) c['name']];
      expect(names, isNotEmpty, reason: g);
      expect(names.toSet().length, names.length, reason: 'duplicate names in $g');
    }
  });

  group('structure (parcoursErrors): paths and codes in order', () {
    for (final c in cases('structure')) {
      test(c['name'] as String, () {
        final doc = c['doc'] == null ? c['raw'] : docOf(c['doc'] as String, c['patch']);
        expect([for (final e in ParcoursEngine.parcoursErrors(doc)) e.toJson()], c['expected']);
      });
    }
  });

  group('phase of the day (phaseOn)', () {
    for (final c in cases('phase')) {
      test(c['name'] as String, () {
        subset(ParcoursEngine.phaseOn(docOf(c['doc'] as String, c['patch']), c['enrollment'], c['date']), c['expected'],
            c['name'] as String);
      });
    }
  });

  group('farm adjustments (journal replayed): bounds refused as in TS (SEC-PARC-27, 28)', () {
    for (final c in cases('adjustments')) {
      test(c['name'] as String, () {
        final r = ParcoursEngine.applyFarmAdjustments(docOf(c['doc'] as String, c['patch']), c['ctx'], c['journal']);
        subset(r, c['expected'] ?? const {}, c['name'] as String);
        if (c['values'] != null) subset(r['values'], c['values'], '${c['name']} (values)');
        if (c['personal_codes'] != null) {
          expect([for (final t in r['personal_tasks'] as List) t['code']], c['personal_codes'], reason: '${c['name']} (personal tasks)');
        }
      });
    }
  });

  group('task generation: statuses, windows, stable keys, idempotence (P-10)', () {
    for (final c in cases('generation')) {
      test(c['name'] as String, () {
        final name = c['name'] as String;
        final r = generate(c);
        expect(generate(c), r, reason: '$name : two identical generations');
        final e = Map<String, dynamic>.from(c['expected'] as Map);
        final occurrences = e.remove('occurrences') as List?;
        final byKey = e.remove('by_key') as Map?;
        final count = e.remove('count');
        final order = e.remove('order');
        if (order != null) expect([for (final o in r['occurrences'] as List) o['key']], order, reason: '$name : full order');
        subset(r, e, name);
        final occ = (r['occurrences'] as List?) ?? const [];
        if (occurrences != null) {
          expect(occ.length, occurrences.length, reason: '$name : count');
          for (var i = 0; i < occurrences.length; i++) {
            subset(occ[i], occurrences[i], '$name [$i]');
          }
        }
        if (count != null) expect(occ.length, count, reason: '$name : count');
        byKey?.forEach((k, o) {
          final found = occ.cast<Map>().where((x) => x['key'] == k).toList();
          expect(found, hasLength(1), reason: '$name $k');
          final want = Map<String, dynamic>.from(o as Map);
          // _absent: fields that must NOT be on the occurrence (e.g. start_frozen).
          final absent = (want.remove('_absent') as List?) ?? const [];
          subset(found.single, want, '$name $k');
          for (final f in absent) {
            expect(found.single.containsKey(f), isFalse, reason: '$name $k : $f absent');
          }
        });
        if (r['ok'] == true) {
          final keys = [for (final o in occ) (o as Map)['key']];
          expect(keys.toSet().length, keys.length, reason: '$name : unique keys');
        }
      });
    }
  });

  group('task reminders (taskReminders)', () {
    for (final c in cases('reminders')) {
      test(c['name'] as String, () {
        final g = generate(c['generation'] as Map);
        final r = ParcoursEngine.taskReminders(g['occurrences'], policyOf(c), c['today'], c['closed_on']);
        expect(r['ok'], true);
        final got = r['reminders'] as List;
        final want = (c['expected'] as Map)['reminders'] as List;
        expect(got.length, want.length, reason: '${c['name']} : count');
        for (var i = 0; i < want.length; i++) {
          subset(got[i], want[i], '${c['name']} [$i]');
        }
      });
    }
  });

  group('execution report (executionReport)', () {
    for (final c in cases('report')) {
      test(c['name'] as String, () {
        final g = generate(c['generation'] as Map);
        final r = ParcoursEngine.executionReport(g['occurrences'], policyOf(c));
        final e = Map<String, dynamic>.from(c['expected'] as Map);
        final byPhase = e.remove('by_phase') as Map?;
        subset(r, e, c['name'] as String);
        byPhase?.forEach((p, m) => subset((r['by_phase'] as Map)[p], m, '${c['name']} phase $p'));
      });
    }
  });

  group('budget in minor units, integers only', () {
    for (final c in cases('budget')) {
      test(c['name'] as String, () {
        final doc = docOf(c['doc'] as String, c['patch']);
        final adj =
            ParcoursEngine.applyFarmAdjustments(doc, {'currency': c['currency'], 'start_date': '2026-03-01'}, c['journal']);
        final r = ParcoursEngine.budget(doc, adj['values'], c['count'], c['currency']);
        subset(r, c['expected'], c['name'] as String);
        for (final k in ['cost_minor', 'revenue_minor', 'margin_minor', 'margin_per_subject_minor']) {
          if (r[k] != null) expect(r[k], isA<int>(), reason: '${c['name']} $k integer');
        }
      });
    }
  });

  group('targets, gaps, evolution', () {
    final mini = docOf('mini');
    for (final g in cases('targets')) {
      test(g['name'] as String, () {
        for (final c in (g['cases'] as List).cast<J>()) {
          final Object? r = switch (g['fn']) {
            'targetOn' => ParcoursEngine.targetOn((mini['kpis'] as List).firstWhere((k) => k['code'] == c['kpi']), c['day']),
            'compare' => ParcoursEngine.compare(c['direction'], c['tol'], c['target'], c['actual']),
            'evolution' => ParcoursEngine.evolution(c['direction'], c['tol'], c['before'], c['now']),
            _ => ParcoursEngine.kpiGaps(mini, c['day'], c['actuals'], c['closed']),
          };
          expect(r, c['expected'], reason: '${g['name']} ${jsonEncode(c)}');
        }
      });
    }
  });

  group('threshold alerts (fixed, by age, phases, blocks)', () {
    for (final c in cases('alerts')) {
      test(c['name'] as String, () {
        expect(ParcoursEngine.alertsOn(docOf('mini'), c['phase'], c['values'], c['day']), c['expected']);
      });
    }
  });

  group('global + org resolution: §1 policies, sanitary tightening, Structure locks', () {
    for (final c in cases('resolution')) {
      test(c['name'] as String, () {
        final name = c['name'] as String;
        final r = ParcoursEngine.resolveParcours(docOf(c['global'] as String, c['global_patch']), c['overlay']);
        final e = Map<String, dynamic>.from(c['expected'] as Map);
        final crit = e.remove('critical_effective') as Map?;
        crit?.forEach((path, want) {
          final parts = (path as String).split('.');
          final el = ((r['doc'] as Map)[parts[0]] as List).cast<Map>().firstWhere((x) => x['code'] == parts[1]);
          expect(parts[0] == 'health_steps' ? el['critical'] != false : el['critical'] == true, want,
              reason: '${c['name']} : effective criticality of $path');
        });
        final codes = e.remove('task_codes');
        final task = e.remove('task') as Map?;
        final step = e.remove('step') as Map?;
        final param = e.remove('param') as Map?;
        subset(r, e, name);
        final doc = r['doc'] as Map;
        Map find(String list, Object? code) => (doc[list] as List).cast<Map>().firstWhere((x) => x['code'] == code);
        if (codes != null) expect([for (final t in doc['tasks'] as List) t['code']], codes, reason: '$name : tasks');
        task?.forEach((k, x) => subset(find('tasks', k), x, '$name $k'));
        step?.forEach((k, x) => subset(find('health_steps', k), x, '$name $k'));
        param?.forEach((k, x) => subset(find('params', k), x, '$name $k'));
        expect(ParcoursEngine.parcoursErrors(doc), isEmpty, reason: '$name : resolved document valid');
      });
    }
  });

  group('degree days, withdrawal, target anchor, health protocol', () {
    for (final c in cases('degree_days')) {
      test('degree_days: ${c['name']}', () {
        expect(ParcoursEngine.degreeDaysEnd(c['start'], c['required_dd'], c['temps'], c['reference_c']), c['expected']);
      });
    }
    for (final c in cases('withdrawal')) {
      test('withdrawal: ${c['name']}', () {
        expect(ParcoursEngine.withdrawalUntil(c['act'], c['product_days'], c['floor_days']), c['expected']);
      });
    }
    for (final c in cases('anchor')) {
      test('anchor: ${c['name']}', () {
        expect(ParcoursEngine.startFromTarget(docOf(c['doc'] as String, c['patch']), c['target']), c['expected']);
      });
    }
    for (final c in cases('health')) {
      test('health: ${c['name']}', () {
        final r = ParcoursEngine.healthProtocol(docOf(c['doc'] as String, c['patch']), c['diseases'], c['closed_steps'], c['values']);
        final e = c['expected'] as Map;
        subset(r, {'ok': e['ok'], 'ignored': e['ignored']}, c['name'] as String);
        subset(r['protocol'], e['protocol'], '${c['name']} protocol');
      });
    }
  });

  group('B4: deterministic id of the parcours_task_logs lines (UUID v5, checked on the RFC 4122 example)', () {
    for (final c in cases('task_log_id')) {
      test(c['name'] as String, () {
        final got = c['namespace'] != null
            ? uuidV5(c['namespace'] as String, c['name_input'] as String)
            : taskLogId(c['enrollment_id'] as String, c['log_date'] as String);
        expect(got, c['expected']);
      });
    }
    test('the namespace is the one of the contract (x-task-log)', () {
      final f = jsonDecode(File('${_repoRoot().path}/docs/contracts/parcours.openapi.json').readAsStringSync()) as Map;
      expect((f['x-task-log'] as Map)['namespace'], kTaskLogNamespace);
    });
  });

  test('B4: the most recent valid entry decides, whatever the order of the lines', () {
    final a = generate(cases('generation').firstWhere((c) => (c['name'] as String).contains('ordre des lignes 1')));
    final b = generate(cases('generation').firstWhere((c) => (c['name'] as String).contains('ordre des lignes 2')));
    expect(jsonDecode(jsonEncode(a['occurrences'])), jsonDecode(jsonEncode(b['occurrences'])));
  });

  group('point 16: version switch, realisations attached by code and parcours day', () {
    for (final c in cases('remap')) {
      test(c['name'] as String, () {
        final oldDoc = docOf(c['old'] as String, c['old_patch']);
        final newDoc = docOf(c['new'] as String, c['new_patch']);
        final enr = c['enrollment'] as Map;
        final ctx = {'currency': 'XAF', 'start_date': enr['start_date'], 'start_day': enr['start_day']};
        final r = ParcoursEngine.remapEntries(oldDoc, newDoc, enr, ParcoursEngine.applyFarmAdjustments(oldDoc, ctx, const []),
            ParcoursEngine.applyFarmAdjustments(newDoc, ctx, const []), c['entries'], c['switched_at']);
        final e = c['expected'] as Map;
        expect(r['ok'], e['ok']);
        expect(r['orphans'], e['orphans']);
        if (e['orphan_entry_ids'] != null) {
          expect([for (final x in r['orphan_entries'] as List) (x as Map)['id']], e['orphan_entry_ids'], reason: 'orphan entries returned apart');
        }
        final got = r['entries'] as List;
        final want = e['entries'] as List;
        expect(got.length, want.length);
        for (var i = 0; i < want.length; i++) {
          subset(got[i], want[i], '${c['name']} [$i]');
        }
      });
    }
  });

  group('D-17 P-14: preview of a start date move (occurrences that would close)', () {
    for (final c in cases('start_preview')) {
      test(c['name'] as String, () {
        expect(ParcoursEngine.previewStartDate(docOf(c['doc'] as String, c['patch']), c['ctx'], c['journal'], c['candidate']),
            c['expected']);
      });
    }
  });

  test('previewStartDate: a candidate with a non-text key is read without it (no cast error)', () {
    const ctx = {'currency': 'XAF', 'start_date': '2026-03-01'};
    final plain = ParcoursEngine.previewStartDate(docOf('mini'), ctx, const [], {'date': '2026-03-03', 'at': '2026-03-01T08:00:00Z'});
    final odd = ParcoursEngine.previewStartDate(docOf('mini'), ctx, const [], <Object?, Object?>{1: 'x', null: 2, 'date': '2026-03-03', 'at': '2026-03-01T08:00:00Z'});
    expect(plain['ok'], true);
    expect(odd, plain);
    expect(ParcoursEngine.previewStartDate(docOf('mini'), ctx, const [], 'x')['reason'], 'type');
  });

  group('Q-PARC-MS01-02: canonical order of the journal (at then id), same on server, mobile and engine', () {
    for (final c in cases('journal_order')) {
      test(c['name'] as String, () {
        final entries = c['entries'] as List;
        final sorted = ParcoursEngine.canonicalJournal(entries);
        expect([for (final e in sorted) (e as Map)['id']], c['expected_ids']);
        bool keep(Object? x) => !(x as String).startsWith('x');
        expect([for (final e in ParcoursEngine.canonicalJournal(entries.reversed.toList())) (e as Map)['id']].where(keep),
            (c['expected_ids'] as List).where(keep), reason: 'independent of the arrival order');
        if (c['values'] != null) {
          subset(ParcoursEngine.applyFarmAdjustments(docOf(c['doc'] as String), c['ctx'], sorted)['values'], c['values'], 'values');
        }
      });
    }
    test('40 entries with equal instants and ids: original order kept (explicit tie-break, not a stable sort)', () {
      final entries = [for (var i = 0; i < 40; i++) {'id': 'same', 'n': i, 'at': '2026-03-01T08:00:00Z'}];
      expect([for (final e in ParcoursEngine.canonicalJournal(entries)) (e as Map)['n']], [for (var i = 0; i < 40; i++) i]);
      expect(ParcoursEngine.canonicalJournal('x'), isEmpty);
    });
  });

  group('business date of an instant (country offset) and first realisation', () {
    for (final c in cases('business_date')) {
      test('business_date: ${c['name']}', () {
        final d = ParcoursEngine.businessDate(c['at'], c['offset']);
        expect(d == null ? null : parcoursDate(d), c['expected']);
      });
    }
    for (final c in cases('first_realisation')) {
      test('first_realisation: ${c['name']}', () {
        expect(ParcoursEngine.firstRealisationAt(c['entries']), c['expected']);
      });
    }
  });

  test('the runner sees a mutation: a modified expectation fails the comparison', () {
    // Guard against a test green by omission (same guard as the oracle runner).
    final c = _clone(cases('adjustments').firstWhere((x) => (x['name'] as String).startsWith('max + 1'))) as J;
    (c['expected'] as Map)['rejected'] = <Object?>[];
    final r = ParcoursEngine.applyFarmAdjustments(docOf('mini'), c['ctx'], c['journal']);
    expect(() => subset(r, c['expected'], 'mutated'), throwsA(isA<TestFailure>()));
  });

  group('SEC-PARC-28: a value out of bounds already in the local base is ignored (default of the parcours)', () {
    test('tampered journal: p_day = 30 is refused and the task keeps its default day (7)', () {
      final doc = docOf('mini');
      const enr = {'start_date': '2026-03-01', 'start_day': 0};
      final tampered = [
        {'id': 'x1', 'type': 'param', 'code': 'p_day', 'value': 30},
        {'id': 'x2', 'type': 'task_window', 'task': 't_j5', 'before_days': 40, 'after_days': 0, 'at': '2026-03-01T08:00:00Z'},
        {'id': 'x3', 'type': 'start_date', 'date': '2026-01-01', 'at': '2026-03-01T08:00:00Z'},
      ];
      final adj = ParcoursEngine.applyFarmAdjustments(doc, {'currency': 'XAF', ...enr}, tampered);
      expect(adj['rejected'], [
        {'id': 'x1', 'reason': 'hors_bornes'},
        {'id': 'x2', 'reason': 'hors_bornes'},
        {'id': 'x3', 'reason': 'hors_bornes'},
      ]);
      expect((adj['values'] as Map)['p_day'], 7);
      expect(adj['start_date'], '2026-03-01');
      final g = ParcoursEngine.generateTasks(doc, enr, adj, const [], {'today': '2026-03-04'});
      final occ = (g['occurrences'] as List).cast<Map>();
      final tp = occ.singleWhere((o) => o['code'] == 't_param');
      expect([tp['day'], tp['due_date'], tp['ajuste']], [7, '2026-03-08', false]);
      final j5 = occ.singleWhere((o) => o['code'] == 't_j5');
      expect([j5['window_start'], j5['window_end'], j5['ajuste']], ['2026-03-05', '2026-03-08', false]);
    });

    test('a farm money value in another currency or out of bounds keeps the default price', () {
      final adj = ParcoursEngine.applyFarmAdjustments(docOf('mini'), {'currency': 'XAF', 'start_date': '2026-03-01'}, [
        {'id': 'm1', 'type': 'param', 'code': 'p_money', 'value': {'amount_minor': 10, 'currency': 'XAF'}},
        {'id': 'm2', 'type': 'param', 'code': 'p_money', 'value': {'amount_minor': 100.5, 'currency': 'XAF'}},
        {'id': 'm3', 'type': 'param', 'code': 'p_money', 'value': {'amount_minor': 150, 'currency': 'EUR'}},
      ]);
      expect(adj['rejected'], [
        {'id': 'm1', 'reason': 'hors_bornes'},
        {'id': 'm2', 'reason': 'type'},
        {'id': 'm3', 'reason': 'devise'},
      ]);
      expect((adj['values'] as Map)['p_money'], {'amount_minor': 100, 'currency': 'XAF'});
    });
  });

  group('SEC-PARC-38: a critical task is never cancelled nor silenced, postponed only inside its window', () {
    const enr = {'start_date': '2026-03-01', 'start_day': 0};
    const ctx = {'today': '2026-03-04', 'optional_statuses': ['reportee']};

    test('cancel of a critical task (parcours task and health step) is ignored; status stays computed', () {
      final doc = docOf('mini');
      final g = ParcoursEngine.generateTasks(doc, enr, null, [
        {'id': 'e1', 'key': 't_crit#0', 'state': 'annule', 'reason': 'autre', 'at': '2026-03-04T08:00:00Z'},
        {'id': 'e2', 'key': 's1#0', 'state': 'annule', 'reason': 'avis_veterinaire', 'at': '2026-03-04T08:00:00Z'},
      ], ctx);
      expect(g['ignored_entries'], [
        {'index': 0, 'reason': 'critique'},
        {'index': 1, 'reason': 'critique'},
      ]);
      final occ = (g['occurrences'] as List).cast<Map>();
      expect(occ.singleWhere((o) => o['key'] == 't_crit#0')['status'], 'en_cours');
      expect(occ.singleWhere((o) => o['key'] == 's1#0')['status'], 'a_venir');
    });

    test('an unmade critical task stays non_realisee after its window', () {
      final g = ParcoursEngine.generateTasks(docOf('mini'), enr, null, const [], {'today': '2026-03-06'});
      final o = (g['occurrences'] as List).cast<Map>().singleWhere((o) => o['key'] == 't_crit#0');
      expect([o['status'], o['critical']], ['non_realisee', true]);
    });

    test('postponing a critical task: inside the window accepted, outside refused', () {
      final doc = docOf('mini');
      final inside = ParcoursEngine.generateTasks(doc, enr, null, [
        {'id': 'e3', 'key': 't_crit#0', 'state': 'reporte', 'reason': 'meteo', 'new_date': '2026-03-05', 'at': '2026-03-04T08:00:00Z'},
      ], ctx);
      expect(inside['ignored_entries'], isEmpty);
      final o = (inside['occurrences'] as List).cast<Map>().singleWhere((o) => o['key'] == 't_crit#0');
      expect([o['reportee'], o['due_date'], o['window_end']], [true, '2026-03-05', '2026-03-06']);
      final outside = ParcoursEngine.generateTasks(doc, enr, null, [
        {'id': 'e4', 'key': 't_crit#0', 'state': 'reporte', 'reason': 'meteo', 'new_date': '2026-03-07', 'at': '2026-03-04T08:00:00Z'},
      ], ctx);
      expect(outside['ignored_entries'], [
        {'index': 0, 'reason': 'critique'},
      ]);
    });

    test('a critical reminder cannot be switched off, even by a forged journal, and stays "app" at least', () {
      final doc = docOf('mini');
      final adj = ParcoursEngine.applyFarmAdjustments(doc, {'currency': 'XAF', ...enr}, [
        {'id': 'r1', 'type': 'reminder_off', 'task': 't_crit'},
        {'id': 'r2', 'type': 'reminder_off', 'task': 's1'},
      ]);
      expect(adj['rejected'], [
        {'id': 'r1', 'reason': 'non_ajustable'},
        {'id': 'r2', 'reason': 'non_ajustable'},
      ]);
      // A forged adjusted state (reminders_off written by hand in the local base) does not silence a critical task.
      final forged = {...adj, 'reminders_off': ['t_crit']};
      final g = ParcoursEngine.generateTasks(doc, enr, forged, const [], ctx);
      final o = (g['occurrences'] as List).cast<Map>().singleWhere((o) => o['key'] == 't_crit#0');
      expect(o['reminder'], 'app');
    });

    test('a critical or sanitary window is not adjustable by the farm', () {
      final adj = ParcoursEngine.applyFarmAdjustments(docOf('mini'), {'currency': 'XAF', ...enr}, [
        {'id': 'w1', 'type': 'task_window', 'task': 't_crit', 'before_days': 0, 'after_days': 1, 'at': '2026-03-01T08:00:00Z'},
        {'id': 'w2', 'type': 'task_window', 'task': 's1', 'before_days': 0, 'after_days': 1, 'at': '2026-03-01T08:00:00Z'},
      ]);
      expect(adj['rejected'], [
        {'id': 'w1', 'reason': 'non_ajustable'},
        {'id': 'w2', 'reason': 'non_ajustable'},
      ]);
    });
  });

  group('SEC-PARC-41: Structure locks tighten only, then the farm adjustment is refused', () {
    J overlay(List<Object?> locks) => {
          'kind': 'parcours', 'code': 'org_mini', 'version': '1.0.0', 'level': 'org', //
          'base': {'code': 'mini', 'version_range': '^1.0.0'}, 'param_locks': locks,
        };

    test('a locked value freezes the parameter for members: verrouille_structure', () {
      final r = ParcoursEngine.resolveParcours(docOf('mini'), overlay([
        {'code': 'p_day', 'value': 8},
      ]));
      expect(r['rejected'], isEmpty);
      expect(r['stamp'], 'global:mini@1.0.0+org:org_mini@1.0.0');
      final doc = r['doc'] as J;
      final p = (doc['params'] as List).cast<Map>().singleWhere((x) => x['code'] == 'p_day');
      expect([p['default'], p['adjustable'], p['locked_by_org']], [8, false, true]);
      final adj = ParcoursEngine.applyFarmAdjustments(doc, {'currency': 'XAF', 'start_date': '2026-03-01'}, [
        {'id': 'a1', 'type': 'param', 'code': 'p_day', 'value': 7},
      ]);
      expect(adj['rejected'], [
        {'id': 'a1', 'reason': 'verrouille_structure'},
      ]);
      expect((adj['values'] as Map)['p_day'], 8);
    });

    test('tightened bounds: the farm is refused beyond the Structure max, accepted within', () {
      final doc = ParcoursEngine.resolveParcours(docOf('mini'), overlay([
        {'code': 'p_day', 'min': 7, 'max': 8},
      ]))['doc'];
      final adj = ParcoursEngine.applyFarmAdjustments(doc, {'currency': 'XAF', 'start_date': '2026-03-01'}, [
        {'id': 'a1', 'type': 'param', 'code': 'p_day', 'value': 9},
        {'id': 'a2', 'type': 'param', 'code': 'p_day', 'value': 8},
      ]);
      expect(adj['rejected'], [
        {'id': 'a1', 'reason': 'hors_bornes'},
      ]);
      expect(adj['accepted'], ['a2']);
    });

    test('the default is brought back inside tightened bounds (below the new max, above the new min)', () {
      final r = ParcoursEngine.resolveParcours(docOf('mini'), overlay([
        {'code': 'p_day', 'max': 6},
        {'code': 'p_dec', 'min': 3},
      ]));
      expect(r['rejected'], isEmpty);
      final params = ((r['doc'] as Map)['params'] as List).cast<Map>();
      final day = params.singleWhere((x) => x['code'] == 'p_day');
      final dec = params.singleWhere((x) => x['code'] == 'p_dec');
      expect([day['min'], day['max'], day['default'], day['adjustable'], day['locked_by_org']], [6, 6, 6, true, true]);
      expect([dec['min'], dec['max'], dec['default']], [3, 5, 3]);
    });

    test('a lock that loosens is refused whole (min down, max up, bound on money or choice, adjustable true)', () {
      final r = ParcoursEngine.resolveParcours(docOf('mini'), overlay([
        {'code': 'p_day', 'min': 5},
        {'code': 'p_dec', 'max': 6},
        {'code': 'p_money', 'min': 60},
        {'code': 'p_ch', 'max': 1},
        {'code': 'p_fixed', 'adjustable': true},
        {'code': 'p_day', 'max': 8, 'value': 9},
        null,
      ]));
      expect(r['rejected'], [
        {'property': 'param_locks.p_day', 'reason': 'desserrement'},
        {'property': 'param_locks.p_dec', 'reason': 'desserrement'},
        {'property': 'param_locks.p_money', 'reason': 'desserrement'},
        {'property': 'param_locks.p_ch', 'reason': 'desserrement'},
        {'property': 'param_locks.p_fixed', 'reason': 'desserrement'},
        {'property': 'param_locks.p_day', 'reason': 'desserrement'},
        {'property': 'param_locks.undefined', 'reason': 'inconnu'},
      ]);
      final p = ((r['doc'] as Map)['params'] as List).cast<Map>().singleWhere((x) => x['code'] == 'p_day');
      expect([p['min'], p['max'], p['default'], p.containsKey('locked_by_org')], [6, 9, 7, false]);
    });
  });

  test('an occurrence behaves as a plain JSON object (read, write, remove, extra keys, encode, compare)', () {
    final g = ParcoursEngine.generateTasks(docOf('mini'), {'start_date': '2026-03-01'}, null, const [], {'today': '2026-02-27'});
    final o = (g['occurrences'] as List).first as Map<String, dynamic>;
    final plain = jsonDecode(jsonEncode(o)) as Map<String, dynamic>;
    expect(o, plain);
    expect(o.length, plain.length);
    expect(o.keys.toList(), ['key', 'code', 'n', 'kind', 'day', 'due_date', 'window_start', 'window_end', 'phase', //
      'critical', 'category', 'reminder', 'ajuste', 'status']);
    expect([o.containsKey('reason'), o['reason'], o.remove('reason'), o.remove('local_note')], [false, null, null, null]);
    o['reason'] = 'meteo';
    o['local_note'] = 'vu';
    expect([o.containsKey('reason'), o['local_note'], o.length], [true, 'vu', plain.length + 2]);
    expect(o.keys.skip(plain.length), ['reason', 'local_note']);
    expect([o.remove('reason'), o.remove('local_note'), o.remove('status')], ['meteo', 'vu', 'a_venir' == plain['status'] ? 'a_venir' : plain['status']]);
    expect(o.containsKey('status'), isFalse);
    o.clear();
    expect([o.isEmpty, o['key'], o.containsKey('local_note')], [true, null, false]);
    final soin = ((g['occurrences'] as List).cast<Map>()).firstWhere((x) => x['kind'] == 'soin');
    final perso = ParcoursEngine.generateTasks(docOf('mini', {'tasks': [{'code': 'x', 'day': 1}]}), {'start_date': '2026-03-01'}, null,
        const [], {'today': '2026-03-04'})['occurrences'] as List;
    expect([soin['category'], (perso.first as Map).containsKey('category')], ['sante', false]);
  });

  group('invalid inputs', () {
    test('every function given an invalid document answers invalid_parcours', () {
      final bad = docOf('mini', {'duration_days': 0});
      const enr = {'start_date': '2026-03-01'};
      for (final r in [
        ParcoursEngine.applyFarmAdjustments(bad, {'currency': 'XAF', 'start_date': '2026-03-01'}, const []),
        ParcoursEngine.phaseOn(bad, enr, '2026-03-01'),
        ParcoursEngine.generateTasks(bad, enr, null, const [], {'today': '2026-03-01'}),
        ParcoursEngine.healthProtocol(bad, null),
        ParcoursEngine.budget(bad, const {}, 1, 'XAF'),
        ParcoursEngine.kpiGaps(bad, 0, const {}, false),
        ParcoursEngine.alertsOn(bad, null, const {}, 0),
        ParcoursEngine.startFromTarget(bad, '2026-03-01'),
      ]) {
        expect(r, {'ok': false, 'error': 'invalid_parcours'});
      }
    });

    test('currency, dates and start day are checked', () {
      final doc = docOf('mini');
      expect(ParcoursEngine.applyFarmAdjustments(doc, {'currency': 'xaf', 'start_date': '2026-03-01'}, const []),
          {'ok': false, 'error': 'invalid_currency'});
      expect(ParcoursEngine.applyFarmAdjustments(doc, {'currency': 'XAF', 'start_date': '2026-13-01'}, const []),
          {'ok': false, 'error': 'invalid_date'});
      expect(ParcoursEngine.applyFarmAdjustments(doc, null, const []), {'ok': false, 'error': 'invalid_currency'});
      expect(ParcoursEngine.generateTasks(doc, {'start_date': '2026-03-01', 'start_day': -1}, null, const [], {'today': '2026-03-01'}),
          {'ok': false, 'error': 'invalid_start_day'});
      expect(
          ParcoursEngine.generateTasks(
              doc, {'start_date': '2026-03-01', 'closed_on': '2026-3-6'}, null, const [], {'today': '2026-03-01'}),
          {'ok': false, 'error': 'invalid_date'});
      expect(ParcoursEngine.taskReminders(const [], fixtures['policy'], '2026/03/01'), {'ok': false, 'error': 'invalid_date'});
      expect(ParcoursEngine.withdrawalUntil('2026-03-01', -1, null), {'ok': false, 'error': 'invalid_days'});
      expect(ParcoursEngine.withdrawalUntil('2026-02-29', 1, null), {'ok': false, 'error': 'invalid_date'});
      expect(ParcoursEngine.startFromTarget(docOf('mini', {'anchor': {'type': 'cible', 'target_day': 9}}), 'x'),
          {'ok': false, 'error': 'invalid_date'});
      expect(ParcoursEngine.degreeDaysEnd('2026-03-01', 10, null, 0), {'ok': false, 'error': 'invalid_reference'});
      expect(ParcoursEngine.degreeDaysEnd('x', 10, null, 20), {'ok': false, 'error': 'invalid_date'});
      expect(ParcoursEngine.degreeDaysEnd('2026-03-01', 1000000, null, 0.1), {'ok': false, 'error': 'too_long'});
      expect(ParcoursEngine.budget(doc, {'p_loss': 10.001}, 10, 'XAF'), {'ok': false, 'error': 'invalid_loss'});
      expect(ParcoursEngine.budget(doc, {'p_loss': 10, 'p_dec': -1}, 10, 'XAF'),
          {'ok': false, 'error': 'invalid_quantity', 'line': 'l2'});
    });

    group('forged adjusted state (local base) : no error, no loop, keys unchanged (ENGINES §9.6, SEC-PARC-28)', () {
      const enr = {'start_date': '2026-03-01'};
      const ctx = {'today': '2026-03-01'};
      List<Map> occ(Map<String, Object?> adj, [Map<String, Object?> e = enr]) =>
          (ParcoursEngine.generateTasks(docOf('mini'), e, adj, const [], ctx)['occurrences'] as List).cast<Map>();
      Map<String, Object?> perso(Map<String, Object?> t) => {
            'personal_tasks': [
              {'code': 'f_x', 'window': {'before_days': 0, 'after_days': 0}, ...t},
            ],
          };

      test('every_days 0, negative, over 365 or not an integer: no occurrence of the task, the rest generated', () {
        for (final every in <Object?>[0, -2, 366, 2.5, 'x', null]) {
          final o = occ(perso({'every_days': every, 'from_day': 0, 'to_day': 9}));
          expect(o.where((x) => x['code'] == 'f_x'), isEmpty, reason: '$every');
          expect(o.length, 11, reason: '$every');
        }
      });

      test('non-integer bounds: no occurrence', () {
        for (final b in <Object?>[1.5, 'x', null]) {
          expect(occ(perso({'every_days': 2, 'from_day': b, 'to_day': 9})).where((x) => x['code'] == 'f_x'), isEmpty);
          expect(occ(perso({'every_days': 2, 'from_day': 0, 'to_day': b})).where((x) => x['code'] == 'f_x'), isEmpty);
        }
      });

      test('a series far beyond the parcours is bounded to [start_day, last day], ranks of the whole series kept', () {
        final o = occ(perso({'every_days': 3, 'from_day': -3000000, 'to_day': 900000000}), {'start_date': '2026-03-05', 'start_day': 4});
        final f = o.where((x) => x['code'] == 'f_x').toList();
        expect([for (final x in f) x['day']], [6, 9]);
        expect([for (final x in f) x['key']], ['f_x#1000002', 'f_x#1000003']);
      });

      test('forged window events (not an object, date not an integer, window out of the contract) are ignored', () {
      final clean = occ(const {});
      final forged = occ({
        'window_events': {
          't_j5': [
            5,
            {'date': 'x', 'window': {'before_days': 9, 'after_days': 9}},
            {'date': 20000, 'window': {'before_days': -1, 'after_days': 400}},
            {'date': 20000, 'window': 'w'},
          ],
          't_rec': 'x',
        },
      });
      expect(jsonEncode(forged), jsonEncode(clean));
    });

    test('day_param not an integer or outside [min, max]: the parameter default (7)', () {
        for (final v in <Object?>[7.5, 'x', null, 5, 10, -1, 1000000]) {
          final tp = occ({'values': {'p_day': v}}).singleWhere((x) => x['code'] == 't_param');
          expect([tp['day'], tp['due_date']], [7, '2026-03-08'], reason: '$v');
        }
        final ok = occ({'values': {'p_day': 9}}).singleWhere((x) => x['code'] == 't_param');
        expect(ok['day'], 9);
      });
    });

    test('a postponement with an unreadable new date is ignored (date_invalide)', () {
      final g = ParcoursEngine.generateTasks(docOf('mini'), {'start_date': '2026-03-01'}, null, [
        {'id': 'e5', 'key': 't_j5#0', 'state': 'reporte', 'reason': 'meteo', 'new_date': '2026-03-32', 'at': '2026-03-04T08:00:00Z'},
      ], {'today': '2026-03-04', 'optional_statuses': ['reportee']});
      expect(g['ignored_entries'], [
        {'index': 0, 'reason': 'date_invalide'},
      ]);
    });

    test('more than 10 000 occurrences: too_many_occurrences (§9.15)', () {
      final doc = docOf('mini', {
        'duration_days': 3650,
        'phases': [
          {'code': 'a', 'from_day': 0, 'to_day': 3649},
        ],
        'tasks': [
          for (var i = 0; i < 3; i++) {'code': 't$i', 'every_days': 1, 'category': 'c'},
        ],
        'milestones': null,
        'alerts': null,
      });
      expect(ParcoursEngine.parcoursErrors(doc), isEmpty);
      expect(ParcoursEngine.generateTasks(doc, {'start_date': '2026-03-01'}, null, const [], {'today': '2026-03-01'}),
          {'ok': false, 'error': 'too_many_occurrences'});
    });
  });

  // Cross corpus (RG-PAR-02, engine review (c)): packages/params/vectors/parcours-corpus.json, generated on the contract
  // side (tools/make-corpus.mjs, mulberry32, fixed seed) with the oracle outputs; the TS twin replays the same file.
  group('shared cross corpus (parcours-corpus.json): every case equal to the oracle result', () {
    final corpus = loadJson('vectors/parcours-corpus.json');
    final docs = corpus['docs'] as List;
    final all = (corpus['cases'] as List).cast<Map>();

    test('600 cases or more, the 17 functions, mulberry32 portable (prng_check of the seed)', () {
      expect(corpus['version'], 1);
      expect(all.length, greaterThanOrEqualTo(600));
      expect(all.map((c) => c['fn']).toSet().length, 17);
      final r = _mulberry32(corpus['seed'] as int);
      expect([for (var i = 0; i < 3; i++) (r() * 1e9).floor()], corpus['prng_check']);
    });

    test('replay', () {
      final perFn = <String, int>{};
      for (var i = 0; i < all.length; i++) {
        final c = all[i];
        final args = [
          for (final x in c['args'] as List)
            x is Map && x.length == 1 && x['\$doc'] is int ? _clone(docs[x['\$doc'] as int]) : _clone(x),
        ];
        final got = jsonDecode(jsonEncode(_runCase(c['fn'] as String, args)));
        expect(got, c['result'], reason: 'case $i ${c['fn']}');
        perFn.update(c['fn'] as String, (n) => n + 1, ifAbsent: () => 1);
      }
      // ignore: avoid_print
      print('parcours shared corpus: ${all.length} cases identical to the oracle $perFn');
    });
  });

  // Local oracle check (in addition to the shared corpus): a deterministic corpus (portable mulberry32, fixed seed) of
  // rare branches computed by this engine and by the architect's oracle
  // (tests/contract/parcours/lib/parcours-oracle.mjs, run with node). One divergence fails the test, with the case.
  test('local oracle check: Dart engine == oracle (node) on a deterministic corpus of rare branches', () {
    // Through JSON, as the oracle reads it: no object shared between two places of a case.
    final corpus = jsonDecode(jsonEncode(_Corpus(fixtures, _Mulberry(20261210)).build())) as List;
    final dir = Directory.systemTemp.createTempSync('parcours_cross_');
    try {
      final inFile = File('${dir.path}/corpus.json')..writeAsStringSync(jsonEncode(corpus));
      final outFile = File('${dir.path}/oracle.json');
      final oracle = File('${_repoRoot().path}/tests/contract/parcours/lib/parcours-oracle.mjs').absolute.uri.toString();
      final ProcessResult run;
      try {
        run = Process.runSync('node', ['--input-type=module', '-e', _nodeDriver, oracle, inFile.path, outFile.path]);
      } on ProcessException catch (e) {
        fail('node requis pour le test croise RG-PAR-02 (oracle tests/contract/parcours) : installer Node.js 22, '
            'ou lancer avec --dart-define=PARCOURS_SKIP_ORACLE=true pour l ignorer explicitement. (${e.message})');
      }
      expect(run.exitCode, 0, reason: 'node (oracle) failed: ${run.stderr}');
      final expected = jsonDecode(outFile.readAsStringSync()) as List;
      expect(expected.length, corpus.length);
      var compared = 0;
      final oracleThrows = <String>[];
      final perFn = <String, int>{};
      for (var i = 0; i < corpus.length; i++) {
        final c = corpus[i] as Map;
        final want = expected[i] as Map;
        final got = jsonDecode(jsonEncode(_runDart(c)));
        if (want.containsKey('throws')) {
          // The oracle raised on this input (a defect of the oracle, reported): the Dart engine must stay total.
          oracleThrows.add('${c['fn']}: ${want['throws']}');
          continue;
        }
        expect(got, want['result'], reason: 'case $i ${c['fn']} ${jsonEncode(c['args'])}');
        compared++;
        perFn.update(c['fn'] as String, (n) => n + 1, ifAbsent: () => 1);
      }
      // ignore: avoid_print
      print('parcours cross test: $compared cases identical to the oracle $perFn; '
          'oracle exceptions (Dart total): ${oracleThrows.length} ${oracleThrows.toSet()}');
      expect(compared, greaterThan(corpus.length * 95 ~/ 100));
    } finally {
      dir.deleteSync(recursive: true);
    }
  },
      timeout: const Timeout(Duration(minutes: 3)),
      skip: _skipOracle ? 'PARCOURS_SKIP_ORACLE=true : test croise RG-PAR-02 ignore explicitement' : false);


  test('budget (§9.15): 365 days x 20 tasks, and 500 tasks, timed', () {
    final doc = benchDoc(tasks: 20, duration: 365);
    expect(ParcoursEngine.parcoursErrors(doc), isEmpty);
    final doc500 = benchDoc(tasks: 500, duration: 365, everyDays: 0);
    expect(ParcoursEngine.parcoursErrors(doc500), isEmpty);
    const enr = {'start_date': '2026-03-01'};
    const ctx = {'today': '2026-06-01'};
    J run(J d) {
      final adj = ParcoursEngine.applyFarmAdjustments(d, {'currency': 'XAF', 'start_date': '2026-03-01'}, const []);
      return ParcoursEngine.generateTasks(d, enr, adj, const [], ctx);
    }

    final cold = Stopwatch()..start();
    final first = run(doc);
    final coldMs = cold.elapsedMicroseconds / 1000;
    expect((first['occurrences'] as List).length, 20 * 365 + 10); // + 10 health steps
    for (var i = 0; i < 5; i++) {
      run(doc);
    }
    const rounds = 20;
    final sw = Stopwatch()..start();
    for (var i = 0; i < rounds; i++) {
      run(doc);
    }
    final warm = sw.elapsedMicroseconds / rounds / 1000;
    final sw5 = Stopwatch()..start();
    for (var i = 0; i < rounds; i++) {
      expect((run(doc500)['occurrences'] as List).length, 510);
    }
    final warm500 = sw5.elapsedMicroseconds / rounds / 1000;
    // ignore: avoid_print
    print('parcours budget (JIT): 365 d x 20 tasks + 10 steps = 7310 occurrences first ${coldMs.toStringAsFixed(2)} ms, '
        'warm ${warm.toStringAsFixed(2)} ms ; 500 one-off tasks + 10 steps warm ${warm500.toStringAsFixed(2)} ms');
    expect(warm, lessThan(500)); // loose bound (machines vary); the AOT measure is in ENGINES.md §9.15
  });
}

/// A valid parcours of [duration] days with [tasks] tasks: recurring every [everyDays] day(s) (0 = one-off tasks spread
/// over the parcours), windows, reminders, one critical task out of five. No species, no country.
Map<String, dynamic> benchDoc({required int tasks, required int duration, int everyDays = 1}) => {
      'kind': 'parcours', 'code': 'bench', 'version': '1.0.0', 'level': 'global', 'duration_days': duration, //
      'phases': [
        {'code': 'p1', 'from_day': 0, 'to_day': duration ~/ 2},
        {'code': 'p2', 'from_day': duration ~/ 2 + 1, 'to_day': duration - 1},
      ],
      'tasks': [
        for (var i = 0; i < tasks; i++)
          {
            'code': 't$i',
            if (everyDays > 0) 'every_days': everyDays else 'day': i % duration,
            'window': {'before_days': i % 3, 'after_days': 1 + i % 2},
            'critical': i % 5 == 0,
            'category': 'c${i % 4}',
            'reminder': {'enabled': true},
          },
      ],
      'health_steps': [
        for (var i = 0; i < 10; i++) {'code': 's$i', 'disease': 'd$i', 'offset_days': i * 30 % duration},
      ],
      'milestones': [
        {'code': 'm1', 'day': 100, 'max_shift_days': 10},
      ],
    };

/// Root of the repository, found upwards from the working directory (works from apps/mobile or anywhere below the root).
Directory _repoRoot() {
  var d = Directory.current.absolute;
  while (true) {
    if (File('${d.path}/packages/params/vectors/parcours.json').existsSync()) return d;
    final parent = d.parent;
    if (parent.path == d.path) {
      throw StateError('repository root not found above ${Directory.current.absolute.path}');
    }
    d = parent;
  }
}

/// mulberry32 of tests/contract/parcours/tools/make-corpus.mjs (32-bit unsigned arithmetic), to check the portability
/// of the shared corpus generator (`prng_check`).
double Function() _mulberry32(int seed) {
  var a = seed & 0xffffffff;
  int imul(int x, int y) => (x * y) & 0xffffffff;
  return () {
    a = (a + 0x6d2b79f5) & 0xffffffff;
    var t = a;
    t = imul(t ^ (t >> 15), t | 1);
    t = (t ^ ((t + imul(t ^ (t >> 7), t | 61)) & 0xffffffff)) & 0xffffffff;
    return ((t ^ (t >> 14)) & 0xffffffff) / 4294967296;
  };
}

/// Runs one case of the shared corpus as `O[fn](...args)` does: missing trailing arguments are JS `undefined`.
Object? _runCase(String fn, List args) {
  Object? at(int i) => i < args.length ? args[i] : null;
  switch (fn) {
    case 'parcoursErrors':
      return [for (final e in ParcoursEngine.parcoursErrors(at(0))) e.toJson()];
    case 'phaseOn':
      return ParcoursEngine.phaseOn(at(0), at(1), at(2));
    case 'applyFarmAdjustments':
      return ParcoursEngine.applyFarmAdjustments(at(0), at(1), at(2));
    case 'generateTasks':
      return ParcoursEngine.generateTasks(at(0), at(1), at(2), at(3), at(4));
    case 'taskReminders':
      return ParcoursEngine.taskReminders(at(0), at(1), at(2), at(3));
    case 'executionReport':
      return ParcoursEngine.executionReport(at(0), at(1));
    case 'budget':
      return ParcoursEngine.budget(at(0), at(1), at(2), at(3));
    case 'resolveParcours':
      return ParcoursEngine.resolveParcours(at(0), at(1));
    case 'kpiGaps':
      return ParcoursEngine.kpiGaps(at(0), at(1), at(2), at(3));
    case 'alertsOn':
      return ParcoursEngine.alertsOn(at(0), at(1), at(2), at(3));
    case 'healthProtocol':
      return ParcoursEngine.healthProtocol(at(0), at(1), at(2), at(3));
    case 'previewStartDate':
      return ParcoursEngine.previewStartDate(at(0), at(1), at(2), at(3));
    case 'startFromTarget':
      return ParcoursEngine.startFromTarget(at(0), at(1));
    case 'degreeDaysEnd':
      return ParcoursEngine.degreeDaysEnd(at(0), at(1), at(2), at(3));
    case 'withdrawalUntil':
      return ParcoursEngine.withdrawalUntil(at(0), at(1), at(2));
    case 'businessDate':
      final d = args.length > 1 ? ParcoursEngine.businessDate(args[0], args[1]) : ParcoursEngine.businessDate(at(0));
      return d == null ? null : parcoursDate(d);
    case 'firstRealisationAt':
      return ParcoursEngine.firstRealisationAt(at(0));
  }
  throw StateError('unknown fn $fn');
}

/// Explicit opt-out of the cross test (never the default): `flutter test --dart-define=PARCOURS_SKIP_ORACLE=true`.
const bool _skipOracle = bool.fromEnvironment('PARCOURS_SKIP_ORACLE');


// ---- Cross test ------------------------------------------------------------------------------------------------------

/// A text that needs every JSON escape (canonical comparison of `bornee` values).
const String _weird = 'a"b\n\\ \t\r\b\f\u0001';

const String _nodeDriver = r'''
import { readFileSync, writeFileSync } from 'node:fs';
const [oracleUrl, inPath, outPath] = process.argv.slice(1);
const O = await import(oracleUrl);
const corpus = JSON.parse(readFileSync(inPath, 'utf8'));
const out = corpus.map((c) => {
  const a = c.args;
  let result;
  try { switch (c.fn) {
    case 'parcoursErrors': result = O.parcoursErrors(a[0]); break;
    case 'resolveParcours': result = O.resolveParcours(a[0], a[1]); break;
    case 'applyFarmAdjustments': result = O.applyFarmAdjustments(a[0], a[1], a[2]); break;
    case 'phaseOn': result = O.phaseOn(a[0], a[1], a[2]); break;
    case 'pipeline': {
      const [doc, enr, journal, entries, ctx, policy, remToday] = a;
      const first = O.firstRealisationAt(entries);
      const adj = O.applyFarmAdjustments(doc, { currency: 'XAF', start_date: enr.start_date, start_day: enr.start_day, first_realisation_at: first, utc_offset_minutes: ctx?.utc_offset_minutes }, journal);
      const e2 = { ...enr, start_date: adj.ok ? adj.start_date : enr.start_date };
      const g = O.generateTasks(doc, e2, adj.ok ? adj : null, entries, ctx);
      result = { first, adj, g };
      if (g.ok) { result.rem = O.taskReminders(g.occurrences, policy, remToday, a[7]); result.rep = O.executionReport(g.occurrences, policy); }
      break;
    }
    case 'budget': {
      const adj = O.applyFarmAdjustments(a[0], { currency: a[1], start_date: '2026-03-01' }, a[2]);
      result = adj.ok ? O.budget(a[0], adj.values, a[3], a[1]) : adj;
      break;
    }
    case 'targetOn': result = { v: O.targetOn(a[0], a[1]) }; break;
    case 'compare': result = O.compare(a[0], a[1], a[2], a[3]); break;
    case 'evolution': result = O.evolution(a[0], a[1], a[2], a[3]); break;
    case 'kpiGaps': result = O.kpiGaps(a[0], a[1], a[2], a[3]); break;
    case 'alertsOn': result = O.alertsOn(a[0], a[1], a[2], a[3]); break;
    case 'degreeDaysEnd': result = O.degreeDaysEnd(a[0], a[1], a[2], a[3]); break;
    case 'startFromTarget': result = O.startFromTarget(a[0], a[1]); break;
    case 'withdrawalUntil': result = O.withdrawalUntil(a[0], a[1], a[2]); break;
    case 'healthProtocol': result = O.healthProtocol(a[0], a[1]); break;
    case 'remapEntries': {
      const ctx = { currency: 'XAF', start_date: a[2].start_date, start_day: a[2].start_day };
      const ao = O.applyFarmAdjustments(a[0], ctx, a[3]); const an = O.applyFarmAdjustments(a[1], ctx, a[4]);
      result = O.remapEntries(a[0], a[1], a[2], ao.ok ? ao : null, an.ok ? an : null, a[5], a[6]);
      break;
    }
    case 'businessDate': { const d = O.businessDate(a[0], a[1]); result = { v: d === null ? null : O.dateOf(d) }; break; }
    case 'generateTasks': result = O.generateTasks(a[0], a[1], a[2], a[3], a[4]); break;
    case 'taskLogId': result = { v: O.taskLogId(a[0], a[1]) }; break;
    default: throw new Error('unknown fn ' + c.fn);
  } } catch (e) { return { throws: String(e && e.message) }; }
  return { result: JSON.parse(JSON.stringify(result)) };
});
writeFileSync(outPath, JSON.stringify(out));
''';

Object? _runDart(Map c) {
  final a = c['args'] as List;
  switch (c['fn']) {
    case 'parcoursErrors':
      return [for (final e in ParcoursEngine.parcoursErrors(a[0])) e.toJson()];
    case 'resolveParcours':
      return ParcoursEngine.resolveParcours(a[0], a[1]);
    case 'applyFarmAdjustments':
      return ParcoursEngine.applyFarmAdjustments(a[0], a[1], a[2]);
    case 'phaseOn':
      return ParcoursEngine.phaseOn(a[0], a[1], a[2]);
    case 'pipeline':
      final enr = a[1] as Map;
      final first = ParcoursEngine.firstRealisationAt(a[3]);
      final adj = ParcoursEngine.applyFarmAdjustments(a[0], {
        'currency': 'XAF',
        'start_date': enr['start_date'],
        'start_day': enr['start_day'],
        'first_realisation_at': first,
        'utc_offset_minutes': a[4] is Map ? (a[4] as Map)['utc_offset_minutes'] : null,
      }, a[2]);
      final ok = adj['ok'] == true;
      final e2 = {...enr, 'start_date': ok ? adj['start_date'] : enr['start_date']};
      final g = ParcoursEngine.generateTasks(a[0], e2, ok ? adj : null, a[3], a[4]);
      return {
        'first': first,
        'adj': adj,
        'g': g,
        if (g['ok'] == true) 'rem': ParcoursEngine.taskReminders(g['occurrences'], a[5], a[6], a[7]),
        if (g['ok'] == true) 'rep': ParcoursEngine.executionReport(g['occurrences'], a[5]),
      };
    case 'budget':
      final adj = ParcoursEngine.applyFarmAdjustments(a[0], {'currency': a[1], 'start_date': '2026-03-01'}, a[2]);
      return adj['ok'] == true ? ParcoursEngine.budget(a[0], adj['values'], a[3], a[1]) : adj;
    case 'targetOn':
      return {'v': ParcoursEngine.targetOn(a[0], a[1])};
    case 'compare':
      return ParcoursEngine.compare(a[0], a[1], a[2], a[3]);
    case 'evolution':
      return ParcoursEngine.evolution(a[0], a[1], a[2], a[3]);
    case 'kpiGaps':
      return ParcoursEngine.kpiGaps(a[0], a[1], a[2], a[3]);
    case 'alertsOn':
      return ParcoursEngine.alertsOn(a[0], a[1], a[2], a[3]);
    case 'degreeDaysEnd':
      return ParcoursEngine.degreeDaysEnd(a[0], a[1], a[2], a[3]);
    case 'startFromTarget':
      return ParcoursEngine.startFromTarget(a[0], a[1]);
    case 'withdrawalUntil':
      return ParcoursEngine.withdrawalUntil(a[0], a[1], a[2]);
    case 'healthProtocol':
      return ParcoursEngine.healthProtocol(a[0], a[1]);
    case 'remapEntries':
      final enr = a[2] as Map;
      final ctx = {'currency': 'XAF', 'start_date': enr['start_date'], 'start_day': enr['start_day']};
      final ao = ParcoursEngine.applyFarmAdjustments(a[0], ctx, a[3]);
      final an = ParcoursEngine.applyFarmAdjustments(a[1], ctx, a[4]);
      return ParcoursEngine.remapEntries(a[0], a[1], enr, ao['ok'] == true ? ao : null, an['ok'] == true ? an : null, a[5], a[6]);
    case 'businessDate':
      final d = ParcoursEngine.businessDate(a[0], a[1]);
      return {'v': d == null ? null : parcoursDate(d)};
    case 'generateTasks':
      return ParcoursEngine.generateTasks(a[0], a[1], a[2], a[3], a[4]);
    case 'taskLogId':
      return {'v': taskLogId(a[0] as String, a[1] as String)};
  }
  throw StateError('unknown fn ${c['fn']}');
}

/// Deterministic corpus: mutations of the vector fixtures (any node replaced or removed), random small parcours,
/// random journals and realisations, random overlays and locks. Values come from a pool that crosses every bound of
/// ENGINES.md §9 (n, n + 1, wrong types, nulls, missing keys).
class _Corpus {
  _Corpus(this.fixtures, this.r);
  final Map<String, dynamic> fixtures;
  final Random r;
  static const _absent = Object();

  static final List<Object?> _pool = [
    null, _absent, 0, 1, -1, 2, 3, 4, 5, 7, 9, 10, 12, 30, 31, 50, 90, 91, 365, 366, 3649, 3650, 2.5, 0.001, 0.0005, //
    -2.5, 1e6, 'a', 'b', 'x', 'f_x', 'a1', 'BAD', 'm1', 't_j5', 't_crit', 's1', 'p_day', 'k1', 'XAF', '', true, false,
    <Object?>[], <String, Object?>{}, ['a'], ['b', 'a'], {'before_days': 1, 'after_days': 1},
    {'before_days': 40, 'after_days': 0}, {'policy': 'libre'}, {'policy': 'verrouillee'}, {'policy': 'bornee', 'min': 0, 'max': 5},
    {'policy': 'bornee', 'values': [1, 'a']}, {'policy': 'ajout_seulement'}, '2026-03-04', '2026-02-30', '2028-02-29',
    '2026-03-01T08:00:00Z', '2026-03-02T09:00:00.5Z',
  ];

  T pick<T>(List<T> l) => l[r.nextInt(l.length)];
  /// A pool value; [allowAbsent]: may answer the "missing key" marker instead.
  Object? value({bool allowAbsent = false}) {
    final x = pick(_pool);
    if (identical(x, _absent)) return allowAbsent ? _absent : null;
    return _clone(x);
  }

  Map<String, dynamic> mini() => _clone(fixtures['mini']) as Map<String, dynamic>;

  /// Replaces (or removes) one random node of [root] (an object or list), 4 levels at most; or, one time in five,
  /// appends a copy of an element of one of its lists (duplicate codes, list limits).
  void mutate(Object root) {
    if (root is Map && r.nextInt(5) == 0) {
      final lists = root.keys.where((k) => root[k] is List && (root[k] as List).isNotEmpty).toList();
      if (lists.isNotEmpty) {
        final l = root[pick(lists)] as List;
        l.add(_clone(pick(l)));
        return;
      }
    }
    Object node = root;
    for (var depth = 0; depth < 4; depth++) {
      final keys = node is Map ? node.keys.toList() : (node as List).asMap().keys.toList();
      if (keys.isEmpty) return;
      final k = pick(keys);
      final child = node is Map ? node[k] : (node as List)[k as int];
      final descend = (child is Map || child is List) && r.nextInt(3) > 0;
      if (descend && (child is Map ? child.isNotEmpty : (child as List).isNotEmpty)) {
        node = child as Object;
        continue;
      }
      final nv = value(allowAbsent: true);
      if (node is Map) {
        if (identical(nv, _absent)) {
          node.remove(k);
        } else {
          node[k] = nv;
        }
      } else {
        (node as List)[k as int] = identical(nv, _absent) ? null : nv;
      }
      return;
    }
  }

  /// A random small parcours (valid or not), as plain JSON (untyped lists and maps, mutable).
  Map<String, dynamic> randomDoc() => _clone(_randomDoc()) as Map<String, dynamic>;

  Map<String, dynamic> _randomDoc() {
    final dur = 1 + r.nextInt(40);
    final lead = r.nextInt(4) == 0 ? r.nextInt(4) : 0;
    final cut = -lead + r.nextInt(dur + lead);
    final phases = [
      {'code': 'a', 'from_day': -lead, 'to_day': cut},
      if (cut < dur - 1) {'code': 'b', 'from_day': cut + 1, 'to_day': dur - 1},
    ];
    final tasks = <Object?>[];
    final n = r.nextInt(8);
    for (var i = 0; i < n; i++) {
      final t = <String, Object?>{'code': 't$i', 'category': pick(['c', 'd', 'e'])};
      final kind = r.nextInt(3);
      if (kind == 0) t['day'] = -lead + r.nextInt(dur + lead);
      if (kind == 1) {
        t['every_days'] = 1 + r.nextInt(5);
        if (r.nextBool()) t['from_day'] = r.nextInt(dur);
      }
      if (kind == 2) t['day_param'] = 'p_day';
      if (r.nextBool()) t['window'] = {'before_days': r.nextInt(3), 'after_days': r.nextInt(3)};
      if (r.nextInt(4) == 0) t['critical'] = true;
      if (r.nextInt(3) == 0 && t['critical'] != true) t['window_adjust'] = {'before_max': 3, 'after_max': 3};
      if (r.nextBool()) t['reminder'] = {'enabled': r.nextInt(4) > 0, if (r.nextBool()) 'channel_class': pick(['app', 'externe']), if (r.nextInt(3) == 0) 'farm_can_disable': false};
      if (r.nextInt(3) == 0) t['late_limit_days'] = r.nextInt(3);
      if (r.nextInt(3) == 0) t['phase'] = pick(['a', 'b']);
      tasks.add(t);
    }
    return {
      ...mini(),
      'duration_days': dur,
      if (lead > 0) 'lead_days': lead,
      'phases': phases,
      'tasks': tasks,
      'health_steps': [
        for (var i = 0; i < r.nextInt(3); i++)
          {'code': 's$i', 'disease': 'd$i', 'offset_days': -lead + r.nextInt(dur + lead), if (r.nextBool()) 'window': {'before_days': 0, 'after_days': r.nextInt(3)}, if (r.nextInt(4) == 0) 'critical': false},
      ],
      'params': [
        {'code': 'p_day', 'type': 'integer', 'default': 0, 'min': 0, 'max': dur - 1, 'adjustable': true},
        ...(mini()['params'] as List).where((p) => p['code'] != 'p_day'),
      ],
      'milestones': r.nextBool() ? [{'code': 'm1', 'day': r.nextInt(dur), 'max_shift_days': 1 + r.nextInt(3)}] : null,
      'kpis': mini()['kpis'],
    }..removeWhere((k, x) => x == null);
  }

  Object? journalEntry(int i, List<String> ids) {
    final id = r.nextInt(12) == 0 ? value(allowAbsent: true) : 'e$i';
    if (id is String) ids.add(id);
    final type = pick(['param', 'param', 'start_date', 'task_window', 'task_add', 'task_remove', 'reminder_off', 'reminder_on', 'milestone', 'revert', 'zz']);
    final e = <String, Object?>{
      if (!identical(id, _absent)) 'id': id,
      'type': type,
      if (r.nextInt(10) > 0) 'at': r.nextInt(8) == 0 ? value() : '2026-03-0${1 + r.nextInt(9)}T${pick(['00', '08', '22', '23'])}:${pick(['00', '30'])}:00Z',
    };
    switch (type) {
      case 'param':
        e['code'] = pick(['p_day', 'p_dec', 'p_ch', 'p_money', 'p_fixed', 'p_loss', 'zz']);
        e['value'] = r.nextInt(3) == 0
            ? {'amount_minor': pick([10, 50, 100, 150, 200, 201, 2.5]), 'currency': pick(['XAF', 'XOF', 3])}
            : r.nextBool()
                ? r.nextInt(12)
                : value();
      case 'start_date':
        e['date'] = r.nextInt(6) == 0 ? value() : '2026-0${2 + r.nextInt(2)}-${(1 + r.nextInt(28)).toString().padLeft(2, '0')}';
      case 'task_window':
        e['task'] = pick(['t0', 't1', 't2', 't_j5', 't_crit', 's1', 's0', 'f_a', 'zz']);
        e['before_days'] = r.nextInt(5) == 0 ? value() : r.nextInt(5) - 1;
        e['after_days'] = r.nextInt(5) - 1;
      case 'task_add':
        e['task'] = r.nextInt(8) == 0
            ? value()
            : {
                'code': pick(['f_a', 'f_b', 'f_c', 'x']),
                'label': pick(['Arroser', '', 'x' * 281]),
                if (r.nextBool()) 'day': r.nextInt(14) - 1 else 'every_days': r.nextInt(5),
                if (r.nextInt(3) == 0) 'from_day': r.nextInt(5),
                if (r.nextInt(3) == 0) 'to_day': r.nextInt(12),
                if (r.nextInt(3) == 0) 'window': r.nextInt(4) == 0 ? value() : {'before_days': r.nextInt(3), 'after_days': r.nextInt(35)},
                if (r.nextInt(3) == 0) 'category': pick(['eau', 'BAD', 4]),
              };
      case 'task_remove':
        e['code'] = pick(['f_a', 'f_b', 't0', 't_j5', 's1', 'zz']);
      case 'reminder_off':
      case 'reminder_on':
        e['task'] = pick(['t0', 't1', 't2', 't3', 't_j5', 't_crit', 't_daily', 's1', 'f_a', 'zz']);
      case 'milestone':
        e['code'] = pick(['m1', 'zz']);
        e['date'] = r.nextInt(6) == 0 ? value() : '2026-03-${(1 + r.nextInt(14)).toString().padLeft(2, '0')}';
      case 'revert':
        e['target'] = ids.isNotEmpty && r.nextInt(4) > 0 ? pick(ids) : value();
        if (r.nextInt(6) == 0) e['type'] = pick(['_restore_personal', '_milestone_clear']);
    }
    return r.nextInt(25) == 0 ? value() : e;
  }

  List<Object?> journal() {
    final ids = <String>[];
    return [for (var i = 0; i < r.nextInt(8); i++) journalEntry(i, ids)];
  }

  String date(int from, int span) {
    final d = DateTime.utc(2026, 3, 1).add(Duration(days: from + r.nextInt(span)));
    return '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
  }

  List<Object?> entries(Map<String, dynamic> doc) {
    final codes = [
      for (final t in (doc['tasks'] as List? ?? const [])) if (t is Map) t['code'],
      for (final s in (doc['health_steps'] as List? ?? const [])) if (s is Map) s['code'],
      'f_a', 'zz',
    ];
    return [
      for (var i = 0; i < r.nextInt(10); i++)
        r.nextInt(20) == 0
            ? value()
            : {
                if (r.nextInt(12) > 0) 'id': r.nextInt(10) == 0 ? value() : 'l${r.nextInt(4)}',
                'key': r.nextInt(15) == 0 ? value() : '${pick(codes)}#${r.nextInt(5)}',
                'state': pick(['fait', 'fait', 'fait', 'annule', 'reporte', 'retire', 'zz']),
                'at': r.nextInt(10) == 0 ? value() : '2026-03-${(1 + r.nextInt(14)).toString().padLeft(2, '0')}T${pick(['08', '09', '23'])}:00:0${r.nextInt(3)}${pick(['', '.5', '.123'])}Z',
                if (r.nextInt(8) > 0) 'done_date': r.nextInt(10) == 0 ? value() : date(-2, 16),
                if (r.nextInt(3) > 0) 'reason': pick(['meteo', 'lot_vendu', 'erreur_de_saisie', 'autre', 'zz', '']),
                if (r.nextBool()) 'new_date': r.nextInt(10) == 0 ? value() : date(-2, 16),
                if (r.nextInt(4) == 0) 'window_snapshot': r.nextInt(3) == 0 ? value() : {'start': date(0, 5), 'end': date(4, 5)},
              },
    ];
  }

  Map<String, dynamic> policy() {
    final p = _clone(fixtures['policy']) as Map<String, dynamic>;
    final rem = p['reminders'] as Map;
    rem['before_open_days'] = r.nextInt(3);
    rem['at_close'] = r.nextBool();
    rem['after_close_days'] = r.nextInt(3);
    if (r.nextInt(4) == 0) {
      rem.remove('escalation');
    } else {
      (rem['escalation'] as Map)['critical_only'] = r.nextBool();
      (rem['escalation'] as Map)['after_close_days'] = r.nextInt(4);
    }
    (p['limits'] as Map)['max_relances_per_task'] = r.nextInt(3);
    p['grave_delay_days'] = r.nextInt(4);
    return p;
  }

  Map<String, dynamic> overlay(Map<String, dynamic> g) {
    final o = <String, dynamic>{
      'kind': 'parcours', 'code': 'org_x', 'version': '0.${r.nextInt(3)}.0', 'level': 'org', //
      'base': r.nextInt(8) == 0 ? value() : {'code': r.nextInt(10) == 0 ? 'other' : g['code'], 'version_range': pick(['^1.0.0', '~1.0.0', '=1.0.0', '1.0.0', '^2.0.0', '~1.1.0', '^0.1.0', 'x'])},
    };
    final ops = r.nextInt(5);
    for (var i = 0; i < ops; i++) {
      switch (r.nextInt(7)) {
        case 0:
          o['tasks'] = [
            for (var j = 0; j < 1 + r.nextInt(3); j++)
              {
                'code': pick(['t_j5', 't_crit', 't_rec', 't_new', 't_daily']),
                if (r.nextBool()) 'day': r.nextInt(10),
                if (r.nextInt(3) == 0) 'critical': r.nextBool(),
                if (r.nextInt(3) == 0) 'sanitary': r.nextBool(),
                if (r.nextInt(3) == 0) 'window': {'before_days': r.nextInt(3), 'after_days': r.nextInt(4)},
                if (r.nextInt(4) == 0) 'category': 'zz',
              },
          ];
        case 1:
          o['health_steps'] = [
            {'code': pick(['s1', 's2', 's_new']), if (r.nextBool()) 'window': {'before_days': r.nextInt(2), 'after_days': r.nextInt(3)}, if (r.nextBool()) 'disease': 'd2', if (r.nextInt(3) == 0) 'critical': false, if (r.nextBool()) 'offset_days': r.nextInt(10)},
          ];
        case 2:
          o['param_locks'] = [
            for (var j = 0; j < 1 + r.nextInt(3); j++)
              r.nextInt(10) == 0
                  ? value()
                  : {
                      'code': pick(['p_day', 'p_dec', 'p_ch', 'p_money', 'p_fixed', 'zz']),
                      if (r.nextBool()) 'min': pick([0, 1, 6, 7, 1.5, 'x']),
                      if (r.nextBool()) 'max': pick([5, 6, 8, 9, 10, 4.5, 2, 1]),
                      if (r.nextBool()) 'value': pick([7, 8, 6, 2.5, 'b', 'c', 9.5]),
                      if (r.nextInt(3) == 0) 'adjustable': pick([false, true, null]),
                    },
          ];
        case 3:
          o['params'] = [
            {'code': pick(['p_day', 'p_new']), if (r.nextBool()) 'min': 0, if (r.nextBool()) 'default': 8, if (r.nextBool()) 'label_key': 'y', if (r.nextBool()) 'type': 'integer', if (r.nextBool()) 'max': 9, if (r.nextBool()) 'adjustable': true},
          ];
        case 4:
          o[pick(['phases', 'duration_days', 'title_key', 'kpis', 'i18n', 'sources', 'lead_days'])] =
              r.nextBool() ? value() : pick<Object?>([{'fr': {'k': 'v'}}, 1, <Object?>[], [{'code': 'k1', 'target': 6}]]);
        case 5:
          o['i18n'] = {'fr': {'t': 'Titre'}, if (r.nextBool()) 'en': {'t': 'Title'}};
        case 6:
          o[pick(['kind', 'override', 'derived_from'])] = value();
      }
    }
    return o;
  }

  List<Object?> build() {
    final out = <Object?>[];
    void add(String fn, List<Object?> args) => out.add({'fn': fn, 'args': args});

    // structure: fixture mutations and random parcours (1 to 3 mutations each)
    for (var i = 0; i < 700; i++) {
      final d = i.isEven ? mini() : randomDoc();
      for (var k = 0; k < 1 + r.nextInt(3); k++) {
        mutate(d);
      }
      add('parcoursErrors', [d]);
    }
    for (final raw in [null, 1, 'x', <Object?>[], <String, Object?>{}, true]) {
      add('parcoursErrors', [raw]);
    }
    // rare structure branches, written out
    for (final patch in <Map<String, Object?>>[
      {'kpis': [{'code': 'k', 'kpi': 'x', 'direction': 'max'}]},
      {'kpis': [{'code': 'k', 'kpi': 'x', 'direction': 'max', 'target': 'a', 'curve': [{'day': 0, 'value': 1}]}]},
      {'alerts': [{'code': 'BAD'}, 5, {'code': 'a1', 'kpi': 'k1', 'op': '>', 'threshold': 1}, {'code': 'a1'}]},
      {'alerts': [{'code': 'a', 'kpi': 'k1', 'op': '!', 'threshold': 1, 'threshold_curve': [{'day': 0, 'value': 1}, {'day': 1, 'value': 2}], 'severity': 'x'}]},
      {'alerts': [{'code': 'a', 'kpi': 'k1', 'op': '<', 'threshold': 'x', 'severity': 'info', 'phases': []}]},
      {'alerts': [{'code': 'a', 'kpi': 'k1', 'op': '<', 'threshold_curve': [{'day': 0, 'value': 1}], 'severity': 'info', 'phases': ['zz']}]},
      {'alerts': [{'code': 'a', 'kpi': 'k1', 'op': '<', 'threshold_curve': [{'day': 2, 'value': 1}, {'day': 1, 'value': 1}], 'severity': 'info'}]},
      // JS number coercions of a malformed window against window_adjust
      for (final b in <Object?>[true, false, '1', ' ', '', 'x', <Object?>[], [2], [5], ['1', 2], <String, Object?>{}, null])
        {'tasks': [{'code': 'x', 'day': 1, 'window': {'before_days': b, 'after_days': 0}, 'window_adjust': {'before_max': 1, 'after_max': 1}, 'category': 'c'}]},
    ]) {
      final d = mini();
      patch.forEach((k, x) => d[k] = _clone(x));
      add('parcoursErrors', [d]);
    }
    // adjustments
    for (var i = 0; i < 500; i++) {
      final d = i % 3 == 0 ? randomDoc() : mini();
      if (i % 7 == 0) d['allow_personal_tasks'] = false;
      if (i % 11 == 0) d.remove('start_date_adjust');
      final ctx = r.nextInt(15) == 0
          ? value()
          : {
              'currency': r.nextInt(12) == 0 ? value() : pick(['XAF', 'XAF', 'XOF']),
              'start_date': r.nextInt(12) == 0 ? value() : '2026-03-01',
              if (r.nextBool()) 'start_day': r.nextInt(3),
              if (r.nextInt(3) == 0) 'first_realisation_at': r.nextInt(5) == 0 ? value() : '2026-03-02T09:00:00Z',
              if (r.nextInt(3) == 0) 'max_personal_tasks': pick([0, 1, 2, 'x']),
            };
      add('applyFarmAdjustments', [d, ctx, r.nextInt(20) == 0 ? value() : journal()]);
    }
    // rare journal branches, written out
    for (final j in <List<Object?>>[
      [
        {'id': 'w1', 'type': 'task_window', 'task': 't_j5', 'before_days': 2, 'after_days': 3, 'at': '2026-03-01T08:00:00Z'},
        {'id': 'w2', 'type': 'task_window', 'task': 't_j5', 'before_days': 0, 'after_days': 1, 'at': '2026-03-02T08:00:00Z', 'received_at': '2026-03-12T08:00:00Z'},
        {'id': 'w3', 'type': 'task_window', 'task': 't_j5', 'before_days': 0, 'after_days': 1, 'at': '2026-03-02T08:00:00Z', 'received_at': '2026-03-03T08:00:00Z'},
        {'id': 'r1', 'type': 'revert', 'target': 'w3', 'at': '2026-03-03T09:00:00Z'},
      ],
      [
        {'id': 'a1', 'type': 'param', 'code': 'p_day', 'value': 8},
        {'id': 'r1', 'type': 'revert', 'target': 'a1'},
        {'id': 'r2', 'type': 'revert', 'target': 'a1'},
      ],
      [
        {'id': 'a1', 'type': 'task_add', 'task': {'code': 'f_a', 'label': 'Eau', 'day': 2}},
        {'id': 'a2', 'type': 'reminder_off', 'task': 'f_a'},
        {'id': 'a3', 'type': 'task_window', 'task': 'f_a', 'before_days': 1, 'after_days': 1, 'at': '2026-03-01T08:00:00Z'},
        {'id': 'a4', 'type': 'task_remove', 'code': 'f_a'},
        {'id': 'a5', 'type': 'task_add', 'task': {'code': 'f_a', 'label': 'Eau encore', 'day': 3}},
        {'id': 'r1', 'type': 'revert', 'target': 'a4'},
        {'id': 'a6', 'type': 'task_remove', 'code': 'f_a'},
        {'id': 'r2', 'type': 'revert', 'target': 'a4'},
        {'id': 'r3', 'type': 'revert', 'target': 'a6'},
      ],
      [
        {'id': 'a1', 'type': 'milestone', 'code': 'm1', 'date': '2026-03-07'},
        {'id': 'a2', 'type': 'milestone', 'code': 'm1', 'date': '2026-03-08'},
        {'id': 'r1', 'type': 'revert', 'target': 'a2'},
        {'id': 'r2', 'type': 'revert', 'target': 'a1'},
        {'id': 'a3', 'type': 'start_date', 'date': '2026-03-04', 'at': '2026-03-01T08:00:00Z'},
      ],
      [
        {'id': 'a1', 'type': 'task_add', 'task': {'code': 'f_a', 'label': 'Eau', 'every_days': 2, 'from_day': 1}},
        {'id': 'a2', 'type': 'task_window', 'task': 't_j5', 'before_days': 2, 'after_days': 3, 'at': '2026-03-01T08:00:00Z'},
        {'id': 'a3', 'type': 'start_date', 'date': '2026-03-02', 'at': '2026-03-01T09:00:00Z'},
        {'id': 'a4', 'type': 'start_date', 'date': '2026-03-03', 'at': '2026-03-04T09:00:00Z'},
      ],
    ]) {
      add('applyFarmAdjustments', [mini(), {'currency': 'XAF', 'start_date': '2026-03-01'}, j]);
    }
    // B1: the window events of a REMOVED personal task still count for the closing of the calendar (entry at day 4)
    for (final at in ['2026-03-05T08:00:00Z', '2026-03-06T08:00:00Z', '2026-03-07T08:00:00Z']) {
      add('applyFarmAdjustments', [
        mini(),
        {'currency': 'XAF', 'start_date': '2026-03-05', 'start_day': 4},
        [
          {'id': 'a1', 'type': 'task_add', 'task': {'code': 'f_a', 'label': 'Eau', 'day': 4}},
          {'id': 'a2', 'type': 'task_window', 'task': 'f_a', 'before_days': 0, 'after_days': 3, 'at': '2026-03-01T08:00:00Z'},
          {'id': 'a3', 'type': 'task_remove', 'code': 'f_a'},
          {'id': 'a4', 'type': 'start_date', 'date': '2026-03-06', 'at': at},
        ],
      ]);
    }
    // D-17 P-14 start date events, written out: same-day move after closing, tie of dates ordered by journal rank,
    // entry in the middle of the parcours (start_day > 0)
    for (final (enr, journal, today) in <(Map<String, Object?>, List<Object?>, String)>[
      (
        {'start_date': '2026-03-01', 'start_day': 0},
        [
          {'id': 's1', 'type': 'start_date', 'date': '2026-03-01', 'at': '2026-03-05T08:00:00Z'},
        ],
        '2026-03-06',
      ),
      (
        {'start_date': '2026-03-01', 'start_day': 0},
        [
          {'id': 's1', 'type': 'start_date', 'date': '2026-02-27', 'at': '2026-03-08T08:00:00Z'},
          {'id': 'w1', 'type': 'task_window', 'task': 't_j5', 'before_days': 2, 'after_days': 3, 'at': '2026-03-08T09:00:00Z'},
        ],
        '2026-03-09',
      ),
      (
        {'start_date': '2026-03-01', 'start_day': 0},
        [
          {'id': 'w1', 'type': 'task_window', 'task': 't_j5', 'before_days': 2, 'after_days': 3, 'at': '2026-03-08T08:00:00Z'},
          {'id': 's1', 'type': 'start_date', 'date': '2026-02-27', 'at': '2026-03-08T09:00:00Z'},
        ],
        '2026-03-09',
      ),
      (
        {'start_date': '2026-03-05', 'start_day': 2},
        [
          {'id': 's1', 'type': 'start_date', 'date': '2026-03-07', 'at': '2026-03-06T08:00:00Z'},
          {'id': 's2', 'type': 'start_date', 'date': '2026-03-04', 'at': '2026-03-08T08:00:00Z'},
        ],
        '2026-03-10',
      ),
    ]) {
      add('pipeline', [mini(), enr, journal, <Object?>[], {'today': today}, policy(), today, null]);
    }
    // J1 milestones, written out: two milestones known by the same occurrence, revert of a milestone (event value null),
    // milestone dated after its entry (date_future)
    final twoMs = mini()
      ..['milestones'] = [
        {'code': 'm1', 'day': 3, 'max_shift_days': 3},
        {'code': 'm2', 'day': 6, 'max_shift_days': 3},
      ];
    for (final (doc, journal, today) in <(Map<String, dynamic>, List<Object?>, String)>[
      (
        twoMs,
        [
          {'id': 'm1', 'type': 'milestone', 'code': 'm1', 'date': '2026-03-05', 'at': '2026-03-05T08:00:00Z'},
          {'id': 'm2', 'type': 'milestone', 'code': 'm2', 'date': '2026-03-08', 'at': '2026-03-08T08:00:00Z'},
        ],
        '2026-03-09',
      ),
      (
        mini(),
        [
          {'id': 'm1', 'type': 'milestone', 'code': 'm1', 'date': '2026-03-07', 'at': '2026-03-07T08:00:00Z'},
          {'id': 'r1', 'type': 'revert', 'target': 'm1', 'at': '2026-03-07T09:00:00Z'},
          {'id': 'm2', 'type': 'milestone', 'code': 'm1', 'date': '2026-03-09', 'at': '2026-03-07T10:00:00Z'},
        ],
        '2026-03-09',
      ),
    ]) {
      add('pipeline', [doc, {'start_date': '2026-03-01', 'start_day': 0}, journal, <Object?>[], {'today': today}, policy(), today, null]);
    }
    // forged adj at equal ranks: start date, then milestone, then window (KIND_ORDER), on the same effective date
    final d8 = parcoursDay('2026-03-08')!;
    for (final seqs in <List<int>>[
      [1, 1, 1],
      [2, 1, 1],
      [1, 2, 1],
      [1, 1, 2],
    ]) {
      add('generateTasks', [
        mini(),
        {'start_date': '2026-02-27', 'start_day': 0},
        {
          'start_origin': '2026-03-01',
          'start_events': [
            {'date': '2026-03-08', 'day0': '2026-02-27', 'seq': seqs[0]},
          ],
          'milestone_events': [
            {'date': '2026-03-08', 'code': 'm1', 'value': '2026-03-03', 'seq': seqs[1]},
          ],
          'window_events': {
            't_j5': [
              {'date': d8, 'window': {'before_days': 2, 'after_days': 3}, 'seq': seqs[2]},
            ],
          },
        },
        <Object?>[],
        {'today': '2026-03-09'},
      ]);
    }
    // phase of the day
    for (var i = 0; i < 200; i++) {
      final d = i.isEven ? mini() : randomDoc();
      add('phaseOn', [
        d,
        {'start_date': r.nextInt(10) == 0 ? value() : date(-3, 6), if (r.nextBool()) 'start_day': r.nextInt(12) - 2},
        r.nextInt(10) == 0 ? value() : date(-5, 50),
      ]);
    }
    // generation + reminders + report
    for (var i = 0; i < 600; i++) {
      final d = i.isEven ? mini() : randomDoc();
      final sd = r.nextInt(4) == 0 ? r.nextInt(5) - 1 : 0;
      add('pipeline', [
        d,
        {'start_date': date(-1, 4), 'start_day': sd, if (r.nextInt(4) == 0) 'closed_on': r.nextInt(8) == 0 ? value() : date(2, 10)},
        journal(),
        r.nextInt(25) == 0 ? value() : entries(d),
        {
          'today': r.nextInt(30) == 0 ? value() : date(-3, 50),
          if (r.nextBool()) 'optional_statuses': pick([<Object?>['reportee'], <Object?>[], 'reportee']),
          if (r.nextInt(4) == 0) 'suspended': pick([true, false, 1]),
          if (r.nextInt(3) == 0) 'utc_offset_minutes': pick([60, 0, -60, 120, 'x']),
          if (r.nextInt(4) == 0) 'max_backdate_days': pick([0, 1, 7, 30, 'x']),
          if (r.nextInt(4) == 0) 'mandatory_diseases': pick<Object?>([['d1'], ['d0', 3], 'd1', <Object?>[]]),
        },
        policy(),
        date(-3, 20),
        r.nextInt(4) == 0 ? (r.nextInt(6) == 0 ? value() : date(0, 15)) : null,
      ]);
    }
    // version switch (remap), business dates, task log ids
    for (var i = 0; i < 200; i++) {
      final od = i.isEven ? mini() : randomDoc();
      final nd = i % 3 == 0 ? randomDoc() : mini();
      if (i % 4 == 0 && (nd['tasks'] as List).isNotEmpty) (nd['tasks'] as List).removeAt(0);
      final enr = {'start_date': date(-1, 4), 'start_day': r.nextInt(4) == 0 ? r.nextInt(3) : 0};
      add('remapEntries', [od, nd, enr, journal(), journal(), r.nextInt(20) == 0 ? value() : entries(od), r.nextInt(10) == 0 ? value() : '2026-03-0${1 + r.nextInt(9)}T09:00:00Z']);
      add('businessDate', [r.nextInt(8) == 0 ? value() : '2026-${pick(['01', '03', '12'])}-${pick(['01', '28', '31'])}T${pick(['00', '12', '23'])}:${pick(['00', '59'])}:00${pick(['', '.5'])}Z', pick<Object?>([0, 60, -60, 1440, -1441, 2.5, null, 'x'])]);
      add('taskLogId', ['${pick(['A1B2', 'c3d4', 'E5f6-77'])}-$i', date(0, 30)]);
    }
    // resolution
    for (var i = 0; i < 400; i++) {
      final g = mini();
      if (i % 5 == 0) {
        final ov = g['override'] as Map;
        ov['tasks.window'] = {'policy': 'libre'};
        ov['title_key'] = {'policy': 'bornee', 'values': ['t', 'u']};
        ov['duration_days'] = {'policy': 'bornee', 'min': 10, 'max': 12};
        ov['phases.to_day'] = {'policy': 'verrouillee'};
        ov['kpis.target'] = {'policy': 'verrouillee'};
        ov['lead_days'] = {'policy': 'bornee', 'min': 0, 'max': 2};
        ov['sources'] = {'policy': 'bornee', 'values': [<Object?>[], 'x']};
        ov.remove('tasks.critical');
        (g['health_steps'] as List).add({'code': 's2', 'disease': 'd2', 'offset_days': 6});
      }
      if (i % 9 == 0) (g['tasks'] as List).add({'code': 't_san', 'day': 2, 'sanitary': true, 'category': 'c'});
      if (i % 13 == 0) g['code'] = pick<Object?>([7, 2.5, true, ['a', null], null]);
      add('resolveParcours', [g, r.nextInt(15) == 0 ? null : overlay(g)]);
    }
    // rare resolution branches, written out: a global without a policy on `critical`, then loosening attempts
    for (final ovl in <Map<String, Object?>>[
      {'tasks': [{'code': 't_crit', 'critical': false, 'window': {'before_days': 1, 'after_days': 1}}, {'code': 't_san', 'sanitary': false}]},
      {'health_steps': [{'code': 's2', 'window': {'before_days': 0, 'after_days': 2}}, {'code': 's1', 'critical': false}]},
      {'param_locks': [{'code': 'p_dec', 'value': 2}, {'code': 'p_loss', 'value': 12.5}, {'code': 'p_dec', 'value': 9.5}, {'code': 'p_dec', 'value': 2.0005}]},
      {'kpis': [{'code': 'k1', 'target': 6}], 'lead_days': 1, 'sources': <Object?>[]},
      // canonical comparison of `bornee` values: escapes, numbers, booleans, nulls, nested objects
      for (final t in <Object?>[_weird, 2.5, 2, true, null, {'b': 1, 'a': [1, null]}, [1.0, 'x']])
        {'title_key': t, 'sources': t},
      {'duration_days': 11}, {'duration_days': 13}, {'lead_days': 3}, {'duration_days': 'x'},
      {'health_steps': [{'code': 's1', 'late_limit_days': 9}, {'code': 's2', 'late_limit_days': 1}]},
      {'health_steps': [{'code': 's1', 'late_limit_days': 1}]},
      {'milestones': [{'code': 'm2', 'day': 6, 'max_shift_days': 1}]},
    ]) {
      final g = mini();
      g.remove('milestones');
      (g['override'] as Map)['milestones'] = {'policy': 'ajout_seulement'};
      (g['override'] as Map)['duration_days'] = {'policy': 'bornee', 'min': 10, 'max': 12};
      (g['override'] as Map).remove('tasks.critical');
      (g['tasks'] as List).add({'code': 't_san', 'day': 2, 'sanitary': true, 'category': 'c'});
      (g['health_steps'] as List).add({'code': 's2', 'disease': 'd2', 'offset_days': 6});
      ((g['health_steps'] as List).first as Map)['late_limit_days'] = 2;
      (g['override'] as Map)['kpis.target'] = {'policy': 'verrouillee'};
      (g['override'] as Map)['title_key'] = {'policy': 'bornee', 'values': [_weird, 2.5, true, null, {'a': [1, null], 'b': 1}]};
      (g['override'] as Map)['sources'] = {'policy': 'bornee', 'values': [[1, 'x'], 2]};
      add('resolveParcours', [g, {'kind': 'parcours', 'code': 'o', 'version': '1.0.0', 'level': 'org', 'base': {'code': 'mini', 'version_range': '^1.0.0'}, ..._clone(ovl) as Map<String, dynamic>}]);
    }
    // lists without a policy replaced whole by the overlay: protected elements come back, parameters tightened
    for (final ovl in <Map<String, Object?>>[
      {'tasks': [{'code': 't_new', 'day': 2, 'category': 'c'}], 'health_steps': <Object?>[]},
      {
        'params': [
          {'code': 'p_day', 'type': 'integer', 'default': 11, 'min': 5, 'max': 12, 'adjustable': true},
          {'code': 'p_dec', 'type': 'integer', 'default': 2, 'min': 1, 'max': 5, 'adjustable': true},
          {'code': 'p_ch', 'type': 'choice', 'default': 'c', 'values': ['a', 'b', 'c'], 'adjustable': true},
          {'code': 'p_money', 'type': 'money', 'by_currency': {'XAF': {'default': 100}}, 'adjustable': true},
        ],
      },
      {'biosecurity': [{'code': 'b2'}]},
    ]) {
      final g = mini();
      final ov = g['override'] as Map;
      ov.removeWhere((k, _) => (k as String).startsWith('tasks') || k.startsWith('params') || k.startsWith('health_steps'));
      g['biosecurity'] = [
        {'code': 'b1', 'critical': true},
        {'code': 'b3'},
      ];
      ((g['params'] as List).firstWhere((x) => x['code'] == 'p_fixed') as Map)['sanitary'] = true;
      add('resolveParcours', [g, {'kind': 'parcours', 'code': 'o', 'version': '1.0.0', 'level': 'org', 'base': {'code': 'mini', 'version_range': '^1.0.0'}, ..._clone(ovl) as Map<String, dynamic>}]);
    }
    // budget
    for (var i = 0; i < 300; i++) {
      final d = mini();
      if (r.nextBool()) {
        d['budget_lines'] = [
          for (var j = 0; j < 1 + r.nextInt(3); j++)
            {
              'code': 'l$j',
              'kind': pick(['cout', 'recette']),
              'basis': pick(['sujet_initial', 'sujet_final', 'lot']),
              if (r.nextInt(3) > 0) 'quantity': pick([0, 0.333, 1.5, 2, 1000000, 0.0005]) else 'quantity_param': pick(['p_dec', 'p_day', 'p_loss']),
              'price_param': 'p_money',
            },
        ];
      }
      if (r.nextInt(6) == 0) d.remove('budget_loss_param');
      final journal = [
        if (r.nextBool()) {'id': 'b1', 'type': 'param', 'code': 'p_loss', 'value': pick([0, 10, 12.5, 33.33, 50, 0.005])},
        if (r.nextBool()) {'id': 'b2', 'type': 'param', 'code': 'p_dec', 'value': pick([1, 2.5, 4.125, 5])},
        if (r.nextBool()) {'id': 'b3', 'type': 'param', 'code': 'p_money', 'value': {'amount_minor': pick([50, 99, 200]), 'currency': 'XAF'}},
      ];
      add('budget', [d, pick(['XAF', 'XAF', 'XOF']), journal, pick([0, 1, 2, 3, 5, 7, 100, 999, 10000000, 10000001, 2.5, 'x'])]);
    }
    // targets, gaps, alerts
    final m = mini();
    for (var i = 0; i < 300; i++) {
      final kpi = (m['kpis'] as List)[r.nextInt(2)];
      add('targetOn', [kpi, r.nextInt(14) - 2]);
      final dir = pick(['max', 'min']);
      final nums = [0, 5, 5.5, 6, 10, -4, 20, 18, 17, 2.5, null, 'x'];
      add('compare', [dir, pick([0, 10, null, 50]), pick(nums), pick(nums)]);
      add('evolution', [dir, pick([0, 10, null]), pick(nums), pick(nums)]);
      add('kpiGaps', [m, r.nextInt(12) - 1, {'k1': pick(nums), if (r.nextBool()) 'k2': pick(nums)}, pick([true, false, null])]);
      add('alertsOn', [m, pick(['a', 'b', null, 'zz']), {'k1': pick(nums), 'k2': pick(nums)}, r.nextInt(12) - 1]);
    }
    // degree days, withdrawal, anchor, health protocol
    for (var i = 0; i < 150; i++) {
      add('degreeDaysEnd', [
        r.nextInt(10) == 0 ? value() : '2026-03-01',
        pick([50, 0, -1, 25.5, 25.55, 'x', 300]),
        {for (var k = 0; k < r.nextInt(6); k++) date(1 + k, 1): pick([25, 24.5, 60, 0, -3, 49.9, 50, 'x', 24.55])},
        pick([20, 0, 25, 0.5, 20.05]),
      ]);
      add('withdrawalUntil', [r.nextInt(10) == 0 ? value() : '2026-03-01', pick([null, 0, 7, 12, 3650, 3651, -1, 2.5]), pick([null, 0, 5, 10])]);
      final ad = mini();
      if (r.nextInt(3) > 0) ad['anchor'] = r.nextInt(5) == 0 ? value() : {'type': pick(['cible', 'debut']), 'target_day': pick([0, 9, 10, -1])};
      add('startFromTarget', [ad, r.nextInt(8) == 0 ? value() : '2026-06-16']);
      final hd = mini();
      if (r.nextBool()) {
        hd['health_steps'] = [
          {'code': 's1', 'disease': 'd1', 'offset_days': 4, 'route': 'eau', 'withdrawal_meat_days': 7},
          {'code': 's2', 'disease': 'd2', 'offset_days': 6, if (r.nextBool()) 'withdrawal_eggs_days': 0},
        ];
      }
      if (r.nextBool()) hd['production_type'] = 'chair';
      add('healthProtocol', [hd, pick([null, <Object?>['d1'], <Object?>[], 'x'])]);
    }
    return out;
  }
}

/// [Random] over the portable mulberry32 of the contract (no dependency on dart:math's generator).
class _Mulberry implements Random {
  _Mulberry(int seed) : _next = _mulberry32(seed);
  final double Function() _next;

  @override
  int nextInt(int max) => (_next() * max).floor();

  @override
  double nextDouble() => _next();

  @override
  bool nextBool() => _next() < 0.5;
}
