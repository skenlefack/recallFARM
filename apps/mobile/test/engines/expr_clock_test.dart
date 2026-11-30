// `now` of the expressions (EXPRESSIONS.md: context variable `YYYY-MM-DD`): the Dart engine reads no clock,
// exactly like apps/api/src/params/expr/evaluator.ts (`age_days` without a date `now` = null_operand,
// same cases as expr.branches.spec.ts « days_between, add_days and age_days »). The business date comes from
// the caller; FormEngine gives `Dates.today()` (the business clock `Dates.clock`) unless the caller sets one.
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/params/expr/expression.dart';
import 'package:recallfarm/core/params/form_engine.dart';
import 'package:recallfarm/core/util/dates.dart';

void main() {
  tearDown(() => Dates.clock = DateTime.now);

  test('age_days: parity with the TS branches (no clock in the engine)', () {
    expect(Expressions.evaluate('age_days("2026-01-01")', {'now': '2026-01-11T10:00:00Z'}).value, 10);
    expect(Expressions.evaluate('age_days("2026-01-01")', {'now': '2026-01-11'}).value, 10);
    for (final now in <Object?>[null, 'hier', 20260111, '2026-02-30', '2026-1-11', '']) {
      final ctx = <String, Object?>{if (now != null) 'now': now};
      expect(Expressions.evaluate('age_days("2026-01-01")', ctx).error, 'null_operand', reason: '$now');
    }
  });

  test('the engine does not follow the device clock: without now, no value, whatever Dates.clock says', () {
    Dates.clock = () => DateTime(2026, 1, 11, 9);
    expect(Expressions.evaluate('age_days("2026-01-01")', const {}).ok, isFalse);
  });

  test('FormEngine: now = Dates.today() of the business clock, the caller date wins', () {
    final e = FormEngine(FormSpec.fromJson({
      'kind': 'form',
      'code': 'f',
      'applies_to': 'dog',
      'namespace': 'subject',
      'fields': [
        {'code': 'birth_date', 'type': 'date'},
        {'code': 'age', 'type': 'computed', 'expr': 'age_days(subject.birth_date)'},
      ],
    }));
    Dates.clock = () => DateTime(2026, 3, 1, 23, 30);
    expect(e.evaluate({'birth_date': '2026-02-01'}).computed['age'], 28);
    Dates.clock = () => DateTime(2026, 3, 2, 0, 5);
    expect(e.evaluate({'birth_date': '2026-02-01'}).computed['age'], 29);
    expect(e.evaluate({'birth_date': '2026-02-01'}, context: {'now': '2026-02-11'}).computed['age'], 10);
  });
}
