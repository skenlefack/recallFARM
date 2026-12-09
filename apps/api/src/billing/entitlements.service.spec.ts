/**
 * EntitlementsService v2 (BB-01, ADR-018, D-11, EF-ABO-02, RG-ABO-01) on synthetic packs and a fake database: statuses, reason, reserve of
 * rights with features and quotas, TRIAL_ENFORCEMENT off (former behaviour) and on, farms of the perimeter, cache of 60 s, token v2, refusals of startTrial.
 * The real database is covered by test/entitlements-v2.e2e-spec.ts.
 */
import { generateKeyPairSync } from 'crypto';
import { decodeJwt } from 'jose';
import { DataSource } from 'typeorm';
import { AccessService } from '../common/access.service';
import { KeysService } from '../common/keys.service';
import { reloadConfig } from '../config';
import { Subscription } from '../database/entities';
import { resolvePacks } from '../params/engine/resolution';
import { PackDoc, ParamObject } from '../params/engine/types';
import { ParamsService } from '../params/params.service';
import { EntitlementsService, grantOf, localDate, readOnlyQuotas } from './entitlements.service';
import { trialPeppers } from './trial-fingerprints';

const NOW = new Date('2026-12-10T12:00:00Z');
const PAST = '2026-12-01T00:00:00Z';
const FUTURE = '2026-12-20T00:00:00Z';
const objects: ParamObject[] = [
  { kind: 'plan', code: 'decouverte', rank: 0, features: ['carnet'], quotas: { farms: 1, sms_per_month: 0 }, retired: true },
  { kind: 'plan', code: 'pro', rank: 1, features: ['carnet', 'rappels_sms'], quotas: { farms: 3, cameras: 2, sms_per_month: 60 } },
  { kind: 'plan', code: 'institution', rank: 3, features: ['*'], quotas: { farms: 100 } },
  { kind: 'trial', code: 'essai_standard', plan: 'pro', duration_days: 5, quotas: { sms_per_month: 10, farms: 1, cameras: 0 }, exclude_features: ['rappels_sms'], quota_period: 'essai' },
  { kind: 'entitlement_policy', code: 'politique_droits', sync_drain_hours: 72, read_only_allowed_actions: ['rappel_fait'], grace_days: 7 },
];
const sub = (over: Partial<Subscription>): Subscription =>
  Object.assign(new Subscription(), { id: 's1', account_type: 'user', account_id: 'u1', plan: 'pro', period: 'mensuel', status: 'actif', trial_code: null, started_at: new Date(PAST), expires_at: new Date(FUTURE), grace_until: null, ...over });

interface Opts {
  farms?: Array<{ id: string; owner_id: string; organisation_id: string | null }>;
  orgs?: string[];
}

function make(rows: Subscription[], packs: ParamObject[] = objects, opts: Opts = {}) {
  const calls: string[] = [];
  const query = jest.fn(async (sql: string, params: unknown[]) => {
    calls.push(sql);
    if (/FROM users WHERE id/.test(sql)) return [{ country: 'CM' }];
    if (/FROM organisations WHERE id/.test(sql)) return [{ country: 'CM' }];
    if (/FROM memberships/.test(sql)) return (opts.orgs ?? []).map((organisation_id) => ({ organisation_id }));
    if (/FROM subscriptions s/.test(sql)) {
      const [types, ids] = params as [string[], string[]];
      return rows.filter((r) => types.some((t, i) => t === r.account_type && ids[i] === r.account_id));
    }
    if (/FROM farms WHERE id = ANY/.test(sql)) return opts.farms ?? [];
    throw new Error(`requete inattendue : ${sql}`);
  });
  const ds = { manager: { query } } as unknown as DataSource;
  const params = new ParamsService({} as DataSource, {} as KeysService);
  const resolved = resolvePacks([{ pack: 'global.x', version: '1.0.0', level: 'global', objects: packs } as PackDoc]);
  jest.spyOn(params, 'resolveBase').mockResolvedValue(resolved);
  jest.spyOn(params, 'countryTimezone').mockResolvedValue('Africa/Douala');
  const { privateKey } = generateKeyPairSync('ed25519');
  const keys = { kid: 'k1', private: privateKey } as unknown as KeysService;
  const access = { farmIds: jest.fn(async () => (opts.farms ?? []).map((f) => f.id)) } as unknown as AccessService;
  const reads = () => calls.filter((c) => c.includes('FROM subscriptions')).length;
  return { svc: new EntitlementsService(ds, params, keys, access), query, calls, reads, params };
}

