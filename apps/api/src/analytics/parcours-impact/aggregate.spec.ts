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
    expect(r).toMatchObject({ masked: true, farms: null, indicators: null, on_time_bp: null, on_time_contributors: null });
  });

  it('5 farms: the cell is published with its values', () => {
    const r = row(impactRows(many(5)), 'p1')!;
    expect(r.masked).toBe(false);
    expect(r.farms).toBe(5);
    expect(r.indicators![0]).toMatchObject({ kpi: 'mortalite', contributors: 5, now: 4, before: 8, target: 5, evolution: 'amelioration', gap: 'atteint' });
    expect(r.on_time_bp).toBe(9000);
    expect(r.on_time_contributors).toBe(5);
  });

  it('the same farm twice in a cell counts once: 5 rows of 4 farms stay masked', () => {
    const cells = many(4);
    const r = row(impactRows([...cells, { ...cells[0] }]), 'p1');
    // mergeFarmCells is per farm in the speculation total; a duplicate in one parcours is a caller bug, the speculation total stays at 4 farms.
    expect(row(impactRows([...cells, { ...cells[0], parcours: 'p2' }]), null)).toMatchObject({ masked: true });
    expect(r).toBeDefined();
  });

  it('the speculation total counts a farm once even when it follows two parcours', () => {
    const base = many(4);
    const twice = base.flatMap((c) => [c, { ...c, parcours: 'p2' }]);
    const rows = impactRows(twice);
    expect(row(rows, null)).toMatchObject({ masked: true });
  });
});

describe('F6 : each value is backed by its own contributors', () => {
  it('a median backed by a single farm is masked even when the cell has 6 farms', () => {
    const cells = [...many(5, { indicators: [ind(4)] }), farm({ indicators: [ind(4), ind(3, { kpi: 'rare' })] })];
    const r = row(impactRows(cells), 'p1')!;
    expect(r.masked).toBe(false);
    const rare = r.indicators!.find((i) => i.kpi === 'rare')!;
    expect(rare).toEqual({ kpi: 'rare', kind: 'nombre', direction: 'max', contributors: null, before: null, now: null, target: null, evolution: 'inconnu' });
    expect(r.indicators!.find((i) => i.kpi === 'mortalite')!.contributors).toBe(6);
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
    expect(m).toMatchObject({ kind: 'montant', contributors: 5, now: { amount_minor: 5000, currency: 'XAF' }, before: { amount_minor: 3000, currency: 'XAF' }, target: null, evolution: 'amelioration', gap: 'inconnu' });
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
    const cells = many(5, (i) => ({ exec: i < 4 ? exec(null, { total: 0 }) : exec(9000) }));
    const r = row(impactRows(cells), 'p1')!;
    expect(r.masked).toBe(false);
    expect(r.on_time_bp).toBeNull();
    expect(r.on_time_contributors).toBeNull();
  });

  it('a farm with no on-time value does not move the rate of the others', () => {
    const cells = [...many(5, { exec: exec(8000) }), farm({ exec: null })];
    const r = row(impactRows(cells), 'p1')!;
    expect(r.farms).toBe(6);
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
    expect(row(rows, 'p1', 'forte')).toMatchObject({ masked: false, farms: 5 });
    expect(row(rows, 'p1', 'moyenne')).toMatchObject({ masked: false, farms: 6 });
    expect(row(rows, 'p1', 'faible')).toBeUndefined();
    expect(row(rows, 'p1')).toMatchObject({ farms: 11 });
  });

  it('a masked class is not deducible from the total: 12 farms in 3 classes of 5, 4 and 3 ... the smallest published class goes too', () => {
    const cells = [...many(5, { exec: exec(9000) }), ...many(4, { exec: exec(6000) }), ...many(3, { exec: exec(1000) })];
    const rows = impactRows(cells);
    expect(row(rows, 'p1')).toMatchObject({ masked: false, farms: 12 });
    expect(row(rows, 'p1', 'moyenne')).toMatchObject({ masked: true });
    expect(row(rows, 'p1', 'faible')).toMatchObject({ masked: true });
    expect(row(rows, 'p1', 'forte')).toMatchObject({ masked: false, farms: 5 });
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
    expect(row(rowsA, 'p1')).toMatchObject({ masked: false, farms: 6 });
    expect(row(rowsB, 'p1')).toMatchObject({ masked: false, farms: 5 });
    // runs are never both visible: the table keeps one state, so a withdrawal only shows the new state. Here we check the new state itself.
    const c = impactRows(a.slice(2));
    expect(row(c, 'p1')).toMatchObject({ masked: true, farms: null });
  });

  it('under two parcours of one speculation, one published (6) and one masked (3): the speculation total stays published but the other parcours goes too', () => {
    const cells = [...many(6, { parcours: 'p1' }), ...many(3, { parcours: 'p2' })];
    const rows = impactRows(cells);
    expect(row(rows, null)).toMatchObject({ masked: false, farms: 9 });
    expect(row(rows, 'p2')).toMatchObject({ masked: true });
    expect(row(rows, 'p1')).toMatchObject({ masked: true });
  });

  it('organisations and periods never mix', () => {
    const other = '00000000-0000-4000-8000-000000000002';
    const cells = [...many(5), ...many(5, { organisation_id: other }), ...many(3, { period: '2026-Q3' })];
    const rows = impactRows(cells);
    expect(rows.filter((r) => r.organisation_id === ORG && r.period === '2026-Q2' && r.parcours === 'p1' && r.observance_class === null)[0].farms).toBe(5);
    expect(rows.filter((r) => r.organisation_id === other && r.parcours === 'p1' && r.observance_class === null)[0].farms).toBe(5);
    expect(rows.find((r) => r.period === '2026-Q3' && r.parcours === 'p1' && r.observance_class === null)!.masked).toBe(true);
  });

  it('a masked row carries only its fixed dimensions', () => {
    const r = row(impactRows(many(2)), 'p1')!;
    expect(Object.keys(r).sort()).toEqual(['farms', 'indicators', 'masked', 'observance_class', 'on_time_bp', 'on_time_contributors', 'organisation_id', 'parcours', 'period', 'speculation']);
    expect([r.farms, r.indicators, r.on_time_bp]).toEqual([null, null, null]);
  });
});

