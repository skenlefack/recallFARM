/**
 * WriteTargetResolver (BB-02): the target a write is aimed at, only within the actor's perimeter; never a farm_id of the query or of a body (revue : a
 * farm_id chosen by the caller borrowed the rights of any farm).
 */
import { DataSource } from 'typeorm';
import { AccessService } from '../../common/access.service';
import { AuthUser } from '../../common/auth';
import { CONDITIONALLY_EXEMPT, WriteTargetResolver } from './write-target';

const U = '11111111-1111-4111-8111-111111111111';
const F = '22222222-2222-4222-8222-222222222222';
const R = '33333333-3333-4333-8333-333333333333';
const O = '44444444-4444-4444-8444-444444444444';
const user: AuthUser = { id: U, phone: '+237690000001', platform_roles: [] };
const farmRow = { id: F, owner_id: U, organisation_id: null, country: 'CM' };

interface Opts {
  farmAccess?: boolean;
  member?: boolean;
  farm?: unknown;
}
function make(answers: Array<[RegExp, unknown[]]>, o: Opts = {}) {
  const query = jest.fn(async (sql: string) => answers.find(([re]) => re.test(sql))?.[1] ?? []);
  const findOne = jest.fn(async () => (o.farm === undefined ? farmRow : o.farm));
  const manager = { query, getRepository: () => ({ findOne }) };
  const access = {
    canAccessFarm: jest.fn(async () => o.farmAccess ?? true),
    membership: jest.fn(async () => (o.member === false ? null : { id: 'm1' })),
  };
  const resolver = new WriteTargetResolver({ manager } as unknown as DataSource, access as unknown as AccessService);
  return { resolver, query, access, findOne };
}
const req = (route: string, over: Partial<{ params: Record<string, unknown>; body: unknown }> = {}) => ({ route, params: {}, body: {}, ...over });
const account: [RegExp, unknown[]] = [/FROM users/, [{ country: 'CM' }]];
const org: [RegExp, unknown[]] = [/FROM organisations WHERE id/, [{ id: O, country: 'CM' }]];

