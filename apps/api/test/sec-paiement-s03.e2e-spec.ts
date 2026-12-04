/**
 * S-03 (ADR-017 annexe STRIDE ; EF-ABO-01, RG-PAR-04) : tests negatifs de bout en bout VERTS des aujourd'hui.
 * Les tests qui attendent un branchement d'une autre tache (validateur I-06 lie au cycle, executeur I-07, client garde I-09,
 * registre B-02, analyseur I-03, rappels B-08) sont dans sec-paiement-s03-attente.e2e-spec.ts, en it.failing.
 *
 * - Elevation : ops et eleveur n'ecrivent rien (cycle des versions, secrets, import) ; anonyme 401.
 * - Quatre yeux : l'auteur, l'auteur d'un secret, n'approuvent pas.
 * - IDOR entre agregateurs : un secret ne se rattache qu'a une version de SON agregateur ; l'etat d'un agregateur ne montre pas ceux d'un autre.
 * - Exfiltration par import-env : seules les variables declarees par le modele sont lues (pas JWT_ACCESS_SECRET).
 * - Divulgation : aucune reponse ne contient une enveloppe ni une forme de la valeur.
 * - Garde-fou de forme deja actif : base_url non https refuse au depot (validateur structurel).
 */
import { randomUUID } from 'crypto';
import { validateAggregatorDescriptor } from '../src/connectors/aggregator-validation';
import { API, as, bootSecStack, markValidatorComplete, randomSecret, recordConnexion, rule, S03_TEMPLATE, s03Descriptor, SecStack, secretForms, Who } from './sec-paiement-boot';

let s: SecStack;
let A: Who;
let B: Who;
let C: Who;
let OPS: Who;
let FARMER: Who;
const values: string[] = [];

beforeAll(async () => {
  s = await bootSecStack();
  A = await s.login('+237690051001', ['platform_admin']);
  B = await s.login('+237690051002', ['platform_admin']);
  C = await s.login('+237690051003', ['platform_admin']);
  OPS = await s.login('+237690051004', ['ops']);
  FARMER = await s.login('+237690051005');
  await s.http.post(API).set(as(A)).send({ id: randomUUID(), code: 'demo', label: 'Demo', source: 'modele', template_code: 'demo' }).expect(201);
  await s.http.post(API).set(as(A)).send({ id: randomUUID(), code: 'autre', label: 'Autre', source: 'modele', template_code: 'demo' }).expect(201);
});
afterAll(() => s?.close());

it('le descripteur de test est valide pour le validateur I-06 (les refus des autres tests viennent donc de la regle visee)', () => {
  expect(validateAggregatorDescriptor(s03Descriptor(), { template: S03_TEMPLATE, allowedHosts: ['agg.example'], envAllowlist: ['S03_*'] })).toEqual([]);
});

describe('S-03 elevation : ops et eleveur n ecrivent rien, anonyme 401', () => {
  it('toute route d ecriture des agregateurs et de leurs secrets : 403 pour ops et eleveur, 401 sans jeton', async () => {
    const writes: Array<[string, string, Record<string, unknown>]> = [
      ['post', API, { id: randomUUID(), code: 'x-ops', label: 'Xops', source: 'vide' }],
      ['patch', `${API}/demo`, { label: 'Pirate' }],
      ['post', `${API}/demo/versions`, { id: randomUUID() }],
      ['put', `${API}/demo/versions/1`, { descriptor: s03Descriptor() }],
      ['post', `${API}/demo/versions/1/submit`, {}],
      ['post', `${API}/demo/versions/1/approve`, {}],
      ['post', `${API}/demo/versions/1/reject`, { comment: 'non merci' }],
      ['post', `${API}/demo/versions/1/activate`, { reason: 'pirate' }],
      ['post', `${API}/demo/suspend`, { reason: 'pirate' }],
      ['post', `${API}/demo/resume`, { reason: 'pirate' }],
      ['put', `${API}/demo/secrets/api_key`, { version: 1, value: randomSecret() }],
      ['post', `${API}/demo/secrets/import-env`, { version: 1, names: ['api_key'] }],
    ];
    for (const [method, path, body] of writes) {
      for (const who of [OPS, FARMER]) {
        const r = await (s.http as unknown as Record<string, (p: string) => import('supertest').Test>)[method](path).set(as(who)).send(body);
        expect([method, path, r.status]).toEqual([method, path, 403]);
      }
      const anon = await (s.http as unknown as Record<string, (p: string) => import('supertest').Test>)[method](path).send(body);
      expect([method, path, anon.status]).toEqual([method, path, 401]);
    }
    expect((await s.db.query(`SELECT count(*)::int AS n FROM payment_aggregator_secrets`)).rows[0].n).toBe(0);
    expect((await s.db.query(`SELECT count(*)::int AS n FROM payment_aggregators`)).rows[0].n).toBe(2);
  });
});

