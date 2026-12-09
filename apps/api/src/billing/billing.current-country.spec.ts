/** BB-08 (fragment 0.5.0, CurrentSubscriptionV2View.country): the country of the PAYER account in GET /v1/subscriptions/current. */
import { BillingService } from './billing.service';

const ent = { status: 'gratuit', plan: 'gratuit', expires_at: null, grace_until: null, source: { account_type: 'none', account_id: null } };

function svc(rows: Record<string, Array<{ country: string | null }>>) {
  const queries: Array<[string, unknown[]]> = [];
  const ds = {
    query: jest.fn(async (sql: string, params: unknown[]) => {
      queries.push([sql, params]);
      if (/FROM memberships/.test(sql)) return [];
      const table = /FROM organisations/.test(sql) ? 'organisations' : 'users';
      return rows[`${table}:${params[0]}`] ?? [];
    }),
    getRepository: () => ({ findOne: jest.fn(async () => null) }),
  };
  const entitlements = { forUser: jest.fn(async () => ent), forOrganisation: jest.fn(async () => ent), sign: jest.fn(async () => 'jeton') };
  const access = { assertOrgMember: jest.fn(async () => undefined) };
  return { queries, s: new BillingService(ds as never, {} as never, entitlements as never, access as never, { name: 'x', initiate: jest.fn() }) };
}
const caller = { id: 'u1', platform_roles: [] } as never;
const platform = { id: 'admin', platform_roles: ['platform_admin'] } as never;

describe('BillingService.current: country of the payer (BB-08)', () => {
  it('a user account: users.country', async () => {
    const t = svc({ 'users:u1': [{ country: 'SN' }] });
    expect(await t.s.current(caller)).toMatchObject({ account_type: 'user', account_id: 'u1', country: 'SN' });
  });

  it('an organisation: organisations.country (read from organisations, not users)', async () => {
    const t = svc({ 'organisations:o1': [{ country: 'CI' }], 'users:u1': [{ country: 'CM' }] });
    expect(await t.s.current(caller, 'organisation', 'o1')).toMatchObject({ account_type: 'organisation', country: 'CI' });
    expect(t.queries.some(([sql, p]) => /FROM organisations/.test(sql) && p[0] === 'o1')).toBe(true);
  });

  it('an unknown account (a platform account asking for any id): no country, never an error', async () => {
    const t = svc({});
    const r = await t.s.current(platform, 'user', 'inconnu');
    expect(r).not.toHaveProperty('country');
    expect(r).toMatchObject({ account_type: 'user', account_id: 'inconnu' });
  });
});
