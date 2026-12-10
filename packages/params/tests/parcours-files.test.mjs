// Parcours de demonstration du depot (packages/params/parcours/*.json, MP-PARC-07) : conformes au schema de saisie
// packages/params/schemas/parcours.schema.json (draft 2020-12, validateur des tests de contrat) ET sans erreur de structure de
// l'oracle de l'architecte (ENGINES.md §9.2). Les controles de pile et de sources sont ceux du studio (jest :
// apps/api/src/studio/parcours/repo-parcours.spec.ts).
// Lancer : node --test packages/params/tests/*.test.mjs (Node >= 22, aucun reseau).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { makeValidator, readJson, ROOT, unknownKeywords } from '../../../tests/contract/payment-aggregators/lib/schema-validator.mjs';
import { parcoursErrors } from '../../../tests/contract/parcours/lib/parcours-oracle.mjs';

const SCHEMA = readJson('packages/params/schemas/parcours.schema.json');
const dir = resolve(ROOT, 'packages/params/parcours');
const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();

test('quatre parcours brouillons, schema sans mot-cle inconnu', () => {
  assert.equal(files.length, 4);
  assert.deepEqual(unknownKeywords(SCHEMA), []);
});

for (const f of files) {
  test(`${f} : schema de saisie, structure (oracle), brouillon marque a valider`, () => {
    const doc = JSON.parse(readFileSync(resolve(dir, f), 'utf8'));
    assert.equal(`${doc.code}.json`, f);
    assert.deepEqual(makeValidator(SCHEMA).errors(doc), []);
    assert.deepEqual(parcoursErrors(doc), []);
    assert.equal(doc.a_valider, true);
    assert.ok(['facile', 'moyen', 'exigeant'].includes(doc.difficulte));
  });
}
