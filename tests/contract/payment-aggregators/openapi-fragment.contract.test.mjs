// Q-02 : contrat du fragment docs/contracts/paiement-agregateurs.openapi.json (0.4.0) : structure, securite par role,
// DTO stricts, secrets en ecriture seule, argent en entier, codes PAY-* de l'ADR documentes, charges utiles
// valides/invalides contre les schemas du fragment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readJson, makeValidator, loadSchemas, ROOT } from './lib/schema-validator.mjs';
import { existsSync } from 'node:fs';

const F = readJson('docs/contracts/paiement-agregateurs.openapi.json');
const S = loadSchemas();
const V = makeValidator(F, { 'agregateur-descripteur.schema.json': S.descripteur });
const schema = (name) => ({ $ref: `#/components/schemas/${name}` });
const OPS = Object.entries(F.paths).flatMap(([path, item]) =>
  Object.entries(item).filter(([m]) => ['get', 'post', 'put', 'patch', 'delete'].includes(m)).map(([method, op]) => ({ path, method, op })));
const label = ({ method, path }) => `${method.toUpperCase()} ${path}`;

test('structure : OpenAPI 3.1, version 0.4.0, operationId uniques, 30 operations', () => {
  assert.match(F.openapi, /^3\.1\./);
  assert.equal(F.info.version, '0.4.0');
  const ids = OPS.map((o) => o.op.operationId);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every(Boolean));
  assert.equal(OPS.length, 30);
});

test('structure : tous les $ref se resolvent, y compris le fichier du descripteur', () => {
  const refs = new Set();
  JSON.stringify(F, (k, v) => { if (k === '$ref') refs.add(v); return v; });
  for (const ref of refs) {
    if (ref.startsWith('#/')) {
      let n = F;
      for (const p of ref.slice(2).split('/')) n = n?.[p];
      assert.notEqual(n, undefined, ref);
    } else {
      assert.ok(existsSync(`${ROOT}/docs/contracts/${ref}`), `fichier ${ref}`);
    }
  }
});

test('securite : toute operation exige un jeton sauf GET /v1/plans ; 401 et 403 documentes sur les chemins admin', () => {
  for (const o of OPS) {
    if (o.path === '/v1/plans') { assert.equal(o.op.security, undefined); continue; }
    assert.deepEqual(o.op.security, [{ bearer: [] }], label(o));
    assert.ok(o.op.responses['401'], `${label(o)} 401`);
  }
  for (const o of OPS.filter((x) => x.path.startsWith('/v1/admin'))) {
    assert.ok(o.op.responses['403'], `${label(o)} 403`);
    assert.ok(Array.isArray(o.op['x-roles']) && o.op['x-roles'].length > 0, `${label(o)} x-roles`);
  }
});

test('securite par role : les ecritures admin (versions, secrets, tests, routage, suspension) sont reservees a platform_admin', () => {
  const ecritures = OPS.filter((o) => o.path.startsWith('/v1/admin') && o.method !== 'get');
  assert.ok(ecritures.length >= 15);
  // Exceptions : lancer un test de connexion/solde et interroger un paiement (existant) restent ouverts a ops.
  const avecOps = new Set(['PaymentAggregatorTests_run', 'AdminPayments_check']);
  for (const o of ecritures) {
    const attendu = avecOps.has(o.op.operationId) ? ['platform_admin', 'ops'] : ['platform_admin'];
    assert.deepEqual(o.op['x-roles'], attendu, label(o));
  }
});

test('securite : ecriture seule des secrets : SecretSetDto.value writeOnly, PUT sans corps de reponse, aucune vue ne renvoie de valeur', () => {
  assert.equal(F.components.schemas.SecretSetDto.properties.value.writeOnly, true);
  const put = F.paths['/v1/admin/payment-aggregators/{code}/secrets/{name}'].put;
  assert.ok(put.responses['204']);
  assert.equal(put.responses['204'].content, undefined);
  const interdit = /^(value|secret|password|token|api_key|apikey|private_key|kek|dek|plaintext)$/i;
  for (const [name, s] of Object.entries(F.components.schemas)) {
    if (name.endsWith('Dto')) continue;
    JSON.stringify(s, (k, v) => {
      if (k === 'properties' && v && typeof v === 'object') {
        for (const p of Object.keys(v)) assert.ok(!interdit.test(p), `${name}.${p} : une vue ne doit pas porter de valeur de secret`);
      }
      return v;
    });
  }
  // L'indice n'existe que sous forme de 4 derniers caracteres (Q-PAY-08).
  assert.match(F.components.schemas.SecretStatusView.properties.hint.description, /4 derniers caracteres/);
});

