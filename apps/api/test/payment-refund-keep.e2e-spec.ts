/**
 * BE-A02-15 (Q-PAY-29, fragment 0.6.3): the keep_subscription choice is recorded at the first refund request; a retry or a replay with nothing
 * keeps it, with a different boolean is 409 PAY-REFUND-KEEP-CHANGED, with the same choice and another reason keeps the original reason.
 * Simulator provider: its refund is confirmed at once, so a refund "in flight" is a payment left `remboursement_en_cours` by a previous call.
 */
import { randomUUID } from 'crypto';
import { ContractCapture } from './contract-capture';
import { as, bootSecStack, SecStack, Who } from './sec-paiement-boot';

let s: SecStack;
let A: Who;
let n = 0;

beforeAll(async () => {
  s = await bootSecStack();
  A = await s.login('+237690083001', ['platform_admin']);
}, 180_000);
const capture = new ContractCapture('payment-refund-keep');
afterAll(async () => {
  capture.flush();
  await s?.close();
});

/** A subscription payment whose refund is in flight with the choice recorded at the first request. */
async function inFlight(refund: Record<string, unknown>) {
  const payer = await s.login(`+2376900840${String(++n).padStart(2, '0')}`);
  const id = randomUUID();
  await s.db.query(
    `INSERT INTO payments (id, payer_type, payer_id, amount_minor, currency, method, status, paid_at, purpose, plan, period, country, raw)
     VALUES ($1, 'user', $2, 2500, 'XAF', 'orange_money', 'remboursement_en_cours', now(), 'abonnement', 'pro', 'mensuel', 'CM', $3::jsonb)`,
    [id, payer.id, JSON.stringify({ refund: { id: randomUUID(), status: 'inconnu', reason: 'premiere demande', requested_at: new Date().toISOString(), requested_by: A.id, ...refund } })],
  );
  await s.db.query(
    `INSERT INTO subscriptions (account_type, account_id, plan, period, status, started_at, expires_at, grace_until) VALUES ('user', $1, 'pro', 'mensuel', 'actif', now(), now() + interval '40 days', now() + interval '47 days')`,
    [payer.id],
  );
  return { id, payer };
}
/** The response, asserted 200 (with its body in the message when it is not). */
const ok = async <T extends { status: number; body: unknown }>(p: Promise<T>): Promise<T> => {
  const r = await p;
  expect([r.status, r.status === 200 ? null : r.body]).toEqual([200, null]);
  return r;
};
const refund = async (id: string, body: Record<string, unknown>) => capture.keep('post', `/v1/admin/payments/${id}/refund`, await s.http.post(`/v1/admin/payments/${id}/refund`).set(as(A)).send(body));

