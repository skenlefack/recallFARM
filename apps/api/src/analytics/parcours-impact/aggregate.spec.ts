import { aggregateExecution, aggregateIndicators, executionRows, impactRows, mergeFarmCells, observanceClass, OBSERVANCE_CLASSES, type OutIndicator } from './aggregate';
import type { ExecutionMetrics } from '../../params/engine/parcours';
import { MARGIN_KPI, type FarmCell, type FarmIndicator } from './types';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const ORG = '00000000-0000-4000-8000-000000000001';
const STATUSES = ['a_venir', 'en_cours', 'realisee_dans_les_delais', 'realisee_hors_delais', 'non_realisee', 'annulee', 'sans_objet', 'reportee'] as const;

function exec(onTimeBp: number | null, over: Partial<ExecutionMetrics> = {}): ExecutionMetrics {
  const by = Object.fromEntries(STATUSES.map((s) => [s, 0])) as ExecutionMetrics['by_status'];
  if (onTimeBp !== null) {
    by.realisee_dans_les_delais = onTimeBp / 100;
    by.realisee_hors_delais = 100 - onTimeBp / 100;
  }
  return { total: 100, by_status: by, on_time_bp: onTimeBp, late_mean_tenths: null, critical_missed: 0, grave: 0, adjusted: 0, ...over };
}
const ind = (now: number | null, over: Partial<FarmIndicator> = {}): FarmIndicator => ({
  kpi: 'mortalite',
  kind: 'nombre',
  direction: 'max',
  tolerance_pct: 10,
  before: 8,
  now,
  target: 5,
  currency: null,
  ...over,
});
let seq = 0;
const farm = (over: Partial<FarmCell> = {}): FarmCell => ({
  farm_id: `f${++seq}`,
  owner_id: `o${seq}`,
  organisation_id: ORG,
  period: '2026-Q2',
  speculation: 'spec_a',
  parcours: 'p1',
  indicators: [ind(4)],
  exec: exec(9000),
  ...over,
});
const many = (n: number, over: Partial<FarmCell> | ((i: number) => Partial<FarmCell>) = {}): FarmCell[] =>
  Array.from({ length: n }, (_, i) => farm(typeof over === 'function' ? over(i) : over));
const row = (rows: ReturnType<typeof impactRows>, parcours: string | null, cls: string | null = null) => rows.find((r) => r.parcours === parcours && r.observance_class === cls);

describe('SEC-PARC-31 : impactRows masks under 5 distinct farms', () => {
  it('4 farms: the cell is masked and carries no value', () => {
    const r = row(impactRows(many(4)), 'p1')!;
    expect(r).toMatchObject({ masked: true, contributors: null, indicators: null, on_time_bp: null, on_time_contributors: null });
  });

  it('5 farms: the cell is published with its values', () => {
    const r = row(impactRows(many(5)), 'p1')!;
    expect(r.masked).toBe(false);
    expect(r.contributors).toBe(5);
    expect(r.indicators![0]).toMatchObject({ kpi: 'mortalite', contributors: 5, now: 4, before: 8, target: 5, evolution: 'amelioration', gap: 'atteint' });
    expect(r.on_time_bp).toBe(9000);
    expect(r.on_time_contributors).toBe(5);
  });

  it('k counts OWNERS: 4 owners with 2 farms each (8 farms) stay masked, 5 owners publish', () => {
    const four = many(4).flatMap((c) => [c, { ...c, farm_id: `${c.farm_id}b` }]);
    expect(row(impactRows(four), 'p1')).toMatchObject({ masked: true, contributors: null });
    expect(row(impactRows(four), null)).toMatchObject({ masked: true });
    const five = many(5).flatMap((c) => [c, { ...c, farm_id: `${c.farm_id}b` }]);
    expect(row(impactRows(five), 'p1')).toMatchObject({ masked: false, contributors: 5 });
  });

  it('one owner of several parcours counts once in the speculation total', () => {
    const base = many(4);
    const twice = base.flatMap((c) => [c, { ...c, parcours: 'p2' }]);
    expect(row(impactRows(twice), null)).toMatchObject({ masked: true });
  });
});