const setEnforcement = (v: string | undefined) => {
  if (v === undefined) delete process.env.TRIAL_ENFORCEMENT;
  else process.env.TRIAL_ENFORCEMENT = v;
  reloadConfig();
};
afterEach(() => {
  setEnforcement(undefined);
  jest.restoreAllMocks();
});

describe('pure helpers', () => {
  it('localDate: the business date in the zone, not in UTC', () => {
    expect(localDate(Date.parse('2026-12-10T23:30:00Z'), 'Africa/Douala')).toBe('2026-12-11');
    expect(localDate(Date.parse('2026-12-10T23:30:00Z'), 'UTC')).toBe('2026-12-10');
  });

  it('readOnlyQuotas: only the monthly (sending) quotas fall to 0', () => {
    expect(readOnlyQuotas({ sms_per_month: 60, farms: 3, cameras: 2 })).toEqual({ sms_per_month: 0, farms: 3, cameras: 2 });
  });

  it('trialPeppers: absent, short, or invalid identifier = null; rotation lists the previous keys, skipping malformed ones', () => {
    const b = (n: number) => Buffer.alloc(n, 7).toString('base64');
    expect(trialPeppers({})).toBeNull();
    expect(trialPeppers({ TRIAL_HASH_PEPPER: b(16) })).toBeNull();
    expect(trialPeppers({ TRIAL_HASH_PEPPER: b(32), TRIAL_HASH_KEY_ID: 'bad id!' })).toBeNull();
    const ps = trialPeppers({ TRIAL_HASH_PEPPER: b(32), TRIAL_HASH_KEY_ID: 'k2', TRIAL_HASH_PEPPERS_PREVIOUS: `k1:${b(32)}, k0:${b(8)}, k2:${b(40)}, :${b(32)}, nokey` });
    expect(ps?.map((p) => p.id)).toEqual(['k2', 'k1']);
    expect(trialPeppers({ TRIAL_HASH_PEPPER: b(32) })?.[0].id).toBe('k1');
  });

  it('grantOf: retired plan refused only once enforced; unknown plan never; suspended and closed keep their state; the trial uses the trial quotas', () => {
    const r = resolvePacks([{ pack: 'global.x', version: '1.0.0', level: 'global', objects } as PackDoc]);
    const p = new ParamsService({} as DataSource, {} as KeysService);
    const c = { plans: p.plans(r), offered: p.offeredPlans(r), trial: p.trial(r) };
    expect(grantOf(sub({ plan: 'decouverte' }), c, true)).toBeNull();
    expect(grantOf(sub({ plan: 'decouverte' }), c, false)?.plan).toBe('decouverte');
    expect(grantOf(sub({ plan: 'inconnue' }), c, false)).toBeNull();
    expect(grantOf(sub({ status: 'suspendu' }), c, true)?.state).toBe('suspendu');
    expect(grantOf(sub({ status: 'cloture' }), c, true)?.state).toBe('cloture');
    expect(grantOf(sub({ status: 'grace' }), c, true)?.state).toBe('en_cours');
    const t = grantOf(sub({ status: 'essai', trial_code: 'essai_standard', grace_until: new Date(FUTURE) }), c, true)!;
    expect(t).toMatchObject({ kind: 'essai', grace_until: null, features: ['carnet'], quotas: { sms_per_month: 10, farms: 1, cameras: 0 } });
    // a wildcard plan lists every feature of the offered plans, never the wildcard itself; a trial with no trial object keeps the plan's own quotas
    expect(grantOf(sub({ plan: 'institution' }), c, true)?.features).toEqual(['carnet', 'rappels_sms']);
    expect(grantOf(sub({ status: 'essai', plan: 'institution', trial_code: 'x' }), { ...c, trial: null }, true)?.quotas).toEqual({ farms: 100 });
  });
});

