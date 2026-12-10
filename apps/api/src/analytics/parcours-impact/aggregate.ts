import { compare, evolution, type ExecutionMetrics, type Money } from '../../params/engine/parcours';
import { K_MIN, maskedNodes, type MaskNode } from './masking';
import { mean, median, roundDivSigned } from './stats';
import type { FarmCell, FarmIndicator } from './types';

export const OBSERVANCE_CLASSES = ['faible', 'moyenne', 'forte'] as const;
export type ObservanceClass = (typeof OBSERVANCE_CLASSES)[number];
/** Class of the on-time rate (basis points): below 50 % faible, from 80 % forte. Not pack data: the classes only group farms (P-8, P-10). */
export const OBSERVANCE_MEDIUM_FROM_BP = 5000;
export const OBSERVANCE_HIGH_FROM_BP = 8000;

export const observanceClass = (bp: number): ObservanceClass => (bp >= OBSERVANCE_HIGH_FROM_BP ? 'forte' : bp >= OBSERVANCE_MEDIUM_FROM_BP ? 'moyenne' : 'faible');

export interface OutIndicator {
  kpi: string;
  kind: 'nombre' | 'montant';
  direction: 'max' | 'min';
  contributors: number | null;
  before: number | Money | null;
  now: number | Money | null;
  target: number | Money | null;
  evolution: 'amelioration' | 'stable' | 'degradation' | 'inconnu';
  gap?: 'atteint' | 'proche' | 'ecart' | 'inconnu';
}

export interface ImpactRow {
  organisation_id: string;
  period: string;
  speculation: string;
  parcours: string | null;
  observance_class: ObservanceClass | null;
  masked: boolean;
  farms: number | null;
  indicators: OutIndicator[] | null;
  on_time_bp: number | null;
  on_time_contributors: number | null;
}

export interface ExecutionStats {
  total: number;
  by_status: Record<string, number>;
  on_time_bp: number | null;
  on_time_contributors: number;
  late_mean_tenths: number | null;
  critical_missed: number;
  /** Null when no farm had a valid `grave_delay_days` in its policy (serious delays not counted). */
  grave: number | null;
  adjusted_bp: number | null;
}

export interface ExecutionRow {
  organisation_id: string;
  period: string;
  speculation: string;
  parcours: string | null;
  masked: boolean;
  farms: number | null;
  stats: ExecutionStats | null;
}

/** Sum of the known values; null when none is known. */
const sumNullable = (l: Array<number | null>): number | null => {
  const k = l.filter((v): v is number => v !== null);
  return k.length ? k.reduce((a, b) => a + b, 0) : null;
};

/** One farm over several parcours of the same speculation: counts add up, indicators average (Q-PARC-02: mean of cycles). */
export function mergeFarmCells(cells: readonly FarmCell[]): FarmCell {
  const first = cells[0];
  const execs = cells.map((c) => c.exec).filter((e): e is ExecutionMetrics => e !== null);
  let exec: ExecutionMetrics | null = null;
  if (execs.length) {
    const by = { ...execs[0].by_status };
    for (const k of Object.keys(by) as Array<keyof typeof by>) by[k] = execs.reduce((a, e) => a + e.by_status[k], 0);
    const den = by.realisee_dans_les_delais + by.realisee_hors_delais + by.non_realisee;
    // Pooled mean of the late days: each mean weighted by its number of late realisations (the sums are not kept).
    const lateW = execs.filter((e) => e.late_mean_tenths !== null).map((e) => ({ v: e.late_mean_tenths as number, w: e.by_status.realisee_hors_delais }));
    const wSum = lateW.reduce((a, x) => a + x.w, 0);
    exec = {
      total: execs.reduce((a, e) => a + e.total, 0),
      by_status: by,
      on_time_bp: den ? roundDivSigned(10000 * by.realisee_dans_les_delais, den) : null,
      late_mean_tenths: wSum ? roundDivSigned(lateW.reduce((a, x) => a + x.v * x.w, 0), wSum) : null,
      critical_missed: execs.reduce((a, e) => a + e.critical_missed, 0),
      grave: sumNullable(execs.map((e) => e.grave)),
      adjusted: execs.reduce((a, e) => a + e.adjusted, 0),
    };
  }
  const byKpi = new Map<string, FarmIndicator[]>();
  for (const c of cells) for (const i of c.indicators) byKpi.set(i.kpi, [...(byKpi.get(i.kpi) ?? []), i]);
  const avg = (l: FarmIndicator[], f: 'before' | 'now' | 'target', int: boolean) =>
    mean(l.map((i) => i[f]).filter((v): v is number => v !== null), int);
  const indicators = [...byKpi.values()].map(
    (l): FarmIndicator => ({
      ...l[0],
      before: avg(l, 'before', l[0].kind === 'montant'),
      now: avg(l, 'now', l[0].kind === 'montant'),
      target: avg(l, 'target', l[0].kind === 'montant'),
    }),
  );
  return { ...first, parcours: null, indicators, exec };
}

