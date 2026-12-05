// BE-A02-10, M-1 : les REPONSES REELLES de l'API, capturees par les e2e du paiement (test/contract-capture.ts : payment-a02,
// payment-refund-keep, payment-routing) dans le REPERTOIRE RF_CONTRACT_CAPTURE, sont validees contre les schemas de reponse du fragment
// docs/contracts/paiement-agregateurs.openapi.json, avec le validateur de tests/contract/payment-aggregators/lib.
// Lance par `npm run test:contract` (scripts/e2e.mjs), lui-meme appele par `npm run test:e2e`. Le validateur est un module ES : il ne se
// charge pas depuis jest, d'ou la separation en deux temps.
// Sans capture : SAUTE en local, ECHOUE en CI (CI=true) : un test de contrat qui ne voit rien ne doit jamais passer pour vert.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { loadSchemas, makeValidator, readJson } from '../../../tests/contract/payment-aggregators/lib/schema-validator.mjs';

const SOURCE = process.env.RF_CONTRACT_CAPTURE;
const IN_CI = !!process.env.CI && process.env.CI !== 'false' && process.env.CI !== '0';
const F = readJson('docs/contracts/paiement-agregateurs.openapi.json');
const V = makeValidator(F, { 'agregateur-descripteur.schema.json': loadSchemas().descripteur });

/** Every response captured: the json files of the directory (or one file, the former form). */
function readCaptures(source) {
  if (!source || !existsSync(source)) return [];
  const files = statSync(source).isDirectory() ? readdirSync(source).filter((f) => f.endsWith('.json')).sort().map((f) => join(source, f)) : [source];
  return files.flatMap((f) => JSON.parse(readFileSync(f, 'utf8')));
}

const captured = readCaptures(SOURCE);
const missing = captured.length === 0;

const templates = Object.keys(F.paths).map((p) => ({ p, re: new RegExp(`^${p.replace(/\{[^}]+\}/g, '[^/]+')}$`) }));
const matchPath = (path) => templates.filter((t) => t.re.test(path)).sort((a, b) => b.p.length - a.p.length)[0]?.p;
const responseSchema = (method, path, status) => {
  const tpl = matchPath(path);
  const r = tpl && F.paths[tpl][method]?.responses?.[String(status)];
  return { tpl, schema: r?.content?.['application/json']?.schema, described: !!r };
};
const keyOf = (c) => {
  const tpl = matchPath(c.path.split('?')[0]);
  return tpl ? `${c.method.toUpperCase()} ${tpl} ${c.status}` : null;
};

/** The routes and statuses each run must show (BE-A02-10, then M-1). */
const MUST_COVER = [
  'GET /v1/admin/payment-routing 200', 'PUT /v1/admin/payment-routing 200', 'PUT /v1/admin/payment-routing 409', 'GET /v1/admin/payment-aggregators 200',
  'GET /v1/admin/payment-routing/journal 200', 'GET /v1/admin/payment-aggregators/{code}/journal 200', 'POST /v1/admin/payment-aggregators 409',
  'POST /v1/admin/payment-aggregators/{code}/tests 200', 'POST /v1/admin/payments/{id}/manual-refund 200', 'POST /v1/admin/payments/{id}/manual-refund 409',
  // M-1
  'GET /v1/admin/notifications 200', 'GET /v1/admin/notifications 422', 'POST /v1/admin/notifications/read 200', 'POST /v1/admin/notifications/read 422',
  'GET /v1/admin/payment-aggregators/{code}/tests 200', 'GET /v1/plans 200', 'POST /v1/admin/payments/{id}/refund 200', 'POST /v1/admin/payments/{id}/refund 409',
  'POST /v1/subscriptions/checkout 422',
];

