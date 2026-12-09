/**
 * BB-02 (ADR-018, D-11 points 4 and 6): the global ReadOnlyGuard on a real stack. Refused by default (403 PLAN_REQUIRED, SUB-READ-ONLY, validated against
 * ReadOnlyErrorView of the fragment), by farm / organisation / account, exceptions pass, replay window by server time, rights of the TARGET (an agent
 * writing on a lapsed owner's farm is refused), and with TRIAL_ENFORCEMENT=off nothing is blocked.
 */
import { randomUUID } from 'crypto';
import { reloadConfig } from '../src/config';
import { EntitlementsService } from '../src/billing/entitlements.service';
import { loadFragment, makeChecker } from './fragment-contract';
import { as, bootSecStack, SecStack, Who } from './sec-paiement-boot';

const fragment = makeChecker(loadFragment('inscription-essai.openapi.json'));
let s: SecStack;
let ent: EntitlementsService;
let n = 0;

const enforce = (v: 'on' | 'off') => {
  process.env.TRIAL_ENFORCEMENT = v;
  reloadConfig();
  ent.invalidateAll();
};
beforeAll(async () => {
  s = await bootSecStack();
  ent = s.app.get(EntitlementsService);
}, 180_000);
afterAll(async () => {
  delete process.env.TRIAL_ENFORCEMENT;
  reloadConfig();
  await s?.close();
});
afterEach(() => enforce('off'));

const phone = () => `+23769120${String(++n).padStart(4, '0')}`;
const DAY = 86_400_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
const setSub = (type: 'user' | 'organisation', id: string, over: { plan?: string; status?: string; expires: string | null; grace?: string | null; trial?: boolean }) =>
  s.db.query(
    `INSERT INTO subscriptions (account_type, account_id, plan, period, status, trial_code, started_at, expires_at, grace_until)
     VALUES ($1, $2, $3, 'mensuel', $4, $5, now() - interval '30 days', $6, $7)
     ON CONFLICT (account_type, account_id) DO UPDATE SET plan = $3, status = $4, trial_code = $5, expires_at = $6, grace_until = $7`,
    [type, id, over.plan ?? 'pro', over.status ?? (over.trial ? 'essai' : 'actif'), over.trial ? 'essai_standard' : null, over.expires, over.grace ?? null],
  );
const farmOf = async (w: Who, extra: Record<string, unknown> = {}) => {
  const id = randomUUID();
  await s.http.post('/v1/farms').set(as(w)).send({ id, name: 'Ferme', speculations: ['volaille'], country: 'CM', ...extra }).expect(201);
  return id;
};
const refused = (r: { status: number; body: Record<string, any> }, scope: string, reason: string) => {
  expect([r.status, r.body.error?.code, r.body.error?.details?.rule]).toEqual([403, 'PLAN_REQUIRED', 'SUB-READ-ONLY']);
  expect(r.body.error.details).toMatchObject({ reason, scope });
  expect(fragment.errors(r.body, 'ReadOnlyErrorView')).toEqual([]);
};

describe('TRIAL_ENFORCEMENT=off: the guard blocks nothing', () => {
  it('an account with an ended trial writes as before', async () => {
    const w = await s.login(phone());
    const farmId = await farmOf(w);
    await setSub('user', w.id, { trial: true, expires: iso(-2 * DAY) });
    enforce('off');
    const r = await s.http.post(`/v1/farms/${farmId}/daily-logs`).set(as(w)).send({ id: randomUUID(), log_date: '2026-12-01' });
    expect(r.status).not.toBe(403);
    expect((await s.http.post('/v1/farms').set(as(w)).send({ id: randomUUID(), name: 'Autre', speculations: ['volaille'], country: 'CM' })).status).not.toBe(403);
  });
});

