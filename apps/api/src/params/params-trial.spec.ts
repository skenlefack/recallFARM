/**
 * ParamsService.trial(), entitlementPolicy() and offeredPlans() (MP-04, ADR-018, D-11, RG-ABO-01) on synthetic packs,
 * then on the repository packs (D-11 points 3, 6 and 7: Pro for 5 days, 10 SMS / 1 farm / 0 camera over the whole
 * trial, read-only replay window 72 h, « rappel fait » permitted, grace 7 days; Decouverte retired).
 */
import { DataSource } from 'typeorm';
import { KeysService } from '../common/keys.service';
import { loadPacksFromDir } from './engine/packs-loader';
import { resolvePacks, selectPacks } from './engine/resolution';
import { PackDoc, ParamObject } from './engine/types';
import { ParamsService } from './params.service';

const svc = new ParamsService({} as DataSource, {} as KeysService);
const plan = (code: string, over: Record<string, unknown> = {}): ParamObject => ({ kind: 'plan', code, rank: 1, features: ['a', 'b', 'c'], quotas: { q1: 5, q2: 9 }, ...over });
const trial = (over: Record<string, unknown> = {}): ParamObject => ({ kind: 'trial', code: 't1', plan: 'p', duration_days: 5, quotas: { q1: 2 }, quota_period: 'essai', ...over });
const resolved = (objects: ParamObject[]) => resolvePacks([{ pack: 'global.x', version: '1.0.0', level: 'global', objects } as PackDoc]);

describe('ParamsService.trial (synthetic packs)', () => {
  it('effective rights: features of the plan minus the excluded ones, quotas of the plan replaced by the trial ones', () => {
    expect(svc.trial(resolved([plan('p'), trial({ exclude_features: ['b'], notices_days_before_end: [2, 0], label_key: 'trial.label' })]))).toEqual({
      code: 't1', plan: 'p', duration_days: 5, quota_period: 'essai', features: ['a', 'c'], quotas: { q1: 2, q2: 9 }, notices_days_before_end: [2, 0], label_key: 'trial.label',
    });
  });

  it('optional fields absent: no exclusion, no notice, no label', () => {
    expect(svc.trial(resolved([plan('p'), trial({ quotas: undefined })]))).toMatchObject({ features: ['a', 'b', 'c'], quotas: { q1: 5, q2: 9 }, notices_days_before_end: [], label_key: null });
  });

  it.each([
    ['no trial', [plan('p')]],
    ['unknown plan', [plan('autre'), trial()]],
    ['retired plan', [plan('p', { retired: true }), trial()]],
    ['plan not a code', [plan('p'), trial({ plan: 3 })]],
    ['duration 0', [plan('p'), trial({ duration_days: 0 })]],
    ['duration 31', [plan('p'), trial({ duration_days: 31 })]],
    ['duration not an integer', [plan('p'), trial({ duration_days: 2.5 })]],
  ])('null: %s', (_label, objects) => {
    expect(svc.trial(resolved(objects as ParamObject[]))).toBeNull();
  });

  it('null and an error in the log when the stack holds two trials', () => {
    const error = jest.spyOn((svc as unknown as { logger: { error: (m: string) => void } }).logger, 'error').mockImplementation(() => undefined);
    expect(svc.trial(resolved([plan('p'), trial(), trial({ code: 't2' })]))).toBeNull();
    expect(error).toHaveBeenCalledWith('plusieurs objets trial dans la pile global.x@1.0.0 (t1, t2) : aucun essai');
    error.mockRestore();
  });
});

