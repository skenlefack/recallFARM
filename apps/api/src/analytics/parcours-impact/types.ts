import type { ExecutionMetrics, ParcoursDoc } from '../../params/engine/parcours';

/** Reserved indicator of the margin per subject: computed by the server from sales and expenses (x-baseline.margin), never a pack kpi. */
export const MARGIN_KPI = 'marge_par_sujet';
/** The margin improves or degrades only beyond this share of the earlier value (percent). */
export const MARGIN_TOLERANCE_PCT = 5;

/** An indicator of one farm for one cell. `kind: montant`: values are minor units of `currency`. */
export interface FarmIndicator {
  kpi: string;
  kind: 'nombre' | 'montant';
  direction: 'max' | 'min';
  tolerance_pct: number | null;
  before: number | null;
  now: number | null;
  target: number | null;
  currency: string | null;
}

/** What one consenting farm contributes to a (period, speculation, parcours) cell. Lives in memory during the night, never stored. */
export interface FarmCell {
  farm_id: string;
  /** The person who owns the farm and gave the consent: the unit of k-anonymity. */
  owner_id: string;
  organisation_id: string;
  period: string;
  speculation: string;
  /** Code of the parcours, or null for the whole speculation. */
  parcours: string | null;
  indicators: FarmIndicator[];
  exec: ExecutionMetrics | null;
}

export interface JournalRow {
  id: string;
  type: string;
  at: string;
  received_at?: string;
  /** The fields of the entry, unfolded (code, value, date, ...). */
  [k: string]: unknown;
}

export interface CycleInput {
  enrollment_id: string;
  speculation: string;
  parcours: string;
  doc: ParcoursDoc;
  start_date: string;
  start_day: number;
  status: string;
  closed_on: string | null;
  journal: JournalRow[];
  entries: unknown[];
  /** Final values written at closing (`parcours_enrollments.kpi_finals`, keyed by the code of the indicator in the parcours); null when never written. */
  kpi_finals: Record<string, number | null> | null;
  /** Facts of the subject read by the expressions of the pack kpis (`subject.*`). */
  facts: Record<string, unknown> | null;
  /** Sales minus expenses assigned to the subject, in the currency of the farm; null when the cycle has none. */
  net_minor: number | null;
  /** Initial head count (a batch), 1 for an individual subject. */
  count: number;
}

/** Pack side of a speculation: expressions of its kpis and the fields of its `farm_baseline` form. */
export interface SpeculationCatalog {
  kpi_exprs: Record<string, string>;
  baseline_fields: Array<{ code: string; kpi?: string; baseline?: string; kpi_factor?: number; type?: string }>;
}

export interface FarmInput {
  farm_id: string;
  owner_id: string;
  organisation_id: string;
  currency: string;
  utc_offset_minutes: number;
  today: string;
  /** From the tracking policy; null when the pack gives none: serious delays are then not counted (engine). */
  grave_delay_days: number | null;
  optional_statuses: string[];
  cycles: CycleInput[];
  /** `farm_baselines.attributes` by speculation. */
  baselines: Record<string, Record<string, unknown>>;
  catalog: (speculation: string) => SpeculationCatalog;
}