describe('F6 : each value is backed by its own contributors', () => {
  it('a median backed by a single farm is masked even when the cell has 6 farms', () => {
    const cells = [...many(5, { indicators: [ind(4)] }), farm({ indicators: [ind(4), ind(3, { kpi: 'rare' })] })];
    const r = row(impactRows(cells), 'p1')!;
    expect(r.masked).toBe(false);
    const rare = r.indicators!.find((i) => i.kpi === 'rare')!;
    expect(rare).toEqual({ kpi: 'rare', kind: 'nombre', direction: 'max', contributors: null, before: null, now: null, target: null, evolution: 'inconnu' });
    expect(r.indicators!.find((i) => i.kpi === 'mortalite')!.contributors).toBe(5); // 6 owners, published rounded down to a multiple of 5
  });

  it('the margin of a single farm is masked (Money kind)', () => {
    const margin = (v: number): FarmIndicator => ind(v, { kpi: MARGIN_KPI, kind: 'montant', direction: 'min', currency: 'XAF', before: 3000, target: null });
    const cells = [...many(5), farm({ indicators: [ind(4), margin(7000)] })];
    const m = row(impactRows(cells), 'p1')!.indicators!.find((i) => i.kpi === MARGIN_KPI)!;
    expect(m).toMatchObject({ contributors: null, before: null, now: null });
  });

  it('a margin shared by 5 farms is a Money (integer minor units + currency), median of the farms', () => {
    const margin = (v: number): FarmIndicator => ind(v, { kpi: MARGIN_KPI, kind: 'montant', direction: 'min', currency: 'XAF', before: 3000, target: null });
    const cells = [1000, 2000, 5000, 7000, 9000].map((v) => farm({ indicators: [margin(v)] }));
    const m = row(impactRows(cells), 'p1')!.indicators!.find((i) => i.kpi === MARGIN_KPI)!;
    expect(m).toMatchObject({ kind: 'montant', contributors: 5, now: { amount_minor: 4667, currency: 'XAF' }, before: { amount_minor: 3000, currency: 'XAF' }, target: null, evolution: 'amelioration', gap: 'inconnu' });
    expect(Number.isInteger((m.now as { amount_minor: number }).amount_minor)).toBe(true);
  });

  it('amounts of different currencies are never mixed: the currency of the most farms is kept', () => {
    const margin = (v: number, currency: string): FarmIndicator => ind(v, { kpi: MARGIN_KPI, kind: 'montant', direction: 'min', currency, before: null, target: null });
    const cells = [...[10, 20, 30, 40, 50].map((v) => farm({ indicators: [margin(v, 'XAF')] })), farm({ indicators: [margin(999999, 'XOF')] })];
    const m = row(impactRows(cells), 'p1')!.indicators!.find((i) => i.kpi === MARGIN_KPI)!;
    expect(m.now).toEqual({ amount_minor: 30, currency: 'XAF' });
    expect(m.contributors).toBe(5);
  });

  it('under 5 farms in the only currency the margin is masked even if the cell has 5 farms', () => {
    const margin = (v: number, currency: string): FarmIndicator => ind(v, { kpi: MARGIN_KPI, kind: 'montant', direction: 'min', currency, before: null, target: null });
    const cells = [...[10, 20, 30].map((v) => farm({ indicators: [margin(v, 'XAF')] })), ...[40, 50].map((v) => farm({ indicators: [margin(v, 'XOF')] }))];
    const m = row(impactRows(cells), 'p1')!.indicators!.find((i) => i.kpi === MARGIN_KPI)!;
    expect(m.contributors).toBeNull();
    expect(m.now).toBeNull();
  });

  it('"before" needs 5 farms of its own: with 4 declared baselines it is absent and the evolution unknown', () => {
    const cells = many(5, (i) => ({ indicators: [ind(4, { before: i < 4 ? 8 : null })] }));
    const i = row(impactRows(cells), 'p1')!.indicators![0];
    expect(i.before).toBeNull();
    expect(i.evolution).toBe('inconnu');
    expect(i.now).toBe(4);
  });

  it('a rate on time under 5 contributors is null (on_time_contributors < 5 implies on_time_bp null)', () => {
    const cells = many(5, { exec: null });
    const r = row(impactRows(cells), 'p1')!;
    expect(r.masked).toBe(false);
    expect(r.on_time_bp).toBeNull();
    expect(r.on_time_contributors).toBeNull();
  });

  it('a farm with no on-time value does not move the rate of the others', () => {
    const cells = [...many(5, { exec: exec(8000) }), farm({ exec: null })];
    const r = row(impactRows(cells), 'p1')!;
    expect(r.contributors).toBe(6);
    expect(r.on_time_bp).toBe(8000);
    expect(r.on_time_contributors).toBe(5);
  });
});