describe('WriteTargetResolver.resolve', () => {
  it('a route with :farmId or /farms/:id names the farm, when the actor can reach it', async () => {
    const { resolver, access } = make([]);
    expect(await resolver.resolve(user, req('/v1/farms/:farmId/animals', { params: { farmId: F } }))).toEqual({ farm: farmRow });
    expect(await resolver.resolve(user, req('/v1/farms/:id', { params: { id: F } }))).toEqual({ farm: farmRow });
    expect(access.canAccessFarm).toHaveBeenCalledWith(user, farmRow, 'read');
  });

  it('a farm outside the actor perimeter, or unknown, is null: nothing is revealed and the service answers', async () => {
    expect(await make([], { farmAccess: false }).resolver.resolve(user, req('/v1/farms/:farmId/animals', { params: { farmId: F } }))).toBeNull();
    expect(await make([], { farm: null }).resolver.resolve(user, req('/v1/farms/:id', { params: { id: F } }))).toBeNull();
  });

  it('a row of a farm (closed table list) leads to its farm; a row with no farm or no row: null', async () => {
    const { resolver, query } = make([[/FROM dogs WHERE id/, [{ farm_id: F }]]]);
    expect(await resolver.resolve(user, req('/v1/dogs/:id', { params: { id: R } }))).toEqual({ farm: farmRow });
    expect(query.mock.calls[0][0]).toBe('SELECT farm_id FROM dogs WHERE id = $1');
    expect(await make([]).resolver.resolve(user, req('/v1/tasks/:id', { params: { id: R } }))).toBeNull();
    expect(await make([[/FROM alert_events/, [{ farm_id: null }]]]).resolver.resolve(user, req('/v1/alerts/:id', { params: { id: R } }))).toBeNull();
  });

  it('a health event names its farm through its subject; an unknown subject type is not looked up', async () => {
    const { resolver, query } = make([[/FROM animals WHERE id/, [{ farm_id: F }]]]);
    expect(await resolver.resolve(user, req('/v1/health-events', { body: { subject_type: 'animal', subject_id: R } }))).toEqual({ farm: farmRow });
    expect(query.mock.calls[0][0]).toContain('FROM animals');
    const other = make([account]);
    expect(await other.resolver.resolve(user, req('/v1/health-events', { body: { subject_type: 'users; DROP TABLE x', subject_id: R } }))).toEqual({ user_id: U, country: 'CM' });
  });

  it('a mating check names the farm of its sire (the table of sire_type, else the dogs then the animals)', async () => {
    const dogs = make([[/FROM dogs WHERE id/, [{ farm_id: F }]]]);
    expect(await dogs.resolver.resolve(user, req('/v1/mating-checks', { body: { sire_id: R } }))).toEqual({ farm: farmRow });
    const animals = make([[/FROM animals WHERE id/, [{ farm_id: F }]]]);
    expect(await animals.resolver.resolve(user, req('/v1/mating-checks', { body: { sire_id: R } }))).toEqual({ farm: farmRow });
    expect(animals.query.mock.calls.map((c) => c[0])).toEqual(['SELECT farm_id FROM dogs WHERE id = $1', 'SELECT farm_id FROM animals WHERE id = $1']);
    const typed = make([[/FROM animals WHERE id/, [{ farm_id: F }]]]);
    await typed.resolver.resolve(user, req('/v1/mating-checks', { body: { sire_id: R, sire_type: 'animal' } }));
    expect(typed.query.mock.calls).toHaveLength(1);
    expect(await make([]).resolver.resolve(user, req('/v1/mating-checks', { body: { sire_id: 'pas-un-uuid' } }))).toBeNull();
    expect(await make([]).resolver.resolve(user, req('/v1/mating-checks', { body: { sire_id: R } }))).toBeNull();
  });

  it('an organisation route, a member and an import designate the organisation, for a MEMBER only', async () => {
    expect(await make([org]).resolver.resolve(user, req('/v1/organisations/:id/members', { params: { id: O } }))).toEqual({ organisation: { id: O, country: 'CM' } });
    expect(await make([org], { member: false }).resolver.resolve(user, req('/v1/organisations/:id/members', { params: { id: O } }))).toBeNull();
    expect(await make([[/FROM memberships WHERE id/, [{ organisation_id: O }]], org]).resolver.resolve(user, req('/v1/members/:id', { params: { id: R } }))).toEqual({ organisation: { id: O, country: 'CM' } });
    expect(await make([]).resolver.resolve(user, req('/v1/members/:id', { params: { id: R } }))).toBeNull();
    expect(await make([[/FROM import_jobs/, [{ organisation_id: O }]], org]).resolver.resolve(user, req('/v1/imports/:id/commit', { params: { id: R } }))).toEqual({ organisation: { id: O, country: 'CM' } });
    expect(await make([[/FROM import_jobs/, [{ organisation_id: null }]], account]).resolver.resolve(user, req('/v1/imports/:id/cancel', { params: { id: R } }))).toEqual({ user_id: U, country: 'CM' });
    expect(await make([]).resolver.resolve(user, req('/v1/imports/:id/cancel', { params: { id: R } }))).toBeNull();
  });

  it('DI-05bis conditional exemption: the replay of a commit of a job ALREADY importe is exempt; it depends on the status READ, never on the body nor on another route', async () => {
    const importe: [RegExp, unknown[]] = [/FROM import_jobs/, [{ organisation_id: O, status: 'importe' }]];
    const valide: [RegExp, unknown[]] = [/FROM import_jobs/, [{ organisation_id: O, status: 'valide' }]];
    const exempt = make([importe, org]);
    expect(await exempt.resolver.resolve(user, req('/v1/imports/:id/commit', { params: { id: R } }))).toBe(CONDITIONALLY_EXEMPT);
    expect(exempt.access.membership).not.toHaveBeenCalled();
    // one read: organisation and status in the same query
    expect(exempt.query.mock.calls.filter(([sql]) => /FROM import_jobs/.test(sql as string))).toHaveLength(1);
    expect(exempt.query.mock.calls[0][0]).toMatch(/SELECT organisation_id, status FROM import_jobs/);
    expect(await make([valide, org]).resolver.resolve(user, req('/v1/imports/:id/commit', { params: { id: R }, body: { status: 'importe' } }))).toEqual({ organisation: { id: O, country: 'CM' } });
    expect(await make([importe, org]).resolver.resolve(user, req('/v1/imports/:id/cancel', { params: { id: R } }))).toEqual({ organisation: { id: O, country: 'CM' } });
  });

  it('POST /imports and POST /farms with an organisation_id of the body target that organisation (members only); without one, the account', async () => {
    expect(await make([org]).resolver.resolve(user, req('/v1/imports', { body: { organisation_id: O } }))).toEqual({ organisation: { id: O, country: 'CM' } });
    expect(await make([org], { member: false }).resolver.resolve(user, req('/v1/imports', { body: { organisation_id: O } }))).toBeNull();
    expect(await make([org]).resolver.resolve(user, req('/v1/farms', { body: { organisation_id: O } }))).toEqual({ organisation: { id: O, country: 'CM' } });
    expect(await make([account]).resolver.resolve(user, req('/v1/farms', { body: { name: 'F' } }))).toEqual({ user_id: U, country: 'CM' });
    expect(await make([account]).resolver.resolve(user, req('/v1/imports', { body: {} }))).toEqual({ user_id: U, country: 'CM' });
  });

  it('a farm_id in a body is NEVER read (it would borrow the rights of any farm): the write falls to the account', async () => {
    const { resolver, findOne } = make([account]);
    for (const route of ['/v1/farms', '/v1/imports', '/v1/analytics/events']) {
      expect(await resolver.resolve(user, req(route, { body: { farm_id: F } }))).toEqual({ user_id: U, country: 'CM' });
    }
    expect(findOne).not.toHaveBeenCalled();
  });

  it('an unknown or country-less account: null; a malformed id is never looked up', async () => {
    expect(await make([]).resolver.resolve(user, req('/v1/farms'))).toBeNull();
    expect(await make([[/FROM users/, [{ country: null }]]]).resolver.resolve(user, req('/v1/farms'))).toBeNull();
    expect(await make([account]).resolver.resolve(user, req('/v1/organisations/:id', { params: { id: 'pas-un-uuid' } }))).toEqual({ user_id: U, country: 'CM' });
    expect(await make([account]).resolver.resolve(user, req('/v1/farms', { body: 'texte' }))).toEqual({ user_id: U, country: 'CM' });
  });
});
