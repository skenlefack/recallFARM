import { K_MIN, maskedNodes, type MaskNode } from './masking';
import { median, mean, roundDivSigned, round3 } from './stats';
import { FREEZE_GRACE_DAYS, freezeEligible, lastQuarters, quarterBounds, quarterOf, yearBefore } from './periods';

let own = 0;
/** A node with `farms` distinct owners of its own (nobody shared with another node). */
const n = (id: string, farms: number, parent: string | null = null): MaskNode => ({ id, parent, owners: new Set(Array.from({ length: farms }, () => `o${own++}`)) });
const withOwners = (id: string, parent: string | null, owners: string[]): MaskNode => ({ id, parent, owners: new Set(owners) });

describe('maskedNodes (SEC-PARC-31, k >= 5 and complementary suppression)', () => {
  it('K is 5', () => expect(K_MIN).toBe(5));

  it('masks a cell under 5 farms, publishes one at 5', () => {
    expect([...maskedNodes([n('a', 4), n('b', 5)])]).toEqual(['a']);
  });

  it('a masked total masks every child (the children would add up to the total)', () => {
    const m = maskedNodes([n('t', 4), n('c1', 5, 't'), n('c2', 5, 't')]);
    expect([...m].sort()).toEqual(['c1', 'c2', 't']);
  });

  it('one masked child under a published total: the smallest published sibling is masked too', () => {
    const m = maskedNodes([n('t', 16), n('c1', 3, 't'), n('c2', 6, 't'), n('c3', 7, 't')]);
    expect([...m].sort()).toEqual(['c1', 'c2']);
  });

  it('ties between siblings are broken by id: the result does not depend on the order of the rows', () => {
    const rows = [n('t', 20), n('c1', 2, 't'), n('c3', 6, 't'), n('c2', 6, 't'), n('c4', 6, 't')];
    expect([...maskedNodes(rows)].sort()).toEqual(['c1', 'c2']);
    expect([...maskedNodes([...rows].reverse())].sort()).toEqual(['c1', 'c2']);
  });

  it('masked children hiding 5 owners or more together are enough; empty ones hide nothing', () => {
    expect([...maskedNodes([n('t', 12), n('c1', 0, 't'), n('c2', 0, 't'), n('c3', 12, 't')])].sort()).toEqual(['c1', 'c2']);
    expect([...maskedNodes([n('t', 12), n('c1', 4, 't'), n('c2', 1, 't'), n('c3', 7, 't')])].sort()).toEqual(['c1', 'c2']); // 4 + 1 = 5 owners hidden: enough
    expect([...maskedNodes([n('t', 12), n('c1', 3, 't'), n('c2', 1, 't'), n('c3', 7, 't'), n('c4', 1, 't')])].sort()).toEqual(['c1', 'c2', 'c4']);
  });

  it('two masked children are enough: nothing more is masked', () => {
    const m = maskedNodes([n('t', 20), n('c1', 2, 't'), n('c2', 3, 't'), n('c3', 15, 't')]);
    expect([...m].sort()).toEqual(['c1', 'c2']);
  });

  it('a single child that is masked leaves no sibling to hide: the total itself is masked', () => {
    expect([...maskedNodes([n('t', 9), n('c1', 2, 't')])].sort()).toEqual(['c1', 't']);
  });

  it('a mask added by complementary suppression is propagated down and up to the next level (fixed point)', () => {
    // t > p1 (3, masked) p2 (6) ; p2 > c1 (6): p2 becomes masked next to p1, so its child c1 is masked as well.
    const m = maskedNodes([n('t', 9), n('p1', 3, 't'), n('p2', 6, 't'), n('c1', 6, 'p2')]);
    expect([...m].sort()).toEqual(['c1', 'p1', 'p2']);
  });

  it('the hidden owners are a UNION: two masked parcours that share their owners hide fewer than the sum', () => {
    // t has 9 owners; p1 = {a,b,c}, p2 = {a,b,c} (the same 3 owners follow both), p3 = 6 other owners. 3 + 3 = 6 >= 5 by sum, but 3 distinct.
    const rows = [n('t', 9), withOwners('p1', 't', ['a', 'b', 'c']), withOwners('p2', 't', ['a', 'b', 'c']), n('p3', 6, 't')];
    expect([...maskedNodes(rows)].sort()).toEqual(['p1', 'p2', 'p3']);
  });

  it('nothing is masked when every cell has 5 farms or more', () => {
    expect(maskedNodes([n('t', 12), n('c1', 5, 't'), n('c2', 7, 't')]).size).toBe(0);
  });
});

describe('integer statistics', () => {
  it('roundDivSigned rounds half away from zero', () => {
    expect([roundDivSigned(5, 2), roundDivSigned(-5, 2), roundDivSigned(4, 3), roundDivSigned(-4, 3), roundDivSigned(0, 7)]).toEqual([3, -3, 1, -1, 0]);
  });
  it('median: odd, even integer, even decimal, empty', () => {
    expect(median([5, 1, 3], true)).toBe(3);
    expect(median([1, 2, 3, 4], true)).toBe(3);
    expect(median([1, 2], false)).toBe(1.5);
    expect(median([], true)).toBeNull();
  });
  it('mean: integer and decimal', () => {
    expect(mean([1, 2], true)).toBe(2);
    expect(mean([1, 2], false)).toBe(1.5);
    expect(mean([], false)).toBeNull();
    expect(round3(1 / 3)).toBe(0.333);
  });
});

describe('fixed periods', () => {
  it('quarterOf, bounds and the eight last quarters', () => {
    expect(quarterOf('2026-12-10')).toBe('2026-Q4');
    expect(quarterOf('2026-01-01')).toBe('2026-Q1');
    expect(quarterBounds('2026-Q4')).toEqual({ start: '2026-10-01', end: '2026-12-31' });
    expect(quarterBounds('2026-Q1')).toEqual({ start: '2026-01-01', end: '2026-03-31' });
    expect(quarterBounds('2028-Q1').end).toBe('2028-03-31');
    expect(lastQuarters('2026-02-10', 3)).toEqual(['2025-Q3', '2025-Q4', '2026-Q1']);
    expect(lastQuarters('2026-12-10', 8)[0]).toBe('2025-Q1');
  });
  it('yearBefore keeps the day, 29 February falls on the 28th', () => {
    expect(yearBefore('2026-03-31')).toBe('2025-03-31');
    expect(yearBefore('2028-02-29')).toBe('2027-02-28');
  });
});

describe('grace period before the freeze', () => {
  it('a quarter is frozen only once 30 days have passed after its end', () => {
    expect(FREEZE_GRACE_DAYS).toBe(30);
    expect(freezeEligible('2026-Q3', '2026-10-30')).toBe(false); // 30 days after 2026-09-30: still inside the grace period
    expect(freezeEligible('2026-Q3', '2026-10-31')).toBe(true);
    expect(freezeEligible('2026-Q3', '2026-10-05')).toBe(false);
    expect(freezeEligible('2026-Q4', '2026-12-10')).toBe(false); // the current quarter
    expect(freezeEligible('2026-Q4', '2027-01-30')).toBe(false);
    expect(freezeEligible('2026-Q4', '2027-01-31')).toBe(true);
  });
});
