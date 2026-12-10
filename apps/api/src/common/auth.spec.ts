/** hasPlatformRole: platform_admin never inherits an expert role (C-01, SEC-PARC-07, MP-PARC-05 M-3). */
import { AuthUser, hasPlatformRole, NEVER_INHERITED } from './auth';

const u = (roles: string[]): AuthUser => ({ id: 'u', phone: '+237690000000', platform_roles: roles });

describe('hasPlatformRole', () => {
  it('platform_admin still covers every non expert role and stands for itself', () => {
    expect(hasPlatformRole(u(['platform_admin']))).toBe(true);
    expect(hasPlatformRole(u(['platform_admin']), 'ops', 'support')).toBe(true);
    expect(hasPlatformRole(u(['platform_admin']), 'param_author', 'referent_sanitaire')).toBe(true); // param_author is inherited
  });

  it.each(NEVER_INHERITED)('platform_admin never stands for %s alone', (role) => {
    expect(hasPlatformRole(u(['platform_admin']), role)).toBe(false);
    expect(hasPlatformRole(u(['platform_admin', role]), role)).toBe(true);
    expect(hasPlatformRole(u([role]), role)).toBe(true);
  });

  it('other accounts: only the roles they hold', () => {
    expect(hasPlatformRole(u(['ops']), 'ops')).toBe(true);
    expect(hasPlatformRole(u(['ops']), 'support')).toBe(false);
    expect(hasPlatformRole(u(['ops']))).toBe(false);
    expect(hasPlatformRole(undefined, 'ops')).toBe(false);
  });
});
