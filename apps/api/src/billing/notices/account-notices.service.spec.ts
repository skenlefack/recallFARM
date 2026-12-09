/**
 * BB-04 (a), contract x-account-notices.tests (fragment inscription-essai 0.5.0): local days J-2 and J0, one send per offset over two passes,
 * an unverified address or a recent bounce -> nothing, TRIAL_ENFORCEMENT=off -> nothing sent and `would_send` counted (Q-V3-01), the read-only
 * notice once per read-only period. The database is a small in-memory fake answering the service's queries; the SQL itself runs in
 * test/trial-notices.e2e-spec.ts against PostgreSQL (including two concurrent passes).
 */
import { DataSource } from 'typeorm';
import { MetricsService } from '../../metrics/metrics.service';
import { AccountNoticesService, READ_ONLY_BATCH } from './account-notices.service';

const TZ = 'Africa/Douala';
const START = new Date('2026-12-09T10:00:00Z');
const EXPIRES = new Date('2026-12-14T23:00:00Z'); // last day 2026-12-14
const J2 = new Date('2026-12-12T08:00:00Z'); // 09:00 local
const J0 = new Date('2026-12-14T08:00:00Z');
const AFTER = new Date('2026-12-16T08:00:00Z');

interface User { id: string; phone: string; email: string | null; email_verified_at: Date | null; locale: string; country: string; account_status: string; deleted_at: Date | null }
interface Sub { account_type: string; account_id: string; plan: string; status: string; trial_code: string | null; started_at: Date | null; expires_at: Date | null; grace_until: Date | null; updated_at: Date }
interface Out { recipient_user_id: string; channel: string; template_code: string; plan_offset: number | null; status: string; queued_at: Date }

