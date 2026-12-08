/**
 * BE-A02-12, BE-A02-15: the refund through the connector. The keep choice is recorded at the FIRST request; a retry with nothing keeps it, with a
 * different boolean is 409 PAY-REFUND-KEEP-CHANGED, with the same choice and another reason keeps the recorded reason; the subscription effect is
 * applied in the transaction that makes the payment `rembourse` (here, or later by the poller), with the recorded choice.
 */
import { DataSource } from 'typeorm';
import { Payment } from '../database/entities';
import { PaymentOpsService } from './payment-ops.service';

const user = { id: 'u-admin', platform_roles: ['platform_admin'] } as never;
const effect = { kind: 'droits_gardes', subscription_id: 's1', expires_before: null, expires_after: null, rights_until: null, plan_after: 'pro', reason: 'Geste' };

function setup(p: Payment, refundResult: { status: string } = { status: 'inconnu' }) {
  const repo = { findOne: jest.fn(async () => p), save: jest.fn(async (x: Payment) => x) };
  const updates: Array<[string, unknown[]]> = [];
  const m = {
    getRepository: () => repo,
    query: jest.fn(async (sql: string, params: unknown[]) => {
      updates.push([sql, params]);
      return /RETURNING id/.test(sql) ? [[{ id: p.id }], 1] : [];
    }),
  };
  const ds = {
    transaction: jest.fn(async (fn: (x: unknown) => unknown) => fn(m)),
    query: jest.fn(async () => []),
    getRepository: () => ({ findOne: jest.fn(async () => p) }),
  };
  const billing = { serialize: (x: Payment) => ({ id: x.id, status: x.status }), refundEffectOnSubscription: jest.fn(async () => effect), invalidateRights: jest.fn() };
  const provider = { name: 'x', initiate: jest.fn(), refund: jest.fn(async () => refundResult) };
  const svc = new PaymentOpsService(ds as unknown as DataSource, billing as never, provider as never);
  return { svc, repo, billing, provider, updates };
}
const confirmed = (raw: object = {}) => Object.assign(new Payment(), { id: 'p1', status: 'confirme', amount_minor: 2500, currency: 'XAF', purpose: 'abonnement', raw });
const inFlight = (refund: object) => confirmed({ refund: { id: 'r1', status: 'inconnu', requested_at: '2026-12-05T10:00:00Z', ...refund } });
const rawRefund = (p: Payment) => (p.raw as { refund: Record<string, unknown> }).refund;

