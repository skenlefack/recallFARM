import { addDays } from '../../common/dates';

/** The quarter `YYYY-Qn` of a business date. Only quarters are published: one fixed granularity, so two periods never overlap (SEC-PARC-31). */
export function quarterOf(date: string): string {
  const m = Number(date.slice(5, 7));
  return `${date.slice(0, 4)}-Q${Math.floor((m - 1) / 3) + 1}`;
}

export function quarterBounds(period: string): { start: string; end: string } {
  const y = Number(period.slice(0, 4));
  const q = Number(period.slice(6, 7));
  const start = `${period.slice(0, 4)}-${String((q - 1) * 3 + 1).padStart(2, '0')}-01`;
  const lastMonth = q * 3;
  const nextY = lastMonth === 12 ? y + 1 : y;
  const nextM = lastMonth === 12 ? 1 : lastMonth + 1;
  const end = addDays(`${nextY}-${String(nextM).padStart(2, '0')}-01`, -1);
  return { start, end };
}

/** The `count` quarters ending at the quarter of `today`, oldest first. */
export function lastQuarters(today: string, count: number): string[] {
  let y = Number(today.slice(0, 4));
  let q = Number(quarterOf(today).slice(6, 7));
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.unshift(`${y}-Q${q}`);
    q--;
    if (q === 0) {
      q = 4;
      y--;
    }
  }
  return out;
}

/** The date one year before (the "12 derniers mois" of Q-PARC-02 are (date - 12 months, date]); 29 February falls on 28 February. */
export function yearBefore(date: string): string {
  const y = Number(date.slice(0, 4)) - 1;
  const md = date.slice(5);
  return `${y}-${md === '02-29' ? '02-28' : md}`;
}

/** Days after the end of a quarter during which late syncs and late realisations still enter it (decision of the orchestrator, data quality). */
export const FREEZE_GRACE_DAYS = 30;

/** A quarter may be frozen once its end is more than FREEZE_GRACE_DAYS old. */
export const freezeEligible = (period: string, today: string): boolean => addDays(quarterBounds(period).end, FREEZE_GRACE_DAYS) < today;