function fakeDb(users: User[], subs: Sub[], outbound: Out[], clock: () => Date, members: Record<string, string[]> = {}) {
  const locks: string[] = [];
  const query = jest.fn(async (sql: string, p: unknown[] = []): Promise<unknown[]> => {
    if (/pg_advisory_xact_lock/.test(sql)) {
      locks.push(`${String(p[0])}:${String(p[1])}`);
      return [];
    }
    const alive = (u: User) => !u.deleted_at && !['suspendu', 'cloture'].includes(u.account_status);
    if (/s\.status = 'essai' AND s\.trial_code IS NOT NULL/.test(sql)) {
      const now = p[0] as Date;
      return subs
        .filter((s) => s.account_type === 'user' && s.status === 'essai' && s.trial_code && s.started_at && s.expires_at! > now)
        .flatMap((s) => users.filter((u) => u.id === s.account_id && alive(u)).map((u) => ({ user_id: u.id, country: u.country, started_at: s.started_at, expires_at: s.expires_at })));
    }
    if (/NOT EXISTS \(SELECT 1 FROM outbound_messages o/.test(sql)) {
      const now = p[0] as Date;
      return subs
        .filter((s) => {
          const end = s.status === 'essai' ? s.expires_at : (s.grace_until ?? s.expires_at);
          const ended = ['suspendu', 'cloture'].includes(s.status) || (end !== null && end <= now);
          return s.account_type === 'user' && ended && !outbound.some((o) => o.recipient_user_id === s.account_id && o.template_code === p[1] && o.queued_at >= (end ?? s.updated_at));
        })
        .flatMap((s) => users.filter((u) => u.id === s.account_id && alive(u) && u.email && u.email_verified_at).map((u) => ({ user_id: u.id, country: u.country })))
        .filter((r) => p[3] === null || r.user_id > (p[3] as string))
        .sort((a, b) => (a.user_id < b.user_id ? -1 : 1))
        .slice(0, p[2] as number);
    }
    if (/SELECT s\.\* FROM subscriptions s/.test(sql)) {
      return subs.filter((s) => (s.account_type === 'user' && s.account_id === p[0]) || (s.account_type === 'organisation' && (members[p[0] as string] ?? []).includes(s.account_id)));
    }
    if (/AS bounced/.test(sql)) {
      const now = p[1] as Date;
      return users
        .filter((u) => u.id === p[0] && alive(u) && u.email_verified_at)
        .map((u) => {
          const floor = Math.max(now.getTime() - (p[2] as number) * 86_400_000, u.email_verified_at!.getTime());
          const bounced = outbound.some((o) => o.recipient_user_id === u.id && o.channel === 'email' && o.status === 'rebondi' && o.queued_at.getTime() > floor);
          return { phone: u.phone, email: u.email, locale: u.locale, country: u.country, bounced };
        });
    }
    if (/SELECT 1 FROM outbound_messages/.test(sql)) {
      return outbound.filter((o) => o.recipient_user_id === p[0] && o.channel === 'email' && o.queued_at >= (p[1] as Date) && o.template_code === p[2] && o.plan_offset === p[3]).map(() => ({ x: 1 }));
    }
    throw new Error(`requete inattendue : ${sql}`);
  });
  const manager = { query };
  const ds = { manager, transaction: async (fn: (m: unknown) => Promise<unknown>) => fn(manager) };
  return { ds: ds as unknown as DataSource, query, locks, clock };
}

const pack = {
  trial: { code: 'essai_standard', plan: 'pro', duration_days: 5, quota_period: 'essai', features: ['rappels'], quotas: {}, notices_days_before_end: [2, 0], label_key: null },
  plans: [{ code: 'pro', rank: 2, features: ['rappels'], quotas: {}, retired: false }],
};
const TEMPLATES: Record<string, { subject: string; text: string }> = {
  trial_notice: { subject: 'Votre essai se termine', text: "Valable jusqu'au {{last_day}} inclus." },
  read_only_notice: { subject: 'Lecture seule', text: 'Payez pour continuer a saisir.' },
};

function setup(opts: { enforced?: boolean; users?: Partial<User>[]; subs?: Partial<Sub>[]; outbound?: Out[]; templates?: boolean; members?: Record<string, string[]> } = {}) {
  let now = J2;
  const users: User[] = (opts.users ?? [{}]).map((u, i) => ({
    id: `u${i + 1}`, phone: `+23769000000${i}`, email: `eleveur${i + 1}@exemple.cm`, email_verified_at: new Date('2026-12-01T00:00:00Z'), locale: 'fr', country: 'CM', account_status: 'actif', deleted_at: null, ...u,
  }));
  const subs: Sub[] = (opts.subs ?? [{}]).map((s, i) => ({
    account_type: 'user', account_id: `u${i + 1}`, plan: 'pro', status: 'essai', trial_code: 'essai_standard', started_at: START, expires_at: EXPIRES, grace_until: null, updated_at: START, ...s,
  }));
  const outbound: Out[] = opts.outbound ?? [];
  const db = fakeDb(users, subs, outbound, () => now, opts.members);
  const params = {
    resolveBase: jest.fn(async () => ({ country: 'CM' })),
    countryTimezone: jest.fn(async () => TZ),
    trial: jest.fn(() => pack.trial),
    plans: jest.fn(() => pack.plans),
    offeredPlans: jest.fn(() => pack.plans),
    emailTemplate: jest.fn((_r: unknown, code: string) => (opts.templates === false ? undefined : TEMPLATES[code])),
  };
  const messaging = {
    send: jest.fn(async (m: { user_id: string; template_code: string; plan_offset: number | null }) => {
      outbound.push({ recipient_user_id: m.user_id, channel: 'email', template_code: m.template_code, plan_offset: m.plan_offset ?? null, status: 'envoye', queued_at: now });
    }),
  };
  const kvStore = new Set<string>();
  const kvValues = new Map<string, string>();
  const kv = {
    setNx: jest.fn(async (k: string) => (kvStore.has(k) ? false : (kvStore.add(k), true))),
    get: jest.fn(async (k: string) => kvValues.get(k) ?? null),
    set: jest.fn(async (k: string, v: string) => void kvValues.set(k, v)),
    del: jest.fn(async (k: string) => void kvValues.delete(k)),
  };
  const metrics = new MetricsService({} as DataSource);
  const entitlements = { enforced: opts.enforced ?? true };
  const svc = new AccountNoticesService(db.ds, params as never, entitlements as never, messaging as never, metrics, kv as never);
  const count = async (template: string, outcome: string) => (await metrics.registry.getSingleMetricAsString('rf_account_notices_total')).split('\n').find((l) => l.includes(`template="${template}"`) && l.includes(`outcome="${outcome}"`))?.split(' ').pop();
  return { svc, messaging, db, outbound, users, subs, kv, params, count, at: (d: Date) => ((now = d), svc.run(d)) };
}

describe('trial_notice (x-account-notices.trial_notice)', () => {
  it('J-2 then J0 in the time zone of the country: one e-mail each, with {{last_day}} as JJ/MM/AAAA, journaled with its offset', async () => {
    const t = setup();
    expect((await t.at(J2)).trial_notice).toEqual({ sent: 1 });
    expect(t.messaging.send).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'email', email: 'eleveur1@exemple.cm', template_code: 'trial_notice', plan_offset: 2, user_id: 'u1', lang: 'fr', subject: 'Votre essai se termine', text: "Valable jusqu'au 14/12/2026 inclus.",
    }));
    expect((await t.at(J0)).trial_notice).toEqual({ sent: 1 });
    expect(t.messaging.send.mock.calls[1][0]).toMatchObject({ plan_offset: 0 });
    // between the two (J-1) and before 08:00 local time: nothing due
    expect((await t.at(new Date('2026-12-13T09:00:00Z'))).trial_notice).toEqual({});
    expect((await t.at(new Date('2026-12-12T06:00:00Z'))).trial_notice).toEqual({});
  });

  it('one send per offset: a second pass the same day finds the journal row (under the advisory lock of the account, space 1)', async () => {
    const t = setup();
    await t.at(J2);
    expect((await t.at(new Date(J2.getTime() + 3_600_000))).trial_notice).toEqual({ already_sent: 1 });
    expect(t.messaging.send).toHaveBeenCalledTimes(1);
    expect(t.db.locks).toEqual(['1:account-notice:u1', '1:account-notice:u1']);
    expect(await t.count('trial_notice', 'sent')).toBe('1');
  });

  it('a row journaled before the trial started (an older trial) does not count: the window starts at started_at', async () => {
    const t = setup({ outbound: [{ recipient_user_id: 'u1', channel: 'email', template_code: 'trial_notice', plan_offset: 2, status: 'envoye', queued_at: new Date('2026-01-01T00:00:00Z') }] });
    expect((await t.at(J2)).trial_notice).toEqual({ sent: 1 });
  });

  it('an unverified address, an invalid one, no address, or a recent bounce: nothing sent (no_address)', async () => {
    const t = setup({
      users: [{ email_verified_at: null }, { email: 'pas-une-adresse' }, { email: null }, {}, {}],
      subs: [{}, {}, {}, {}, {}],
      outbound: [
        { recipient_user_id: 'u4', channel: 'email', template_code: 'rappel_email', plan_offset: null, status: 'rebondi', queued_at: new Date('2026-12-05T00:00:00Z') },
        // u5: a bounce older than 30 days, or before the proof of the address, does not count
        { recipient_user_id: 'u5', channel: 'email', template_code: 'rappel_email', plan_offset: null, status: 'rebondi', queued_at: new Date('2026-10-01T00:00:00Z') },
      ],
    });
    expect((await t.at(J2)).trial_notice).toEqual({ no_address: 4, sent: 1 });
    expect(t.messaging.send).toHaveBeenCalledTimes(1);
    expect(t.messaging.send.mock.calls[0][0]).toMatchObject({ user_id: 'u5' });
  });

  it('accounts deleted, suspended or closed, a pack without trial, a trial already over: nothing', async () => {
    const t = setup({ users: [{ deleted_at: new Date() }, { account_status: 'suspendu' }, { account_status: 'cloture' }, {}], subs: [{}, {}, {}, { expires_at: new Date('2026-12-11T23:00:00Z') }] });
    expect((await t.at(J2)).trial_notice).toEqual({});
    const noTrial = setup();
    noTrial.params.trial.mockReturnValue(null as never);
    expect((await noTrial.at(J2)).trial_notice).toEqual({});
  });

  it('no e-mail template in the packs: nothing sent, an error logged (no_template)', async () => {
    const t = setup({ templates: false });
    expect((await t.at(J2)).trial_notice).toEqual({ no_template: 1 });
    expect(t.messaging.send).not.toHaveBeenCalled();
  });

  it('the language of the account chooses the template (fallback in ParamsService.emailTemplate)', async () => {
    const t = setup({ users: [{ locale: 'en' }] });
    await t.at(J2);
    expect(t.params.emailTemplate).toHaveBeenCalledWith(expect.anything(), 'trial_notice', 'en');
  });
});

