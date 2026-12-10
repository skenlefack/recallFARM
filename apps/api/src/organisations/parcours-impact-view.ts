/**
 * OrgImpactCell from a row of `parcours_impact_snapshots` (DI-PARC-02). Nothing is computed here from the farms: the API only READS the
 * nightly snapshots (SEC-PARC-31, 32) and re-applies the masking rules as a second line of defence, so that a faulty row never leaks a
 * value: a cell is published only with >= 5 farms; a value only with >= 5 contributors (F6); a masked cell carries no label and no value,
 * only its fixed dimensions (x-labels.masked, R-WEB02-04).
 */
import { K_MIN } from '../analytics/parcours-impact/masking';
import { kpiLabel, parcoursLabel, type I18n, type LabelDoc } from './parcours-labels';

export interface SnapshotRow {
  period: string;
  speculation: string;
  parcours: string | null;
  observance_class: string | null;
  masked: boolean;
  farms: number | null;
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
  observance_class?: 'faible' | 'moyenne' | 'forte';
  masked: boolean;
  farms: number | null;
  indicators: ImpactIndicatorOut[] | null;
  on_time_bp: number | null;
  on_time_contributors?: number | null;
}

const CLASSES = ['faible', 'moyenne', 'forte'] as const;
const EVOLUTIONS = ['amelioration', 'stable', 'degradation', 'inconnu'] as const;
const GAPS = ['atteint', 'proche', 'ecart', 'inconnu'] as const;
const SLUG = /^[a-z0-9_]{1,50}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => Number.isInteger(v);
/** Enough distinct contributors behind a value (F6). */
export const backed = (n: unknown): n is number => isInt(n) && n >= K_MIN;

function money(v: unknown): Money | null {
  return isObj(v) && isInt(v.amount_minor) && typeof v.currency === 'string' && /^[A-Z]{3}$/.test(v.currency) ? { amount_minor: v.amount_minor, currency: v.currency } : null;
}
const number = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** One indicator of a published cell; under 5 contributors every value and the label are null (contract ImpactIndicator, F6). */
export function indicatorOut(raw: unknown, ctx: { doc: LabelDoc | null; packI18n: I18n; lang: string }): ImpactIndicatorOut | null {
  if (!isObj(raw) || typeof raw.kpi !== 'string' || !SLUG.test(raw.kpi)) return null;
  const kind = raw.kind === 'montant' ? 'montant' : 'nombre';
  const direction = raw.direction === 'min' ? 'min' : 'max';
  const contributors = isInt(raw.contributors) && raw.contributors >= 0 ? raw.contributors : null;
  const base = { kpi: raw.kpi, contributors, kind, direction } as const;
  if (!backed(contributors)) return { ...base, label: null, before: null, now: null, target: null, evolution: 'inconnu' };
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

/**
 * The cell of a snapshot row, or null when it cannot be shown: a masked cell of an observance class (the contract forbids the class on a
 * masked cell, it would be indistinguishable from the cell of its parcours, Q-PARC-BB01-03).
 */
export function cellOut(row: SnapshotRow, ctx: { doc: LabelDoc | null; packI18n: I18n; lang: string }): OrgImpactCellOut | null {
  const cls = (CLASSES as readonly unknown[]).includes(row.observance_class) ? (row.observance_class as OrgImpactCellOut['observance_class']) : undefined;
  const published = !row.masked && backed(row.farms) && Array.isArray(row.indicators);
  const dims = { period: row.period, speculation: row.speculation, parcours: row.parcours };
  if (!published) {
    if (row.observance_class !== null) return null;
    return { ...dims, parcours_label: null, masked: true, farms: null, indicators: null, on_time_bp: null };
  }
  const indicators = (row.indicators as unknown[]).map((i) => indicatorOut(i, ctx)).filter((i): i is ImpactIndicatorOut => i !== null);
  const rate = backed(row.on_time_contributors) && isInt(row.on_time_bp) ? row.on_time_bp : null;
  return {
    ...dims,
    parcours_label: row.parcours === null ? null : parcoursLabel(ctx.doc, row.parcours, ctx.lang),
    ...(cls ? { observance_class: cls } : {}),
    masked: false,
    farms: row.farms,
    indicators,
    on_time_bp: rate,
    on_time_contributors: rate === null ? null : row.on_time_contributors,
  };
}
