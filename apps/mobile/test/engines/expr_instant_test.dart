// Dates with a time of day (fix/P2-v6-mobile-socle2): same results as apps/api/src/params/expr/dates.ts.
// `days_between`/`age_days` count whole days between INSTANTS, truncated toward zero (TS `daysBetweenInstants`);
// `add_days` shifts the calendar day written in the argument (TS `addDaysTo`, first 10 characters).
// Shared vectors cover these cases since expressions.json v2 (strict grammar: EXPRESSIONS.md, "Dates").
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/params/expr/expression.dart';

Object? _v(String e, [Map<String, Object?> ctx = const {}]) => Expressions.evaluate(e, ctx).value;
String? _err(String e, [Map<String, Object?> ctx = const {}]) => Expressions.evaluate(e, ctx).error;

void main() {
  test('age_days: a time of day in now counts (22 h before d = 0 day, not -1)', () {
    expect(_v('age_days("2026-01-12")', {'now': '2026-01-11T10:00Z'}), 0);
    expect(_v('age_days("2026-01-12")', {'now': '2026-01-11'}), -1);
    expect(_v('age_days("2026-01-10")', {'now': '2026-01-11T10:00Z'}), 1);
    expect(_v('age_days("2026-01-10T12:00Z")', {'now': '2026-01-11T10:00Z'}), 0);
  });

  test('days_between: instants, truncated toward zero; an offset is applied', () {
    expect(_v('days_between("2026-01-11T10:00Z", "2026-01-12")'), 0);
    expect(_v('days_between("2026-01-12", "2026-01-11T10:00Z")'), 0);
    expect(_v('days_between("2026-01-10T23:00-05:00", "2026-01-12")'), 0); // 2026-01-11T04:00Z
    expect(_v('days_between("2026-01-01", "2026-01-31")'), 30);
    expect(_err('days_between("2026-01-11xx", "2026-01-12")'), 'type');
  });

  test('add_days: the written calendar day, not the UTC day of the instant', () {
    expect(_v('add_days("2026-01-11T23:00-05:00", 1)'), '2026-01-12');
    expect(_v('add_days("2026-01-11T10:00Z", -1)'), '2026-01-10');
  });

  test('now that starts with a date but is not one (Q-EXPR-01, TS gives NaN): type, never a number', () {
    expect(_err('age_days("2026-01-01")', {'now': '2026-01-11xx'}), 'type');
  });
}
