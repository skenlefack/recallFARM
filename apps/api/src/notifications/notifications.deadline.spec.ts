/**
 * NotificationsScheduler.runOnce bound by its lock (revue P1.3 B1 (2), (3)): no SMS is started once the deadline
 * is near; the remaining reminders are neither journaled nor marked sent, and wait for the next pass. The
 * deadline and one throttled-connector set per pass reach every send.
 */
import { DataSource } from 'typeorm';
import { EntitlementsService } from '../billing/entitlements.service';
import { dateIn } from '../common/dates';
import { KvService } from '../common/kv.service';
import { config } from '../config';
import { ParamsService } from '../params/params.service';
import { MessagingService } from './messaging.service';
import { NotificationsScheduler } from './notifications.scheduler';

function setup(canStart: boolean[]) {
  const now = new Date();
  const today = dateIn(now, config().tz);
  const rows = ['+237690000001', '+237690000002', '+237690000003'].map((phone, i) => ({
    id: `r${i}`,
    farm_id: `f${i}`,
    due_date: today,
    status: 'a_venir',
    priority: 'normale',
    disease: 'newcastle',
    subject_ref: `Lot ${i}`,
    short_code: `${1000 + i}`,
    owner_id: `u${i}`,
    organisation_id: null,
    phone,
    locale: 'fr',
    country: 'CM',
    speculations: ['volaille'],
  }));
  const updates: unknown[][] = [];
  const ds = {
    query: jest.fn(async (sql: string, params: unknown[]) => {
      if (sql.includes('FROM reminders r JOIN farms')) return rows;
      if (sql.startsWith('UPDATE reminders')) updates.push(params);
      return [];
    }),
  } as unknown as DataSource;
  const params = {
    resolve: jest.fn(async () => ({})),
    reminderPlan: () => ({ offsets_days: [0], channels: { '0': ['sms'] } }),
    template: () => undefined,
    label: (_r: unknown, code: string | null) => code ?? '',
  } as unknown as ParamsService;
  const entitlements = {
    forFarm: async () => ({ features: ['rappels_sms'], quotas: { sms_per_month: 100 }, source: { account_type: 'user' } }),
  } as unknown as EntitlementsService;
  const answers = [...canStart];
  const messaging = {
    canStart: jest.fn(() => answers.shift() ?? false),
    send: jest.fn(async () => ({ status: 'envoye', provider_ref: 'ref' })),
    smsSentToday: async () => ({ total: 0, high: 0 }),
    usage: async () => 0,
    incrementUsage: jest.fn(async () => undefined),
    record: jest.fn(async () => ({})),
  };
  const scheduler = new NotificationsScheduler(ds, {} as KvService, params, entitlements, messaging as unknown as MessagingService);
  return { scheduler, messaging, updates, now };
}

describe('NotificationsScheduler.runOnce: deadline of the pass', () => {
  it('stops starting SMS when the deadline is near: the rest is not journaled nor marked, it waits for the next pass', async () => {
    const { scheduler, messaging, updates, now } = setup([true, false, true]);
    const deadline = Date.now() + 50_000;
    const report = await scheduler.runOnce(now, deadline);
    expect(report).toMatchObject({ considered: 3, sent: 1, deferred: 2, capped: 0 });
    expect(messaging.send).toHaveBeenCalledTimes(1);
    // Once one group is deferred, the following ones are too (in order), without asking again.
    expect(messaging.canStart).toHaveBeenCalledTimes(2);
    expect(messaging.canStart).toHaveBeenCalledWith('sms', deadline);
    expect(messaging.record).not.toHaveBeenCalled();
    expect(updates).toEqual([['r0']]);
  });

  it('passes the deadline and one throttled set shared by every send of the pass', async () => {
    const { scheduler, messaging, now } = setup([true, true, true]);
    const deadline = Date.now() + 50_000;
    const report = await scheduler.runOnce(now, deadline);
    expect(report.deferred).toBeUndefined();
    expect(messaging.send).toHaveBeenCalledTimes(3);
    const opts = messaging.send.mock.calls.map((c) => (c as unknown[])[1] as { deadline: number; throttled: Set<string> });
    expect(opts.every((o) => o.deadline === deadline)).toBe(true);
    expect(new Set(opts.map((o) => o.throttled)).size).toBe(1);
    expect(opts[0].throttled).toBeInstanceOf(Set);
  });

  it('defaults the deadline to the lock TTL minus a margin (50 s from the start of the pass)', async () => {
    const { scheduler, messaging, now } = setup([true, true, true]);
    const before = Date.now();
    await scheduler.runOnce(now);
    const deadline = (messaging.canStart.mock.calls[0] as unknown[])[1] as number;
    expect(deadline).toBeGreaterThanOrEqual(before + 50_000);
    expect(deadline).toBeLessThanOrEqual(Date.now() + 50_000);
  });
});