describe('TRIAL_ENFORCEMENT=on: refused by default, by farm', () => {
  it('an ended trial: writes on its farm are refused (create, patch, delete by row id, health event by subject), reads and exceptions pass', async () => {
    const w = await s.login(phone());
    await setSub('user', w.id, { expires: iso(DAY) });
    const farmId = await farmOf(w);
    const dog = (await s.http.post(`/v1/farms/${farmId}/dogs`).set(as(w)).send({ id: randomUUID(), name: 'Rex', sex: 'M', birth_date: '2024-01-01' })).body;
    await setSub('user', w.id, { trial: true, expires: iso(-DAY) });
    enforce('on');
    refused(await s.http.post(`/v1/farms/${farmId}/daily-logs`).set(as(w)).send({ id: randomUUID(), log_date: '2026-12-01' }), 'ferme', 'essai_termine');
    refused(await s.http.patch(`/v1/farms/${farmId}`).set(as(w)).send({ name: 'Nouveau' }), 'ferme', 'essai_termine');
    refused(await s.http.delete(`/v1/dogs/${dog.id}`).set(as(w)), 'ferme', 'essai_termine');
    refused(await s.http.post('/v1/health-events').set(as(w)).send({ id: randomUUID(), subject_type: 'dog', subject_id: dog.id, event_type: 'vaccination', event_date: '2026-12-01' }), 'ferme', 'essai_termine');
    // reads and the exceptions of the contract pass
    expect((await s.http.get(`/v1/farms/${farmId}`).set(as(w))).status).toBe(200);
    expect((await s.http.get('/v1/me').set(as(w))).body.entitlements).toMatchObject({ status: 'lecture_seule', read_only_reason: 'essai_termine' });
    expect((await s.http.patch('/v1/me').set(as(w)).send({ language: 'en' })).status).toBe(200);
    expect((await s.http.post('/v1/me/export').set(as(w)).send({})).status).not.toBe(403);
    expect((await s.http.post('/v1/analytics/events').set(as(w)).send({ events: [] })).status).not.toBe(403);
    expect((await s.http.post(`/v1/reminders/${randomUUID()}/confirm`).set(as(w)).send({})).status).toBe(404); // exception: reaches the service
    expect((await s.http.post('/v1/subscriptions/checkout').set(as(w)).send({})).status).toBe(422); // exception: reaches the validation
  });

  it('a paid right is writable again at once after payment (cache invalidated); the grace is still writable', async () => {
    const w = await s.login(phone());
    await setSub('user', w.id, { expires: iso(DAY) });
    const farmId = await farmOf(w);
    await setSub('user', w.id, { trial: true, expires: iso(-DAY) });
    enforce('on');
    refused(await s.http.post(`/v1/farms/${farmId}/daily-logs`).set(as(w)).send({ id: randomUUID(), log_date: '2026-12-01' }), 'ferme', 'essai_termine');
    await setSub('user', w.id, { expires: iso(-DAY), grace: iso(6 * DAY) });
    ent.invalidate('user', w.id);
    expect((await s.http.post(`/v1/farms/${farmId}/daily-logs`).set(as(w)).send({ id: randomUUID(), log_date: '2026-12-02' })).status).not.toBe(403);
  });

  /** An organisation Q, an owner whose farm is shared with it, and an agent in scope: the agent really reaches the farm (AccessService). */
  async function sharedFarm() {
    const owner = await s.login(phone());
    const agent = await s.login(phone());
    await setSub('user', owner.id, { expires: iso(DAY) });
    const farmId = await farmOf(owner);
    const orgId = randomUUID();
    await s.db.query(`INSERT INTO organisations (id, name, type, country) VALUES ($1, 'Coop', 'cooperative', 'CM')`, [orgId]);
    await s.db.query(`INSERT INTO memberships (user_id, organisation_id, role, status) VALUES ($1, $2, 'proprietaire', 'actif')`, [owner.id, orgId]);
    await s.db.query(`INSERT INTO memberships (user_id, organisation_id, role, status, farmer_scope) VALUES ($1, $2, 'agent', 'actif', $3::jsonb)`, [agent.id, orgId, JSON.stringify([farmId])]);
    await s.db.query(`UPDATE farms SET organisation_id = $2 WHERE id = $1`, [farmId, orgId]);
    await s.db.query(
      `INSERT INTO consents (user_id, organisation_id, scope, granted, text_version, granted_at) VALUES ($1, $2, 'partage_organisation', true, 'v1', now())`,
      [owner.id, orgId],
    );
    return { owner, agent, farmId, orgId };
  }

  it('the rights of the FARM decide, not the actor: an agent with a live trial cannot write on the shared farm of a lapsed owner; a lapsed agent can write on a paid owner farm', async () => {
    const { owner, agent, farmId } = await sharedFarm();
    await setSub('user', agent.id, { trial: true, expires: iso(3 * DAY) });
    await setSub('user', owner.id, { expires: iso(-20 * DAY), grace: iso(-10 * DAY) });
    enforce('on');
    refused(await s.http.post(`/v1/farms/${farmId}/daily-logs`).set(as(agent)).send({ id: randomUUID(), log_date: '2026-12-01' }), 'ferme', 'abonnement_termine');
    await setSub('user', owner.id, { expires: iso(5 * DAY) });
    await setSub('user', agent.id, { trial: true, expires: iso(-DAY) });
    ent.invalidateAll();
    const r = await s.http.post(`/v1/farms/${farmId}/daily-logs`).set(as(agent)).send({ id: randomUUID(), log_date: '2026-12-01' });
    expect(r.body.error?.details?.rule).not.toBe('SUB-READ-ONLY');
  });

  it('nothing leaks before the access control: a farm outside the actor perimeter is answered by the service (403/404), never by SUB-READ-ONLY, whatever its owner pays', async () => {
    const stranger = await s.login(phone());
    const lapsed = await s.login(phone());
    await setSub('user', lapsed.id, { expires: iso(DAY) });
    const lapsedFarm = await farmOf(lapsed);
    await setSub('user', lapsed.id, { trial: true, expires: iso(-DAY) });
    const paid = await s.login(phone());
    await setSub('user', paid.id, { expires: iso(30 * DAY) });
    const paidFarm = await farmOf(paid);
    await setSub('user', stranger.id, { expires: iso(30 * DAY) });
    enforce('on');
    for (const farmId of [lapsedFarm, paidFarm, randomUUID()]) {
      const r = await s.http.post(`/v1/farms/${farmId}/daily-logs`).set(as(stranger)).send({ id: randomUUID(), log_date: '2026-12-01' });
      expect([403, 404, 422]).toContain(r.status); // the service's own answer (access control or validation)
      expect(r.body.error?.details?.rule).not.toBe('SUB-READ-ONLY');
    }
  });

  it('BYPASS closed: a farm_id of the query or of the body never borrows the rights of another farm (POST /farms, /mating-checks, /imports)', async () => {
    const paid = await s.login(phone());
    await setSub('user', paid.id, { expires: iso(30 * DAY) });
    const paidFarm = await farmOf(paid);
    const w = await s.login(phone());
    enforce('on');
    const farm = () => ({ id: randomUUID(), name: 'Ferme', speculations: ['volaille'], country: 'CM' });
    refused(await s.http.post(`/v1/farms?farm_id=${paidFarm}`).set(as(w)).send(farm()), 'compte', 'aucun_droit');
    refused(await s.http.post('/v1/farms').set(as(w)).send({ ...farm(), farm_id: paidFarm }), 'compte', 'aucun_droit');
    refused(await s.http.post('/v1/imports').set(as(w)).send({ csv: 'phone,name\n', farm_id: paidFarm }), 'compte', 'aucun_droit');
    const mating = await s.http.post('/v1/mating-checks').set(as(w)).send({ species: 'chien', sire_id: randomUUID(), dam_id: randomUUID(), farm_id: paidFarm });
    expect(mating.body.error?.details?.rule).not.toBe('SUB-READ-ONLY');
    expect((await s.db.query(`SELECT count(*)::int AS n FROM farms WHERE owner_id = $1`, [w.id])).rows[0].n).toBe(0);
  });

  it('a mating check is refused by the rights of its sire farm (lapsed owner), a foreign sire is left to the service; an import names its organisation', async () => {
    const owner = await s.login(phone());
    await setSub('user', owner.id, { expires: iso(DAY) });
    const farmId = await farmOf(owner);
    const sire = (await s.http.post(`/v1/farms/${farmId}/dogs`).set(as(owner)).send({ id: randomUUID(), name: 'Rex', sex: 'M', birth_date: '2024-01-01' })).body;
    const dam = (await s.http.post(`/v1/farms/${farmId}/dogs`).set(as(owner)).send({ id: randomUUID(), name: 'Lia', sex: 'F', birth_date: '2024-01-01' })).body;
    await setSub('user', owner.id, { trial: true, expires: iso(-DAY) });
    enforce('on');
    refused(await s.http.post('/v1/mating-checks').set(as(owner)).send({ species: 'chien', sire_id: sire.id, dam_id: dam.id }), 'ferme', 'essai_termine');
    // an organisation the actor does not belong to is never used as a target: the write is left to the service (403), the rights of that organisation are not borrowed
    const orgId = randomUUID();
    await s.db.query(`INSERT INTO organisations (id, name, type, country) VALUES ($1, 'Autre', 'cooperative', 'CM')`, [orgId]);
    await setSub('organisation', orgId, { plan: 'structure', expires: iso(30 * DAY) });
    const imp = await s.http.post('/v1/imports').set(as(owner)).send({ organisation_id: orgId, csv: 'phone,name' });
    expect([imp.status, imp.body.error?.details?.rule]).not.toContain('SUB-READ-ONLY');
    expect(imp.status).toBeGreaterThanOrEqual(400); // the service refuses (validation or access): the guard did not lend the organisation rights
    const mk = await s.http.post('/v1/farms').set(as(owner)).send({ id: randomUUID(), name: 'F', speculations: ['volaille'], country: 'CM', organisation_id: orgId });
    expect(mk.status).toBeGreaterThanOrEqual(400);
    expect(mk.body.error?.details?.rule).not.toBe('SUB-READ-ONLY');
  });

  it('PATCH /v1/me: language, name and analytics_opt_out (BB-07) pass in read-only mode, country and default_currency are refused (403 SUB-READ-ONLY); alerts ack and resolve pass', async () => {
    const w = await s.login(phone());
    enforce('on');
    expect((await s.http.patch('/v1/me').set(as(w)).send({ language: 'en', name: 'Awa' })).status).toBe(200);
    expect((await s.http.patch('/v1/me').set(as(w)).send({ analytics_opt_out: true })).status).toBe(200);
    expect((await s.db.query(`SELECT analytics_opt_out FROM users WHERE id = $1`, [w.id])).rows[0].analytics_opt_out).toBe(true);
    refused(await s.http.patch('/v1/me').set(as(w)).send({ analytics_opt_out: false, country: 'SN' }), 'compte', 'aucun_droit');
    refused(await s.http.patch('/v1/me').set(as(w)).send({ country: 'SN' }), 'compte', 'aucun_droit');
    refused(await s.http.patch('/v1/me').set(as(w)).send({ default_currency: 'XOF' }), 'compte', 'aucun_droit');
    refused(await s.http.patch('/v1/me').set(as(w)).send({ language: 'fr', country: 'SN' }), 'compte', 'aucun_droit');
    expect((await s.db.query(`SELECT country FROM users WHERE id = $1`, [w.id])).rows[0].country).toBe('CM');
    for (const action of ['ack', 'resolve']) {
      const r = await s.http.post(`/v1/alerts/${randomUUID()}/${action}`).set(as(w)).send({});
      expect(r.body.error?.details?.rule).not.toBe('SUB-READ-ONLY');
    }
  });
});

