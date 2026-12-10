import { compare, evolution, type ExecutionMetrics, type Money } from '../../params/engine/parcours';
import { K_MIN, maskedNodes, type MaskNode } from './masking';
import { centralMean, mean, roundDivSigned, toStep } from './stats';

const RATE_STEP_BP = 500;
/** Rates that are shares of OWNERS (critical task missed, serious delay) are published only from this many owners: a share of few owners names them. */
export const OWNER_SHARE_MIN = 20;
/** Counts published next to a value or a class are rounded down to a multiple of 5 (never under 5): two nights then differ by a farm only at a step. */
export const floor5 = (n: number): number => Math.floor(n / 5) * 5;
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
  /** Distinct owners (not farms) behind the cell; null when masked. */
  contributors: number | null;
  indicators: OutIndicator[] | null;
  on_time_bp: number | null;
  on_time_contributors: number | null;
}

/**
 * What a Structure sees of the execution: rates and medians only, each backed by at least 5 distinct owners and rounded by steps. NO absolute
 * sum (total, counts by status, critical, grave, adjusted): two nights, or a total and the known farms, would give a farm's own counts.
 */
export interface ExecutionStats {
  /** Median on-time rate of the owners, basis points, in steps of 500. */
  on_time_bp: number | null;
  on_time_contributors: number | null;
  /** Robust median of the owners' mean delay of the late realisations, tenths of a day. */
  late_mean_tenths: number | null;
  late_contributors: number | null;
  /** Distinct owners behind the shares below (at least 5). */
  share_contributors: number | null;
  /** Share of owners with at least one critical task not done, bp in steps of 500 (null under OWNER_SHARE_MIN owners). */
  critical_missed_bp: number | null;
  /** Share of owners with at least one serious delay (null under OWNER_SHARE_MIN owners with a valid policy). */
  grave_bp: number | null;
  /** Owners whose tracking policy is valid (the base of grave_bp), rounded down to a multiple of 5; null under OWNER_SHARE_MIN. */
  grave_contributors: number | null;
  /** Share of the occurrences adjusted by the farms, bp in steps of 500. */
  adjusted_bp: number | null;
  /** Share of each status among the occurrences, bp in steps of 500. */
  by_status_bp: Record<string, number>;
}

export interface ExecutionRow {
  organisation_id: string;
  period: string;
  speculation: string;
  parcours: string | null;
  masked: boolean;
  contributors: number | null;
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
    const before = centralMean(beforeVals, int);
    const now = centralMean(nowVals, int);
    // the target has its own threshold: the targets of the farms that give a value, at least 5 of them (else null)
    const target = centralMean(
      list
        .filter((i) => i.now !== null)
        .map((i) => i.target)
        .filter((v): v is number => v !== null),
      int,
    );
    const tol = head.tolerance_pct;
    out.push({
      ...base,
      contributors: floor5(nowVals.length), // x-impact.org_counts: never the exact count of a value
      before: asValue(head.kind, before, currency),
      now: asValue(head.kind, now, currency),
      target: asValue(head.kind, target, currency),
      evolution: evolution(head.direction, tol, before, now).status,
      gap: compare(head.direction, tol, target, now).status,
    });
  }
  return out;
}

const share = (part: number, whole: number): number => toStep(roundDivSigned(10000 * part, whole), RATE_STEP_BP);

const denOf = (e: ExecutionMetrics): number => e.by_status.realisee_dans_les_delais + e.by_status.realisee_hors_delais + e.by_status.non_realisee;

/** Pooled on-time rate (x-impact.org_rate): 10000 * sum(on time) / sum(counted), at the step of 500, from at least 5 distinct owners. */
function onTimeOf(farms: readonly FarmCell[]): { bp: number | null; contributors: number | null } {
  const ex = farms.map((f) => f.exec).filter((e): e is ExecutionMetrics => e !== null && denOf(e) > 0);
  if (ex.length < K_MIN) return { bp: null, contributors: null };
  const bp = share(ex.reduce((a, e) => a + e.by_status.realisee_dans_les_delais, 0), ex.reduce((a, e) => a + denOf(e), 0));
  return { bp, contributors: floor5(ex.length) };
}

