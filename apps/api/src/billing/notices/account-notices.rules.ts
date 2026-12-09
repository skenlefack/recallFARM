/**
 * BB-04 (a): WHEN an account notice is due (contract x-account-notices, fragment inscription-essai 0.5.0). Pure functions: the service reads the rows,
 * these decide. No country and no duration here: the offsets come from the pack (`trial.notices_days_before_end`), the time zone from the country pack.
 */
import { addDays, dateIn, timeIn } from '../../common/dates';
import { EntitlementState } from '../../params/engine/entitlements';
import { localDate } from '../entitlements.service';

/** Local time from which a pass may send the notice of the day (x-account-notices.trial_notice.when: « a partir de 08:00 locales »). */
export const NOTICE_LOCAL_START = '08:00';

/** Template codes of the account notices (global.core packs, channel email). */
export const TRIAL_NOTICE = 'trial_notice';
export const READ_ONLY_NOTICE = 'read_only_notice';
export type AccountNoticeTemplate = typeof TRIAL_NOTICE | typeof READ_ONLY_NOTICE;

/**
 * Offsets d of `notices_days_before_end` due NOW for a trial ending at [expires_at]: the local day of [now] (time zone [tz]) is `last_day - d` and the
 * local time is 08:00 or later. A day already past is never caught up (a trial started after that day does not receive the missed notice).
 * `last_day` is the last day of use, as in the trial view (local date of expires_at - 1 ms).
 */
export function dueTrialOffsets(input: { expires_at: Date; tz: string; offsets: readonly number[]; now: Date }): number[] {
  if (timeIn(input.now, input.tz) < NOTICE_LOCAL_START) return [];
  const today = dateIn(input.now, input.tz);
  const lastDay = localDate(input.expires_at.getTime() - 1, input.tz);
  return [...new Set(input.offsets)].filter((d) => addDays(lastDay, -d) === today);
}

/**
 * `{{last_day}}` of the notice: JJ/MM/AAAA (contract: « au format du pays, JJ/MM/AAAA pour CM »). The country packs carry no date format yet
 * (docs/plan/questions.md Q-V3-09): every country gets JJ/MM/AAAA until they do. A value that is not YYYY-MM-DD is returned unchanged.
 */
export function formatLastDay(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : isoDate;
}

/**
 * Start of the read-only period the notice is about (x-account-notices.read_only_notice.when): set only when the account IS read-only after a trial or a
 * subscription (`essai_termine`, `abonnement_termine`) with a known start; null otherwise (no notice: never a right, or an unknown start).
 */
export function readOnlyNoticeSince(state: Pick<EntitlementState, 'read_only' | 'read_only_reason' | 'read_only_since'>): Date | null {
  if (!state.read_only || !state.read_only_since) return null;
  if (state.read_only_reason !== 'essai_termine' && state.read_only_reason !== 'abonnement_termine') return null;
  return new Date(state.read_only_since);
}