test('validation stricte : tout DTO d\'entree objet interdit les proprietes inconnues', () => {
  const sans = [];
  for (const [name, s] of Object.entries(F.components.schemas)) {
    if (name.endsWith('Dto') && s.type === 'object' && s.additionalProperties !== false) sans.push(name);
  }
  // CheckoutDto (existant, reproduit tel quel) et CheckoutPayerFieldsDto (compose par allOf avec lui) : seules exceptions.
  assert.deepEqual(sans.sort(), ['CheckoutDto', 'CheckoutPayerFieldsDto']);
});

test('argent : tout champ *_minor est un entier, aucun nombre a virgule ; la devise accompagne le montant (ISO 4217)', () => {
  let n = 0;
  JSON.stringify(F, (k, v) => {
    if (v && typeof v === 'object' && v.properties) {
      for (const [p, s] of Object.entries(v.properties)) {
        if (p.endsWith('_minor')) {
          n += 1;
          const t = Array.isArray(s.type) ? s.type : [s.type];
          assert.ok(t.every((x) => x === 'integer' || x === 'null'), `${p} doit etre integer`);
          assert.ok(!t.includes('number'), p);
        }
        assert.ok(s.type !== 'number' && !(Array.isArray(s.type) && s.type.includes('number')), `${p} : number interdit (argent)`);
      }
    }
    return v;
  });
  assert.ok(n >= 2);
  assert.equal(F.components.schemas.MoneyDto.properties.currency.pattern, '^[A-Z]{3}$');
  assert.deepEqual(F.components.schemas.MoneyDto.required.sort(), ['amount_minor', 'currency']);
});

test('erreurs : chaque code PAY-* de l\'ADR-017 est documente dans le fragment', () => {
  const texte = JSON.stringify(F);
  const attendus = [
    'PAY-SUSPENDED', 'PAY-LIMIT', 'PAY-ROUTE-COVERAGE', 'PAY-AGG-4YEUX', 'PAY-AGG-ENV-FORBIDDEN', 'PAY-AGG-SECRET-REF',
    'PAY-AGG-LITERAL-SECRET', 'PAY-AGG-TEST-UNAPPROVED', 'PAY-STATUS-TOO-SOON', 'PAY-AGG-HOST',
  ];
  for (const code of attendus) assert.ok(texte.includes(code), code);
});

test('erreurs : quatre yeux (409/422), test payant sur brouillon (422), verifications 429 documentees sur les bonnes operations', () => {
  const op = (id) => OPS.find((o) => o.op.operationId === id).op;
  assert.ok(JSON.stringify(op('PaymentAggregatorVersions_approve')).includes('PAY-AGG-4YEUX'));
  assert.ok(op('PaymentAggregatorVersions_approve').responses['422']);
  assert.ok(JSON.stringify(op('PaymentAggregatorTests_run')).includes('PAY-AGG-TEST-UNAPPROVED'));
  assert.ok(op('PaymentAggregatorTests_run').responses['429'], 'plafond de 5 tests par minute');
  assert.match(JSON.stringify(op('AdminPayments_check').responses['429']), /StatusTooSoonErrorView/);
  assert.ok(op('AdminPayments_check').responses['429']);
  assert.ok(JSON.stringify(op('Billing_checkout')).includes('PAY-SUSPENDED'));
});

