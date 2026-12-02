import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/params/expr/evaluator.dart' show kExprBudget;
import 'package:recallfarm/core/params/expr/expression.dart';

import 'vectors.dart';

void main() {
  final vectors = loadJson('vectors/expressions.json');
  final context = Map<String, Object?>.from(vectors['context'] as Map);
  final cases = (vectors['cases'] as List).cast<Map<String, dynamic>>();

  group('expressions.json (shared vectors)', () {
    for (final c in cases) {
      final expr = c['expr'] as String;
      // A case may carry its own `context` (version 2): its keys replace those of the common context (shallow).
      final own = c['context'] as Map?;
      final ctx = own == null ? context : {...context, ...Map<String, Object?>.from(own)};
      test(own == null ? expr : '$expr $own', () {
        final r = Expressions.evaluate(expr, ctx);
        if (c.containsKey('error')) {
          expect(r.ok, isFalse, reason: 'expected error ${c['error']}, got $r');
          expect(r.error, c['error']);
        } else {
          expect(r.ok, isTrue, reason: 'unexpected error $r');
          expect(deepEquals(r.value, c['value']), isTrue,
              reason: 'expected ${c['value']}, got ${r.value}');
        }
      });
    }
  });

  group('extra expression behaviour', () {
    test('a former budget probe (10 001 items) is now refused by the source length: still budget', () {
      final big = '[${List.filled(10001, '1').join(', ')}]';
      expect(Expressions.evaluate(big, const {}).error, 'budget');
    });
    test('operation budget: kept on a compiled tree, with a smaller budget than any source reaches', () {
      // With the source limit no accepted source reaches 10 000 operations; the rule stays (EXPRESSIONS.md « Budget »).
      expect(kExprBudget, 10000);
      final list = Expressions.compile('[1, 1, 1]'); // 4 nodes
      expect(list.evaluate(const {}, budget: 4).value, [1, 1, 1]);
      expect(list.evaluate(const {}, budget: 3).error, 'budget');
    });
    test('source limited to 1 000 UTF-16 code units, checked before any analysis (Q-PAR-WF-03)', () {
      expect(kExprMaxSourceLength, 1000);
      final atLimit = 'size([${List.filled(494, '1').join(',')}]) >= 0';
      expect(atLimit.length, 1000);
      expect(Expressions.evaluate(atLimit, const {}).value, isTrue);
      expect(Expressions.evaluate('$atLimit ', const {}).error, 'budget');
      // Broken or unknown sources over the limit are budget, not syntax nor unknown_function: nothing is analysed.
      expect(Expressions.compile('(' * 1001).evaluate(const {}).error, 'budget');
      expect(Expressions.evaluate('nope(${'1,' * 500}1)', const {}).error, 'budget');
      // An emoji is 2 code units (Dart String.length, as JS): 505 runes but 1 001 units.
      final emoji = "'${'\u{1F600}' * 496}x' != ''";
      expect(emoji.runes.length, 505);
      expect(Expressions.evaluate(emoji, const {}).error, 'budget');
      // The most deeply nested source within the limit parses on a normal stack.
      expect(Expressions.evaluate('${'(' * 499}1${')' * 499}', const {}).value, 1);
    });
    test('a stack exhausted while parsing is budget, never thrown nor cached (suite 4, compile)', () {
      // Recurse until the stack overflows, then compile from the deepest frame that can still call: the parser
      // (about ten frames per nesting level) overflows inside compile, which must answer budget instead of throwing.
      final nested = '${'(' * 400}1${')' * 400}';
      ExprResult atStackLimit(int depth) {
        try {
          return atStackLimit(depth + 1);
        } on StackOverflowError {
          return Expressions.compile(nested).evaluate(const {});
        }
      }

      expect(atStackLimit(0).error, 'budget');
      // Not cached: on a normal stack the same source is fine, for forms, alerts, indicators and guards alike.
      expect(Expressions.evaluate(nested, const {}).value, 1);
    });
    test('missing field on null is null', () {
      expect(Expressions.evaluate('a.b.c', const {}).value, isNull);
    });
    test('unterminated string is a syntax error', () {
      expect(Expressions.evaluate("'abc", const {}).error, 'syntax');
    });
    test('laying rate form expression', () {
      final r = Expressions.evaluate(
        'log.present_count > 0 && has(log.eggs) ? round(log.eggs / log.present_count * 100, 1) : null',
        {
          'log': {'present_count': 1978, 'eggs': 1512}
        },
      );
      expect(r.value, 76.4);
    });
  });
}
