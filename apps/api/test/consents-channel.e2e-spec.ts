/**
 * BE-04bis (EF-CON-01, inscription-essai 0.5.0, x-changes-to-existing « POST /v1/me/consents ») : le canal `web` n'est ecrit que par le serveur
 * (POST /v1/auth/email/verify, prouve par signup.e2e-spec.ts « consentements channel web ») ; un client qui le declare a POST /v1/me/consents
 * recoit 422 VALIDATION_ERROR sur `channel` et rien n'est enregistre. Reponses validees contre apps/api/openapi.json.
 */
import { randomUUID } from 'crypto';
import { check, response } from './openapi-contract';
import { as, bootSecStack, SecStack, Who } from './sec-paiement-boot';

let s: SecStack;
let w: Who;
const base = { scope: 'messages_sms', granted: true, text_version: '2026-10' };
const stored = async (id: string) => (await s.db.query(`SELECT channel FROM consents WHERE id = $1`, [id])).rows;

beforeAll(async () => {
  s = await bootSecStack();
  w = await s.login('+237691600001');
}, 180_000);
afterAll(async () => {
  await s?.close();
});

describe('POST /v1/me/consents : canal declare par le client (BE-04bis)', () => {
  it('nominal : channel app -> 201, ligne enregistree avec ce canal, reponse conforme a ConsentView', async () => {
    const id = randomUUID();
    const r = await s.http.post('/v1/me/consents').set(as(w)).send({ ...base, id, channel: 'app' }).expect(201);
    expect(r.body).toMatchObject({ id, channel: 'app', scope: 'messages_sms', granted: true });
    expect(check(r.body, response('/v1/me/consents', 'post', '201'))).toEqual([]);
    expect(await stored(id)).toEqual([{ channel: 'app' }]);
  });

  it.each(['ussd', 'agent'])('nominal : channel %s accepte', async (channel) => {
    const id = randomUUID();
    await s.http.post('/v1/me/consents').set(as(w)).send({ ...base, id, channel }).expect(201);
    expect(await stored(id)).toEqual([{ channel }]);
  });

  it('canal absent : 201, canal app par defaut', async () => {
    const id = randomUUID();
    await s.http.post('/v1/me/consents').set(as(w)).send({ ...base, id }).expect(201);
    expect(await stored(id)).toEqual([{ channel: 'app' }]);
  });

  it('validation : channel web -> 422 VALIDATION_ERROR fields.channel, rien enregistre', async () => {
    const id = randomUUID();
    const r = await s.http.post('/v1/me/consents').set(as(w)).send({ ...base, id, channel: 'web' }).expect(422);
    expect(r.body.error.code).toBe('VALIDATION_ERROR');
    expect(Object.keys(r.body.error.fields)).toEqual(['channel']);
    expect(await stored(id)).toEqual([]);
  });

  it('autorisation : sans jeton -> 401, rien enregistre', async () => {
    const id = randomUUID();
    const r = await s.http.post('/v1/me/consents').send({ ...base, id, channel: 'app' }).expect(401);
    expect(r.body.error.code).toBe('UNAUTHENTICATED');
    expect(await stored(id)).toEqual([]);
  });

  it('lecture : une ligne web ecrite par le serveur reste lisible (GET /v1/me/consents la rend avec channel web)', async () => {
    const id = randomUUID();
    await s.db.query(
      `INSERT INTO consents (id, user_id, scope, granted, text_version, granted_at, channel) VALUES ($1, $2, 'cgu_confidentialite', true, '2026-10', now(), 'web')`,
      [id, w.id],
    );
    const r = await s.http.get('/v1/me/consents').set(as(w)).expect(200);
    expect(r.body.data.find((c: { id: string }) => c.id === id)).toMatchObject({ channel: 'web' });
    expect(check(r.body, response('/v1/me/consents', 'get', '200'))).toEqual([]);
  });
});
