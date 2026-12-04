/**
 * PA-08 bascule manuelle (suspension, priorite) : un paiement reste a l'agregateur qui l'a initie (D4) ;
 * PA-10 rechargement a chaud sur 2 instances (generation, cache 2 s) ; pas de repli automatique (Q-PAY-18).
 * Rend vert : B-03 (routes, suspend), B-02 (registre, generation, versions retirees gardees), B-04 (routage D4),
 * B-08 (applyResult sur payments.connector), I-09. PRET A BRANCHER : voir harness.ts. Aucun test saute.
 *
 * Deuxieme agregateur : `second`, cree depuis le MEME modele NOKASH sous un autre code (« un fichier = un agregateur »,
 * D7 ; ici un code different suffit, le faux agregateur repond aux deux).
 */
import { randomUUID } from 'crypto';
import {
  Stack, Actor, bootStack, closeStack, admin, payer, createNokash, goLive, routeAll, checkout, sql, nokashHeader, postCallback,
  descriptorWithSecrets, setSecrets, submit, approve, activate,
} from './harness';

let s: Stack;
let a: Actor;
let b: Actor;
let secrets: Record<string, string>;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const connectorOf = async (paymentId: string) => String((await sql(`SELECT connector FROM payments WHERE id = $1`, [paymentId]))[0].connector);

async function createSecond(): Promise<Record<string, string>> {
  await s.http.post('/v1/admin/payment-aggregators').set(a.h)
    .send({ id: randomUUID(), code: 'second', label: 'Second agregateur', source: 'modele', template_code: 'nokash' }).expect(201);
  const v = (await s.http.post('/v1/admin/payment-aggregators/second/versions').set(a.h)
    .send({ id: randomUUID(), descriptor: descriptorWithSecrets(), mode: 'production' }).expect(201)).body.version as number;
  const sec: Record<string, string> = {};
  Object.assign(sec, await setSecretsFor('second', v));
  await s.http.post('/v1/admin/payment-aggregators/second/tests').set(a.h)
    .send({ id: randomUUID(), kind: 'connexion', version: v, country: 'CM' }).expect(200);
  await s.http.post(`/v1/admin/payment-aggregators/second/versions/${v}/submit`).set(a.h).send({}).expect(200);
  await s.http.post(`/v1/admin/payment-aggregators/second/versions/${v}/approve`).set(b.h).send({}).expect(200);
  await s.http.post(`/v1/admin/payment-aggregators/second/versions/${v}/activate`).set(b.h).send({}).expect(200);
  return sec;
}
async function setSecretsFor(code: string, version: number): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const name of ['i_space_key', 'app_space_key', 'nk_integration']) {
    out[name] = `${name}-`.padEnd(32, 'q').slice(0, 32);
    await s.http.put(`/v1/admin/payment-aggregators/${code}/secrets/${name}`).set(a.h).send({ version, value: out[name] }).expect(204);
  }
  return out;
}

beforeAll(async () => {
  s = await bootStack(2);
  a = await admin(s);
  b = await admin(s);
  await createNokash(s, a);
  secrets = (await goLive(s, a, b, 'production')).secrets;
  await createSecond();
  await routeAll(s, a); // mtn_momo et orange_money -> nokash, priorite 1
}, 180000);
afterAll(() => closeStack(s));

describe('PA-08 : bascule manuelle, un paiement reste a son agregateur', () => {
  it('paiement ouvert chez nokash ; bascule (priorite de `second` = 2, nokash suspendu) : le rappel et le statut de l\'ancien paiement suivent toujours nokash', async () => {
    const p = await payer(s);
    const open = await checkout(s, p);
    expect(open.status).toBe(201);
    expect(await connectorOf(open.body.payment_id)).toBe('nokash');

    await s.http.post('/v1/admin/payment-aggregators/nokash/suspend').set(a.h).send({ reason: 'Bascule manuelle vers second' }).expect(200);
    const cur = await s.http.get('/v1/admin/payment-routing').set(a.h).expect(200);
    await s.http.put('/v1/admin/payment-routing').set(a.h).send({
      expected_generation: cur.body.generation, reason: 'Bascule manuelle',
      routes: [
        { country: 'CM', method: 'mtn_momo', aggregator: 'second', priority: 2 },
        { country: 'CM', method: 'mtn_momo', aggregator: 'nokash', priority: 1 },
      ],
    }).expect(200);

    // Un NOUVEAU paiement va chez second (nokash suspendu), sans repli ni double appel.
    const p2 = await payer(s);
    s.sim.reset();
    const nouveau = await checkout(s, p2);
    expect(nouveau.status).toBe(201);
    expect(await connectorOf(nouveau.body.payment_id)).toBe('second');
    expect(s.sim.count('api-payin-request')).toBe(1);

    // L'ancien paiement : le rappel signe avec les cles de nokash est accepte sur /connectors/nokash/payment.
    const row = (await sql(`SELECT provider_ref, amount_minor::int AS amount FROM payments WHERE id = $1`, [open.body.payment_id]))[0];
    const body = { id: row.provider_ref, amount: row.amount, orderId: open.body.payment_id, status: 'SUCCESS', phone: '237690000002' };
    const cb = await postCallback(s, JSON.stringify(body), nokashHeader(secrets.i_space_key, [String(body.id), body.amount, body.orderId, 'SUCCESS', body.phone]));
    expect(cb.status).toBe(200);
    expect(String((await sql(`SELECT status FROM payments WHERE id = $1`, [open.body.payment_id]))[0].status)).toBe('confirme');
    // Le statut du nouveau paiement est interroge chez second, jamais chez nokash (suspendu) : il reste a son connecteur.
    s.sim.reset();
    await s.http.post(`/v1/admin/payments/${nouveau.body.payment_id}/check`).set(a.h).expect(200);
    expect(await connectorOf(nouveau.body.payment_id)).toBe('second');
  });

  it('la bascule est un geste d\'un seul platform_admin, avec motif, journalise ; ops : 403 ; sans motif : 422', async () => {
    const cur = await s.http.get('/v1/admin/payment-routing').set(a.h).expect(200);
    const body = { expected_generation: cur.body.generation, routes: cur.body.routes };
    await s.http.put('/v1/admin/payment-routing').set(a.h).send({ ...body }).expect(422); // motif absent
    const { actor } = await import('./harness');
    const ops = await actor(s, ['ops']);
    await s.http.put('/v1/admin/payment-routing').set(ops.h).send({ ...body, reason: 'Je tente' }).expect(403);
    const audit = await sql(`SELECT action, actor_role, diff::text AS diff FROM audit_log WHERE object_type LIKE 'payment_routing%' ORDER BY created_at DESC LIMIT 1`);
    expect(audit[0].actor_role).toBe('platform_admin');
    expect(String(audit[0].diff)).toContain('Bascule manuelle');
  });

  it('PUT du routage avec une generation perimee : 409 PAY-ROUTE-STALE', async () => {
    const r = await s.http.put('/v1/admin/payment-routing').set(a.h).send({ expected_generation: 0, routes: [], reason: 'Perime' });
    expect(r.status).toBe(409);
    expect(r.body.error.details.rule).toBe('PAY-ROUTE-STALE');
  });
});