describe('observance classes (P-10) and complementary suppression', () => {
  it('classes of the contract and thresholds', () => {
    const s = JSON.parse(readFileSync(resolve(__dirname, '../../../../../docs/contracts/parcours.openapi.json'), 'utf8')).components.schemas;
    expect([...OBSERVANCE_CLASSES]).toEqual(s.OrgImpactCell.properties.observance_class.enum);
    expect([observanceClass(0), observanceClass(4999), observanceClass(5000), observanceClass(7999), observanceClass(8000), observanceClass(10000)]).toEqual(['faible', 'faible', 'moyenne', 'moyenne', 'forte', 'forte']);
  });

  it('a farm is in exactly one class; the class rows carry their own farms', () => {
    const cells = [...many(5, { exec: exec(9000) }), ...many(6, { exec: exec(6000) })];
    const rows = impactRows(cells);
    expect(row(rows, 'p1', 'forte')).toMatchObject({ masked: false, contributors: 5 });
    expect(row(rows, 'p1', 'moyenne')).toMatchObject({ masked: false, contributors: 5 }); // 6 owners, rounded down to 5
    expect(row(rows, 'p1', 'faible')).toMatchObject({ masked: true, contributors: null }); // an empty class is a masked row, never a missing one
    expect(row(rows, 'p1')).toMatchObject({ contributors: 11 });
  });

  it('a masked class is not deducible from the total: 12 farms in 3 classes of 5, 4 and 3 ... the smallest published class goes too', () => {
    const cells = [...many(5, { exec: exec(9000) }), ...many(4, { exec: exec(6000) }), ...many(3, { exec: exec(1000) })];
    const rows = impactRows(cells);
    expect(row(rows, 'p1')).toMatchObject({ masked: false, contributors: 12 });
    expect(row(rows, 'p1', 'moyenne')).toMatchObject({ masked: true });
    expect(row(rows, 'p1', 'faible')).toMatchObject({ masked: true });
    expect(row(rows, 'p1', 'forte')).toMatchObject({ masked: false, contributors: 5 });
  });

  it('exactly one masked class: the smallest published sibling is masked as well, so total - published siblings never gives the masked cell', () => {
    const cells = [...many(7, { exec: exec(9000) }), ...many(6, { exec: exec(6000) }), ...many(3, { exec: exec(1000) })];
    const rows = impactRows(cells);
    const masked = rows.filter((r) => r.parcours === 'p1' && r.observance_class !== null && r.masked).map((r) => r.observance_class);
    expect(masked.sort()).toEqual(['faible', 'moyenne']);
    const published = rows.filter((r) => r.parcours === 'p1' && r.observance_class !== null && !r.masked);
    expect(published.map((r) => r.observance_class)).toEqual(['forte']);
  });

  it('difference of two runs (one farm withdrew): no masked cell can be deduced from the published ones', () => {
    // Run A: 6 farms in one parcours; run B: the same without one farm. The masked/published pattern must not let the pair of runs isolate that farm.
    const a = many(6);
    const rowsA = impactRows(a);
    const rowsB = impactRows(a.slice(1));
    expect(row(rowsA, 'p1')).toMatchObject({ masked: false, contributors: 6 });
    expect(row(rowsB, 'p1')).toMatchObject({ masked: false, contributors: 5 });
    // runs are never both visible: the table keeps one state, so a withdrawal only shows the new state. Here we check the new state itself.
    const c = impactRows(a.slice(2));
    expect(row(c, 'p1')).toMatchObject({ masked: true, contributors: null });
  });

  it('under two parcours of one speculation, one published (6) and one masked (3): the speculation total stays published but the other parcours goes too', () => {
    const cells = [...many(6, { parcours: 'p1' }), ...many(3, { parcours: 'p2' })];
    const rows = impactRows(cells);
    expect(row(rows, null)).toMatchObject({ masked: false, contributors: 9 });
    expect(row(rows, 'p2')).toMatchObject({ masked: true });
    expect(row(rows, 'p1')).toMatchObject({ masked: true });
  });

  it('organisations and periods never mix', () => {
    const other = '00000000-0000-4000-8000-000000000002';
    const cells = [...many(5), ...many(5, { organisation_id: other }), ...many(3, { period: '2026-Q3' })];
    const rows = impactRows(cells);
    expect(rows.filter((r) => r.organisation_id === ORG && r.period === '2026-Q2' && r.parcours === 'p1' && r.observance_class === null)[0].contributors).toBe(5);
    expect(rows.filter((r) => r.organisation_id === other && r.parcours === 'p1' && r.observance_class === null)[0].contributors).toBe(5);
    expect(rows.find((r) => r.period === '2026-Q3' && r.parcours === 'p1' && r.observance_class === null)!.masked).toBe(true);
  });

  it('a masked row carries only its fixed dimensions', () => {
    const r = row(impactRows(many(2)), 'p1')!;
    expect(Object.keys(r).sort()).toEqual(['contributors', 'indicators', 'masked', 'observance_class', 'on_time_bp', 'on_time_contributors', 'organisation_id', 'parcours', 'period', 'speculation']);
    expect([r.contributors, r.indicators, r.on_time_bp]).toEqual([null, null, null]);
  });
});

