// ADR-018 : vecteurs communs packages/params/vectors/entitlements.json (RG-PAR-02, EF-ABO-02, RG-ABO-01, D-11).
// L'oracle lib/entitlement-oracle.mjs est ecrit par l'architecte a partir de la specification d'ADR-018 (annexe A) :
// il prouve que les vecteurs sont coherents avec la regle ecrite. Il NE prouve PAS le produit : les moteurs
// apps/api/src/params/engine/entitlements.ts et apps/mobile/lib/core/params/entitlement_engine.dart (taches MP-01, MP-02
// de docs/plan/lots/P1.4.md) devront passer les memes vecteurs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readJson } from '../payment-aggregators/lib/schema-validator.mjs';
import { entitlementState, trialWindow, writeDecisions } from './lib/entitlement-oracle.mjs';

const V = readJson('packages/params/vectors/entitlements.json');

test('structure : version 2, groupes state et per_farm (TS et Dart) et trial_window (serveur seulement), noms uniques', () => {
  assert.equal(V.version, 2);
  assert.ok(Array.isArray(V.state) && V.state.length >= 28, 'au moins 28 cas state');
  assert.ok(Array.isArray(V.per_farm) && V.per_farm.length >= 8, 'au moins 8 cas per_farm');
  assert.ok(Array.isArray(V.trial_window) && V.trial_window.length >= 12, 'au moins 12 cas trial_window');
  const names = [...V.state, ...V.per_farm, ...V.trial_window].map((c) => c.name);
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
  const reasons = new Set(V.state.map((c) => c.expected.read_only_reason));
  assert.deepEqual([...reasons].sort((a, b) => String(a).localeCompare(String(b))), ['abonnement_termine', 'aucun_droit', 'essai_termine', null]);
  for (const c of V.state) assert.equal(c.expected.read_only_reason === null, !c.expected.read_only, `${c.name} : motif present ssi lecture seule`);
  const errors = new Set(V.trial_window.map((c) => c.expected.error).filter(Boolean));
  assert.deepEqual([...errors].sort(), ['invalid_duration', 'invalid_timezone']);
});

for (const c of V.state) {
  test(`state : ${c.name}`, () => {
    assert.deepEqual(entitlementState({ now: c.now, grants: c.grants }), c.expected);
  });
}

test('per_farm (B-1) : un droit par ferme ; le compte en lecture seule n ecrit pas pour lui-meme mais ecrit sur une ferme active', () => {
  const c = V.per_farm.find((x) => x.name.startsWith('C1 veterinaire'));
  assert.ok(c, 'cas veterinaire present');
  const out = writeDecisions(c);
  assert.equal(out[0].scope, 'ferme');
  assert.equal(out[0].allowed, true);
  assert.equal(out[1].scope, 'compte');
  assert.equal(out[1].allowed, false);
  // Contre-epreuve : si le moteur appliquait les droits du compte a la ferme (jeton v1), l'ecriture serait refusee.
  const v1 = writeDecisions({ ...c, farms: [] , targets: [{ farm_id: c.targets[0].farm_id, owned: true, action: 'ecriture' }] });
  assert.equal(v1[0].allowed, false, 'les droits du compte ne doivent pas gouverner la ferme d autrui');
});

test('per_farm (Q-ESSAI-07) : en lecture seule, rappel_fait passe et toute autre ecriture est refusee', () => {
  const c = V.per_farm.find((x) => x.name.startsWith('C4 rappel fait'));
  assert.ok(c, 'cas rappel fait present');
  const out = writeDecisions(c);
  assert.equal(out[0].read_only, true);
  assert.equal(out[0].allowed, false, 'ecriture refusee');
  assert.equal(out[1].allowed, true, 'rappel_fait permis');
  // Contre-epreuve : sans l'action dans la politique du pack, la confirmation est refusee aussi.
  const sans = writeDecisions({ ...c, allowed_actions: [] });
  assert.equal(sans[1].allowed, false);
});

for (const c of V.per_farm) {
  test(`per_farm : ${c.name}`, () => {
    assert.deepEqual(writeDecisions(c), c.expected);
  });
}

for (const c of V.trial_window) {
  test(`trial_window : ${c.name}`, () => {
    assert.deepEqual(trialWindow(c.input), c.expected);
  });
}
