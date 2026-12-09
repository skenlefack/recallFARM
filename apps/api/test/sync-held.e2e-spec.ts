/**
 * BE-03 (D-11 points 4 and 6, ADR-018, contract inscription-essai 0.5.0: SyncHeldEntryView, x-read-only-policy.replay and allowed_actions.rappel_fait)
 * on a real stack: POST /v1/sync/push decides PER CHANGE by the rights of the farm of the change. A change aimed at a farm in read-only is returned in
 * held[] (neither applied nor rejected, nothing written, no receipt), except inside the replay window (server time) and except an act that closes an
 * open step of the reminder engine (rappel_fait, reminder confirmed via `sync`); the same id already recorded by /confirm is acknowledged without
 * effect. One read of the rights per distinct farm of the push. After payment the same push is applied. With TRIAL_ENFORCEMENT=off nothing changes.
 */
import { randomUUID } from 'crypto';
import { reloadConfig } from '../src/config';
import { EntitlementsService } from '../src/billing/entitlements.service';
import { addDays, todayIn } from '../src/common/dates';
import { loadFragment, makeChecker } from './fragment-contract';
import { as, bootSecStack, SecStack, Who } from './sec-paiement-boot';

const raw = loadFragment('inscription-essai.openapi.json');
const schemas = raw.components.schemas as Record<string, any>;
/** SyncHeldEntryView with its `error` pointer (`#/components/schemas/ReadOnlyErrorView/properties/error`) resolved from the same fragment. */
const fragment = makeChecker({
  components: {
    schemas: {
      ...schemas,
      SyncHeldEntryView: { ...schemas.SyncHeldEntryView, properties: { ...schemas.SyncHeldEntryView.properties, error: schemas.ReadOnlyErrorView.properties.error } },
    },
  },
});
let s: SecStack;
let ent: EntitlementsService;
let n = 0;
const today = todayIn('Africa/Douala');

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
afterEach(() => {
  jest.restoreAllMocks();
  enforce('off');
});

const phone = () => `+23769130${String(++n).padStart(4, '0')}`;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
const setSub = (type: 'user' | 'organisation', id: string, over: { plan?: string; expires: string | null; grace?: string | null; trial?: boolean }) =>
  s.db.query(
    `INSERT INTO subscriptions (account_type, account_id, plan, period, status, trial_code, started_at, expires_at, grace_until)
     VALUES ($1, $2, $3, 'mensuel', $4, $5, now() - interval '30 days', $6, $7)
     ON CONFLICT (account_type, account_id) DO UPDATE SET plan = $3, status = $4, trial_code = $5, expires_at = $6, grace_until = $7`,
    [type, id, over.plan ?? 'pro', over.trial ? 'essai' : 'actif', over.trial ? 'essai_standard' : null, over.expires, over.grace ?? null],
  );
/** Trial ended [ms] ago (read_only_since = end of the trial): 73 h is past the 72 h window of the pack, 1 h is inside it. */
const lapse = async (w: Who, ms = 73 * HOUR) => {
  await setSub('user', w.id, { trial: true, expires: iso(-ms) });
  ent.invalidateAll();
};
const pay = async (w: Who) => {
  await setSub('user', w.id, { expires: iso(30 * DAY) });
  ent.invalidate('user', w.id);
};

interface Change {
  entity: string;
  op: 'upsert' | 'delete';
  id: string;
  client_rev: number;
  data?: Record<string, unknown>;
}
const push = (w: Who, changes: Change[], device = 'dev-held') => s.http.post('/v1/sync/push').set(as(w)).send({ device_id: device, changes });

