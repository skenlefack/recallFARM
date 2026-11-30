// Strict date reading of the expression engine (EXPRESSIONS.md, "Dates"; RG-PAR-02). The grammar itself is proved
// by the shared vectors (expressions.json, read here by expressions_test.dart and by jest engines.spec.ts); this file
// checks the calendar arithmetic against an independent oracle (DateTime.utc) on every day of 1899-2101, one day in
// 13 over 0000-01-01..9999-12-31 and both bounds, like apps/api/src/params/expr/dates.spec.ts does against Date.
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/params/expr/dates.dart';
import 'package:recallfarm/core/params/form_engine.dart';

String _ymd(DateTime d) =>
    '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

void main() {
  test('day numbers: every day 1899-2101 and one day in 13 over 0000-9999 match DateTime.utc, both ways', () {
    final epoch = DateTime.utc(1970);
    expect(exprMinDay, DateTime.utc(0).difference(epoch).inDays);
    expect(exprMaxDay, DateTime.utc(9999, 12, 31).difference(epoch).inDays);
    final near = [DateTime.utc(1899).difference(epoch).inDays, DateTime.utc(2101, 12, 31).difference(epoch).inDays];
    var n = 0;
    for (var z = exprMinDay; z <= exprMaxDay; z += z >= near[0] && z <= near[1] ? 1 : 13) {
      final s = _ymd(epoch.add(Duration(days: z)));
      final got = civilFromDays(z);
      if (got != s) fail('civilFromDays($z) = $got, expected $s');
      final back = parseExprDate(s);
      if (back == null || back.day != z || back.us != 0) fail('parseExprDate($s) = ${back?.day}, expected $z');
      n++;
    }
    expect(n, greaterThan(73000 + 270000));
    expect(civilFromDays(exprMaxDay), '9999-12-31');
    expect(parseExprDate('9999-12-31')!.day, exprMaxDay);
    expect(civilFromDays(exprMinDay), '0000-01-01');
  });

  test('instants: offset and fraction give the UTC instant of DateTime.parse', () {
    for (final s in [
      '2026-01-11T10:00Z',
      '2026-01-11T10:00:59Z',
      '2026-01-11T00:30+01:00',
      '2026-01-11T23:59:59.999999-05:30',
      '0000-01-01T00:00+14:00',
      '9999-12-31T23:59:59.5Z',
    ]) {
      final i = parseExprDate(s)!;
      final expected = DateTime.parse(s).microsecondsSinceEpoch;
      expect(i.day * 86400000000 + i.us, expected, reason: s);
    }
  });

  test('form date field: an impossible day is refused, like TS isDateString', () {
    final e = FormEngine(FormSpec.fromJson({
      'kind': 'form',
      'code': 'f',
      'applies_to': 'dog',
      'namespace': 'subject',
      'fields': [
        {'code': 'birth_date', 'type': 'date'},
      ],
    }));
    for (final bad in ['2026-02-30', '2025-02-29', '2026-13-01', '2026-01-11T10:00Z', '20260111']) {
      expect(e.evaluate({'birth_date': bad}).errors['birth_date']?.code, 'date', reason: bad);
    }
    expect(e.evaluate({'birth_date': '2024-02-29'}).errors['birth_date'], isNull);
  });
}
