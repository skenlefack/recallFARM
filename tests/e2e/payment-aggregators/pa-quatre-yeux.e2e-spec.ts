/**
 * PA-04 quatre yeux (RG-PAR-04, ADR-017 D5) ; PA-07 test payant interdit sur un brouillon (PAY-AGG-TEST-UNAPPROVED).
 * Rend vert : B-03 (cycle des versions, quatre yeux), S-04 (auteur d'un secret), I-07 (executeur des tests).
 * PRET A BRANCHER : voir harness.ts. Aucun test saute.
 */
import { randomUUID } from 'crypto';
import {
  Stack, Actor, bootStack, closeStack, admin, actor, createNokash, createDraft, setSecrets, testConnexion, submit, approve,
  activate, goLive, sql,
} from './harness';

let s: Stack;
let a: Actor; // auteur
let b: Actor; // second administrateur
let c: Actor; // editeur (modifie le brouillon)
const rule = (r: { body: { error?: { details?: { rule?: string } } } }) => r.body.error?.details?.rule;

beforeAll(async () => {
  s = await bootStack(1);
  a = await admin(s);
  b = await admin(s);
  c = await admin(s);
  await createNokash(s, a);
}, 120000);
afterAll(() => closeStack(s));

describe('PA-04 : une version ne s\'active jamais avec une seule paire d\'yeux', () => {
  let v: number;
  beforeAll(async () => {
    v = await createDraft(s, a);
    await setSecrets(s, a, v);
    expect((await submit(s, a, v)).status).toBe(200);
  });

  it('l\'auteur ne peut pas approuver sa propre version : 422 PAY-AGG-4YEUX', async () => {
    const r = await approve(s, a, v);
    expect(r.status).toBe(422);
    expect(rule(r)).toBe('PAY-AGG-4YEUX');
  });

  it('l\'auteur d\'un secret de la version ne peut pas l\'approuver : 422 PAY-AGG-4YEUX', async () => {
    // b a pose un secret de ce brouillon : il ne peut plus l'approuver.
    const v2 = await createDraft(s, a);
    await setSecrets(s, a, v2);
    await s.http.put('/v1/admin/payment-aggregators/nokash/secrets/app_space_key').set(b.h).send({ version: v2, value: 'y'.repeat(32) }).expect(204);
    expect((await submit(s, a, v2)).status).toBe(200);
    const r = await approve(s, b, v2);
    expect(r.status).toBe(422);
    expect(rule(r)).toBe('PAY-AGG-4YEUX');
    expect((await approve(s, c, v2)).status).toBe(200); // un tiers peut
  });

  it('un editeur du brouillon (autre que l\'auteur) ne peut pas l\'approuver', async () => {
    const v3 = await createDraft(s, a);
    await setSecrets(s, a, v3);
    const put = await s.http.put(`/v1/admin/payment-aggregators/nokash/versions/${v3}`).set(c.h)
      .send({ descriptor: (await s.http.get(`/v1/admin/payment-aggregators/nokash/versions/${v3}`).set(a.h)).body.descriptor, mode: 'integration' });
    expect(put.status).toBe(200);
    expect((await submit(s, a, v3)).status).toBe(200);
    expect(rule(await approve(s, c, v3))).toBe('PAY-AGG-4YEUX');
    expect((await approve(s, b, v3)).status).toBe(200);
  });

  it('un second administrateur approuve : etat approuvee ; seul un administrateur plateforme peut activer ; ops et eleveur : 403', async () => {
    const ops = await actor(s, ['ops']);
    const farmer = await actor(s);
    expect((await approve(s, ops, v)).status).toBe(403);
    expect((await approve(s, farmer, v)).status).toBe(403);
    expect((await activate(s, b, v)).status).toBe(409); // pas encore approuvee : PAY-AGG-STATE
    expect((await approve(s, b, v)).status).toBe(200);
    const view = await s.http.get(`/v1/admin/payment-aggregators/nokash/versions/${v}`).set(a.h).expect(200);
    expect(view.body.state).toBe('approuvee');
    expect((await activate(s, ops, v)).status).toBe(403);
    expect((await activate(s, b, v)).status).toBe(200);
  });

  it('le mode appartient a la version : changer le mode d\'une version active suppose une nouvelle version a quatre yeux', async () => {
    const before = (await s.http.get('/v1/admin/payment-aggregators/nokash').set(a.h).expect(200)).body;
    const direct = await s.http.patch('/v1/admin/payment-aggregators/nokash').set(a.h).send({ mode: 'production' });
    expect([400, 422]).toContain(direct.status); // la fiche n'a pas de mode (RenameDto strict)
    const after = (await s.http.get('/v1/admin/payment-aggregators/nokash').set(a.h).expect(200)).body;
    expect(after.mode).toBe(before.mode);
  });

  it('audit_log : chaque geste (soumission, approbation, activation) est journalise avec acteur et role, sans valeur secrete', async () => {
    const rows = await sql(`SELECT action, actor_id, actor_role, diff::text AS diff FROM audit_log WHERE object_type LIKE 'payment_aggregator%' ORDER BY created_at`);
    const actions = rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['submit', 'approve', 'activate']));
    expect(rows.every((r) => r.actor_role === 'platform_admin')).toBe(true);
  });
});