describe('TRIAL_ENFORCEMENT=on: by organisation and by account', () => {
  it('account scope: no right at all refuses a farm creation (reason aucun_droit); a live right creates', async () => {
    const w = await s.login(phone());
    enforce('on');
    refused(await s.http.post('/v1/farms').set(as(w)).send({ id: randomUUID(), name: 'Ferme', speculations: ['volaille'], country: 'CM' }), 'compte', 'aucun_droit');
    await setSub('user', w.id, { expires: iso(DAY) });
    ent.invalidate('user', w.id);
    expect((await s.http.post('/v1/farms').set(as(w)).send({ id: randomUUID(), name: 'Ferme', speculations: ['volaille'], country: 'CM' })).status).toBe(201);
  });

  it('organisation scope: its own subscription decides, not the actor', async () => {
    const admin = await s.login(phone());
    await setSub('user', admin.id, { expires: iso(30 * DAY) });
    const orgId = randomUUID();
    await s.db.query(`INSERT INTO organisations (id, name, type, country) VALUES ($1, 'Coop', 'cooperative', 'CM')`, [orgId]);
    await s.db.query(`INSERT INTO memberships (user_id, organisation_id, role, status) VALUES ($1, $2, 'admin', 'actif')`, [admin.id, orgId]);
    await setSub('organisation', orgId, { plan: 'structure', expires: iso(-DAY), grace: iso(-1000) });
    enforce('on');
    const r = await s.http.post(`/v1/organisations/${orgId}/members`).set(as(admin)).send({ phone: '+237691299999', role: 'agent' });
    refused(r, 'organisation', 'abonnement_termine');
    await setSub('organisation', orgId, { plan: 'structure', expires: iso(30 * DAY) });
    ent.invalidateAll();
    expect((await s.http.post(`/v1/organisations/${orgId}/members`).set(as(admin)).send({ phone: '+237691299999', role: 'agent' })).body.error?.details?.rule).not.toBe('SUB-READ-ONLY');
  });
});

