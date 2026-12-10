import { loadVectors } from '../../params/engine/packs-loader';
import { computeCycle, computeFarmCells } from './farm-impact';
import { MARGIN_KPI, type CycleInput, type FarmInput, type SpeculationCatalog } from './types';
import type { ParcoursDoc } from '../../params/engine/parcours';
import { offsetMinutes } from './loader';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const V: any = loadVectors('parcours');
const doc = (): ParcoursDoc => JSON.parse(JSON.stringify(V.fixtures.mini));

const catalog: SpeculationCatalog = {
  kpi_exprs: { kx: 'subject.mort_pct', ky: 'subject.poids' },
  baseline_fields: [
    { code: 'morts', kpi: 'kx' },
    { code: 'poids_kg', kpi: 'ky', kpi_factor: 1000 },
    { code: 'gain', baseline: MARGIN_KPI },
  ],
};

const cycle = (over: Partial<CycleInput> = {}): CycleInput => ({
  enrollment_id: 'e1',
  speculation: 'spec_a',
  parcours: 'mini',
  doc: doc(),
  start_date: '2026-03-01',
  start_day: 0,
  status: 'clos',
  closed_on: '2026-03-11',
  journal: [],
  entries: [],
  kpi_finals: null,
  facts: { mort_pct: 4, poids: 1900 },
  net_minor: 500000,
  count: 100,
  ...over,
});

const farm = (cycles: CycleInput[], over: Partial<FarmInput> = {}): FarmInput => ({
  farm_id: 'f1',
  owner_id: 'u1',
  organisation_id: 'o1',
  currency: 'XAF',
  utc_offset_minutes: 60,
  today: '2026-12-10',
  grave_delay_days: 3,
  optional_statuses: [],
  cycles,
  baselines: { spec_a: { morts: 8, poids_kg: 1.8, gain: { amount_minor: 3000, currency: 'XAF' } } },
  catalog: () => catalog,
  ...over,
});

const cellOf = (cells: ReturnType<typeof computeFarmCells>, period: string) => cells.find((c) => c.period === period);
const kpi = (c: ReturnType<typeof cellOf>, k: string) => c!.indicators.find((i) => i.kpi === k)!;

describe('computeCycle (P-8, P-10)', () => {
  it('reads the actuals of the pack kpis from the subject, the targets from the parcours, the margin from sales minus expenses', () => {
    const r = computeCycle(cycle(), farm([]))!;
    expect(r.actuals).toEqual({ kx: 4, ky: 1900 });
    expect(r.targets.kx).toBe(5);
    expect(r.margin_minor).toBe(5000);
    expect(r.occurrences.length).toBeGreaterThan(0);
  });

  it('an expression that cannot be read gives null, never zero', () => {
    const r = computeCycle(cycle({ facts: { poids: 'x' } }), farm([]))!;
    expect(r.actuals).toEqual({ kx: null, ky: null });
    expect(computeCycle(cycle({ facts: null }), farm([]))!.actuals).toEqual({ kx: null, ky: null });
  });

  it('margin: rounded to the unit, negative allowed, null without any sale or expense, never from a zero head count', () => {
    expect(computeCycle(cycle({ net_minor: -250, count: 3 }), farm([]))!.margin_minor).toBe(-83);
    expect(computeCycle(cycle({ net_minor: null }), farm([]))!.margin_minor).toBeNull();
    expect(computeCycle(cycle({ count: 0 }), farm([]))!.margin_minor).toBeNull();
    expect(computeCycle(cycle({ net_minor: Number.MAX_SAFE_INTEGER + 2 }), farm([]))!.margin_minor).toBeNull();
  });

  it('an unreadable document gives no cycle (left out, never guessed)', () => {
    expect(computeCycle(cycle({ doc: { code: 'x' } as unknown as ParcoursDoc }), farm([]))).toBeNull();
    expect(computeCycle(cycle({ start_day: 99 }), farm([]))).toBeNull();
  });

  it('an open cycle has its last day at the end of the parcours', () => {
    const r = computeCycle(cycle({ status: 'en_cours', closed_on: null }), farm([]))!;
    expect(r.targets.kx).toBe(5);
  });
});

