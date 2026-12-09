/**
 * BE-13 (EF-ANA-01, docs/contracts/analytique-usage.openapi.json 0.1.0) sur une pile reelle : POST /v1/analytics/events (catalogue ferme
 * des evenements et de leurs props, lot refuse en entier, 403 ANALYTICS-OPT-OUT controle AVANT la validation, une requete multi-lignes,
 * device_id_hash ignore) et PATCH /v1/me analytics_opt_out (audit du champ seulement). Reponses validees contre le fragment.
 * Hors lecture seule : l'exception de PATCH /v1/me pour analytics_opt_out en lecture seule est BB-07 (autre tache), non testee ici.
 */
import { DataSource } from 'typeorm';
import { loadFragment, makeChecker } from './fragment-contract';
import { as, bootSecStack, SecStack, Who } from './sec-paiement-boot';

const fragment = makeChecker(loadFragment('analytique-usage.openapi.json'));
const TS = '2026-12-09T08:00:00Z';
const ev = (name: string, props?: Record<string, unknown>) => ({ name, ts: TS, ...(props ? { props } : {}) });
let s: SecStack;
let n = 0;
const phone = () => `+23769170${String(++n).padStart(4, '0')}`;

/** One valid event of each name of the catalogue, with every prop it accepts. */
const FULL = [
  ev('screen_view', { screen: 'E50' }),
  ev('reminder_confirmed', { channel: 'ussd', offline: true }),
  ev('reminder_snoozed', { days: 7 }),
  ev('login', { method: 'password' }),
  ev('signup'),
  ev('animal_added', { offline: false }),
  ev('batch_created', { offline: true }),
  ev('health_event_created', { offline: true }),
  ev('sale_recorded', { offline: false }),
  ev('sync_completed', { pushed: 3, pulled: 10, held: 0, duration_ms: 1200 }),
  ev('subscription_started', { trial: true }),
  ev('app_opened', { cold: true }),
  ev('app_backgrounded', {}),
];

const post = (w: Who | null, body: unknown) => {
  const r = s.http.post('/v1/analytics/events');
  return (w ? r.set(as(w)) : r).send(body as object);
};
const rows = async (w: Who) => (await s.db.query(`SELECT name, device_id_hash, props FROM analytics_events WHERE user_id = $1 ORDER BY name`, [w.id])).rows;
const refusedWhole = async (w: Who, body: unknown, field: string) => {
  const r = await post(w, body);
  expect([r.status, r.body.error?.code]).toEqual([422, 'VALIDATION_ERROR']);
  expect(Object.keys(r.body.error.fields)).toContain(field);
  expect(fragment.errors(r.body, 'ErrorView')).toEqual([]);
  expect(await rows(w)).toEqual([]);
};

beforeAll(async () => {
  s = await bootSecStack();
}, 180_000);
afterAll(async () => {
  await s?.close();
});
afterEach(() => jest.restoreAllMocks());

describe('POST /v1/analytics/events', () => {
  it('nominal : un evenement de chaque nom avec toutes ses props -> 202 accepted 13, device_id_hash ignore (jamais ecrit)', async () => {
    const w = await s.login(phone());
    const r = await post(w, { device_id_hash: 'h-ancienne-app', events: FULL }).expect(202);
    expect(r.body).toEqual({ accepted: 13 });
    expect(fragment.errors(r.body, 'AnalyticsAcceptedView')).toEqual([]);
    const stored = await rows(w);
    expect(stored).toHaveLength(13);
    expect(stored.every((x: { device_id_hash: string | null }) => x.device_id_hash === null)).toBe(true);
    expect(stored.find((x: { name: string }) => x.name === 'sync_completed').props).toEqual({ pushed: 3, pulled: 10, held: 0, duration_ms: 1200 });
    expect(stored.find((x: { name: string }) => x.name === 'signup').props).toEqual({});
  });

  it('lot de 200 : une seule requete INSERT multi-lignes', async () => {
    const w = await s.login(phone());
    const spy = jest.spyOn(s.app.get(DataSource), 'query');
    await post(w, { events: Array.from({ length: 200 }, () => ev('app_backgrounded')) }).expect(202);
    expect(spy.mock.calls.filter(([sql]) => /INSERT INTO analytics_events/.test(String(sql)))).toHaveLength(1);
    expect(await rows(w)).toHaveLength(200);
  });

  it('autorisation : sans jeton -> 401, rien enregistre', async () => {
    const r = await post(null, { events: FULL }).expect(401);
    expect(r.body.error.code).toBe('UNAUTHENTICATED');
    expect(fragment.errors(r.body, 'ErrorView')).toEqual([]);
  });

  describe('validation : lot refuse en ENTIER (422), rien enregistre', () => {
    let w: Who;
    beforeAll(async () => {
      w = await s.login(phone());
    });

    it('cle de props inconnue dans un seul evenement d un lot valide', () =>
      refusedWhole(w, { events: [ev('signup'), ev('login', { method: 'password', phone: '+237690000001' })] }, 'events[1].props.phone'));
    it('nom hors catalogue', () => refusedWhole(w, { events: [ev('app_opened'), ev('page_view')] }, 'events[1].name'));
    it('compteur hors borne', () => refusedWhole(w, { events: [ev('reminder_snoozed', { days: 61 })] }, 'events[0].props.days'));
    it('texte libre a la place d un code', () => refusedWhole(w, { events: [ev('screen_view', { screen: 'Accueil' })] }, 'events[0].props.screen'));
    it('evenement sans props qui en porte une', () => refusedWhole(w, { events: [ev('signup', { source: 'x' })] }, 'events[0].props.source'));
    it('valeur d ensemble ferme inconnue', () => refusedWhole(w, { events: [ev('reminder_confirmed', { channel: 'email' })] }, 'events[0].props.channel'));
    it('props non objet', () => refusedWhole(w, { events: [{ name: 'signup', ts: TS, props: ['x'] }] }, 'events[0].props'));
    it('ts sans heure', () => refusedWhole(w, { events: [{ name: 'signup', ts: '2026-12-09' }] }, 'events[0].ts'));
    it('cle d evenement hors schema', () => refusedWhole(w, { events: [{ ...ev('signup'), user: 'x' }] }, 'events[0].user'));
    it('lot vide', () => refusedWhole(w, { events: [] }, 'events'));
    it('201 evenements', () => refusedWhole(w, { events: Array.from({ length: 201 }, () => ev('app_backgrounded')) }, 'events'));
    it('corps sans events', () => refusedWhole(w, {}, 'events'));
  });
});

