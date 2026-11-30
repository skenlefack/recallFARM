import { lastValueFrom, of } from 'rxjs';
import { AuditService, SupportAccessInterceptor } from './audit.service';

const owner = { id: 'u-owner', platform_roles: [] as string[] };
const farm = { id: 'f1', owner_id: 'u-owner', organisation_id: 'o1' };

function service(roleRows: Array<{ role: string }> = []) {
  const query = jest.fn(async (sql: string, _params?: unknown[]) => (sql.startsWith('SELECT role') ? roleRows : []));
  const ds = { manager: { query }, query } as never;
  return { svc: new AuditService(ds), query };
}

describe('AuditService', () => {
  it('record: the system has no actor and the role "systeme"; the diff is stored as JSON', async () => {
    const { svc, query } = service();
    await svc.record({ entity: 'users', entity_id: 'x', action: 'delete', actor: null, diff: { a: 1 } });
    expect(query.mock.calls[0][1]).toEqual(['users', 'x', 'delete', null, 'systeme', null, '{"a":1}']);
  });

  it('record: without a role, the platform roles, else "utilisateur"', async () => {
    const { svc, query } = service();
    await svc.record({ entity: 'e', action: 'access', actor: { id: 'u', platform_roles: ['support', 'x'] } });
    await svc.record({ entity: 'e', action: 'access', actor: { id: 'u', platform_roles: [] } });
    expect(query.mock.calls[0][1]?.[4]).toBe('support,x');
    expect(query.mock.calls[1][1]?.[4]).toBe('utilisateur');
    expect(query.mock.calls[1][1]?.[6]).toBeNull();
  });

  it('roleOnFarm: owner = eleveur; member = its role; stranger = platform roles or utilisateur', async () => {
    expect(await service().svc.roleOnFarm(owner, farm)).toBe('eleveur');
    expect(await service([{ role: 'agent' }]).svc.roleOnFarm({ id: 'a', platform_roles: [] }, farm)).toBe('agent');
    expect(await service().svc.roleOnFarm({ id: 'a', platform_roles: ['support'] }, farm)).toBe('support');
    expect(await service().svc.roleOnFarm({ id: 'a', platform_roles: [] }, { ...farm, organisation_id: null })).toBe('utilisateur');
  });

  it('recordWrite: nothing for the owner; on_behalf_of_farm_id for anyone else', async () => {
    const { svc, query } = service([{ role: 'agent' }]);
    await svc.recordWrite(owner, farm, 'dogs', 'd1', false);
    expect(query).not.toHaveBeenCalled();
    await svc.recordWrite({ id: 'a', platform_roles: [] }, farm, 'dogs', 'd1', true);
    const insert = query.mock.calls.find((c) => String(c[0]).startsWith('INSERT'));
    expect(insert?.[1]).toEqual(['dogs', 'd1', 'update', 'a', 'agent', 'f1', null]);
  });
});

describe('SupportAccessInterceptor', () => {
  const setHeader = jest.fn();
  const ctx = (req: Record<string, unknown>) => ({ getType: () => 'http', switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({ setHeader }) }) }) as never;
  const next = { handle: () => of({ ok: true }) };
  const id = '11111111-1111-4111-8111-111111111111';

  it('traces a GET of support once, with the route template and the id, before returning the body', async () => {
    const record = jest.fn(async (_e: unknown) => undefined);
    const interceptor = new SupportAccessInterceptor({ record } as never);
    const body = await lastValueFrom(
      interceptor.intercept(ctx({ method: 'GET', user: { id: 's', platform_roles: ['support'] }, route: { path: '/v1/farms/:id' }, path: '/v1/farms/x', params: { id } }), next),
    );
    expect(body).toEqual({ ok: true });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0]).toMatchObject({ entity: 'farms/:id', entity_id: id, action: 'access', actor_role: 'support' });
  });

  it('keeps the identifiers of the query and the names only of the others; the request id is sent back', async () => {
    const record = jest.fn(async (_e: unknown) => undefined);
    const interceptor = new SupportAccessInterceptor({ record } as never);
    await lastValueFrom(
      interceptor.intercept(
        ctx({ method: 'GET', user: { id: 's', platform_roles: ['support'] }, path: '/v1/farms', query: { farm_id: id, q: 'Awa Secrete', status: 'ouverte', period: '30d', phone: '+237690000000' }, headers: { 'x-request-id': 'abcd1234-req' } }),
        next,
      ),
    );
    const diff = (record.mock.calls[0][0] as { diff: { query: Record<string, string>; request_id: string } }).diff;
    expect(diff.query).toEqual({ farm_id: id, q: '[omis]', status: 'ouverte', period: '30d', phone: '[omis]' });
    expect(diff.request_id).toBe('abcd1234-req');
    expect(setHeader).toHaveBeenCalledWith('x-request-id', 'abcd1234-req');
  });

  it('writes the line before the handler runs and runs no handler when the write fails (also for @Res() routes)', async () => {
    const order: string[] = [];
    const rec = jest.fn(async () => {
      order.push('audit');
    });
    const handler = { handle: () => { order.push('handler'); return of(1); } };
    await lastValueFrom(new SupportAccessInterceptor({ record: rec } as never).intercept(ctx({ method: 'GET', user: { id: 's', platform_roles: ['support'] }, path: '/v1/x' }), handler));
    expect(order).toEqual(['audit', 'handler']);
    const failing = jest.fn(async () => { throw new Error('db'); });
    const h2 = jest.fn(() => of(1));
    await expect(lastValueFrom(new SupportAccessInterceptor({ record: failing } as never).intercept(ctx({ method: 'GET', user: { id: 's', platform_roles: ['support'] }, path: '/v1/x' }), { handle: h2 }))).rejects.toThrow('db');
    expect(h2).not.toHaveBeenCalled();
  });

  it.each([
    ['another role', { method: 'GET', user: { id: 'u', platform_roles: [] } }],
    ['a write', { method: 'POST', user: { id: 's', platform_roles: ['support'] } }],
    ['no user', { method: 'GET' }],
  ])('does not trace %s', async (_name, req) => {
    const record = jest.fn(async () => undefined);
    await lastValueFrom(new SupportAccessInterceptor({ record } as never).intercept(ctx({ path: '/v1/x', ...req }), next));
    expect(record).not.toHaveBeenCalled();
  });

  it('ignores non-http contexts', async () => {
    const record = jest.fn();
    const out = await lastValueFrom(new SupportAccessInterceptor({ record } as never).intercept({ getType: () => 'rpc' } as never, next));
    expect(out).toEqual({ ok: true });
    expect(record).not.toHaveBeenCalled();
  });
});