const asValue = (kind: 'nombre' | 'montant', v: number | null, currency: string | null): number | Money | null =>
  v === null ? null : kind === 'montant' ? { amount_minor: v, currency: currency as string } : v;

/**
 * Indicators of a published cell. Each value is backed by its own farms (`contributors` = farms that provide `now`); under K the whole
 * indicator is empty even though the cell is published (F6: a median of one or two farms is that farm's value). `before` needs K farms of its own.
 */
export function aggregateIndicators(farms: readonly FarmCell[]): OutIndicator[] {
  const byKpi = new Map<string, FarmIndicator[]>();
  for (const f of farms) for (const i of f.indicators) byKpi.set(i.kpi, [...(byKpi.get(i.kpi) ?? []), i]);
  const out: OutIndicator[] = [];
  for (const [kpi, all] of [...byKpi.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const head = all[0];
    // Amounts of different currencies are never mixed: the currency backed by the most farms (then the first alphabetically) wins.
    let list = all;
    let currency: string | null = null;
    if (head.kind === 'montant') {
      const n = new Map<string, number>();
      for (const i of all) if (i.now !== null && i.currency) n.set(i.currency, (n.get(i.currency) ?? 0) + 1);
      currency = [...n.entries()].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))[0]?.[0] ?? null;
      list = all.filter((i) => i.currency === currency);
    }
    const nowVals = list.map((i) => i.now).filter((v): v is number => v !== null);
    const base = { kpi, kind: head.kind, direction: head.direction };
    if (nowVals.length < K_MIN) {
      out.push({ ...base, contributors: null, before: null, now: null, target: null, evolution: 'inconnu' });
      continue;
    }
    const int = head.kind === 'montant';
    const beforeVals = list.map((i) => i.before).filter((v): v is number => v !== null);
    const before = beforeVals.length >= K_MIN ? median(beforeVals, int) : null;
    const now = median(nowVals, int);
    const target = median(
      list
        .filter((i) => i.now !== null)
        .map((i) => i.target)
        .filter((v): v is number => v !== null),
      int,
    );
    const tol = head.tolerance_pct;
    out.push({
      ...base,
      contributors: nowVals.length,
      before: asValue(head.kind, before, currency),
      now: asValue(head.kind, now, currency),
      target: asValue(head.kind, target, currency),
      evolution: evolution(head.direction, tol, before, now).status,
      gap: compare(head.direction, tol, target, now).status,
    });
  }
  return out;
}

function onTimeOf(farms: readonly FarmCell[]): { bp: number | null; contributors: number } {
  const rates = farms.map((f) => f.exec?.on_time_bp ?? null).filter((v): v is number => v !== null);
  return { bp: rates.length >= K_MIN ? median(rates, true) : null, contributors: rates.length };
}

export function aggregateExecution(farms: readonly FarmCell[]): ExecutionStats {
  const ex = farms.map((f) => f.exec).filter((e): e is ExecutionMetrics => e !== null);
  const by: Record<string, number> = {};
  for (const e of ex) for (const [k, v] of Object.entries(e.by_status)) by[k] = (by[k] ?? 0) + v;
  const total = ex.reduce((a, e) => a + e.total, 0);
  const adjusted = ex.reduce((a, e) => a + e.adjusted, 0);
  const late = ex.map((e) => e.late_mean_tenths).filter((v): v is number => v !== null);
  const rate = onTimeOf(farms);
  return {
    total,
    by_status: by,
    on_time_bp: rate.bp,
    on_time_contributors: rate.contributors,
    late_mean_tenths: late.length >= K_MIN ? median(late, true) : null,
    critical_missed: ex.reduce((a, e) => a + e.critical_missed, 0),
    grave: sumNullable(ex.map((e) => e.grave)),
    adjusted_bp: total ? roundDivSigned(10000 * adjusted, total) : null,
  };
}

