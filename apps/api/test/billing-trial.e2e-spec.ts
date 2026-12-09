/**
 * BB-03 (EF-ABO-01, RG-ABO-01, D-11, ADR-018): GET /v1/plans (the trial of the country, retired plans excluded), checkout during the trial (the paid
 * period starts where the trial ends), refund to read-only (plan_after null, nothing written as `decouverte`), grace from entitlement_policy.grace_days.
 */
import { createHmac, randomUUID } from 'crypto';
import { reloadConfig } from '../src/config';
import { EntitlementsService } from '../src/billing/entitlements.service';
import { loadFragment, makeChecker } from './fragment-contract';
import { as, bootSecStack, SecStack, Who } from './sec-paiement-boot';

const fragment = makeChecker(loadFragment('inscription-essai.openapi.json'));
let s: SecStack;
let ent: EntitlementsService;
let n = 0;
let admin: Who;
const DAY = 86_400_000;

beforeAll(async () => {
  s = await bootSecStack();
  ent = s.app.get(EntitlementsService);
  admin = await s.login('+237691300000', ['platform_admin']);
}, 180_000);
afterAll(async () => {
  delete process.env.TRIAL_ENFORCEMENT;
  reloadConfig();
  await s?.close();
});
const enforce = (v: 'on' | 'off') => {
  process.env.TRIAL_ENFORCEMENT = v;
  reloadConfig();
  ent.invalidateAll();
};
afterEach(() => enforce('off'));

const phone = () => `+23769130${String(++n).padStart(4, '0')}`;
const sub = async (w: Who) => (await s.db.query(`SELECT * FROM subscriptions WHERE account_id = $1`, [w.id])).rows[0];
const trialOf = (w: Who, expiresInMs: number) =>
  s.db.query(
    `INSERT INTO subscriptions (account_type, account_id, plan, period, status, trial_code, started_at, expires_at) VALUES ('user', $1, 'pro', 'mensuel', 'essai', 'essai_standard', now() - interval '1 day', $2)`,
    [w.id, new Date(Date.now() + expiresInMs).toISOString()],
  );
/** Checkout then the signed provider webhook: the payment is confirmed. */
async function pay(w: Who, p: string, plan = 'pro', period: 'monthly' | 'yearly' = 'monthly') {
  const co = await s.http.post('/v1/subscriptions/checkout').set(as(w)).send({ account_type: 'user', account_id: w.id, plan, period, method: 'orange_money', phone: p });
  expect(co.status).toBe(201);
  const payload = JSON.stringify({ payment_id: co.body.payment_id, status: 'confirme' });
  const sig = createHmac('sha256', 'e2e-webhook-secret').update(payload).digest('hex');
  const wh = await s.http.post('/v1/payments/webhook').set('content-type', 'application/json').set('x-signature', sig).send(payload);
  expect([wh.status, wh.body.status]).toEqual([200, 'confirme']);
  return co.body.payment_id as string;
}
const addMonth = (d: Date): string => {
  const x = new Date(d);
  x.setUTCMonth(x.getUTCMonth() + 1);
  return x.toISOString();
};

describe('GET /v1/plans', () => {
  it('carries the trial of the country from the packs (conform to TrialOfferView) and no retired plan, in plans[] and data[]', async () => {
    const r = await s.http.get('/v1/plans?country=CM').expect(200);
    expect(fragment.errors(r.body.trial, 'TrialOfferView')).toEqual([]);
    expect(r.body.trial).toMatchObject({ code: 'essai_standard', plan: 'pro', duration_days: 5, quotas: { sms_per_month: 10, farms: 1, cameras: 0 }, label: 'Essai gratuit 5 jours' });
    expect(r.body.trial.features).toContain('certificat_qr');
    expect(r.body.plans.map((p: { code: string }) => p.code)).toEqual(['pro', 'structure', 'institution']);
    expect(r.body.data.map((p: { code: string }) => p.code)).toEqual(['pro', 'structure', 'institution']);
    expect(JSON.stringify(r.body)).not.toContain('decouverte');
  });

  it('a retired plan cannot be bought', async () => {
    const p = phone();
    const w = await s.login(p);
    const co = await s.http.post('/v1/subscriptions/checkout').set(as(w)).send({ account_type: 'user', account_id: w.id, plan: 'decouverte', period: 'monthly', method: 'orange_money', phone: p });
    expect(co.status).toBe(422);
  });
});