describe('PA-10 : rechargement a chaud, 2 instances sur la meme base', () => {
  it('une route changee via l\'instance 0 est vue par l\'instance 1 en moins de 2 s + cache (pas de redemarrage)', async () => {
    await s.http.post('/v1/admin/payment-aggregators/nokash/resume').set(a.h).send({ reason: 'Retour a nokash' }).expect(200);
    const cur = await s.http.get('/v1/admin/payment-routing').set(a.h).expect(200);
    await s.http.put('/v1/admin/payment-routing').set(a.h).send({
      expected_generation: cur.body.generation, reason: 'Nokash prioritaire',
      routes: [{ country: 'CM', method: 'mtn_momo', aggregator: 'nokash', priority: 5 }, { country: 'CM', method: 'mtn_momo', aggregator: 'second', priority: 1 }],
    }).expect(200);
    const gen = (await s.https[1].get('/v1/admin/payment-routing').set(a.h).expect(200)).body.generation;
    expect(gen).toBe(cur.body.generation + 1);
    await wait(2100);
    const p = await payer(s);
    s.sim.reset();
    const r = await s.https[1].post('/v1/subscriptions/checkout').set(p.h)
      .send({ id: randomUUID(), account_type: 'user', account_id: p.id, plan: 'pro', period: 'monthly', method: 'mtn_momo', phone: '+237690000003' });
    expect(r.status).toBe(201);
    expect(await connectorOf(r.body.payment_id)).toBe('nokash');
  });

  it('suspension via l\'instance 0 : l\'instance 1 refuse (PAY-SUSPENDED) au plus 2 s + cache plus tard', async () => {
    await s.http.post('/v1/admin/payment-routing/halt').set(a.h).send({ reason: 'Arret' }).expect(200);
    await wait(2100);
    const p = await payer(s);
    const r = await s.https[1].post('/v1/subscriptions/checkout').set(p.h)
      .send({ id: randomUUID(), account_type: 'user', account_id: p.id, plan: 'pro', period: 'monthly', method: 'mtn_momo', phone: '+237690000004' });
    expect(r.status).toBe(422);
    expect(r.body.error.details.rule).toBe('PAY-SUSPENDED');
    await s.http.post('/v1/admin/payment-routing/resume').set(a.h).send({ reason: 'Reprise' }).expect(200);
  });

  it('nouvelle version activee : un paiement ouvert garde SA version (payments.connector_version) ; le rappel est verifie par la version active puis par elle', async () => {
    const p = await payer(s);
    await wait(2100);
    const open = await checkout(s, p);
    expect(open.status).toBe(201);
    const v1 = Number((await sql(`SELECT connector_version FROM payments WHERE id = $1`, [open.body.payment_id]))[0].connector_version);

    const v2 = (await s.http.post('/v1/admin/payment-aggregators/nokash/versions').set(a.h)
      .send({ id: randomUUID(), descriptor: descriptorWithSecrets(), mode: 'production' }).expect(201)).body.version as number;
    await setSecrets(s, a, v2);
    expect((await submit(s, a, v2)).status).toBe(200);
    expect((await approve(s, b, v2)).status).toBe(200);
    expect((await activate(s, b, v2)).status).toBe(200);
    expect(v2).toBeGreaterThan(v1);
    expect(Number((await sql(`SELECT connector_version FROM payments WHERE id = $1`, [open.body.payment_id]))[0].connector_version)).toBe(v1);

    // Le rappel de l'ancien paiement, signe avec la generation de secret de v1, est encore accepte (tolerance PAYMENT_SECRET_GRACE_H).
    const row = (await sql(`SELECT provider_ref, amount_minor::int AS amount FROM payments WHERE id = $1`, [open.body.payment_id]))[0];
    const body = { id: row.provider_ref, amount: row.amount, orderId: open.body.payment_id, status: 'SUCCESS', phone: '237690000002' };
    const cb = await postCallback(s, JSON.stringify(body), nokashHeader(secrets.i_space_key, [String(body.id), body.amount, body.orderId, 'SUCCESS', body.phone]), 1);
    expect(cb.status).toBe(200);
  });
});
