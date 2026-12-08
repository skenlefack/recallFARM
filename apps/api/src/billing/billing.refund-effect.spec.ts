/**
 * BE-A02-12 (Q-PAY-29): what a refund does to the subscription, in the transaction that makes the payment `rembourse`; BE-A02-13 (Q-PAY-33):
 * what a client declares it can pay (X-RF-Client-Capabilities) and what that hides or refuses.
 */
import { EntityManager } from 'typeorm';
import { Payment, Subscription } from '../database/entities';
import { addPeriod, BillingService, capabilitiesNeeded, parseCapabilities } from './billing.service';

const NOW = new Date('2026-12-10T12:00:00Z');
const admin = { id: 'u-admin', platform_roles: ['platform_admin'] } as never;
const payment = (over: Partial<Payment> = {}) => Object.assign(new Payment(), { id: 'p1', payer_type: 'user', payer_id: 'u1', purpose: 'abonnement', plan: 'pro', period: 'mensuel', country: 'CM', ...over });
const sub = (over: Partial<Subscription> = {}) =>
  Object.assign(new Subscription(), { id: 's1', account_type: 'user', account_id: 'u1', plan: 'pro', period: 'mensuel', expires_at: new Date('2027-01-20T00:00:00Z'), grace_until: new Date('2027-01-27T00:00:00Z'), status: 'actif', ...over });

function run(p: Payment, s: Subscription | null, keep = { keep: false } as { keep: boolean; reason?: string }, actor: unknown = admin) {
  const repo = { findOne: jest.fn(async () => s), save: jest.fn(async (x: Subscription) => x) };
  const audits: Array<[string, unknown[]]> = [];
  const m = { getRepository: () => repo, query: jest.fn(async (sql: string, params: unknown[]) => (audits.push([sql, params]), [])) };
  // The grace comes from the policy of the packs (RG-ABO-01, ecart E4): 7 days here, as in global.core.
  const params = { resolveBase: jest.fn(async () => ({})), entitlementPolicy: jest.fn(() => ({ grace_days: 7 })) };
  const svc = new BillingService({} as never, params as never, {} as never, {} as never, { name: 'x', initiate: jest.fn() });
  return { svc, repo, audits, call: () => svc.refundEffectOnSubscription(m as unknown as EntityManager, p, keep, actor as never, NOW) };
}
const action = (audits: Array<[string, unknown[]]>) => audits[0][1][1];
const diff = (audits: Array<[string, unknown[]]>) => JSON.parse(audits[0][1][4] as string);

describe('addPeriod: the calendar period of a payment, UTC, the same for the activation and its refund', () => {
  it('a month or a year, forward or back', () => {
    expect(addPeriod(new Date('2026-12-10T00:00:00Z'), 'mensuel', 1).toISOString()).toBe('2027-01-10T00:00:00.000Z');
    expect(addPeriod(new Date('2027-01-20T00:00:00Z'), 'mensuel', -1).toISOString()).toBe('2026-12-20T00:00:00.000Z');
    expect(addPeriod(new Date('2027-12-10T00:00:00Z'), 'annuel', -1).toISOString()).toBe('2026-12-10T00:00:00.000Z');
    expect(addPeriod(new Date('2026-12-10T00:00:00Z'), null, 1).toISOString()).toBe('2027-01-10T00:00:00.000Z');
  });
});