describe('checkout during the trial', () => {
  it('same plan: the paid month starts at the END of the trial (no day lost), the grace is the policy one (7 days), status actif, the trial row becomes the paid subscription', async () => {
    const p = phone();
    const w = await s.login(p);
    await trialOf(w, 4 * DAY);
    const before = await sub(w);
    await pay(w, p);
    const after = await sub(w);
    expect(after).toMatchObject({ status: 'actif', plan: 'pro', period: 'mensuel' });
    expect(new Date(after.expires_at).toISOString()).toBe(addMonth(new Date(before.expires_at)));
    expect((new Date(after.grace_until).getTime() - new Date(after.expires_at).getTime()) / DAY).toBe(7);
    // the paid period is dated from the payment, not from the trial start
    expect(new Date(after.started_at).getTime()).toBeGreaterThan(new Date(before.started_at).getTime() + DAY / 2);
    const c = (await s.http.get('/v1/subscriptions/current').set(as(w)).expect(200)).body;
    expect(fragment.errors(c, 'CurrentSubscriptionV2View')).toEqual([]);
    expect(c).toMatchObject({ status: 'actif', plan: 'pro', period: 'mensuel', price: { amount_minor: 2500, currency: 'XAF' } });
    expect(c.entitlements).toMatchObject({ status: 'actif', trial: null, quotas: { sms_per_month: 60, farms: 3, cameras: 2 } });
  });

  it('an ended trial: the paid month starts now; and under enforcement the account writes again AT ONCE (cache invalidated at payment)', async () => {
    const p = phone();
    const w = await s.login(p);
    await s.db.query(`UPDATE users SET phone_verified_at = now() WHERE id = $1`, [w.id]);
    const farmId = randomUUID();
    await s.http.post('/v1/farms').set(as(w)).send({ id: farmId, name: 'Ferme', speculations: ['volaille'], country: 'CM' }).expect(201);
    await trialOf(w, -DAY);
    enforce('on');
    const write = () => s.http.post(`/v1/farms/${farmId}/daily-logs`).set(as(w)).send({ id: randomUUID(), log_date: '2026-12-01' });
    expect([(await write()).status, (await write()).body.error?.details?.rule]).toEqual([403, 'SUB-READ-ONLY']); // cache warm
    const t0 = Date.now();
    await pay(w, p);
    const after = await sub(w);
    expect(new Date(after.expires_at).getTime()).toBeGreaterThanOrEqual(new Date(addMonth(new Date(t0))).getTime() - 5000);
    expect((await write()).body.error?.details?.rule).not.toBe('SUB-READ-ONLY');
  });

  it('another plan during the trial: the new plan applies now (the trial is replaced)', async () => {
    const p = phone();
    const w = await s.login(p);
    await trialOf(w, 4 * DAY);
    const t0 = Date.now();
    await pay(w, p, 'structure');
    const after = await sub(w);
    expect(after).toMatchObject({ status: 'actif', plan: 'structure' });
    expect(new Date(after.expires_at).getTime()).toBeLessThan(t0 + 32 * DAY);
  });
});

describe('refund to read-only (subscription_effect retour_gratuit)', () => {
  const refund = (id: string) => s.http.post(`/v1/admin/payments/${id}/refund`).set(as(admin)).send({ reason: 'Remboursement de test' });

  it('nothing left: plan_after null, the subscription ends now, no plan `decouverte` written anywhere; read-only under enforcement, free plan view while it is off', async () => {
    const p = phone();
    const w = await s.login(p);
    const id = await pay(w, p);
    // the paid month is the only right: it is refunded, nothing is left
    await s.db.query(`UPDATE subscriptions SET expires_at = now() + interval '10 days', grace_until = now() + interval '17 days' WHERE account_id = $1`, [w.id]);
    const r = await refund(id);
    expect(r.status).toBe(200);
    expect(r.body.subscription_effect).toMatchObject({ kind: 'retour_gratuit', rights_until: null, plan_after: null });
    expect(JSON.stringify(await s.db.query(`SELECT * FROM audit_log WHERE entity = 'subscription'`).then((x) => x.rows))).not.toContain('decouverte');
    const row = await sub(w);
    expect(row.plan).toBe('pro');
    expect(new Date(row.grace_until).getTime() - new Date(row.expires_at).getTime()).toBe(0);
    // off: the former visible behaviour; on: read-only, the plan of the last right
    expect((await s.http.get('/v1/me').set(as(w))).body.entitlements).toMatchObject({ status: 'gratuit', read_only: false });
    enforce('on');
    expect((await s.http.get('/v1/me').set(as(w))).body.entitlements).toMatchObject({ status: 'lecture_seule', read_only: true, read_only_reason: 'abonnement_termine', plan: 'pro' });
  });

  it('paid during the trial (BB-06 a): the refund gives the trial back as it was (status essai, its end, no grace), not a paid grace after it', async () => {
    const p = phone();
    const w = await s.login(p);
    await trialOf(w, 4 * DAY);
    const trial = await sub(w);
    const id = await pay(w, p);
    const r = await refund(id);
    expect(r.status).toBe(200);
    expect(r.body.subscription_effect).toMatchObject({ kind: 'droits_retires_jusqu_au', rights_until: new Date(trial.expires_at).toISOString(), plan_after: 'pro' });
    const row = await sub(w);
    expect(row).toMatchObject({ status: 'essai', trial_code: 'essai_standard', grace_until: null, price_minor: null, currency: null });
    expect(new Date(row.expires_at).toISOString()).toBe(new Date(trial.expires_at).toISOString());
    const c = (await s.http.get('/v1/subscriptions/current').set(as(w)).expect(200)).body;
    expect(fragment.errors(c, 'CurrentSubscriptionV2View')).toEqual([]);
    expect(c.entitlements).toMatchObject({ status: 'essai', grace_until: null });
  });

  it('rights remain: the period is subtracted and a new grace of grace_days (7) follows', async () => {
    const p = phone();
    const w = await s.login(p);
    const id = await pay(w, p);
    await s.db.query(`UPDATE subscriptions SET expires_at = now() + interval '70 days' WHERE account_id = $1`, [w.id]);
    const r = await refund(id);
    expect(r.body.subscription_effect.kind).toBe('droits_retires_jusqu_au');
    const row = await sub(w);
    expect((new Date(row.grace_until).getTime() - new Date(row.expires_at).getTime()) / DAY).toBe(7);
  });
});
