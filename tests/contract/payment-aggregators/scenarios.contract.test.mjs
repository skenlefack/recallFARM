// Garde des scenarios e2e (Q-01) : chaque scenario de tests/e2e/payment-aggregators/scenarios.json existe dans sa spec
// (titre « PA-xx »), les specs ne contiennent ni .skip/.only/xit/todo ni assertion vide, les taches de rattachement
// existent dans docs/plan/requests.md. Ce test tourne MAINTENANT ; les specs e2e, elles, attendent la vague 2.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { ROOT, readJson } from './lib/schema-validator.mjs';

const DIR = `${ROOT}/tests/e2e/payment-aggregators`;
const index = readJson('tests/e2e/payment-aggregators/scenarios.json');
const plan = readFileSync(`${ROOT}/docs/plan/requests.md`, 'utf8');
const specs = readdirSync(DIR).filter((f) => f.endsWith('.e2e-spec.ts'));
const text = (f) => readFileSync(`${DIR}/${f}`, 'utf8');

test('12 scenarios PA-01 a PA-12, identifiants uniques', () => {
  const ids = index.scenarios.map((s) => s.id);
  assert.deepEqual(ids, Array.from({ length: 12 }, (_, i) => `PA-${String(i + 1).padStart(2, '0')}`));
});

test('chaque scenario a une spec existante qui le nomme (describe/it « PA-xx »)', () => {
  for (const sc of index.scenarios) {
    assert.ok(specs.includes(sc.spec), `${sc.id} : spec ${sc.spec} absente`);
    assert.ok(text(sc.spec).includes(sc.id), `${sc.id} non nomme dans ${sc.spec}`);
  }
});

test('chaque spec e2e est rattachee a au moins un scenario', () => {
  const used = new Set(index.scenarios.map((s) => s.spec));
  for (const f of specs) assert.ok(used.has(f), `${f} hors index`);
});

test('chaque tache de rattachement existe dans le plan (docs/plan/requests.md)', () => {
  const declared = new Set([...plan.matchAll(/^\| ([A-Z]-\d+[ab]?) \|/gm)].map((m) => m[1]));
  for (const sc of index.scenarios) for (const t of sc.green_with) assert.ok(declared.has(t), `${sc.id} : tache ${t} inconnue`);
});

test('aucune spec n\'est desactivee ni affaiblie : pas de .skip/.only/xit/xdescribe/todo, pas d\'assertion triviale', () => {
  const interdits = [/\.(skip|only|todo)\b/, /\bx(it|describe|test)\(/, /expect\(true\)\.toBe\(true\)/, /expect\(1\)\.toBe\(1\)/, /@ts-ignore/, /@ts-nocheck/, /catch\s*\{\s*\}/];
  for (const f of [...specs, 'harness.ts']) {
    const t = text(f);
    for (const re of interdits) assert.equal(re.test(t), false, `${f} : ${re}`);
  }
});

test('chaque test (it) contient au moins une assertion (expect ou helper expectRule/expectOk)', () => {
  for (const f of specs) {
    const blocs = text(f).split(/\bit\(/).slice(1);
    assert.ok(blocs.length >= 2, `${f} : ${blocs.length} tests`);
    blocs.forEach((b, i) => assert.ok(/\bexpect(Rule|Ok)?\(/.test(b), `${f} : le test ${i + 1} n'a aucune assertion`));
  }
});

test('les cas exiges par la tache sont presents : PAY-OPEN, st\\u0061tus, payments.raw, quatre yeux, rotation, test payant sur brouillon', () => {
  const all = specs.map(text).join('\n');
  for (const needle of ['PAY-SUSPENDED', 'PAY-LIMIT', 'PAY-OPEN', 'st\\\\u0061tus', 'payments WHERE id', 'PAY-AGG-4YEUX', 'secrets-rewrap', 'PAY-AGG-TEST-UNAPPROVED', 'purpose', 'k2']) {
    assert.ok(all.includes(needle), `absent : ${needle}`);
  }
});