describe('refund: the keep choice is recorded at the first request', () => {
  it('first request: recorded (absent = false), the reason only with the gesture', async () => {
    const a = confirmed();
    await setup(a).svc.refund(user, 'p1', 'Double paiement constate', {}).catch(() => undefined);
    expect(rawRefund(a)).toMatchObject({ keep_subscription: false });
    expect(rawRefund(a)).not.toHaveProperty('keep_reason');
    const b = confirmed();
    await setup(b).svc.refund(user, 'p1', 'Double paiement constate', { keep_subscription: true, keep_reason: 'Geste' }).catch(() => undefined);
    expect(rawRefund(b)).toMatchObject({ keep_subscription: true, keep_reason: 'Geste' });
  });

  it('a retry with only the reason keeps the recorded choice and its reason; the same choice with another reason keeps the recorded reason', async () => {
    const p = inFlight({ keep_subscription: true, keep_reason: 'Geste' });
    p.status = 'remboursement_en_cours';
    await setup(p).svc.refund(user, 'p1', 'Relance', {}).catch(() => undefined);
    expect(rawRefund(p)).toMatchObject({ id: 'r1', keep_subscription: true, keep_reason: 'Geste' });
    const q = inFlight({ keep_subscription: true, keep_reason: 'Geste' });
    q.status = 'remboursement_en_cours';
    await setup(q).svc.refund(user, 'p1', 'Relance', { keep_subscription: true, keep_reason: 'Un autre motif' }).catch(() => undefined);
    expect(rawRefund(q).keep_reason).toBe('Geste');
    const r = inFlight({ keep_subscription: false });
    r.status = 'remboursement_en_cours';
    await setup(r).svc.refund(user, 'p1', 'Relance', { keep_subscription: false }).catch(() => undefined);
    expect(rawRefund(r)).toMatchObject({ keep_subscription: false });
    expect(rawRefund(r)).not.toHaveProperty('keep_reason');
  });

  it('a retry with a DIFFERENT boolean: 409 PAY-REFUND-KEEP-CHANGED with details.recorded, nothing called', async () => {
    const p = inFlight({ keep_subscription: true, keep_reason: 'Geste' });
    p.status = 'remboursement_en_cours';
    const t = setup(p);
    const e = await t.svc.refund(user, 'p1', 'Relance', { keep_subscription: false }).catch((x: unknown) => x);
    expect(e).toMatchObject({ code: 'CONFLICT', extra: { details: { rule: 'PAY-REFUND-KEEP-CHANGED', recorded: { keep_subscription: true, keep_reason: 'Geste' } } } });
    expect(t.provider.refund).not.toHaveBeenCalled();
    const q = inFlight({ keep_subscription: false });
    q.status = 'remboursement_en_cours';
    const f = await setup(q).svc.refund(user, 'p1', 'Relance', { keep_subscription: true, keep_reason: 'Geste' }).catch((x: unknown) => x);
    expect(f).toMatchObject({ extra: { details: { recorded: { keep_subscription: false, keep_reason: null } } } });
  });

  it('confirmed by the aggregator: the effect is applied in the same transaction with the RECORDED choice and kept in raw.refund; a_verifier flags the payment', async () => {
    const p = inFlight({ keep_subscription: true, keep_reason: 'Geste' });
    p.status = 'remboursement_en_cours';
    const t = setup(p, { status: 'rembourse' });
    await t.svc.refund(user, 'p1', 'Relance', {});
    expect(t.billing.refundEffectOnSubscription).toHaveBeenCalledWith(expect.anything(), p, { keep: true, reason: 'Geste' }, user);
    const write = t.updates.find(([sql]) => /subscription_effect/.test(sql))!;
    expect(JSON.parse(write[1][1] as string)).toMatchObject({ kind: 'droits_gardes' });
    expect(write[1][2]).toBe(false);
    const q = inFlight({ keep_subscription: false });
    q.status = 'remboursement_en_cours';
    const u = setup(q, { status: 'rembourse' });
    u.billing.refundEffectOnSubscription.mockResolvedValueOnce({ ...effect, kind: 'a_verifier' });
    await u.svc.refund(user, 'p1', 'Relance', {});
    expect(u.updates.find(([sql]) => /subscription_effect/.test(sql))![1][2]).toBe(true);
  });

  it('m-4: a refund already rembourse, asked again: the same answer without any call; a different keep_subscription is 409 PAY-REFUND-KEEP-CHANGED', async () => {
    const p = confirmed({ refund: { id: 'r1', status: 'rembourse', keep_subscription: true, keep_reason: 'Geste' } });
    p.status = 'rembourse';
    const t = setup(p);
    await expect(t.svc.refund(user, 'p1', 'Relance', { keep_subscription: false })).rejects.toMatchObject({
      extra: { details: { rule: 'PAY-REFUND-KEEP-CHANGED', recorded: { keep_subscription: true, keep_reason: 'Geste' } } },
    });
    await expect(t.svc.refund(user, 'p1', 'Relance', {})).resolves.toBeDefined();
    await expect(t.svc.refund(user, 'p1', 'Relance', { keep_subscription: true, keep_reason: 'Autre' })).resolves.toBeDefined();
    expect(t.provider.refund).not.toHaveBeenCalled();
    // an old refunded row without any refund record: nothing to compare, the plain replay
    const old = confirmed();
    old.status = 'rembourse';
    await expect(setup(old).svc.refund(user, 'p1', 'Relance', { keep_subscription: true, keep_reason: 'x' })).resolves.toBeDefined();
  });

  it('a refund that is not confirmed yet touches no subscription; one already finished by someone else is not applied twice', async () => {
    const pending = setup(confirmed(), { status: 'inconnu' });
    await pending.svc.refund(user, 'p1', 'Double paiement constate', {}).catch(() => undefined);
    expect(pending.billing.refundEffectOnSubscription).not.toHaveBeenCalled();
    const p = confirmed();
    const t = setup(p, { status: 'rembourse' });
    (t.updates as unknown[]).length = 0;
    t.repo.findOne.mockResolvedValue(p);
    await t.svc.refund(user, 'p1', 'Double paiement constate', {});
    expect(t.billing.refundEffectOnSubscription).toHaveBeenCalledTimes(1);
  });
});
