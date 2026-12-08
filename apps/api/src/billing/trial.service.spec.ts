/** TrialService.startTrial (BB-01, contract x-trial-start): the outcomes that need no database row; the rest is in test/entitlements-v2.e2e-spec.ts. */
import { DataSource, EntityManager } from 'typeorm';
import { KeysService } from '../common/keys.service';
import { resolvePacks } from '../params/engine/resolution';
import { PackDoc, ParamObject } from '../params/engine/types';
import { ParamsService } from '../params/params.service';
import { EntitlementsService } from './entitlements.service';
import { TrialService } from './trial.service';

const objects: ParamObject[] = [
  { kind: 'plan', code: 'pro', rank: 1, features: ['carnet'], quotas: { farms: 3 } },
  { kind: 'trial', code: 'essai_standard', plan: 'pro', duration_days: 5, quotas: { farms: 1 }, quota_period: 'essai' },
];
const user = { id: 'u1', phone: '+237690000001', email: 'a@b.cm', country: 'CM' };
const PROVEN = { id: 'u1', phone_verified_at: new Date(), email_verified_at: new Date() };
const pepper = Buffer.alloc(40, 3).toString('base64');

function make(packs: ParamObject[] = objects, queries: Array<(sql: string) => unknown[] | null> = []) {
  const params = new ParamsService({} as DataSource, {} as KeysService);
  jest.spyOn(params, 'resolveBase').mockResolvedValue(resolvePacks([{ pack: 'global.x', version: '1.0.0', level: 'global', objects: packs } as PackDoc]));
  jest.spyOn(params, 'countryTimezone').mockResolvedValue('Africa/Douala');
  const ent = { invalidate: jest.fn() } as unknown as EntitlementsService;
  const svc = new TrialService(params, ent);
  const calls: string[] = [];
  const m = {
    query: jest.fn(async (sql: string) => {
      calls.push(sql);
      for (const q of queries) {
        const r = q(sql);
        if (r) return r;
      }
      return [];
    }),
  } as unknown as EntityManager;
  const errorSpy = jest.spyOn((svc as unknown as { logger: { error: (x: string) => void } }).logger, 'error').mockImplementation(() => undefined);
  return { svc, m, calls, ent, params, errorSpy };
}
afterEach(() => {
  delete process.env.TRIAL_HASH_PEPPER;
  jest.restoreAllMocks();
});

