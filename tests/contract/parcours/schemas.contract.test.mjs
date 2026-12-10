// D-17 / ADR-023 : schema packages/params/schemas/parcours.schema.json (draft 2020-12), exemple non servi, objet de pack
// task_tracking_policy (docs/contracts/schemas/pack-objet-suivi-taches.schema.json). Cas negatifs lies aux exigences de
// securite SEC-PARC-xx (docs/security/modele-menace-parcours.md). Lancer : node --test tests/contract/parcours/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readJson, makeValidator, unknownKeywords } from '../payment-aggregators/lib/schema-validator.mjs';
import { parcoursErrors, applyFarmAdjustments, budget } from './lib/parcours-oracle.mjs';

const S = readJson('packages/params/schemas/parcours.schema.json');
const P = readJson('docs/contracts/schemas/pack-objet-suivi-taches.schema.json');
const EX = readJson('packages/params/examples/parcours.poulet_chair_45j.json');
const VEC = readJson('packages/params/vectors/parcours.json');
const VS = makeValidator(S);
const VP = makeValidator(P);
const clone = (x) => JSON.parse(JSON.stringify(x));
const refused = (errors, fragment, label) => {
  assert.ok(errors.length > 0, `refus attendu : ${label}`);
  if (fragment) assert.ok(errors.some((e) => e.includes(fragment)), `${label} : erreur contenant « ${fragment} », obtenu\n${errors.join('\n')}`);
};

