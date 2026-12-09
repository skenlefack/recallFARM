/**
 * Revue BE-03 M-1 (D-11 point 6, ADR-018, contract inscription-essai 0.5.0 allowed_actions.rappel_fait): POST /v1/reminders/{id}/confirm is an exception
 * of the global guard, so HealthEventsService applies the read-only rule on the farm of the reminder. Read-only: the pack must permit `rappel_fait`, and the
 * body may only carry the act the reminder imposes (no stock consumption, no cost, no existing id, no other disease) -> 403 PLAN_REQUIRED / SUB-READ-ONLY
 * and nothing written. Rights live, replay inside the window, or TRIAL_ENFORCEMENT=off: unchanged. The act keeps the step, protocol and disease of the
 * reminder when the body leaves them out (and needs no event_type).
 */
import { randomUUID } from 'crypto';
import { reloadConfig } from '../src/config';
import { EntitlementsService } from '../src/billing/entitlements.service';
import { ReadOnlyPolicy } from '../src/billing/read-only';
import { addDays, todayIn } from '../src/common/dates';
import { loadFragment, makeChecker } from './fragment-contract';
import { as, bootSecStack, SecStack, Who } from './sec-paiement-boot';

const fragment = makeChecker(loadFragment('inscription-essai.openapi.json'));
let s: SecStack;
let ent: EntitlementsService;
let n = 0;
const today = todayIn('Africa/Douala');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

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

const phone = () => `+23769140${String(++n).padStart(4, '0')}`;
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
const setSub = (id: string, trial: boolean, expires: string) =>
  s.db.query(
    `INSERT INTO subscriptions (account_type, account_id, plan, period, status, trial_code, started_at, expires_at)
     VALUES ('user', $1, 'pro', 'mensuel', $2, $3, now() - interval '30 days', $4)
     ON CONFLICT (account_type, account_id) DO UPDATE SET plan = 'pro', status = $2, trial_code = $3, expires_at = $4, grace_until = NULL`,
    [id, trial ? 'essai' : 'actif', trial ? 'essai_standard' : null, expires],
  );
const lapse = async (w: Who, ms = 73 * HOUR) => {
  await setSub(w.id, true, iso(-ms));
  ent.invalidateAll();
};

/** A paid owner, a broiler batch started 10 days ago and its open reminder `marek_j1` (CM pack). */
async function setup() {
  const w = await s.login(phone());
  await setSub(w.id, false, iso(30 * DAY));
  ent.invalidateAll();
  const farmId = randomUUID();
  await s.http.post('/v1/farms').set(as(w)).send({ id: farmId, name: 'Ferme', speculations: ['volaille'], country: 'CM' }).expect(201);
  const batchId = randomUUID();
  await s.http
    .post(`/v1/farms/${farmId}/batches`)
    .set(as(w))
    .send({ id: batchId, name: 'B1', production_type: 'chair', start_date: addDays(today, -10), initial_count: 100, attributes: { strain: 'Cobb 500' } })
    .expect(201);
  const reminder = (await s.db.query(`SELECT id, disease, protocol_code FROM reminders WHERE subject_id = $1 AND step = 'marek_j1'`, [batchId])).rows[0];
  return { w, farmId, batchId, reminder: reminder as { id: string; disease: string; protocol_code: string } };
}
const confirm = (w: Who, id: string, health_event: Record<string, unknown> = {}, replay = false) => {
  const r = s.http.post(`/v1/reminders/${id}/confirm`).set(as(w));
  return (replay ? r.set('X-RF-Replay', '1') : r).send({ health_event });
};
const status = async (id: string) => (await s.db.query(`SELECT status FROM reminders WHERE id = $1`, [id])).rows[0].status as string;
const refused = (r: { status: number; body: Record<string, any> }) => {
  expect([r.status, r.body.error?.code, r.body.error?.details?.rule]).toEqual([403, 'PLAN_REQUIRED', 'SUB-READ-ONLY']);
  expect(fragment.errors(r.body, 'ReadOnlyErrorView')).toEqual([]);
};

