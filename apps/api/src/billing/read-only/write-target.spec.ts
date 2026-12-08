/** WriteTargetResolver (BB-02): the target a write is aimed at, from the route, a row of a farm, the body or the account; never built from the request. */
import { DataSource } from 'typeorm';
import { WriteTargetResolver } from './write-target';

const U = '11111111-1111-4111-8111-111111111111';
const F = '22222222-2222-4222-8222-222222222222';
const R = '33333333-3333-4333-8333-333333333333';
const O = '44444444-4444-4444-8444-444444444444';
const farmRow = { id: F, owner_id: U, organisation_id: null, country: 'CM' };

function make(answers: Array<[RegExp, unknown[]]>) {
  const query = jest.fn(async (sql: string) => answers.find(([re]) => re.test(sql))?.[1] ?? []);
  const resolver = new WriteTargetResolver({ manager: { query } } as unknown as DataSource);
  return { resolver, query };
}
const req = (route: string, over: Partial<{ params: Record<string, unknown>; body: unknown; query: Record<string, unknown> }> = {}) => ({ route, params: {}, body: {}, query: {}, ...over });
const farmQ: [RegExp, unknown[]] = [/FROM farms WHERE id/, [farmRow]];

describe('WriteTargetResolver.resolve', () => {
  it('a route with :farmId or /farms/:id names the farm', async () => {
    const { resolver } = make([farmQ]);
    expect(await resolver.resolve(U, req('/v1/farms/:farmId/animals', { params: { farmId: F } }))).toEqual({ farm: farmRow });
    expect(await resolver.resolve(U, req('/v1/farms/:id', { params: { id: F } }))).toEqual({ farm: farmRow });
  });

  it('a row of a farm (closed table list) leads to its farm; a row with no farm or no row: null', async () => {
    const { resolver, query } = make([[/FROM dogs WHERE id/, [{ farm_id: F }]], farmQ]);
    expect(await resolver.resolve(U, req('/v1/dogs/:id', { params: { id: R } }))).toEqual({ farm: farmRow });
    expect(query.mock.calls[0][0]).toBe('SELECT farm_id FROM dogs WHERE id = $1');
    expect(await make([]).resolver.resolve(U, req('/v1/tasks/:id', { params: { id: R } }))).toBeNull();
    expect(await make([[/FROM alert_events/, [{ farm_id: null }]]]).resolver.resolve(U, req('/v1/alerts/:id', { params: { id: R } }))).toBeNull();
  });

  it('a health event names its farm through its subject; an unknown subject type is not looked up', async () => {
    const { resolver, query } = make([[/FROM animals WHERE id/, [{ farm_id: F }]], farmQ]);
    expect(await resolver.resolve(U, req('/v1/health-events', { body: { subject_type: 'animal', subject_id: R } }))).toEqual({ farm: farmRow });
    expect(query.mock.calls[0][0]).toContain('FROM animals');
    const other = make([[/FROM users/, [{ country: 'CM' }]]]);
    expect(await other.resolver.resolve(U, req('/v1/health-events', { body: { subject_type: 'users; DROP TABLE x', subject_id: R } }))).toEqual({ user_id: U, country: 'CM' });
  });

  it('an organisation route, a member and an import designate the organisation; an import with none, the account', async () => {
    const org = [/FROM organisations WHERE id/, [{ id: O, country: 'CM' }]] as [RegExp, unknown[]];
    expect(await make([org]).resolver.resolve(U, req('/v1/organisations/:id/members', { params: { id: O } }))).toEqual({ organisation: { id: O, country: 'CM' } });
    expect(await make([[/FROM memberships WHERE id/, [{ organisation_id: O }]], org]).resolver.resolve(U, req('/v1/members/:id', { params: { id: R } }))).toEqual({ organisation: { id: O, country: 'CM' } });
    expect(await make([]).resolver.resolve(U, req('/v1/members/:id', { params: { id: R } }))).toBeNull();
    expect(await make([[/FROM import_jobs/, [{ organisation_id: O }]], org]).resolver.resolve(U, req('/v1/imports/:id/commit', { params: { id: R } }))).toEqual({ organisation: { id: O, country: 'CM' } });
    expect(await make([[/FROM import_jobs/, [{ organisation_id: null }]], [/FROM users/, [{ country: 'CM' }]]]).resolver.resolve(U, req('/v1/imports/:id/cancel', { params: { id: R } }))).toEqual({ user_id: U, country: 'CM' });
  });

  it('farm_id of the body or of the query; otherwise the account; an unknown or country-less account: null', async () => {
    const { resolver } = make([farmQ, [/FROM users/, [{ country: 'CM' }]]]);
    expect(await resolver.resolve(U, req('/v1/mating-checks', { body: { farm_id: F } }))).toEqual({ farm: farmRow });
    expect(await resolver.resolve(U, req('/v1/imports', { query: { farm_id: F } }))).toEqual({ farm: farmRow });
    expect(await resolver.resolve(U, req('/v1/farms', { body: 'texte' }))).toEqual({ user_id: U, country: 'CM' });
    expect(await make([]).resolver.resolve(U, req('/v1/farms'))).toBeNull();
    expect(await make([[/FROM users/, [{ country: null }]]]).resolver.resolve(U, req('/v1/farms'))).toBeNull();
    expect(await make([]).resolver.resolve(U, req('/v1/organisations/:id', { params: { id: 'pas-un-uuid' } }))).toBeNull();
  });
});
