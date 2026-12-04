/**
 * PA-02 rappel signe a cle JSON dupliquee (`status`) ; PA-03 nom et courriel absents de payments.raw.
 * (ADR-017 D8 X2, D6 N13 ; STRIDE : usurpation, divulgation).
 * Rend vert : I-03 (analyseur unique, 401 sur cle dupliquee a toute profondeur apres decodage), B-08 (keep_fields),
 * B-06 (checkout carte, payer_fields jamais gardes). PRET A BRANCHER : voir harness.ts. Aucun test saute.
 */
import {
  Stack, Actor, bootStack, closeStack, admin, payer, createNokash, goLive, routeAll, checkout, sql,
  nokashHeader, postCallback, mobileValues,
} from './harness';

let s: Stack;
let a: Actor;
let b: Actor;
let secrets: Record<string, string>;

beforeAll(async () => {
  s = await bootStack(1);
  a = await admin(s);
  b = await admin(s);
  await createNokash(s, a);
  secrets = (await goLive(s, a, b, 'production')).secrets;
  await routeAll(s, a);
}, 120000);
afterAll(() => closeStack(s));

async function openPayment(method = 'mtn_momo'): Promise<{ paymentId: string; ref: string; amount: number; phone: string }> {
  const p = await payer(s);
  const r = await checkout(s, p, { method });
  expect(r.status).toBe(201);
  const row = (await sql(`SELECT id, provider_ref, amount_minor::int AS amount FROM payments WHERE id = $1`, [r.body.payment_id]))[0];
  return { paymentId: String(row.id), ref: String(row.provider_ref), amount: Number(row.amount), phone: '237690000002' };
}
const status = async (id: string) => String((await sql(`SELECT status FROM payments WHERE id = $1`, [id]))[0].status);

describe('PA-02 : une cle JSON dupliquee, meme echappee, est refusee avant toute lecture', () => {
  it('reference : un rappel SUCCESS correctement signe confirme le paiement', async () => {
    const o = await openPayment();
    const body = { id: o.ref, amount: o.amount, orderId: o.paymentId, status: 'SUCCESS', phone: o.phone };
    const r = await postCallback(s, JSON.stringify(body), nokashHeader(secrets.i_space_key, mobileValues(body)));
    expect(r.status).toBe(200);
    expect(await status(o.paymentId)).toBe('confirme');
  });

  it('{"status":"FAILED", ..., "st\\u0061tus":"SUCCESS"} signe pour FAILED : 401, le paiement reste en_attente', async () => {
    const o = await openPayment();
    const signed = { id: o.ref, amount: o.amount, orderId: o.paymentId, status: 'FAILED', phone: o.phone };
    const header = nokashHeader(secrets.i_space_key, mobileValues(signed));
    // Octets exacts : la seconde cle s'ecrit `status` (= status apres decodage), valeur SUCCESS.
    const raw = `{"id":"${o.ref}","amount":${o.amount},"orderId":"${o.paymentId}","status":"FAILED","phone":"${o.phone}","st\\u0061tus":"SUCCESS"}`;
    expect(raw).toContain('st\\u0061tus');
    const r = await postCallback(s, raw, header);
    expect(r.status).toBe(401);
    expect(await status(o.paymentId)).toBe('en_attente');
  });

  it('cle dupliquee dans le sens inverse (SUCCESS signe, FAILED ajoute) et a une profondeur > 1 : 401 aussi', async () => {
    const o = await openPayment();
    const signed = { id: o.ref, amount: o.amount, orderId: o.paymentId, status: 'SUCCESS', phone: o.phone };
    const header = nokashHeader(secrets.i_space_key, mobileValues(signed));
    const inverse = `{"id":"${o.ref}","amount":${o.amount},"orderId":"${o.paymentId}","status":"SUCCESS","phone":"${o.phone}","\\u0073tatus":"FAILED"}`;
    expect((await postCallback(s, inverse, header)).status).toBe(401);
    const profond = `{"id":"${o.ref}","amount":${o.amount},"orderId":"${o.paymentId}","status":"SUCCESS","phone":"${o.phone}","meta":{"a":1,"a":2}}`;
    expect((await postCallback(s, profond, header)).status).toBe(401);
    expect(await status(o.paymentId)).toBe('en_attente');
  });

  it('signature absente, fausse, ou calculee avec une autre cle : 401 ; montant modifie apres signature : 401', async () => {
    const o = await openPayment();
    const body = { id: o.ref, amount: o.amount, orderId: o.paymentId, status: 'SUCCESS', phone: o.phone };
    expect((await postCallback(s, JSON.stringify(body), null)).status).toBe(401);
    expect((await postCallback(s, JSON.stringify(body), nokashHeader('x'.repeat(32), mobileValues(body)))).status).toBe(401);
    const altered = { ...body, amount: 1 };
    expect((await postCallback(s, JSON.stringify(altered), nokashHeader(secrets.i_space_key, mobileValues(body)))).status).toBe(401);
    expect(await status(o.paymentId)).toBe('en_attente');
  });

  it('rejeu : le meme rappel signe deux fois est traite une seule fois (dedupe id+status)', async () => {
    const o = await openPayment();
    const body = { id: o.ref, amount: o.amount, orderId: o.paymentId, status: 'SUCCESS', phone: o.phone };
    const h = nokashHeader(secrets.i_space_key, mobileValues(body));
    expect((await postCallback(s, JSON.stringify(body), h)).status).toBe(200);
    expect((await postCallback(s, JSON.stringify(body), h)).status).toBe(200);
    const events = await sql(`SELECT jsonb_array_length(raw->'events') AS n FROM payments WHERE id = $1`, [o.paymentId]);
    expect(Number(events[0].n)).toBe(1);
  });
});

