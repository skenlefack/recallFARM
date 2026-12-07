// Packs du depot valides par JSON Schema draft 2020-12 (MP-03, MP-04, ADR-018) : enveloppe packages/params/schemas/pack.schema.json
// pour chaque pack source et sa copie embarquee du mobile, objets `trial` et `entitlement_policy` contre les schemas de
// contrat docs/contracts/schemas/pack-objet-essai.schema.json et pack-objet-politique-droits.schema.json.
// Validateur sans dependance des tests de contrat (tests/contract/payment-aggregators/lib/schema-validator.mjs : un mot-cle
// inconnu leve une erreur, jamais ignore). Les regles que les schemas ne savent pas dire (pile, formule, niveaux) sont dans
// apps/api/src/studio/pack-validation.ts (specs jest pack-entitlement-validation, repo-packs-validation).
//
// Lancer : node --test packages/params/tests/*.test.mjs (Node >= 22, aucun reseau).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { makeValidator, readJson, ROOT, unknownKeywords } from '../../../tests/contract/payment-aggregators/lib/schema-validator.mjs';

const ENVELOPE = readJson('packages/params/schemas/pack.schema.json');
const TRIAL = readJson('docs/contracts/schemas/pack-objet-essai.schema.json');
const POLICY = readJson('docs/contracts/schemas/pack-objet-politique-droits.schema.json');
const packsDir = resolve(ROOT, 'packages/params/packs');
const files = readdirSync(packsDir).filter((f) => f.endsWith('.json')).sort();
const packs = files.map((f) => ({ file: f, doc: JSON.parse(readFileSync(resolve(packsDir, f), 'utf8')) }));

test('les trois schemas n emploient que des mots-cles connus du validateur', () => {
  for (const s of [ENVELOPE, TRIAL, POLICY]) assert.deepEqual(unknownKeywords(s), []);
});

test('chaque pack source respecte l enveloppe pack.schema.json', () => {
  assert.ok(files.includes('global.core.json'));
  const V = makeValidator(ENVELOPE);
  for (const { file, doc } of packs) assert.deepEqual([file, V.errors(doc)], [file, []]);
});

test('la copie embarquee du mobile est identique a l octet pres a chaque source (meme validation)', () => {
  for (const f of files) {
    assert.equal(readFileSync(resolve(ROOT, 'apps/mobile/assets/packs', f), 'utf8'), readFileSync(resolve(packsDir, f), 'utf8'), f);
  }
});

test('global.core : un objet trial et un objet entitlement_policy conformes aux schemas de contrat (D-11 points 3, 6, 7)', () => {
  const global = packs.find((p) => p.file === 'global.core.json').doc;
  const trials = global.objects.filter((o) => o.kind === 'trial');
  const policies = global.objects.filter((o) => o.kind === 'entitlement_policy');
  assert.equal(trials.length, 1);
  assert.equal(policies.length, 1);
  assert.deepEqual(makeValidator(TRIAL).errors(trials[0]), []);
  assert.deepEqual(makeValidator(POLICY).errors(policies[0]), []);
  assert.deepEqual([trials[0].plan, trials[0].duration_days, trials[0].quotas, trials[0].quota_period], ['pro', 5, { sms_per_month: 10, farms: 1, cameras: 0 }, 'essai']);
  assert.deepEqual([policies[0].sync_drain_hours, policies[0].read_only_allowed_actions, policies[0].grace_days], [72, ['rappel_fait'], 7]);
});

test('aucun autre pack ne declare trial ni entitlement_policy (niveaux filiere et org exclus, pays : aucun aujourd hui)', () => {
  for (const { file, doc } of packs.filter((p) => p.file !== 'global.core.json')) {
    assert.deepEqual([file, doc.objects.filter((o) => o.kind === 'trial' || o.kind === 'entitlement_policy')], [file, []]);
  }
});

test('contre-epreuve : le validateur refuse un trial ou une politique hors bornes', () => {
  const trial = packs.find((p) => p.file === 'global.core.json').doc.objects.find((o) => o.kind === 'trial');
  assert.equal(makeValidator(TRIAL).valid({ ...trial, duration_days: 31 }), false);
  assert.equal(makeValidator(POLICY).valid({ kind: 'entitlement_policy', code: 'p', sync_drain_hours: 72, read_only_allowed_actions: ['ecriture'] }), false);
  assert.equal(makeValidator(ENVELOPE).valid({ pack: 'global.core', version: '1.2', level: 'global', objects: [] }), false);
});
