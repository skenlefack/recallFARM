/**
 * OrgExecutionRow from a row of `parcours_execution_stats` (DI-PARC-02, contract Execution_org). Served AS STORED, never recomputed
 * (coordinator: contributors rounded down to a multiple of 5, critical_missed_bp and grave_bp only from 20 owners: DI decides). This file
 * only re-applies the published shape as a second line of defence: a value that breaks it (rate off the 500 bp grid, base under 5 owners)
 * is dropped to null, never shown; no absolute sum is ever copied (x-impact.org_no_sums).
 */
import { backed, coarse } from './parcours-impact-view';
import { parcoursLabel, type LabelDoc } from './parcours-labels';

export interface ExecutionRowSnapshot {
  period: string;
  speculation: string;
  parcours: string | null;
  masked: boolean;
  contributors?: number | null;
  farms?: number | null;
  stats: unknown;
}

export interface ExecutionStatsOut {
  on_time_bp: number | null;
  on_time_contributors: number | null;
  late_mean_tenths: number | null;
  late_contributors: number | null;
  share_contributors: number | null;
  critical_missed_bp: number | null;
  grave_bp: number | null;
  grave_contributors?: number | null;
  adjusted_bp: number | null;
  by_status_bp: Record<string, number>;
}

export interface OrgExecutionRowOut {
  period: string;
  speculation: string;
  parcours: string | null;
  parcours_label: string | null;
  masked: boolean;
  contributors: number | null;
  stats: ExecutionStatsOut | null;
}

const STATUSES = ['a_venir', 'en_cours', 'reportee', 'realisee_dans_les_delais', 'realisee_hors_delais', 'non_realisee', 'annulee', 'sans_objet'];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A published rate: integer basis points on the 500 grid. */
const rate = (v: unknown): number | null => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 10000 && (v as number) % 500 === 0 ? (v as number) : null);
/** Owner counts: rounded down to a multiple of 5, never under 5 (second line of defence even when DI-PARC-02 rounds, review M3). */
const owners = (v: unknown): number | null => coarse(v);
/** Shares of owners in default (critical_missed_bp, grave_bp) need 20 owners of their base (x-impact.org_sensitive_min). */
export const SENSITIVE_MIN = 20;
const sensitive = (base: number | null): boolean => base !== null && base >= SENSITIVE_MIN;

export function statsOut(raw: unknown): ExecutionStatsOut | null {
  if (!isObj(raw)) return null;
  const onTimeC = owners(raw.on_time_contributors);
  const lateC = owners(raw.late_contributors);
  const shareC = owners(raw.share_contributors);
  const late = lateC !== null && Number.isInteger(raw.late_mean_tenths) && (raw.late_mean_tenths as number) >= 0 ? (raw.late_mean_tenths as number) : null;
  const byStatus: Record<string, number> = {};
  if (shareC !== null && isObj(raw.by_status_bp)) {
    for (const s of STATUSES) {
      const v = rate(raw.by_status_bp[s]);
      if (v !== null) byStatus[s] = v;
    }
  }
  const out: ExecutionStatsOut = {
    on_time_bp: onTimeC === null ? null : rate(raw.on_time_bp),
    on_time_contributors: onTimeC,
    late_mean_tenths: late,
    late_contributors: lateC,
    share_contributors: shareC,
    critical_missed_bp: sensitive(shareC) ? rate(raw.critical_missed_bp) : null,
    grave_bp: sensitive(shareC) ? rate(raw.grave_bp) : null,
    adjusted_bp: shareC === null ? null : rate(raw.adjusted_bp),
    by_status_bp: byStatus,
  };
  if ('grave_contributors' in raw) {
    out.grave_contributors = owners(raw.grave_contributors);
    out.grave_bp = sensitive(out.grave_contributors) ? rate(raw.grave_bp) : null;
  }
  return out;
}

/** A row of the view: masked (dimensions only) unless >= 5 owners and readable stats. */
export function executionRowOut(row: ExecutionRowSnapshot, doc: LabelDoc | null, lang: string): OrgExecutionRowOut {
  const n = row.contributors !== undefined ? row.contributors : row.farms;
  const stats = row.masked || !backed(n) ? null : statsOut(row.stats);
  const dims = { period: row.period, speculation: row.speculation, parcours: row.parcours };
  if (!stats) return { ...dims, parcours_label: null, masked: true, contributors: null, stats: null };
  return { ...dims, parcours_label: row.parcours === null ? null : parcoursLabel(doc, row.parcours, lang), masked: false, contributors: coarse(n), stats };
}
