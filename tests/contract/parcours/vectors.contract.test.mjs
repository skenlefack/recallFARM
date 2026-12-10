// D-17 / ADR-023 : vecteurs packages/params/vectors/parcours.json rejoues sur l'oracle de l'architecte
// (lib/parcours-oracle.mjs). Les attentes des vecteurs sont ecrites a la main : un ecart ici est un defaut de l'oracle ou
// du vecteur, jamais un « recalage ». Les moteurs TS et Dart lisent les memes vecteurs avec les memes regles de lecture
// (champ `note` du fichier). Lancer : node --test tests/contract/parcours/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readJson } from '../payment-aggregators/lib/schema-validator.mjs';
import * as O from './lib/parcours-oracle.mjs';

const V = readJson('packages/params/vectors/parcours.json');
const clone = (x) => JSON.parse(JSON.stringify(x));
const docOf = (name, patch) => {
  const d = clone(V.fixtures[name]);
  for (const [k, v] of Object.entries(patch ?? {})) { if (v === null) delete d[k]; else d[k] = clone(v); }
  return d;
};
// Egalite profonde sur les seules cles attendues (premier niveau), egalite stricte en dessous.
const subset = (actual, expected, label) => {
  for (const [k, v] of Object.entries(expected)) assert.deepEqual(actual?.[k], v, `${label} : ${k}`);
};
const G_DEFAULT = { doc: 'mini', enrollment: { start_date: '2026-03-01', start_day: 0 }, journal: [], entries: [], ctx: { today: '2026-03-04' } };
function generate(spec) {
  const c = { ...G_DEFAULT, ...spec };
  const doc = docOf(c.doc, c.patch);
  const adj = O.applyFarmAdjustments(doc, { currency: 'XAF', start_date: c.enrollment.start_date, start_day: c.enrollment.start_day, first_realisation_at: O.firstRealisationAt(c.entries), utc_offset_minutes: c.ctx?.utc_offset_minutes }, c.journal);
  const enr = { ...c.enrollment, start_date: adj.ok ? adj.start_date : c.enrollment.start_date };
  // adj_patch : proprietes de premier niveau de l adj remplacees (adj forge, revue des moteurs (a)).
  const a2 = adj.ok && c.adj_patch ? { ...adj, ...c.adj_patch } : adj;
  return O.generateTasks(doc, enr, a2.ok ? a2 : null, c.entries, c.ctx);
}
const policyOf = (c) => ({ ...clone(V.fixtures[c.policy]), ...(c.policy_patch ?? {}) });

test('vecteurs : version 1, groupes attendus, noms uniques par groupe', () => {
  assert.equal(V.version, 2);
  const groups = ['structure', 'phase', 'adjustments', 'generation', 'reminders', 'report', 'budget', 'targets', 'alerts', 'resolution', 'degree_days', 'withdrawal', 'anchor', 'health', 'task_log_id', 'business_date', 'first_realisation', 'remap', 'start_preview', 'journal_order'];
  for (const g of groups) {
    assert.ok(Array.isArray(V[g]) && V[g].length > 0, g);
    const names = V[g].map((c) => c.name);
    assert.equal(new Set(names).size, names.length, `noms en double dans ${g}`);
  }
  assert.ok(V.generation.length >= 20 && V.adjustments.length >= 20 && V.structure.length >= 15);
});

test('structure (parcoursErrors) : chemins et codes dans l ordre', () => {
  for (const c of V.structure) assert.deepEqual(O.parcoursErrors(c.doc === null ? c.raw : docOf(c.doc, c.patch)), c.expected, c.name);
});

test('phase du jour (phaseOn)', () => {
  for (const c of V.phase) subset(O.phaseOn(docOf(c.doc, c.patch), c.enrollment, c.date), c.expected, c.name);
});

test('ajustements de la ferme (journal rejoue) : bornes refusees a l identique en TS et Dart', () => {
  for (const c of V.adjustments) {
    const r = O.applyFarmAdjustments(docOf(c.doc, c.patch), c.ctx, c.journal);
    subset(r, c.expected ?? {}, c.name);
    if (c.values) subset(r.values, c.values, `${c.name} (values)`);
    if (c.personal_codes) assert.deepEqual(r.personal_tasks.map((t) => t.code), c.personal_codes, `${c.name} (taches personnelles)`);
  }
});

