// ADR-018 : vecteurs communs packages/params/vectors/entitlements.json (RG-PAR-02, EF-ABO-02, RG-ABO-01, D-11).
// L'oracle lib/entitlement-oracle.mjs est ecrit par l'architecte a partir de la specification d'ADR-018 (annexe A) :
// il prouve que les vecteurs sont coherents avec la regle ecrite. Il NE prouve PAS le produit : les moteurs
// apps/api/src/params/engine/entitlements.ts et apps/mobile/lib/core/params/entitlement_engine.dart (taches MP-01, MP-02
// de docs/plan/lots/P1.4.md) devront passer les memes vecteurs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readJson } from '../payment-aggregators/lib/schema-validator.mjs';
import { entitlementState, trialWindow } from './lib/entitlement-oracle.mjs';

const V = readJson('packages/params/vectors/entitlements.json');

test('structure : version 1, groupes state (TS et Dart) et trial_window (serveur seulement), noms uniques', () => {
  assert.equal(V.version, 1);
  assert.ok(Array.isArray(V.state) && V.state.length >= 20, 'au moins 20 cas state');
  assert.ok(Array.isArray(V.trial_window) && V.trial_window.length >= 8, 'au moins 8 cas trial_window');
  const names = [...V.state, ...V.trial_window].map((c) => c.name);
  assert.equal(new Set(names).size, names.length, 'noms de cas uniques');
  assert.match(V.note, /server_only|serveur seulement/);
});

test('structure : aucun code d espece ni de pays dans les vecteurs (le code ne connait aucun pays)', () => {
  const txt = JSON.stringify(V);
  for (const interdit of ['"CM"', 'XAF', 'FCFA', 'volaille', 'canin', 'decouverte']) assert.ok(!txt.includes(interdit), interdit);
});

test('structure : sorties d instants normalisees en UTC avec millisecondes (toISOString / toIso8601String)', () => {
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
  for (const c of V.state) for (const k of ['ends_at', 'read_only_since']) {
    const v = c.expected[k];
    assert.ok(v === null || iso.test(v), `${c.name} ${k}=${v}`);
  }
  for (const c of V.trial_window.filter((x) => !x.expected.error)) assert.match(c.expected.expires_at, iso, c.name);
});

test('couverture des statuts : essai, actif, grace, lecture_seule et les deux erreurs de trial_window', () => {
  const statuses = new Set(V.state.map((c) => c.expected.status));
  assert.deepEqual([...statuses].sort(), ['actif', 'essai', 'grace', 'lecture_seule']);
  const errors = new Set(V.trial_window.map((c) => c.expected.error).filter(Boolean));
  assert.deepEqual([...errors].sort(), ['invalid_duration', 'invalid_timezone']);
});

for (const c of V.state) {
  test(`state : ${c.name}`, () => {
    assert.deepEqual(entitlementState({ now: c.now, grants: c.grants }), c.expected);
  });
}

for (const c of V.trial_window) {
  test(`trial_window : ${c.name}`, () => {
    assert.deepEqual(trialWindow(c.input), c.expected);
  });
}
