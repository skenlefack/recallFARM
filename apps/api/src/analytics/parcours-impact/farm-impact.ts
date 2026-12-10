import { evaluate } from '../../params/expr';
import {
  applyFarmAdjustments,
  executionReport,
  firstRealisationAt,
  generateTasks,
  parcoursDay,
  targetOn,
  type ExecutionMetrics,
  type Occurrence,
} from '../../params/engine/parcours';
import { quarterBounds, yearBefore } from './periods';
import { mean, roundDivSigned, round3 } from './stats';
import { MARGIN_KPI, MARGIN_TOLERANCE_PCT, type CycleInput, type FarmCell, type FarmIndicator, type FarmInput } from './types';

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export interface CycleResult {
  cycle: CycleInput;
  occurrences: Occurrence[];
  /** Actual values at the end of the cycle (pack kpis), null when the expression cannot be read from the subject. */
  actuals: Record<string, number | null>;
  /** Targets of the parcours at the last day of the cycle. */
  targets: Record<string, number | null>;
  margin_minor: number | null;
}

/** Occurrences of a cycle (replayed journal, entries) and its results. Null when the document or the journal is unreadable. */
export function computeCycle(c: CycleInput, f: Pick<FarmInput, 'currency' | 'utc_offset_minutes' | 'today' | 'optional_statuses' | 'catalog'>): CycleResult | null {
  const adj = applyFarmAdjustments(
    c.doc,
    { currency: f.currency, start_date: c.start_date, start_day: c.start_day, first_realisation_at: firstRealisationAt(c.entries), utc_offset_minutes: f.utc_offset_minutes },
    c.journal,
  );
  if (!adj.ok) return null;
  const gen = generateTasks(c.doc, { start_date: adj.start_date, start_day: c.start_day, closed_on: c.closed_on }, adj, c.entries, {
    today: f.today,
    optional_statuses: f.optional_statuses,
    utc_offset_minutes: f.utc_offset_minutes,
  });
  if (!gen.ok) return null;
  const exprs = f.catalog(c.speculation).kpi_exprs;
  const startN = parcoursDay(adj.start_date);
  const endN = c.closed_on ? parcoursDay(c.closed_on) : null;
  const lastDay = startN !== null && endN !== null ? Math.min(c.doc.duration_days - 1, endN - startN + c.start_day) : c.doc.duration_days - 1;
  const actuals: Record<string, number | null> = {};
  const targets: Record<string, number | null> = {};
  for (const k of c.doc.kpis ?? []) {
    targets[k.kpi] = targetOn(k, lastDay);
    if (c.kpi_finals !== null) {
      // The value written at closing (the one the farm view shows): a key that is absent or null stays null, never re-evaluated.
      const v = c.kpi_finals[k.code];
      actuals[k.kpi] = isNum(v) ? v : null;
      continue;
    }
    // Closed before the server wrote kpi_finals: the same expression on the subject as it is now (transitional, Q-PARC-DI02-01).
    const src = exprs[k.kpi];
    const r = src && c.facts ? evaluate(src, { subject: c.facts }) : null;
    actuals[k.kpi] = r && r.ok && isNum(r.value) ? r.value : null;
  }
  const margin = c.net_minor !== null && c.count > 0 && Number.isSafeInteger(c.net_minor) ? roundDivSigned(c.net_minor, c.count) : null;
  return { cycle: c, occurrences: gen.occurrences, actuals, targets, margin_minor: margin };
}

const metricsOf = (occ: Occurrence[], grave: number | null): ExecutionMetrics | null => {
  if (occ.length === 0) return null;
  const { by_phase: _p, by_category: _c, ok: _o, ...m } = executionReport(occ, { grave_delay_days: grave as number });
  return m;
};

function baselineValue(f: FarmInput, speculation: string, kpi: string): number | null {
  const attrs = f.baselines[speculation];
  if (!attrs) return null;
  const field = f.catalog(speculation).baseline_fields.find((x) => (kpi === MARGIN_KPI ? x.baseline === MARGIN_KPI || x.kpi === MARGIN_KPI : x.kpi === kpi));
  if (!field) return null;
  const v = attrs[field.code];
  if (kpi === MARGIN_KPI) {
    const m = v as { amount_minor?: unknown; currency?: unknown } | null | undefined;
    return m && typeof m === 'object' && Number.isSafeInteger(m.amount_minor) && m.currency === f.currency ? (m.amount_minor as number) : null;
  }
  return isNum(v) ? round3(v * (field.kpi_factor ?? 1)) : null;
}

/**
 * Per-farm measure of the contribution (apport, P-8) and the execution (P-10) for each fixed period, one cell per (speculation, parcours).
 * "Now" = mean of the cycles closed in the 12 months before the end of the period (Q-PARC-02), "before" = the declared baseline, "target" = the
 * parcours target at the last day of the cycle. A farm with neither a closed cycle nor an occurrence due in the period gives no cell.
 */
export function computeFarmCells(f: FarmInput, periods: readonly string[]): FarmCell[] {
  const results = f.cycles.map((c) => computeCycle(c, f)).filter((r): r is CycleResult => r !== null);
  const groups = new Map<string, CycleResult[]>();
  for (const r of results) {
    const k = `${r.cycle.speculation}\u0000${r.cycle.parcours}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const out: FarmCell[] = [];
  for (const period of periods) {
    const b = quarterBounds(period);
    const ref = b.end < f.today ? b.end : f.today;
    const from = yearBefore(ref);
    for (const list of [...groups.entries()].sort(([a], [z]) => (a < z ? -1 : 1)).map(([, l]) => l)) {
      const { speculation, parcours } = list[0].cycle;
      const closed = list.filter((r) => r.cycle.status === 'clos' && r.cycle.closed_on !== null && r.cycle.closed_on > from && r.cycle.closed_on <= ref);
      const due = list.flatMap((r) => r.occurrences.filter((o) => o.due_date >= b.start && o.due_date <= b.end));
      const exec = metricsOf(due, f.grave_delay_days);
      const indicators: FarmIndicator[] = [];
      const kpis = new Map<string, { direction: 'max' | 'min'; tol: number | null }>();
      for (const r of list) for (const k of r.cycle.doc.kpis ?? []) if (!kpis.has(k.kpi)) kpis.set(k.kpi, { direction: k.direction, tol: k.tolerance_pct ?? null });
      for (const [kpi, m] of kpis) {
        const now = mean(closed.map((r) => r.actuals[kpi]).filter(isNum), false);
        const before = baselineValue(f, speculation, kpi);
        if (now === null && before === null) continue;
        indicators.push({ kpi, kind: 'nombre', direction: m.direction, tolerance_pct: m.tol, before, now, target: mean(closed.map((r) => r.targets[kpi]).filter(isNum), false), currency: null });
      }
      const nowMargin = mean(closed.map((r) => r.margin_minor).filter(isNum), true);
      const beforeMargin = baselineValue(f, speculation, MARGIN_KPI);
      if (nowMargin !== null || beforeMargin !== null) {
        indicators.push({ kpi: MARGIN_KPI, kind: 'montant', direction: 'min', tolerance_pct: MARGIN_TOLERANCE_PCT, before: beforeMargin, now: nowMargin, target: null, currency: f.currency });
      }
      const hasNow = indicators.some((i) => i.now !== null);
      if (!exec && !hasNow) continue;
      out.push({ farm_id: f.farm_id, owner_id: f.owner_id, organisation_id: f.organisation_id, period, speculation, parcours, indicators: hasNow ? indicators : [], exec });
    }
  }
  return out;
}