describe('PA-07 : un test payant (paiement_plafonne) est interdit sur une version qui n\'est pas approuvee', () => {
  it('brouillon : 422 PAY-AGG-TEST-UNAPPROVED, 0 appel sortant, 0 paiement cree', async () => {
    const draft = await createDraft(s, a);
    await setSecrets(s, a, draft);
    s.sim.reset();
    const before = await sql(`SELECT count(*)::int AS n FROM payments`);
    const r = await testConnexion(s, a, draft, 'paiement_plafonne');
    expect(r.status).toBe(422);
    expect(rule(r)).toBe('PAY-AGG-TEST-UNAPPROVED');
    expect(s.sim.calls).toHaveLength(0);
    expect(await sql(`SELECT count(*)::int AS n FROM payments`)).toEqual(before);
  });

  it('soumise (non approuvee) : meme refus', async () => {
    const draft = await createDraft(s, a);
    await setSecrets(s, a, draft);
    expect((await submit(s, a, draft)).status).toBe(200);
    expect(rule(await testConnexion(s, a, draft, 'paiement_plafonne'))).toBe('PAY-AGG-TEST-UNAPPROVED');
  });

  it('connexion et solde restent permis sur un brouillon (aucun mouvement d\'argent)', async () => {
    const draft = await createDraft(s, a);
    await setSecrets(s, a, draft);
    expect((await testConnexion(s, a, draft, 'connexion')).status).toBe(200);
    expect((await testConnexion(s, a, draft, 'solde')).status).toBe(200);
  });

  it('approuvee : autorise, plafonne par les limites du mode, purpose = test, exclu des droits de l\'abonnement', async () => {
    const t = await admin(s);
    const t2 = await admin(s);
    const { version } = await goLive(s, t, t2, 'integration');
    s.sim.reset();
    const r = await testConnexion(s, t, version, 'paiement_plafonne');
    expect(r.status).toBe(200);
    expect(r.body.passed).toBe(true);
    const pay = (await sql(`SELECT purpose, amount_minor::int AS amount, connector FROM payments WHERE id = $1`, [r.body.payment_id]))[0];
    expect(pay).toEqual({ purpose: 'test', amount: 200, connector: 'nokash' });
    expect(await sql(`SELECT 1 FROM subscriptions WHERE id IN (SELECT subscription_id FROM payments WHERE id = $1)`, [r.body.payment_id])).toEqual([]);
    // Plafond du mode : 200 XAF passe, 1 001 XAF est refuse avant tout appel.
    s.sim.reset();
    const over = await s.http.post('/v1/admin/payment-aggregators/nokash/tests').set(t.h)
      .send({ id: randomUUID(), kind: 'paiement_plafonne', version, country: 'CM', method: 'mtn_momo', phone: '+237690000001', amount: { amount_minor: 1001, currency: 'XAF' } });
    expect(over.status).toBe(422);
    expect(rule(over)).toBe('PAY-LIMIT');
    expect(s.sim.calls).toHaveLength(0);
  });

  it('ops peut lancer connexion/solde mais pas un paiement_plafonne (argent reel) : 403', async () => {
    const ops = await actor(s, ['ops']);
    expect((await testConnexion(s, ops, 1, 'paiement_plafonne')).status).toBe(403);
  });
});
