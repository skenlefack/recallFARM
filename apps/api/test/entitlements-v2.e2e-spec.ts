/**
 * BB-01 (lot P1.4, ADR-018, D-11, EF-ABO-02, RG-ABO-01): EntitlementsService v2 on a real database. GET /v1/me and GET /v1/subscriptions/current are
 * validated against the fragment docs/contracts/inscription-essai.openapi.json (EntitlementsView, CurrentSubscriptionV2View). startTrial: one
 * `trial_grants` row per fingerprint, refused when the number OR the address already had a trial, idempotent. TRIAL_ENFORCEMENT=off (default): the
 * visible behaviour of the existing accounts is unchanged; on: ended trial = read-only.
 */
import { randomUUID } from 'crypto';
import { jwtVerify } from 'jose';
import { DataSource } from 'typeorm';
import { reloadConfig } from '../src/config';
import { EntitlementsService } from '../src/billing/entitlements.service';
import { TrialService } from '../src/billing/trial.service';
import { KeysService } from '../src/common/keys.service';
import { loadFragment, makeChecker } from './fragment-contract';
import { as, bootSecStack, SecStack, Who } from './sec-paiement-boot';

const fragment = makeChecker(loadFragment('inscription-essai.openapi.json'));
const PEPPER = Buffer.alloc(40, 9).toString('base64');

let s: SecStack;
let ent: EntitlementsService;
let trials: TrialService;
let ds: DataSource;
let n = 0;

const enforce = (v: 'on' | 'off') => {
  process.env.TRIAL_ENFORCEMENT = v;
  reloadConfig();
  ent.invalidateAll();
};

beforeAll(async () => {
  process.env.TRIAL_HASH_PEPPER = PEPPER;
  // Accounts created by login start without a trial: these suites start it themselves through TrialService (see SecStackOptions).
  s = await bootSecStack({}, { loginWithoutTrial: true });
  ent = s.app.get(EntitlementsService);
  trials = s.app.get(TrialService);
  ds = s.app.get(DataSource);
}, 180_000);
afterAll(async () => {
  delete process.env.TRIAL_ENFORCEMENT;
  delete process.env.TRIAL_HASH_PEPPER;
  reloadConfig();
  await s?.close();
});
afterEach(() => enforce('off'));

const phone = () => `+23769110${String(++n).padStart(4, '0')}`;
const me = async (w: Who) => (await s.http.get('/v1/me').set(as(w)).expect(200)).body;
const current = async (w: Who) => (await s.http.get('/v1/subscriptions/current').set(as(w)).expect(200)).body;
const setSub = (w: Who, over: { plan?: string; status?: string; trial_code?: string | null; started?: string; expires?: string | null; grace?: string | null }) =>
  s.db.query(
    `INSERT INTO subscriptions (account_type, account_id, plan, period, status, trial_code, started_at, expires_at, grace_until)
     VALUES ('user', $1, $2, 'mensuel', $3, $4, $5, $6, $7)
     ON CONFLICT (account_type, account_id) DO UPDATE SET plan = $2, status = $3, trial_code = $4, started_at = $5, expires_at = $6, grace_until = $7`,
    [w.id, over.plan ?? 'pro', over.status ?? 'actif', over.trial_code ?? null, over.started ?? '2026-11-01T00:00:00Z', over.expires ?? null, over.grace ?? null],
  );