/** A paid owner with a farm and a broiler batch started 10 days ago (CM pack: marek_j1 and newcastle_bi_j7 late, gumboro_j12 in 2 days). */
async function owner() {
  const w = await s.login(phone());
  await pay(w);
  const farmId = randomUUID();
  await s.http.post('/v1/farms').set(as(w)).send({ id: farmId, name: 'Ferme', speculations: ['volaille'], country: 'CM' }).expect(201);
  const batchId = randomUUID();
  await s.http
    .post(`/v1/farms/${farmId}/batches`)
    .set(as(w))
    .send({ id: batchId, name: 'B1', production_type: 'chair', start_date: addDays(today, -10), initial_count: 100, attributes: { strain: 'Cobb 500' } })
    .expect(201);
  return { w, farmId, batchId };
}
const log = (farmId: string, batchId: string, date = addDays(today, -1)): Change => ({
  entity: 'daily_logs', op: 'upsert', id: randomUUID(), client_rev: 1, data: { farm_id: farmId, subject_type: 'batch', subject_id: batchId, log_date: date, mortality: 0, feed_kg: 5 },
});
const expense = (farmId: string): Change => ({
  entity: 'expenses', op: 'upsert', id: randomUUID(), client_rev: 1, data: { farm_id: farmId, category: 'aliment', amount_minor: 5000, currency: 'XAF', expense_date: today },
});
const act = (batchId: string, step: string | null, id = randomUUID()): Change => ({
  entity: 'health_events', op: 'upsert', id, client_rev: 1,
  data: { subject_type: 'batch', subject_id: batchId, event_type: 'vaccination', event_date: today, ...(step ? { protocol_step: step } : {}) },
});
const count = async (table: string, ids: string[]) => (await s.db.query(`SELECT count(*)::int AS n FROM ${table} WHERE id = ANY($1::uuid[])`, [ids])).rows[0].n as number;
const receipts = async (ids: string[]) => (await s.db.query(`SELECT count(*)::int AS n FROM sync_receipts WHERE entity_id = ANY($1::uuid[])`, [ids])).rows[0].n as number;
const heldOk = (body: Record<string, any>, reason = 'essai_termine') => {
  for (const h of body.held) {
    expect(fragment.errors(h, 'SyncHeldEntryView')).toEqual([]);
    expect(h.error).toMatchObject({ code: 'PLAN_REQUIRED', details: { rule: 'SUB-READ-ONLY', reason, scope: 'ferme' } });
  }
};

describe('TRIAL_ENFORCEMENT=off: the push is unchanged', () => {
  it('a lapsed trial writes as before; held is present and empty', async () => {
    const { w, farmId, batchId } = await owner();
    await lapse(w);
    enforce('off');
    const r = await push(w, [log(farmId, batchId), expense(farmId)]).expect(200);
    expect(r.body.applied).toHaveLength(2);
    expect(r.body.held).toEqual([]);
  });
});

