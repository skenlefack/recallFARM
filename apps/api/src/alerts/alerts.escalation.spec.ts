/**
 * Escalation of critical alerts bound by its lock (contre-revue P1.3 M-B): deadline and throttled set of the pass
 * reach every SMS, no SMS starts after the deadline, each step is saved "en_cours" before its notification and "done"
 * right after it, and a step found "en_cours" sends only the channels that have no journal row (never lost, never doubled).
 */
import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AccessService } from '../common/access.service';
import { KvService } from '../common/kv.service';
import { AlertEvent } from '../database/entities';
import { MessagingService } from '../notifications/messaging.service';
import { ParamsService } from '../params/params.service';
import { AlertsService } from './alerts.service';

type Step = AlertEvent['escalation'][number];

function alert(id: string, steps: Array<Partial<Step>>): AlertEvent {
  const past = new Date(Date.now() - 60_000).toISOString();
  return {
    id,
    farm_id: `farm-${id}`,
    status: 'ouverte',
    severity: 'critique',
    title: 'Temperature',
    rule_code: 'temp',
    reason: 'trop haute',
    escalation: [{ level: 1, target: 'proprietaire', at: past, done: true }, ...steps.map((s) => ({ level: 2, target: 'astreinte', at: past, done: false, ...s }))],
  } as unknown as AlertEvent;
}

interface Row {
  id: string;
  channel: string;
  status: string;
  queued_at: Date;
}

function setup(alerts: AlertEvent[], o: { canStart?: boolean[]; smsStatus?: string[]; journal?: Record<string, Array<Partial<Row> & { channel: string }>>; oncall?: { phone: string } | null } = {}) {
  const events: string[] = [];
  /** Journal rows per "alert|level": simulates outbound_messages. */
  let seq = 0;
  const journal = new Map<string, Row[]>(
    Object.entries(o.journal ?? {}).map(([k, rows]) => [k, rows.map((r) => ({ id: `row-${++seq}`, status: 'envoye', queued_at: new Date(), ...r }))]),
  );
  const repos: Record<string, unknown> = {
    AlertEvent: {
      find: async () => alerts,
      save: async (a: AlertEvent) => {
        events.push(`save:${a.id}:${a.escalation.map((s) => `${s.level}${s.done ? 'D' : s.state === 'en_cours' ? 'C' : '-'}`).join('')}`);
        return a;
      },
    },
    Farm: { findOne: async ({ where }: { where: { id: string } }) => ({ id: where.id, owner_id: 'owner', organisation_id: null }) },
    FarmSettings: { findOne: async () => ({ oncall_default: o.oncall === undefined ? { phone: '+237690000005' } : o.oncall }) },
    User: { findOne: async () => ({ id: 'owner', phone: '+237690000004' }) },
  };
  const manager = {
    getRepository: (e: { name: string }) => repos[e.name],
    query: async (_sql: string, params: unknown[]) => journal.get(`${params[0]}|${params[1]}`) ?? [],
  };
  const ds = { manager, subscribers: [] } as unknown as DataSource;
  const canStart = o.canStart ? [...o.canStart] : undefined;
  const smsStatus = [...(o.smsStatus ?? [])];
  const messaging = {
    canStart: jest.fn(() => (canStart ? (canStart.shift() ?? false) : true)),
    send: jest.fn(async (input: { channel: string; alert_event_id: string; plan_offset: number; phone?: string; user_id?: string | null }, opts?: unknown) => {
      const status = input.channel === 'sms' ? (smsStatus.shift() ?? 'envoye') : 'envoye';
      events.push(`send:${input.alert_event_id}:${input.plan_offset}:${input.channel}:${status}`);
      if (status !== 'reporte') {
        const key = `${input.alert_event_id}|${input.plan_offset}`;
        journal.set(key, [...(journal.get(key) ?? []), { id: `row-${++seq}`, channel: input.channel, status, queued_at: new Date() }]);
      }
      return { status, opts };
    }),
    // Like MessagingService.resend: claimed only when the row is older than RESEND_AFTER_MS (35 s), else null.
    resend: jest.fn(async (id: string, input: { channel: string; alert_event_id: string; plan_offset: number }, opts?: unknown) => {
      const row = [...journal.values()].flat().find((r) => r.id === id);
      if (!row || Date.now() - row.queued_at.getTime() <= 35_000) {
        events.push(`resend-refused:${id}`);
        return null;
      }
      events.push(`resend:${id}:${input.channel}`);
      return { id, status: 'envoye', opts };
    }),
    countDeferred: jest.fn(),
  };
  const svc = new AlertsService(ds, {} as AccessService, {} as ParamsService, messaging as unknown as MessagingService, {} as KvService);
  return { svc, messaging, events };
}

