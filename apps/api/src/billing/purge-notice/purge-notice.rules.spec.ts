/** BB-04 (b), purge-decouverte.criteria.json 1.4.0 notice.channels_rule and sms_length: which channels a purge notice takes. 100 % of branches. */
import { emailEligible, loginLink, noticeDate, smsEligible, smsSegments } from './purge-notice.rules';

const CUTOVER = new Date('2026-12-15T08:00:00Z');
const base = { phone_verified_at: null, email: 'eleveur@exemple.cm', email_verified_at: null, created_at: new Date('2026-06-01T00:00:00Z'), bounced: false };

describe('smsEligible: SMS only to a PROVEN number (Q-MDP-01)', () => {
  it('proven -> yes; never proven -> no', () => {
    expect(smsEligible({ ...base, phone_verified_at: new Date() })).toBe(true);
    expect(smsEligible(base)).toBe(false);
  });
});

describe('emailEligible: the address rule of the PO (Q-D14-02, same as « mot de passe oublie », Q-MDP-18)', () => {
  it('a verified address: yes', () => {
    expect(emailEligible({ ...base, email_verified_at: new Date() }, null)).toBe(true);
  });
  it('purge 1.4.0: an unverified address of an account created before SIGNUP_CUTOVER_AT whose NUMBER IS PROVEN: yes; number not proven: no', () => {
    expect(emailEligible({ ...base, phone_verified_at: new Date() }, CUTOVER)).toBe(true);
    expect(emailEligible(base, CUTOVER)).toBe(false);
  });
  it('unverified and: no cutover, or created after it: no (even with a proven number)', () => {
    expect(emailEligible({ ...base, phone_verified_at: new Date() }, null)).toBe(false);
    expect(emailEligible({ ...base, phone_verified_at: new Date(), created_at: new Date('2026-12-16T00:00:00Z') }, CUTOVER)).toBe(false);
  });
  it('invalid or absent address, or a recent bounce: no, even when verified', () => {
    const v = { ...base, email_verified_at: new Date() };
    expect(emailEligible({ ...v, email: 'pas une adresse' }, CUTOVER)).toBe(false);
    expect(emailEligible({ ...v, email: null }, CUTOVER)).toBe(false);
    expect(emailEligible({ ...v, bounced: true }, CUTOVER)).toBe(false);
  });
});

describe('smsSegments (sms_length m4: one GSM-7 segment)', () => {
  it('GSM-7 up to 160 characters: 1; longer: segments of 153', () => {
    expect(smsSegments('a'.repeat(160))).toBe(1);
    expect(smsSegments('a'.repeat(161))).toBe(2);
    expect(smsSegments('€'.repeat(80))).toBe(1); // extension characters count twice: 160
    expect(smsSegments('€'.repeat(81))).toBe(2);
    expect(smsSegments('RecallFarm: votre compte gratuit sera supprime le 14/01/2027. Pour garder vos donnees (essai gratuit) ou les exporter: https://app.recallfarm.cm/connexion')).toBe(1);
  });
  it('a character outside GSM-7 (accent not in the alphabet): UCS-2, 70 then 67', () => {
    expect(smsSegments('supprimé')).toBe(1); // é is GSM-7
    expect(smsSegments('donnée ê'.padEnd(70, 'x'))).toBe(1);
    expect(smsSegments('ê'.padEnd(71, 'x'))).toBe(2);
  });
});

describe('noticeDate and loginLink', () => {
  it('the local day now + days_before, as JJ/MM/AAAA', () => {
    expect(noticeDate(new Date('2026-12-15T23:30:00Z'), 30, 'Africa/Douala')).toBe('15/01/2027'); // already 16/12 in Douala
  });
  it('the fixed login page of the site, without token; none without a public base', () => {
    expect(loginLink('https://app.recallfarm.cm')).toBe('https://app.recallfarm.cm/connexion');
    expect(loginLink(null)).toBeNull();
  });
});