describe('TRIAL_ENFORCEMENT=on: held[] per change', () => {
  it('the schema used here is the fragment one: SyncHeldEntryView.error points at ReadOnlyErrorView.error', () => {
    expect(schemas.SyncHeldEntryView.properties.error).toEqual({ $ref: '#/components/schemas/ReadOnlyErrorView/properties/error' });
    expect(schemas.SyncHeldEntryView.required).toEqual(['id', 'entity', 'error']);
  });

  it('read-only farm (window over): every ordinary change is held, nothing written, no receipt, each entry conforms to SyncHeldEntryView', async () => {
    const { w, farmId, batchId } = await owner();
    enforce('on');
    await lapse(w);
    const changes = [log(farmId, batchId), expense(farmId), act(batchId, null), { entity: 'batches', op: 'upsert' as const, id: batchId, client_rev: 5, data: { name: 'Renomme' } }];
    const r = await push(w, changes).expect(200);
    expect([r.body.applied, r.body.conflicts, r.body.rejected]).toEqual([[], [], []]);
    expect(r.body.held.map((h: { id: string; entity: string }) => [h.id, h.entity])).toEqual(changes.map((c) => [c.id, c.entity]));
    heldOk(r.body);
    expect(await count('daily_logs', [changes[0].id])).toBe(0);
    expect(await count('expenses', [changes[1].id])).toBe(0);
    expect(await count('health_events', [changes[2].id])).toBe(0);
    expect((await s.db.query(`SELECT name FROM batches WHERE id = $1`, [batchId])).rows[0].name).toBe('B1');
    expect(await receipts(changes.map((c) => c.id))).toBe(0);
    // a delete of a row of that farm is held too
    const del = await push(w, [{ entity: 'batches', op: 'delete', id: batchId, client_rev: 6 }]).expect(200);
    expect(del.body.held).toHaveLength(1);
    expect((await s.db.query(`SELECT deleted_at FROM batches WHERE id = $1`, [batchId])).rows[0].deleted_at).toBeNull();
  });

  it('replay window by SERVER time: read-only since 1 h -> applied; since 73 h -> held', async () => {
    const { w, farmId, batchId } = await owner();
    enforce('on');
    await lapse(w, HOUR);
    const inWindow = await push(w, [log(farmId, batchId)]).expect(200);
    expect([inWindow.body.applied.length, inWindow.body.held.length]).toEqual([1, 0]);
    await lapse(w, 73 * HOUR);
    const after = await push(w, [log(farmId, batchId, addDays(today, -2))]).expect(200);
    expect([after.body.applied.length, after.body.held.length]).toEqual([0, 1]);
  });

  it('no right at all: a new farm is held by the rights of the account (aucun_droit, scope compte)', async () => {
    const w = await s.login(phone());
    await s.db.query(`DELETE FROM subscriptions WHERE account_type = 'user' AND account_id = $1`, [w.id]);
    enforce('on');
    const id = randomUUID();
    const r = await push(w, [{ entity: 'farms', op: 'upsert', id, client_rev: 1, data: { name: 'F', speculations: ['volaille'], country: 'CM' } }]).expect(200);
    expect(r.body.held).toHaveLength(1);
    expect(fragment.errors(r.body.held[0], 'SyncHeldEntryView')).toEqual([]);
    expect(r.body.held[0].error.details).toMatchObject({ reason: 'aucun_droit', scope: 'compte', read_only_since: null });
    expect(await count('farms', [id])).toBe(0);
  });

  it('a farm, a batch and a daily log created offline in read-only: 3 held with the same error (never rejected by a 404), then 3 applied after payment', async () => {
    const w = await s.login(phone());
    enforce('on');
    await lapse(w);
    const farmId = randomUUID();
    const batchId = randomUUID();
    const changes: Change[] = [
      { entity: 'farms', op: 'upsert', id: farmId, client_rev: 1, data: { name: 'Neuve', speculations: ['volaille'], country: 'CM' } },
      { entity: 'batches', op: 'upsert', id: batchId, client_rev: 1, data: { farm_id: farmId, name: 'B', production_type: 'chair', start_date: addDays(today, -3), initial_count: 50, attributes: { strain: 'Cobb 500' } } },
      log(farmId, batchId),
    ];
    const r = await push(w, changes).expect(200);
    expect([r.body.applied, r.body.rejected]).toEqual([[], []]);
    expect(r.body.held.map((h: { id: string }) => h.id)).toEqual(changes.map((c) => c.id));
    for (const h of r.body.held) {
      expect(fragment.errors(h, 'SyncHeldEntryView')).toEqual([]);
      expect(h.error).toEqual(r.body.held[0].error);
    }
    expect(r.body.held[0].error.details).toMatchObject({ rule: 'SUB-READ-ONLY', scope: 'compte', reason: 'essai_termine' });
    expect(await count('farms', [farmId])).toBe(0);
    await pay(w);
    const after = await push(w, changes).expect(200);
    expect([after.body.applied.map((a: { id: string }) => a.id), after.body.held, after.body.rejected]).toEqual([changes.map((c) => c.id), [], []]);
    expect(await count('daily_logs', [changes[2].id])).toBe(1);
  });

  it('after payment the same changes are applied (resume): the held entries were not stored as receipts', async () => {
    const { w, farmId, batchId } = await owner();
    enforce('on');
    await lapse(w);
    const changes = [log(farmId, batchId), expense(farmId)];
    expect((await push(w, changes).expect(200)).body.held).toHaveLength(2);
    await pay(w);
    const r = await push(w, changes).expect(200);
    expect([r.body.applied.map((a: { id: string }) => a.id), r.body.held]).toEqual([changes.map((c) => c.id), []]);
    expect(await count('daily_logs', [changes[0].id])).toBe(1);
  });

  it('one read of the rights per distinct farm of the push (50 changes on 2 farms -> 2 decisions)', async () => {
    const a = await owner();
    const farm2 = randomUUID();
    await s.http.post('/v1/farms').set(as(a.w)).send({ id: farm2, name: 'Ferme 2', speculations: ['volaille'], country: 'CM' }).expect(201);
    enforce('on');
    await lapse(a.w);
    const spy = jest.spyOn(ent, 'writeVerdict');
    const changes = Array.from({ length: 50 }, (_, i) => expense(i % 2 ? a.farmId : farm2));
    const r = await push(a.w, changes).expect(200);
    expect(r.body.held).toHaveLength(50);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(new Set(spy.mock.calls.map((c) => (c[0] as { farm: { id: string } }).farm.id))).toEqual(new Set([a.farmId, farm2]));
  });
});

