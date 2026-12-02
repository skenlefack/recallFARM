/**
 * Controle des reglages de ferme (Q-PAR-WF-06 point 3, ADR-015, RG-PAR-01) : controles de route puis moteur, sur la pile
 * reelle des packs du depot (pays.CM 1.3.0 et filieres). Fonction partagee par la route et le script d'audit.
 */
import { loadPacksFromDir } from './engine/packs-loader';
import { selectPacks } from './engine/resolution';
import { farmSettingsRejections } from './farm-settings-check';

const stack = selectPacks(loadPacksFromDir(), { country: 'CM', speculations: ['chien', 'volaille'] });
const check = (overrides: unknown) => farmSettingsRejections(overrides, stack);
const r = (kind: string | null, code: string | null, property: string | null, reason: string) => ({ kind, code, property, by_pack: 'ferme', reason });

describe('farmSettingsRejections', () => {
  it('nothing stored, or a legitimate setting: no rejection', () => {
    expect(check({})).toEqual([]);
    expect(check(null)).toEqual([]);
    expect(check({ 'vaccination_protocol:chien_cm': { steps: [{ code: 'rage_m3', route: 'orale', note: 'cabinet' }] } })).toEqual([]);
    expect(check({ 'alert_rule:mortalite_journaliere': { params: { seuil_mortalite_jour_pct: 2 } } })).toEqual([]);
  });

  it.each([
    [{ recurring: { after_step: 'nope' } }, 'recurring'],
    [{ recurring: { disease: 'autre' } }, 'recurring'],
    [{ reference: 'x' }, 'reference'],
    [{ steps: [{ code: 'rage_m3', offset_days: 9999 }] }, 'steps.rage_m3.offset_days'],
    [{ steps: [{ code: 'rage_m3', disease: 'autre' }] }, 'steps.rage_m3.disease'],
    [{ species: 'chat' }, 'species'],
    [{ mandatory: false }, 'mandatory'],
  ])('chien_cm %j : refused (pays.CM 1.3.0 locks)', (partial, property) => {
    expect(check({ 'vaccination_protocol:chien_cm': partial })).toEqual([r('vaccination_protocol', 'chien_cm', property, 'verrouillee')]);
  });

  it('disease:rage notifiable, alert severity: refused by the pack locks; an unlisted property: closed at the farm', () => {
    expect(check({ 'disease:rage': { notifiable: false } })).toEqual([r('disease', 'rage', 'notifiable', 'verrouillee')]);
    expect(check({ 'alert_rule:mortalite_journaliere': { severity: 'info' } })).toEqual([r('alert_rule', 'mortalite_journaliere', 'severity', 'verrouillee')]);
    expect(check({ 'disease:rage': { label: 'x' } })).toEqual([r('disease', 'rage', 'label', 'verrouillee')]);
  });

  it('route checks first: objet_inconnu, valeur_non_objet, expression at any depth (list elements by code, else index)', () => {
    expect(check({ 'vaccination_protocol:inexistant': {}, sanspoint: {}, 'vaccination_protocol:chien_cm': null, 'disease:rage': [] })).toEqual([
      r('vaccination_protocol', 'inexistant', null, 'objet_inconnu'),
      r('sanspoint', '', null, 'objet_inconnu'),
      r('vaccination_protocol', 'chien_cm', null, 'valeur_non_objet'),
      r('disease', 'rage', null, 'valeur_non_objet'),
    ]);
    expect(check({ 'alert_rule:mortalite_journaliere': { when: 'false' }, 'kpi:statut_rage': { expr: "'a_jour'" } })).toEqual([
      r('alert_rule', 'mortalite_journaliere', 'when', 'expression'),
      r('kpi', 'statut_rage', 'expr', 'expression'),
    ]);
    expect(check({ 'vaccination_protocol:chien_cm': { steps: [{ code: 'rage_m3', x: { guard: 't' } }, { visible_if: 'x' }], a: { b: { required_if: 'y' } } } })).toEqual([
      r('vaccination_protocol', 'chien_cm', 'steps.rage_m3.x.guard', 'expression'),
      r('vaccination_protocol', 'chien_cm', 'steps.1.visible_if', 'expression'),
      r('vaccination_protocol', 'chien_cm', 'a.b.required_if', 'expression'),
    ]);
    // A route rejection hides the engine ones (checked only when the route found nothing).
    expect(check({ 'disease:rage': { notifiable: false }, 'x:y': {} })).toEqual([r('x', 'y', null, 'objet_inconnu')]);
  });

  it('trop_volumineux alone above 32768 bytes (UTF-8); at most 100 rejections', () => {
    expect(check({ 'x:y': { note: 'é'.repeat(16_400) } })).toEqual([r(null, null, null, 'trop_volumineux')]);
    const many = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`x:${i}`, {}]));
    expect(check(many)).toHaveLength(100);
    const engine = { 'vaccination_protocol:chien_cm': Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`p${i}`, 1])) };
    expect(check(engine)).toHaveLength(100);
  });

  it('element_invalide: an element the farm adds that protocolIssues rejects, only the issues the setting adds, in the order of protocolIssues', () => {
    expect(check({ 'vaccination_protocol:chien_cm': { steps: [{ code: 's9', route: 'orale' }] } })).toEqual([
      r('vaccination_protocol', 'chien_cm', 'steps.s9.offset_days', 'element_invalide'),
      r('vaccination_protocol', 'chien_cm', 'steps.s9.disease', 'element_invalide'),
    ]);
    // Engine rejections come first and alone; a legitimate change of a served step is not blamed on the farm.
    expect(check({ 'vaccination_protocol:chien_cm': { steps: [{ code: 's9', foo: 1 }] } })).toEqual([r('vaccination_protocol', 'chien_cm', 'steps.s9.foo', 'verrouillee')]);
    expect(check({ 'vaccination_protocol:chien_cm': { steps: [{ code: 'rage_m3', route: 'orale' }] } })).toEqual([]);
    expect(check({ 'alert_rule:mortalite_journaliere': { params: { seuil_mortalite_jour_pct: 2 } } })).toEqual([]);
  });
});
