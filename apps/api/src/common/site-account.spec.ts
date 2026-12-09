import { isSiteAccount, SITE_ACCOUNT_SQL } from './site-account';

/**
 * ADR-022 (+ amendement SEC-05, auth-mot-de-passe 0.4.0 x-account-origin.site_account) : compte du site = account_origin = 'site' ET numero non prouve.
 * L'etat de l'adresse n'entre plus dans le predicat (4 combinaisons origine x preuve du numero, adresse prouvee ou non).
 */
describe('isSiteAccount', () => {
  const at = new Date('2026-12-01T00:00:00Z');
  it.each([
    ['site', null, true],
    ['site', at, false],
    ['hors_site', null, false],
    ['hors_site', at, false],
  ] as const)('origine %s, numero prouve le %p -> %p (adresse prouvee ou non)', (account_origin, phone_verified_at, expected) => {
    for (const email_verified_at of [null, at]) {
      const row = { account_origin, phone_verified_at, email_verified_at };
      expect(isSiteAccount(row)).toBe(expected);
    }
  });

  it('compte importe qui prouve son adresse par un reset : toujours hors du site (regression du predicat 0.2.0)', () => {
    const imported = { account_origin: 'hors_site', phone_verified_at: null, email_verified_at: at };
    expect(isSiteAccount(imported)).toBe(false);
  });

  it('aucun compte : faux', () => {
    expect(isSiteAccount(null)).toBe(false);
    expect(isSiteAccount(undefined)).toBe(false);
  });

  it('SQL : la meme regle, sans email_verified_at', () => {
    expect(SITE_ACCOUNT_SQL('u')).toBe(`(u.account_origin = 'site' AND u.phone_verified_at IS NULL)`);
    expect(SITE_ACCOUNT_SQL()).toBe(`(users.account_origin = 'site' AND users.phone_verified_at IS NULL)`);
    expect(SITE_ACCOUNT_SQL('u')).not.toMatch(/email_verified_at/);
  });
});