describe('execution stats (P-10) : rates and medians only', () => {
  it('executionRows: 4 owners masked, 5 published with rates, no absolute sum', () => {
    expect(executionRows(many(4)).find((r) => r.parcours === 'p1')).toMatchObject({ masked: true, contributors: null, stats: null });
    const r = executionRows(many(5)).find((r) => r.parcours === 'p1')!;
    expect(r).toMatchObject({ masked: false, contributors: 5 });
    expect(r.stats).toMatchObject({ on_time_bp: 9000, on_time_contributors: 5, share_contributors: 5, adjusted_bp: 0, critical_missed_bp: null });
    for (const k of ['total', 'by_status', 'critical_missed', 'grave', 'adjusted']) expect(Object.keys(r.stats!)).not.toContain(k);
    expect(r.stats!.by_status_bp.realisee_dans_les_delais).toBe(9000);
  });

  it('every rate is a multiple of 500 basis points', () => {
    const cells = many(23, (i) => ({ exec: exec(1000 + i * 300, { critical_missed: i % 3, adjusted: i * 3, grave: i % 2 }) }));
    const s = aggregateExecution(cells);
    for (const v of [s.on_time_bp, s.critical_missed_bp, s.grave_bp, s.adjusted_bp, ...Object.values(s.by_status_bp)]) expect(v! % 500).toBe(0);
  });

  it('farms without occurrence in the period are not counted', () => {
    const cells = [...many(5), ...many(3, { exec: null })];
    expect(executionRows(cells).find((r) => r.parcours === 'p1')).toMatchObject({ masked: false, contributors: 5 });
  });

  it('each statistic has its own threshold of 5 owners', () => {
    const cells = many(5, { exec: exec(9000, { late_mean_tenths: 15, adjusted: 10, critical_missed: 2, grave: 3 }) });
    expect(aggregateExecution(cells)).toMatchObject({ late_mean_tenths: 15, late_contributors: 5, critical_missed_bp: null, grave_bp: null, grave_contributors: null });
    const twenty = aggregateExecution(many(20, { exec: exec(9000, { critical_missed: 2, grave: 3 }) }));
    expect(twenty).toMatchObject({ critical_missed_bp: 10000, grave_bp: 10000, grave_contributors: 20, share_contributors: 20 });
    const few = aggregateExecution(cells.slice(0, 4));
    expect([few.late_mean_tenths, few.on_time_bp, few.on_time_contributors, few.critical_missed_bp, few.adjusted_bp, few.share_contributors]).toEqual([null, null, null, null, null, null]);
    expect(few.by_status_bp).toEqual({});
    const lateOnly = aggregateExecution(many(5, (i) => ({ exec: exec(9000, { late_mean_tenths: i < 4 ? 15 : null }) })));
    expect(lateOnly.late_mean_tenths).toBeNull();
  });
});