describe('TRIAL_ENFORCEMENT=on: replay window by server time (X-RF-Replay)', () => {
  it('a queued write replayed inside read_only_since + sync_drain_hours (72 h) passes; after the window, or without the header, it is refused', async () => {
    const w = await s.login(phone());
    await setSub('user', w.id, { expires: iso(DAY) });
    const farmId = await farmOf(w);
    enforce('on');
    const log = () => ({ id: randomUUID(), log_date: '2026-12-01' });
    // read-only since 1 h
    await setSub('user', w.id, { trial: true, expires: iso(-3_600_000) });
    ent.invalidateAll();
    refused(await s.http.post(`/v1/farms/${farmId}/daily-logs`).set(as(w)).send(log()), 'ferme', 'essai_termine');
    const inWindow = await s.http.post(`/v1/farms/${farmId}/daily-logs`).set(as(w)).set('X-RF-Replay', '1').send(log());
    expect(inWindow.body.error?.details?.rule).not.toBe('SUB-READ-ONLY');
    // read-only since 73 h: the window is over
    await setSub('user', w.id, { trial: true, expires: iso(-73 * 3_600_000) });
    ent.invalidateAll();
    refused(await s.http.post(`/v1/farms/${farmId}/daily-logs`).set(as(w)).set('X-RF-Replay', '1').send(log()), 'ferme', 'essai_termine');
  });

  it('no right at all (read_only_since null): no window', async () => {
    const w = await s.login(phone());
    enforce('on');
    refused(await s.http.post('/v1/farms').set(as(w)).set('X-RF-Replay', '1').send({ id: randomUUID(), name: 'F', speculations: ['volaille'], country: 'CM' }), 'compte', 'aucun_droit');
  });
});