describe('desinscription : PATCH /v1/me analytics_opt_out puis 403 ANALYTICS-OPT-OUT', () => {
  it('desinscrit -> 403 regle ANALYTICS-OPT-OUT, AVANT la validation (lot invalide compris), rien enregistre ; reprise -> 202', async () => {
    const w = await s.login(phone());
    const p = await s.http.patch('/v1/me').set(as(w)).send({ analytics_opt_out: true }).expect(200);
    expect(p.body.id).toBe(w.id);
    expect((await s.db.query(`SELECT analytics_opt_out FROM users WHERE id = $1`, [w.id])).rows).toEqual([{ analytics_opt_out: true }]);

    for (const body of [{ events: FULL }, { events: [ev('page_view', { phone: '+237690000001' })] }, {}]) {
      const r = await post(w, body).expect(403);
      expect(r.body.error).toMatchObject({ code: 'FORBIDDEN', details: { rule: 'ANALYTICS-OPT-OUT' } });
      expect(fragment.errors(r.body, 'AnalyticsOptOutErrorView')).toEqual([]);
    }
    expect(await rows(w)).toEqual([]);

    await s.http.patch('/v1/me').set(as(w)).send({ analytics_opt_out: false, language: 'fr' }).expect(200);
    await post(w, { events: [ev('app_opened', { cold: false })] }).expect(202);
    expect(await rows(w)).toHaveLength(1);
  });

  it('audit : une ligne par changement, le champ seulement ; meme valeur -> aucune ligne de plus', async () => {
    const w = await s.login(phone());
    const audits = async () =>
      (await s.db.query(`SELECT action, actor_id, diff FROM audit_log WHERE entity = 'users' AND entity_id = $1 AND diff->>'field' = 'analytics_opt_out'`, [w.id])).rows;
    await s.http.patch('/v1/me').set(as(w)).send({ analytics_opt_out: true }).expect(200);
    await s.http.patch('/v1/me').set(as(w)).send({ analytics_opt_out: true }).expect(200);
    expect(await audits()).toEqual([{ action: 'update', actor_id: w.id, diff: { field: 'analytics_opt_out' } }]);
  });

  it('validation : analytics_opt_out non booleen ou null -> 422 fields.analytics_opt_out, colonne inchangee', async () => {
    const w = await s.login(phone());
    for (const v of ['oui', null, 1]) {
      const r = await s.http.patch('/v1/me').set(as(w)).send({ analytics_opt_out: v }).expect(422);
      expect(Object.keys(r.body.error.fields)).toEqual(['analytics_opt_out']);
    }
    expect((await s.db.query(`SELECT analytics_opt_out FROM users WHERE id = $1`, [w.id])).rows).toEqual([{ analytics_opt_out: false }]);
  });

  it('autorisation : PATCH /v1/me sans jeton -> 401', async () => {
    const r = await s.http.patch('/v1/me').send({ analytics_opt_out: true }).expect(401);
    expect(r.body.error.code).toBe('UNAUTHENTICATED');
  });
});