describe('re-identification attacks (security review DI-PARC-02, T1 to T4)', () => {
  const shape = (rows: ReturnType<typeof impactRows>) => rows.map((r) => `${r.period}|${r.parcours}|${r.observance_class}`).sort();

  it('T1 : a farm entering from one night to the next does not change the set of rows (the 3 classes always exist)', () => {
    const base = [...many(5, { exec: exec(9000) }), ...many(5, { exec: exec(6000) })];
    const night0 = impactRows(base);
    const night1 = impactRows([...base, farm({ exec: exec(2000) })]);
    expect(shape(night1)).toEqual(shape(night0));
    for (const cls of OBSERVANCE_CLASSES) expect(night0.filter((r) => r.parcours === 'p1' && r.observance_class === cls)).toHaveLength(1);
  });

  it('T2 : in one night, what the masked cells hide always covers at least 5 owners (total minus the published siblings)', () => {
    const scenarios: Array<[number, number, number]> = [[6, 1, 1], [7, 6, 3], [5, 4, 3], [9, 2, 0], [5, 5, 1], [12, 1, 1], [0, 3, 4]];
    for (const [f, m, l] of scenarios) {
      const cells = [...many(f, { exec: exec(9000) }), ...many(m, { exec: exec(6000) }), ...many(l, { exec: exec(1000) })];
      const rows = impactRows(cells);
      const total = row(rows, 'p1')!;
      if (total.masked) continue;
      const truth = { forte: f, moyenne: m, faible: l } as Record<string, number>;
      const hidden = rows.filter((r) => r.parcours === 'p1' && r.observance_class !== null && r.masked).reduce((a, r) => a + truth[r.observance_class!], 0);
      expect({ scenario: [f, m, l], ok: hidden === 0 || hidden >= 5 }).toEqual({ scenario: [f, m, l], ok: true });
    }
  });

  it('T3 : two nights that differ by one owner (consent withdrawn) give the same published statistics to within one step, no sum to subtract', () => {
    const six = many(5, (i) => ({ exec: exec(7000 + i * 100, { critical_missed: i % 2 }) }));
    const withX = [...six, farm({ exec: exec(2000, { critical_missed: 2 }) })];
    const a = executionRows(withX).find((x) => x.parcours === 'p1')!.stats!;
    const b = executionRows(six).find((x) => x.parcours === 'p1')!.stats!;
    expect(Object.keys(a).sort()).toEqual(Object.keys(b).sort());
    for (const k of Object.keys(a)) expect(['total', 'by_status', 'critical_missed', 'grave', 'adjusted']).not.toContain(k);
    expect(a.on_time_bp! % 500).toBe(0);
    expect(Math.abs(a.on_time_bp! - b.on_time_bp!)).toBeLessThanOrEqual(1000);
  });

  it('T4 : 4 known owners and a target: the published median is never the exact margin of the target', () => {
    const margin = (v: number): FarmIndicator => ind(v, { kpi: MARGIN_KPI, kind: 'montant', direction: 'min', currency: 'XAF', before: null, target: null });
    for (const t of [7345, 123456]) {
      const cells = [1000, 2000, 900000, 990000, t].map((v) => farm({ indicators: [margin(v)] }));
      const m = row(impactRows(cells), 'p1')!.indicators!.find((i) => i.kpi === MARGIN_KPI)!;
      expect((m.now as { amount_minor: number }).amount_minor).not.toBe(t);
    }
  });

  it('a target has its own threshold: fewer than 5 targets publish no target', () => {
    const cells = many(5, (i) => ({ indicators: [ind(4, { target: i < 4 ? 5 : null })] }));
    expect(row(impactRows(cells), 'p1')!.indicators![0]).toMatchObject({ now: 4, target: null, gap: 'inconnu' });
  });
});