describe('the adjustment journal reaches the engine (R-BB01-02)', () => {
  const dueOf = (c: CycleInput, key: string) => computeCycle(c, farm([]))!.occurrences.find((o) => o.key === key)!.due_date;
  it('a parameter adjusted by the farm moves the occurrences that depend on it', () => {
    const base = dueOf(cycle(), 't_param#0');
    const adjusted = dueOf(cycle({ journal: [{ id: 'a1', type: 'param', code: 'p_day', value: 9, at: '2026-03-02T08:00:00.000Z', received_at: '2026-03-02T08:00:01.000Z' }] }), 't_param#0');
    expect(adjusted).not.toBe(base);
    expect(adjusted > base).toBe(true); // p_day 7 -> 9: two days later
  });
  it('the raw stored row (payload still folded) changes nothing: this is the form the loader used to pass', () => {
    const raw = { id: 'a1', type: 'param', payload: { code: 'p_day', value: 9 }, at: '2026-03-02T08:00:00.000Z', outcome: 'accepte' } as unknown as CycleInput['journal'][number];
    expect(dueOf(cycle({ journal: [raw] }), 't_param#0')).toBe(dueOf(cycle(), 't_param#0'));
  });
});

describe('kpi_finals (Q-PARC-BE01-02, x-impact)', () => {
  it('the values written at closing, keyed by the code of the indicator, win over the expression', () => {
    const r = computeCycle(cycle({ kpi_finals: { k1: 7, k2: 1500 } }), farm([]))!;
    expect(r.actuals).toEqual({ kx: 7, ky: 1500 });
  });
  it('a null or missing final stays null: it is not computed again from the subject', () => {
    const r = computeCycle(cycle({ kpi_finals: { k1: null } }), farm([]))!;
    expect(r.actuals).toEqual({ kx: null, ky: null });
  });
  it('the farm and the Structure read the same value: the mean of the finals of the closed cycles', () => {
    const cycles = [cycle({ enrollment_id: 'a', kpi_finals: { k1: 4 } }), cycle({ enrollment_id: 'b', kpi_finals: { k1: 6 }, closed_on: '2026-03-12' })];
    expect(kpi(cellOf(computeFarmCells(farm(cycles), ['2026-Q1']), '2026-Q1'), 'kx').now).toBe(5);
  });
});

