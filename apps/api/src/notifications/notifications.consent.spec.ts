/**
 * E-21 (SEC-02, Q-D14-04, rappels-email.spec.json `scheduler.consent_filter`): a reminder leaves by SMS only when the latest
 * `messages_sms` consent of the farm owner is granted, and by WhatsApp only when the latest `messages_whatsapp` consent is ALSO
 * granted (EM-07). Without it: the app notification only, no SMS and no `outbound_messages` row. The consent is read by the
 * selection query of each pass (one SQL statement, no query per reminder): a withdrawal acts at the next pass.
 */
import { DataSource } from 'typeorm';
import { EntitlementsService } from '../billing/entitlements.service';
import { dateIn } from '../common/dates';
import { KvService } from '../common/kv.service';
import { config } from '../config';
import { ParamsService } from '../params/params.service';
import { MessagingService } from './messaging.service';
import { NotificationsScheduler, REMINDER_CONSENT_SQL, externalChannelsAllowed } from './notifications.scheduler';

interface Owner {
  phone: string;
  sms_consent: boolean | null;
  whatsapp_consent?: boolean | null;
}

function setup(owners: Owner[], channels: string[] = ['app', 'sms']) {
  const today = dateIn(new Date(), config().tz);
  const rows = owners.map((o, i) => ({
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
    phone: o.phone,
    locale: 'fr',
    country: 'CM',
    speculations: ['volaille'],
    sms_consent: o.sms_consent,
    whatsapp_consent: o.whatsapp_consent ?? false,
  }));
  const selects: string[] = [];
  const ds = {
    query: jest.fn(async (sql: string) => {
      if (sql.includes('FROM reminders r JOIN farms')) {
        selects.push(sql);
        return rows;
      }
      return [];
    }),
  } as unknown as DataSource;
  const params = {
    resolve: jest.fn(async () => ({})),
    reminderPlan: () => ({ offsets_days: [0], channels: { '0': channels } }),
    template: () => undefined,
    label: (_r: unknown, code: string | null) => code ?? '',
  } as unknown as ParamsService;
  const entitlements = {
    forFarm: async () => ({ features: ['rappels_sms', 'rappels_whatsapp'], quotas: { sms_per_month: 100 }, source: { account_type: 'user' } }),
  } as unknown as EntitlementsService;
  const messaging = {
    canStart: jest.fn(() => true),
    send: jest.fn(async () => ({ status: 'envoye', provider_ref: 'ref', provider: 'prov' })),
    smsSentToday: jest.fn(async () => ({ total: 0, high: 0 })),
    usage: jest.fn(async () => 0),
    incrementUsage: jest.fn(async () => undefined),
    record: jest.fn(async () => ({})),
    countDeferred: jest.fn(),
  };
  const scheduler = new NotificationsScheduler(ds, {} as KvService, params, entitlements, messaging as unknown as MessagingService);
  const calls = (channel: string) =>
    messaging.send.mock.calls.map((c) => (c as unknown[])[0] as { channel: string; reminder_id: string }).filter((i) => i.channel === channel);
  return { scheduler, messaging, rows, selects, calls };
}

describe('externalChannelsAllowed (E-21)', () => {
  it('keeps app and drops sms and whatsapp without the messages_sms consent', () => {
    expect(externalChannelsAllowed(['app', 'sms', 'whatsapp'], { sms_consent: false, whatsapp_consent: true })).toEqual(['app']);
    expect(externalChannelsAllowed(['app', 'sms'], { sms_consent: null, whatsapp_consent: null })).toEqual(['app']);
  });
  it('keeps sms with messages_sms, and whatsapp only with messages_whatsapp as well', () => {
    expect(externalChannelsAllowed(['app', 'whatsapp', 'sms'], { sms_consent: true, whatsapp_consent: false })).toEqual(['app', 'sms']);
    expect(externalChannelsAllowed(['app', 'whatsapp', 'sms'], { sms_consent: true, whatsapp_consent: true })).toEqual(['app', 'whatsapp', 'sms']);
  });
  it('drops every external channel (email included) without the messages_sms consent; unknown channels are dropped too', () => {
    expect(externalChannelsAllowed(['app', 'email', 'sms', 'voix'], { sms_consent: false, whatsapp_consent: false })).toEqual(['app']);
    expect(externalChannelsAllowed(['app', 'email', 'voix'], { sms_consent: true, whatsapp_consent: false })).toEqual(['app', 'email']);
  });
});