test('generation des taches : statuts, fenetres, cles stables, idempotence', () => {
  for (const c of V.generation) {
    const r = generate(c);
    assert.deepEqual(generate(c), r, `${c.name} : deux generations identiques`);
    const { occurrences, by_key: byKey, count, order, ...rest } = c.expected;
    if (order) assert.deepEqual(r.occurrences.map((o) => o.key), order, `${c.name} : ordre complet`);
    subset(r, rest, c.name);
    if (occurrences) {
      assert.equal(r.occurrences.length, occurrences.length, `${c.name} : nombre`);
      occurrences.forEach((o, i) => subset(r.occurrences[i], o, `${c.name} [${i}]`));
    }
    if (count !== undefined) assert.equal(r.occurrences.length, count, `${c.name} : nombre`);
    for (const [k, o] of Object.entries(byKey ?? {})) {
      const { _absent: absent, ...rest2 } = o;
      const occ = r.occurrences.find((x) => x.key === k);
      subset(occ, rest2, `${c.name} ${k}`);
      // _absent : champs qui ne doivent PAS figurer sur l occurrence (ex. start_frozen).
      for (const f of absent ?? []) assert.equal(Object.prototype.hasOwnProperty.call(occ, f), false, `${c.name} ${k} : ${f} absent`);
    }
    if (r.ok) {
      const keys = r.occurrences.map((o) => o.key);
      assert.equal(new Set(keys).size, keys.length, `${c.name} : cles uniques`);
    }
  }
});

test('rappels de taches (taskReminders)', () => {
  for (const c of V.reminders) {
    const g = generate(c.generation);
    const r = O.taskReminders(g.occurrences, policyOf(c), c.today, c.closed_on);
    assert.equal(r.ok, true, c.name);
    assert.equal(r.reminders.length, c.expected.reminders.length, `${c.name} : nombre`);
    c.expected.reminders.forEach((x, i) => subset(r.reminders[i], x, `${c.name} [${i}]`));
  }
});

test('rapport d execution (executionReport)', () => {
  for (const c of V.report) {
    const g = generate(c.generation);
    const r = O.executionReport(g.occurrences, policyOf(c));
    const { by_phase: byPhase, ...rest } = c.expected;
    subset(r, rest, c.name);
    for (const [p, m] of Object.entries(byPhase ?? {})) subset(r.by_phase[p], m, `${c.name} phase ${p}`);
  }
});

test('budget en unite mineure, entiers seulement', () => {
  for (const c of V.budget) {
    const doc = docOf(c.doc, c.patch);
    const adj = O.applyFarmAdjustments(doc, { currency: c.currency, start_date: '2026-03-01' }, c.journal);
    const r = O.budget(doc, adj.values, c.count, c.currency);
    subset(r, c.expected, c.name);
    for (const k of ['cost_minor', 'revenue_minor', 'margin_minor', 'margin_per_subject_minor']) if (r[k] !== null && r[k] !== undefined) assert.ok(Number.isInteger(r[k]), `${c.name} ${k} entier`);
  }
});

test('cibles, ecarts, evolution', () => {
  const mini = docOf('mini');
  for (const g of V.targets) {
    for (const c of g.cases) {
      let r;
      if (g.fn === 'targetOn') r = O.targetOn(mini.kpis.find((k) => k.code === c.kpi), c.day);
      else if (g.fn === 'compare') r = O.compare(c.direction, c.tol, c.target, c.actual);
      else if (g.fn === 'evolution') r = O.evolution(c.direction, c.tol, c.before, c.now);
      else r = O.kpiGaps(mini, c.day, c.actuals, c.closed);
      assert.deepEqual(r, c.expected, `${g.name} ${JSON.stringify(c)}`);
    }
  }
});

test('alertes de seuil (fixe, par age, phases, blocages)', () => {
  for (const c of V.alerts) assert.deepEqual(O.alertsOn(docOf('mini'), c.phase, c.values, c.day), c.expected, c.name);
});

test('resolution global + org : politiques §1, resserrement sanitaire, verrous de Structure', () => {
  for (const c of V.resolution) {
    const r = O.resolveParcours(docOf(c.global, c.global_patch), c.overlay);
    const { task_codes: codes, task, step, param, critical_effective: crit, ...rest } = c.expected;
    for (const [path, want] of Object.entries(crit ?? {})) {
      const [list, code] = path.split('.');
      const el = r.doc[list].find((x) => x.code === code);
      assert.equal(list === 'health_steps' ? el.critical !== false : el.critical === true, want, `${c.name} : criticite effective de ${path}`);
    }
    subset(r, rest, c.name);
    if (codes) assert.deepEqual(r.doc.tasks.map((t) => t.code), codes, `${c.name} : taches`);
    for (const [k, v] of Object.entries(task ?? {})) subset(r.doc.tasks.find((t) => t.code === k), v, `${c.name} ${k}`);
    for (const [k, v] of Object.entries(step ?? {})) subset(r.doc.health_steps.find((t) => t.code === k), v, `${c.name} ${k}`);
    for (const [k, v] of Object.entries(param ?? {})) subset(r.doc.params.find((t) => t.code === k), v, `${c.name} ${k}`);
    assert.deepEqual(O.parcoursErrors(r.doc), [], `${c.name} : document resolu valide`);
  }
});

