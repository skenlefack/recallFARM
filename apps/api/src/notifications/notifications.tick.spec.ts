/**
 * End to end in one process with a simulated clock (contre-revue P1.3 m-7): tick -> KvService.withLock (memory) ->
 * runOnce -> MessagingService -> a slow SMS provider. Proves that no send starts after the pass deadline, that the
 * pass ends before its lock expires, that two ticks never overlap, and that the next tick sends the rest.
 */
import { DataSource } from 'typeorm';
import { EntitlementsService } from '../billing/entitlements.service';
import { dateIn } from '../common/dates';
import { KvService } from '../common/kv.service';
import { config, reloadConfig } from '../config';
import { OutboundMessage } from '../database/entities';
import { MetricsService } from '../metrics/metrics.service';
import { ParamsService } from '../params/params.service';
import { MessagingService } from './messaging.service';
import { NotificationsScheduler } from './notifications.scheduler';
import { SendOptions, SendResult, SmsProvider } from './providers';

const SEND_MS = 9000;

/** Each send takes 9 s of simulated time; records when it started and how many ran at once. */
class SlowProvider implements SmsProvider {
  readonly name = 'lent';
  readonly storesBody = false;
  readonly attemptMs = 8000;
  readonly starts: number[] = [];
  readonly deadlines: Array<number | undefined> = [];
  active = 0;
  maxActive = 0;
  async send(_to: string, _text: string, opts?: SendOptions): Promise<SendResult> {
    this.starts.push(Date.now());
    this.deadlines.push(opts?.deadline);
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    await Promise.resolve();
    jest.setSystemTime(Date.now() + SEND_MS);
    this.active--;
    return { status: 'envoye', provider_ref: `R${this.starts.length}` };
  }
}

function build(phones: string[]) {
  const today = dateIn(new Date(), config().tz);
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
  const journal: Array<Partial<OutboundMessage>> = [];
  let ids = 0;
  const repo = {
    create: (x: Partial<OutboundMessage>) => ({ ...x }),
    save: async (x: Partial<OutboundMessage>) => {
      if (!x.id) {
        x.id = `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;
        journal.push(x);
      }
      return x;
    },
    delete: async () => undefined,
  };
  const query = async (sql: string, params: unknown[]) => {
    if (sql.includes('FROM reminders r JOIN farms')) return rows;
    if (sql.includes('FROM outbound_messages WHERE reminder_id'))
      return journal.filter((j) => j.reminder_id === params[0] && j.plan_offset === params[1]).map((j) => ({ channel: j.channel }));
    return []; // dont la lecture de preuve du numero (MessagingService, Q-MDP-01) : aucun compte connu, rien n'est filtre
  };
  const ds = { manager: { getRepository: () => repo, query }, query } as unknown as DataSource;
  const provider = new SlowProvider();
  const messaging = new MessagingService(ds, provider, provider, new MetricsService(ds));
  // Daily cap and quota are not under test here.
  jest.spyOn(messaging, 'smsSentToday').mockResolvedValue({ total: 0, high: 0 });
  jest.spyOn(messaging, 'usage').mockResolvedValue(0);
  jest.spyOn(messaging, 'incrementUsage').mockResolvedValue(undefined);
  const params = {
    resolve: async () => ({}),
    // Like the served packs, the plan declares `app`; rule 6.e (ENGINES.md §2, D-14) puts it at the head anyway.
    reminderPlan: () => ({ offsets_days: [0], channels: { '0': ['app', 'sms'] } }),
    template: () => undefined,
    label: (_r: unknown, code: string | null) => code ?? '',
  } as unknown as ParamsService;
  const entitlements = {
    forFarm: async () => ({ features: ['rappels_sms'], quotas: { sms_per_month: 1000 }, source: { account_type: 'user' } }),
  } as unknown as EntitlementsService;
  const kv = new KvService();
  const scheduler = new NotificationsScheduler(ds, kv, params, entitlements, messaging);
  return { scheduler, provider, journal };
}

describe('tick -> withLock -> runOnce -> slow provider (simulated clock)', () => {
  const env = process.env;
  beforeAll(() => {
    process.env = { ...env, REDIS_URL: '', SCHEDULER_ENABLED: 'true' };
    reloadConfig();
  });
  afterAll(() => {
    process.env = env;
    reloadConfig();
  });
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    // A business day at 10:00 in the deployment zone (outside any quiet hours).
    jest.setSystemTime(new Date(`${dateIn(new Date(), config().tz)}T10:00:00Z`));
  });
  afterEach(() => jest.useRealTimers());

  it('no send starts after the deadline, the pass ends before the lock expires, ticks never overlap, the next tick sends the rest', async () => {
    const phones = Array.from({ length: 10 }, (_, i) => `+2376900000${String(i).padStart(2, '0')}`);
    const { scheduler, provider, journal } = build(phones);
    const t0 = Date.now();
    // Two ticks fired together: the second finds the lock held and does nothing.
    await Promise.all([scheduler.tick(), scheduler.tick()]);
    const firstPass = provider.starts.length;
    expect(provider.maxActive).toBe(1);
    // Deadline = start + 55 s - 5 s; a send starts only if attempt (8 s) + margin (2 s) fit before it.
    const deadline = t0 + 50_000;
    expect(provider.deadlines.every((d) => d === deadline)).toBe(true);
    for (const s of provider.starts) expect(s + 8000 + 2000).toBeLessThanOrEqual(deadline);
    expect(firstPass).toBe(5); // starts at 0, 9, 18, 27, 36 s; 45 s is too late
    // The pass (last send end) finished before the 55 s lock expired: no other pass could have started meanwhile.
    expect(provider.starts[firstPass - 1] + SEND_MS - t0).toBeLessThan(55_000);
    // Rule 6.e: one push per reminder, journaled without the SMS provider, never bound by the deadline (MP-EM-01).
    const sms = () => journal.filter((j) => j.channel === 'sms');
    expect(journal.filter((j) => j.channel === 'push').map((j) => j.reminder_id)).toEqual(phones.map((_, i) => `r${i}`));
    expect(sms()).toHaveLength(5);
    expect(journal).toHaveLength(15);
    // Next minute: the lock was released by its owner, the next tick sends the 5 deferred reminders.
    jest.setSystemTime(t0 + 60_000);
    await scheduler.tick();
    expect(provider.starts).toHaveLength(10);
    expect(sms()).toHaveLength(10);
    expect(new Set(sms().map((j) => j.reminder_id)).size).toBe(10);
    // No second push in the next tick: one push per (reminder, offset).
    expect(journal.filter((j) => j.channel === 'push')).toHaveLength(10);
    expect(provider.maxActive).toBe(1);
  });
});