describe('S-03 IDOR entre agregateurs', () => {
  it('un secret se rattache a la version de l agregateur de l URL, jamais a celle d un autre ; version inconnue de cet agregateur : 404', async () => {
    const v = randomSecret();
    const w = randomSecret();
    values.push(v, w);
    await s.http.put(`${API}/demo/versions/1`).set(as(A)).send({ descriptor: s03Descriptor(), mode: 'integration' }).expect(200);
    await s.http.put(`${API}/demo/secrets/hook_key`).set(as(A)).send({ version: 1, value: v }).expect(204);
    await s.http.put(`${API}/autre/secrets/hook_key`).set(as(B)).send({ version: 1, value: w }).expect(204);
    await s.http.put(`${API}/autre/secrets/hook_key`).set(as(B)).send({ version: 2, value: randomSecret() }).expect(404);
    const rows = (await s.db.query(
      `SELECT a.code, s.set_by, (s.version_id = v.id) AS same_aggregator FROM payment_aggregator_secrets s
         JOIN payment_aggregators a ON a.id = s.aggregator_id LEFT JOIN payment_aggregator_versions v ON v.aggregator_id = a.id AND v.version = 1 ORDER BY a.code`,
    )).rows;
    expect(rows).toEqual([{ code: 'autre', set_by: B.id, same_aggregator: true }, { code: 'demo', set_by: A.id, same_aggregator: true }]);
    const demo = (await s.http.get(`${API}/demo/secrets`).set(as(A)).expect(200)).body.data.find((x: { name: string }) => x.name === 'hook_key');
    expect(demo).toMatchObject({ set_by: A.id, pending_generation: 1 });
    // B a ecrit sur « autre », pas sur « demo » : il n'est pas editeur de demo v1.
    expect((await s.http.get(`${API}/demo/versions/1`).set(as(A)).expect(200)).body.editors).not.toContain(B.id);
  });
});

describe('S-03 exfiltration par import-env : seules les variables declarees par le modele sont lues', () => {
  it('un nom hors du modele (jwt_access_secret) : 422 non_declaree ; aucune valeur d environnement ne ressort', async () => {
    const r = await s.http.post(`${API}/demo/secrets/import-env`).set(as(A)).send({ version: 1, names: ['jwt_access_secret'] }).expect(422);
    expect(rule(r)).toBe('PAY-AGG-ENV-MISSING');
    expect(r.body.error.details.reason).toBe('non_declaree');
    const jwt = process.env.JWT_ACCESS_SECRET;
    if (jwt && jwt.length >= 8) for (const f of secretForms(jwt)) expect(JSON.stringify(r.body)).not.toContain(f);
  });
});

describe('S-03 verrou fail-closed (revue M1) : validateur incomplet -> ni soumission ni activation', () => {
  it('validateur structurel lie : submit 422 PAY-AGG-VALIDATOR-INCOMPLETE, rien n est fige', async () => {
    await s.http.put(`${API}/demo/versions/1`).set(as(A)).send({ descriptor: s03Descriptor(), mode: 'integration' }).expect(200);
    const k = randomSecret();
    values.push(k);
    await s.http.put(`${API}/demo/secrets/api_key`).set(as(C)).send({ version: 1, value: k }).expect(204);
    await recordConnexion(s, A, 'demo', 1);
    expect(rule(await s.http.post(`${API}/demo/versions/1/submit`).set(as(A)).expect(422))).toBe('PAY-AGG-VALIDATOR-INCOMPLETE');
    expect((await s.db.query(`SELECT v.state FROM payment_aggregator_versions v JOIN payment_aggregators a ON a.id = v.aggregator_id WHERE a.code = 'demo'`)).rows).toEqual([{ state: 'brouillon' }]);
  });
});

describe('S-03 quatre yeux : la meme personne n approuve pas', () => {
  it('l auteur ne peut pas approuver ; C, qui a defini un secret du brouillon, non plus ; B oui ; activation encore verrouillee sans validateur complet', async () => {
    const restore = markValidatorComplete(s);
    await s.http.post(`${API}/demo/versions/1/submit`).set(as(A)).expect(200);
    expect(rule(await s.http.post(`${API}/demo/versions/1/approve`).set(as(A)).send({}).expect(422))).toBe('PAY-AGG-4YEUX');
    expect(rule(await s.http.post(`${API}/demo/versions/1/approve`).set(as(C)).send({}).expect(422))).toBe('PAY-AGG-4YEUX');
    await s.http.post(`${API}/demo/versions/1/approve`).set(as(B)).send({}).expect(200);
    restore();
    expect(rule(await s.http.post(`${API}/demo/versions/1/activate`).set(as(B)).send({ reason: 'verrou' }).expect(422))).toBe('PAY-AGG-VALIDATOR-INCOMPLETE');
    expect((await s.db.query(`SELECT active_version FROM payment_aggregators WHERE code = 'demo'`)).rows[0].active_version).toBeNull();
  });
});

describe('S-03 divulgation : aucune reponse ne contient une enveloppe ni une forme de valeur', () => {
  it('lectures des agregateurs, versions, secrets, journal, trousseau', async () => {
    const envelopes = (await s.db.query(`SELECT envelope FROM payment_aggregator_secrets`)).rows.map((r) => r.envelope as string);
    expect(envelopes.length).toBeGreaterThanOrEqual(2);
    for (const path of [API, `${API}/demo`, `${API}/demo/versions`, `${API}/demo/versions/1`, `${API}/demo/secrets`, `${API}/demo/journal`, '/v1/admin/payment-secrets/keyring']) {
      const r = await s.http.get(path).set(as(A)).expect(200);
      const text = JSON.stringify(r.body).replace(/"hint":"[^"]{4}"/g, '');
      for (const e of envelopes) expect(text).not.toContain(e.split('.').slice(2).join('.'));
      for (const v of values) for (const f of secretForms(v)) expect(text).not.toContain(f);
    }
  });
});

describe('S-03 garde-fou deja actif au depot', () => {
  it('base_url en http : 422 (validateur structurel), rien n est modifie', async () => {
    const r = await s.http.put(`${API}/autre/versions/1`).set(as(A)).send({ descriptor: { ...s03Descriptor(), base_url: 'http://agg.example/api' } }).expect(422);
    expect(rule(r)).toBe('PAY-AGG-INVALID');
  });
});
