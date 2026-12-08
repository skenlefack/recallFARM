/**
 * BE-09 (EF-ABO-01, D-11 points 3 et 10, Q-SEC01-01, Q-ESSAI-21) : POST /v1/me/trial sur une pile reelle (vrai TrialService, garde de lecture seule
 * globale), reponses validees contre le fragment inscription-essai.openapi.json 0.4.0 (EntitlementsView, TrialUnavailableErrorView, ErrorView).
 * Les comptes sont crees par login SANS essai automatique (loginWithoutTrial) : ce sont des comptes Decouverte, invites ou importes qui n'ont
 * pas encore d'essai, la cible de la route.
 */
import { randomUUID } from 'crypto';
import { reloadConfig } from '../src/config';
import { EntitlementsService } from '../src/billing/entitlements.service';
import { KvService } from '../src/common/kv.service';
import { ParamsService } from '../src/params/params.service';
import { loadFragment, makeChecker } from './fragment-contract';
import { as, bootSecStack, SecStack, Who } from './sec-paiement-boot';

const fragment = makeChecker(loadFragment('inscription-essai.openapi.json'));
const PEPPER = Buffer.alloc(40, 13).toString('base64');
let s: SecStack;
let ent: EntitlementsService;
let n = 0;
const phone = () => `+23769150${String(++n).padStart(4, '0')}`;
const DAY = 86_400_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

const enforce = (v: 'on' | 'off') => {
  process.env.TRIAL_ENFORCEMENT = v;
  reloadConfig();
  ent.invalidateAll();
};

beforeAll(async () => {
  process.env.TRIAL_HASH_PEPPER = PEPPER;
  s = await bootSecStack({}, { loginWithoutTrial: true });
  ent = s.app.get(EntitlementsService);
}, 180_000);
afterAll(async () => {
  delete process.env.TRIAL_ENFORCEMENT;
  delete process.env.TRIAL_HASH_PEPPER;
  reloadConfig();
  await s?.close();
});
afterEach(() => {
  jest.restoreAllMocks();
  process.env.TRIAL_HASH_PEPPER = PEPPER;
  enforce('off');
});

const trial = (w: Who) => s.http.post('/v1/me/trial').set(as(w));
const grants = async (w: Who) => (await s.db.query(`SELECT source, trial_code, granted_at FROM trial_grants WHERE user_id = $1`, [w.id])).rows;
const unavailable = (r: { status: number; body: Record<string, any> }, reason: string) => {
  expect([r.status, r.body.error?.code, r.body.error?.details]).toEqual([422, 'BUSINESS_RULE', { rule: 'TRIAL-UNAVAILABLE', reason }]);
  expect(fragment.errors(r.body, 'TrialUnavailableErrorView')).toEqual([]);
};
const used = (r: { status: number; body: Record<string, any> }) => {
  expect([r.status, r.body.error?.code, r.body.error?.details?.rule]).toEqual([409, 'CONFLICT', 'SIGNUP-TRIAL-USED']);
  expect(fragment.errors(r.body, 'ErrorView')).toEqual([]);
};
const setSub = (w: Who, over: { status: string; expires: string | null; trial?: boolean }) =>
  s.db.query(
    `INSERT INTO subscriptions (account_type, account_id, plan, period, status, trial_code, started_at, expires_at, grace_until)
     VALUES ('user', $1, 'pro', 'mensuel', $2, $3, now() - interval '30 days', $4, NULL)
     ON CONFLICT (account_type, account_id) DO UPDATE SET status = $2, trial_code = $3, expires_at = $4, grace_until = NULL`,
    [w.id, over.status, over.trial ? 'essai_standard' : null, over.expires],
  );

