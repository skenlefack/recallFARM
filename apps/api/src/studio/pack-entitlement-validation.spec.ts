/**
 * Studio validation of the objects `trial` and `entitlement_policy` and of the `retired` mark of a plan (MP-04, ADR-018,
 * D-11; schemas docs/contracts/schemas/pack-objet-essai.schema.json and pack-objet-politique-droits.schema.json, rules
 * the schemas cannot express). Synthetic packs: plan codes are fictitious, the rules know no plan.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { PackDoc, ParamObject } from '../params/engine/types';
import { entitlementObjectIssues, validatePack } from './pack-validation';
import { resolvePacks } from '../params/engine/resolution';

const contracts = resolve(__dirname, '../../../../docs/contracts');
const fragment = JSON.parse(readFileSync(resolve(contracts, 'inscription-essai.openapi.json'), 'utf8'));
const trialExample = fragment['x-pack-object-example'] as ParamObject;
const policyExample = fragment['x-pack-policy-example'] as ParamObject;

const plan = (code: string, over: Record<string, unknown> = {}): ParamObject => ({
  kind: 'plan', code, rank: 1, features: ['carnet', 'rappels_sms'], quotas: { farms: 3, cameras: 2, sms_per_month: 60 }, ...over,
});
const trial = (over: Record<string, unknown> = {}): ParamObject => ({ ...trialExample, plan: 'p_ref', ...over }) as ParamObject;
const policy = (over: Record<string, unknown> = {}): ParamObject => ({ ...policyExample, ...over }) as ParamObject;
const pack = (level: PackDoc['level'], objects: ParamObject[], code = `${level}.t`): PackDoc => ({ pack: code, version: '1.0.0', level, objects });
const base = (objects: ParamObject[] = [plan('p_ref'), trial(), policy()]) => pack('global', objects, 'global.t');

/** Errors of [doc] validated on top of [upper] (resolution stack upper + doc). */
const errorsOf = (doc: PackDoc, upper: PackDoc[] = []) =>
  validatePack(doc, { code: doc.pack, level: doc.level }, (d) => [...upper, d], upper.map((p) => ({ pack: p.pack, version: p.version }))).errors;
const issuesOf = (doc: PackDoc, upper: PackDoc[] = []) => entitlementObjectIssues(doc, resolvePacks([...upper, doc]));

describe('trial and entitlement_policy: valid packs', () => {
  it('the examples of the contract fragment on a plan that has the quotas: no error', () => {
    expect(errorsOf(base())).toEqual([]);
  });

  it('a country pack may override the trial partially (duration only) and the policy (grace only)', () => {
    const cm = pack('pays', [{ kind: 'trial', code: trialExample.code, duration_days: 7 }, { kind: 'entitlement_policy', code: policyExample.code, grace_days: 3 }]);
    expect(errorsOf(cm, [base()])).toEqual([]);
  });

  it('a plan with every feature (*) accepts any excluded feature', () => {
    expect(issuesOf(base([plan('p_ref', { features: ['*'] }), trial({ exclude_features: ['nimporte'] })]))).toEqual([]);
  });

  it('a pack without trial, policy nor plan is not concerned by the stack rules', () => {
    const upper = pack('global', [trial({ plan: 'absent' })], 'global.a');
    expect(issuesOf(pack('filiere', [{ kind: 'unit', code: 'kg' }]), [upper])).toEqual([]);
  });

  it('retired: true or false on a plan is accepted', () => {
    expect(issuesOf(base([plan('p_ref'), plan('p_old', { retired: true }), plan('p_new', { retired: false }), trial(), policy()]))).toEqual([]);
  });
});