describe('ParamsService.entitlementPolicy and offeredPlans (synthetic packs)', () => {
  const pol = (over: Record<string, unknown> = {}): ParamObject => ({ kind: 'entitlement_policy', code: 'pol', sync_drain_hours: 72, read_only_allowed_actions: ['rappel_fait'], grace_days: 7, ...over });

  it('reads the policy', () => {
    expect(svc.entitlementPolicy(resolved([pol()]))).toEqual({ code: 'pol', sync_drain_hours: 72, read_only_allowed_actions: ['rappel_fait'], grace_days: 7 });
  });

  it('absent or invalid values count as 0, unknown actions are dropped, no policy gives null', () => {
    expect(svc.entitlementPolicy(resolved([pol({ sync_drain_hours: 200, grace_days: undefined, read_only_allowed_actions: ['ecriture'] })]))).toEqual({
      code: 'pol', sync_drain_hours: 0, read_only_allowed_actions: [], grace_days: 0,
    });
    expect(svc.entitlementPolicy(resolved([pol({ read_only_allowed_actions: 'rappel_fait', grace_days: -1 })]))).toMatchObject({ read_only_allowed_actions: [], grace_days: 0 });
    expect(svc.entitlementPolicy(resolved([plan('p')]))).toBeNull();
  });

  it('two policies (refused by the studio): the first code, deterministic', () => {
    expect(svc.entitlementPolicy(resolved([pol({ code: 'zz', grace_days: 1 }), pol({ code: 'aa', grace_days: 2 })]))?.code).toBe('aa');
  });

  it('offeredPlans leaves out the retired plans, plans keeps them', () => {
    const r = resolved([plan('old', { rank: 0, retired: true }), plan('p'), plan('q', { rank: 2, retired: false })]);
    expect(svc.offeredPlans(r).map((p) => p.code)).toEqual(['p', 'q']);
    expect(svc.plans(r).map((p) => p.code)).toEqual(['old', 'p', 'q']);
  });
});

describe('repository packs (D-11)', () => {
  const r = resolvePacks(selectPacks(loadPacksFromDir(), { country: 'CM', speculations: [] }));
  const proPlan = svc.plans(r).find((p) => p.code === 'pro')!;

  it('trial essai_standard: Pro for 5 days, 10 SMS / 1 farm / 0 camera over the whole trial, notices 2 days before and on the day', () => {
    expect(svc.trial(r)).toEqual({
      code: 'essai_standard',
      plan: 'pro',
      duration_days: 5,
      quota_period: 'essai',
      features: proPlan.features,
      quotas: { farms: 1, cameras: 0, sms_per_month: 10 },
      notices_days_before_end: [2, 0],
      label_key: 'trial.label',
    });
  });

  it('entitlement_policy: replay 72 h, rappel_fait permitted, grace 7 days (RG-ABO-01)', () => {
    expect(svc.entitlementPolicy(r)).toEqual({ code: 'politique_droits', sync_drain_hours: 72, read_only_allowed_actions: ['rappel_fait'], grace_days: 7 });
  });

  it('Decouverte is retired (kept for ADR-007), never offered', () => {
    expect(svc.plans(r).find((p) => p.code === 'decouverte')?.retired).toBe(true);
    expect(svc.offeredPlans(r).map((p) => p.code)).not.toContain('decouverte');
  });

  it('message templates of the signup and of the trial, in French and English, with their variables', () => {
    const vars: Record<string, string[]> = {
      signup_code_email: ['code', 'minutes'],
      signup_code_sms: ['code', 'minutes'],
      signup_existing_sms: [],
      trial_notice: ['last_day'],
      read_only_notice: [],
    };
    for (const [code, expected] of Object.entries(vars)) {
      for (const lang of ['fr', 'en']) {
        const channels = code === 'signup_code_email' ? ['email'] : code.endsWith('_sms') ? ['sms'] : ['app', 'email'];
        for (const channel of channels) {
          const text = svc.template(r, code, channel, lang);
          expect([code, channel, lang, typeof text]).toEqual([code, channel, lang, 'string']);
          const used = [...(text as string).matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
          expect([code, channel, lang, used]).toEqual([code, channel, lang, [...expected].sort()]);
          expect(text).not.toMatch(/FCFA|XAF|Decouverte|Découverte/);
          if (channel === 'email') expect(svc.emailTemplate(r, code, lang)).toEqual({ subject: expect.any(String), text });
        }
      }
    }
  });

  it('emailTemplate: French fallback for another language, undefined without subject or template', () => {
    expect(svc.emailTemplate(r, 'trial_notice', 'ewo')).toEqual(svc.emailTemplate(r, 'trial_notice', 'fr'));
    expect(svc.emailTemplate(r, 'inconnu', 'fr')).toBeUndefined();
    const noSubject = resolved([{ kind: 'message_template', code: 'm', channel: 'email', lang: 'fr', text: 't' } as ParamObject]);
    expect(svc.emailTemplate(noSubject, 'm', 'fr')).toBeUndefined();
  });

  it('the trial label is an i18n key of the packs with the duration as variable', () => {
    expect([svc.label(r, 'trial.label', 'fr'), svc.label(r, 'trial.label', 'en')]).toEqual(['Essai gratuit {{duration_days}} jours', 'Free {{duration_days}}-day trial']);
  });
});
