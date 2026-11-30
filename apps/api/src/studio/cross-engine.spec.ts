/**
 * Studio test `cross_engine` (T-43, RG-PAR-02): every case of vectors/expressions.json passes, cases with their own context
 * included (version 2, Q-EXPR-01). Regression of the merge of ff586ba (per-case context ignored by the studio runner).
 */
import { loadVectors } from '../params/engine/packs-loader';
import { expressionVectorFailures } from './studio.service';

describe('studio cross_engine on the shared expression vectors', () => {
  it('no failure, the per-case contexts are applied', () => {
    const ev = loadVectors('expressions');
    expect(ev.cases.some((c: { context?: unknown }) => c.context)).toBe(true);
    expect(expressionVectorFailures(ev).map((c) => c.expr)).toEqual([]);
  });

  it('a per-case context replaces the keys of the common context (a case read with the common context alone fails)', () => {
    const ev = { context: { now: '2026-10-27' }, cases: [{ expr: "age_days('2026-01-10')", context: { now: '2026-01-11T10:00Z' }, value: 1 }] };
    expect(expressionVectorFailures(ev)).toEqual([]);
    expect(expressionVectorFailures({ ...ev, cases: [{ ...ev.cases[0], context: undefined }] })).toHaveLength(1);
  });
});
