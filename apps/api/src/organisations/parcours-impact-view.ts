/**
 * OrgImpactCell from a row of `parcours_impact_snapshots` (DI-PARC-02). Nothing is computed here from the farms: the API only READS the
 * nightly snapshots (SEC-PARC-31, 32) and re-applies the masking rules as a second line of defence, so that a faulty row never leaks a
 * value: a cell is published only with >= 5 distinct owners; a value only with >= 5 contributors (F6); a rate only by steps of 500 bp; a
 * masked cell carries no label and no value, only its fixed dimensions (x-labels.masked, R-WEB02-04). No absolute sum is ever rendered
 * (x-impact.org_no_sums).
 */
import { K_MIN } from '../analytics/parcours-impact/masking';
import { kpiLabel, parcoursLabel, type I18n, type LabelDoc } from './parcours-labels';

/** A row of the snapshot, read as JSON (to_jsonb): `contributors` (distinct owners, contract 0.3) or `farms` (DI-PARC-02 before its update). */
export interface SnapshotRow {
  period: string;
  speculation: string;
  parcours: string | null;
  observance_class: string | null;
  masked: boolean;
  contributors?: number | null;
  farms?: number | null;
  indicators: unknown;
  on_time_bp: number | null;
  on_time_contributors: number | null;
}

export interface Money {
  amount_minor: number;
  currency: string;
}
type Value = number | Money | null;

export interface ImpactIndicatorOut {
  kpi: string;
  label: string | null;
  contributors: number | null;
  kind: 'nombre' | 'montant';
  direction: 'max' | 'min';
  before: Value;
  now: Value;
  target: Value;
  evolution: 'amelioration' | 'stable' | 'degradation' | 'inconnu';
  gap?: 'atteint' | 'proche' | 'ecart' | 'inconnu';
  provisional?: boolean;
}

export interface OrgImpactCellOut {
  period: string;
  speculation: string;
  parcours: string | null;
  parcours_label: string | null;
  observance_class: ObservanceClass;
  masked: boolean;
  contributors: number | null;
  indicators: ImpactIndicatorOut[] | null;
  on_time_bp: number | null;
  on_time_contributors: number | null;
}

export const CLASSES = ['faible', 'moyenne', 'forte'] as const;
export type ObservanceClass = (typeof CLASSES)[number];
/** Rates are published by steps of 500 bp (x-impact.org_rate): nearest multiple, ties upwards. */
export const RATE_STEP_BP = 500;
export const roundRate = (bp: number): number => Math.floor((bp + RATE_STEP_BP / 2) / RATE_STEP_BP) * RATE_STEP_BP;
const EVOLUTIONS = ['amelioration', 'stable', 'degradation', 'inconnu'] as const;
const GAPS = ['atteint', 'proche', 'ecart', 'inconnu'] as const;
const SLUG = /^[a-z0-9_]{1,50}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => Number.isInteger(v);
/** Enough distinct contributors behind a value (F6). */
export const backed = (n: unknown): n is number => isInt(n) && n >= K_MIN;
/**
 * A published count of a class cell: rounded down to a multiple of 5, never under 5 (x-impact.org_counts). DI-PARC-02 stores it so; this
 * only coarsens a stored value that would not be (it never reveals more than what is stored), null under 5.
 */
export const coarse = (n: unknown): number | null => (backed(n) ? Math.floor(n / K_MIN) * K_MIN : null);

