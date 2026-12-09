/**
 * BB-04 (b): channel rules of the purge notice (purge-decouverte.criteria.json 1.4.0, `notice.channels_rule`, `notice.link`, `sms_length`). Pure functions.
 */
import { addDays, dateIn } from '../../common/dates';
import { EMAIL_ADDRESS, isEmailAddress } from '../../common/text';
import { formatLastDay } from '../notices/account-notices.rules';

export const PURGE_NOTICE_SMS = 'purge_notice_sms';
export const PURGE_NOTICE_EMAIL = 'purge_notice_email';

/** What the channel rules read of an account. */
export interface PurgeNoticeRecipient {
  phone_verified_at: Date | null;
  email: string | null;
  email_verified_at: Date | null;
  created_at: Date;
  /** contact.recent_bounce of rappels-email.spec.json. */
  bounced: boolean;
}

/** SMS only to a PROVEN number (Q-MDP-01). */
export function smsEligible(u: Pick<PurgeNoticeRecipient, 'phone_verified_at'>): boolean {
  return u.phone_verified_at !== null;
}

/**
 * E-mail (rule of the PO, 2026-12-08, the same as « mot de passe oublie », Q-MDP-18; purge-decouverte 1.4.0, Q-V3-16): a valid address without a recent
 * bounce that is VERIFIED, or that belongs to an account created before SIGNUP_CUTOVER_AT whose NUMBER IS PROVEN (an unverified address alone proves
 * nobody). « Nobody else holds it » holds by construction: an address is unique across accounts (index users_email_lower_uq) and a proof by another
 * person takes it away from this account (Q-SEC01-02). Such an unverified address receives the e-mail but never dates the notice (recomputeNoticeSentAt).
 */
export function emailEligible(u: PurgeNoticeRecipient, cutover: Date | null): boolean {
  if (!isEmailAddress(u.email) || u.bounced) return false;
  if (u.email_verified_at) return true;
  return cutover !== null && u.created_at.getTime() < cutover.getTime() && u.phone_verified_at !== null;
}

/**
 * The SAME rules in SQL, to SELECT only the items that still have something to send (MAJ-4: a bounded pass must never fill its slots with items whose
 * channels are ineligible, or they would be taken again at every pass and the others never). [u]: alias of `users`; [cutover], [now], [days]: SQL
 * parameters (timestamptz or NULL, timestamptz, integer). `isEmailAddress` is mirrored exactly (length, shape, no empty local part, no hyphen at a
 * label edge); the recent bounce is contact.recent_bounce. Checked against the TypeScript rules by test/purge-notice-send.e2e-spec.ts.
 */
export const SMS_ELIGIBLE_SQL = (u: string): string => `${u}.phone_verified_at IS NOT NULL`;
export const EMAIL_ELIGIBLE_SQL = (u: string, cutover: string, now: string, days: string): string =>
  `(${u}.email IS NOT NULL AND char_length(${u}.email) <= 254 AND ${u}.email ~ '${EMAIL_ADDRESS.source}'
    AND split_part(${u}.email, '@', 1) !~ '(^[.]|[.][.]|[.]$)' AND split_part(${u}.email, '@', 2) !~ '(^-|-[.]|[.]-|-$)'
    AND (${u}.email_verified_at IS NOT NULL OR (${cutover}::timestamptz IS NOT NULL AND ${u}.created_at < ${cutover}::timestamptz AND ${u}.phone_verified_at IS NOT NULL))
    AND NOT EXISTS (SELECT 1 FROM outbound_messages b WHERE b.recipient_user_id = ${u}.id AND b.channel = 'email' AND b.status = 'rebondi'
                      AND b.queued_at > GREATEST(${now}::timestamptz - make_interval(days => ${days}), COALESCE(${u}.email_verified_at, '-infinity'::timestamptz))))`;

/** GSM 03.38 basic alphabet and its extension (counted twice). */
const GSM7 = new Set(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà".split(''),
);
const GSM7_EXT = new Set(['^', '{', '}', '\\', '[', '~', ']', '|', '€']);

/** Segments of an SMS: GSM-7 (160, then 153 per segment; extension characters count twice), else UCS-2 (70, then 67). */
export function smsSegments(text: string): number {
  const chars = [...text];
  if (chars.every((c) => GSM7.has(c) || GSM7_EXT.has(c))) {
    const len = chars.reduce((n, c) => n + (GSM7_EXT.has(c) ? 2 : 1), 0);
    return len <= 160 ? 1 : Math.ceil(len / 153);
  }
  return chars.length <= 70 ? 1 : Math.ceil(chars.length / 67);
}

/** `{{date}}` of the notice: the local day of [now] + [daysBefore] (notice.days_before) in [tz], JJ/MM/AAAA (Q-V3-09). */
export function noticeDate(now: Date, daysBefore: number, tz: string): string {
  return formatLastDay(addDays(dateIn(now, tz), daysBefore));
}

/** Page of the site where an account signs in (apps/web route `/connexion`). */
export const LOGIN_PAGE = '/connexion';

/** `{{link}}` (notice.link): the fixed login page, without token nor identifier (a recycled number gets no data, C08); null without a public base. */
export function loginLink(base: string | null): string | null {
  return base ? `${base}${LOGIN_PAGE}` : null;
}