describe('forFarm / forOrganisation / forUser: statuses and reasons (enforcement ON)', () => {
  beforeEach(() => setEnforcement('on'));
  const farm = { owner_id: 'u1', organisation_id: null, country: 'CM' };

  it('a live trial: status essai, trial quotas, trial state with last_day in the country zone, never a grace', async () => {
    const { svc } = make([sub({ status: 'essai', trial_code: 'essai_standard', started_at: new Date('2026-12-08T10:00:00Z'), expires_at: new Date('2026-12-13T23:00:00Z'), grace_until: new Date(FUTURE) })]);
    const e = await svc.forFarm(farm, NOW);
    expect(e).toMatchObject({
      status: 'essai', plan: 'pro', read_only: false, read_only_reason: null, features: ['carnet'], quotas: { sms_per_month: 10, farms: 1, cameras: 0 },
      ends_at: '2026-12-13T23:00:00.000Z', grace_until: null, source: { account_type: 'user', account_id: 'u1' }, server_time: NOW.toISOString(), allowed_actions: ['rappel_fait'],
    });
    expect(e.trial).toEqual({ code: 'essai_standard', plan: 'pro', duration_days: 5, started_at: '2026-12-08T10:00:00.000Z', expires_at: '2026-12-13T23:00:00.000Z', last_day: '2026-12-13', timezone: 'Africa/Douala' });
    expect(e.account).toEqual([0]);
  });

  it('an ended trial: lecture_seule, essai_termine, read_only_since = its end, monthly quotas at 0, features kept (screens stay readable)', async () => {
    const { svc } = make([sub({ status: 'essai', trial_code: 'essai_standard', started_at: new Date('2026-12-01T10:00:00Z'), expires_at: new Date('2026-12-06T23:00:00Z') })]);
    const e = await svc.forFarm(farm, NOW);
    expect(e).toMatchObject({
      status: 'lecture_seule', read_only: true, read_only_reason: 'essai_termine', read_only_since: '2026-12-06T23:00:00.000Z', ends_at: null, plan: 'pro', features: ['carnet'],
      quotas: { sms_per_month: 0, farms: 1, cameras: 0 },
    });
    expect(e.trial?.last_day).toBe('2026-12-06');
  });

  it('paid then ended after the grace: abonnement_termine, plan of the last right (never decouverte)', async () => {
    const { svc } = make([sub({ expires_at: new Date('2026-11-01T00:00:00Z'), grace_until: new Date('2026-11-08T00:00:00Z') })]);
    const e = await svc.forFarm(farm, NOW);
    expect(e).toMatchObject({
      status: 'lecture_seule', read_only_reason: 'abonnement_termine', plan: 'pro', read_only_since: '2026-11-08T00:00:00.000Z',
      quotas: { sms_per_month: 0, farms: 3, cameras: 2 }, expires_at: '2026-11-01T00:00:00.000Z',
    });
  });

  it('in the grace: status grace', async () => {
    const { svc } = make([sub({ expires_at: new Date('2026-12-09T00:00:00Z'), grace_until: new Date('2026-12-16T00:00:00Z') })]);
    expect(await svc.forFarm(farm, NOW)).toMatchObject({ status: 'grace', read_only: false, ends_at: '2026-12-16T00:00:00.000Z' });
  });

  it('no subscription: lecture_seule, aucun_droit, no plan, no features, a null source', async () => {
    const { svc } = make([]);
    expect(await svc.forFarm(farm, NOW)).toMatchObject({
      status: 'lecture_seule', read_only_reason: 'aucun_droit', plan: null, features: [], quotas: {}, source: { account_type: 'none', account_id: null }, trial: null, read_only_since: null,
    });
  });

  it('a right on a retired plan is never emitted: the account has no right', async () => {
    const { svc } = make([sub({ plan: 'decouverte', expires_at: null })]);
    const e = await svc.forFarm(farm, NOW);
    expect(e).toMatchObject({ status: 'lecture_seule', read_only_reason: 'aucun_droit', plan: null });
    expect(e.grants).toEqual([]);
  });

  it('the organisation pays for the farm: the highest live right wins (organisation over an ended trial of the owner)', async () => {
    const rows = [sub({ status: 'essai', trial_code: 't', expires_at: new Date(PAST) }), sub({ id: 's2', account_type: 'organisation', account_id: 'o1', plan: 'institution', expires_at: null })];
    const { svc } = make(rows);
    const e = await svc.forFarm({ ...farm, organisation_id: 'o1' }, NOW);
    expect(e).toMatchObject({ status: 'actif', plan: 'institution', source: { account_type: 'organisation', account_id: 'o1' } });
    expect(e.grants.map((g) => g.plan).sort()).toEqual(['institution', 'pro']);
    expect((await svc.forOrganisation('o1', NOW)).plan).toBe('institution');
  });

  it('forUser: own rights plus those of the organisations they belong to; the farms of the perimeter reference the reserve by index; token v2 claims', async () => {
    const rows = [
      sub({ account_id: 'u1', expires_at: new Date('2026-11-01T00:00:00Z'), grace_until: null }),
      sub({ id: 's2', account_id: 'u2', plan: 'institution', expires_at: null }),
      sub({ id: 's3', account_type: 'organisation', account_id: 'o1', plan: 'pro', expires_at: new Date(FUTURE) }),
    ];
    const farms = [
      { id: 'f1', owner_id: 'u1', organisation_id: null },
      { id: 'f2', owner_id: 'u2', organisation_id: 'o1' },
      { id: 'f3', owner_id: 'u3', organisation_id: null },
    ];
    const { svc } = make(rows, objects, { farms, orgs: ['o1'] });
    const e = await svc.forUser('u1', true, NOW);
    // account = its own (ended) right and the organisation's (live): active through the organisation
    expect(e).toMatchObject({ status: 'actif', plan: 'pro', farms_truncated: false });
    expect(e.account).toEqual([0, 1]);
    expect(e.grants.map((g) => `${g.plan}:${g.expires_at}`)).toEqual(['pro:2026-11-01T00:00:00.000Z', 'pro:2026-12-20T00:00:00.000Z', 'institution:null']);
    expect(e.farms).toEqual([
      { farm_id: 'f1', grants: [0] },
      { farm_id: 'f2', grants: [2, 1] },
      { farm_id: 'f3', grants: [] },
    ]);
    const claims = decodeJwt(e.token as string);
    expect(claims).toMatchObject({ v: '2', sub: 'u1', plan: 'pro', status: 'actif', read_only: false, account: [0, 1], farms_truncated: false, allowed_actions: ['rappel_fait'], trial: null, server_time: NOW.toISOString(), iss: 'recallfarm', enforcement: 'on' });
    expect(claims.grants).toHaveLength(3);
    // exp = latest end among the rights (the organisation's 2026-12-20) + 30 days; a right with no end does not count
    expect(claims.exp).toBe(Math.floor(Date.parse(FUTURE) / 1000) + 30 * 86400);
    expect((await svc.forUser('u1', false, NOW)).token).toBeUndefined();
  });

  it('the reserve holds 50 rights at most and the perimeter 500 farms: the overflow is left out and farms_truncated is set', async () => {
    const owners = Array.from({ length: 60 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    const rows = owners.map((o, i) => sub({ id: `s${i}`, account_id: o, expires_at: null }));
    const farms = owners.map((o, i) => ({ id: `f${i}`, owner_id: o, organisation_id: null }));
    const { svc } = make(rows, objects, { farms });
    const e = await svc.forUser('u1', true, NOW);
    expect(e.grants).toHaveLength(50);
    expect(e.farms).toHaveLength(50);
    expect(e.farms_truncated).toBe(true);
    const many = Array.from({ length: 501 }, (_, i) => ({ id: `f${i}`, owner_id: 'u1', organisation_id: null }));
    const big = make([sub({ expires_at: null })], objects, { farms: many });
    const b = await big.svc.forUser('u1', true, NOW);
    expect(b.farms).toHaveLength(500);
    expect(b.farms_truncated).toBe(true);
  });

  it('a user with no country: 404', async () => {
    const { svc, query } = make([]);
    query.mockImplementationOnce(async () => []);
    await expect(svc.forUser('nobody')).rejects.toMatchObject({ response: { error: { code: 'NOT_FOUND' } } });
  });

  it('assertFeature: 403 PLAN_REQUIRED naming the first offered plan that has the feature (never a retired one)', async () => {
    const { svc } = make([]);
    const e = await svc.forFarm(farm, NOW);
    await expect(svc.assertFeature(e, 'carnet', 'CM')).rejects.toMatchObject({ response: { error: { code: 'PLAN_REQUIRED', details: { required_plan: 'pro', feature: 'carnet' } } } });
    await expect(svc.assertFeature({ ...e, features: ['carnet'] }, 'carnet', 'CM')).resolves.toBeUndefined();
    await expect(svc.requiredPlanFor('inconnue', 'CM')).resolves.toBe('institution');
  });
});

describe('TRIAL_ENFORCEMENT=off: the visible behaviour of existing accounts does not change', () => {
  const farm = { owner_id: 'u1', organisation_id: null, country: 'CM' };

  it('no live right: status gratuit, plan and features of the lowest plan, never read-only, no source', async () => {
    const { svc } = make([]);
    expect(await svc.forFarm(farm, NOW)).toMatchObject({
      status: 'gratuit', plan: 'decouverte', read_only: false, read_only_reason: null, read_only_since: null, ends_at: null, features: ['carnet'], quotas: { farms: 1, sms_per_month: 0 },
      source: { account_type: 'none', account_id: null },
    });
  });

  it('an expired subscription gives the same free behaviour', async () => {
    const { svc } = make([sub({ expires_at: new Date('2026-11-01T00:00:00Z'), grace_until: new Date('2026-11-08T00:00:00Z') })]);
    expect(await svc.forFarm(farm, NOW)).toMatchObject({ status: 'gratuit', plan: 'decouverte', read_only: false });
  });

  it('a live subscription on the retired plan stays active (as before); a live paid right is unchanged', async () => {
    expect(await make([sub({ plan: 'decouverte', expires_at: null })]).svc.forFarm(farm, NOW)).toMatchObject({ status: 'actif', plan: 'decouverte' });
    expect(await make([sub({})]).svc.forFarm(farm, NOW)).toMatchObject({ status: 'actif', plan: 'pro', quotas: { farms: 3, cameras: 2, sms_per_month: 60 }, features: ['carnet', 'rappels_sms'] });
  });

  it('no plan in the packs at all: no plan, no feature (nothing invented)', async () => {
    const e = await make([], []).svc.forFarm(farm, NOW);
    expect(e).toMatchObject({ status: 'gratuit', plan: null, features: [], quotas: {}, allowed_actions: [] });
  });

  it('a wildcard lowest plan lists every offered feature', async () => {
    const e = await make([], [{ kind: 'plan', code: 'all', rank: 0, features: ['*'], quotas: {} }, { kind: 'plan', code: 'p', rank: 1, features: ['a', 'b'], quotas: {} }]).svc.forFarm(farm, NOW);
    expect(e.features).toEqual(['a', 'b']);
  });

  it('TRIAL_ENFORCEMENT: off by default, on and off accepted, anything else refuses to start', () => {
    expect(make([]).svc.enforced).toBe(false);
    setEnforcement('on');
    expect(make([]).svc.enforced).toBe(true);
    setEnforcement(' OFF ');
    expect(make([]).svc.enforced).toBe(false);
    setEnforcement('');
    expect(make([]).svc.enforced).toBe(false);
    expect(() => setEnforcement('peut-etre')).toThrow('TRIAL_ENFORCEMENT invalide');
  });
});

describe('writeVerdict and the 60 s cache', () => {
  beforeEach(() => setEnforcement('on'));
  const farm = { id: 'f1', owner_id: 'u1', organisation_id: null, country: 'CM' };

  it('farm scope: allowed when live, refused when ended, allowed for an action of the policy', async () => {
    const live = make([sub({})]);
    expect(await live.svc.writeVerdict({ farm }, 'ecriture', NOW)).toMatchObject({ scope: 'ferme', allowed: true, sync_drain_hours: 72, allowed_actions: ['rappel_fait'] });
    const ended = make([sub({ expires_at: new Date(PAST) })]);
    const v = await ended.svc.writeVerdict({ farm }, 'ecriture', NOW);
    expect(v).toMatchObject({ scope: 'ferme', allowed: false });
    expect(v.state).toMatchObject({ read_only: true, read_only_reason: 'abonnement_termine' });
    expect((await ended.svc.writeVerdict({ farm }, 'rappel_fait', NOW)).allowed).toBe(true);
  });

  it('a policy absent from the packs: no replay window, no permitted action', async () => {
    const { svc } = make([sub({ expires_at: new Date(PAST) })], objects.filter((o) => o.kind !== 'entitlement_policy'));
    expect(await svc.writeVerdict({ farm }, 'rappel_fait', NOW)).toMatchObject({ allowed: false, sync_drain_hours: 0, allowed_actions: [] });
  });

  it('organisation scope and account scope (the user and their organisations)', async () => {
    const { svc } = make([sub({ account_type: 'organisation', account_id: 'o1', expires_at: null })], objects, { orgs: ['o1'] });
    expect(await svc.writeVerdict({ organisation: { id: 'o1', country: 'CM' } }, 'ecriture', NOW)).toMatchObject({ scope: 'organisation', allowed: true });
    expect(await svc.writeVerdict({ organisation: { id: 'o2', country: 'CM' } }, 'ecriture', NOW)).toMatchObject({ scope: 'organisation', allowed: false });
    expect(await svc.writeVerdict({ user_id: 'u9', country: 'CM' }, 'ecriture', NOW)).toMatchObject({ scope: 'compte', allowed: true });
  });

  it('cache: a second decision reads nothing; the state follows the clock inside the 60 s; invalidate() reads again', async () => {
    const { svc, reads } = make([sub({ expires_at: new Date('2026-12-10T12:00:30Z') })]);
    expect((await svc.writeVerdict({ farm }, 'ecriture', NOW)).allowed).toBe(true);
    expect(reads()).toBe(1);
    // 31 s later the right has ended: no stale answer although the rows come from the cache
    expect((await svc.writeVerdict({ farm }, 'ecriture', new Date('2026-12-10T12:00:31Z'))).allowed).toBe(false);
    expect(reads()).toBe(1);
    svc.invalidate('user', 'u1');
    await svc.writeVerdict({ farm }, 'ecriture', NOW);
    expect(reads()).toBe(2);
    svc.invalidateAll();
    await svc.writeVerdict({ farm }, 'ecriture', NOW);
    expect(reads()).toBe(3);
  });

  it('cache: a row older than 60 s is read again; a missing row is cached too', async () => {
    const { svc, reads } = make([]);
    const spy = jest.spyOn(Date, 'now');
    spy.mockReturnValue(1_000_000);
    await svc.writeVerdict({ farm }, 'ecriture', NOW);
    await svc.writeVerdict({ farm }, 'ecriture', NOW);
    spy.mockReturnValue(1_000_000 + 59_999);
    await svc.writeVerdict({ farm }, 'ecriture', NOW);
    expect(reads()).toBe(1);
    spy.mockReturnValue(1_000_000 + 60_000);
    await svc.writeVerdict({ farm }, 'ecriture', NOW);
    expect(reads()).toBe(2);
  });
});
