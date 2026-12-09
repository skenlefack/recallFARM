/** BB-04 (c): PurgeNoticeSeenService. The SQL runs in test/purge-notice-seen.e2e-spec.ts; here the limit, the account of the token and the recompute. */
import { DataSource } from 'typeorm';
import { PURGE_NOTICE_SEEN_LIMIT, PurgeNoticeSeenService } from './purge-notice-seen.service';

function setup(updated: unknown, count = 1) {
  const query = jest.fn(async (sql: string, _params?: unknown[]): Promise<unknown> => (/UPDATE account_purge_items i SET notice_app_at/.test(sql) ? updated : /count\(\*\)/.test(sql) ? [{ n: '1' }] : []));
  const manager = { query };
  const ds = { manager, transaction: async (fn: (m: unknown) => Promise<unknown>) => fn(manager) } as unknown as DataSource;
  const kv = { hit: jest.fn(async () => ({ count, ttlMs: 1500 })) };
  return { query, kv, svc: new PurgeNoticeSeenService(ds, kv as never) };
}

describe('PurgeNoticeSeenService.seen', () => {
  it('the UPDATE is bound to the account of the token and the run; when it sets the timestamp, notice_sent_at of that item is recomputed', async () => {
    const t = setup([[{ id: 'i1' }], 1]);
    expect(await t.svc.seen('u-jeton', 'r1')).toBe(true);
    expect(t.query.mock.calls[0][1]?.slice(0, 2)).toEqual(['r1', 'u-jeton']);
    expect(t.query.mock.calls.some(([sql]) => /SET notice_sent_at/.test(sql as string))).toBe(true);
    expect(t.kv.hit).toHaveBeenCalledWith('purge-notice-seen:u-jeton', 3_600_000);
  });

  it('nothing updated (unknown, foreign, closed, already acknowledged): false, no recompute', async () => {
    const t = setup([[], 0]);
    expect(await t.svc.seen('u1', 'r1')).toBe(false);
    expect(t.query).toHaveBeenCalledTimes(1);
  });

  it('over the limit of the account: RATE_LIMITED with retry_after_s, nothing written', async () => {
    const t = setup([[{ id: 'i1' }], 1], PURGE_NOTICE_SEEN_LIMIT + 1);
    await expect(t.svc.seen('u1', 'r1')).rejects.toMatchObject({ code: 'RATE_LIMITED', extra: { details: { retry_after_s: 2 } } });
    expect(t.query).not.toHaveBeenCalled();
  });
});