/** `farms` are distinct owners (one cell each). Rates and medians only, each with its own number of contributing owners. */
export function aggregateExecution(farms: readonly FarmCell[]): ExecutionStats {
  const ex = farms.map((f) => f.exec).filter((e): e is ExecutionMetrics => e !== null);
  const rate = onTimeOf(farms);
  const late = ex.map((e) => e.late_mean_tenths).filter((v): v is number => v !== null);
  const lateM = centralMean(late, true);
  const total = ex.reduce((a, e) => a + e.total, 0);
  const graves = ex.map((e) => e.grave).filter((v): v is number => v !== null);
  const by: Record<string, number> = {};
  for (const e of ex) for (const [k, v] of Object.entries(e.by_status)) by[k] = (by[k] ?? 0) + v;
  const shares = ex.length >= K_MIN && total > 0;
  return {
    on_time_bp: rate.bp,
    on_time_contributors: rate.contributors,
    late_mean_tenths: lateM,
    late_contributors: lateM === null ? null : floor5(late.length),
    share_contributors: shares ? floor5(ex.length) : null,
    critical_missed_bp: shares && ex.length >= OWNER_SHARE_MIN ? share(ex.filter((e) => e.critical_missed > 0).length, ex.length) : null,
    grave_bp: graves.length >= OWNER_SHARE_MIN ? share(graves.filter((g) => g > 0).length, graves.length) : null,
    grave_contributors: graves.length >= OWNER_SHARE_MIN ? floor5(graves.length) : null,
    adjusted_bp: shares ? share(ex.reduce((a, e) => a + e.adjusted, 0), total) : null,
    by_status_bp: shares ? Object.fromEntries(Object.entries(by).map(([k, v]) => [k, share(v, total)])) : {},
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

/** One contribution per owner and cell: an owner of several farms counts once (k is a number of owners). */
function perOwner(cells: readonly FarmCell[], keepParcours: boolean): FarmCell[] {
  const m = new Map<string, FarmCell[]>();
  for (const c of cells) push(m, c.owner_id, c);
  return [...m.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, l]) => (l.length === 1 && keepParcours ? l[0] : { ...mergeFarmCells(l), parcours: keepParcours ? l[0].parcours : null }));
}

/**
 * The tree of cells: speculation > parcours > observance class (one tree per organisation and period). The three classes ALWAYS exist for a
 * parcours (an empty one is a masked row like any other): the set of rows never depends on the data, so a row appearing from one night to the
 * next reveals nothing.
 */
function groups(cells: readonly FarmCell[], withClasses: boolean): Group[] {
  const out: Group[] = [];
  const bySpec = new Map<string, FarmCell[]>();
  for (const c of cells) push(bySpec, [c.organisation_id, c.period, c.speculation].join('|'), c);
  for (const list of [...bySpec.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, l]) => l)) {
    const { organisation_id, period, speculation } = list[0];
    const specId = idOf({ organisation_id, period, speculation, parcours: null, cls: null });
    out.push({ organisation_id, period, speculation, parcours: null, cls: null, farms: perOwner(list, false), parent: null });
    const byParcours = new Map<string, FarmCell[]>();
    for (const c of list) push(byParcours, c.parcours as string, c);
    for (const [parcours, pl] of [...byParcours.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const owners = perOwner(pl, true);
      out.push({ organisation_id, period, speculation, parcours, cls: null, farms: owners, parent: specId });
      if (!withClasses) continue;
      const pId = idOf({ organisation_id, period, speculation, parcours, cls: null });
      for (const cls of OBSERVANCE_CLASSES) {
        const members = owners.filter((c) => c.exec?.on_time_bp != null && observanceClass(c.exec.on_time_bp) === cls);
        out.push({ organisation_id, period, speculation, parcours, cls, farms: members, parent: pId });
      }
    }
  }
  return out;
}

function maskOf(gs: readonly Group[]): Set<string> {
  const nodes: MaskNode[] = gs.map((g) => ({ id: idOf(g), parent: g.parent, owners: new Set(g.farms.map((f) => f.owner_id)) }));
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
    if (masked.has(idOf(g))) return { ...base, masked: true, contributors: null, indicators: null, on_time_bp: null, on_time_contributors: null };
    const t = onTimeOf(g.farms);
    return { ...base, masked: false, contributors: g.cls === null ? g.farms.length : floor5(g.farms.length), indicators: aggregateIndicators(g.farms), on_time_bp: t.bp, on_time_contributors: t.bp === null ? null : t.contributors };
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
    return masked.has(idOf(g)) ? { ...base, masked: true, contributors: null, stats: null } : { ...base, masked: false, contributors: g.farms.length, stats: aggregateExecution(g.farms) };
  });
}