function money(v: unknown): Money | null {
  return isObj(v) && isInt(v.amount_minor) && typeof v.currency === 'string' && /^[A-Z]{3}$/.test(v.currency) ? { amount_minor: v.amount_minor, currency: v.currency } : null;
}
const number = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** One indicator of a published cell; under 5 contributors every value and the label are null (contract ImpactIndicator, F6). */
export function indicatorOut(raw: unknown, ctx: { doc: LabelDoc | null; packI18n: I18n; lang: string }): ImpactIndicatorOut | null {
  if (!isObj(raw) || typeof raw.kpi !== 'string' || !SLUG.test(raw.kpi)) return null;
  const kind = raw.kind === 'montant' ? 'montant' : 'nombre';
  const direction = raw.direction === 'min' ? 'min' : 'max';
  const contributors = coarse(raw.contributors);
  const base = { kpi: raw.kpi, contributors, kind, direction } as const;
  if (contributors === null) return { ...base, label: null, before: null, now: null, target: null, evolution: 'inconnu' };
  const val = kind === 'montant' ? money : number;
  const out: ImpactIndicatorOut = {
    ...base,
    label: kpiLabel(ctx.doc, ctx.packI18n, raw.kpi, ctx.lang),
    before: val(raw.before),
    now: val(raw.now),
    target: val(raw.target),
    evolution: (EVOLUTIONS as readonly unknown[]).includes(raw.evolution) ? (raw.evolution as ImpactIndicatorOut['evolution']) : 'inconnu',
  };
  if ((GAPS as readonly unknown[]).includes(raw.gap)) out.gap = raw.gap as ImpactIndicatorOut['gap'];
  if (raw.provisional === true) out.provisional = true;
  return out;
}

const ownersOf = (row: SnapshotRow): unknown => (row.contributors !== undefined ? row.contributors : row.farms);

/** The masked cell of a class: its fixed dimensions only (x-labels.masked). */
export const maskedCell = (dims: { period: string; speculation: string; parcours: string | null }, cls: ObservanceClass): OrgImpactCellOut => ({
  ...dims,
  parcours_label: null,
  observance_class: cls,
  masked: true,
  contributors: null,
  indicators: null,
  on_time_bp: null,
  on_time_contributors: null,
});

/** The cell of a snapshot row of an observance class, or null for a row without class (the contract renders classes only). */
export function cellOut(row: SnapshotRow, ctx: { doc: LabelDoc | null; packI18n: I18n; lang: string }): OrgImpactCellOut | null {
  if (!(CLASSES as readonly unknown[]).includes(row.observance_class)) return null;
  const cls = row.observance_class as ObservanceClass;
  const owners = ownersOf(row);
  const dims = { period: row.period, speculation: row.speculation, parcours: row.parcours };
  if (row.masked || !backed(owners) || !Array.isArray(row.indicators)) return maskedCell(dims, cls);
  const indicators = (row.indicators as unknown[]).map((i) => indicatorOut(i, ctx)).filter((i): i is ImpactIndicatorOut => i !== null);
  const rate = backed(row.on_time_contributors) && isInt(row.on_time_bp) && row.on_time_bp >= 0 && row.on_time_bp <= 10000 ? roundRate(row.on_time_bp) : null;
  return {
    ...dims,
    parcours_label: row.parcours === null ? null : parcoursLabel(ctx.doc, row.parcours, ctx.lang),
    observance_class: cls,
    masked: false,
    contributors: coarse(owners),
    indicators,
    on_time_bp: rate,
    on_time_contributors: rate === null ? null : coarse(row.on_time_contributors),
  };
}

/**
 * Cells of the rows of one view: only the rows of an observance class of a parcours are served, never a rollup (observance_class null, or
 * the speculation as a whole: x-impact.org_rollups, Q-PARC-DI02-06); the 3 classes are ALWAYS rendered for each (period, speculation,
 * parcours), a class without row being masked (x-impact.org_classes: the absence of a class would reveal a count).
 */
export function cellsOut(rows: readonly SnapshotRow[], ctxOf: (row: { parcours: string | null }) => { doc: LabelDoc | null; packI18n: I18n; lang: string }): OrgImpactCellOut[] {
  const groups = new Map<string, { dims: { period: string; speculation: string; parcours: string | null }; byClass: Map<string, OrgImpactCellOut> }>();
  for (const r of rows) {
    if (r.parcours === null) continue;
    const key = JSON.stringify([r.period, r.speculation, r.parcours]);
    const g = groups.get(key) ?? { dims: { period: r.period, speculation: r.speculation, parcours: r.parcours }, byClass: new Map() };
    groups.set(key, g);
    const c = cellOut(r, ctxOf(r));
    if (c) g.byClass.set(c.observance_class, c);
  }
  return [...groups.values()].flatMap((g) => CLASSES.map((cls) => g.byClass.get(cls) ?? maskedCell(g.dims, cls)));
}