describe('BE-A02-15: the recorded keep choice', () => {
  it('a retry with only the reason after keep_subscription: true: the rights are KEPT at the confirmation, the choice is shown on the refund', async () => {
    const { id, payer } = await inFlight({ keep_subscription: true, keep_reason: 'Geste commercial' });
    const r = await ok(refund(id, { reason: 'Relance du remboursement' }));
    expect(r.body.status).toBe('rembourse');
    expect(r.body.refund).toMatchObject({ keep_subscription: true, keep_reason: 'Geste commercial' });
    expect(r.body.subscription_effect).toMatchObject({ kind: 'droits_gardes', reason: 'Geste commercial' });
    const cur = (await s.http.get('/v1/subscriptions/current').set(as(payer)).expect(200)).body;
    expect(cur.plan).toBe('pro');
    const view = (await s.http.get(`/v1/admin/payments/${id}`).set(as(A)).expect(200)).body;
    expect(view.refund).toMatchObject({ keep_subscription: true, keep_reason: 'Geste commercial' });
    expect(view.subscription_effect.kind).toBe('droits_gardes');
    // m-4: refunded, asked again with the other choice: 409 PAY-REFUND-KEEP-CHANGED like the manual path; without the field, the same answer
    const changed = await refund(id, { reason: 'Encore une fois', keep_subscription: false });
    expect(changed.status).toBe(409);
    expect(changed.body.error.details).toEqual({ rule: 'PAY-REFUND-KEEP-CHANGED', recorded: { keep_subscription: true, keep_reason: 'Geste commercial' } });
    const replay = await ok(refund(id, { reason: 'Encore une fois' }));
    expect(replay.body.subscription_effect).toEqual(r.body.subscription_effect);
  });

  it('a retry with false after true (and true after false): 409 PAY-REFUND-KEEP-CHANGED with details.recorded; nothing is refunded', async () => {
    const { id } = await inFlight({ keep_subscription: true, keep_reason: 'Geste commercial' });
    const r = await refund(id, { reason: 'Relance du remboursement', keep_subscription: false });
    expect(r.status).toBe(409);
    expect(r.body.error.details).toEqual({ rule: 'PAY-REFUND-KEEP-CHANGED', recorded: { keep_subscription: true, keep_reason: 'Geste commercial' } });
    expect((await s.db.query(`SELECT status FROM payments WHERE id = $1`, [id])).rows[0].status).toBe('remboursement_en_cours');
    const other = await inFlight({ keep_subscription: false });
    const o = await refund(other.id, { reason: 'Relance du remboursement', keep_subscription: true, keep_reason: 'Maintenant un geste' });
    expect(o.status).toBe(409);
    expect(o.body.error.details.recorded).toEqual({ keep_subscription: false, keep_reason: null });
  });

  it('the same choice with another reason: the original reason is kept; a manual replay with the same reference follows the same rule', async () => {
    const { id } = await inFlight({ keep_subscription: true, keep_reason: 'Motif origine' });
    const r = await ok(refund(id, { reason: 'Relance du remboursement', keep_subscription: true, keep_reason: 'Un autre motif' }));
    expect(r.body.refund.keep_reason).toBe('Motif origine');
    expect(r.body.subscription_effect.reason).toBe('Motif origine');
    // manual refund: the first request records the choice; the replay (same reference) without the field answers 200, with a different boolean 409
    const payer = await s.login('+237690085001');
    const mid = randomUUID();
    await s.db.query(
      `INSERT INTO payments (id, payer_type, payer_id, amount_minor, currency, method, status, paid_at, purpose, plan, period, country) VALUES ($1, 'user', $2, 2500, 'XAF', 'orange_money', 'confirme', now(), 'abonnement', 'pro', 'mensuel', 'CM')`,
      [mid, payer.id],
    );
    await s.db.query(`INSERT INTO subscriptions (account_type, account_id, plan, period, status, expires_at, grace_until) VALUES ('user', $1, 'pro', 'mensuel', 'actif', now() + interval '40 days', now() + interval '47 days')`, [payer.id]);
    const body = { reason: 'Rembourse dans la console', external_ref: 'NK-KEEP-1', refunded_on: new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Douala' }).format(new Date()) };
    const first = await s.http.post(`/v1/admin/payments/${mid}/manual-refund`).set(as(A)).send({ ...body, keep_subscription: true, keep_reason: 'Geste' }).expect(200);
    expect(first.body.subscription_effect.kind).toBe('droits_gardes');
    const replay = await s.http.post(`/v1/admin/payments/${mid}/manual-refund`).set(as(A)).send(body).expect(200);
    expect(replay.body.subscription_effect).toEqual(first.body.subscription_effect);
    const changed = capture.keep('post', `/v1/admin/payments/${mid}/manual-refund`, await s.http.post(`/v1/admin/payments/${mid}/manual-refund`).set(as(A)).send({ ...body, keep_subscription: false }));
    expect(changed.status).toBe(409);
    expect(changed.body.error.details).toEqual({ rule: 'PAY-REFUND-KEEP-CHANGED', recorded: { keep_subscription: true, keep_reason: 'Geste' } });
    const sameChoice = await s.http.post(`/v1/admin/payments/${mid}/manual-refund`).set(as(A)).send({ ...body, keep_subscription: true, keep_reason: 'Autre' }).expect(200);
    expect(sameChoice.body.refund.keep_reason).toBe('Geste');
  });
});
