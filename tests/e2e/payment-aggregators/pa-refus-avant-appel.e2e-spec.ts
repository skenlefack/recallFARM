/**
 * PA-01 refus avant tout appel, sans paiement « initie » ; PA-09 arret global (ADR-017 D4, EF-ABO-01 PAY-OPEN).
 * Rend vert : B-04 (routage, refus avant insertion, arret global), B-03 (suspension), I-09 (faux agregateur).
 * PRET A BRANCHER : voir harness.ts (copie a plat dans apps/api/test/). Aucun test saute.
 */
import { Stack, Actor, bootStack, closeStack, admin, payer, createNokash, goLive, routeAll, checkout, sql } from './harness';

let s: Stack;
let a: Actor;
let b: Actor;

beforeAll(async () => {
  s = await bootStack(1);
  a = await admin(s);
  b = await admin(s);
  await createNokash(s, a);
}, 120000);
afterAll(() => closeStack(s));

const paymentsOf = (id: string) => sql(`SELECT status FROM payments WHERE payer_id = $1 ORDER BY created_at`, [id]);

describe('PA-01 : un refus sans appel ne laisse jamais un paiement initie (PAY-OPEN ne bloque pas le payeur)', () => {
  it('mode integration : montant de la formule Pro > plafond par transaction -> 422 PAY-LIMIT, 0 appel sortant, 0 paiement', async () => {
    await goLive(s, a, b, 'integration');
    await routeAll(s, a);
    const p = await payer(s);
    s.sim.reset();
    const r = await checkout(s, p);
    expect(r.status).toBe(422);
    expect(r.body.error.details.rule).toBe('PAY-LIMIT');
    expect(r.body.error.details.max).toEqual({ amount_minor: 1000, currency: 'XAF' });
    expect(s.sim.calls).toHaveLength(0);
    expect(await paymentsOf(p.id)).toEqual([]);
  });

  it('arret global : 422 PAY-SUSPENDED, 0 appel, 0 paiement initie ; apres reprise le MEME payeur paie sans PAY-OPEN', async () => {
    await goLive(s, a, b, 'production');
    const p = await payer(s);
    s.sim.reset();
    await s.http.post('/v1/admin/payment-routing/halt').set(a.h).send({ reason: 'Incident agregateur' }).expect(200);
    const refused = await checkout(s, p);
    expect(refused.status).toBe(422);
    expect(refused.body.error.details.rule).toBe('PAY-SUSPENDED');
    expect(s.sim.calls).toHaveLength(0);
    expect(await paymentsOf(p.id)).toEqual([]);
    await s.http.post('/v1/admin/payment-routing/resume').set(a.h).send({ reason: 'Incident clos' }).expect(200);
    const ok = await checkout(s, p);
    expect(ok.status).toBe(201); // pas de 409 PAY-OPEN : le refus n'a rien laisse d'ouvert
    expect(s.sim.count('payin')).toBe(1);
  });

  it('agregateur suspendu : 422 PAY-SUSPENDED, aucun appel, aucun paiement ouvert ; pas de repli vers un autre agregateur (Q-PAY-18)', async () => {
    const p = await payer(s);
    s.sim.reset();
    await s.http.post('/v1/admin/payment-aggregators/nokash/suspend').set(a.h).send({ reason: 'Controle' }).expect(200);
    const r = await checkout(s, p, { method: 'orange_money' });
    expect(r.status).toBe(422);
    expect(r.body.error.details.rule).toBe('PAY-SUSPENDED');
    expect(s.sim.calls).toHaveLength(0);
    expect(await paymentsOf(p.id)).toEqual([]);
    await s.http.post('/v1/admin/payment-aggregators/nokash/resume').set(a.h).send({ reason: 'Fin controle' }).expect(200);
    expect((await checkout(s, p, { method: 'orange_money' })).status).toBe(201);
  });

  it('disjoncteur ouvert : les nouveaux paiements echouent vite (PAY-SUSPENDED), sans appel et sans repli', async () => {
    const settings = { breaker_window_s: 300, breaker_min_calls: 2, breaker_failure_ratio_pct: 50, breaker_open_s: 120, initiate_budget_s: 25 };
    const cur = await s.http.get('/v1/admin/payment-routing').set(a.h).expect(200);
    await s.http.put('/v1/admin/payment-routing').set(a.h)
      .send({ expected_generation: cur.body.generation, routes: cur.body.routes, settings, reason: 'Disjoncteur court' }).expect(200);
    s.sim.reset();
    s.sim.reply('/trans/api-payin-request/407', { status: 200, body: { status: 'PAYIN_UNKNOW' } }, { status: 200, body: { status: 'PAYIN_UNKNOW' } });
    for (let i = 0; i < 2; i++) await checkout(s, await payer(s)); // deux issues « inconnu » : le disjoncteur s'ouvre
    const before = s.sim.calls.length;
    const p = await payer(s);
    const r = await checkout(s, p);
    expect(r.status).toBe(422);
    expect(r.body.error.details.rule).toBe('PAY-SUSPENDED');
    expect(s.sim.calls.length).toBe(before);
    expect(await paymentsOf(p.id)).toEqual([]);
  });
});

describe('PA-09 : arret global, effet en 2 secondes au plus, sur chaque instance', () => {
  it('halt puis checkout immediat : refuse ; la reponse du halt expose halted et la reprise le leve', async () => {
    const p = await payer(s);
    await s.http.post('/v1/admin/payment-routing/halt').set(a.h).send({ reason: 'Test arret' }).expect(200);
    const t0 = Date.now();
    const r = await checkout(s, p);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.body.error.details.rule).toBe('PAY-SUSPENDED');
    const view = await s.http.get('/v1/admin/payment-routing').set(a.h).expect(200);
    expect(view.body.halted).not.toBeNull();
    await s.http.post('/v1/admin/payment-routing/resume').set(a.h).send({ reason: 'Fin test' }).expect(200);
    expect((await s.http.get('/v1/admin/payment-routing').set(a.h).expect(200)).body.halted).toBeNull();
  });

  it('un administrateur qui n\'est pas platform_admin ne peut ni arreter ni reprendre (403)', async () => {
    const { actor } = await import('./harness');
    const ops = await actor(s, ['ops']);
    await s.http.post('/v1/admin/payment-routing/halt').set(ops.h).send({ reason: 'x y z' }).expect(403);
    await s.http.post('/v1/admin/payment-routing/resume').set(ops.h).send({ reason: 'x y z' }).expect(403);
  });
});
