/**
 * TrialService (BB-01, contract x-trial-start): startTrial outcomes and recordProof (later proof) on a fake manager; the real database is in
 * test/entitlements-v2.e2e-spec.ts and test/entitlements-v2-028.e2e-spec.ts.
 */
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
const user = { id: 'u1', country: 'CM' };
const ROW = { phone: '+237690000001', email: 'a@b.cm', phone_proven: true, email_proven: true };
const pepper = Buffer.alloc(40, 3).toString('base64');
const NOW = new Date('2026-12-10T12:00:00Z');

type Answer = (sql: string, params: unknown[]) => unknown[] | null;
function make(packs: ParamObject[] = objects, queries: Answer[] = []) {
  const params = new ParamsService({} as DataSource, {} as KeysService);
  jest.spyOn(params, 'resolveBase').mockResolvedValue(resolvePacks([{ pack: 'global.x', version: '1.0.0', level: 'global', objects: packs } as PackDoc]));
  jest.spyOn(params, 'countryTimezone').mockResolvedValue('Africa/Douala');
  const ent = { invalidateSoon: jest.fn() } as unknown as EntitlementsService;
  const svc = new TrialService(params, ent);
  const calls: Array<[string, unknown[]]> = [];
  const m = {
    query: jest.fn(async (sql: string, p: unknown[] = []) => {
      calls.push([sql, p]);
      for (const q of queries) {
        const r = q(sql, p);
        if (r) return r;
      }
      return [];
    }),
  } as unknown as EntityManager;
  const logger = (svc as unknown as { logger: { error: (x: string) => void; warn: (x: string) => void } }).logger;
  const errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
  const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const sql = (re: RegExp) => calls.filter(([s]) => re.test(s));
  return { svc, m, calls, sql, ent, params, errorSpy, warnSpy };
}
const lock = (row: Record<string, unknown> | null = ROW): Answer => (sql) => (/FOR UPDATE/.test(sql) && /FROM users/.test(sql) ? (row ? [row] : []) : null);
const sub = (row: Record<string, unknown>): Answer => (sql) => (/FROM subscriptions WHERE account_type/.test(sql) ? [row] : null);
const grantOfUser = (rows: unknown[]): Answer => (sql) => (/FROM trial_grants WHERE user_id/.test(sql) ? rows : null);
const written: Answer[] = [(sql) => (/INSERT INTO trial_grants/.test(sql) ? [{ id: 'g1' }] : null), (sql) => (/INSERT INTO subscriptions|UPDATE subscriptions/.test(sql) ? [{ id: 's1' }] : null)];

beforeEach(() => {
  process.env.TRIAL_HASH_PEPPER = pepper;
});
afterEach(() => {
  delete process.env.TRIAL_HASH_PEPPER;
  jest.restoreAllMocks();
});

