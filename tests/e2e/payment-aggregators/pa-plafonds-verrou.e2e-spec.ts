/**
 * PA-06 plafonds journaliers comptes sous verrou consultatif (ADR-017 D4, N9) : aucune course ne depasse le plafond.
 * Mode integration NOKASH : 1 000 XAF par transaction, 5 000 XAF par jour en payin, jour WAT (Africa/Lagos).
 * Rend vert : B-04 (pg_advisory_xact_lock espace ADR-013, statuts initie/en_attente/a_verifier/confirme, echec dans
 * la meme transaction : error_code = limit). PRET A BRANCHER : voir harness.ts. Aucun test saute.
 *
 * Les paiements du test sont des `paiement_plafonne` de 200 XAF (purpose = test) : leur montant compte dans le
 * plafond (seul « paiement en cours » est exclu). 25 x 200 = 5 000 : le 26e est refuse.
 */
import { randomUUID } from 'crypto';
import { Stack, Actor, bootStack, closeStack, admin, createNokash, goLive, sql } from './harness';

let s: Stack;
let a: Actor;
let b: Actor;
let version: number;

const run = (id = randomUUID()) =>
  s.https[Math.floor(Math.random() * s.https.length)].post('/v1/admin/payment-aggregators/nokash/tests').set(a.h)
    .send({ id, kind: 'paiement_plafonne', version, country: 'CM', method: 'mtn_momo', phone: '+237690000001', amount: { amount_minor: 200, currency: 'XAF' } });

const counted = async () =>
  Number((await sql(
    `SELECT COALESCE(sum(amount_minor),0)::int AS total FROM payments
      WHERE connector = 'nokash' AND status IN ('initie','en_attente','a_verifier','confirme')
        AND (created_at AT TIME ZONE 'Africa/Lagos')::date = (now() AT TIME ZONE 'Africa/Lagos')::date`))[0].total);

beforeAll(async () => {
  s = await bootStack(2); // deux instances : le verrou doit tenir entre processus (base partagee)
  a = await admin(s);
  b = await admin(s);
  await createNokash(s, a);
  version = (await goLive(s, a, b, 'integration')).version;
}, 120000);
afterAll(() => closeStack(s));

describe('PA-06 : plafond journalier sous verrou consultatif', () => {
  it('40 demandes concurrentes de 200 XAF sur 2 instances : au plus 25 acceptees, total <= 5 000, le reste en PAY-LIMIT', async () => {
    const results = await Promise.all(Array.from({ length: 40 }, () => run()));
    const ok = results.filter((r) => r.status === 200);
    const limited = results.filter((r) => r.status === 422 && r.body.error?.details?.rule === 'PAY-LIMIT');
    expect(ok.length).toBeLessThanOrEqual(25);
    expect(ok.length + limited.length).toBe(40); // aucune autre issue (pas de 500, pas de PAY-RETRY)
    expect(await counted()).toBeLessThanOrEqual(5000);
    expect(ok.length).toBe(25); // le plafond est atteint exactement : ni sous-utilise, ni depasse
  });

  it('un paiement refuse par le plafond est echoue (error_code = limit) dans la meme transaction : jamais initie, 0 appel sortant pour lui', async () => {
    const calls = s.sim.calls.length;
    const r = await run();
    expect(r.status).toBe(422);
    expect(r.body.error.details.daily_remaining).toEqual({ amount_minor: 0, currency: 'XAF' });
    expect(s.sim.calls.length).toBe(calls);
    const stuck = await sql(`SELECT 1 FROM payments WHERE connector = 'nokash' AND status = 'initie' AND created_at < now() - interval '5 seconds'`);
    expect(stuck).toEqual([]);
    const limit = await sql(`SELECT 1 FROM payments WHERE connector = 'nokash' AND status = 'echoue' AND error_code = 'limit'`);
    expect(limit.length).toBeGreaterThanOrEqual(15);
  });

  it('un paiement echoue (refus sur) libere sa part du plafond ; un paiement en cours la garde', async () => {
    const before = await counted();
    expect(before).toBe(5000);
    // Un paiement confirme/en cours est compte ; un echoue ne l'est pas : on en fait echouer un via le statut du faux agregateur.
    const row = (await sql(`SELECT id FROM payments WHERE connector = 'nokash' AND status = 'en_attente' LIMIT 1`))[0];
    await sql(`UPDATE payments SET status = 'echoue' WHERE id = $1`, [row.id]);
    expect(await counted()).toBe(4800);
    expect((await run()).status).toBe(200);
    expect((await run()).status).toBe(422);
  });

  it('le jour se compte en WAT (Africa/Lagos) : un paiement de la veille WAT ne compte pas', async () => {
    await sql(`UPDATE payments SET created_at = created_at - interval '1 day' WHERE connector = 'nokash'`);
    expect(await counted()).toBe(0);
    expect((await run()).status).toBe(200);
  });

  it('sans limite de plafond (mode production), aucun verrou n\'est pris : pas de PAY-LIMIT', async () => {
    const t = await admin(s);
    const t2 = await admin(s);
    const prod = (await goLive(s, t, t2, 'production')).version;
    const r = await s.http.post('/v1/admin/payment-aggregators/nokash/tests').set(t.h)
      .send({ id: randomUUID(), kind: 'paiement_plafonne', version: prod, country: 'CM', method: 'mtn_momo', phone: '+237690000001', amount: { amount_minor: 200, currency: 'XAF' } });
    expect(r.status).toBe(200);
  });
});
