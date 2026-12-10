/**
 * Members' adjustments seen by a Structure (P-11.4, SEC-PARC-43). Two parts:
 *  - `aggregate`: read from a nightly snapshot only, never computed from the farms at the request (SEC-PARC-31, decision of the
 *    coordinator after the security review of DI-PARC-02). No snapshot of the adjustments exists yet (requests.md, DI-PARC-02): until it
 *    does, the aggregate is empty. `aggregateOut` already applies the masking rules to such rows;
 *  - `by_farm`: only farms whose owner shares them with the Structure NOW (partage_organisation), inside the farmer_scope of an agent; codes
 *    and counts only, never a free text (reasons, labels of personal tasks).
 */
import { applyFarmAdjustments, type ParcoursDoc } from '../params/engine/parcours';
import { backed, coarse, roundRate, type Money } from './parcours-impact-view';
import { paramLabel, type LabelDoc } from './parcours-labels';

const SLUG = /^[a-z0-9_]{1,50}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => Number.isInteger(v);

export interface AggregateOut {
  param: string;
  param_label: string | null;
  masked: boolean;
  /** Distinct owners enrolled on the parcours in the period (base of the share), >= 5. */
  share_contributors: number | null;
  contributors: number | null;
  median: number | Money | null;
  share_adjusted_bp: number | null;
}

/**
 * One aggregate of a snapshot row, re-masked: < 5 owners behind the share -> masked, no value nor label; < 5 contributors -> no median
 * (F6); the share by steps of 500 bp (x-impact.org_rate).
 */
export function aggregateOut(raw: unknown, docs: readonly LabelDoc[], lang: string): AggregateOut | null {
  if (!isObj(raw) || typeof raw.param !== 'string' || !SLUG.test(raw.param)) return null;
  const owners = raw.share_contributors;
  if (raw.masked !== false || !backed(owners)) return { param: raw.param, param_label: null, masked: true, share_contributors: null, contributors: null, median: null, share_adjusted_bp: null };
  // counts coarsened to a multiple of 5 (null under 5): no exact count to subtract (review F1)
  const contributors = coarse(raw.contributors);
  const m = raw.median;
  const median = !backed(contributors)
    ? null
    : typeof m === 'number' && Number.isFinite(m)
      ? m
      : isObj(m) && isInt(m.amount_minor) && typeof m.currency === 'string' && /^[A-Z]{3}$/.test(m.currency)
        ? { amount_minor: m.amount_minor, currency: m.currency }
        : null;
  return {
    param: raw.param,
    param_label: paramLabel(docs, raw.param, lang),
    masked: false,
    share_contributors: coarse(owners),
    contributors,
    median,
    share_adjusted_bp: isInt(raw.share_adjusted_bp) && raw.share_adjusted_bp >= 0 && raw.share_adjusted_bp <= 10000 ? roundRate(raw.share_adjusted_bp) : null,
  };
}

export interface FarmCycle {
  doc: ParcoursDoc;
  currency: string;
  start_date: string;
  start_day: number;
  utc_offset_minutes: number;
  /** Journal entries as the engine reads them: the payload spread with id, type, at, received_at (x-sync, ENGINES §9.4). */
  journal: Array<Record<string, unknown>>;
}

export interface FarmDetail {
  adjusted_params: string[];
  reminders_off: number;
  personal_tasks: number;
}

/**
 * What a consenting farm adjusted on its cycles of the period, from the engine replay of its journal (reverts and refusals included):
 * parameter codes whose value differs from the default, number of reminders switched off, number of personal tasks. Nothing else.
 */
export function farmDetail(cycles: readonly FarmCycle[]): FarmDetail {
  const params = new Set<string>();
  let off = 0;
  let personal = 0;
  for (const c of cycles) {
    const r = applyFarmAdjustments(c.doc, { currency: c.currency, start_date: c.start_date, start_day: c.start_day, utc_offset_minutes: c.utc_offset_minutes }, c.journal);
    if (!r.ok) continue;
    for (const p of r.adjusted.params) if (SLUG.test(p)) params.add(p);
    off += r.reminders_off.length;
    personal += r.personal_tasks.length;
  }
  return { adjusted_params: [...params].sort(), reminders_off: off, personal_tasks: personal };
}

/** Row of parcours_adjustments -> entry of the engine journal (the payload holds code, value, task...: x-sync). */
export function journalEntry(row: { id: string; type: string; at: string; received_at: string | null; payload: unknown }): Record<string, unknown> {
  const payload = isObj(row.payload) ? row.payload : {};
  return { ...payload, id: row.id, type: row.type, at: row.at, ...(row.received_at ? { received_at: row.received_at } : {}) };
}
