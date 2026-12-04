/**
 * I-04 (ADR-017 D8 X3, N3, R8) : classement des issues, 100 % des branches.
 * Regles reelles : modele infra/providers/modeles/nokash.json ; reponses : fixtures I-08a (apps/api/test/fixtures/nokash).
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { classifyOutcome, isDefinitiveRefusal, matches } from './outcome';
import type { OutcomeSpec } from './descriptor.types';

const ROOT = join(__dirname, '..', '..', '..');
const model = JSON.parse(readFileSync(join(ROOT, '..', '..', 'infra', 'providers', 'modeles', 'nokash.json'), 'utf8'));
const fixture = (n: string) => JSON.parse(readFileSync(join(ROOT, 'test', 'fixtures', 'nokash', `${n}.json`), 'utf8')).response;
const INITIATE: OutcomeSpec = model.descriptor.payment.initiate.outcome;
const STATUS: OutcomeSpec = model.descriptor.payment.status.outcome;
const PROBE: OutcomeSpec = model.descriptor.payment.probe.outcome;

describe('classifyOutcome — NOKASH payin (N3, EF-ABO-01)', () => {
  const at = (status: string, message = 'x', http_status = 200) => classifyOutcome(INITIATE, { http_status, body: { status, message, data: null } });

  it('REQUEST_OK : accepte (regle 0)', () => {
    expect(at('REQUEST_OK')).toEqual({ class: 'accepte', rule_index: 0, by: 'rule' });
  });

  it('_BAD_INFOS en 200, sans success.path : refus sur (plus de faux en_attente)', () => {
    expect(at('REQUEST_BAD_INFOS')).toEqual({ class: 'refus_sur', rule_index: 1, by: 'rule' });
    expect(isDefinitiveRefusal(at('REQUEST_BAD_INFOS').class)).toBe(true);
  });

  it('_ERROR en 200 : inconnu (plus un echec definitif), sauf « provider is not available » : indisponible', () => {
    expect(at('REQUEST_ERROR', 'Internal')).toEqual({ class: 'inconnu', rule_index: 3, by: 'rule' });
    expect(isDefinitiveRefusal(at('REQUEST_ERROR').class)).toBe(false);
    expect(at('REQUEST_ERROR', 'The provider is NOT available now')).toEqual({ class: 'indisponible', rule_index: 2, by: 'rule' });
  });

  it('_UNKNOW en 200 : inconnu', () => {
    expect(at('REQUEST_UNKNOW')).toEqual({ class: 'inconnu', rule_index: 4, by: 'rule' });
  });

  it('HTTP avant le corps : 401/403 indisponible, 5xx inconnu', () => {
    expect(at('REQUEST_OK', 'x', 403)).toEqual({ class: 'indisponible', rule_index: null, by: 'http' });
    expect(at('REQUEST_OK', 'x', 502)).toEqual({ class: 'inconnu', rule_index: null, by: 'http' });
  });

  it('statut absent, non textuel ou inconnu : defaut (inconnu)', () => {
    expect(classifyOutcome(INITIATE, { http_status: 200, body: 'pas du JSON' })).toEqual({ class: 'inconnu', rule_index: null, by: 'default' });
    expect(classifyOutcome(INITIATE, { http_status: 200, body: { status: { x: 1 } } }).by).toBe('default');
    expect(at('SOMETHING_NEW').by).toBe('default');
  });

  it('une regle avec message ne correspond pas sans message', () => {
    expect(classifyOutcome(INITIATE, { http_status: 200, body: { status: 'REQUEST_ERROR' } })).toEqual({ class: 'inconnu', rule_index: 3, by: 'rule' });
  });

  it('notre erreur (delai, reseau, garde) : toujours inconnu', () => {
    for (const error of ['delai', 'reseau', 'garde_sortie'] as const) expect(classifyOutcome(INITIATE, { error })).toEqual({ class: 'inconnu', rule_index: null, by: 'error' });
  });
});

describe('classifyOutcome — fixtures reelles (I-08a)', () => {
  it('statut d’un identifiant inconnu : 403 REQUEST_ERROR -> inconnu (jamais echoue)', () => {
    const r = fixture('03-statut-formulaire-inconnu');
    expect(classifyOutcome(STATUS, { http_status: r.http_status, body: r.body })).toEqual({ class: 'inconnu', rule_index: null, by: 'http' });
  });

  it('options payin : REQUEST_OK -> accepte (_OK)', () => {
    const r = fixture('01-options-payin');
    expect(classifyOutcome(PROBE, { http_status: r.http_status, body: r.body })).toEqual({ class: 'accepte', rule_index: 0, by: 'rule' });
  });

  it('solde : GET_SUCCESS -> accepte', () => {
    const r = fixture('06-solde');
    expect(classifyOutcome(model.descriptor.payment.balance.outcome, { http_status: r.http_status, body: r.body }).class).toBe('accepte');
  });
});

describe('classifyOutcome — branches generiques', () => {
  it('sans outcome : 2xx accepte (si success passe), sinon inconnu', () => {
    expect(classifyOutcome(undefined, { http_status: 200, body: {} })).toEqual({ class: 'accepte', rule_index: null, by: 'fallback' });
    expect(classifyOutcome(undefined, { http_status: 200, body: {}, success_ok: false }).class).toBe('inconnu');
    expect(classifyOutcome(undefined, { http_status: 404, body: {} }).class).toBe('inconnu');
    expect(classifyOutcome(undefined, { http_status: 199, body: {} }).class).toBe('inconnu');
  });

  it('casse respectee si case_insensitive = false ; defaut explicite ; nombre lu comme texte', () => {
    const spec: OutcomeSpec = { path: 'code', case_insensitive: false, rules: [{ match: { equals: 'OK' }, class: 'accepte' }, { match: { prefix: '4' }, class: 'refus_sur' }], default: 'indisponible' };
    expect(classifyOutcome(spec, { http_status: 200, body: { code: 'ok' } })).toEqual({ class: 'indisponible', rule_index: null, by: 'default' });
    expect(classifyOutcome(spec, { http_status: 200, body: { code: 404 } })).toEqual({ class: 'refus_sur', rule_index: 1, by: 'rule' });
    expect(classifyOutcome(spec, { http_status: 200, body: { code: true } }).by).toBe('default');
    expect(classifyOutcome({ path: 'code', rules: [{ match: { equals: 'x' }, class: 'accepte' }] }, { http_status: 200, body: {} }).class).toBe('inconnu');
  });

  it('matchers : equals, prefix, suffix, contains, vide', () => {
    expect(matches({ equals: 'A' }, 'a', true)).toBe(true);
    expect(matches({ prefix: 'RE' }, 'request', true)).toBe(true);
    expect(matches({ suffix: '_OK' }, 'X_OK', false)).toBe(true);
    expect(matches({ contains: 'vail' }, 'available', false)).toBe(true);
    expect(matches({ contains: 'VAIL' }, 'available', false)).toBe(false);
    expect(matches({}, 'x', true)).toBe(false);
  });

  it('http : code exact avant la famille', () => {
    const spec: OutcomeSpec = { path: 's', http: { '4xx': 'refus_sur', '409': 'inconnu' }, rules: [{ match: { equals: 'x' }, class: 'accepte' }] };
    expect(classifyOutcome(spec, { http_status: 409, body: {} }).class).toBe('inconnu');
    expect(classifyOutcome(spec, { http_status: 400, body: {} }).class).toBe('refus_sur');
    expect(classifyOutcome(spec, { http_status: 200, body: { s: 'x' } }).class).toBe('accepte');
  });

  it('isDefinitiveRefusal : refus_sur et indisponible seulement', () => {
    expect([isDefinitiveRefusal('accepte'), isDefinitiveRefusal('inconnu'), isDefinitiveRefusal('refus_sur'), isDefinitiveRefusal('indisponible')]).toEqual([false, false, true, true]);
  });
});