describe('TRIAL_ENFORCEMENT=on: what the guard leaves alone', () => {
  it('public routes (otp), a target that does not exist (the service answers), an unauthenticated write (401, not 403), a malformed id (account rights)', async () => {
    const w = await s.login(phone());
    enforce('on');
    expect((await s.http.post('/v1/auth/otp/request').send({ phone: '+237691200001' })).status).toBe(200);
    expect((await s.http.post(`/v1/farms/${randomUUID()}/daily-logs`).set(as(w)).send({ id: randomUUID(), log_date: '2026-12-01' })).body.error?.details?.rule).not.toBe('SUB-READ-ONLY');
    expect((await s.http.post('/v1/farms').send({})).status).toBe(401);
    // a malformed id is never looked up: the write falls back to the rights of the account (here none: refused)
    refused(await s.http.delete('/v1/dogs/pas-un-uuid').set(as(w)), 'compte', 'aucun_droit');
  });
});

describe('TRIAL_ENFORCEMENT=on: conditional exemption of the import commit replay (DI-05bis, BB-07-bis)', () => {
  it("an organisation in read-only: the commit of a job already 'importe' answers 200 already_committed, nothing written; a job to validate: 403 SUB-READ-ONLY", async () => {
    const w = await s.login(phone());
    const orgId = randomUUID();
    await s.db.query(`INSERT INTO organisations (id, name, type, country) VALUES ($1, 'Coop import', 'cooperative', 'CM')`, [orgId]);
    await s.db.query(`INSERT INTO memberships (user_id, organisation_id, role, status) VALUES ($1, $2, 'proprietaire', 'actif')`, [w.id, orgId]);
    const job = async (status: string) =>
      (await s.db.query(`INSERT INTO import_jobs (kind, organisation_id, status, rows, created_by) VALUES ('farmers', $1, $2, '[{"phone":"+237690000777"}]'::jsonb, $3) RETURNING id`, [orgId, status, w.id])).rows[0].id as string;
    const done = await job('importe');
    const pending = await job('valide');
    const farms = async () => Number((await s.db.query(`SELECT count(*) AS n FROM farms WHERE organisation_id = $1`, [orgId])).rows[0].n);
    enforce('on');
    const replay = await s.http.post(`/v1/imports/${done}/commit`).set(as(w));
    expect([replay.status, replay.body.already_committed, replay.body.created]).toEqual([200, true, 0]);
    refused(await s.http.post(`/v1/imports/${pending}/commit`).set(as(w)), 'organisation', 'aucun_droit');
    expect((await s.db.query(`SELECT status FROM import_jobs WHERE id = $1`, [pending])).rows[0].status).toBe('valide');
    expect(await farms()).toBe(0);
  });
});