test('degres-jours, delai d attente, depart a rebours, protocole sanitaire', () => {
  for (const c of V.degree_days) assert.deepEqual(O.degreeDaysEnd(c.start, c.required_dd, c.temps, c.reference_c), c.expected, c.name);
  for (const c of V.withdrawal) assert.deepEqual(O.withdrawalUntil(c.act, c.product_days, c.floor_days), c.expected, c.name);
  for (const c of V.anchor) assert.deepEqual(O.startFromTarget(docOf(c.doc, c.patch), c.target), c.expected, c.name);
  for (const c of V.health) {
    const r = O.healthProtocol(docOf(c.doc, c.patch), c.diseases, c.closed_steps, c.values);
    subset(r, { ok: c.expected.ok, ignored: c.expected.ignored }, c.name);
    subset(r.protocol, c.expected.protocol, `${c.name} protocole`);
  }
});

test('l oracle detecte une mutation : un vecteur modifie fait echouer la comparaison', () => {
  // Garde contre un test vert par omission : une attente fausse doit etre vue.
  const c = clone(V.adjustments.find((x) => x.name.startsWith('max + 1')));
  c.expected.rejected = [];
  const r = O.applyFarmAdjustments(docOf(c.doc), c.ctx, c.journal);
  assert.throws(() => subset(r, c.expected, c.name));
});

test('B4 : identifiant deterministe des lignes parcours_task_logs (UUID v5, verifie sur l exemple de la RFC 4122)', () => {
  const F = readJson('docs/contracts/parcours.openapi.json');
  assert.equal(F['x-task-log'].namespace, O.TASK_LOG_NAMESPACE);
  for (const c of V.task_log_id) {
    const got = c.namespace ? O.uuidV5(c.namespace, c.name_input) : O.taskLogId(c.enrollment_id, c.log_date);
    assert.equal(got, c.expected, c.name);
  }
});

test('B4 : l entree valide la plus recente decide, independamment de l ordre des lignes', () => {
  const a = generate(V.generation.find((c) => c.name.includes('ordre des lignes 1')));
  const b = generate(V.generation.find((c) => c.name.includes('ordre des lignes 2')));
  assert.deepEqual(a.occurrences, b.occurrences);
});

test('point 16 : bascule de version, rattachement des realisations par code et jour du parcours', () => {
  for (const c of V.remap) {
    const oldDoc = docOf(c.old, c.old_patch); const newDoc = docOf(c.new, c.new_patch);
    const ctx = { currency: 'XAF', start_date: c.enrollment.start_date, start_day: c.enrollment.start_day };
    const r = O.remapEntries(oldDoc, newDoc, c.enrollment, O.applyFarmAdjustments(oldDoc, ctx, []), O.applyFarmAdjustments(newDoc, ctx, []), c.entries, c.switched_at);
    assert.equal(r.ok, c.expected.ok, c.name);
    assert.deepEqual(r.orphans, c.expected.orphans, `${c.name} : orphelines`);
    if (c.expected.orphan_entry_ids) assert.deepEqual(r.orphan_entries.map((e) => e.id), c.expected.orphan_entry_ids, `${c.name} : entrees orphelines rendues a part`);
    assert.equal(r.entries.length, c.expected.entries.length, `${c.name} : nombre`);
    c.expected.entries.forEach((e, i) => subset(r.entries[i], e, `${c.name} [${i}]`));
  }
});

test('date metier d un instant (decalage du pays) et premiere realisation', () => {
  for (const c of V.business_date) { const d = O.businessDate(c.at, c.offset); assert.equal(d === null ? null : O.dateOf(d), c.expected, c.name); }
  for (const c of V.first_realisation) assert.equal(O.firstRealisationAt(c.entries), c.expected, c.name);
});

test('D-17 P-14 : apercu d un deplacement de la date (occurrences qui se fermeraient)', () => {
  for (const c of V.start_preview) assert.deepEqual(O.previewStartDate(docOf(c.doc, c.patch), c.ctx, c.journal, c.candidate), c.expected, c.name);
});

test('Q-PARC-MS01-02 : ordre canonique du journal (at puis id), identique serveur, mobile, moteur', () => {
  for (const c of V.journal_order) {
    const sorted = O.canonicalJournal(c.entries);
    assert.deepEqual(sorted.map((e) => e.id), c.expected_ids, c.name);
    assert.deepEqual(O.canonicalJournal([...c.entries].reverse()).map((e) => e.id).filter((x) => !x.startsWith('x')), c.expected_ids.filter((x) => !x.startsWith('x')), `${c.name} : independant de l ordre d arrivee`);
    if (c.values) subset(O.applyFarmAdjustments(docOf(c.doc), c.ctx, sorted).values, c.values, `${c.name} : valeurs`);
  }
});
