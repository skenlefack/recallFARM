/** Q-PAY-28 (BE-A02-11): the notifications of the administrators, on a fake database. The real tables and rights are in test/payment-a02.e2e-spec.ts. */
import { AdminNotificationsController } from './admin-notifications.controller';
import { AdminNotificationsService, NOTIFICATION_RETENTION_DAYS } from './admin-notifications.service';

const user = (roles: string[], id = 'u1') => ({ id, platform_roles: roles }) as never;
const at = new Date('2026-12-05T10:00:00Z');

function setup(rows: unknown[] = []) {
  const calls: Array<[string, unknown[]]> = [];
  const ds = { query: jest.fn(async (sql: string, p: unknown[]) => (calls.push([sql, p]), /count\(\*\)/.test(sql) ? [{ n: 3 }] : rows)) };
  const metrics = { paymentAdminChanges: { inc: jest.fn() } };
  const svc = new AdminNotificationsService(ds as never, metrics as never);
  return { svc, ds, calls, metrics };
}

describe('AdminNotificationsService', () => {
  it('notify: ONE statement for every other active platform_admin or ops, the author excluded, in the caller\'s transaction', async () => {
    const t = setup([{ id: 'n1' }, { id: 'n2' }]);
    const m = { query: jest.fn(async () => [{ id: 'n1' }, { id: 'n2' }]) };
    const n = await t.svc.notify(m as never, user(['platform_admin'], 'author'), { action: 'activation', entity: 'payment_aggregator', entityId: 'a1', aggregatorCode: 'nok', version: 2, reason: 'mise en service' });
    expect(n).toBe(2);
    const [sql, params] = m.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toMatch(/INSERT INTO admin_notifications[\s\S]*FROM users u[\s\S]*u\.deleted_at IS NULL AND u\.account_status NOT IN \('suspendu', 'cloture'\)[\s\S]*platform_roles && ARRAY\['platform_admin', 'ops'\][\s\S]*u\.id <> \$6/);
    expect(params).toEqual(['activation', 'payment_aggregator', 'a1', 'nok', 2, 'author', 'mise en service']);
    expect(t.ds.query).not.toHaveBeenCalled();
  });

  it('changed: the counter by action only (no author, no code)', () => {
    const t = setup();
    t.svc.changed('suspension');
    expect(t.metrics.paymentAdminChanges.inc).toHaveBeenCalledWith({ action: 'suspension' });
    expect(() => new AdminNotificationsService({} as never).changed('reprise')).not.toThrow();
  });

  it('list: platform roles only; the caller\'s own rows; the view maps the columns; hasMore from limit + 1; the unread count', async () => {
    const row = { id: 'n1', action: 'arret_global', entity: 'payment_routing', aggregator_code: null, version: null, actor_id: 'a', actor_name: 'Awa', reason: 'incident', created_at: at, read_at: null };
    const t = setup([row, { ...row, id: 'n2', read_at: at }]);
    await expect(t.svc.list(user([]), { limit: 1, offset: 0, unreadOnly: false })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const r = await t.svc.list(user(['ops']), { limit: 1, offset: 0, unreadOnly: true });
    expect(r.hasMore).toBe(true);
    expect(r.unread_count).toBe(3);
    expect(r.data).toEqual([{ id: 'n1', action: 'arret_global', entity: 'payment_routing', aggregator: null, version: null, actor_id: 'a', actor_name: 'Awa', reason: 'incident', created_at: at.toISOString(), read_at: null }]);
    expect(t.calls[0][1]).toEqual(['u1', true, 2, 0]);
    const second = await t.svc.list(user(['ops']), { limit: 5, offset: 0, unreadOnly: false });
    expect(second.data[1].read_at).toBe(at.toISOString());
    expect(second.hasMore).toBe(false);
  });

  it('markRead: ids or all, never both nor none; only the caller\'s rows are touched', async () => {
    const t = setup();
    await expect(t.svc.markRead(user([]), { all: true })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    for (const bad of [{}, { ids: ['x'], all: true as const }]) await expect(t.svc.markRead(user(['ops']), bad)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(await t.svc.markRead(user(['ops']), { all: true })).toEqual({ unread_count: 3 });
    await t.svc.markRead(user(['ops']), { ids: ['n1'] });
    const updates = t.calls.filter(([s]) => /UPDATE admin_notifications/.test(s));
    expect(updates).toHaveLength(2);
    for (const [sql] of updates) expect(sql).toMatch(/recipient_id = \$1/);
    expect(updates[1][1]).toEqual(['u1', ['n1']]);
  });

  it('purge: older than 90 days, read or not', async () => {
    const t = setup([{ id: 'a' }, { id: 'b' }]);
    expect(await t.svc.purge()).toBe(2);
    expect(t.calls[0][0]).toMatch(/DELETE FROM admin_notifications WHERE created_at < now\(\) - make_interval/);
    expect(t.calls[0][1]).toEqual([NOTIFICATION_RETENTION_DAYS]);
    expect(NOTIFICATION_RETENTION_DAYS).toBe(90);
  });
});

describe('AdminNotificationsController', () => {
  it('list: default 20, the opaque cursor follows hasMore; read delegates', async () => {
    const svc = { list: jest.fn(async () => ({ data: [], unread_count: 0, hasMore: true })), markRead: jest.fn(async () => ({ unread_count: 0 })) };
    const c = new AdminNotificationsController(svc as never);
    const r = await c.list(user(['ops']), {});
    expect(svc.list).toHaveBeenCalledWith(expect.anything(), { limit: 20, offset: 0, unreadOnly: false });
    expect(typeof r.next_cursor).toBe('string');
    const next = await c.list(user(['ops']), { limit: 5, cursor: r.next_cursor!, unread_only: true });
    expect(svc.list).toHaveBeenLastCalledWith(expect.anything(), { limit: 5, offset: 20, unreadOnly: true });
    expect(next.next_cursor).not.toBe(r.next_cursor);
    await expect(c.read(user(['ops']), { all: true })).resolves.toEqual({ unread_count: 0 });
    svc.list.mockResolvedValueOnce({ data: [], unread_count: 0, hasMore: false });
    expect((await c.list(user(['ops']), {})).next_cursor).toBeNull();
  });
});