describe('PA-03 : nom et courriel du payeur absents de payments.raw et des journaux', () => {
  it('carte : le nom normalise et le courriel partent a l\'agregateur mais ne sont stockes nulle part', async () => {
    const p = await payer(s);
    s.sim.reset();
    const cur = await s.http.get('/v1/admin/payment-routing').set(a.h).expect(200);
    await s.http.put('/v1/admin/payment-routing').set(a.h).send({
      expected_generation: cur.body.generation, reason: 'Ajout carte',
      routes: [...cur.body.routes, { country: 'CM', method: 'carte', aggregator: 'nokash', priority: 1 }],
    }).expect(200);
    const r = await checkout(s, p, { method: 'carte', payer_name: "Hélène N'Guessan", payer_email: 'serge@gmail.com' });
    expect(r.status).toBe(201);
    expect(r.body.redirect_url).toMatch(/^https:\/\/api\.nokash\.app\//);
    const sent = JSON.parse(s.sim.calls.find((c) => c.path.includes('payin'))!.body);
    expect(sent.user_data.user_name).toBe('Helene N Guessan'); // normalise AU CHECKOUT, puis envoye tel quel
    expect(sent.user_data.user_email).toBe('serge@gmail.com');
    const row = (await sql(`SELECT raw::text AS raw FROM payments WHERE id = $1`, [r.body.payment_id]))[0];
    for (const forbidden of ['Helene', 'Guessan', 'serge@gmail.com', 'gmail']) expect(String(row.raw)).not.toContain(forbidden);
  });

  it('rappel carte avec user_name/user_email : seuls les champs keep_fields (id, orderId, status, amount) sont gardes dans raw.events[].body', async () => {
    const p = await payer(s);
    const r = await checkout(s, p, { method: 'carte', payer_name: 'Awa Diallo', payer_email: 'awa@exemple.com' });
    const row = (await sql(`SELECT id, provider_ref, amount_minor::int AS amount FROM payments WHERE id = $1`, [r.body.payment_id]))[0];
    const body = { id: row.provider_ref, amount: row.amount, orderId: row.id, status: 'SUCCESS', user_name: 'Awa Diallo', user_email: 'awa@exemple.com', phone: '237690000009' };
    const sig = nokashHeader(secrets.i_space_key, [String(row.provider_ref), Number(row.amount), String(row.id), 'SUCCESS', 'Awa Diallo']);
    expect((await postCallback(s, JSON.stringify(body), sig)).status).toBe(200);
    const stored = (await sql(`SELECT raw->'events'->0->'body' AS body, raw::text AS raw FROM payments WHERE id = $1`, [row.id]))[0];
    expect(Object.keys(stored.body as object).sort()).toEqual(['amount', 'id', 'orderId', 'status']);
    for (const forbidden of ['Awa', 'Diallo', 'awa@exemple.com', '237690000009']) expect(String(stored.raw)).not.toContain(forbidden);
  });

  it('nom et courriel absents aussi de audit_log, des journaux de l\'agregateur et des rapports de test', async () => {
    const audit = await sql(`SELECT diff::text AS d FROM audit_log`);
    const journal = await s.http.get('/v1/admin/payment-aggregators/nokash/journal').set(a.h).expect(200);
    const blob = JSON.stringify([audit, journal.body]);
    for (const forbidden of ['Helene N Guessan', 'Awa Diallo', 'serge@gmail.com', 'awa@exemple.com']) expect(blob).not.toContain(forbidden);
  });

  it('courriel « a b@x.y » ou nom absent : 422 VALIDATION_ERROR au checkout carte, aucun appel sortant, aucun paiement', async () => {
    const p = await payer(s);
    s.sim.reset();
    for (const body of [{ payer_name: 'Awa Diallo', payer_email: 'a b@x.y' }, { payer_email: 'awa@exemple.com' }, { payer_name: 'Awa Diallo' }]) {
      const r = await checkout(s, p, { method: 'carte', ...body });
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect(s.sim.calls).toHaveLength(0);
    expect(await sql(`SELECT 1 FROM payments WHERE payer_id = $1`, [p.id])).toEqual([]);
  });
});