// ---- charges utiles : cas positifs et negatifs contre les schemas du fragment ----
const UUID = '3f2b8c1e-6a4d-4e0b-9d7a-1c2e3f4a5b6c';
test('DTO : ManualRefundDto (motif, reference externe, date metier)', () => {
  const ok = { reason: 'Double paiement', external_ref: 'NK-REF-001', refunded_on: '2026-12-04' };
  assert.deepEqual(V.errors(ok, schema('ManualRefundDto')), []);
  for (const bad of [{ ...ok, reason: 'x' }, { ...ok, extra: 1 }, { reason: 'abc' }, { ...ok, external_ref: 'ab' }]) {
    assert.ok(V.errors(bad, schema('ManualRefundDto')).length > 0, JSON.stringify(bad));
  }
});
test('DTO : SecretSetDto exige version et value non vide, rien d\'autre', () => {
  assert.deepEqual(V.errors({ version: 1, value: 'x'.repeat(32) }, schema('SecretSetDto')), []);
  for (const bad of [{ version: 1 }, { value: 'abc' }, { version: 0, value: 'abc' }, { version: 1, value: '' }, { version: 1, value: 'a', note: 'b' }]) {
    assert.ok(V.errors(bad, schema('SecretSetDto')).length > 0, JSON.stringify(bad));
  }
});
test('DTO : Route et PaymentRoutingDto (priorite 1-9, pays ISO, motif obligatoire)', () => {
  const route = { country: 'CM', method: 'mtn_momo', aggregator: 'nokash', priority: 1 };
  assert.deepEqual(V.errors(route, schema('Route')), []);
  assert.deepEqual(V.errors({ ...route, country: null }, schema('Route')), []);
  for (const bad of [{ ...route, priority: 0 }, { ...route, priority: 10 }, { ...route, country: 'cm' }, { ...route, method: 'MTN' }, { ...route, weight: 101 }, { ...route, failover: true }]) {
    assert.ok(V.errors(bad, schema('Route')).length > 0, JSON.stringify(bad));
  }
  const dto = { expected_generation: 3, routes: [route], reason: 'Bascule vers NOKASH' };
  assert.deepEqual(V.errors(dto, schema('PaymentRoutingDto')), []);
  assert.ok(V.errors({ expected_generation: 3, routes: [route] }, schema('PaymentRoutingDto')).length > 0, 'motif obligatoire');
});
test('DTO : MoneyDto refuse flottant, zero, devise en minuscules ; AggregatorTestDto refuse un telephone sans +', () => {
  assert.deepEqual(V.errors({ amount_minor: 200, currency: 'XAF' }, schema('MoneyDto')), []);
  for (const bad of [{ amount_minor: 200.5, currency: 'XAF' }, { amount_minor: 0, currency: 'XAF' }, { amount_minor: 200, currency: 'xaf' }, { amount_minor: '200', currency: 'XAF' }]) {
    assert.ok(V.errors(bad, schema('MoneyDto')).length > 0, JSON.stringify(bad));
  }
  const t = { id: UUID, kind: 'paiement_plafonne', version: 2, country: 'CM', method: 'mtn_momo', phone: '+237690000000', amount: { amount_minor: 200, currency: 'XAF' } };
  assert.deepEqual(V.errors(t, schema('AggregatorTestDto')), []);
  assert.ok(V.errors({ ...t, phone: '237690000000' }, schema('AggregatorTestDto')).length > 0);
  assert.ok(V.errors({ ...t, kind: 'reel' }, schema('AggregatorTestDto')).length > 0);
});
test('DTO : version d\'agregateur dont le descripteur viole le schema (secret en clair) refusee a la forme', () => {
  const d = structuredClone(S.nokash.descriptor);
  assert.deepEqual(V.errors({ id: UUID, descriptor: d, mode: 'integration' }, schema('AggregatorVersionCreateDto')), []);
  d.inbound_auth.secret = '0123456789abcdef0123456789abcdef';
  assert.ok(V.errors({ id: UUID, descriptor: d }, schema('AggregatorVersionCreateDto')).length > 0);
  assert.ok(V.errors({ id: UUID, mode: 'sandbox' }, schema('AggregatorVersionCreateDto')).length > 0);
});
test('erreurs : PAY-SUSPENDED, PAY-LIMIT et PAY-STATUS-TOO-SOON respectent leurs vues', () => {
  const susp = { error: { code: 'BUSINESS_RULE', message: 'Indisponible', details: { rule: 'PAY-SUSPENDED', method: 'mtn_momo' } } };
  assert.deepEqual(V.errors(susp, schema('PaySuspendedErrorView')), []);
  assert.ok(V.errors({ error: { ...susp.error, details: { rule: 'PAY-LIMIT' } } }, schema('PaySuspendedErrorView')).length > 0);
  assert.ok(V.errors({ error: { ...susp.error, code: 'SERVER_ERROR' } }, schema('PaySuspendedErrorView')).length > 0);
  const lim = { error: { code: 'BUSINESS_RULE', message: 'Plafond', details: { rule: 'PAY-LIMIT', method: 'mtn_momo', max: { amount_minor: 1000, currency: 'XAF' }, daily_remaining: null } } };
  assert.deepEqual(V.errors(lim, schema('PayLimitErrorView')), []);
  lim.error.details.max = { amount_minor: 10.5, currency: 'XAF' };
  assert.ok(V.errors(lim, schema('PayLimitErrorView')).length > 0, 'montant flottant refuse');
  const tropTot = { error: { code: 'RATE_LIMITED', message: 'Trop tot', details: { rule: 'PAY-STATUS-TOO-SOON', retry_after_s: 12 } } };
  assert.deepEqual(V.errors(tropTot, schema('StatusTooSoonErrorView')), []);
  assert.ok(V.errors({ error: { ...tropTot.error, details: { rule: 'PAY-STATUS-TOO-SOON', retry_after_s: 0 } } }, schema('StatusTooSoonErrorView')).length > 0);
});
