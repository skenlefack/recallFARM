/**
 * NotificationsScheduler.runOnce bound by its lock (revue P1.3 B1 (2), (3), contre-revue m-1 to m-4): no SMS is
 * started once the deadline is near; the remaining reminders are neither journaled nor marked sent, and wait for
 * the next pass. One SMS per group: its other reminders share its outcome. Unknown outcomes count in the quota.
 */
import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { EntitlementsService } from '../billing/entitlements.service';
import { dateIn, zoneStartUtc } from '../common/dates';
import { KvService } from '../common/kv.service';
import { config } from '../config';
import { ParamsService } from '../params/params.service';
import { MessagingService } from './messaging.service';
import { NotificationsScheduler } from './notifications.scheduler';

interface Options {
  canStart?: boolean[];
  phones?: string[];
  sends?: Array<Record<string, unknown>>;
  now?: Date;
  quiet?: { start: string; end: string };
}

function setup(o: Options = {}) {
  const now = o.now ?? new Date();
  const today = dateIn(now, config().tz);
  const phones = o.phones ?? ['+237690000001', '+237690000002', '+237690000003'];
  const rows = phones.map((phone, i) => ({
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
    // E-21: the owner consented to SMS reminders (without it the scheduler sends the app notification only).
    sms_consent: true,
    whatsapp_consent: false,
  }));
  const updates: unknown[][] = [];
  /** Journal rows already written, per reminder: simulates outbound_messages for the "already sent" check. */
  const journal = new Map<string, string[]>();
  const ds = {
    query: jest.fn(async (sql: string, params: unknown[]) => {
      if (sql.includes('FROM reminders r JOIN farms')) return rows;
      if (sql.startsWith('UPDATE reminders')) updates.push(params);
      if (sql.includes('FROM outbound_messages WHERE reminder_id')) return (journal.get(params[0] as string) ?? []).map((channel) => ({ channel }));
      return [];
    }),
  } as unknown as DataSource;
  const params = {
    resolve: jest.fn(async () => ({})),
    // Like the served packs, the plan declares `app`; rule 6.e (ENGINES.md §2, D-14) puts it at the head anyway.
    reminderPlan: () => ({ offsets_days: [0], channels: { '0': ['app', 'sms'] }, ...(o.quiet ? { quiet_hours: o.quiet } : {}) }),
    template: () => undefined,
    label: (_r: unknown, code: string | null) => code ?? '',
  } as unknown as ParamsService;
  const entitlements = {
    forFarm: async () => ({ features: ['rappels_sms'], quotas: { sms_per_month: 100 }, source: { account_type: 'user' } }),
  } as unknown as EntitlementsService;
  const answers = o.canStart ? [...o.canStart] : undefined;
  const sends = [...(o.sends ?? [])];
  const messaging = {
    canStart: jest.fn(() => (answers ? (answers.shift() ?? false) : true)),
    send: jest.fn(async (input: { reminder_id: string; channel: string }) => {
      // `sends` lists the SMS provider outcomes; a push (rule 6.e, one per reminder) is always delivered in the app.
      const res = (input.channel === 'push' ? undefined : sends.shift()) ?? { status: 'envoye', provider_ref: 'ref', provider: 'prov' };
      if (res.status !== 'reporte') journal.set(input.reminder_id, [...(journal.get(input.reminder_id) ?? []), input.channel]);
      return res;
    }),
    smsSentToday: async () => ({ total: 0, high: 0 }),
    usage: async () => 0,
    incrementUsage: jest.fn(async () => undefined),
    record: jest.fn(async (input: { reminder_id: string; channel: string }) => {
      journal.set(input.reminder_id, [...(journal.get(input.reminder_id) ?? []), input.channel]);
      return {};
    }),
    countDeferred: jest.fn(),
  };
  const scheduler = new NotificationsScheduler(ds, {} as KvService, params, entitlements, messaging as unknown as MessagingService);
  /** Calls of `messaging.send` on one channel (the SMS assertions stay exact; pushes are counted apart). */
  const sent = (channel: string) =>
    messaging.send.mock.calls.filter((c) => ((c as unknown[])[0] as { channel: string }).channel === channel) as unknown as Array<
      [{ reminder_id: string; channel: string }, { deadline: number; throttled: Set<string> }]
    >;
  return { scheduler, messaging, updates, now, today, sent };
}