describe('TRIAL_ENFORCEMENT=on: rappel_fait through the push', () => {
  it('an act whose protocol_step closes a late OR UPCOMING step (D-15) is applied and its reminder confirmed via sync; an act without step: held', async () => {
    const { w, batchId } = await owner();
    const rows = async (step: string) => (await s.db.query(`SELECT id, status FROM reminders WHERE subject_id = $1 AND step = $2`, [batchId, step])).rows;
    const late = await rows('newcastle_bi_j7');
    const upcoming = await rows('gumboro_j12'); // due in 2 days
    expect([late, upcoming]).toEqual([[{ id: expect.any(String), status: 'a_venir' }], [{ id: expect.any(String), status: 'a_venir' }]]);
    enforce('on');
    await lapse(w);
    const done = act(batchId, 'newcastle_bi_j7');
    const early = act(batchId, 'gumboro_j12');
    const plain = act(batchId, null);
    const r = await push(w, [done, early, plain]).expect(200);
    expect(r.body.applied.map((a: { id: string }) => a.id)).toEqual([done.id, early.id]);
    expect(r.body.held.map((h: { id: string }) => h.id)).toEqual([plain.id]);
    heldOk(r.body);
    const state = (id: string) => s.db.query(`SELECT status, confirmed_via, health_event_id FROM reminders WHERE id = $1`, [id]).then((x) => x.rows[0]);
    expect(await state(late[0].id)).toEqual({ status: 'confirme', confirmed_via: 'sync', health_event_id: done.id });
    expect(await state(upcoming[0].id)).toEqual({ status: 'confirme', confirmed_via: 'sync', health_event_id: early.id });
    expect(await count('health_events', [done.id, early.id, plain.id])).toBe(2);
  });

  it('sync_act_restrictions (0.5.4): the act of an open step with a cost, a currency or a stock movement is an ordinary write: held, the reminder stays open', async () => {
    const { w, farmId, batchId } = await owner();
    const reminder = (await s.db.query(`SELECT id FROM reminders WHERE subject_id = $1 AND step = 'newcastle_bi_j7'`, [batchId])).rows[0].id as string;
    enforce('on');
    await lapse(w);
    const withCost = { ...act(batchId, 'newcastle_bi_j7'), data: { ...act(batchId, 'newcastle_bi_j7').data, cost_minor: 5000, currency: 'XAF' } };
    const withStock = { ...act(batchId, 'newcastle_bi_j7'), data: { ...act(batchId, 'newcastle_bi_j7').data, consume_stock: { item_id: randomUUID(), quantity: 1 } } };
    const withMovement = { ...act(batchId, 'newcastle_bi_j7'), data: { ...act(batchId, 'newcastle_bi_j7').data, stock_movement_id: randomUUID(), farm_id: farmId } };
    const r = await push(w, [withCost, withStock, withMovement]).expect(200);
    expect([r.body.applied, r.body.held.map((h: { id: string }) => h.id)]).toEqual([[], [withCost.id, withStock.id, withMovement.id]]);
    heldOk(r.body);
    expect((await s.db.query(`SELECT status FROM reminders WHERE id = $1`, [reminder])).rows[0].status).toBe('a_venir');
  });

  it('a step the farmer cancelled is not open: its act is an ordinary write, held', async () => {
    const { w, batchId } = await owner();
    const reminder = (await s.db.query(`SELECT id FROM reminders WHERE subject_id = $1 AND step = 'gumboro_j12'`, [batchId])).rows[0].id as string;
    await s.http.post(`/v1/reminders/${reminder}/cancel`).set(as(w)).send({ reason: 'deja fait ailleurs' }).expect(200);
    enforce('on');
    await lapse(w);
    const ch = act(batchId, 'gumboro_j12');
    expect((await push(w, [ch]).expect(200)).body.held.map((h: { id: string }) => h.id)).toEqual([ch.id]);
  });

  it('the reminder row confirmed is the one of the step, disease AND protocol of the engine: a row of another protocol with the same step stays open', async () => {
    const { w, batchId } = await owner();
    const row = (await s.db.query(`SELECT id, protocol_code FROM reminders WHERE subject_id = $1 AND step = 'marek_j1'`, [batchId])).rows[0];
    expect(row.protocol_code).toBeTruthy();
    await s.db.query(`UPDATE reminders SET protocol_code = 'autre_protocole' WHERE id = $1`, [row.id]);
    enforce('on');
    await lapse(w);
    const done = act(batchId, 'marek_j1');
    expect((await push(w, [done]).expect(200)).body.applied.map((a: { id: string }) => a.id)).toEqual([done.id]);
    // never confirmed by this push (the recomputation may close it afterwards by its own rule, `acte` or `hors protocole`)
    expect((await s.db.query(`SELECT confirmed_via FROM reminders WHERE id = $1`, [row.id])).rows[0].confirmed_via).not.toBe('sync');
  });

  it('a late step with no reminders row (engine only) passes too; the policy is the pack: an act on the same step again is held', async () => {
    const { w, batchId } = await owner();
    await s.db.query(`DELETE FROM reminders WHERE subject_id = $1 AND step = 'marek_j1'`, [batchId]);
    enforce('on');
    await lapse(w);
    const first = act(batchId, 'marek_j1');
    expect((await push(w, [first]).expect(200)).body.applied.map((a: { id: string }) => a.id)).toEqual([first.id]);
    const again = act(batchId, 'marek_j1');
    expect((await push(w, [again]).expect(200)).body.held.map((h: { id: string }) => h.id)).toEqual([again.id]);
  });

  it('same id already recorded by POST /reminders/{id}/confirm: the same act is acknowledged without effect; a correction made offline is held, then applied after payment', async () => {
    const { w, batchId } = await owner();
    const reminder = (await s.db.query(`SELECT id FROM reminders WHERE subject_id = $1 AND step = 'marek_j1'`, [batchId])).rows[0].id as string;
    enforce('on');
    await lapse(w);
    const ch = act(batchId, 'marek_j1');
    const confirmed = await s.http.post(`/v1/reminders/${reminder}/confirm`).set(as(w)).set('X-RF-Replay', '1').send({ health_event: { id: ch.id, event_type: 'vaccination', event_date: today } });
    expect([confirmed.status, confirmed.body.error]).toEqual([200, undefined]);
    const before = (await s.db.query(`SELECT sync_version, updated_at, notes FROM health_events WHERE id = $1`, [ch.id])).rows[0];
    // the same act (as the phone recorded it): no effect
    const same = await push(w, [ch]).expect(200);
    expect(same.body.applied).toEqual([expect.objectContaining({ id: ch.id, sync_version: Number(before.sync_version) })]);
    expect(same.body.held).toEqual([]);
    expect((await s.db.query(`SELECT sync_version, updated_at, notes FROM health_events WHERE id = $1`, [ch.id])).rows[0]).toEqual(before);
    // a correction made offline: held (never answered applied, the phone keeps it), nothing written
    const correction = { ...ch, client_rev: 2, data: { ...ch.data, notes: 'modifie' } };
    const r = await push(w, [correction]).expect(200);
    expect([r.body.applied, r.body.held.map((h: { id: string }) => h.id)]).toEqual([[], [ch.id]]);
    heldOk(r.body);
    expect((await s.db.query(`SELECT sync_version, updated_at, notes FROM health_events WHERE id = $1`, [ch.id])).rows[0]).toEqual(before);
    // after payment the correction is applied
    await pay(w);
    const paid = await push(w, [correction]).expect(200);
    expect([paid.body.applied.map((a: { id: string }) => a.id), paid.body.held]).toEqual([[ch.id], []]);
    expect((await s.db.query(`SELECT notes FROM health_events WHERE id = $1`, [ch.id])).rows[0].notes).toBe('modifie');
    expect((await s.db.query(`SELECT confirmed_via FROM reminders WHERE id = $1`, [reminder])).rows[0].confirmed_via).toBe('app');
  });
});