describe('startTrial', () => {
  it('a source outside the three triggers is a programming error', async () => {
    const { svc, m } = make();
    await expect(svc.startTrial(user, 'web' as never, m)).rejects.toThrow('source inconnue');
  });

  it('no pepper: essai_indisponible, logged, nothing read or written', async () => {
    const { svc, m, errorSpy, calls } = make();
    expect(await svc.startTrial(user, 'otp_verify', m)).toEqual({ outcome: 'essai_indisponible' });
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('TRIAL_HASH_PEPPER'));
    expect(calls).toEqual([]);
  });

  it('no trial object for the country: essai_indisponible', async () => {
    process.env.TRIAL_HASH_PEPPER = pepper;
    const { svc, m } = make(objects.filter((o) => o.kind !== 'trial'));
    jest.spyOn(ParamsService.prototype, 'trial');
    expect(await svc.startTrial(user, 'me_trial', m)).toEqual({ outcome: 'essai_indisponible' });
  });

  it('an impossible window (unknown zone): essai_indisponible, logged', async () => {
    process.env.TRIAL_HASH_PEPPER = pepper;
    const { svc, m, params, errorSpy } = make();
    jest.spyOn(params, 'countryTimezone').mockResolvedValue('Pas/UneZone');
    expect(await svc.startTrial(user, 'email_verify', m)).toEqual({ outcome: 'essai_indisponible' });
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('invalid_timezone'));
  });

  it('an unknown account: essai_indisponible', async () => {
    process.env.TRIAL_HASH_PEPPER = pepper;
    const { svc, m } = make();
    expect(await svc.startTrial(user, 'email_verify', m)).toEqual({ outcome: 'essai_indisponible' });
  });

  it('neither identifier proven: essai_indisponible; only the number proven: the address fingerprint is NULL (migration 028)', async () => {
    process.env.TRIAL_HASH_PEPPER = pepper;
    const none = make(objects, [(sql) => (/FOR UPDATE/.test(sql) ? [{ id: 'u1', phone_verified_at: null, email_verified_at: null }] : null)]);
    expect(await none.svc.startTrial(user, 'email_verify', none.m)).toEqual({ outcome: 'essai_indisponible' });
    // an address given but not proven does not count
    expect(none.calls.some((c) => /trial_grants/.test(c))).toBe(false);
    const phoneOnly = make(objects, [(sql) => (/FOR UPDATE/.test(sql) ? [{ ...PROVEN, email_verified_at: null }] : null), (sql) => (/INSERT INTO trial_grants/.test(sql) ? [{ id: 'g' }] : null), (sql) => (/INSERT INTO subscriptions/.test(sql) ? [{ id: 's1' }] : null)]);
    expect((await phoneOnly.svc.startTrial(user, 'otp_verify', phoneOnly.m)).outcome).toBe('essai_demarre');
    const insert = (phoneOnly.m.query as jest.Mock).mock.calls.find((c) => /INSERT INTO trial_grants/.test(c[0]));
    expect(insert[1][0]).toMatch(/^[0-9a-f]{64}$/);
    expect(insert[1][1]).toBeNull();
    const emailOnly = make(objects, [(sql) => (/FOR UPDATE/.test(sql) ? [{ ...PROVEN, phone_verified_at: null }] : null), (sql) => (/INSERT INTO trial_grants/.test(sql) ? [{ id: 'g' }] : null), (sql) => (/INSERT INTO subscriptions/.test(sql) ? [{ id: 's1' }] : null)]);
    await emailOnly.svc.startTrial(user, 'email_verify', emailOnly.m);
    const ins2 = (emailOnly.m.query as jest.Mock).mock.calls.find((c) => /INSERT INTO trial_grants/.test(c[0]));
    expect(ins2[1][0]).toBeNull();
    expect(ins2[1][1]).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a conflict on the fingerprints (ON CONFLICT DO NOTHING returns no row): essai_deja_utilise, no subscription written, cache untouched', async () => {
    process.env.TRIAL_HASH_PEPPER = pepper;
    const { svc, m, calls, ent } = make(objects, [(sql) => (/FOR UPDATE/.test(sql) ? [PROVEN] : null)]);
    expect(await svc.startTrial(user, 'email_verify', m)).toEqual({ outcome: 'essai_deja_utilise' });
    expect(calls.some((c) => /INSERT INTO trial_grants/.test(c) && /ON CONFLICT DO NOTHING/.test(c))).toBe(true);
    expect(calls.some((c) => /INSERT INTO subscriptions/.test(c))).toBe(false);
    expect(ent.invalidate).not.toHaveBeenCalled();
  });

  it('written: both inserts, the cache of the account invalidated, last_day in the country zone', async () => {
    process.env.TRIAL_HASH_PEPPER = pepper;
    const { svc, m, ent } = make(objects, [
      (sql) => (/FOR UPDATE/.test(sql) ? [PROVEN] : null),
      (sql) => (/INSERT INTO trial_grants/.test(sql) ? [{ id: 'g1' }] : null),
      (sql) => (/INSERT INTO subscriptions/.test(sql) ? [{ id: 's1' }] : null),
    ]);
    const r = await svc.startTrial(user, 'otp_verify', m, new Date('2026-12-10T12:00:00Z'));
    expect(r).toMatchObject({ outcome: 'essai_demarre', already: false, subscription_id: 's1', last_day: '2026-12-15', trial: { code: 'essai_standard', duration_days: 5, expires_at: '2026-12-15T23:00:00.000Z' } });
    expect(ent.invalidate).toHaveBeenCalledWith('user', 'u1');
  });

  it('this account already holds this trial: essai_demarre with already; another subscription: essai_deja_utilise', async () => {
    process.env.TRIAL_HASH_PEPPER = pepper;
    const base = { id: 's1', status: 'essai', trial_code: 'essai_standard', plan: 'pro', started_at: '2026-12-10T12:00:00Z', expires_at: '2026-12-15T23:00:00Z' };
    const run = (sub: Record<string, unknown>, grant: unknown[]) =>
      make(objects, [(sql) => (/FOR UPDATE/.test(sql) ? [PROVEN] : null), (sql) => (/FROM subscriptions/.test(sql) ? [sub] : null), (sql) => (/FROM trial_grants WHERE user_id/.test(sql) ? grant : null)]);
    const a = run(base, [{ id: 'g' }]);
    expect(await a.svc.startTrial(user, 'me_trial', a.m)).toMatchObject({ outcome: 'essai_demarre', already: true, subscription_id: 's1', last_day: '2026-12-15' });
    const b = run({ ...base, status: 'actif' }, []);
    expect(await b.svc.startTrial(user, 'me_trial', b.m)).toEqual({ outcome: 'essai_deja_utilise' });
    const c = run(base, []);
    expect(await c.svc.startTrial(user, 'me_trial', c.m)).toEqual({ outcome: 'essai_deja_utilise' });
  });

  it('a fingerprint already known under any active key: essai_deja_utilise', async () => {
    process.env.TRIAL_HASH_PEPPER = pepper;
    const { svc, m } = make(objects, [(sql) => (/FOR UPDATE/.test(sql) ? [PROVEN] : null), (sql) => (/hash_key_id = \$1 AND/.test(sql) ? [{ id: 'g' }] : null)]);
    expect(await svc.startTrial(user, 'email_verify', m)).toEqual({ outcome: 'essai_deja_utilise' });
  });
});
