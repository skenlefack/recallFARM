/**
 * BE-09 (EF-ABO-01, Q-SEC01-01) : regles de POST /v1/me/trial (issue -> code HTTP, limite par compte, compte inconnu, poivre absent = 500),
 * et BE-02 : le port TRIAL_STARTER de UsersModule est le vrai TrialService (BB-01).
 */
import { MODULE_METADATA } from '@nestjs/common/constants';
import type { EntityManager } from 'typeorm';
import type { StartTrialResult, TrialService } from '../billing/trial.service';
import { AppError } from '../common/errors';
import { UsersModule } from '../modules';
import { TrialController } from './me-trial.controller';
import { ME_TRIAL_LIMIT, ME_TRIAL_WINDOW_MS, meTrialRateKey, meTrialRateLimit, meTrialStatus, trialUnavailable, trialUsed } from './me-trial';
import { MeTrialService } from './me-trial.service';
import { TRIAL_STARTER, TrialStarter } from './trial-starter';
import { TrialService as RealTrialService } from '../billing/trial.service';

const body = (e: unknown) => (e as AppError).getResponse() as { error: { code: string; details?: Record<string, unknown> } };
const statusOf = (e: unknown) => (e as AppError).getStatus();
const catching = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error('aucune erreur levee');
};

const STATE = { code: 'essai', plan: 'pro', duration_days: 30, started_at: '2026-12-08T10:00:00.000Z', expires_at: '2027-01-07T23:00:00.000Z', last_day: '2027-01-07', timezone: 'Africa/Douala' };
const started = (already: boolean): StartTrialResult => ({ outcome: 'essai_demarre', already, subscription_id: 's1', last_day: '2027-01-07', trial: STATE });

describe('meTrialStatus (issue de startTrial -> HTTP, contrat Trial_start)', () => {
  it('essai demarre par cet appel : 201 ; essai deja en cours sur ce compte : 200 (idempotent)', () => {
    expect(meTrialStatus(started(false))).toBe(201);
    expect(meTrialStatus(started(true))).toBe(200);
  });

  it('essai_deja_utilise : 409 CONFLICT SIGNUP-TRIAL-USED', () => {
    const e = catching(() => meTrialStatus({ outcome: 'essai_deja_utilise' }));
    expect(statusOf(e)).toBe(409);
    expect(body(e).error).toMatchObject({ code: 'CONFLICT', details: { rule: 'SIGNUP-TRIAL-USED' } });
    expect(body(trialUsed()).error.details).toEqual({ rule: 'SIGNUP-TRIAL-USED' });
    // Textes affiches a l'eleveur, accentues (mineur de revue).
    expect((trialUsed().getResponse() as { error: { message: string } }).error.message).toBe('Votre essai gratuit a déjà été utilisé. Choisissez une formule.');
    expect((trialUnavailable('aucun_identifiant_prouve').getResponse() as { error: { message: string } }).error.message).toBe("Confirmez votre numéro ou votre adresse e-mail pour démarrer l'essai.");
  });

  it.each(['pays_sans_essai', 'aucun_identifiant_prouve', 'compte_inconnu', 'fenetre_impossible'] as const)('essai_indisponible %s : 422 BUSINESS_RULE TRIAL-UNAVAILABLE avec reason', (reason) => {
    const e = catching(() => meTrialStatus({ outcome: 'essai_indisponible', reason }));
    expect(statusOf(e)).toBe(422);
    expect(body(e).error).toMatchObject({ code: 'BUSINESS_RULE', details: { rule: 'TRIAL-UNAVAILABLE', reason } });
    expect(Object.keys(body(e).error.details ?? {}).sort()).toEqual(['reason', 'rule']);
    expect((e as AppError).message.length).toBeGreaterThan(0);
    expect(body(trialUnavailable(reason)).error.details).toEqual({ rule: 'TRIAL-UNAVAILABLE', reason });
  });
});

describe('limite : 10 appels par heure et par compte', () => {
  it('la cle est l id du compte ; fenetre d une heure', () => {
    expect(meTrialRateKey('u1')).toBe('metrial:u1');
    expect(ME_TRIAL_LIMIT).toBe(10);
    expect(ME_TRIAL_WINDOW_MS).toBe(3_600_000);
  });

  it('jusqu au 10e appel rien ; au 11e 429 RATE_LIMITED avec retry_after_s (au moins 1 s)', () => {
    expect(meTrialRateLimit({ count: 1, ttlMs: 3_600_000 })).toBeNull();
    expect(meTrialRateLimit({ count: 10, ttlMs: 1 })).toBeNull();
    const e = meTrialRateLimit({ count: 11, ttlMs: 1_234_001 });
    expect(e?.getStatus()).toBe(429);
    expect(body(e).error).toMatchObject({ code: 'RATE_LIMITED', details: { retry_after_s: 1235 } });
    expect(body(meTrialRateLimit({ count: 12, ttlMs: 0 })).error.details).toEqual({ retry_after_s: 1 });
  });
});