describe('TRIAL_ENFORCEMENT=on: the rights of the FARM of the change, not of the actor', () => {
  async function shared() {
    const o = await owner();
    const agent = await s.login(phone());
    const orgId = randomUUID();
    await s.db.query(`INSERT INTO organisations (id, name, type, country) VALUES ($1, 'Coop', 'cooperative', 'CM')`, [orgId]);
    await s.db.query(`INSERT INTO memberships (user_id, organisation_id, role, status) VALUES ($1, $2, 'proprietaire', 'actif')`, [o.w.id, orgId]);
    await s.db.query(`INSERT INTO memberships (user_id, organisation_id, role, status, farmer_scope) VALUES ($1, $2, 'agent', 'actif', $3::jsonb)`, [agent.id, orgId, JSON.stringify([o.farmId])]);
    await s.db.query(`UPDATE farms SET organisation_id = $2 WHERE id = $1`, [o.farmId, orgId]);
    await s.db.query(`INSERT INTO consents (user_id, organisation_id, scope, granted, text_version, granted_at) VALUES ($1, $2, 'partage_organisation', true, 'v1', now())`, [o.w.id, orgId]);
    return { ...o, agent };
  }

  it('an agent with live rights is held on the farm of a lapsed owner; a lapsed agent writes on the farm of a paid owner; his own farm stays held', async () => {
    const { w, farmId, batchId, agent } = await shared();
    await setSub('user', agent.id, { trial: true, expires: iso(3 * DAY) });
    enforce('on');
    await lapse(w);
    const r1 = await push(agent, [log(farmId, batchId)], 'agent-dev').expect(200);
    expect([r1.body.applied.length, r1.body.held.length]).toEqual([0, 1]);
    heldOk(r1.body);
    await pay(w);
    await setSub('user', agent.id, { trial: true, expires: iso(-73 * HOUR) });
    ent.invalidateAll();
    const ownFarm = randomUUID();
    const r2 = await push(agent, [log(farmId, batchId, addDays(today, -3)), { entity: 'farms', op: 'upsert', id: ownFarm, client_rev: 1, data: { name: 'A', speculations: ['volaille'], country: 'CM' } }], 'agent-dev').expect(200);
    expect(r2.body.applied).toHaveLength(1);
    expect(r2.body.held.map((h: { id: string }) => h.id)).toEqual([ownFarm]);
  });

  it('a farm out of the actor perimeter is rejected by the access control, never held (no oracle), whoever pays', async () => {
    const { w, farmId, batchId } = await owner();
    const stranger = await s.login(phone());
    await pay(stranger);
    enforce('on');
    await lapse(w);
    const r = await push(stranger, [log(farmId, batchId), expense(farmId)], 'stranger-dev').expect(200);
    expect(r.body.held).toEqual([]);
    expect(r.body.rejected).toHaveLength(2);
    for (const x of r.body.rejected) expect(x.error.details?.rule).not.toBe('SUB-READ-ONLY');
  });
});

