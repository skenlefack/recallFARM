/** BB-04 (a), contract x-account-notices (fragment inscription-essai 0.5.0): WHEN a trial notice or the read-only notice is due. Pure rules, 100 % of branches. */
import { dueTrialOffsets, formatLastDay, readOnlyNoticeSince } from './account-notices.rules';

const TZ = 'Africa/Douala'; // UTC+1, no daylight saving
// A 5-day trial whose last day is 2026-12-14 (ends at local midnight = 2026-12-14T23:00Z).
const EXPIRES = new Date('2026-12-14T23:00:00Z');
const at = (iso: string) => new Date(iso);

describe('dueTrialOffsets (x-account-notices.trial_notice.when)', () => {
  it('J-2: the local day last_day - 2, from 08:00 local time, not before', () => {
    expect(dueTrialOffsets({ expires_at: EXPIRES, tz: TZ, offsets: [2, 0], now: at('2026-12-12T06:59:00Z') })).toEqual([]); // 07:59 local
    expect(dueTrialOffsets({ expires_at: EXPIRES, tz: TZ, offsets: [2, 0], now: at('2026-12-12T07:00:00Z') })).toEqual([2]); // 08:00 local
    expect(dueTrialOffsets({ expires_at: EXPIRES, tz: TZ, offsets: [2, 0], now: at('2026-12-12T22:59:00Z') })).toEqual([2]); // 23:59 local, same day
  });

  it('J0: the last day itself, in the time zone of the country (not the UTC day)', () => {
    expect(dueTrialOffsets({ expires_at: EXPIRES, tz: TZ, offsets: [2, 0], now: at('2026-12-14T07:30:00Z') })).toEqual([0]);
    // 2026-12-14T23:30Z is already 2026-12-15 in Douala: the trial is over, nothing is due
    expect(dueTrialOffsets({ expires_at: EXPIRES, tz: TZ, offsets: [2, 0], now: at('2026-12-14T23:30:00Z') })).toEqual([]);
  });

  it('never a catch-up of a past day, nothing on other days, offsets deduplicated', () => {
    expect(dueTrialOffsets({ expires_at: EXPIRES, tz: TZ, offsets: [2, 0], now: at('2026-12-13T09:00:00Z') })).toEqual([]); // J-1: no offset 1
    expect(dueTrialOffsets({ expires_at: EXPIRES, tz: TZ, offsets: [2, 2], now: at('2026-12-12T09:00:00Z') })).toEqual([2]);
    expect(dueTrialOffsets({ expires_at: EXPIRES, tz: TZ, offsets: [], now: at('2026-12-12T09:00:00Z') })).toEqual([]);
  });
});

describe('formatLastDay ({{last_day}}, JJ/MM/AAAA)', () => {
  it('YYYY-MM-DD becomes DD/MM/YYYY; anything else is returned as is', () => {
    expect(formatLastDay('2026-12-14')).toBe('14/12/2026');
    expect(formatLastDay('14/12/2026')).toBe('14/12/2026');
  });
});

describe('readOnlyNoticeSince (x-account-notices.read_only_notice.when)', () => {
  const state = (over: Record<string, unknown>) => ({ read_only: true, read_only_reason: 'essai_termine', read_only_since: '2026-12-14T23:00:00.000Z', ...over }) as never;
  it('read-only after a trial or a subscription, with a known start: that start', () => {
    expect(readOnlyNoticeSince(state({}))?.toISOString()).toBe('2026-12-14T23:00:00.000Z');
    expect(readOnlyNoticeSince(state({ read_only_reason: 'abonnement_termine' }))?.toISOString()).toBe('2026-12-14T23:00:00.000Z');
  });
  it('not read-only, no right at all (aucun_droit), or an unknown start: no notice', () => {
    expect(readOnlyNoticeSince(state({ read_only: false }))).toBeNull();
    expect(readOnlyNoticeSince(state({ read_only_reason: 'aucun_droit' }))).toBeNull();
    expect(readOnlyNoticeSince(state({ read_only_since: null }))).toBeNull();
  });
});