describe('mergeFarmCells (one farm over several parcours)', () => {
  it('adds the counts, pools the rate, averages the indicators', () => {
    const a = farm({ farm_id: 'x', parcours: 'p1', exec: exec(10000, { total: 10 }), indicators: [ind(4, { before: 6 })] });
    const b = farm({ farm_id: 'x', parcours: 'p2', exec: exec(0, { total: 10 }), indicators: [ind(6, { before: 8 })] });
    const m = mergeFarmCells([a, b]);
    expect(m.exec!.total).toBe(20);
    expect(m.exec!.on_time_bp).toBe(5000);
    expect(m.indicators[0]).toMatchObject({ now: 5, before: 7 });
    expect(m.parcours).toBeNull();
  });

  it('pools the late mean by the number of late realisations, and keeps null without one', () => {
    const a = farm({ exec: exec(5000, { late_mean_tenths: 10 }) });
    const b = farm({ exec: exec(5000, { late_mean_tenths: 40 }) });
    a.exec!.by_status.realisee_hors_delais = 1;
    b.exec!.by_status.realisee_hors_delais = 3;
    expect(mergeFarmCells([a, b]).exec!.late_mean_tenths).toBe(33);
    expect(mergeFarmCells([farm({ exec: null }), farm({ exec: null })]).exec).toBeNull();
    expect(mergeFarmCells([farm({ exec: exec(null, { total: 3 }) })]).exec!.on_time_bp).toBeNull();
  });
});

describe('grave delays without a policy', () => {
  it('a farm without a valid policy gives no grave value; the share needs 5 owners with one', () => {
    expect(aggregateExecution(many(5, { exec: exec(9000, { grave: null }) })).grave_bp).toBeNull();
    expect(aggregateExecution([...many(4, { exec: exec(9000, { grave: null }) }), farm({ exec: exec(9000, { grave: 2 }) })]).grave_bp).toBeNull();
    expect(mergeFarmCells([farm({ exec: exec(9000, { grave: null }) }), farm({ exec: exec(9000, { grave: 3 }) })]).exec!.grave).toBe(3);
  });
});