describe('POST /v1/sync/push: authentication and validation', () => {
  it('401 without a token; 422 for a malformed change (id, op), held never reached', async () => {
    expect((await s.http.post('/v1/sync/push').send({ device_id: 'd', changes: [] })).status).toBe(401);
    const { w } = await owner();
    enforce('on');
    const bad = await s.http.post('/v1/sync/push').set(as(w)).send({ device_id: 'd', changes: [{ entity: 'daily_logs', op: 'merge', id: 'pas-un-uuid', client_rev: 1 }] });
    expect(bad.status).toBe(422);
  });
});

/**
 * Performance. The wall time of an APPLIED change is dominated by the SQL latency of the machine (on Windows + Docker Desktop a parameterized query costs
 * ~45 ms against ~0.5 ms on Linux), so the cost of the gate is measured in SQL round trips (pg Client.query, as test/perf/sync-bench does), which does not
 * depend on the machine; the wall time p95 is measured on pushes the gate decides alone (held).
 */
describe('performance of the gate (50 changes per push)', () => {
  let trips = 0;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const pg = require('pg');
  const original = pg.Client.prototype.query;
  beforeAll(() => {
    pg.Client.prototype.query = function (...args: unknown[]) {
      const text = typeof args[0] === 'string' ? args[0] : ((args[0] as { text?: string } | undefined)?.text ?? '');
      if (!text.includes('sync_push_locks')) trips++;
      return original.apply(this, args);
    };
  });
  afterAll(() => {
    pg.Client.prototype.query = original;
  });
  const fifty = (o: { farmId: string; batchId: string }) => [...Array.from({ length: 40 }, () => expense(o.farmId)), ...Array.from({ length: 10 }, () => act(o.batchId, null))];
  const counted = async (w: Who, changes: Change[], device: string) => {
    trips = 0;
    const r = await push(w, changes, device).expect(200);
    return { body: r.body, trips };
  };

  it('round trips: the gate adds a constant number of SQL round trips per push (not per change); a held push of 50 changes costs a handful', async () => {
    const paid = await owner();
    const lapsed = await owner();
    await lapse(lapsed.w);
    enforce('off');
    const off = await counted(paid.w, fifty(paid), 'rt-off');
    enforce('on');
    const on = await counted(paid.w, fifty(paid), 'rt-on');
    const held = await counted(lapsed.w, fifty(lapsed), 'rt-held');
    // eslint-disable-next-line no-console
    console.log(`sync push 50 changements, aller-retours SQL hors bail : porte inactive ${off.trips}, porte active (applique) ${on.trips}, retenu ${held.trips}`);
    expect([off.body.applied.length, on.body.applied.length, held.body.held.length]).toEqual([50, 50, 50]);
    expect(on.trips - off.trips).toBeLessThanOrEqual(10);
    expect(held.trips).toBeLessThanOrEqual(15);
  });

  it('wall time: p95 of 20 pushes of 50 changes decided by the gate < 800 ms', async () => {
    const lapsed = await owner();
    enforce('on');
    await lapse(lapsed.w);
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = process.hrtime.bigint();
      const r = await push(lapsed.w, fifty(lapsed), `perf-${i}`).expect(200);
      times.push(Number(process.hrtime.bigint() - t0) / 1e6);
      expect(r.body.held).toHaveLength(50);
    }
    times.sort((a, b) => a - b);
    const p95 = times[Math.ceil(0.95 * times.length) - 1];
    // eslint-disable-next-line no-console
    console.log(`sync push 50 changements retenus : p50 ${times[9].toFixed(0)} ms, p95 ${p95.toFixed(0)} ms, max ${times[19].toFixed(0)} ms`);
    expect(p95).toBeLessThan(800);
  });
});