/** Error rules that must have been seen, each checked against its OWN schema when the fragment names one (an anyOf with ErrorView proves nothing). */
const MUST_RULES = [
  { key: 'POST /v1/admin/payments/{id}/refund 409', rule: 'PAY-REFUND-KEEP-CHANGED', schema: '#/components/schemas/RefundKeepChangedErrorView' },
  { key: 'POST /v1/admin/payments/{id}/manual-refund 409', rule: 'PAY-REFUND-KEEP-CHANGED', schema: '#/components/schemas/RefundKeepChangedErrorView' },
  { key: 'POST /v1/admin/payments/{id}/manual-refund 409', rule: 'PAY-REFUND-REF-USED', schema: '#/components/schemas/RefundRefUsedErrorView' },
  { key: 'PUT /v1/admin/payment-routing 409', rule: 'PAY-ROUTE-STALE' },
  // m-6: its own view from the fragment 0.6.4 on (until the branch carries it, the anyOf with ErrorView of the 409 still applies above)
  { key: 'POST /v1/admin/payment-aggregators/{code}/tests 409', rule: 'PAY-AGG-TEST-IN-PROGRESS', schema: '#/components/schemas/AggregatorTestInProgressErrorView', since: 'AggregatorTestInProgressErrorView' },
  // Q-PAY-33: details.method and details.missing (the capabilities the client did not declare)
  {
    key: 'POST /v1/subscriptions/checkout 422', rule: 'PAY-CLIENT-CAPABILITY',
    check: (d) => typeof d.method === 'string' && Array.isArray(d.missing) && d.missing.length > 0 && d.missing.every((m) => m === 'payer_fields' || m === 'redirect'),
  },
];

const skip = missing && !IN_CI ? 'RF_CONTRACT_CAPTURE absent ou vide (lancer npm run test:contract)' : false;

test('les reponses reelles capturees respectent les schemas du fragment', { skip }, () => {
  assert.ok(!missing, `CI : aucune capture dans RF_CONTRACT_CAPTURE (${SOURCE ?? 'non defini'}) : le controle du contrat ne peut pas etre vert sans reponses (M-1)`);
  assert.ok(captured.length >= 30, `captures : ${captured.length}`);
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
  for (const must of MUST_COVER) assert.ok(checked.has(must), `non couvert : ${must} (couverts : ${[...checked].join(' ; ')})`);
});

test("les codes d'erreur du contrat sont vus, chacun conforme a son propre schema", { skip }, () => {
  assert.ok(!missing, 'CI : aucune capture');
  for (const r of MUST_RULES) {
    const seen = captured.filter((c) => keyOf(c) === r.key && c.body?.error?.details?.rule === r.rule);
    assert.ok(seen.length > 0, `code non vu : ${r.rule} sur ${r.key}`);
    for (const c of seen) {
      if (r.schema && (!r.since || F.components.schemas[r.since])) assert.deepEqual(V.errors(c.body, { $ref: r.schema }), [], `${r.rule} : ${r.schema}`);
      if (r.check) assert.ok(r.check(c.body.error.details), `${r.rule} : details ${JSON.stringify(c.body.error.details)}`);
    }
  }
});

test('BE-A02-17 : un rapport relu du paiement porte replayed: true, un rapport enregistre jamais', { skip }, () => {
  assert.ok(!missing, 'CI : aucune capture');
  const reports = captured.filter((c) => keyOf(c) === 'POST /v1/admin/payment-aggregators/{code}/tests 200');
  assert.ok(reports.some((c) => c.body.replayed === true && c.body.steps?.[0]?.latency_ms === 0), 'aucun rapport relu (replayed) capture');
  // a recorded report has its timing (latency_ms of a real call); a read-back one is the only one flagged
  for (const c of reports.filter((x) => x.body.replayed !== undefined)) assert.equal(c.body.replayed, true);
});

test("GET /v1/plans est capture avec l'en-tete des capacites du client (Q-PAY-33)", { skip }, () => {
  assert.ok(!missing, 'CI : aucune capture');
  const plans = captured.filter((c) => keyOf(c) === 'GET /v1/plans 200' && c.request_headers?.['x-rf-client-capabilities']);
  assert.ok(plans.length > 0, 'aucun GET /v1/plans capture avec X-RF-Client-Capabilities');
  // a method that requires payer fields or a redirection is offered only to a client that declares both (payment-routing: carte)
  assert.ok(plans.some((c) => (c.body.payment_methods ?? []).some((m) => m.redirect === true || (m.payer_fields ?? []).length > 0)), 'aucun moyen a capacite propose');
});