describe('REMINDER_CONSENT_SQL (E-21): latest consent of the owner, per scope, in the selection query', () => {
  it('reads the latest record per account (created_at DESC, granted ASC, id DESC), granted and not revoked, without farm nor organisation filter', () => {
    const sql = REMINDER_CONSENT_SQL('messages_sms');
    expect(sql).toContain("c.scope = 'messages_sms'");
    expect(sql).toContain('c.user_id = f.owner_id');
    expect(sql).toContain('ORDER BY c.created_at DESC, c.granted ASC, c.id DESC LIMIT 1');
    expect(sql).toContain('c.granted AND c.revoked_at IS NULL');
    expect(sql).not.toMatch(/farm_id|organisation_id/);
  });
  it('refuses a scope that is not a plain consent code (no SQL built from input)', () => {
    expect(() => REMINDER_CONSENT_SQL("x' OR 1=1 --")).toThrow();
  });
});

describe('NotificationsScheduler.runOnce: consent filter (E-21)', () => {
  it('with the consent: the SMS leaves; without a row or with a refusal: push only, no SMS and no journal row', async () => {
    const { scheduler, messaging, selects, calls } = setup([
      { phone: '+237690000001', sms_consent: true },
      { phone: '+237690000002', sms_consent: null },
      { phone: '+237690000003', sms_consent: false },
    ]);
    const r = await scheduler.runOnce(new Date());
    expect(calls('sms').map((c) => c.reminder_id)).toEqual(['r0']);
    expect(calls('push').map((c) => c.reminder_id)).toEqual(['r0', 'r1', 'r2']);
    expect(messaging.record).not.toHaveBeenCalled();
    expect(r).toMatchObject({ considered: 3, sent: 1, push: 3, capped: 0 });
    // One selection query per pass carries the consent of both scopes (no query per reminder).
    expect(selects).toHaveLength(1);
    expect(selects[0]).toContain(REMINDER_CONSENT_SQL('messages_sms'));
    expect(selects[0]).toContain(REMINDER_CONSENT_SQL('messages_whatsapp'));
    // Nobody without consent touches the cap or the quota either.
    expect(messaging.smsSentToday).toHaveBeenCalledTimes(1);
  });

  it('a capped account without consent gets no "plafonne" row (nothing journaled for an external channel)', async () => {
    const { scheduler, messaging } = setup([{ phone: '+237690000002', sms_consent: false }]);
    messaging.smsSentToday.mockResolvedValue({ total: 99, high: 99 });
    await scheduler.runOnce(new Date());
    expect(messaging.record).not.toHaveBeenCalled();
  });

  it('withdrawal: the next pass reads the new state and sends no SMS', async () => {
    const { scheduler, rows, calls } = setup([{ phone: '+237690000001', sms_consent: true }]);
    await scheduler.runOnce(new Date());
    expect(calls('sms')).toHaveLength(1);
    rows[0].sms_consent = false;
    rows[0].status = 'envoye';
    await scheduler.runOnce(new Date());
    expect(calls('sms')).toHaveLength(1);
  });

  it('WhatsApp: leaves with messages_sms AND messages_whatsapp; with messages_sms only the plan falls back to its SMS channel; nothing without messages_sms', async () => {
    const { scheduler, calls } = setup(
      [
        { phone: '+237690000001', sms_consent: true, whatsapp_consent: true },
        { phone: '+237690000002', sms_consent: true, whatsapp_consent: false },
        { phone: '+237690000003', sms_consent: false, whatsapp_consent: true },
      ],
      ['app', 'whatsapp', 'sms'],
    );
    await scheduler.runOnce(new Date());
    expect(calls('whatsapp').map((c) => c.reminder_id)).toEqual(['r0']);
    expect(calls('sms').map((c) => c.reminder_id)).toEqual(['r1']);
  });

  it('WhatsApp withdrawn after a WhatsApp send: the same plan step does not leave again by SMS', async () => {
    const { scheduler, rows, calls } = setup([{ phone: '+237690000001', sms_consent: true, whatsapp_consent: true }], ['app', 'whatsapp', 'sms']);
    const journal: string[] = [];
    const ds = (scheduler as unknown as { ds: { query: jest.Mock } }).ds;
    ds.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM reminders r JOIN farms')) return rows;
      if (sql.includes('FROM outbound_messages WHERE reminder_id')) return journal.map((channel) => ({ channel }));
      return [];
    });
    await scheduler.runOnce(new Date());
    expect(calls('whatsapp')).toHaveLength(1);
    journal.push('push', 'whatsapp');
    rows[0].whatsapp_consent = false;
    await scheduler.runOnce(new Date());
    expect(calls('sms')).toHaveLength(0);
    expect(calls('whatsapp')).toHaveLength(1);
  });

  it('WhatsApp only in the plan, without messages_whatsapp: no external message at all', async () => {
    const { scheduler, messaging, calls } = setup([{ phone: '+237690000001', sms_consent: true, whatsapp_consent: false }], ['app', 'whatsapp']);
    await scheduler.runOnce(new Date());
    expect(calls('whatsapp')).toHaveLength(0);
    expect(calls('sms')).toHaveLength(0);
    expect(calls('push')).toHaveLength(1);
    expect(messaging.record).not.toHaveBeenCalled();
  });
});