describe('trial: shape of the resolved object (schema pack-objet-essai)', () => {
  it.each([
    [{ duration_days: 0 }, 'objects[1].duration_days'],
    [{ duration_days: 31 }, 'objects[1].duration_days'],
    [{ duration_days: 2.5 }, 'objects[1].duration_days'],
    [{ duration_days: '5' }, 'objects[1].duration_days'],
    [{ quotas: { sms_per_month: -1 } }, 'objects[1].quotas.sms_per_month'],
    [{ quotas: { sms_per_month: 100001 } }, 'objects[1].quotas.sms_per_month'],
    [{ quotas: { sms_per_month: 1.5 } }, 'objects[1].quotas.sms_per_month'],
    [{ quotas: { Sms: 1 } }, 'objects[1].quotas.Sms'],
    [{ quotas: {} }, 'objects[1].quotas'],
    [{ quotas: [1] }, 'objects[1].quotas'],
    [{ quotas: undefined }, 'objects[1].quotas'],
    [{ quota_period: 'mois' }, 'objects[1].quota_period'],
    [{ quota_period: undefined }, 'objects[1].quota_period'],
    [{ plan: undefined }, 'objects[1].plan'],
    [{ plan: 'P-Ref' }, 'objects[1].plan'],
    [{ code: 'x' }, 'objects[1].code'],
    [{ sync_drain_hours: 72 }, 'objects[1].sync_drain_hours'],
    [{ country: 'XX' }, 'objects[1].country'],
    [{ exclude_features: 'carnet' }, 'objects[1].exclude_features'],
    [{ exclude_features: ['carnet', 'carnet'] }, 'objects[1].exclude_features'],
    [{ exclude_features: ['Carnet'] }, 'objects[1].exclude_features[0]'],
    [{ exclude_features: Array.from({ length: 51 }, (_v, i) => `f_${i}`) }, 'objects[1].exclude_features'],
    [{ notices_days_before_end: [2, 2] }, 'objects[1].notices_days_before_end'],
    [{ notices_days_before_end: [31] }, 'objects[1].notices_days_before_end[0]'],
    [{ notices_days_before_end: [0, 1, 2, 3, 4, 5] }, 'objects[1].notices_days_before_end'],
    [{ notices_days_before_end: 2 }, 'objects[1].notices_days_before_end'],
    [{ label_key: 'Trial label' }, 'objects[1].label_key'],
  ])('%p -> error at %s', (over, path) => {
    const t = { ...trial(), ...over } as Record<string, unknown>;
    for (const k of Object.keys(over)) if ((over as Record<string, unknown>)[k] === undefined) delete t[k];
    expect(issuesOf(base([plan('p_ref'), t as ParamObject, policy()])).map((e) => e.path)).toContain(path);
  });
});

describe('entitlement_policy: shape of the resolved object (schema pack-objet-politique-droits)', () => {
  it.each([
    [{ sync_drain_hours: 200 }, 'objects[2].sync_drain_hours'],
    [{ sync_drain_hours: -1 }, 'objects[2].sync_drain_hours'],
    [{ sync_drain_hours: undefined }, 'objects[2].sync_drain_hours'],
    [{ read_only_allowed_actions: ['ecriture'] }, 'objects[2].read_only_allowed_actions[0]'],
    [{ read_only_allowed_actions: ['rappel_fait', 'rappel_fait'] }, 'objects[2].read_only_allowed_actions'],
    [{ read_only_allowed_actions: 'rappel_fait' }, 'objects[2].read_only_allowed_actions'],
    [{ read_only_allowed_actions: undefined }, 'objects[2].read_only_allowed_actions'],
    [{ grace_days: -1 }, 'objects[2].grace_days'],
    [{ grace_days: 61 }, 'objects[2].grace_days'],
    [{ duration_days: 5 }, 'objects[2].duration_days'],
    [{ code: 'P' }, 'objects[2].code'],
  ])('%p -> error at %s', (over, path) => {
    const o = { ...policy(), ...over } as Record<string, unknown>;
    for (const k of Object.keys(over)) if ((over as Record<string, unknown>)[k] === undefined) delete o[k];
    expect(issuesOf(base([plan('p_ref'), trial(), o as ParamObject])).map((e) => e.path)).toContain(path);
  });

  it('more than 10 allowed actions is refused', () => {
    const o = policy({ read_only_allowed_actions: Array.from({ length: 11 }, () => 'rappel_fait') });
    expect(issuesOf(base([plan('p_ref'), trial(), o])).map((e) => e.path)).toContain('objects[2].read_only_allowed_actions');
  });
});

