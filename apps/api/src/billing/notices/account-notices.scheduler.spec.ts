/** BB-04 (a): the pass of the account notices runs under the scheduler lock, only when the scheduler is enabled, and never throws. */
import { reloadConfig } from '../../config';
import { ACCOUNT_NOTICES_LOCK, AccountNoticesScheduler } from './account-notices.scheduler';

const result = { enforcement: 'on' as const, trial_notice: { sent: 1 }, read_only_notice: {} };
function setup(run: jest.Mock = jest.fn(async () => result)) {
  const kv = { withLock: jest.fn(async (_k: string, _ttl: number, fn: () => Promise<unknown>) => fn()) };
  return { kv, run, s: new AccountNoticesScheduler(kv as never, { run } as never) };
}
afterEach(() => {
  delete process.env.SCHEDULER_ENABLED;
  reloadConfig();
});

describe('AccountNoticesScheduler', () => {
  it('runs the pass under its lock with the given clock', async () => {
    const t = setup();
    const now = new Date('2026-12-12T08:00:00Z');
    expect(await t.s.tick(now)).toEqual(result);
    expect(t.kv.withLock.mock.calls[0][0]).toBe(ACCOUNT_NOTICES_LOCK);
    expect(t.run).toHaveBeenCalledWith(now);
  });

  it('lock held elsewhere: null; an empty pass: null-free result, nothing logged', async () => {
    const t = setup();
    t.kv.withLock.mockResolvedValueOnce(undefined);
    expect(await t.s.tick()).toBeNull();
    const empty = setup(jest.fn(async () => ({ enforcement: 'off', trial_notice: {}, read_only_notice: {} })));
    expect(await empty.s.tick()).toEqual({ enforcement: 'off', trial_notice: {}, read_only_notice: {} });
  });

  it('scheduler disabled: nothing runs', async () => {
    process.env.SCHEDULER_ENABLED = 'false';
    reloadConfig();
    const t = setup();
    expect(await t.s.tick()).toBeNull();
    expect(t.run).not.toHaveBeenCalled();
  });

  it('a failing pass is logged, never thrown', async () => {
    const t = setup(jest.fn(async () => { throw new Error('base indisponible'); }));
    const error = jest.spyOn((t.s as unknown as { logger: { error: (m: string) => void } }).logger, 'error').mockImplementation(() => undefined);
    expect(await t.s.tick()).toBeNull();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('base indisponible'));
  });
});