/** A local time of the deployment zone on the current business day. */
function localTime(hhmmss: string): Date {
  const tz = config().tz;
  const [h, m, s] = hhmmss.split(':').map(Number);
  return new Date(zoneStartUtc(dateIn(new Date(), tz), tz).getTime() + ((h * 60 + m) * 60 + s) * 1000);
}

describe('NotificationsScheduler.runOnce: deadline of the pass', () => {
  let error: jest.SpyInstance;
  beforeEach(() => {
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => error.mockRestore());

  it('stops starting SMS when the deadline is near: the rest is not journaled nor marked, it waits for the next pass', async () => {
    const { scheduler, messaging, updates, now, sent } = setup({ canStart: [true, false, true], now: localTime('10:00:00') });
    const deadline = Date.now() + 50_000;
    const report = await scheduler.runOnce(now, deadline);
    expect(report).toMatchObject({ considered: 3, sent: 1, deferred: 2, capped: 0 });
    expect(sent('sms')).toHaveLength(1);
    // Rule 6.e (MP-EM-01): one push per reminder, before the SMS phase, never deferred by the SMS guard.
    expect(sent('push').map((c) => c[0].reminder_id)).toEqual(['r0', 'r1', 'r2']);
    // Once one group is deferred, the following ones are too (in order), without asking again.
    expect(messaging.canStart).toHaveBeenCalledTimes(2);
    expect(messaging.canStart).toHaveBeenCalledWith('sms', deadline);
    expect(messaging.record).not.toHaveBeenCalled();
    expect(updates).toEqual([['r0']]);
    expect(messaging.countDeferred).toHaveBeenCalledWith('rappels', 'next_pass', 2);
    expect(messaging.countDeferred).toHaveBeenCalledWith('rappels', 'lost', 0);
  });

  it('passes the deadline and one throttled set shared by every send of the pass', async () => {
    const { scheduler, messaging, now, sent } = setup();
    const deadline = Date.now() + 50_000;
    const report = await scheduler.runOnce(now, deadline);
    expect(report.deferred).toBeUndefined();
    expect(sent('sms')).toHaveLength(3);
    const opts = sent('sms').map((c) => c[1]);
    expect(opts.every((o) => o.deadline === deadline)).toBe(true);
    expect(new Set(opts.map((o) => o.throttled)).size).toBe(1);
    expect(opts[0].throttled).toBeInstanceOf(Set);
    expect(messaging.countDeferred).not.toHaveBeenCalled();
  });

  it('defaults the deadline to the lock TTL minus a margin (50 s from the start of the pass)', async () => {
    const { scheduler, messaging, now } = setup();
    const before = Date.now();
    await scheduler.runOnce(now);
    const deadline = (messaging.canStart.mock.calls[0] as unknown[])[1] as number;
    expect(deadline).toBeGreaterThanOrEqual(before + 50_000);
    expect(deadline).toBeLessThanOrEqual(Date.now() + 50_000);
  });

  it('a send stopped by the provider guard ("reporte") leaves the reminder for the next pass, which sends it (m-1)', async () => {
    const { scheduler, messaging, updates, now, sent } = setup({ phones: ['+237690000001'], sends: [{ status: 'reporte' }], now: localTime('10:00:00') });
    const first = await scheduler.runOnce(now, Date.now() + 50_000);
    expect(first).toMatchObject({ sent: 0, deferred: 1 });
    expect(updates).toEqual([]);
    expect(messaging.incrementUsage).not.toHaveBeenCalled();
    const second = await scheduler.runOnce(now, Date.now() + 50_000);
    expect(second).toMatchObject({ sent: 1 });
    expect(second.deferred).toBeUndefined();
    expect(sent('sms')).toHaveLength(2);
    expect(updates).toEqual([['r0']]);
  });

  it.each([
    ['inconnu', { status: 'inconnu', error_code: 'http_409:X', provider: 'prov', retryable: false }, true],
    ['timeout', { status: 'echoue', error_code: 'timeout', provider: 'prov', retryable: true }, false],
    ['definitive failure (retryable false)', { status: 'echoue', error_code: 'http_400:INVALID_PHONE_NUMBER', provider: 'prov', retryable: false }, false],
  ])('grouped SMS %s: the other reminders get the same journal status, no second SMS next pass (m-2, MB-2); quota (m-3)', async (_n, outcome, counted) => {
    const same = '+237690000009';
    const { scheduler, messaging, now, sent } = setup({ phones: [same, same], sends: [outcome] });
    await scheduler.runOnce(now, Date.now() + 50_000);
    expect(sent('sms')).toHaveLength(1);
    expect(messaging.record).toHaveBeenCalledTimes(1);
    const [input, status, extra] = messaging.record.mock.calls[0] as unknown as [{ reminder_id: string }, string, Record<string, unknown>];
    expect(input.reminder_id).toBe('r1');
    expect(status).toBe(outcome.status);
    expect(extra).toMatchObject({ sent_at: null, provider_ref: 'grouped', error_code: outcome.error_code, provider: 'prov' });
    // An unknown outcome may have been billed: it counts in the monthly quota.
    expect(messaging.incrementUsage).toHaveBeenCalledTimes(counted ? 1 : 0);
    // Next pass: both reminders are journaled, nothing leaves again.
    await scheduler.runOnce(now, Date.now() + 50_000);
    expect(sent('sms')).toHaveLength(1);
  });

  it.each([
    ['temporary failure (retryable true)', { status: 'echoue', error_code: 'http_429', provider: 'prov', retryable: true }],
    ['failure without retryable information', { status: 'echoue', error_code: 'http_503', provider: 'http' }],
  ])('grouped SMS %s: reminders 2..n stay without journal row and leave in the next pass (MB-2)', async (_n, outcome) => {
    const same = '+237690000009';
    const { scheduler, messaging, now, sent } = setup({ phones: [same, same], sends: [outcome] });
    await scheduler.runOnce(now, Date.now() + 50_000);
    expect(sent('sms')).toHaveLength(1);
    expect(messaging.record).not.toHaveBeenCalled();
    expect(messaging.incrementUsage).not.toHaveBeenCalled();
    // Next pass: the first reminder is journaled (failed), the second leaves alone.
    await scheduler.runOnce(now, Date.now() + 50_000);
    expect(sent('sms')).toHaveLength(2);
    expect(sent('sms')[1][0].reminder_id).toBe('r1');
  });

  it('a sent grouped SMS journals the others as sent, with its reference', async () => {
    const same = '+237690000009';
    const { scheduler, messaging, now, sent } = setup({ phones: [same, same], sends: [{ status: 'envoye', provider_ref: 'R-1', provider: 'prov' }] });
    await scheduler.runOnce(now, Date.now() + 50_000);
    const [, status, extra] = messaging.record.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>];
    expect(status).toBe('envoye');
    expect(extra.sent_at).toBeInstanceOf(Date);
    expect(extra.provider_ref).toBe('R-1');
    expect(messaging.incrementUsage).toHaveBeenCalledTimes(1);
    // One SMS for the group; the push stays one per reminder (rule 6.e).
    expect(sent('sms')).toHaveLength(1);
    expect(sent('push').map((c) => c[0].reminder_id)).toEqual(['r0', 'r1']);
  });

  it('deferred reminders that cannot leave the same day (midnight) are counted lost and logged as an error (m-4)', async () => {
    const { scheduler, messaging, now, sent } = setup({ canStart: [false], now: localTime('23:59:30') });
    const report = await scheduler.runOnce(now, Date.now() + 50_000);
    expect(report.deferred).toBe(3);
    expect(sent('sms')).toHaveLength(0);
    expect(messaging.countDeferred).toHaveBeenCalledWith('rappels', 'lost', 3);
    expect(messaging.countDeferred).toHaveBeenCalledWith('rappels', 'next_pass', 0);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('changement de jour'));
  });

  it('deferred reminders whose next pass falls in quiet hours are counted lost (m-4)', async () => {
    const { scheduler, messaging, now, sent } = setup({ canStart: [false], now: localTime('12:00:30'), quiet: { start: '12:01', end: '13:00' } });
    await scheduler.runOnce(now, Date.now() + 50_000);
    expect(sent('sms')).toHaveLength(0);
    expect(messaging.countDeferred).toHaveBeenCalledWith('rappels', 'lost', 3);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('heures calmes'));
  });
});
