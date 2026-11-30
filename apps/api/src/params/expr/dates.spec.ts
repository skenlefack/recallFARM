/**
 * Strict date reading of the expression engine (EXPRESSIONS.md, "Dates"; RG-PAR-02). The grammar is proved by the
 * shared vectors (expressions.json, read by engines.spec.ts here and by expressions_test.dart in Flutter); this file
 * checks the calendar arithmetic against an independent oracle (Date, epoch milliseconds) on every day of 1899-2101,
 * one day in 13 over 0000-01-01..9999-12-31 and both bounds, like apps/mobile/test/engines/expr_dates_test.dart does
 * against DateTime.utc.
 */
import { civilFromDays, MAX_DAY, MIN_DAY, parseExprDate } from './dates';

const DAY_MS = 86_400_000;

describe('expr/dates', () => {
  it('day numbers: every day 1899-2101 and one day in 13 over 0000-9999 match Date, both ways', () => {
    expect(new Date(MIN_DAY * DAY_MS).toISOString()).toBe('0000-01-01T00:00:00.000Z');
    expect(new Date(MAX_DAY * DAY_MS).toISOString()).toBe('9999-12-31T00:00:00.000Z');
    const near = [Date.UTC(1899, 0, 1) / DAY_MS, Date.UTC(2101, 11, 31) / DAY_MS];
    let n = 0;
    for (let z = MIN_DAY; z <= MAX_DAY; z += z >= near[0] && z <= near[1] ? 1 : 13) {
      const s = new Date(z * DAY_MS).toISOString().slice(0, 10);
      const got = civilFromDays(z);
      if (got !== s) throw new Error(`civilFromDays(${z}) = ${got}, expected ${s}`);
      const back = parseExprDate(s);
      if (!back || back.day !== z || back.us !== 0) throw new Error(`parseExprDate(${s}) = ${back?.day}, expected ${z}`);
      n++;
    }
    expect(n).toBeGreaterThan(73_000 + 270_000);
    expect(civilFromDays(MAX_DAY)).toBe('9999-12-31');
    expect(parseExprDate('9999-12-31')).toEqual({ day: MAX_DAY, us: 0 });
    expect(civilFromDays(MIN_DAY)).toBe('0000-01-01');
  });

  it('instants: offset and fraction give the UTC instant (microseconds) of the same text', () => {
    const cases: Array<[string, number]> = [
      ['2026-01-11T10:00Z', Date.UTC(2026, 0, 11, 10) * 1000],
      ['2026-01-11T10:00:59Z', Date.UTC(2026, 0, 11, 10, 0, 59) * 1000],
      ['2026-01-11T00:30+01:00', Date.UTC(2026, 0, 10, 23, 30) * 1000],
      ['2026-01-11T23:59:59.999999-05:30', Date.UTC(2026, 0, 12, 5, 29, 59) * 1000 + 999_999],
      ['9999-12-31T23:59:59.5Z', Date.parse('9999-12-31T23:59:59.500Z') * 1000],
    ];
    for (const [s, us] of cases) {
      const i = parseExprDate(s);
      expect(i && i.day * 86_400_000_000 + i.us).toBe(us);
    }
    const zero = parseExprDate('0000-01-01T00:00+14:00');
    expect(zero && zero.day * 86_400_000_000 + zero.us).toBe((MIN_DAY * DAY_MS - 14 * 3_600_000) * 1000);
  });
});