describe('startTrial', () => {
  it('a source outside the three triggers is a programming error', async () => {
    const { svc, m } = make();
    await expect(svc.startTrial(user, 'web' as never, m)).rejects.toThrow('source inconnue');
  });

  it('no valid pepper (absent, short, not strict base64): an operating error is THROWN, never an outcome; nothing read or written', async () => {
    for (const bad of [undefined, 'court', ' ' + pepper]) {
      if (bad === undefined) delete process.env.TRIAL_HASH_PEPPER;
      else process.env.TRIAL_HASH_PEPPER = bad;
      const { svc, m, calls } = make();
      await expect(svc.startTrial(user, 'otp_verify', m)).rejects.toThrow('TRIAL_HASH_PEPPER');
      expect(calls).toEqual([]);
    }
  });

  it('no trial object for the country: essai_indisponible', async () => {
    const { svc, m } = make(objects.filter((o) => o.kind !== 'trial'));
    expect(await svc.startTrial(user, 'me_trial', m)).toEqual({ outcome: 'essai_indisponible', reason: 'pays_sans_essai' });
  });

  it('an impossible window (unknown zone): essai_indisponible, logged', async () => {
    const { svc, m, params, errorSpy } = make();
    jest.spyOn(params, 'countryTimezone').mockResolvedValue('Pas/UneZone');
    expect(await svc.startTrial(user, 'email_verify', m)).toEqual({ outcome: 'essai_indisponible', reason: 'fenetre_impossible' });
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('invalid_timezone'));
  });

  it('an unknown account: essai_indisponible', async () => {
    const { svc, m } = make(objects, [lock(null)]);
    expect(await svc.startTrial(user, 'email_verify', m)).toEqual({ outcome: 'essai_indisponible', reason: 'compte_inconnu' });
  });

  it('the number and the address are READ from the locked account row: those the caller passes are ignored', async () => {
    const { svc, m, sql } = make(objects, [lock(), ...written]);
    const r = await svc.startTrial({ ...user, phone: '+237699999999', email: 'victime@example.cm' }, 'otp_verify', m, NOW);
    expect(r.outcome).toBe('essai_demarre');
    expect(sql(/INSERT INTO trial_grants/)).toHaveLength(1);
    const read = sql(/FROM users WHERE id/)[0];
    expect(read[0]).toMatch(/SELECT phone, email, .*FOR UPDATE/s);
    // the fingerprints are those of the row (a@b.cm), not of the caller's address: same call with only the row values gives the same parameters
    const again = make(objects, [lock(), ...written]);
    await again.svc.startTrial(user, 'otp_verify', again.m, NOW);
    expect(sql(/INSERT INTO trial_grants/)[0][1].slice(0, 3)).toEqual(again.sql(/INSERT INTO trial_grants/)[0][1].slice(0, 3));
  });

  it('neither identifier proven: essai_indisponible, no fingerprint read or written; only the number proven: the address fingerprint is NULL; only the address: the number one', async () => {
    const none = make(objects, [lock({ ...ROW, phone_proven: false, email_proven: false })]);
    expect(await none.svc.startTrial(user, 'email_verify', none.m)).toEqual({ outcome: 'essai_indisponible', reason: 'aucun_identifiant_prouve' });
    expect(none.sql(/trial_grants/)).toEqual([]);
    const phoneOnly = make(objects, [lock({ ...ROW, email_proven: false }), ...written]);
    expect((await phoneOnly.svc.startTrial(user, 'otp_verify', phoneOnly.m)).outcome).toBe('essai_demarre');
    const a = phoneOnly.sql(/INSERT INTO trial_grants/)[0][1];
    expect(a[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(a[1]).toBeNull();
    const emailOnly = make(objects, [lock({ ...ROW, phone_proven: false }), ...written]);
    await emailOnly.svc.startTrial(user, 'email_verify', emailOnly.m);
    const b = emailOnly.sql(/INSERT INTO trial_grants/)[0][1];
    expect(b[0]).toBeNull();
    expect(b[1]).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a conflict on the fingerprints (ON CONFLICT DO NOTHING returns no row): essai_deja_utilise, no subscription written, cache untouched', async () => {
    const { svc, m, sql, ent } = make(objects, [lock()]);
    expect(await svc.startTrial(user, 'email_verify', m)).toEqual({ outcome: 'essai_deja_utilise' });
    expect(sql(/INSERT INTO trial_grants/)[0][0]).toMatch(/ON CONFLICT DO NOTHING/);
    expect(sql(/INSERT INTO subscriptions|UPDATE subscriptions/)).toEqual([]);
    expect(ent.invalidateSoon).not.toHaveBeenCalled();
  });

  it('a fingerprint already known under any active key: essai_deja_utilise', async () => {
    const { svc, m } = make(objects, [lock(), (sql) => (/hash_key_id = \$1 AND/.test(sql) ? [{ id: 'g' }] : null)]);
    expect(await svc.startTrial(user, 'email_verify', m)).toEqual({ outcome: 'essai_deja_utilise' });
  });

  it('written: both inserts, the cache of the account forgotten, last_day in the country zone', async () => {
    const { svc, m, ent, sql } = make(objects, [lock(), ...written]);
    const r = await svc.startTrial(user, 'otp_verify', m, NOW);
    expect(r).toMatchObject({ outcome: 'essai_demarre', already: false, subscription_id: 's1', last_day: '2026-12-15', trial: { code: 'essai_standard', duration_days: 5, expires_at: '2026-12-15T23:00:00.000Z' } });
    expect(sql(/INSERT INTO subscriptions/)).toHaveLength(1);
    expect(ent.invalidateSoon).toHaveBeenCalledWith('user', 'u1');
  });

  describe('the subscription row of the account', () => {
    const base = { id: 's9', plan: 'pro', status: 'essai', trial_code: 'essai_standard', started_at: '2026-12-10T10:00:00Z', expires_at: '2026-12-15T23:00:00Z', grace_until: null };
    const run = (row: Record<string, unknown>, grants: unknown[] = [{ id: 'g' }]) => {
      const t = make(objects, [lock(), sub(row), grantOfUser(grants), ...written]);
      return { ...t, go: () => t.svc.startTrial(user, 'me_trial', t.m, NOW) };
    };

    it('this trial, still running: essai_demarre with already, nothing written', async () => {
      const t = run(base);
      expect(await t.go()).toMatchObject({ outcome: 'essai_demarre', already: true, subscription_id: 's9', last_day: '2026-12-15' });
      expect(t.sql(/INSERT INTO|UPDATE w+ SET/)).toEqual([]);
    });

    it('a trial that is OVER (or without its grant row) is a trial already used, never essai_demarre', async () => {
      expect(await run({ ...base, expires_at: '2026-12-09T23:00:00Z' }).go()).toEqual({ outcome: 'essai_deja_utilise' });
      expect(await run(base, []).go()).toEqual({ outcome: 'essai_deja_utilise' });
      expect(await run({ ...base, trial_code: null }).go()).toEqual({ outcome: 'essai_deja_utilise' });
    });

    it('a paid subscription still running (period, or grace) refuses the trial; no end counts as running; suspended and closed do not', async () => {
      const paid = { id: 's9', plan: 'pro', status: 'actif', trial_code: null, started_at: '2026-11-01T00:00:00Z', expires_at: '2026-12-20T00:00:00Z', grace_until: null };
      expect(await run(paid).go()).toEqual({ outcome: 'essai_deja_utilise' });
      expect(await run({ ...paid, expires_at: '2026-12-09T00:00:00Z', grace_until: '2026-12-16T00:00:00Z' }).go()).toEqual({ outcome: 'essai_deja_utilise' });
      expect(await run({ ...paid, expires_at: null }).go()).toEqual({ outcome: 'essai_deja_utilise' });
      // Sans essai anterieur du compte (aucune ligne trial_grants a son nom) : voir le cas suivant pour le compte qui en a deja eu un.
      expect((await run({ ...paid, status: 'suspendu' }, []).go()).outcome).toBe('essai_demarre');
      expect((await run({ ...paid, status: 'cloture', expires_at: null }, []).go()).outcome).toBe('essai_demarre');
    });

    it('revue globale P1.4-v2 : un compte qui a DEJA sa ligne trial_grants (abonnement paye termine, identifiants changes depuis) : essai_deja_utilise, avant toute empreinte', async () => {
      const ended = { id: 's9', plan: 'structure', status: 'actif', trial_code: null, started_at: '2026-01-01T00:00:00Z', expires_at: '2026-11-01T00:00:00Z', grace_until: '2026-11-08T00:00:00Z' };
      for (const row of [ended, { ...ended, status: 'suspendu' }]) {
        const t = run(row, [{ id: 'g-ancien' }]);
        expect(await t.go()).toEqual({ outcome: 'essai_deja_utilise' });
        expect(t.sql(/hash_key_id = \$1 AND/)).toEqual([]);
        expect(t.sql(/INSERT INTO|UPDATE subscriptions/)).toEqual([]);
      }
      // Sans ligne d'abonnement du tout : la ligne trial_grants du compte suffit a refuser.
      const t = make(objects, [lock(), grantOfUser([{ id: 'g-ancien' }]), ...written]);
      expect(await t.svc.startTrial(user, 'me_trial', t.m, NOW)).toEqual({ outcome: 'essai_deja_utilise' });
      expect(t.sql(/INSERT INTO/)).toEqual([]);
    });

    it('an ended paid subscription (period and grace over) does not forbid the trial: its row is CONVERTED, price and provider cleared', async () => {
      const ended = { id: 's9', plan: 'structure', status: 'actif', trial_code: null, started_at: '2026-01-01T00:00:00Z', expires_at: '2026-11-01T00:00:00Z', grace_until: '2026-11-08T00:00:00Z' };
      const t = run(ended, []);
      expect(await t.go()).toMatchObject({ outcome: 'essai_demarre', already: false, subscription_id: 's1' });
      const [update] = t.sql(/UPDATE subscriptions/);
      expect(update[0]).toMatch(/status = 'essai'.*price_minor = NULL.*currency = NULL.*payment_provider = NULL/s);
      expect(update[1][0]).toBe('s9');
      expect(t.sql(/INSERT INTO subscriptions/)).toEqual([]);
    });
  });
});

describe('recordProof (later proof of a number or an address)', () => {
  const grant = (over: Record<string, unknown> = {}) => (sql: string) => (/FROM trial_grants WHERE user_id/.test(sql) ? [{ id: 'g1', hash_key_id: 'k1', phone_hmac: null, email_hmac: 'e'.repeat(64), ...over }] : null);
  const userRow = (value: string | null) => (sql: string) => (/AS value FROM users/.test(sql) ? [{ value }] : null);

  it('fills the missing fingerprint with the key of the row, once: WHERE the column IS NULL; the journal is silent on success', async () => {
    const { svc, m, sql, warnSpy } = make(objects, [grant(), userRow('+237690000001')]);
    expect(await svc.recordProof('u1', 'phone', m)).toBe('ecrite');
    const [update] = sql(/UPDATE trial_grants/);
    expect(update[0]).toMatch(/SET phone_hmac = \$2.*WHERE id = \$1 AND phone_hmac IS NULL/s);
    expect(update[1][1]).toMatch(/^[0-9a-f]{64}$/);
    expect(sql(/RELEASE SAVEPOINT/)).toHaveLength(1);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('the address is folded the same way as at the start (case, +tag)', async () => {
    const a = make(objects, [grant({ phone_hmac: 'p'.repeat(64), email_hmac: null }), userRow('Ami.Dia+essai@Example.CM')]);
    expect(await a.svc.recordProof('u1', 'email', a.m)).toBe('ecrite');
    const b = make(objects, [grant({ phone_hmac: 'p'.repeat(64), email_hmac: null }), userRow('ami.dia@example.cm')]);
    await b.svc.recordProof('u1', 'email', b.m);
    expect(a.sql(/UPDATE trial_grants/)[0][1][1]).toBe(b.sql(/UPDATE trial_grants/)[0][1][1]);
  });

  it('nothing to do: no trial row, or the column already written; no valid pepper, key of the row no longer configured, or no value', async () => {
    expect(await make(objects, [userRow('+237690000001')]).svc.recordProof('u1', 'phone', make().m)).toBe('sans_essai');
    const done = make(objects, [grant({ phone_hmac: 'p'.repeat(64) })]);
    expect(await done.svc.recordProof('u1', 'phone', done.m)).toBe('deja_ecrite');
    expect(done.sql(/UPDATE trial_grants SET/)).toEqual([]);
    const oldKey = make(objects, [grant({ hash_key_id: 'k0' }), userRow('+237690000001')]);
    expect(await oldKey.svc.recordProof('u1', 'phone', oldKey.m)).toBe('indisponible');
    expect(oldKey.errorSpy).toHaveBeenCalledWith(expect.stringContaining('k0'));
    const noValue = make(objects, [grant(), userRow(null)]);
    expect(await noValue.svc.recordProof('u1', 'phone', noValue.m)).toBe('indisponible');
    const noMail = make(objects, [grant({ phone_hmac: 'p'.repeat(64), email_hmac: null }), userRow(null)]);
    expect(await noMail.svc.recordProof('u1', 'email', noMail.m)).toBe('indisponible');
    delete process.env.TRIAL_HASH_PEPPER;
    const noPepper = make(objects, [grant()]);
    await expect(noPepper.svc.recordProof('u1', 'phone', noPepper.m)).rejects.toThrow('TRIAL_HASH_PEPPER');
  });

  it('the fingerprint already exists on another row (UNIQUE): nothing written, the savepoint is rolled back, the trial in progress is kept, the journal has no personal data', async () => {
    const t = make(objects, [grant(), userRow('+237690000001')]);
    (t.m.query as jest.Mock).mockImplementation(async (sql: string) => {
      if (/UPDATE trial_grants/.test(sql)) throw Object.assign(new Error('duplicate key'), { code: '23505' });
      if (/FROM trial_grants WHERE user_id/.test(sql)) return [{ id: 'g1', hash_key_id: 'k1', phone_hmac: null, email_hmac: 'e'.repeat(64) }];
      if (/AS value FROM users/.test(sql)) return [{ value: '+237690000001' }];
      return [];
    });
    expect(await t.svc.recordProof('u1', 'phone', t.m)).toBe('conflit');
    const sqls = (t.m.query as jest.Mock).mock.calls.map((c) => c[0] as string);
    expect(sqls).toContain('ROLLBACK TO SAVEPOINT rf_trial_proof');
    expect(sqls.some((s) => /DELETE|UPDATE subscriptions/.test(s))).toBe(false);
    const logged = t.warnSpy.mock.calls.map((c) => String(c[0])).join(' ');
    expect(logged).toContain('u1');
    expect(logged).not.toContain('+237690000001');
  });

  it('f-b: the duplicate is looked for under EVERY active key (the same number fingerprinted under another key): conflit, nothing written', async () => {
    process.env.TRIAL_HASH_PEPPERS_PREVIOUS = `k0:${Buffer.alloc(40, 6).toString('base64')}`;
    const seen: unknown[][] = [];
    const t = make(objects, [grant(), userRow('+237690000001'), (sql, p) => (/id <> \$1 AND hash_key_id/.test(sql) ? (seen.push(p), p[1] === 'k0' ? [{ id: 'other' }] : []) : null)]);
    expect(await t.svc.recordProof('u1', 'phone', t.m)).toBe('conflit');
    expect(seen.map((p) => p[1])).toEqual(['k1', 'k0']);
    expect(t.sql(/UPDATE trial_grants SET/)).toEqual([]);
    expect(t.warnSpy).toHaveBeenCalledWith(expect.stringContaining('cle k0'));
    delete process.env.TRIAL_HASH_PEPPERS_PREVIOUS;
  });

  it('any other database error is raised', async () => {
    const t = make(objects, [grant(), userRow('+237690000001')]);
    (t.m.query as jest.Mock).mockImplementation(async (sql: string) => {
      if (/UPDATE trial_grants/.test(sql)) throw new Error('boom');
      if (/FROM trial_grants WHERE user_id/.test(sql)) return [{ id: 'g1', hash_key_id: 'k1', phone_hmac: null, email_hmac: 'e'.repeat(64) }];
      if (/AS value FROM users/.test(sql)) return [{ value: '+237690000001' }];
      return [];
    });
    await expect(t.svc.recordProof('u1', 'phone', t.m)).rejects.toThrow('boom');
  });
});
