/**
 * BB-04 (b): branches of PurgeNoticeSender that the e2e (test/purge-notice-send.e2e-spec.ts, PostgreSQL) does not reach: no login link, a deleted
 * account, a template missing from the packs, an SMS of more than one segment (sms_length m4), the e-mail budget.
 */
import { DataSource } from 'typeorm';
import { reloadConfig } from '../../config';
import { PurgeNoticeSender } from './purge-notice.sender';

const NOW = new Date('2026-12-16T09:00:00Z');
const user = { phone: '+237690000001', phone_verified_at: NOW, email: 'eleveur@exemple.cm', email_verified_at: NOW, created_at: NOW, locale: null, country: 'CM', bounced: false };

function setup(o: { user?: Record<string, unknown> | null; sms?: string | undefined; email?: { subject: string; text: string } | undefined; smsToday?: Array<string | null> } = {}) {
  const writes: string[] = [];
  const query = jest.fn(async (sql: string): Promise<unknown[]> => {
    if (/SELECT status FROM account_purge_runs/.test(sql)) return [{ status: 'preavis' }];
    if (/AS used_today/.test(sql)) return [...Array.from({ length: 5 }, () => ({ channel: 'email', body: null })), ...(o.smsToday ?? []).map((body) => ({ channel: 'sms', body }))];
    if (/SELECT i\.id FROM account_purge_items/.test(sql)) return [{ id: 'i1' }];
    if (/SELECT count\(\*\) AS n FROM account_purge_items i JOIN users/.test(sql)) return [{ n: o.user === null ? '1' : '0' }];
    if (/FOR UPDATE OF i/.test(sql)) return [{ user_id: 'u1', notice_sms_at: null, notice_email_at: null }];
    if (/FROM users u WHERE u.id/.test(sql)) return o.user === null ? [] : [{ ...user, ...o.user }];
    if (/^\s*UPDATE account_purge_items SET notice_/.test(sql)) return writes.push(sql), [];
    if (/UPDATE account_purge_items i SET notice_sent_at/.test(sql)) return [];
    if (/SELECT count\(\*\) AS n FROM account_purge_items/.test(sql)) return [{ n: '0' }];
    throw new Error(`requete inattendue : ${sql}`);
  });
  const manager = { query };
  const ds = { manager, transaction: async (fn: (m: unknown) => Promise<unknown>) => fn(manager) } as unknown as DataSource;
  const params = {
    resolveBase: jest.fn(async () => ({})),
    countryTimezone: jest.fn(async () => 'Africa/Douala'),
    template: jest.fn(() => ('sms' in o ? o.sms : 'RecallFarm: supprime le {{date}}. {{link}}')),
    emailTemplate: jest.fn(() => ('email' in o ? o.email : { subject: 'Suppression le {{date}}', text: 'Lien : {{link}}' })),
  };
  const messaging = { send: jest.fn(async () => undefined) };
  const sender = new PurgeNoticeSender(ds, params as never, messaging as never);
  return { sender, messaging, writes, params, call: (caps: Partial<{ sms_daily_cap: number; email_daily_cap: number }> = {}) => sender.sendRun({ run_id: 'r1', days_before: 30, sms_daily_cap: 100, email_daily_cap: 100, now: NOW, ...caps }) };
}

beforeEach(() => {
  process.env.PUBLIC_APP_URL = 'https://app.recallfarm.example';
  reloadConfig();
});
afterAll(() => {
  delete process.env.PUBLIC_APP_URL;
  reloadConfig();
});

describe('PurgeNoticeSender branches', () => {
  it('renders {{date}} (J+30 local, JJ/MM/AAAA) and {{link}} in both channels, in the language of the account (fr by default)', async () => {
    const t = setup();
    const rep = await t.call();
    expect(rep).toMatchObject({ items: 1, sms: { sent: 1 }, email: { sent: 1 }, app_only: 0 });
    expect(t.messaging.send).toHaveBeenCalledWith(expect.objectContaining({ channel: 'sms', text: 'RecallFarm: supprime le 15/01/2027. https://app.recallfarm.example/connexion', lang: 'fr' }));
    expect(t.messaging.send).toHaveBeenCalledWith(expect.objectContaining({ channel: 'email', subject: 'Suppression le 15/01/2027', template_code: 'purge_notice_email' }));
    expect(t.writes).toHaveLength(2);
  });

  it('no usable public base (PUBLIC_APP_URL): refused before any send', async () => {
    process.env.PUBLIC_APP_URL = 'pas une url';
    reloadConfig();
    const t = setup();
    await expect(t.call()).rejects.toThrow(/aucun lien de connexion/);
    expect(t.messaging.send).not.toHaveBeenCalled();
  });

  it('an account deleted since the pass was made: nothing sent, application only', async () => {
    const t = setup({ user: null });
    expect(await t.call()).toMatchObject({ app_only: 1, sms: { not_eligible: 1 }, email: { not_eligible: 1 } });
    expect(t.messaging.send).not.toHaveBeenCalled();
  });

  it('templates missing from the packs: no_template on each channel, nothing sent, no timestamp', async () => {
    const t = setup({ sms: undefined, email: undefined });
    const error = jest.spyOn((t.sender as unknown as { logger: { error: (m: string) => void } }).logger, 'error').mockImplementation(() => undefined);
    expect(await t.call()).toMatchObject({ sms: { no_template: 1 }, email: { no_template: 1 } });
    expect(error).toHaveBeenCalledTimes(2);
    expect(t.writes).toHaveLength(0);
  });

  it('an SMS of two segments is sent but logged and counted as two in the budget; one segment left: budget_reached', async () => {
    const long = 'x'.repeat(200);
    const t = setup({ sms: long });
    const warn = jest.spyOn((t.sender as unknown as { logger: { warn: (m: string) => void } }).logger, 'warn').mockImplementation(() => undefined);
    expect((await t.call()).sms.sent).toBe(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('2 segments'));
    expect((await setup({ sms: long }).call({ sms_daily_cap: 1 })).sms.budget_reached).toBe(1);
  });

  it('F-1: the SMS budget counts SEGMENTS everywhere: an SMS of 2 segments journaled today (and one without body, purged: 1) use 3 of the cap', async () => {
    const today = ['x'.repeat(200), null];
    expect((await setup({ smsToday: today }).call({ sms_daily_cap: 3 })).sms.budget_reached).toBe(1);
    expect((await setup({ smsToday: today }).call({ sms_daily_cap: 4 })).sms.sent).toBe(1);
  });

  it('the e-mail budget counts the notices already journaled today (5 here): a cap of 5 leaves none', async () => {
    expect((await setup().call({ email_daily_cap: 5 })).email.budget_reached).toBe(1);
  });
});
