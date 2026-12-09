/**
 * DI-05 (ADR-018): read-only mode on the imports. A multipart form hides its organisation_id from the global guard, so the import service calls
 * ReadOnlyPolicy itself: ended trial -> 403 PLAN_REQUIRED / SUB-READ-ONLY (validated against ReadOnlyErrorView), nothing imported; trial or paid -> accepted;
 * enforcement off -> accepted.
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

const DAY = 86_400_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
const setOrgSub = (id: string, over: { expires: string; trial?: boolean }) =>
  s.db.query(
    `INSERT INTO subscriptions (account_type, account_id, plan, period, status, trial_code, started_at, expires_at)
     VALUES ('organisation', $1, 'structure', 'mensuel', $2, $3, now() - interval '30 days', $4)
     ON CONFLICT (account_type, account_id) DO UPDATE SET status = $2, trial_code = $3, expires_at = $4`,
    [id, over.trial ? 'essai' : 'actif', over.trial ? 'essai_standard' : null, over.expires],
  );
async function org(): Promise<{ w: Who; orgId: string }> {
  const w = await s.login(`+23769130${String(++n).padStart(4, '0')}`);
  const orgId = randomUUID();
  await s.db.query(`INSERT INTO organisations (id, name, type, country) VALUES ($1, 'Coop', 'cooperative', 'CM')`, [orgId]);
  await s.db.query(`INSERT INTO memberships (user_id, organisation_id, role, status) VALUES ($1, $2, 'proprietaire', 'actif')`, [w.id, orgId]);
  return { w, orgId };
}
const phone = () => `+23769140${String(++n).padStart(4, '0')}`;
const csv = () => `phone,name,farm_name,region,speculations\n${phone()},Awa,Ferme Awa,Centre,volaille\n`;
const upload = (w: Who, orgId: string) =>
  s.http.post('/v1/imports').set(as(w)).field('kind', 'farmers').field('organisation_id', orgId).attach('file', Buffer.from(csv()), 'eleveurs.csv');
const refused = (r: { status: number; body: Record<string, any> }) => {
  expect([r.status, r.body.error?.code, r.body.error?.details?.rule]).toEqual([403, 'PLAN_REQUIRED', 'SUB-READ-ONLY']);
  expect(r.body.error.details).toMatchObject({ scope: 'organisation', reason: 'essai_termine' });
  expect(fragment.errors(r.body, 'ReadOnlyErrorView')).toEqual([]);
};
const jobs = async (orgId: string) => Number((await s.db.query(`SELECT count(*) FROM import_jobs WHERE organisation_id = $1`, [orgId])).rows[0].count);

describe('DI-05 imports in read-only mode', () => {
  it('ended trial: multipart upload refused, no job created', async () => {
    const { w, orgId } = await org();
    await setOrgSub(orgId, { trial: true, expires: iso(-DAY) });
    // The account itself is paid: the guard (account fallback for a multipart form) lets the request through, only the service sees the organisation.
    await s.db.query(
      `INSERT INTO subscriptions (account_type, account_id, plan, period, status, started_at, expires_at) VALUES ('user', $1, 'pro', 'mensuel', 'actif', now() - interval '30 days', $2)
       ON CONFLICT (account_type, account_id) DO UPDATE SET status = 'actif', expires_at = $2`,
      [w.id, iso(30 * DAY)],
    );
    enforce('on');
    refused(await upload(w, orgId));
    expect(await jobs(orgId)).toBe(0);
  });

  it('ended trial after validation: commit refused, nothing imported', async () => {
    const { w, orgId } = await org();
    await setOrgSub(orgId, { trial: true, expires: iso(DAY) });
    enforce('on');
    const up = await upload(w, orgId);
    expect(up.status).toBe(201);
    await setOrgSub(orgId, { trial: true, expires: iso(-DAY) });
    ent.invalidateAll();
    refused(await s.http.post(`/v1/imports/${up.body.job_id}/commit`).set(as(w)));
    expect((await s.db.query(`SELECT status FROM import_jobs WHERE id = $1`, [up.body.job_id])).rows[0].status).toBe('valide');
    expect(Number((await s.db.query(`SELECT count(*) FROM farms WHERE organisation_id = $1`, [orgId])).rows[0].count)).toBe(0);
  });

  it('during the trial and with a paid subscription: upload and commit accepted', async () => {
    for (const trial of [true, false]) {
      const { w, orgId } = await org();
      await setOrgSub(orgId, { trial, expires: iso(5 * DAY) });
      enforce('on');
      const up = await upload(w, orgId);
      expect(up.status).toBe(201);
      const c = await s.http.post(`/v1/imports/${up.body.job_id}/commit`).set(as(w));
      expect([c.status, c.body.created_farms]).toEqual([200, 1]);
    }
  });

  it('read-only: cancelling a committed import is allowed and removes only what it created; upload and commit stay refused', async () => {
    const { w, orgId } = await org();
    await setOrgSub(orgId, { trial: true, expires: iso(DAY) });
    // The account itself is paid (as in the first case): only the organisation is in read-only, so the refusals below are decided on its scope.
    await s.db.query(
      `INSERT INTO subscriptions (account_type, account_id, plan, period, status, started_at, expires_at) VALUES ('user', $1, 'pro', 'mensuel', 'actif', now() - interval '30 days', $2)
       ON CONFLICT (account_type, account_id) DO UPDATE SET status = 'actif', expires_at = $2`,
      [w.id, iso(30 * DAY)],
    );
    enforce('on');
    const up = await upload(w, orgId);
    const c = await s.http.post(`/v1/imports/${up.body.job_id}/commit`).set(as(w));
    expect([c.status, c.body.created_farms]).toEqual([200, 1]);
    // a farm of the organisation that the import did not create must survive the cancellation
    const other = await s.login(phone());
    const keep = randomUUID();
    await s.db.query(`INSERT INTO farms (id, owner_id, organisation_id, name, speculations, country, currency) VALUES ($1, $2, $3, 'Existante', '{volaille}', 'CM', 'XAF')`, [keep, other.id, orgId]);
    await setOrgSub(orgId, { trial: true, expires: iso(-DAY) });
    ent.invalidateAll();
    const r = await s.http.post(`/v1/imports/${up.body.job_id}/cancel`).set(as(w));
    expect([r.status, r.body.status]).toEqual([200, 'annule']);
    const farms = (await s.db.query(`SELECT id, name FROM farms WHERE organisation_id = $1 AND deleted_at IS NULL`, [orgId])).rows;
    expect(farms.map((f: { id: string }) => f.id)).toEqual([keep]);
    refused(await upload(w, orgId));
    const up2 = await s.http.post('/v1/imports').set(as(w)).send({ kind: 'farmers', organisation_id: orgId, csv: csv() });
    refused(up2);
  });

  it('enforcement off: an ended trial still imports', async () => {
    const { w, orgId } = await org();
    await setOrgSub(orgId, { trial: true, expires: iso(-DAY) });
    enforce('off');
    expect((await upload(w, orgId)).status).toBe(201);
  });
});
