/**
 * BB-04 (b): channel rules of the purge notice (purge-decouverte.criteria.json 1.3.0, `notice.channels_rule`, `notice.link`, `sms_length`). Pure functions.
 */
import { addDays, dateIn } from '../../common/dates';
import { isEmailAddress } from '../../common/text';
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
 * E-mail (rule of the PO, 2026-12-08, the same as « mot de passe oublie », Q-MDP-18): a valid address without a recent bounce that is VERIFIED, or that
 * belongs to an account created before SIGNUP_CUTOVER_AT while nobody else has proven it. « Nobody else » holds by construction: an address is unique
 * across accounts (index users_email_lower_uq) and a proof by another person takes it away from this account (Q-SEC01-02).
 */
export function emailEligible(u: PurgeNoticeRecipient, cutover: Date | null): boolean {
  if (!isEmailAddress(u.email) || u.bounced) return false;
  if (u.email_verified_at) return true;
  return cutover !== null && u.created_at.getTime() < cutover.getTime();
}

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
