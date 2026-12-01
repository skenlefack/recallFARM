// packages/params/vectors/workflows.json (version 1), every group: ENGINES.md §7, EF-PAR-08, RG-PAR-02.
// The TypeScript twin (apps/api/src/params/engine/workflows.spec.ts) reads the same file: a divergence
// fails one of them.
import 'dart:collection';

import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/params/resolution.dart';
import 'package:recallfarm/core/params/workflow_engine.dart';

import 'vectors.dart';

void main() {
  final v = loadJson('vectors/workflows.json');
  final workflows = Map<String, dynamic>.from(v['workflows'] as Map);
  Object? def(Map c) => c.containsKey('ref') ? workflows[c['ref']] : c['inline'];
  List<Map<String, dynamic>> cases(String g) => (v[g] as List).cast<Map<String, dynamic>>();
  Map<String, Object?> ctx(Object? c) => c == null ? const {} : Map<String, Object?>.from(c as Map);

  test('every group of the vector is read by this file', () {
    expect(v['version'], 1);
    expect(v.keys.toSet(), {'version', 'note', 'workflows', 'structure', 'available', 'validate', 'resolution'});
    for (final g in ['structure', 'available', 'validate']) {
      for (final c in cases(g)) {
        if (c.containsKey('ref')) expect(workflows.containsKey(c['ref']), isTrue, reason: c['name'] as String);
      }
    }
  });

  group('structure', () {
    for (final c in cases('structure')) {
      test(c['name'] as String, () {
        expect([for (final e in WorkflowEngine.errors(def(c))) e.toJson()], c['errors']);
      });
    }
  });

  group('available', () {
    for (final c in cases('available')) {
      test(c['name'] as String, () {
        expect(WorkflowEngine.available(def(c), c['state'], ctx(c['context'])).toJson(), c['expect']);
      });
    }
  });

  group('validate', () {
    for (final c in cases('validate')) {
      test(c['name'] as String, () {
        expect(WorkflowEngine.validate(def(c), c['state'], c['transition'], ctx(c['context'])).toJson(), c['expect']);
      });
    }
  });

  group('resolution (generic resolution, then the engine on the resolved workflow)', () {
    for (final c in cases('resolution')) {
      test(c['name'] as String, () {
        final packs = [for (final p in c['packs'] as List) ParamPack.fromJson(Map<String, dynamic>.from(p as Map))];
        final r = Resolver.resolve(packs);
        final e = c['expect'] as Map;
        final wf = r.get('workflow', c['code'] as String);
        expect([for (final x in r.rejected) x.toJson()], e['rejected']);
        expect([for (final t in wf!['transitions'] as List) (t as Map)['code']], e['transition_codes']);
        expect([for (final x in WorkflowEngine.errors(wf)) x.toJson()], e['errors']);
        final a = e['available'] as Map;
        expect(WorkflowEngine.available(wf, a['state'], ctx(a['context'])).toJson(), a['result']);
        final t = e['validate'] as Map;
        expect(WorkflowEngine.validate(wf, t['state'], t['transition'], ctx(t['context'])).toJson(), t['result']);
      });
    }
  });

  group('behaviour outside the vectors', () {
    final wf = workflows['pension'] as Map;

    test('a guard over the expression budget is a guard_error "budget" (1 000 UTF-16 code units, Q-PAR-WF-03)', () {
      final big = {
        ...wf,
        'transitions': [
          {'code': 'lourde', 'from': ['demande'], 'to': 'admis', 'guard': 'size([${List.filled(10001, '1').join(', ')}]) > 0'},
        ],
      };
      expect(WorkflowEngine.validate(big, 'demande', 'lourde', const {}).toJson(),
          {'ok': false, 'error': 'guard_error', 'expr_error': 'budget'});
      final longest = 'size([${List.filled(494, '1').join(',')}]) >= 0'; // 1 000 code units: accepted
      expect(longest.length, 1000);
      Map withGuard(String g) => {
            ...wf,
            'transitions': [
              {'code': 'lourde', 'from': ['demande'], 'to': 'admis', 'guard': g},
            ],
          };
      expect(WorkflowEngine.validate(withGuard(longest), 'demande', 'lourde', const {}).toJson()['ok'], isTrue);
      expect(WorkflowEngine.validate(withGuard(' $longest'), 'demande', 'lourde', const {}).toJson(),
          {'ok': false, 'error': 'guard_error', 'expr_error': 'budget'});
    });

    test('the returned actions are copies: mutating them does not touch the workflow', () {
      final r = WorkflowEngine.validate(wf, 'demande', 'admettre', {
        'subject': {'rabies_status': 'a_jour'},
      });
      r.actions.first['template'] = 'x';
      expect(((wf['transitions'] as List).first as Map)['actions'][0]['template'], 'pension_admission');
    });

    test('the action catalogue is the one of ENGINES.md §7', () {
      expect(kWorkflowActionTypes, ['notify', 'create_task', 'set_field', 'emit_event']);
    });

    test('an exception outside the language blocks that transition only, as guard_error / internal, and is logged (m5)',
        () {
      final logged = <List<Object>>[];
      void log(String t, Object e, StackTrace st) => logged.add([t, e, st]);
      final hostile = <String, Object?>{'subject': _Hostile()};
      expect(WorkflowEngine.available(wf, 'demande', hostile, log).toJson(), {
        'ok': true,
        'transitions': [
          {'code': 'admettre', 'to': 'admis', 'allowed': false, 'reason': 'guard_error', 'expr_error': 'internal'},
          {'code': 'differer', 'to': 'differe', 'allowed': false, 'reason': 'guard_error', 'expr_error': 'internal'},
          {'code': 'refuser', 'to': 'refuse', 'allowed': true},
        ],
      });
      expect([for (final l in logged) l[0]], ['admettre', 'differer']);
      // The call stack reaches the logger (N3): it names the hostile map that threw.
      expect(logged.first[2].toString(), contains('_Hostile'));
      expect(WorkflowEngine.validate(wf, 'demande', 'admettre', hostile, log).toJson(),
          {'ok': false, 'error': 'guard_error', 'expr_error': 'internal'});
      // Default logger (dart:developer): no exception either.
      expect(WorkflowEngine.validate(wf, 'demande', 'admettre', hostile).toJson()['expr_error'], 'internal');
    });

    test('a guard too long to parse is guard_error / budget for that transition only, nothing logged (m5, Q-PAR-WF-03)', () {
      final logged = <String>[];
      final deep = {
        ...wf,
        'transitions': [
          {'code': 'profonde', 'from': ['demande'], 'to': 'admis', 'guard': '${'(' * 200000}true${')' * 200000}'},
          {'code': 'refuser', 'from': ['demande'], 'to': 'refuse'},
        ],
      };
      expect(WorkflowEngine.available(deep, 'demande', const {}, (t, e, st) => logged.add('$t ${e.runtimeType}')).toJson(), {
        'ok': true,
        'transitions': [
          {'code': 'profonde', 'to': 'admis', 'allowed': false, 'reason': 'guard_error', 'expr_error': 'budget'},
          {'code': 'refuser', 'to': 'refuse', 'allowed': true},
        ],
      });
      // The language answers budget itself (source length, then stack overflow in Expressions.compile): no exception.
      expect(logged, isEmpty);
    });

    test('realistic workflow: every transition of a state under 1 ms per call (10 ms budget, margin for a slow phone)', () {
      final c = <String, Object?>{
        'subject': {'rabies_status': 'a_jour'},
      };
      const n = 2000;
      final sw = Stopwatch()..start();
      for (var i = 0; i < n; i++) {
        WorkflowEngine.available(wf, 'demande', c);
      }
      sw.stop();
      expect(sw.elapsedMicroseconds / n, lessThan(1000));
    });

    // Opt-in bench (like test/core/bench): flutter test test/engines/workflows_test.dart --dart-define=BENCH_WORKFLOWS=true
    test('bench: realistic workflow and the heaviest guards within the 1 000 code units of source (figures printed)', () {
      final c = <String, Object?>{
        'subject': {'rabies_status': 'a_jour'},
      };
      const n = 10000;
      final sw = Stopwatch()..start();
      for (var i = 0; i < n; i++) {
        WorkflowEngine.available(wf, 'demande', c);
      }
      sw.stop();
      // ignore: avoid_print
      print('workflows Dart: available(pension, demande) = ${(sw.elapsedMicroseconds / n).toStringAsFixed(1)} us par appel ($n appels)');
      // Worst guards allowed by the source limit (Q-PAR-WF-03): the widest list and the deepest nesting. First call =
      // parse + evaluation; later calls reuse the compiled expression.
      final guards = {
        'liste': 'size([${List.filled(494, '1').join(',')}]) >= 0',
        'imbrication': '${'(' * 494}true${')' * 494} == true',
      };
      guards.forEach((label, guard) {
        expect(guard.length, lessThanOrEqualTo(1000));
        final big = {
          ...wf,
          'transitions': [
            {'code': 'lourde', 'from': ['demande'], 'to': 'admis', 'guard': guard},
          ],
        };
        final first = Stopwatch()..start();
        final r = WorkflowEngine.available(big, 'demande', const {});
        first.stop();
        final again = Stopwatch()..start();
        for (var i = 0; i < 100; i++) {
          WorkflowEngine.available(big, 'demande', const {});
        }
        again.stop();
        // ignore: avoid_print
        print('workflows Dart: garde $label (${guard.length} car.) : premier appel = ${first.elapsedMicroseconds} us, '
            'appels suivants = ${(again.elapsedMicroseconds / 100).toStringAsFixed(0)} us');
        expect(r.toJson(), {
          'ok': true,
          'transitions': [
            {'code': 'lourde', 'to': 'admis', 'allowed': true},
          ],
        });
      });
    }, skip: const bool.fromEnvironment('BENCH_WORKFLOWS') ? false : 'banc : --dart-define=BENCH_WORKFLOWS=true');
  });
}

/// A subject whose fields cannot be read: an exception outside the expression language (m5).
class _Hostile extends MapBase<String, Object?> {
  @override
  Object? operator [](Object? key) => throw StateError('boom');
  @override
  void operator []=(String key, Object? value) {}
  @override
  void clear() {}
  @override
  Iterable<String> get keys => const ['rabies_status'];
  @override
  Object? remove(Object? key) => null;
}
