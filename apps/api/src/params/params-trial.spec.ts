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
/** Spies on the service logger (errors of the packs are logged, never guessed: revue m-2). */
const spyError = () => jest.spyOn((svc as unknown as { logger: { error: (m: string) => void } }).logger, 'error').mockImplementation(() => undefined);
afterEach(() => jest.restoreAllMocks());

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
    spyError();
    expect(svc.trial(resolved(objects as ParamObject[]))).toBeNull();
  });

  it('null and an error in the log when the stack holds two trials', () => {
    const error = spyError();
    expect(svc.trial(resolved([plan('p'), trial(), trial({ code: 't2' })]))).toBeNull();
    expect(error).toHaveBeenCalledWith('plusieurs objets trial dans la pile global.x@1.0.0 (t1, t2) : aucun essai');
  });

  it.each([
    ['unknown plan', [plan('autre'), trial()], 'essai t1 de la pile global.x@1.0.0 : formule de référence p inconnue : aucun essai'],
    ['retired plan', [plan('p', { retired: true }), trial()], 'essai t1 de la pile global.x@1.0.0 : formule de référence p retirée : aucun essai'],
    ['plan not a code', [plan('p'), trial({ plan: 3 })], 'essai t1 de la pile global.x@1.0.0 : formule de référence 3 inconnue : aucun essai'],
    ['duration 0', [plan('p'), trial({ duration_days: 0 })], 'essai t1 de la pile global.x@1.0.0 : durée 0 hors 1-30 jours : aucun essai'],
    ['duration 31', [plan('p'), trial({ duration_days: 31 })], 'essai t1 de la pile global.x@1.0.0 : durée 31 hors 1-30 jours : aucun essai'],
    ['duration absent', [plan('p'), trial({ duration_days: undefined })], 'essai t1 de la pile global.x@1.0.0 : durée undefined hors 1-30 jours : aucun essai'],
  ])('null and an error in the log: %s', (_label, objects, message) => {
    const error = spyError();
    expect(svc.trial(resolved(objects as ParamObject[]))).toBeNull();
    expect(error.mock.calls).toEqual([[message]]);
  });

  it('no error in the log for a valid trial or when the packs declare none', () => {
    const error = spyError();
    svc.trial(resolved([plan('p'), trial()]));
    svc.trial(resolved([plan('p')]));
    expect(error).not.toHaveBeenCalled();
  });
});

