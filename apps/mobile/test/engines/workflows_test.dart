// packages/params/vectors/workflows.json (version 1), every group: ENGINES.md §7, EF-PAR-08, RG-PAR-02.
// The TypeScript twin (apps/api/src/params/engine/workflows.spec.ts) reads the same file: a divergence
// fails one of them.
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

    test('a guard over the expression budget is a guard_error "budget" (10 000 operations per guard)', () {
      final big = {
        ...wf,
        'transitions': [
          {'code': 'lourde', 'from': ['demande'], 'to': 'admis', 'guard': 'size([${List.filled(10001, '1').join(', ')}]) > 0'},
        ],
      };
      expect(WorkflowEngine.validate(big, 'demande', 'lourde', const {}).toJson(),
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

    test('measures the evaluation of every transition of a state (budget 10 ms, mesure)', () {
      final c = <String, Object?>{
        'subject': {'rabies_status': 'a_jour'},
      };
      const n = 10000;
      final sw = Stopwatch()..start();
      for (var i = 0; i < n; i++) {
        WorkflowEngine.available(wf, 'demande', c);
      }
      sw.stop();
      final perCallUs = sw.elapsedMicroseconds / n;
      // ignore: avoid_print
      print('workflows Dart: available(pension, demande) = ${perCallUs.toStringAsFixed(1)} us par appel ($n appels)');
      // Worst case of one guard: close to the 10 000 operation budget. First call = parse (about 20 000 characters)
      // + evaluation; later calls reuse the compiled expression (Expressions cache) = evaluation only.
      final big = {
        ...wf,
        'transitions': [
          {'code': 'lourde', 'from': ['demande'], 'to': 'admis', 'guard': 'size([${List.filled(9990, '1').join(', ')}]) > 0'},
        ],
      };
      final first = Stopwatch()..start();
      final r = WorkflowEngine.available(big, 'demande', const {});
      first.stop();
      final again = Stopwatch()..start();
      for (var i = 0; i < 20; i++) {
        WorkflowEngine.available(big, 'demande', const {});
      }
      again.stop();
      // ignore: avoid_print
      print('workflows Dart: garde proche du budget : analyse + evaluation = ${first.elapsedMicroseconds} us, '
          'evaluation seule (expression en cache) = ${(again.elapsedMicroseconds / 20).toStringAsFixed(0)} us');
      expect(r.toJson(), {
        'ok': true,
        'transitions': [
          {'code': 'lourde', 'to': 'admis', 'allowed': true},
        ],
      });
      expect(perCallUs, greaterThan(0));
    });
  });
}