describe('POST /v1/me/trial : nominal et idempotence', () => {
  it('sans jeton : 401 UNAUTHENTICATED', async () => {
    const r = await s.http.post('/v1/me/trial').expect(401);
    expect(r.body.error.code).toBe('UNAUTHENTICATED');
    expect(fragment.errors(r.body, 'ErrorView')).toEqual([]);
  });

  it('compte Decouverte en lecture seule : 201, statut essai, jeton v2 neuf, une ligne trial_grants me_trial, ecriture eleveur de nouveau permise', async () => {
    const w = await s.login(phone());
    const farm = { id: randomUUID(), name: 'Ferme', speculations: ['volaille'], country: 'CM' };
    enforce('on');
    const before = await s.http.post('/v1/farms').set(as(w)).send(farm);
    expect([before.status, before.body.error?.details?.rule]).toEqual([403, 'SUB-READ-ONLY']);

    const r = await trial(w).expect(201);
    expect(fragment.errors(r.body, 'EntitlementsView')).toEqual([]);
    expect(r.body).toMatchObject({ status: 'essai', read_only: false, read_only_reason: null, plan: 'pro', enforcement: 'on' });
    expect(r.body.trial).toMatchObject({ code: 'essai_standard', plan: 'pro', timezone: 'Africa/Douala' });
    expect(r.body.token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect((await grants(w)).map((g) => [g.source, g.trial_code])).toEqual([['me_trial', 'essai_standard']]);

    // La meme ecriture de l'eleveur (creer sa ferme) passe maintenant.
    await s.http.post('/v1/farms').set(as(w)).send(farm).expect(201);
  });

  it('second appel : 200, meme etat, rien d ecrit (une seule ligne trial_grants)', async () => {
    const w = await s.login(phone());
    const first = (await trial(w).expect(201)).body;
    const again = await trial(w).expect(200);
    expect(fragment.errors(again.body, 'EntitlementsView')).toEqual([]);
    const strip = (b: Record<string, unknown>) => ({ ...b, token: undefined, server_time: undefined });
    expect(strip(again.body)).toEqual(strip(first));
    expect(await grants(w)).toHaveLength(1);
    expect((await s.db.query(`SELECT count(*)::int AS c FROM subscriptions WHERE account_type = 'user' AND account_id = $1`, [w.id])).rows[0].c).toBe(1);
  });

  it('deux appels simultanes : un 201 et un 200, une seule ligne trial_grants', async () => {
    const w = await s.login(phone());
    const [a, b] = await Promise.all([trial(w), trial(w)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(await grants(w)).toHaveLength(1);
  });

  it('compte au preavis de purge : l essai demarre (201) et sa ligne est posterieure au preavis (critere X-ACTIVE-DURING-NOTICE, lu par DI-02)', async () => {
    const w = await s.login(phone());
    const run = (await s.db.query(`INSERT INTO account_purge_runs (status, criteria_version, notice_sent_at) VALUES ('preavis', 'test', now() - interval '1 day') RETURNING id`)).rows[0].id;
    await s.db.query(`INSERT INTO account_purge_items (run_id, user_id, status, notice_sent_at) VALUES ($1, $2, 'a_traiter', now() - interval '1 day')`, [run, w.id]);
    await trial(w).expect(201);
    const active = await s.db.query(
      `SELECT 1 FROM account_purge_items i JOIN trial_grants g ON g.user_id = i.user_id WHERE i.user_id = $1 AND i.notice_sent_at IS NOT NULL AND g.granted_at > i.notice_sent_at`,
      [w.id],
    );
    expect(active.rowCount).toBe(1);
  });
});

describe('POST /v1/me/trial : refus (409, 422)', () => {
  it('numero deja utilise par un essai termine : 409 pour ce compte et pour un autre compte qui reprend le numero', async () => {
    const p = phone();
    const w = await s.login(p);
    await trial(w).expect(201);
    await setSub(w, { status: 'essai', trial: true, expires: iso(-2 * DAY) });
    ent.invalidate('user', w.id);
    used(await trial(w));
    // Le premier compte change de numero ; un nouveau compte prouve le meme numero : son empreinte a deja eu un essai.
    await s.db.query(`UPDATE users SET phone = $2 WHERE id = $1`, [w.id, phone()]);
    const other = await s.login(p);
    used(await trial(other));
    expect(await grants(other)).toEqual([]);
  });

  it('S-16 : compte du site portant le numero d un tiers (numero non prouve, adresse prouvee) : 201, empreinte de l adresse seule (phone_hmac nul) ; le titulaire du numero garde son essai', async () => {
    const P = phone();
    const site = await s.login(P);
    await s.db.query(`UPDATE users SET phone_verified_at = NULL, email = 'tiers.s16@exemple.cm', email_verified_at = now() WHERE id = $1`, [site.id]);
    await trial(site).expect(201);
    const g = (await s.db.query(`SELECT phone_hmac, email_hmac, source FROM trial_grants WHERE user_id = $1`, [site.id])).rows;
    expect(g).toHaveLength(1);
    expect(g[0].phone_hmac).toBeNull();
    expect(g[0].email_hmac).toMatch(/^[0-9a-f]{64}$/);
    expect(g[0].source).toBe('me_trial');
    // Le support retire le numero du compte du tiers ; le vrai titulaire prouve son numero par code et demarre son propre essai.
    await s.db.query(`UPDATE users SET phone = $2 WHERE id = $1`, [site.id, phone()]);
    const owner = await s.login(P);
    await trial(owner).expect(201);
    expect((await s.db.query(`SELECT phone_hmac IS NOT NULL AS has_phone FROM trial_grants WHERE user_id = $1`, [owner.id])).rows).toEqual([{ has_phone: true }]);
  });

  it('abonnement paye en cours : 409, rien d ecrit', async () => {
    const w = await s.login(phone());
    await setSub(w, { status: 'actif', expires: iso(20 * DAY) });
    used(await trial(w));
    expect(await grants(w)).toEqual([]);
    expect((await s.db.query(`SELECT status FROM subscriptions WHERE account_id = $1`, [w.id])).rows).toEqual([{ status: 'actif' }]);
  });

  it('pays sans objet trial : 422 pays_sans_essai', async () => {
    const w = await s.login(phone());
    jest.spyOn(s.app.get(ParamsService), 'trial').mockReturnValueOnce(null);
    unavailable(await trial(w), 'pays_sans_essai');
    expect(await grants(w)).toEqual([]);
  });

  it('fuseau du pays invalide : 422 fenetre_impossible', async () => {
    const w = await s.login(phone());
    jest.spyOn(s.app.get(ParamsService), 'countryTimezone').mockResolvedValueOnce('Pas/Un_Fuseau');
    unavailable(await trial(w), 'fenetre_impossible');
    expect(await grants(w)).toEqual([]);
  });

  it('compte sans identifiant prouve (numero non verifie, aucune adresse) : 422 aucun_identifiant_prouve', async () => {
    const w = await s.login(phone());
    await s.db.query(`UPDATE users SET phone_verified_at = NULL, email = NULL, email_verified_at = NULL WHERE id = $1`, [w.id]);
    unavailable(await trial(w), 'aucun_identifiant_prouve');
    expect(await grants(w)).toEqual([]);
  });

  it('compte supprime : la session est refusee par la garde (401) ; supprime entre la garde et la route : 422 compte_inconnu', async () => {
    const gone = await s.login(phone());
    await s.db.query(`UPDATE users SET deleted_at = now() WHERE id = $1`, [gone.id]);
    expect((await trial(gone).expect(401)).body.error.code).toBe('UNAUTHENTICATED');
    // Course : la suppression arrive apres la garde d'authentification, pendant le comptage de la limite (premier pas de la route).
    const w = await s.login(phone());
    const kv = s.app.get(KvService);
    const hit = kv.hit.bind(kv);
    jest.spyOn(kv, 'hit').mockImplementationOnce(async (key: string, windowMs: number) => {
      await s.db.query(`UPDATE users SET deleted_at = now() WHERE id = $1`, [w.id]);
      return hit(key, windowMs);
    });
    unavailable(await trial(w), 'compte_inconnu');
    expect(await grants(w)).toEqual([]);
  });
});

describe('POST /v1/me/trial : exploitation et limite', () => {
  it('poivre absent : 500 SERVER_ERROR (jamais 422), rien d ecrit', async () => {
    const w = await s.login(phone());
    delete process.env.TRIAL_HASH_PEPPER;
    const r = await trial(w);
    expect([r.status, r.body.error?.code]).toEqual([500, 'SERVER_ERROR']);
    expect(fragment.errors(r.body, 'ErrorView')).toEqual([]);
    expect(await grants(w)).toEqual([]);
  });

  it('11e appel dans l heure : 429 RATE_LIMITED avec retry_after_s ; un autre compte n est pas touche', async () => {
    const w = await s.login(phone());
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) statuses.push((await trial(w)).status);
    expect(statuses).toEqual([201, 200, 200, 200, 200, 200, 200, 200, 200, 200]);
    const r = await trial(w).expect(429);
    expect(r.body.error.code).toBe('RATE_LIMITED');
    expect(r.body.error.details.retry_after_s).toBeGreaterThan(0);
    expect(r.body.error.details.retry_after_s).toBeLessThanOrEqual(3600);
    expect(fragment.errors(r.body, 'ErrorView')).toEqual([]);
    await trial(await s.login(phone())).expect(201);
  });
});