describe('ParamsService.entitlementPolicy and offeredPlans (synthetic packs)', () => {
  const pol = (over: Record<string, unknown> = {}): ParamObject => ({ kind: 'entitlement_policy', code: 'pol', sync_drain_hours: 72, read_only_allowed_actions: ['rappel_fait'], grace_days: 7, ...over });

  it('reads the policy', () => {
    expect(svc.entitlementPolicy(resolved([pol()]))).toEqual({ code: 'pol', sync_drain_hours: 72, read_only_allowed_actions: ['rappel_fait'], grace_days: 7 });
  });

  it('absent or invalid values count as 0, unknown actions are dropped, no policy gives null', () => {
    spyError();
    expect(svc.entitlementPolicy(resolved([pol({ sync_drain_hours: 200, grace_days: undefined, read_only_allowed_actions: ['ecriture'] })]))).toEqual({
      code: 'pol', sync_drain_hours: 0, read_only_allowed_actions: [], grace_days: 0,
    });
    expect(svc.entitlementPolicy(resolved([pol({ read_only_allowed_actions: 'rappel_fait', grace_days: -1 })]))).toMatchObject({ read_only_allowed_actions: [], grace_days: 0 });
    expect(svc.entitlementPolicy(resolved([plan('p')]))).toBeNull();
  });

  it('two policies (refused by the studio): the first code, deterministic, and an error in the log', () => {
    const error = spyError();
    expect(svc.entitlementPolicy(resolved([pol({ code: 'zz', grace_days: 1 }), pol({ code: 'aa', grace_days: 2 })]))?.code).toBe('aa');
    expect(error.mock.calls).toEqual([['plusieurs objets entitlement_policy dans la pile global.x@1.0.0 (aa, zz) : aa retenue']]);
  });

  it('an absent or invalid grace_days or sync_drain_hours brought to 0 is logged as an error; a valid policy is not', () => {
    const error = spyError();
    svc.entitlementPolicy(resolved([pol()]));
    svc.entitlementPolicy(resolved([pol({ sync_drain_hours: 0, grace_days: 0 })]));
    expect(error).not.toHaveBeenCalled();
    svc.entitlementPolicy(resolved([pol({ sync_drain_hours: 200, grace_days: undefined })]));
    expect(error.mock.calls).toEqual([
      ['politique pol de la pile global.x@1.0.0 : sync_drain_hours 200 hors 0-168, compté 0'],
      ['politique pol de la pile global.x@1.0.0 : grace_days undefined hors 0-60, compté 0'],
    ]);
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

  it('the repository packs log no error for the trial nor the policy', () => {
    const error = spyError();
    svc.trial(r);
    svc.entitlementPolicy(r);
    expect(error).not.toHaveBeenCalled();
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

  it('trial_notice says the last day is included, never « a minuit » (revue m-5, ADR-018 annexe B: last_day is the last day of use)', () => {
    for (const channel of ['app', 'email']) {
      expect(svc.template(r, 'trial_notice', channel, 'fr')).toContain("Votre essai gratuit est valable jusqu'au {{last_day}} inclus.");
      expect(svc.template(r, 'trial_notice', channel, 'en')).toContain('Your free trial is valid until {{last_day}} inclusive.');
      expect(svc.template(r, 'trial_notice', channel, 'fr')).not.toMatch(/minuit/);
      expect(svc.template(r, 'trial_notice', channel, 'en')).not.toMatch(/midnight/);
    }
  });

  it('emailTemplate: French fallback for another language, undefined without subject or template', () => {
    expect(svc.emailTemplate(r, 'trial_notice', 'ewo')).toEqual(svc.emailTemplate(r, 'trial_notice', 'fr'));
    expect(svc.emailTemplate(r, 'inconnu', 'fr')).toBeUndefined();
    const noSubject = resolved([{ kind: 'message_template', code: 'm', channel: 'email', lang: 'fr', text: 't' } as ParamObject]);
    expect(svc.emailTemplate(noSubject, 'm', 'fr')).toBeUndefined();
  });

  it('purge notice templates of global.core 1.3.0 (MP-05, Q-D14-02): e-mail with subject and SMS, fr and en, date and fixed link only', () => {
    for (const lang of ['fr', 'en']) {
      const email = svc.emailTemplate(r, 'purge_notice_email', lang);
      const sms = svc.template(r, 'purge_notice_sms', 'sms', lang);
      expect([lang, typeof email?.subject, typeof sms]).toEqual([lang, 'string', 'string']);
      for (const text of [email!.subject, email!.text, sms as string]) {
        expect([...new Set([...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]))].filter((v) => !['date', 'link'].includes(v))).toEqual([]);
        expect(text).not.toMatch(/FCFA|XAF|Decouverte|Découverte/);
      }
      expect([email!.subject, email!.text, sms].map((t) => /\{\{date\}\}/.test(t as string))).toEqual([true, true, true]);
      expect([email!.text, sms].map((t) => /\{\{link\}\}/.test(t as string))).toEqual([true, true]);
    }
    expect(svc.template(r, 'purge_notice_sms', 'sms', 'en')).not.toEqual(svc.template(r, 'purge_notice_sms', 'sms', 'fr'));
  });

  it('auth_password_changed SMS of global.core 1.4.0 (MP-06, SEC-05 C24): fr and en, no variable, French fallback', () => {
    const fr = svc.template(r, 'auth_password_changed', 'sms', 'fr');
    const en = svc.template(r, 'auth_password_changed', 'sms', 'en');
    expect([typeof fr, typeof en]).toEqual(['string', 'string']);
    expect(fr).not.toEqual(en);
    for (const t of [fr!, en!]) expect([t.startsWith('RecallFarm: '), /\{\{/.test(t), t.length <= 160]).toEqual([true, false, true]);
    expect(svc.template(r, 'auth_password_changed', 'sms', 'ewo')).toEqual(fr);
  });

  it('the trial label is an i18n key of the packs with the duration as variable', () => {
    expect([svc.label(r, 'trial.label', 'fr'), svc.label(r, 'trial.label', 'en')]).toEqual(['Essai gratuit {{duration_days}} jours', 'Free {{duration_days}}-day trial']);
  });
});