describe('refundEffectOnSubscription', () => {
  it('monthly, rights remain: the month is subtracted, a new usual grace, droits_retires_jusqu_au with rights_until, journaled droits_retires', async () => {
    const s = sub();
    const t = run(payment(), s);
    const e = await t.call();
    expect(e).toEqual({ kind: 'droits_retires_jusqu_au', subscription_id: 's1', expires_before: '2027-01-20T00:00:00.000Z', expires_after: '2026-12-20T00:00:00.000Z', rights_until: '2026-12-20T00:00:00.000Z', plan_after: 'pro', reason: null });
    expect(s.expires_at!.toISOString()).toBe('2026-12-20T00:00:00.000Z');
    expect(s.grace_until!.toISOString()).toBe('2026-12-27T00:00:00.000Z');
    expect(action(t.audits)).toBe('droits_retires');
    expect(diff(t.audits)).toMatchObject({ payment_id: 'p1', period: 'mensuel', expires_before: '2027-01-20T00:00:00.000Z', expires_after: '2026-12-20T00:00:00.000Z', grace_before: '2027-01-27T00:00:00.000Z', grace_after: '2026-12-27T00:00:00.000Z', plan_after: 'pro' });
    expect(t.audits[0][0]).toMatch(/'subscription'/);
  });

  it('the new grace is the one of the policy of the packs (grace_days), not a coded 7 (ecart E4); a policy absent keeps 7 and logs an error', async () => {
    const run3 = (policy: { grace_days: number } | null) => {
      const t = run(payment(), sub());
      (t.svc as unknown as { params: { entitlementPolicy: jest.Mock } }).params.entitlementPolicy.mockReturnValue(policy);
      return t;
    };
    const a = run3({ grace_days: 3 });
    await a.call();
    expect(a.repo.save.mock.calls[0][0].grace_until!.toISOString()).toBe('2026-12-23T00:00:00.000Z');
    // no policy in the packs: the former 7 days, and an error in the journal
    const b = run3(null);
    const error = jest.spyOn((b.svc as unknown as { logger: { error: (m: string) => void } }).logger, 'error').mockImplementation(() => undefined);
    await b.call();
    expect(b.repo.save.mock.calls[0][0].grace_until!.toISOString()).toBe('2026-12-27T00:00:00.000Z');
    expect(error).toHaveBeenCalledWith(expect.stringContaining('entitlement_policy'));
  });

  it('annual: the year is subtracted', async () => {
    const t = run(payment({ period: 'annuel' }), sub({ period: 'annuel', expires_at: new Date('2027-12-20T00:00:00Z') }));
    expect((await t.call()).expires_after).toBe('2026-12-20T00:00:00.000Z');
  });

  it('nothing left: the subscription ends NOW without grace, read-only, no plan after (retour_gratuit, plan_after null, ecart E11)', async () => {
    const s = sub({ expires_at: new Date('2026-12-25T00:00:00Z'), grace_until: new Date('2027-01-01T00:00:00Z') });
    const t = run(payment(), s);
    const e = await t.call();
    expect(e).toMatchObject({ kind: 'retour_gratuit', expires_after: NOW.toISOString(), rights_until: null, plan_after: null });
    expect(s.expires_at).toEqual(NOW);
    expect(s.grace_until).toEqual(NOW);
    expect(diff(t.audits)).toMatchObject({ grace_after: NOW.toISOString(), plan_after: null });
  });

  it('keep_subscription: nothing changes, droits_gardes with the reason, journaled droits_gardes {payment_id, reason}', async () => {
    const s = sub();
    const t = run(payment(), s, { keep: true, reason: 'Geste commercial' });
    const e = await t.call();
    expect(e).toMatchObject({ kind: 'droits_gardes', reason: 'Geste commercial', rights_until: '2027-01-20T00:00:00.000Z', expires_after: '2027-01-20T00:00:00.000Z', plan_after: 'pro' });
    expect(t.repo.save).not.toHaveBeenCalled();
    expect(action(t.audits)).toBe('droits_gardes');
    expect(diff(t.audits)).toEqual({ payment_id: 'p1', reason: 'Geste commercial' });
    const noReason = run(payment(), sub(), { keep: true });
    expect((await noReason.call()).reason).toBeNull();
  });

  it('a plan changed since the payment, or a subscription without an end: a_verifier, nothing subtracted, no journal line', async () => {
    const changed = run(payment(), sub({ plan: 'structure' }));
    expect(await changed.call()).toMatchObject({ kind: 'a_verifier', plan_after: 'structure', rights_until: '2027-01-20T00:00:00.000Z' });
    expect(changed.repo.save).not.toHaveBeenCalled();
    expect(changed.audits).toHaveLength(0);
    const open = run(payment(), sub({ expires_at: null }));
    expect(await open.call()).toMatchObject({ kind: 'a_verifier', expires_before: null, rights_until: null });
  });

  it('not a subscription payment, or no subscription: sans_objet (rights_until null), nothing written; a system actor (the poller) is journaled as such', async () => {
    expect(await run(payment({ purpose: 'test' }), sub()).call()).toMatchObject({ kind: 'sans_objet', subscription_id: null, rights_until: null });
    const none = run(payment(), null);
    expect(await none.call()).toMatchObject({ kind: 'sans_objet' });
    expect(none.audits).toHaveLength(0);
    const system = run(payment(), sub(), { keep: false }, null);
    await system.call();
    expect(system.audits[0][1].slice(2, 4)).toEqual([null, 'systeme']);
  });
});

describe('X-RF-Client-Capabilities (Q-PAY-33)', () => {
  it('tokens without case, spaces tolerated, unknown tokens ignored; absent, empty or longer than 200 characters: no capability', () => {
    expect([...parseCapabilities('Payer_Fields , REDIRECT, autre')].sort()).toEqual(['payer_fields', 'redirect']);
    expect([...parseCapabilities('redirect')]).toEqual(['redirect']);
    expect(parseCapabilities(undefined).size).toBe(0);
    expect(parseCapabilities('').size).toBe(0);
    expect(parseCapabilities(`redirect,${'x'.repeat(200)}`).size).toBe(0);
  });

  it('a method needs payer_fields when it asks for payer data and redirect when it opens a payment page', () => {
    expect(capabilitiesNeeded({ redirect: false, payer_fields: [] })).toEqual([]);
    expect(capabilitiesNeeded({ redirect: true, payer_fields: [{}] })).toEqual(['payer_fields', 'redirect']);
    expect(capabilitiesNeeded({ redirect: true, payer_fields: [] })).toEqual(['redirect']);
  });
});