interface Group {
  organisation_id: string;
  period: string;
  speculation: string;
  parcours: string | null;
  cls: ObservanceClass | null;
  farms: FarmCell[];
  parent: string | null;
}

const idOf = (g: Pick<Group, 'organisation_id' | 'period' | 'speculation' | 'parcours' | 'cls'>): string =>
  [g.organisation_id, g.period, g.speculation, g.parcours ?? '*', g.cls ?? '*'].join('|');

const push = <K, V>(m: Map<K, V[]>, k: K, v: V): void => {
  const l = m.get(k);
  if (l) l.push(v);
  else m.set(k, [v]);
};

/** The tree of cells: speculation > parcours > observance class (one tree per organisation and period). */
function groups(cells: readonly FarmCell[], withClasses: boolean): Group[] {
  const out: Group[] = [];
  const bySpec = new Map<string, FarmCell[]>();
  for (const c of cells) push(bySpec, [c.organisation_id, c.period, c.speculation].join('|'), c);
  for (const list of [...bySpec.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, l]) => l)) {
    const { organisation_id, period, speculation } = list[0];
    const specId = idOf({ organisation_id, period, speculation, parcours: null, cls: null });
    const perFarm = new Map<string, FarmCell[]>();
    for (const c of list) push(perFarm, c.farm_id, c);
    out.push({ organisation_id, period, speculation, parcours: null, cls: null, farms: [...perFarm.values()].map(mergeFarmCells), parent: null });
    const byParcours = new Map<string, FarmCell[]>();
    for (const c of list) push(byParcours, c.parcours as string, c);
    for (const [parcours, pl] of [...byParcours.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
      out.push({ organisation_id, period, speculation, parcours, cls: null, farms: pl, parent: specId });
      if (!withClasses) continue;
      const pId = idOf({ organisation_id, period, speculation, parcours, cls: null });
      for (const cls of OBSERVANCE_CLASSES) {
        const members = pl.filter((c) => c.exec?.on_time_bp != null && observanceClass(c.exec.on_time_bp) === cls);
        if (members.length) out.push({ organisation_id, period, speculation, parcours, cls, farms: members, parent: pId });
      }
    }
  }
  return out;
}

function maskOf(gs: readonly Group[]): Set<string> {
  const nodes: MaskNode[] = gs.map((g) => ({ id: idOf(g), parent: g.parent, farms: g.farms.length }));
  return maskedNodes(nodes);
}

/**
 * Rows of `parcours_impact_snapshots`. `cells` are the contributions of CONSENTING farms only (the caller reads the consent at the calculation,
 * SEC-PARC-32); a farm is counted once per cell, so `farms` is a number of distinct farms.
 */
export function impactRows(cells: readonly FarmCell[]): ImpactRow[] {
  const gs = groups(cells, true);
  const masked = maskOf(gs);
  return gs.map((g) => {
    const base = { organisation_id: g.organisation_id, period: g.period, speculation: g.speculation, parcours: g.parcours, observance_class: g.cls };
    if (masked.has(idOf(g))) return { ...base, masked: true, farms: null, indicators: null, on_time_bp: null, on_time_contributors: null };
    const t = onTimeOf(g.farms);
    return { ...base, masked: false, farms: g.farms.length, indicators: aggregateIndicators(g.farms), on_time_bp: t.bp, on_time_contributors: t.bp === null ? null : t.contributors };
  });
}

/** Rows of `parcours_execution_stats`: same tree without classes, over the farms that have occurrences due in the period. */
export function executionRows(cells: readonly FarmCell[]): ExecutionRow[] {
  const gs = groups(
    cells.filter((c) => c.exec !== null),
    false,
  );
  const masked = maskOf(gs);
  return gs.map((g) => {
    const base = { organisation_id: g.organisation_id, period: g.period, speculation: g.speculation, parcours: g.parcours };
    return masked.has(idOf(g)) ? { ...base, masked: true, farms: null, stats: null } : { ...base, masked: false, farms: g.farms.length, stats: aggregateExecution(g.farms) };
  });
}