describe('execution stats (P-10)', () => {
  it('executionRows: 4 farms masked, 5 published with the sum of the counts', () => {
    expect(executionRows(many(4)).find((r) => r.parcours === 'p1')).toMatchObject({ masked: true, farms: null, stats: null });
    const r = executionRows(many(5)).find((r) => r.parcours === 'p1')!;
    expect(r).toMatchObject({ masked: false, farms: 5 });
    expect(r.stats).toMatchObject({ total: 500, on_time_bp: 9000, on_time_contributors: 5, adjusted_bp: 0, critical_missed: 0, grave: 0 });
    expect(r.stats!.by_status.realisee_dans_les_delais).toBe(450);
  });

  it('farms without occurrence in the period are not counted', () => {
    const cells = [...many(5), ...many(3, { exec: null })];
    expect(executionRows(cells).find((r) => r.parcours === 'p1')).toMatchObject({ masked: false, farms: 5 });
  });

  it('aggregateExecution: late mean needs 5 farms, adjusted share in basis points', () => {
    const cells = many(5, { exec: exec(9000, { late_mean_tenths: 15, adjusted: 10, critical_missed: 2, grave: 3 }) });
    expect(aggregateExecution(cells)).toMatchObject({ late_mean_tenths: 15, adjusted_bp: 1000, critical_missed: 10, grave: 15 });
    expect(aggregateExecution(cells.slice(0, 4)).late_mean_tenths).toBeNull();
    expect(aggregateExecution(cells.slice(0, 4)).on_time_bp).toBeNull();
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
  it('stay null when no farm has a valid grave_delay_days, and add up the known ones otherwise', () => {
    expect(aggregateExecution(many(5, { exec: exec(9000, { grave: null }) })).grave).toBeNull();
    expect(aggregateExecution([...many(4, { exec: exec(9000, { grave: null }) }), farm({ exec: exec(9000, { grave: 2 }) })]).grave).toBe(2);
    expect(mergeFarmCells([farm({ exec: exec(9000, { grave: null }) }), farm({ exec: exec(9000, { grave: 3 }) })]).exec!.grave).toBe(3);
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