describe('read-only: « Fait » records the act the reminder imposes, nothing more', () => {
  it('a plain confirmation passes: the act carries the step, protocol and disease of the reminder (no event_type needed)', async () => {
    const { w, reminder } = await setup();
    enforce('on');
    await lapse(w);
    const id = randomUUID();
    const r = await confirm(w, reminder.id, { id, event_date: today });
    expect([r.status, r.body.error]).toEqual([200, undefined]);
    expect((await s.db.query(`SELECT event_type, protocol_step, protocol_id, disease FROM health_events WHERE id = $1`, [id])).rows[0]).toEqual({
      event_type: 'vaccination', protocol_step: 'marek_j1', protocol_id: reminder.protocol_code, disease: reminder.disease,
    });
    expect(await status(reminder.id)).toBe('confirme');
  });

  it('a stock consumption, a cost, another disease, the id of an existing act: 403 SUB-READ-ONLY, nothing written, the reminder stays open', async () => {
    const { w, batchId, reminder } = await setup();
    const other = randomUUID();
    await s.http.post('/v1/health-events').set(as(w)).send({ id: other, subject_type: 'batch', subject_id: batchId, event_type: 'vaccination', event_date: today, notes: 'avant' }).expect(201);
    enforce('on');
    await lapse(w);
    const ids: string[] = [];
    for (const body of [
      { consume_stock: { item_id: randomUUID(), quantity: 1 } },
      { cost: { amount_minor: 5000, currency: 'XAF' } },
      { disease: 'gumboro' },
    ]) {
      const id = randomUUID();
      ids.push(id);
      refused(await confirm(w, reminder.id, { id, ...body }));
    }
    refused(await confirm(w, reminder.id, { id: other, notes: 'reecrit' }));
    expect(await status(reminder.id)).toBe('a_venir');
    expect((await s.db.query(`SELECT count(*)::int AS n FROM health_events WHERE id = ANY($1::uuid[])`, [ids])).rows[0].n).toBe(0);
    expect((await s.db.query(`SELECT notes FROM health_events WHERE id = $1`, [other])).rows[0].notes).toBe('avant');
  });

  it('a pack that does not permit rappel_fait: refused like any write', async () => {
    const { w, reminder } = await setup();
    enforce('on');
    await lapse(w);
    const policy = s.app.get(ReadOnlyPolicy);
    const decide = policy.decide.bind(policy);
    jest.spyOn(policy, 'decide').mockImplementation(async (t, action, o) => {
      const d = await decide(t, action === 'rappel_fait' ? 'ecriture' : action, o);
      return d;
    });
    refused(await confirm(w, reminder.id, { event_date: today }));
    expect(await status(reminder.id)).toBe('a_venir');
  });
});

describe('outside read-only: unchanged', () => {
  it('rights live, replay inside the window (X-RF-Replay), or enforcement off: a cost passes', async () => {
    const live = await setup();
    enforce('on');
    expect((await confirm(live.w, live.reminder.id, { cost: { amount_minor: 5000, currency: 'XAF' } })).status).toBe(200);
    const window = await setup();
    await lapse(window.w, HOUR);
    expect((await confirm(window.w, window.reminder.id, { cost: { amount_minor: 5000, currency: 'XAF' } }, true)).status).toBe(200);
    const off = await setup();
    await lapse(off.w);
    enforce('off');
    expect((await confirm(off.w, off.reminder.id, { cost: { amount_minor: 5000, currency: 'XAF' } })).status).toBe(200);
  });
});

describe('POST /v1/reminders/{id}/confirm: authentication and validation', () => {
  it('401 without a token; 422 for a malformed body; 404 for an unknown reminder', async () => {
    expect((await s.http.post(`/v1/reminders/${randomUUID()}/confirm`).send({})).status).toBe(401);
    const { w, reminder } = await setup();
    enforce('on');
    await lapse(w);
    expect((await confirm(w, reminder.id, { id: 'pas-un-uuid' })).status).toBe(422);
    expect((await confirm(w, randomUUID())).status).toBe(404);
  });
});