describe('MeTrialService.start', () => {
  const VIEW = { status: 'essai', token: 'jws' };
  const make = (opts: { count?: number; rows?: Array<{ country: string }>; result?: StartTrialResult | Error }) => {
    const m = {} as EntityManager;
    const calls: Array<{ user: unknown; source: string; m: unknown }> = [];
    const invalidated: string[] = [];
    const ds = {
      query: jest.fn(async () => opts.rows ?? [{ country: 'CM' }]),
      transaction: jest.fn(async (fn: (em: EntityManager) => Promise<unknown>) => fn(m)),
    };
    const trials = {
      startTrial: jest.fn(async (user: unknown, source: string, em: unknown) => {
        calls.push({ user, source, m: em });
        if (opts.result instanceof Error) throw opts.result;
        return opts.result ?? started(false);
      }),
    };
    const entitlements = { invalidate: jest.fn((_t: string, id: string) => invalidated.push(id)), forUser: jest.fn(async () => VIEW) };
    const kv = { hit: jest.fn(async () => ({ count: opts.count ?? 1, ttlMs: 3_000_000 })) };
    const svc = new MeTrialService(ds as never, trials as never, entitlements as never, kv as never);
    return { svc, ds, trials, entitlements, kv, calls, invalidated, m };
  };

  it('201 : startTrial(user, me_trial, manager de la transaction), droits relus apres le COMMIT avec jeton', async () => {
    const t = make({});
    expect(await t.svc.start('u1')).toEqual({ status: 201, view: VIEW });
    expect(t.calls).toEqual([{ user: { id: 'u1', country: 'CM' }, source: 'me_trial', m: t.m }]);
    expect(t.kv.hit).toHaveBeenCalledWith('metrial:u1', 3_600_000);
    expect(t.invalidated).toEqual(['u1']);
    expect(t.entitlements.forUser).toHaveBeenCalledWith('u1');
  });

  it('200 : essai deja en cours, meme vue', async () => {
    expect((await make({ result: started(true) }).svc.start('u1')).status).toBe(200);
  });

  it('409 et 422 : aucune vue relue', async () => {
    const used = make({ result: { outcome: 'essai_deja_utilise' } });
    await expect(used.svc.start('u1')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(used.entitlements.forUser).not.toHaveBeenCalled();
    const none = make({ result: { outcome: 'essai_indisponible', reason: 'pays_sans_essai' } });
    await expect(none.svc.start('u1')).rejects.toMatchObject({ code: 'BUSINESS_RULE', extra: { details: { rule: 'TRIAL-UNAVAILABLE', reason: 'pays_sans_essai' } } });
  });

  it('compte supprime ou introuvable : 422 compte_inconnu, startTrial jamais appele', async () => {
    const t = make({ rows: [] });
    await expect(t.svc.start('u1')).rejects.toMatchObject({ code: 'BUSINESS_RULE', extra: { details: { reason: 'compte_inconnu' } } });
    expect(t.trials.startTrial).not.toHaveBeenCalled();
    expect(t.ds.query.mock.calls[0]).toEqual([expect.stringContaining('deleted_at IS NULL'), ['u1']]);
  });

  it('11e appel : 429 avant toute lecture (la limite compte chaque appel, meme idempotent)', async () => {
    const t = make({ count: 11 });
    await expect(t.svc.start('u1')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(t.ds.query).not.toHaveBeenCalled();
    expect(t.trials.startTrial).not.toHaveBeenCalled();
  });

  it('poivre absent : l erreur de startTrial remonte (500 par le filtre global, jamais 422) et elle est journalisee', async () => {
    const t = make({ result: new Error('startTrial : TRIAL_HASH_PEPPER absent ou invalide') });
    const log = jest.spyOn((t.svc as unknown as { logger: { error: (m: string) => void } }).logger, 'error').mockImplementation(() => undefined);
    const err = await t.svc.start('u1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(AppError);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('TRIAL_HASH_PEPPER'));
    expect(t.entitlements.forUser).not.toHaveBeenCalled();
  });
});

describe('TrialController', () => {
  it('rend la vue et pose le code (201 ou 200)', async () => {
    const svc = { start: jest.fn(async () => ({ status: 200 as const, view: { status: 'essai' } })) };
    const res = { status: jest.fn() };
    const out = await new TrialController(svc as never).start({ id: 'u1', phone: '+237690000001', platform_roles: [] }, res as never);
    expect(out).toEqual({ status: 'essai' });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(svc.start).toHaveBeenCalledWith('u1');
  });
});

describe('BE-02 : branchement du port d essai', () => {
  it('UsersModule lie TRIAL_STARTER au TrialService de BillingModule (useExisting) et expose POST /v1/me/trial', () => {
    const providers = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, UsersModule) as unknown[];
    expect(providers).toContainEqual({ provide: TRIAL_STARTER, useExisting: RealTrialService });
    expect(providers).toContain(MeTrialService);
    expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, UsersModule)).toContain(TrialController);
  });

  it('TrialService satisfait le port (verifie au typage) : startTrial et recordProof', () => {
    const asPort = (t: TrialService): TrialStarter => t;
    const fake = { startTrial: jest.fn(), recordProof: jest.fn() } as unknown as TrialService;
    expect(asPort(fake).recordProof).toBeDefined();
  });
});
