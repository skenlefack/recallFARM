import { reloadConfig } from '../config';
import { KvService } from '../common/kv.service';
import { ReminderRecomputeScheduler } from './reminder-recompute.scheduler';
import { RemindersService } from './reminders.service';

describe('ReminderRecomputeScheduler (recalcul en attente par sujet, R1)', () => {
  const kvOf = (held: boolean) => ({ withLock: jest.fn(async (_k: string, _ttl: number, fn: () => Promise<unknown>) => (held ? undefined : fn())) }) as unknown as KvService & { withLock: jest.Mock };
  const remindersOf = (impl: () => Promise<number>) => ({ retryPendingRecomputes: jest.fn(impl) }) as unknown as RemindersService & { retryPendingRecomputes: jest.Mock };
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
    reloadConfig();
  });

  it('does nothing when the scheduler is disabled', async () => {
    process.env.SCHEDULER_ENABLED = 'false';
    reloadConfig();
    const kv = kvOf(false);
    const r = remindersOf(async () => 1);
    expect(await new ReminderRecomputeScheduler(kv, r).tick()).toBeNull();
    expect(kv.withLock).not.toHaveBeenCalled();
  });

  it('runs the retry under the lock scheduler:reminder-recompute-pending and returns the number settled', async () => {
    process.env.SCHEDULER_ENABLED = 'true';
    reloadConfig();
    const kv = kvOf(false);
    const r = remindersOf(async () => 3);
    expect(await new ReminderRecomputeScheduler(kv, r).tick()).toBe(3);
    expect(kv.withLock).toHaveBeenCalledWith('scheduler:reminder-recompute-pending', expect.any(Number), expect.any(Function));
  });

  it('another instance holds the lock: nothing run, null; an error is logged and swallowed', async () => {
    process.env.SCHEDULER_ENABLED = 'true';
    reloadConfig();
    const r = remindersOf(async () => 1);
    expect(await new ReminderRecomputeScheduler(kvOf(true), r).tick()).toBeNull();
    expect(r.retryPendingRecomputes).not.toHaveBeenCalled();
    expect(await new ReminderRecomputeScheduler(kvOf(false), remindersOf(async () => { throw new Error('db down'); })).tick()).toBeNull();
  });
});
