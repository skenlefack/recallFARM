// Revue des moteurs (c) : corpus croise RG-PAR-02 du moteur parcours, genere de facon deterministe cote CONTRAT
// (tools/make-corpus.mjs, mulberry32, graine fixe) et fige dans packages/params/vectors/parcours-corpus.json. Les moteurs
// TS et Dart rejouent ce MEME fichier contre `result` (l'oracle n'est plus lance par le test Dart).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readJson } from '../payment-aggregators/lib/schema-validator.mjs';
import { buildCorpus, runCase, mulberry32 } from './tools/make-corpus.mjs';

const C = readJson('packages/params/vectors/parcours-corpus.json');
const V = readJson('packages/params/vectors/parcours.json');

test('corpus : le generateur est deterministe et le fichier est a jour (memes entrees)', () => {
  const { docs, cases } = buildCorpus(V.fixtures, C.seed, C.random_count);
  assert.equal(cases.length, C.cases.length);
  assert.deepEqual(docs, C.docs);
  cases.forEach((c, i) => assert.deepEqual({ fn: c.fn, args: c.args }, { fn: C.cases[i].fn, args: C.cases[i].args }, `cas ${i}`));
});

test('corpus : chaque cas rejoue sur l oracle donne exactement result ; toutes les fonctions sont couvertes', () => {
  const fns = new Set();
  C.cases.forEach((c, i) => { assert.deepEqual(runCase(C.docs, c), c.result, `cas ${i} ${c.fn}`); fns.add(c.fn); });
  assert.equal(fns.size, 17);
  // Couverture D-17 P-14 et departage a rangs egaux (contre-relecture des moteurs) : jamais un corpus qui ne les exerce pas.
  const has = (fn, f) => C.cases.filter((c) => c.fn === fn && c.result && f(c)).length;
  assert.ok(has('applyFarmAdjustments', (c) => c.result.start_events?.length > 0) >= 3, 'start_events non vides');
  assert.ok(has('generateTasks', (c) => c.result.occurrences?.some((o) => o.start_frozen)) >= 1, 'start_frozen');
  assert.ok(has('previewStartDate', (c) => c.result.closing?.length > 0) >= 1, 'apercu qui ferme des fenetres');
  assert.ok(has('previewStartDate', (c) => c.args[3].revert) >= 1, 'apercu d un retour arriere');
  assert.ok(C.cases.some((c) => c.fn === 'generateTasks' && c.args[2]?.start_events?.[0]?.seq === 1 && c.args[2]?.milestone_events?.[0]?.seq === 1), 'adj forge a rangs egaux');
  assert.ok(C.cases.length >= 600);
});

test('corpus : mulberry32 portable (trois premieres valeurs de la graine 20261210, pour les portages)', () => {
  const r = mulberry32(20261210);
  const got = [r(), r(), r()].map((x) => Math.floor(x * 1e9));
  assert.deepEqual(got, C.prng_check);
});