describe('TRIAL_ENFORCEMENT=off (Q-V3-01): nothing is sent, would_send is counted once', () => {
  it('no message, no journal row, no lock; would_send once per notice even over several passes; no_address still applies', async () => {
    const t = setup({ enforced: false, users: [{}, { email_verified_at: null }], subs: [{}, {}] });
    expect(await t.at(J2)).toEqual({ enforcement: 'off', trial_notice: { would_send: 1, no_address: 1 }, read_only_notice: {} });
    expect((await t.at(J2)).trial_notice).toEqual({ already_sent: 1, no_address: 1 });
    expect(t.messaging.send).not.toHaveBeenCalled();
    expect(t.outbound).toHaveLength(0);
    expect(t.db.locks).toEqual([]);
    expect(await t.count('trial_notice', 'would_send')).toBe('1');
    expect(await t.count('trial_notice', 'sent')).toBe('0');
  });

  it('the read-only notice too: counted, never sent', async () => {
    const t = setup({ enforced: false });
    expect((await t.at(AFTER)).read_only_notice).toEqual({ would_send: 1 });
    expect(t.messaging.send).not.toHaveBeenCalled();
    expect(await t.count('read_only_notice', 'would_send')).toBe('1');
  });
});

describe('read_only_notice (x-account-notices.read_only_notice)', () => {
  it('once, at the first pass where the account is read-only after its trial; never twice for the same read_only_since', async () => {
    const t = setup();
    expect((await t.at(AFTER)).read_only_notice).toEqual({ sent: 1 });
    expect(t.messaging.send).toHaveBeenCalledWith(expect.objectContaining({ template_code: 'read_only_notice', plan_offset: null, subject: 'Lecture seule' }));
    expect((await t.at(new Date(AFTER.getTime() + 86_400_000))).read_only_notice).toEqual({});
    expect(t.messaging.send).toHaveBeenCalledTimes(1);
  });

  it('a paid subscription: read-only once its grace is over, not during the grace', async () => {
    const t = setup({ subs: [{ status: 'actif', trial_code: null, expires_at: new Date('2026-12-10T00:00:00Z'), grace_until: new Date('2026-12-17T00:00:00Z') }] });
    expect((await t.at(AFTER)).read_only_notice).toEqual({});
    expect((await t.at(new Date('2026-12-18T08:00:00Z'))).read_only_notice).toEqual({ sent: 1 });
  });

  it('a notice journaled since the end of the rights: not a candidate again (prefilter on the journal index)', async () => {
    const t = setup({ outbound: [{ recipient_user_id: 'u1', channel: 'email', template_code: 'read_only_notice', plan_offset: null, status: 'envoye', queued_at: new Date('2026-12-15T00:00:00Z') }] });
    expect((await t.at(AFTER)).read_only_notice).toEqual({});
    expect(t.messaging.send).not.toHaveBeenCalled();
  });

  it('a suspended subscription row gives no read_only_since: no notice (unknown start)', async () => {
    const t = setup({ subs: [{ status: 'suspendu', trial_code: null, expires_at: null }] });
    expect((await t.at(AFTER)).read_only_notice).toEqual({});
  });

  it('the batch is bounded (READ_ONLY_BATCH) and a full batch is logged', async () => {
    const n = READ_ONLY_BATCH + 1;
    const t = setup({ users: Array.from({ length: n }, () => ({})), subs: Array.from({ length: n }, () => ({})) });
    const warn = jest.spyOn((t.svc as unknown as { logger: { warn: (m: string) => void } }).logger, 'warn').mockImplementation(() => undefined);
    expect((await t.at(AFTER)).read_only_notice).toEqual({ sent: READ_ONLY_BATCH });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`${READ_ONLY_BATCH} comptes examines`));
    expect((await t.at(AFTER)).read_only_notice).toEqual({ sent: 1 });
  });

  it('MAJ-4 (b): accounts examined without a notice (organisation rights) never starve the others: the keyset cursor walks on, then wraps', async () => {
    // u1..u3 expired but kept by their organisation's running subscription; u4, u5 read-only. Batch of 2.
    const users = Array.from({ length: 5 }, () => ({}));
    const subs: Partial<Sub>[] = [...Array.from({ length: 5 }, () => ({})), { account_type: 'organisation', account_id: 'o1', status: 'actif', trial_code: null, expires_at: new Date('2027-06-01T00:00:00Z') }];
    const t = setup({ users, subs, members: { u1: ['o1'], u2: ['o1'], u3: ['o1'] } });
    t.svc.readOnlyBatch = 2;
    expect((await t.at(AFTER)).read_only_notice).toEqual({}); // u1, u2
    expect((await t.at(AFTER)).read_only_notice).toEqual({ sent: 1 }); // u3, u4
    expect((await t.at(AFTER)).read_only_notice).toEqual({ sent: 1 }); // u5, then the cursor is forgotten
    expect(t.messaging.send.mock.calls.map((c) => c[0].user_id)).toEqual(['u4', 'u5']);
    expect(t.kv.del).toHaveBeenCalled();
    expect((await t.at(AFTER)).read_only_notice).toEqual({}); // from the start again: u1, u2
  });
});