describe('TRIAL_ENFORCEMENT=off (default): existing accounts see no change', () => {
  it('an account with no subscription is still the free plan: status gratuit, plan decouverte, never read-only; both views conform to the fragment', async () => {
    const w = await s.login(phone());
    const m = await me(w);
    expect(fragment.errors(m.entitlements, 'EntitlementsView')).toEqual([]);
    expect(m.entitlements).toMatchObject({ enforcement: 'off', status: 'gratuit', plan: 'decouverte', read_only: false, read_only_reason: null, read_only_since: null, trial: null, account: [], farms: [], farms_truncated: false, allowed_actions: ['rappel_fait'] });
    expect(m.entitlements.features).toEqual(['carnet', 'export_donnees', 'journal', 'marche', 'rappels_locaux', 'stocks', 'ventes']);
    // Compatibility (Q-ESSAI-MS-01): with enforcement off the signed token of such an account never reads as read-only: status stays `gratuit`,
    // read_only false, the v1 claims (plan, features) are those of the free plan, so a v1 app and a v2 app both see no change.
    const { payload } = await jwtVerify(m.entitlements.token, s.app.get(KeysService).public, { issuer: 'recallfarm' });
    expect(payload).toMatchObject({ v: '2', enforcement: 'off', status: 'gratuit', read_only: false, plan: 'decouverte', features: m.entitlements.features, grants: [] });
    expect(payload.read_only_reason ?? null).toBeNull();
    const c = await current(w);
    expect(fragment.errors(c, 'CurrentSubscriptionV2View')).toEqual([]);
    expect(c).toMatchObject({ plan: 'decouverte', status: 'gratuit', subscription: null, price: null });
  });

  it('a paid account: plan, features, quotas, dates as before; the farm of the owner is in the perimeter with its right', async () => {
    const w = await s.login(phone());
    await setSub(w, { expires: '2099-01-01T00:00:00Z', grace: '2099-01-08T00:00:00Z' });
    const farmId = randomUUID();
    const farm = await s.http.post('/v1/farms').set(as(w)).send({ id: farmId, name: 'Ferme A', country: 'CM', speculations: ['volaille'] });
    expect(farm.status).toBe(201);
    const m = await me(w);
    expect(fragment.errors(m.entitlements, 'EntitlementsView')).toEqual([]);
    expect(m.entitlements).toMatchObject({ status: 'actif', plan: 'pro', expires_at: '2099-01-01T00:00:00.000Z', grace_until: '2099-01-08T00:00:00.000Z', quotas: { farms: 3, cameras: 2, sms_per_month: 60 }, source: { account_type: 'user', account_id: w.id }, account: [0] });
    expect(m.entitlements.farms).toEqual([{ farm_id: farm.body.id, grants: [0] }]);
    expect(m.entitlements.grants[0]).toMatchObject({ kind: 'paye', plan: 'pro', rank: 1, state: 'en_cours', expires_at: '2099-01-01T00:00:00.000Z' });
    expect(m.entitlements.grants[0].features).toContain('rappels_sms');
    const c = await current(w);
    expect(fragment.errors(c, 'CurrentSubscriptionV2View')).toEqual([]);
    expect(c).toMatchObject({ plan: 'pro', status: 'actif', period: 'mensuel', subscription: { account_type: 'user', account_id: w.id } });
  });

  it('an expired subscription is the free plan again, not read-only', async () => {
    const w = await s.login(phone());
    await setSub(w, { expires: '2026-01-01T00:00:00Z', grace: '2026-01-08T00:00:00Z' });
    expect((await me(w)).entitlements).toMatchObject({ status: 'gratuit', plan: 'decouverte', read_only: false });
  });

  it('the token is v2 and verifies with the platform key', async () => {
    const w = await s.login(phone());
    await setSub(w, { expires: '2099-01-01T00:00:00Z', grace: '2099-01-08T00:00:00Z' });
    const m = await me(w);
    const { payload } = await jwtVerify(m.entitlements.token, s.app.get(KeysService).public, { issuer: 'recallfarm' });
    expect(payload).toMatchObject({ v: '2', sub: w.id, plan: 'pro', status: 'actif', read_only: false, account: [0], allowed_actions: ['rappel_fait'] });
  });
});

