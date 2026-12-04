// BE-A02-10 : les REPONSES REELLES de l'API (capturees par test/payment-a02.e2e-spec.ts dans RF_CONTRACT_CAPTURE) sont validees contre les
// schemas de reponse du fragment docs/contracts/paiement-agregateurs.openapi.json, avec le validateur de tests/contract/payment-aggregators/lib.
// Usage : RF_CONTRACT_CAPTURE=<fichier> npx jest ... test/payment-a02.e2e-spec.ts && node --test test/contract-fragment.check.mjs
// (le validateur est un module ES : il ne se charge pas depuis jest, d'ou la separation en deux temps).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { loadSchemas, makeValidator, readJson } from '../../../tests/contract/payment-aggregators/lib/schema-validator.mjs';

const FILE = process.env.RF_CONTRACT_CAPTURE;
const F = readJson('docs/contracts/paiement-agregateurs.openapi.json');
const V = makeValidator(F, { 'agregateur-descripteur.schema.json': loadSchemas().descripteur });

const templates = Object.keys(F.paths).map((p) => ({ p, re: new RegExp(`^${p.replace(/\{[^}]+\}/g, '[^/]+')}$`) }));
const matchPath = (path) => templates.filter((t) => t.re.test(path)).sort((a, b) => b.p.length - a.p.length)[0]?.p;
const responseSchema = (method, path, status) => {
  const tpl = matchPath(path);
  const r = tpl && F.paths[tpl][method]?.responses?.[String(status)];
  return { tpl, schema: r?.content?.['application/json']?.schema, described: !!r };
};

test('les reponses reelles capturees respectent les schemas du fragment', { skip: !FILE || !existsSync(FILE) ? 'RF_CONTRACT_CAPTURE absent (lancer payment-a02.e2e-spec.ts avant)' : false }, () => {
  const captured = JSON.parse(readFileSync(FILE, 'utf8'));
  assert.ok(captured.length >= 20, `captures : ${captured.length}`);
  const checked = new Set();
  for (const c of captured) {
    const path = c.path.split('?')[0];
    const { tpl, schema, described } = responseSchema(c.method, path, c.status);
    if (!tpl) continue; // route de apps/api/openapi.json hors fragment (ex. GET /admin/payments/{id})
    assert.ok(described, `statut non decrit : ${c.method} ${tpl} ${c.status}`);
    if (!schema) continue;
    const errors = V.errors(c.body, schema);
    assert.deepEqual(errors, [], `${c.method.toUpperCase()} ${tpl} ${c.status}`);
    checked.add(`${c.method.toUpperCase()} ${tpl} ${c.status}`);
  }
  // Ce que BE-A02-10 demande de couvrir : routage, liste, journaux, essais, 409/422 de la liste.
  for (const must of [
    'GET /v1/admin/payment-routing 200', 'PUT /v1/admin/payment-routing 200', 'PUT /v1/admin/payment-routing 409', 'GET /v1/admin/payment-aggregators 200',
    'GET /v1/admin/payment-routing/journal 200', 'GET /v1/admin/payment-aggregators/{code}/journal 200', 'POST /v1/admin/payment-aggregators 409',
    'POST /v1/admin/payment-aggregators/{code}/tests 200', 'POST /v1/admin/payments/{id}/manual-refund 200', 'POST /v1/admin/payments/{id}/manual-refund 409',
  ]) assert.ok(checked.has(must), `non couvert : ${must} (couverts : ${[...checked].join(' ; ')})`);
});