describe('AlertsService.escalate: bounded and idempotent', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('saves the step "en_cours" before the notification and "done" right after it, with the pass deadline and throttled set', async () => {
    const { svc, messaging, events } = setup([alert('a1', [{}])]);
    const deadline = Date.now() + 50_000;
    expect(await svc.escalate(new Date(), deadline)).toBe(1);
    expect(events).toEqual(['save:a1:1D2C', 'send:a1:2:push:envoye', 'send:a1:2:sms:envoye', 'save:a1:1D2D']);
    const smsCall = messaging.send.mock.calls.find((c) => (c[0] as { channel: string }).channel === 'sms') as unknown[];
    expect(smsCall[1]).toEqual({ deadline, throttled: expect.any(Set) });
    expect(messaging.canStart).toHaveBeenCalledWith('sms', deadline);
  });

  it('starts no SMS once the deadline is near: the steps stay as they are for the next pass (counted, logged)', async () => {
    const { svc, messaging, events } = setup([alert('a1', [{}]), alert('a2', [{}])], { canStart: [true, false] });
    expect(await svc.escalate(new Date(), Date.now() + 50_000)).toBe(1);
    expect(events.filter((e) => e.startsWith('send:a2'))).toEqual([]);
    expect(events.filter((e) => e.startsWith('save:a2'))).toEqual([]);
    expect(messaging.countDeferred).toHaveBeenCalledWith('escalade', 'next_pass', 1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('1 etape(s) reportee(s)'));
  });

  it('once a step is deferred, the following alerts are deferred too without asking again', async () => {
    const { svc, messaging } = setup([alert('a1', [{}]), alert('a2', [{}]), alert('a3', [{}])], { canStart: [false] });
    expect(await svc.escalate(new Date(), Date.now() + 50_000)).toBe(0);
    expect(messaging.canStart).toHaveBeenCalledTimes(1);
    expect(messaging.countDeferred).toHaveBeenCalledWith('escalade', 'next_pass', 3);
  });

  it('an SMS stopped by the provider guard leaves the step "en_cours"; the next pass sends only the SMS, never the push again', async () => {
    const alerts = [alert('a1', [{}])];
    const { svc, events } = setup(alerts, { smsStatus: ['reporte', 'envoye'] });
    expect(await svc.escalate(new Date(), Date.now() + 50_000)).toBe(0);
    expect(events).toEqual(['save:a1:1D2C', 'send:a1:2:push:envoye', 'send:a1:2:sms:reporte']);
    events.length = 0;
    expect(await svc.escalate(new Date(), Date.now() + 50_000)).toBe(1);
    expect(events).toEqual(['save:a1:1D2C', 'send:a1:2:sms:envoye', 'save:a1:1D2D']);
  });

  it('a step found "en_cours" with both channels already handled ("envoye") is closed without sending anything (no double)', async () => {
    const { svc, messaging, events } = setup([alert('a1', [{ state: 'en_cours' }])], { journal: { 'a1|2': [{ channel: 'push' }, { channel: 'sms' }] } });
    expect(await svc.escalate(new Date(), Date.now() + 50_000)).toBe(1);
    expect(events).toEqual(['save:a1:1D2C', 'save:a1:1D2D']);
    expect(messaging.send).not.toHaveBeenCalled();
    expect(messaging.resend).not.toHaveBeenCalled();
  });

  it('a step found "en_cours" with no SMS row sends the SMS (never lost)', async () => {
    const { svc, events } = setup([alert('a1', [{ state: 'en_cours' }])], { journal: { 'a1|2': [{ channel: 'push' }] } });
    await svc.escalate(new Date(), Date.now() + 50_000);
    expect(events).toEqual(['save:a1:1D2C', 'send:a1:2:sms:envoye', 'save:a1:1D2D']);
  });

  it('an SMS row left "en_file" older than the send budget (crash during the send) is sent again with THE SAME id (MB-1)', async () => {
    const old = new Date(Date.now() - 60_000);
    const { svc, messaging, events } = setup([alert('a1', [{ state: 'en_cours' }])], {
      journal: { 'a1|2': [{ channel: 'push' }, { id: 'sms-row-1', channel: 'sms', status: 'en_file', queued_at: old }] },
    });
    const deadline = Date.now() + 50_000;
    expect(await svc.escalate(new Date(), deadline)).toBe(1);
    expect(events).toEqual(['save:a1:1D2C', 'resend:sms-row-1:sms', 'save:a1:1D2D']);
    expect(messaging.resend).toHaveBeenCalledWith('sms-row-1', expect.objectContaining({ channel: 'sms', alert_event_id: 'a1', plan_offset: 2 }), { deadline, throttled: expect.any(Set) });
    expect(messaging.send).not.toHaveBeenCalled();
  });

  it('a recent "en_file" SMS row (claim refused by the database): no send, the step stays "en_cours", other alerts go on (MB-1, mn-A)', async () => {
    const { svc, messaging, events } = setup([alert('a1', [{ state: 'en_cours' }]), alert('a2', [{}])], {
      journal: { 'a1|2': [{ channel: 'push' }, { id: 'recent-sms', channel: 'sms', status: 'en_file', queued_at: new Date(Date.now() - 5000) }] },
    });
    expect(await svc.escalate(new Date(), Date.now() + 50_000)).toBe(1);
    expect(events.filter((e) => e.includes(':a1:'))).toEqual(['save:a1:1D2C']);
    expect(events).toContain('resend-refused:recent-sms');
    expect(messaging.send).toHaveBeenCalledTimes(2); // a2's push and SMS only
    // a2 is not held back by a1.
    expect(events).toContain('save:a2:1D2D');
    expect(messaging.countDeferred).toHaveBeenCalledWith('escalade', 'next_pass', 0);
  });

  it('a push row left "en_file" is closed through resend like the SMS (same rule for both channels)', async () => {
    const { svc, events } = setup([alert('a1', [{ state: 'en_cours' }])], {
      journal: { 'a1|2': [{ id: 'push-row', channel: 'push', status: 'en_file', queued_at: new Date(Date.now() - 60_000) }, { channel: 'sms' }] },
    });
    await svc.escalate(new Date(), Date.now() + 50_000);
    expect(events).toEqual(['save:a1:1D2C', 'resend:push-row:push', 'save:a1:1D2D']);
  });

  it('a step not yet due and an alert without farm are left alone', async () => {
    const future = alert('a1', [{ at: new Date(Date.now() + 3_600_000).toISOString() }]);
    const orphan = { ...alert('a2', [{}]), farm_id: null } as unknown as AlertEvent;
    const { svc, events } = setup([future, orphan]);
    expect(await svc.escalate(new Date(), Date.now() + 50_000)).toBe(0);
    expect(events).toEqual([]);
  });

  it('level >= 2 without on-call: the SMS goes to the owner WITH his account id, so the unproven-number filter applies (revue globale P1.4-v2)', async () => {
    const { svc, messaging } = setup([alert('a1', [{}])], { oncall: null });
    expect(await svc.escalate(new Date(), Date.now() + 50_000)).toBe(1);
    const sent = messaging.send.mock.calls.map((c) => c[0]);
    expect(sent.map((m) => [m.channel, m.phone, m.user_id])).toEqual([['push', '+237690000004', 'owner'], ['sms', '+237690000004', 'owner']]);
  });

  it('level >= 2 with an on-call number: sent to that number, no account (not the owner)', async () => {
    const { svc, messaging } = setup([alert('a1', [{}])]);
    await svc.escalate(new Date(), Date.now() + 50_000);
    const sent = messaging.send.mock.calls.map((c) => c[0]);
    expect(sent.every((m) => m.phone === '+237690000005' && m.user_id === null)).toBe(true);
  });

  it('defaults the deadline to the lock TTL minus a margin', async () => {
    const { svc, messaging } = setup([alert('a1', [{}])]);
    const before = Date.now();
    await svc.escalate();
    const deadline = (messaging.canStart.mock.calls[0] as unknown[])[1] as number;
    expect(deadline).toBeGreaterThanOrEqual(before + 50_000);
    expect(deadline).toBeLessThanOrEqual(Date.now() + 50_000);
  });
});
