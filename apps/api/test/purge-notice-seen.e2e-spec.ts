/**
 * BB-04 (c), POST /v1/me/purge-notice/seen (fragment inscription-essai 0.5.0, PurgeNotice_seen; purge-decouverte notice.delivery.app_ack): 204 always for
 * a valid body, notice_app_at set once for the account of the TOKEN, a run of another account or unknown or closed -> 204 without effect, 422 on a bad
 * body, allowed in read-only mode, 30 per hour and account.
 */
import { randomUUID } from 'crypto';
import { reloadConfig } from '../src/config';
import { EntitlementsService } from '../src/billing/entitlements.service';
import { as, bootSecStack, rule, SecStack, Who } from './sec-paiement-boot';

let s: SecStack;
let ent: EntitlementsService;
let n = 0;

beforeAll(async () => {
  s = await bootSecStack();
  ent = s.app.get(EntitlementsService);
}, 180_000);
afterAll(async () => {
  delete process.env.TRIAL_ENFORCEMENT;
  reloadConfig();
  await s?.close();
});

const who = () => s.login(`+23769160${String(++n).padStart(4, '0')}`);
const run = async (status = 'preavis'): Promise<string> =>
  (await s.db.query(`INSERT INTO account_purge_runs (status, criteria_version) VALUES ($1, '1.3.0') RETURNING id`, [status])).rows[0].id;
const item = async (runId: string, w: Who): Promise<string> =>
  (await s.db.query(`INSERT INTO account_purge_items (run_id, user_id) VALUES ($1, $2) RETURNING id`, [runId, w.id])).rows[0].id;
const row = async (id: string) => (await s.db.query(`SELECT notice_app_at, notice_sent_at FROM account_purge_items WHERE id = $1`, [id])).rows[0];
const seen = (w: Who, body: unknown) => s.http.post('/v1/me/purge-notice/seen').set(as(w)).send(body as object);

describe('POST /v1/me/purge-notice/seen (BB-04 c)', () => {
  it('204 and notice_app_at set (notice_sent_at follows: the application channel is delivered); a second call changes nothing', async () => {
    const w = await who();
    const r = await run();
    const id = await item(r, w);
    const first = await seen(w, { run_id: r });
    expect([first.status, first.text]).toEqual([204, '']);
    const after1 = await row(id);
    expect(after1.notice_app_at).not.toBeNull();
    expect(new Date(after1.notice_sent_at).getTime()).toBe(new Date(after1.notice_app_at).getTime());
    expect((await seen(w, { run_id: r })).status).toBe(204);
    expect((await row(id)).notice_app_at).toEqual(after1.notice_app_at);
  });

  it("a run of another account, an unknown run, a closed pass: 204, nothing written (no oracle)", async () => {
    const owner = await who();
    const other = await who();
    const r = await run();
    const id = await item(r, owner);
    expect((await seen(other, { run_id: r })).status).toBe(204);
    expect((await seen(other, { run_id: randomUUID() })).status).toBe(204);
    expect((await row(id)).notice_app_at).toBeNull();
    const closed = await run('termine');
    const closedItem = await item(closed, owner);
    expect((await seen(owner, { run_id: closed })).status).toBe(204);
    expect((await row(closedItem)).notice_app_at).toBeNull();
  });

  it('422 VALIDATION_ERROR: run_id absent, not a UUID, or another field (the account never comes from the body)', async () => {
    const w = await who();
    for (const body of [{}, { run_id: 'abc' }, { run_id: randomUUID(), user_id: randomUUID() }]) {
      const r = await seen(w, body);
      expect([r.status, r.body.error?.code]).toEqual([422, 'VALIDATION_ERROR']);
    }
    expect((await s.http.post('/v1/me/purge-notice/seen').send({ run_id: randomUUID() })).status).toBe(401);
  });

  it('allowed in read-only mode (TRIAL_ENFORCEMENT=on, account without rights)', async () => {
    const w = await who();
    const r = await run();
    const id = await item(r, w);
    process.env.TRIAL_ENFORCEMENT = 'on';
    reloadConfig();
    ent.invalidateAll();
    try {
      expect((await s.http.get('/v1/me').set(as(w))).body.entitlements.read_only).toBe(true);
      const res = await seen(w, { run_id: r });
      expect([res.status, rule(res)]).toEqual([204, undefined]);
      expect((await row(id)).notice_app_at).not.toBeNull();
    } finally {
      process.env.TRIAL_ENFORCEMENT = 'off';
      reloadConfig();
      ent.invalidateAll();
    }
  });

  it('30 per hour and account, then 429 RATE_LIMITED; another account is not affected', async () => {
    const w = await who();
    for (let i = 0; i < 30; i++) expect((await seen(w, { run_id: randomUUID() })).status).toBe(204);
    const over = await seen(w, { run_id: randomUUID() });
    expect([over.status, over.body.error?.code]).toEqual([429, 'RATE_LIMITED']);
    expect((await seen(await who(), { run_id: randomUUID() })).status).toBe(204);
  });
});