describe('computeFarmCells : now = mean of the cycles closed in the 12 months (Q-PARC-02)', () => {
  const periods = ['2025-Q4', '2026-Q1', '2026-Q3', '2027-Q1'];

  it('before = declared baseline (kpi_factor applied), now = the closed cycle, margin as an integer amount', () => {
    const cells = computeFarmCells(farm([cycle()]), periods);
    const c = cellOf(cells, '2026-Q1')!;
    expect(kpi(c, 'kx')).toMatchObject({ before: 8, now: 4, target: 5, kind: 'nombre', direction: 'max' });
    expect(kpi(c, 'ky')).toMatchObject({ before: 1800, now: 1900, direction: 'min' });
    expect(kpi(c, MARGIN_KPI)).toMatchObject({ before: 3000, now: 5000, kind: 'montant', currency: 'XAF', direction: 'min', tolerance_pct: 5 });
    expect(Number.isInteger(kpi(c, MARGIN_KPI).now)).toBe(true);
  });

  it('the cycle counts in the following quarters while it is within 12 months, and no longer after', () => {
    const cells = computeFarmCells(farm([cycle()], { today: '2027-06-01' }), ['2026-Q3', '2026-Q4', '2027-Q1', '2027-Q2']);
    expect(cellOf(cells, '2026-Q3')!.indicators.length).toBeGreaterThan(0);
    expect(cellOf(cells, '2026-Q4')!.indicators.length).toBeGreaterThan(0);
    expect(cellOf(cells, '2027-Q1')).toBeUndefined(); // ref 2027-03-31: the close of 2026-03-11 is more than 12 months old
  });

  it('a quarter that is not over is measured up to today', () => {
    const cells = computeFarmCells(farm([cycle()], { today: '2026-04-15' }), ['2026-Q2']);
    expect(cellOf(cells, '2026-Q2')!.indicators.length).toBeGreaterThan(0);
  });

  it('a quarter before the close gives nothing (no baseline-only contribution)', () => {
    const cells = computeFarmCells(farm([cycle()]), periods);
    expect(cellOf(cells, '2025-Q4')).toBeUndefined();
  });

  it('mean of two closed cycles of the window, a third out of the window ignored', () => {
    const cycles = [
      cycle({ enrollment_id: 'a', facts: { mort_pct: 4, poids: 1900 }, net_minor: 400000 }),
      cycle({ enrollment_id: 'b', closed_on: '2026-06-10', start_date: '2026-05-31', facts: { mort_pct: 6, poids: 2100 }, net_minor: 600000 }),
      cycle({ enrollment_id: 'c', closed_on: '2025-01-10', start_date: '2024-12-31', facts: { mort_pct: 90, poids: 1 }, net_minor: 1 }),
    ];
    const c = cellOf(computeFarmCells(farm(cycles), ['2026-Q2', '2026-Q3']), '2026-Q3')!;
    expect(kpi(c, 'kx').now).toBe(5);
    expect(kpi(c, 'ky').now).toBe(2000);
    expect(kpi(c, MARGIN_KPI).now).toBe(5000);
  });

  it('without a baseline the farm still contributes its now, before stays null', () => {
    const c = cellOf(computeFarmCells(farm([cycle()], { baselines: {} }), periods), '2026-Q1')!;
    expect(kpi(c, 'kx')).toMatchObject({ before: null, now: 4 });
    expect(kpi(c, MARGIN_KPI)).toMatchObject({ before: null, now: 5000 });
  });

  it('a baseline margin in another currency, or not a Money, is ignored', () => {
    const f = farm([cycle()], { baselines: { spec_a: { gain: { amount_minor: 3000, currency: 'EUR' }, morts: 'x' } } });
    const c = cellOf(computeFarmCells(f, periods), '2026-Q1')!;
    expect(kpi(c, MARGIN_KPI).before).toBeNull();
    expect(kpi(c, 'kx').before).toBeNull();
    const g = farm([cycle()], { baselines: { spec_a: { gain: 5 } } });
    expect(kpi(cellOf(computeFarmCells(g, periods), '2026-Q1')!, MARGIN_KPI).before).toBeNull();
  });

  it('an abandoned or open cycle gives no "now" (only the closed ones count), but its execution is counted', () => {
    const open = cycle({ status: 'en_cours', closed_on: null, start_date: '2026-11-25' });
    const cells = computeFarmCells(farm([open]), ['2026-Q4']);
    const c = cellOf(cells, '2026-Q4')!;
    expect(c.indicators).toEqual([]);
    expect(c.exec!.total).toBeGreaterThan(0);
  });

  it('the execution of a quarter counts only the occurrences due in it', () => {
    const cells = computeFarmCells(farm([cycle()]), ['2026-Q1', '2026-Q2']);
    expect(cellOf(cells, '2026-Q1')!.exec!.total).toBeGreaterThan(0);
    expect(cellOf(cells, '2026-Q2')!.exec).toBeNull(); // the cycle is still "now" in Q2, but nothing was due in it
  });

  it('a task done on time is counted on time (journal and entries replayed through the engine)', () => {
    const entries = [{ id: '11111111-1111-4111-8111-111111111111', key: 't_crit#0', state: 'fait', at: '2026-03-04T08:00:00Z', done_date: '2026-03-04' }];
    const none = computeFarmCells(farm([cycle()]), ['2026-Q1'])[0].exec!;
    const one = computeFarmCells(farm([cycle({ entries })]), ['2026-Q1'])[0].exec!;
    expect(one.by_status.realisee_dans_les_delais).toBeGreaterThanOrEqual(none.by_status.realisee_dans_les_delais);
    expect(one.total).toBe(none.total);
  });

  it('two parcours of the same speculation give two cells; the order of the cycles does not matter', () => {
    const a = cycle({ enrollment_id: 'a', parcours: 'p_a' });
    const b = cycle({ enrollment_id: 'b', parcours: 'p_b' });
    const x = computeFarmCells(farm([a, b]), ['2026-Q1']);
    const y = computeFarmCells(farm([b, a]), ['2026-Q1']);
    expect(x.map((c) => c.parcours)).toEqual(['p_a', 'p_b']);
    expect(x).toEqual(y);
  });

  it('a cycle in no state to be read leaves the farm without cells', () => {
    expect(computeFarmCells(farm([cycle({ start_day: 99 })]), ['2026-Q1'])).toEqual([]);
  });

  it('a kpi with an unreadable actual and no baseline gives no indicator', () => {
    const c = cellOf(computeFarmCells(farm([cycle({ facts: { poids: 1900 }, net_minor: null })], { baselines: {} }), ['2026-Q1']), '2026-Q1')!;
    expect(c.indicators.map((i) => i.kpi)).toEqual(['ky']);
  });
});

describe('offsetMinutes', () => {
  it('Africa/Douala is UTC+1 with no daylight saving', () => {
    expect(offsetMinutes('2026-12-10', 'Africa/Douala')).toBe(60);
    expect(offsetMinutes('2026-07-10', 'UTC')).toBe(0);
  });
});
