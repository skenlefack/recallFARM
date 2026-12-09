/**
 * BB-06 (a) (revue globale P1.4, D-11, RG-ABO-01): a payment made DURING the trial buys a period that starts at the end of the trial; refunding it
 * gives back the trial as it was (status essai, its end, no grace), never the trial end plus a paid grace (grace_days the account never paid for).
 */
import { EntityManager } from 'typeorm';
import { Payment, Subscription } from '../database/entities';
import { BillingService } from './billing.service';

const NOW = new Date('2026-12-10T12:00:00Z');
const TRIAL_END = new Date('2026-12-13T23:00:00Z');
const PAID_AT = new Date('2026-12-09T10:00:00Z');
const GRANTED = new Date('2026-12-08T09:00:00Z');
const payment = (over: Partial<Payment> = {}) =>
  Object.assign(new Payment(), { id: 'p1', payer_type: 'user', payer_id: 'u1', purpose: 'abonnement', plan: 'pro', period: 'mensuel', country: 'CM', created_at: PAID_AT, ...over });
/** The row after a payment during the trial (activate): status actif, the trial code kept, started_at = activation, the month after the trial end. */
const paidDuringTrial = (over: Partial<Subscription> = {}) =>
  Object.assign(new Subscription(), {
    id: 's1', account_type: 'user', account_id: 'u1', plan: 'pro', period: 'mensuel', status: 'actif', trial_code: 'essai_standard',
    started_at: new Date(PAID_AT.getTime() + 2000), expires_at: new Date('2027-01-13T23:00:00Z'), grace_until: new Date('2027-01-20T23:00:00Z'),
    price_minor: 2500, currency: 'XAF', payment_provider: 'orange_money', ...over,
  });

function run(p: Payment, s: Subscription, opts: { newer?: boolean; granted?: Date | null } = {}) {
  const repo = { findOne: jest.fn(async () => s), save: jest.fn(async (x: Subscription) => x) };
  const queries: Array<[string, unknown[]]> = [];
  const m = {
    getRepository: () => repo,
    query: jest.fn(async (sql: string, params: unknown[]) => {
      queries.push([sql, params]);
      if (/FROM payments/.test(sql)) return opts.newer ? [{ id: 'p2' }] : [];
      if (/FROM trial_grants/.test(sql)) return opts.granted === null ? [] : [{ granted_at: opts.granted ?? GRANTED }];
      return [];
    }),
  };
  const params = { resolveBase: jest.fn(async () => ({})), entitlementPolicy: jest.fn(() => ({ grace_days: 7 })) };
  const svc = new BillingService({} as never, params as never, {} as never, {} as never, { name: 'x', initiate: jest.fn() });
  const audit = () => JSON.parse(queries.find(([sql]) => /INSERT INTO audit_log/.test(sql))![1][4] as string);
  return { repo, queries, audit, call: () => svc.refundEffectOnSubscription(m as unknown as EntityManager, p, { keep: false }, null, NOW) };
}

describe('refundEffectOnSubscription: a payment made during the trial (BB-06 a)', () => {
  it('gives back the trial: status essai, ends at the trial end, NO grace, price cleared, started_at = the trial grant', async () => {
    const s = paidDuringTrial();
    const t = run(payment(), s);
    const e = await t.call();
    expect(e).toEqual({
      kind: 'droits_retires_jusqu_au', subscription_id: 's1', expires_before: '2027-01-13T23:00:00.000Z', expires_after: TRIAL_END.toISOString(),
      rights_until: TRIAL_END.toISOString(), plan_after: 'pro', reason: null,
    });
    expect(s).toMatchObject({ status: 'essai', trial_code: 'essai_standard', expires_at: TRIAL_END, grace_until: null, price_minor: null, currency: null, payment_provider: null, started_at: GRANTED });
    expect(t.audit()).toMatchObject({ payment_id: 'p1', expires_after: TRIAL_END.toISOString(), grace_after: null, plan_after: 'pro' });
  });

  it('no trial grant row (trial written before 028): the trial still comes back without grace, started_at unchanged', async () => {
    const s = paidDuringTrial();
    const started = s.started_at;
    await run(payment(), s, { granted: null }).call();
    expect(s).toMatchObject({ status: 'essai', grace_until: null, started_at: started });
  });

  it('a newer paid subscription payment still holds rights: not the trial, the usual grace follows', async () => {
    const s = paidDuringTrial();
    await run(payment(), s, { newer: true }).call();
    expect(s.status).toBe('actif');
    expect(s.grace_until!.toISOString()).toBe('2026-12-20T23:00:00.000Z');
  });

  it('a renewal of a running paid subscription (started_at older than the payment): the usual grace, no trial', async () => {
    const s = paidDuringTrial({ started_at: new Date('2026-10-01T00:00:00Z') });
    const t = run(payment(), s);
    await t.call();
    expect(s.status).toBe('actif');
    expect(s.grace_until!.toISOString()).toBe('2026-12-20T23:00:00.000Z');
    expect(t.queries.some(([sql]) => /FROM payments|FROM trial_grants/.test(sql))).toBe(false);
  });

  it('an account that never had a trial (trial_code null): the usual grace', async () => {
    const s = paidDuringTrial({ trial_code: null });
    await run(payment(), s).call();
    expect([s.status, s.grace_until!.toISOString()]).toEqual(['actif', '2026-12-20T23:00:00.000Z']);
  });

  it('the trial is over too when refunded: retour_gratuit now, no grace, the row stays as the existing rule writes it', async () => {
    const s = paidDuringTrial({ expires_at: new Date('2027-01-05T00:00:00Z') });
    const e = await run(payment({ created_at: new Date('2026-12-01T00:00:00Z') }), s).call();
    expect(e.kind).toBe('retour_gratuit');
    expect([s.expires_at, s.grace_until]).toEqual([NOW, NOW]);
  });
});