describe('startTrial (TrialService)', () => {
  type Source = 'email_verify' | 'otp_verify' | 'me_trial';
  // The address is PROVEN before the call (email_verified_at): only a proven identifier is fingerprinted. The number is proven by the login.
  const start = async (w: Who, p: string, email: string | null = null, source: Source = 'email_verify') => {
    if (email) await s.db.query(`UPDATE users SET email = $2, email_verified_at = now() WHERE id = $1`, [w.id, email]);
    return ds.transaction((m) => trials.startTrial({ id: w.id, phone: p, email, country: 'CM' }, source, m));
  };
  const count = async (table: 'subscriptions' | 'trial_grants', w: Who) =>
    (await s.db.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${table === 'subscriptions' ? 'account_id' : 'user_id'} = $1`, [w.id])).rows[0].n as number;

  it('starts the trial from the pack: a subscriptions row essai, a trial_grants row of fingerprints only, the views conform', async () => {
    const p = phone();
    const w = await s.login(p);
    const r = await start(w, p, 'Aminata.Diallo+promo@Example.CM');
    expect(r).toMatchObject({ outcome: 'essai_demarre', already: false, trial: { code: 'essai_standard', plan: 'pro', duration_days: 5, timezone: 'Africa/Douala' } });
    const sub = (await s.db.query(`SELECT * FROM subscriptions WHERE account_id = $1`, [w.id])).rows[0];
    expect(sub).toMatchObject({ account_type: 'user', plan: 'pro', status: 'essai', trial_code: 'essai_standard', grace_until: null });
    // end = midnight (Africa/Douala, UTC+1) at the end of the day "start date + 5" (annexe B): 23:00 UTC, between 5 and 6 days after the start
    expect(new Date(sub.expires_at).toISOString().endsWith('T23:00:00.000Z')).toBe(true);
    const days = (new Date(sub.expires_at).getTime() - new Date(sub.started_at).getTime()) / 86_400_000;
    expect(days).toBeGreaterThan(5);
    expect(days).toBeLessThanOrEqual(6);
    const grant = (await s.db.query(`SELECT * FROM trial_grants WHERE user_id = $1`, [w.id])).rows[0];
    expect(grant).toMatchObject({ hash_key_id: 'k1', trial_code: 'essai_standard', source: 'email_verify' });
    expect(grant.phone_hmac).toMatch(/^[0-9a-f]{64}$/);
    expect(grant.email_hmac).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(grant)).not.toContain(p);
    expect(JSON.stringify(grant)).not.toMatch(/diallo/i);
    const m = await me(w);
    expect(fragment.errors(m.entitlements, 'EntitlementsView')).toEqual([]);
    expect(m.entitlements).toMatchObject({ status: 'essai', plan: 'pro', read_only: false, grace_until: null, quotas: { sms_per_month: 10, farms: 1, cameras: 0 }, trial: { code: 'essai_standard', timezone: 'Africa/Douala' } });
    expect(m.entitlements.trial.last_day).toBe(r.outcome === 'essai_demarre' ? r.last_day : '');
    expect(m.entitlements.trial.last_day).toBe(new Date(new Date(sub.expires_at).getTime() - 1).toLocaleDateString('en-CA', { timeZone: 'Africa/Douala' }));
    expect(m.entitlements.grants[0]).toMatchObject({ kind: 'essai', grace_until: null, quotas: { sms_per_month: 10, farms: 1, cameras: 0 } });
    const c = await current(w);
    expect(fragment.errors(c, 'CurrentSubscriptionV2View')).toEqual([]);
    expect(c).toMatchObject({ status: 'essai', plan: 'pro', price: null });
  });

  it('idempotent: a second call returns the same trial (already) and writes nothing', async () => {
    const p = phone();
    const w = await s.login(p);
    const a = await start(w, p, 'idem@example.cm');
    const b = await start(w, p, 'idem@example.cm', 'me_trial');
    expect(a).toMatchObject({ outcome: 'essai_demarre', already: false });
    expect(b).toMatchObject({ outcome: 'essai_demarre', already: true, subscription_id: a.outcome === 'essai_demarre' ? a.subscription_id : '' });
    expect(await count('trial_grants', w)).toBe(1);
    expect(await count('subscriptions', w)).toBe(1);
  });

  it('simultaneous confirmations for the same account give one trial', async () => {
    const p = phone();
    const w = await s.login(p);
    const all = await Promise.all([1, 2, 3, 4].map(() => start(w, p, 'race@example.cm')));
    expect(all.filter((r) => r.outcome === 'essai_demarre' && !r.already)).toHaveLength(1);
    expect(all.every((r) => r.outcome === 'essai_demarre')).toBe(true);
    expect(await count('trial_grants', w)).toBe(1);
  });

  it('two accounts racing on the same ADDRESS: exactly one trial, the other is essai_deja_utilise and its transaction goes on', async () => {
    const pa = phone();
    const wa = await s.login(pa);
    const pb = phone();
    const wb = await s.login(pb);
    const [ra, rb] = await Promise.all([start(wa, pa, 'course@example.cm'), start(wb, pb, 'COURSE+x@example.cm')]);
    expect([ra.outcome, rb.outcome].sort()).toEqual(['essai_deja_utilise', 'essai_demarre']);
    expect((await count('subscriptions', wa)) + (await count('subscriptions', wb))).toBe(1);
  });

  it('refused when the NUMBER already had a trial (another account, other address), and when the ADDRESS already had one (other number; +tag and case folded)', async () => {
    const p1 = phone();
    const w1 = await s.login(p1);
    expect((await start(w1, p1, 'premier@example.cm')).outcome).toBe('essai_demarre');
    // the first account leaves with its number (changed here); a new account gets that number: the trial is NOT given again
    await s.db.query(`UPDATE users SET phone = $2 WHERE id = $1`, [w1.id, phone()]);
    const w2 = await s.login(phone());
    await s.db.query(`UPDATE users SET phone = $2 WHERE id = $1`, [w2.id, p1]);
    expect(await start(w2, p1, 'autre@example.cm')).toEqual({ outcome: 'essai_deja_utilise' });
    const p3 = phone();
    const w3 = await s.login(p3);
    expect(await start(w3, p3, 'Premier+essai2@EXAMPLE.cm')).toEqual({ outcome: 'essai_deja_utilise' });
    expect((await count('subscriptions', w2)) + (await count('subscriptions', w3)) + (await count('trial_grants', w2)) + (await count('trial_grants', w3))).toBe(0);
  });

  it('a trial that is OVER is a trial already used (never essai_demarre again); an ENDED paid subscription does not forbid the trial: its row is converted', async () => {
    const p = phone();
    const w = await s.login(p);
    expect((await start(w, p, 'fini@example.cm')).outcome).toBe('essai_demarre');
    await s.db.query(`UPDATE subscriptions SET expires_at = now() - interval '1 hour' WHERE account_id = $1`, [w.id]);
    expect(await start(w, p, 'fini@example.cm')).toEqual({ outcome: 'essai_deja_utilise' });
    // an old paid subscription, over, on an account that never had a trial: converted
    const p2 = phone();
    const w2 = await s.login(p2);
    await setSub(w2, { plan: 'pro', expires: '2026-10-01T00:00:00Z', grace: '2026-10-08T00:00:00Z' });
    await s.db.query(`UPDATE subscriptions SET price_minor = 2500, currency = 'XAF', payment_provider = 'orange_money' WHERE account_id = $1`, [w2.id]);
    expect((await start(w2, p2, 'ancien@example.cm')).outcome).toBe('essai_demarre');
    const row = (await s.db.query(`SELECT * FROM subscriptions WHERE account_id = $1`, [w2.id])).rows[0];
    expect(row).toMatchObject({ status: 'essai', trial_code: 'essai_standard', grace_until: null, price_minor: null, currency: null, payment_provider: null });
    expect(await count('subscriptions', w2)).toBe(1);
  });

  it('neither identifier proven (number not verified, no proven address): essai_indisponible, nothing written', async () => {
    const p = phone();
    const w = await s.login(p);
    await s.db.query(`UPDATE users SET phone_verified_at = NULL WHERE id = $1`, [w.id]);
    expect(await ds.transaction((m) => trials.startTrial({ id: w.id, phone: p, email: 'nonprouve@example.cm', country: 'CM' }, 'me_trial', m))).toEqual({ outcome: 'essai_indisponible', reason: 'aucun_identifiant_prouve' });
    expect(await count('trial_grants', w)).toBe(0);
    expect(await count('subscriptions', w)).toBe(0);
  });

  it('an account that already holds a paid subscription: essai_deja_utilise, nothing written', async () => {
    const p = phone();
    const w = await s.login(p);
    await setSub(w, { expires: '2099-01-01T00:00:00Z' });
    expect(await start(w, p, 'paye@example.cm')).toEqual({ outcome: 'essai_deja_utilise' });
    expect(await count('trial_grants', w)).toBe(0);
  });

  it('an unknown account: essai_indisponible; a rolled back caller transaction leaves no trial, a committed one keeps it', async () => {
    expect(await start({ token: '', id: randomUUID() }, '+237691999999')).toEqual({ outcome: 'essai_indisponible', reason: 'compte_inconnu' });
    const p = phone();
    const w = await s.login(p);
    await s.db.query(`UPDATE users SET email = 'rollback@example.cm', email_verified_at = now() WHERE id = $1`, [w.id]);
    await expect(
      ds.transaction(async (m) => {
        expect((await trials.startTrial({ id: w.id, phone: p, email: 'rollback@example.cm', country: 'CM' }, 'email_verify', m)).outcome).toBe('essai_demarre');
        throw new Error('rollback voulu');
      }),
    ).rejects.toThrow('rollback voulu');
    expect(await count('subscriptions', w)).toBe(0);
    expect(await count('trial_grants', w)).toBe(0);
    expect((await start(w, p, 'rollback@example.cm')).outcome).toBe('essai_demarre');
    expect(await count('subscriptions', w)).toBe(1);
  });

  it('rotation of the pepper: a trial given under the previous key is still refused, the new one writes with its own identifier', async () => {
    const p = phone();
    const w = await s.login(p);
    expect((await start(w, p, 'rot@example.cm')).outcome).toBe('essai_demarre');
    process.env.TRIAL_HASH_PEPPER = Buffer.alloc(40, 5).toString('base64');
    process.env.TRIAL_HASH_KEY_ID = 'k2';
    process.env.TRIAL_HASH_PEPPERS_PREVIOUS = `k1:${PEPPER}`;
    try {
      await s.db.query(`UPDATE users SET phone = $2 WHERE id = $1`, [w.id, phone()]);
      const w2 = await s.login(phone());
      await s.db.query(`UPDATE users SET phone = $2 WHERE id = $1`, [w2.id, p]);
      expect(await start(w2, p, 'neuf@example.cm')).toEqual({ outcome: 'essai_deja_utilise' });
      const p3 = phone();
      const w3 = await s.login(p3);
      expect((await start(w3, p3, 'nouveau@example.cm')).outcome).toBe('essai_demarre');
      expect((await s.db.query(`SELECT hash_key_id FROM trial_grants WHERE user_id = $1`, [w3.id])).rows[0].hash_key_id).toBe('k2');
    } finally {
      delete process.env.TRIAL_HASH_KEY_ID;
      delete process.env.TRIAL_HASH_PEPPERS_PREVIOUS;
      process.env.TRIAL_HASH_PEPPER = PEPPER;
    }
  });
});

describe('TRIAL_ENFORCEMENT=on: statuses, reason, retired plan', () => {
  it('a live trial then an ended trial: essai then lecture_seule / essai_termine; the views conform; the token carries the read-only state', async () => {
    const w = await s.login(phone());
    await setSub(w, { status: 'essai', trial_code: 'essai_standard', started: new Date(Date.now() - 86_400_000).toISOString(), expires: new Date(Date.now() + 86_400_000).toISOString() });
    enforce('on');
    expect((await me(w)).entitlements).toMatchObject({ status: 'essai', read_only: false });
    const ended = new Date(Date.now() - 3_600_000).toISOString();
    await setSub(w, { status: 'essai', trial_code: 'essai_standard', started: new Date(Date.now() - 6 * 86_400_000).toISOString(), expires: ended });
    const m = await me(w);
    expect(fragment.errors(m.entitlements, 'EntitlementsView')).toEqual([]);
    expect(m.entitlements).toMatchObject({ enforcement: 'on', status: 'lecture_seule', read_only: true, read_only_reason: 'essai_termine', read_only_since: ended, plan: 'pro', ends_at: null, quotas: { sms_per_month: 0, farms: 1, cameras: 0 } });
    expect(m.entitlements.features).toEqual(m.entitlements.grants[0].features);
    const { payload } = await jwtVerify(m.entitlements.token, s.app.get(KeysService).public, { issuer: 'recallfarm' });
    expect(payload).toMatchObject({ v: '2', enforcement: 'on', status: 'lecture_seule', read_only: true });
    const c = await current(w);
    expect(fragment.errors(c, 'CurrentSubscriptionV2View')).toEqual([]);
    expect(c).toMatchObject({ status: 'lecture_seule', plan: 'pro' });
    expect(c.entitlements.enforcement).toBe('on');
    enforce('off');
    expect((await current(w)).entitlements).toMatchObject({ enforcement: 'off', status: 'gratuit', read_only: false });
  });

  it('no subscription: lecture_seule / aucun_droit, no plan (never the free plan); a right on the retired plan is not emitted', async () => {
    const w = await s.login(phone());
    enforce('on');
    const m = await me(w);
    expect(fragment.errors(m.entitlements, 'EntitlementsView')).toEqual([]);
    expect(m.entitlements).toMatchObject({ status: 'lecture_seule', read_only: true, read_only_reason: 'aucun_droit', plan: null, features: [], grants: [], source: { account_type: 'none', account_id: null } });
    await setSub(w, { plan: 'decouverte', expires: null });
    ent.invalidateAll();
    expect((await me(w)).entitlements).toMatchObject({ status: 'lecture_seule', read_only_reason: 'aucun_droit', plan: null, grants: [] });
  });

  it('paid then ended after the grace: abonnement_termine with the plan of the last right', async () => {
    const w = await s.login(phone());
    await setSub(w, { expires: '2026-10-01T00:00:00Z', grace: '2026-10-08T00:00:00Z' });
    enforce('on');
    expect((await me(w)).entitlements).toMatchObject({ status: 'lecture_seule', read_only_reason: 'abonnement_termine', plan: 'pro', read_only_since: '2026-10-08T00:00:00.000Z' });
  });
});