describe('trial and entitlement_policy: level and stack rules', () => {
  it.each(['filiere', 'org'] as const)('a %s pack may neither define nor override them (locked below the country)', (level) => {
    const doc = pack(level, [{ kind: 'trial', code: trialExample.code, duration_days: 7 }, { kind: 'entitlement_policy', code: policyExample.code, grace_days: 0 }]);
    expect(errorsOf(doc, [base()]).filter((e) => e.path.endsWith('.kind'))).toEqual([
      { path: 'objects[0].kind', message: 'objet trial réservé aux packs global et pays' },
      { path: 'objects[1].kind', message: 'objet entitlement_policy réservé aux packs global et pays' },
    ]);
  });

  it('a country override that breaks the resolved trial is refused (duration 31)', () => {
    const cm = pack('pays', [{ kind: 'trial', code: trialExample.code, duration_days: 31 }]);
    expect(errorsOf(cm, [base()]).map((e) => e.path)).toEqual(['objects[0].duration_days']);
  });

  it('a second trial or policy code in the stack is refused (one of each per resolved stack)', () => {
    const cm = pack('pays', [trial({ code: 'essai_court' }), policy({ code: 'autre_politique' })]);
    expect(issuesOf(cm, [base()])).toEqual([
      { path: 'trial', message: 'un seul objet trial par pile résolue (essai_court, essai_standard)' },
      { path: 'entitlement_policy', message: 'un seul objet entitlement_policy par pile résolue (autre_politique, politique_droits)' },
    ]);
  });

  it('the reference plan must exist in the stack and not be retired', () => {
    expect(issuesOf(base([plan('p_autre'), trial(), policy()]))).toEqual([{ path: 'trial:essai_standard.plan', message: 'formule inconnue de la pile : p_ref' }]);
    expect(issuesOf(base([plan('p_ref', { retired: true }), trial(), policy()]))).toEqual([{ path: 'trial:essai_standard.plan', message: 'formule retirée : p_ref' }]);
  });

  it('a retirement by a country pack is checked against the trial of the global pack', () => {
    const cm = pack('pays', [{ kind: 'plan', code: 'p_ref', retired: true }]);
    expect(issuesOf(cm, [base()])).toEqual([{ path: 'trial:essai_standard.plan', message: 'formule retirée : p_ref' }]);
  });

  it('each trial quota exists in the plan and does not exceed it', () => {
    const p = plan('p_ref', { quotas: { farms: 1, sms_per_month: 5 } });
    expect(issuesOf(base([p, trial(), policy()]))).toEqual([
      { path: 'trial:essai_standard.quotas.sms_per_month', message: 'quota d’essai supérieur à celui de la formule (10 > 5)' },
      { path: 'trial:essai_standard.quotas.cameras', message: 'quota inconnu de la formule p_ref' },
    ]);
    expect(issuesOf(base([plan('p_ref', { quotas: null }), trial(), policy()])).map((e) => e.message)).toEqual([
      'quota inconnu de la formule p_ref', 'quota inconnu de la formule p_ref', 'quota inconnu de la formule p_ref',
    ]);
  });

  it('excluded features belong to the plan', () => {
    expect(issuesOf(base([plan('p_ref'), trial({ exclude_features: ['rappels_sms', 'cameras_live'] }), policy()]))).toEqual([
      { path: 'trial:essai_standard.exclude_features.cameras_live', message: 'fonction absente de la formule p_ref' },
    ]);
    expect(issuesOf(base([plan('p_ref', { features: 'x' }), trial({ exclude_features: ['carnet'] }), policy()])).map((e) => e.path)).toEqual([
      'trial:essai_standard.exclude_features.carnet',
    ]);
  });

  it('a malformed trial skips the plan rules (its shape errors are enough)', () => {
    expect(issuesOf(base([plan('p_ref'), trial({ plan: 7, quotas: 'x', exclude_features: 'y' }), policy()])).map((e) => e.path)).toEqual([
      'objects[1].plan', 'objects[1].quotas', 'objects[1].exclude_features',
    ]);
  });

  it('retired must be a boolean', () => {
    expect(issuesOf(base([plan('p_ref'), plan('p_old', { retired: 'oui' }), trial(), policy()]))).toEqual([{ path: 'objects[1].retired', message: 'booléen attendu' }]);
  });

  it('validatePack reports these issues and knows the two kinds', () => {
    const doc = base([plan('p_ref'), trial({ duration_days: 0 }), policy()]);
    expect(errorsOf(doc)).toEqual([{ path: 'objects[1].duration_days', message: 'entier de 1 à 30 attendu' }]);
  });

  it('without a resolution (stack error) only the level and the retired mark are checked', () => {
    expect(entitlementObjectIssues(pack('org', [trial({ duration_days: 0 })]), null)).toEqual([
      { path: 'objects[0].kind', message: 'objet trial réservé aux packs global et pays' },
    ]);
  });
});