test('schemas bien formes : draft 2020-12, mots-cles connus, $ref resolus', () => {
  for (const s of [S, P]) {
    assert.equal(s.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.deepEqual(unknownKeywords(s), []);
  }
  for (const name of Object.keys(S.$defs)) assert.doesNotThrow(() => VS.errors({}, { $ref: `#/$defs/${name}` }), name);
});

test('exemple poulet de chair : conforme au schema ET sans erreur de structure du moteur', () => {
  assert.deepEqual(VS.errors(EX), []);
  assert.deepEqual(parcoursErrors(EX), []);
  assert.equal(EX.a_valider, true, 'contenu redige a partir de sources publiques : a valider');
  const codes = new Set(EX.sources.map((s) => s.code));
  for (const list of ['phases', 'tasks', 'health_steps', 'feeding', 'biosecurity', 'kpis', 'alerts', 'params', 'budget_lines']) {
    for (const el of EX[list]) {
      assert.ok(el.sources.every((c) => codes.has(c)), `${list}.${el.code} cite des sources connues`);
      for (const refs of Object.values(el.field_sources ?? {})) assert.ok(refs.every((c) => codes.has(c)), `${list}.${el.code} field_sources`);
    }
  }
});

test('exemple : budget previsionnel en entiers XAF (500 poussins)', () => {
  const adj = applyFarmAdjustments(EX, { currency: 'XAF', start_date: '2026-03-01' }, []);
  const b = budget(EX, adj.values, 500, 'XAF');
  assert.deepEqual([b.final_count, b.cost_minor, b.revenue_minor, b.margin_minor, b.margin_per_subject_minor], [475, 1022500, 1187500, 165000, 330]);
});

test('fixture mini des vecteurs : conforme au schema (les vecteurs testent un document saisissable)', () => {
  assert.deepEqual(VS.errors(VEC.fixtures.mini), []);
  assert.deepEqual(VP.errors(VEC.fixtures.policy), []);
});

test('negatifs du schema parcours', () => {
  const m = (f) => { const d = clone(EX); f(d); return VS.errors(d); };
  refused(m((d) => { d.kind = 'pack'; }), 'const', 'kind');
  refused(m((d) => { d.level = 'filiere'; }), 'enum', 'niveau hors global/org');
  refused(m((d) => { d.tasks[2].day = 3; }), 'oneOf', 'tache ponctuelle ET recurrente');
  refused(m((d) => { delete d.phases[1].sources; }), 'sources', 'element sans source (D-17 P-5)');
  refused(m((d) => { d.sources[0].url = 'http://www.fao.org/x'; }), 'motif', 'URL non https (SEC-PARC-19)');
  refused(m((d) => { d.sources[0].url = 'javascript:alert(1)'; }), 'motif', 'URL javascript: (SEC-PARC-19)');
  refused(m((d) => { d.params[0].sanitary = true; }), 'const', 'parametre sanitaire ajustable (SEC-PARC-26)');
  refused(m((d) => { d.params[5].by_currency.XAF.default = 550.5; }), 'integer', 'montant en flottant');
  refused(m((d) => { d.params[5].by_currency.xaf = { default: 1 }; }), 'motif', 'devise non ISO 4217');
  refused(m((d) => { d.tasks[0].provenance = { origin: 'robot' }; }), 'enum', 'provenance inconnue');
  refused(m((d) => { d.tasks[0].measure = { type: 'formule' }; }), 'enum', 'type de mesure hors liste fermee');
  refused(m((d) => { d.param_locks = [{ code: 'age_vente_j', max: 40 }]; }), 'not', 'verrous hors surcharge org');
  refused(m((d) => { d.start_date_adjust.max_days_before = 31; }), '> 30', 'date de demarrage au-dela de 30 jours (D-17 P-12)');
  refused(m((d) => { d.start_date_adjust.max_days_after = 91; }), '> 90', 'date de demarrage au-dela de 90 jours (D-17 P-12)');
  refused(m((d) => { d.tasks.push({ code: 'x', day: 1, category: 'c', label_key: 'x', sources: ['fao_sonaiya_2004'], script: '<img onerror>' }); }), 'non prevue', 'propriete inconnue');
  refused(m((d) => { d.alerts[0].threshold = 3; }), 'oneOf', 'seuil fixe ET courbe');
  refused(m((d) => { d.__proto__x = 1; }), 'non prevue', 'cle racine inconnue');
});

test('surcharge org : document partiel accepte, interdits refuses', () => {
  const ov = { kind: 'parcours', code: 'poulet_chair_45j', version: '0.2.0', level: 'org', base: { code: 'poulet_chair_45j', version_range: '^0.1.0' },
    param_locks: [{ code: 'age_vente_j', max: 42 }], tasks: [] };
  assert.deepEqual(VS.errors(ov), []);
  refused(VS.errors({ ...ov, level: 'global' }), 'const', 'surcharge de niveau global');
  refused(VS.errors({ ...ov, phases: EX.phases }), 'not', 'surcharge qui redefinit les phases');
  refused(VS.errors({ ...ov, derived_from: { code: 'a', version: '1.0.0', content_hash: 'a'.repeat(64) } }), 'not', 'surcharge ET copie');
  refused(VS.errors({ ...ov, param_locks: [{ code: 'age_vente_j' }] }), 'moins de 2', 'verrou vide');
  const copie = { ...clone(EX), level: 'org', code: 'poulet_maison', derived_from: { code: 'poulet_chair_45j', version: '0.1.0', content_hash: 'ab'.repeat(32) } };
  assert.deepEqual(VS.errors(copie), []);
  refused(VS.errors({ ...copie, derived_from: { code: 'x', version: '0.1.0' } }), 'content_hash', 'copie sans empreinte du parent (SEC-PARC-03)');
});

test('politique de suivi : rappels des taches critiques non retirables, plafonds de quotas (SEC-PARC-37, 42)', () => {
  const pol = clone(VEC.fixtures.policy);
  assert.deepEqual(VP.errors(pol), []);
  refused(VP.errors({ ...pol, reminders: { ...pol.reminders, critical_reminders: false } }), 'const', 'rappels critiques coupes');
  refused(VP.errors({ ...pol, limits: { ...pol.limits, max_relances_per_task: 4 } }), '> 3', 'plus de 3 relances (D-17 P-12)');
  refused(VP.errors({ ...pol, limits: { ...pol.limits, external_per_farm_day: 3 } }), '> 2', 'plus de 2 messages externes par ferme et par jour (D-17 P-12, point 13)');
  refused(VP.errors({ ...pol, limits: { ...pol.limits, quiet_hours: { from: '00:00', to: '00:00' } } }), 'not', 'heures calmes vides (point 13)');
  refused(VP.errors({ ...pol, limits: { ...pol.limits, max_personal_tasks: 201 } }), '> 200', 'plus de 200 taches personnelles (SEC-PARC-40)');
  refused(VP.errors({ ...pol, optional_statuses: ['bientot'] }), 'enum', 'statut hors liste fermee');
  refused(VP.errors({ ...pol, reasons: ['parce_que'] }), 'enum', 'motif hors liste fermee');
  refused(VP.errors({ ...pol, recalc: 'tout_recalculer' }), 'enum', 'politique de recalcul inconnue');
  refused(VP.errors({ ...pol, limits: { ...pol.limits, quiet_hours: { from: '24:00', to: '07:00' } } }), 'motif', 'heure invalide');
});