describe('2nd security review : N1, N2, R3 and the counts', () => {
  it('N1 : the count of a class changes only by steps of 5 from one night to the next (6 then 7 owners publish 5 both nights)', () => {
    const publish = (n: number) => row(impactRows([...many(n, { exec: exec(9000) }), ...many(5, { exec: exec(6000) })]), 'p1', 'forte')!;
    expect(publish(6).contributors).toBe(5);
    expect(publish(7).contributors).toBe(5);
    expect(publish(9).contributors).toBe(5);
    expect(publish(10).contributors).toBe(10);
    for (const n of [5, 6, 7, 11, 14, 15, 23]) expect(publish(n).contributors! % 5).toBe(0);
  });

  it('N1 : the on-time contributors and the contributors of each indicator follow the same rule, and are never under 5', () => {
    const r = row(impactRows(many(8, { exec: exec(9000) })), 'p1')!;
    expect(r.contributors).toBe(8); // the enclosing row keeps its exact count (never served to a Structure)
    expect(r.on_time_contributors).toBe(5);
    expect(r.indicators![0].contributors).toBe(5);
    expect(row(impactRows(many(8, { exec: exec(9000) })), 'p1', 'forte')!.on_time_contributors).toBe(5);
  });

  it('N2 : whichever class a new owner joins, the three class rows are always there (a masked pattern is the only difference)', () => {
    const base = [...many(5, { exec: exec(9000) }), ...many(5, { exec: exec(6000) })];
    for (const bp of [9000, 6000, 1000]) {
      const rows = impactRows([...base, farm({ exec: exec(bp) })]);
      expect(rows.filter((r) => r.parcours === 'p1' && r.observance_class !== null)).toHaveLength(3);
    }
  });

  it('R3 : critical_missed_bp and grave_bp need 20 owners of their own base, grave_contributors too', () => {
    const cells = (n: number, grave: number | null) => many(n, { exec: exec(9000, { critical_missed: 1, grave }) });
    for (const n of [5, 12, 19]) {
      const s = aggregateExecution(cells(n, 2));
      expect([s.critical_missed_bp, s.grave_bp, s.grave_contributors]).toEqual([null, null, null]);
      expect(s.share_contributors).toBe(Math.floor(n / 5) * 5);
    }
    expect(aggregateExecution(cells(20, 2))).toMatchObject({ critical_missed_bp: 10000, grave_bp: 10000, grave_contributors: 20 });
    // 25 owners but only 12 with a valid policy: grave_bp has its own base
    const mixed = aggregateExecution([...cells(12, 2), ...cells(13, null)]);
    expect(mixed.critical_missed_bp).toBe(10000);
    expect([mixed.grave_bp, mixed.grave_contributors]).toEqual([null, null]);
  });

  it('R3 : late_contributors is a multiple of 5', () => {
    const s = aggregateExecution(many(8, { exec: exec(9000, { late_mean_tenths: 15 }) }));
    expect(s.late_contributors).toBe(5);
  });

  it('owners shared by several parcours: the union, not the sum, is what the masked cells hide', () => {
    // the same 3 owners follow p1 and p2 (each masked, 3 owners), p3 has 6 other owners: hiding p1 and p2 hides 3 owners, not 6
    const shared = many(3);
    const cells = [...shared.map((c) => ({ ...c, parcours: 'p1' })), ...shared.map((c) => ({ ...c, parcours: 'p2' })), ...many(6, { parcours: 'p3' })];
    const rows = impactRows(cells);
    expect(row(rows, null)).toMatchObject({ masked: false, contributors: 9 });
    for (const p of ['p1', 'p2', 'p3']) expect(row(rows, p)!.masked).toBe(true); // p3 is masked too: 3 distinct owners hidden is under 5
  });
});

describe('aggregateIndicators on its own', () => {
  it('returns the indicators sorted by kpi, evolution and gap from the engine', () => {
    const cells = many(5, { indicators: [ind(9, { kpi: 'zz' }), ind(4, { kpi: 'aa' })] });
    const out: OutIndicator[] = aggregateIndicators(cells);
    expect(out.map((i) => i.kpi)).toEqual(['aa', 'zz']);
    expect(out[1]).toMatchObject({ evolution: 'degradation', gap: 'ecart' });
  });
});
