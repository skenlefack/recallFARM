// Q-02 : contrat du fragment docs/contracts/paiement-agregateurs.openapi.json (0.6.5) : structure, securite par role,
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

test('structure : OpenAPI 3.1, version 0.6.5, operationId uniques, 34 operations', () => {
  assert.match(F.openapi, /^3\.1\./);
  assert.equal(F.info.version, '0.6.5');
  const ids = OPS.map((o) => o.op.operationId);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every(Boolean));
  assert.equal(OPS.length, 34);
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
  const avecOps = new Set(['PaymentAggregatorTests_run', 'AdminPayments_check', 'AdminNotifications_read']);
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

// ---- 0.6.0 (A-02, revue R-01) : routage du fichier visible, avertissements structures, codes alignes sur le serveur ----
const op = (id) => OPS.find((o) => o.op.operationId === id).op;
const enumOf = (name, prop) => F.components.schemas[name].properties[prop].enum;
const routingView = {
  source: 'fichier', generation: 0, routes: [],
  file_routing: [{ country: null, method: 'mtn_momo', connector: 'nokash', shadowed: false }],
  countries: [{ country: 'CM', pack_version: '1.4.0', methods: [{ code: 'mtn_momo', label: 'MTN MoMo' }, { code: 'carte', label: 'Carte bancaire' }] }],
  settings: {}, halted: null,
  warnings: [{ code: 'moyen_non_couvert', country: 'CM', method: 'carte', aggregator: null, message: 'carte : aucune route' }],
};

test('0.6.0 : x-changelog decrit la version incompatible', () => {
  const c = F['x-changelog'].find((e) => e.version === '0.6.0');
  assert.ok(c && c.breaking === true && c.changes.length >= 8);
});

test('M2 : PaymentRoutingView expose file_routing, countries et warnings structures (requis)', () => {
  assert.deepEqual(V.errors(routingView, schema('PaymentRoutingView')), []);
  for (const k of ['file_routing', 'countries', 'warnings']) {
    const sans = { ...routingView };
    delete sans[k];
    assert.ok(V.errors(sans, schema('PaymentRoutingView')).length > 0, `${k} requis`);
  }
  assert.ok(V.errors({ ...routingView, warnings: ['texte libre'] }, schema('PaymentRoutingView')).length > 0, 'plus de chaines libres');
  assert.ok(V.errors({ ...routingView, file_routing: [{ country: null, method: 'mtn_momo', connector: 'nokash' }] }, schema('PaymentRoutingView')).length > 0, 'shadowed requis');
  assert.deepEqual([...enumOf('RoutingWarningView', 'code')].sort(), ['agregateur_inutilisable', 'aucune_route', 'moyen_non_couvert', 'route_fichier_masquee']);
  assert.ok(V.errors({ code: 'autre', country: null, method: null, aggregator: null, message: 'x' }, schema('RoutingWarningView')).length > 0);
});

test('PAY-ROUTE-COVERAGE : details.uncovered = cles PAYS:moyen, jamais *, meme forme que accept_uncovered', () => {
  const e = { error: { code: 'BUSINESS_RULE', message: 'x', details: { rule: 'PAY-ROUTE-COVERAGE', uncovered: ['CM:mtn_momo'] } } };
  assert.deepEqual(V.errors(e, schema('RouteCoverageErrorView')), []);
  for (const bad of [['*:mtn_momo'], [], ['cm:mtn_momo'], ['CM']]) {
    assert.ok(V.errors({ error: { ...e.error, details: { rule: 'PAY-ROUTE-COVERAGE', uncovered: bad } } }, schema('RouteCoverageErrorView')).length > 0, JSON.stringify(bad));
  }
  const dto = { expected_generation: 0, routes: [{ country: null, method: 'mtn_momo', aggregator: 'nokash', priority: 1 }], reason: 'Premiere table', accept_uncovered: ['CM:orange_money'] };
  assert.deepEqual(V.errors(dto, schema('PaymentRoutingDto')), []);
  assert.ok(V.errors({ ...dto, accept_uncovered: ['*:orange_money'] }, schema('PaymentRoutingDto')).length > 0);
  assert.ok(V.errors({ ...dto, accept_uncovered: ['CM:orange_money', 'CM:orange_money'] }, schema('PaymentRoutingDto')).length > 0);
  assert.match(op('PaymentRouting_replace').summary, /shadowed = false/);
  assert.match(JSON.stringify(op('PaymentRouting_replace').responses['422']), /RouteCoverageErrorView/);
  assert.match(JSON.stringify(op('PaymentRouting_replace').responses['409']), /RouteStaleErrorView/);
});

test('Q-WEB-PAY-03 : priorite 1 = la plus haute', () => {
  assert.match(F.components.schemas.Route.properties.priority.description, /^1 = priorite la plus haute/);
});

test('liste : lignes fichier en lecture seule, shadowed_by_admin retire, masks_file_connector ajoute', () => {
  const sv = F.components.schemas.AggregatorSummaryView;
  assert.equal(sv.properties.shadowed_by_admin, undefined);
  assert.equal(sv.properties.masks_file_connector.type, 'boolean');
  assert.deepEqual(sv.properties.source.enum, ['admin', 'fichier']);
  assert.ok(sv.properties.unavailable.properties.reason.enum.includes('descripteur_invalide'));
  const ligneFichier = { code: 'nokash', label: 'NOKASH', source: 'fichier', state: 'actif', mode: null, active_version: null, methods: ['mtn_momo'], routed_for: ['*:mtn_momo'], is_default: true, health: { breaker: 'ferme' }, unavailable: null };
  assert.deepEqual(V.errors(ligneFichier, schema('AggregatorSummaryView')), []);
});

test('creation : un seul nom de regle PAY-AGG-CODE (base ou fichier), PAY-AGG-CODE-TAKEN retire', () => {
  assert.ok(!JSON.stringify(F.paths).includes('PAY-AGG-CODE-TAKEN'));
  const e = { error: { code: 'CONFLICT', message: 'x', details: { rule: 'PAY-AGG-CODE', reason: 'fichier' } } };
  assert.deepEqual(V.errors(e, schema('AggregatorCodeTakenErrorView')), []);
  assert.ok(V.errors({ error: { ...e.error, details: { rule: 'PAY-AGG-CODE-TAKEN', reason: 'base' } } }, schema('AggregatorCodeTakenErrorView')).length > 0);
  const c = { id: UUID, code: 'nokash', label: 'NOKASH', source: 'modele', template_code: 'nokash', mask_file_connector: true };
  assert.deepEqual(V.errors(c, schema('AggregatorCreateDto')), []);
});

test('remboursement manuel : PAY-REFUND-REF-USED (details.field = external_ref) separe de PAY-REFUND-MANUAL-CONFLICT', () => {
  const r409 = JSON.stringify(op('AdminPayments_manualRefund').responses['409']);
  assert.match(r409, /PAY-REFUND-MANUAL-CONFLICT/);
  assert.match(r409, /PAY-REFUND-REF-USED/);
  const e = { error: { code: 'CONFLICT', message: 'x', details: { rule: 'PAY-REFUND-REF-USED', field: 'external_ref' } } };
  assert.deepEqual(V.errors(e, schema('RefundRefUsedErrorView')), []);
  assert.ok(V.errors({ error: { ...e.error, details: { rule: 'PAY-REFUND-REF-USED', field: 'reason' } } }, schema('RefundRefUsedErrorView')).length > 0);
});

test('journal : vocabulaire du serveur, routage dans son propre journal, rien d emis hors liste', () => {
  const agg = enumOf('AggregatorJournalEntryView', 'action');
  for (const a of ['route_modifiee', 'arret_global', 'fin_arret_global', 'routage_remplace', 'reprise_globale', 'disjoncteur_ouvert', 'disjoncteur_ferme', 'rechargement_echoue']) assert.ok(!agg.includes(a), a);
  assert.ok(agg.includes('test') && agg.includes('renvoi'));
  assert.deepEqual(enumOf('RoutingJournalEntryView', 'action'), ['routage_remplace', 'arret_global', 'reprise_globale']);
  const j = op('PaymentRouting_journal');
  assert.deepEqual(j['x-roles'], ['platform_admin', 'ops']);
  assert.ok(j.responses['200'] && j.responses['401'] && j.responses['403']);
});

test('tests d agregateur : roles par type, 5/min, codes d erreur ; paiement_plafonne exige pays, moyen, montant', () => {
  const run = op('PaymentAggregatorTests_run');
  assert.deepEqual(run['x-roles-by-kind'], { connexion: ['platform_admin', 'ops'], solde: ['platform_admin', 'ops'], paiement_plafonne: ['platform_admin'] });
  assert.deepEqual(run['x-rate-limit'], { limit: 5, window_s: 60, key: 'administrateur', rule: 'PAY-AGG-TEST-RATE' });
  for (const c of ['403', '404', '422', '429']) assert.ok(run.responses[c], c);
  assert.ok(run.responses['429'].headers['Retry-After']);
  for (const r of ['PAY-AGG-TEST-KIND', 'PAY-AGG-TEST-UNAPPROVED', 'PAY-AGG-ENV-FORBIDDEN', 'PAY-AGG-KEYRING', 'PAY-SUSPENDED', 'PAY-LIMIT']) assert.match(run.responses['422'].description, new RegExp(r));
  assert.ok(V.errors({ id: UUID, kind: 'paiement_plafonne', version: 2 }, schema('AggregatorTestDto')).length > 0);
  assert.deepEqual(V.errors({ id: UUID, kind: 'connexion', version: 1 }, schema('AggregatorTestDto')), []);
});

test('ecarts du code integres : no-store sur les secrets, PAY-AGG-INTEGRITY et VALIDATOR-INCOMPLETE, evenement recu', () => {
  const secrets = F.paths['/v1/admin/payment-aggregators/{code}/secrets'].get;
  assert.equal(secrets.responses['200'].headers['Cache-Control'].schema.const, 'no-store');
  assert.equal(F.paths['/v1/admin/payment-secrets/keyring'].get.responses['200'].headers['Cache-Control'].schema.const, 'no-store');
  assert.match(JSON.stringify(F.paths['/v1/admin/payment-aggregators/{code}/versions/{version}/activate']), /PAY-AGG-INTEGRITY/);
  assert.match(JSON.stringify(F.paths['/v1/admin/payment-aggregators/{code}/versions/{version}/submit']), /PAY-AGG-VALIDATOR-INCOMPLETE/);
  assert.deepEqual(V.errors({ received: { amount_minor: 100, currency: 'XAF' } }, schema('PaymentEventView')), []);
  assert.ok(V.errors({ received: { amount_minor: 1.5, currency: 'XAF' } }, schema('PaymentEventView')).length > 0);
});

// ---- 0.6.1 (decisions PO du 2026-12-05 : Q-PAY-28, Q-PAY-29, Q-PAY-33) ----
test('0.6.1 : x-changelog dit que 0.6.0 n a ete implemente par personne', () => {
  const c = F['x-changelog'].find((e) => e.version === '0.6.1');
  assert.ok(c && c.changes.length >= 3);
  assert.match(c.compatibility, /0\.6\.0/);
});

test('Q-PAY-28 : notifications des autres administrateurs (liste, non lues, lecture), portee = soi-meme', () => {
  const list = op('AdminNotifications_list');
  const read = op('AdminNotifications_read');
  assert.deepEqual(list['x-roles'], ['platform_admin', 'ops']);
  assert.deepEqual(read['x-roles'], ['platform_admin', 'ops']);
  assert.match(list.summary, /destinataire/);
  const view = { id: UUID, action: 'arret_global', entity: 'payment_routing', aggregator: null, version: null, actor_id: UUID, actor_name: 'Awa', reason: 'Incident', created_at: '2026-12-05T08:00:00Z', read_at: null };
  assert.deepEqual(V.errors(view, schema('AdminNotificationView')), []);
  assert.deepEqual([...enumOf('AdminNotificationView', 'action')].sort(), ['activation', 'arret_global', 'reprise', 'reprise_globale', 'routage_remplace', 'suspension']);
  assert.ok(V.errors({ ...view, action: 'creation' }, schema('AdminNotificationView')).length > 0, 'creation ne notifie pas');
  assert.deepEqual(V.errors({ ids: [UUID] }, schema('AdminNotificationsReadDto')), []);
  assert.deepEqual(V.errors({ all: true }, schema('AdminNotificationsReadDto')), []);
  for (const bad of [{}, { ids: [] }, { all: false }, { ids: [UUID], all: true }, { ids: ['x'] }]) {
    assert.ok(V.errors(bad, schema('AdminNotificationsReadDto')).length > 0, JSON.stringify(bad));
  }
  assert.equal(list.responses['200'].headers['Cache-Control'].schema.const, 'no-store');
  assert.match(JSON.stringify(F['x-notifications']), /rf_payment_admin_changes_total/);
  assert.equal(F['x-notifications'].retention_days, 90);
});

test('Q-PAY-29 : remboursement manuel ET automatique retirent les droits ; garder l abonnement exige un motif', () => {
  const ok = { reason: 'Double paiement', external_ref: 'NK-REF-001', refunded_on: '2026-12-05' };
  assert.deepEqual(V.errors({ ...ok, keep_subscription: true, keep_reason: 'Geste commercial' }, schema('ManualRefundDto')), []);
  assert.ok(V.errors({ ...ok, keep_subscription: true }, schema('ManualRefundDto')).length > 0, 'motif obligatoire');
  assert.ok(V.errors({ ...ok, keep_reason: 'sans objet' }, schema('ManualRefundDto')).length > 0, 'motif sans keep_subscription');
  assert.deepEqual(V.errors({ reason: 'Double paiement', keep_subscription: true, keep_reason: 'Geste commercial' }, schema('RefundDto')), []);
  assert.ok(V.errors({ reason: 'Double paiement', keep_subscription: true }, schema('RefundDto')).length > 0);
  const refund = op('AdminPayments_refund');
  assert.deepEqual(refund['x-roles'], ['platform_admin']);
  const eff = { kind: 'retour_gratuit', rights_until: null, subscription_id: UUID, expires_before: '2027-01-05T00:00:00Z', expires_after: '2026-12-05T00:00:00Z', plan_after: 'decouverte', reason: null };
  assert.deepEqual(V.errors(eff, schema('SubscriptionEffectView')), []);
  assert.deepEqual([...enumOf('SubscriptionEffectView', 'kind')].sort(), ['a_verifier', 'droits_gardes', 'droits_retires_jusqu_au', 'retour_gratuit', 'sans_objet']);
  assert.match(F.components.schemas.SubscriptionEffectView.description, /RG-ABO-01/);
});

test('Q-PAY-33 : capacites du client par en-tete sur /plans et le checkout ; carte refusee sans capacite', () => {
  const param = (o) => (o.parameters ?? []).find((p) => p.name === 'X-RF-Client-Capabilities');
  for (const id of ['Billing_plans', 'Billing_checkout']) {
    const p = param(op(id));
    assert.ok(p && p.in === 'header' && p.required !== true, id);
    assert.match(p.description, /payer_fields.*redirect/); // jetons inconnus ignores (clients futurs) : le motif reste generique
    assert.ok(new RegExp(p.schema.pattern).test('payer_fields, redirect') && !new RegExp(p.schema.pattern).test('payer_fields;rm'));
  }
  assert.match(JSON.stringify(op('Billing_checkout').responses['422']), /PAY-CLIENT-CAPABILITY/);
  assert.equal(op('Billing_plans').responses['200'].headers.Vary.schema.const, 'X-RF-Client-Capabilities');
  assert.ok(!enumOf('RoutingWarningView', 'code').includes('saisie_payeur_non_supportee'), 'remplace par le filtrage par capacite');
});

// ---- 0.6.2 (questions du web Q-WEB-PAY-07, 08, 09) ----
test('0.6.2 : source aucune = aucune_route seul ; ordre des 409 du remboursement manuel ; effet explicite', () => {
  assert.match(F.components.schemas.RoutingWarningView.properties.code.description, /source = aucune : aucune_route SEUL/);
  assert.match(op('AdminPayments_manualRefund').summary, /PAY-REFUND-MANUAL-CONFLICT.*avant.*PAY-REFUND-STATUS.*avant.*PAY-REFUND-REF-USED/);
  const base = { subscription_id: UUID, expires_before: '2027-02-05T00:00:00Z', plan_after: 'pro', reason: null };
  assert.deepEqual(V.errors({ ...base, kind: 'droits_retires_jusqu_au', expires_after: '2027-01-05T00:00:00Z', rights_until: '2027-01-05T00:00:00Z' }, schema('SubscriptionEffectView')), []);
  assert.ok(V.errors({ ...base, kind: 'droits_retires_jusqu_au', expires_after: '2027-01-05T00:00:00Z', rights_until: null }, schema('SubscriptionEffectView')).length > 0, 'date exigee');
  assert.ok(V.errors({ ...base, kind: 'retour_gratuit', expires_after: '2026-12-05T00:00:00Z', rights_until: '2026-12-05T00:00:00Z' }, schema('SubscriptionEffectView')).length > 0, 'pas de date au retour gratuit');
  assert.ok(V.errors({ ...base, kind: 'droits_retires', expires_after: null, rights_until: null }, schema('SubscriptionEffectView')).length > 0, 'ancien code refuse');
  assert.ok(F['x-changelog'].find((e) => e.version === '0.6.2'));
});

// ---- 0.6.3 (revue web, MAJEUR : une relance ne perd pas le geste commercial) ----
test('0.6.3 : une relance garde le choix keep_subscription de la premiere demande ; 409 PAY-REFUND-KEEP-CHANGED ; choix expose', () => {
  for (const dto of ['RefundDto', 'ManualRefundDto']) {
    const k = F.components.schemas[dto].properties.keep_subscription;
    assert.equal(k.default, undefined, `${dto} : pas de defaut (absent = choix enregistre)`);
    assert.match(k.description, /premiere demande/i);
  }
  assert.deepEqual(V.errors({ reason: 'Relance apres delai' }, schema('RefundDto')), [], 'relance avec reason seul');
  for (const id of ['AdminPayments_refund', 'AdminPayments_manualRefund']) {
    assert.match(JSON.stringify(op(id).responses['409']), /PAY-REFUND-KEEP-CHANGED/, id);
  }
  const e = { error: { code: 'CONFLICT', message: 'x', details: { rule: 'PAY-REFUND-KEEP-CHANGED', recorded: { keep_subscription: true, keep_reason: 'Geste' } } } };
  assert.deepEqual(V.errors(e, schema('RefundKeepChangedErrorView')), []);
  assert.ok(V.errors({ error: { ...e.error, details: { rule: 'PAY-REFUND-KEEP-CHANGED' } } }, schema('RefundKeepChangedErrorView')).length > 0, 'choix enregistre rendu');
  const choice = { refund: { keep_subscription: true, keep_reason: 'Geste commercial' } };
  assert.deepEqual(V.errors(choice, schema('AdminPaymentView')), []);
  assert.deepEqual(V.errors(choice, schema('PaymentRefundView')), []);
  assert.ok(V.errors({ refund: { keep_subscription: 'oui', keep_reason: null } }, schema('AdminPaymentView')).length > 0);
  assert.ok(F['x-changelog'].find((x) => x.version === '0.6.3'));
});

// ---- 0.6.4 (BE-16, m-6 : essai paye du meme id en vol) ----
test('0.6.4 : paiement_plafonne en cours avec le meme id : 409 PAY-AGG-TEST-IN-PROGRESS (details.payment_id), place dans l ordre des controles', () => {
  const r409 = op('PaymentAggregatorTests_run').responses['409'];
  const d = r409.description;
  assert.match(d, /PAY-AGG-ID/);
  assert.match(d, /PAY-AGG-TEST-IN-PROGRESS/);
  assert.match(d, /PAY-IDEMPOTENCY/);
  assert.match(d, /AVANT tout appel/, 'le paiement est la reservation, engagee avant l appel');
  assert.match(d, /Limite connue :/, 'risque restant documente (0.6.5 : sondeur de statut)');
  // Ordre : rapport enregistre / PAY-AGG-ID < 429 < 404 < 422 du mode < 409 sur paiement existant < PAY-SUSPENDED < insertion simultanee < plafond journalier.
  const ordre = d.slice(d.indexOf('Ordre :'));
  const at = (s) => { const i = ordre.indexOf(s); assert.ok(i >= 0, s); return i; };
  const seq = ['409 PAY-AGG-ID', '429', '404', 'plafond du mode', 'sur un paiement existant', 'PAY-SUSPENDED', 'insertion simultanee', 'plafond journalier'].map(at);
  assert.deepEqual([...seq].sort((a, b) => a - b), seq, 'ordre des controles');
  assert.deepEqual(r409.content['application/json'].schema.anyOf.map((s) => s.$ref),
    ['#/components/schemas/AggregatorTestInProgressErrorView', '#/components/schemas/ErrorView']);
  const pid = '3f2c8a1e-5b7d-4c9e-8a10-2b3c4d5e6f70';
  const e = { error: { code: 'CONFLICT', message: 'Ce paiement de test est en cours. Relancez dans quelques secondes pour lire son résultat.', details: { rule: 'PAY-AGG-TEST-IN-PROGRESS', payment_id: pid } } };
  assert.deepEqual(V.errors(e, schema('AggregatorTestInProgressErrorView')), []);
  assert.deepEqual(V.errors(e, schema('ErrorView')), [], 'compatible ErrorView');
  assert.ok(V.errors({ error: { ...e.error, details: { rule: 'PAY-AGG-TEST-IN-PROGRESS' } } }, schema('AggregatorTestInProgressErrorView')).length > 0, 'payment_id requis');
  assert.ok(V.errors({ error: { ...e.error, details: { rule: 'PAY-AGG-TEST-IN-PROGRESS', payment_id: 'abc' } } }, schema('AggregatorTestInProgressErrorView')).length > 0, 'payment_id UUID v4');
  assert.ok(V.errors({ error: { ...e.error, details: { rule: 'PAY-AGG-ID', payment_id: pid } } }, schema('AggregatorTestInProgressErrorView')).length > 0, 'regle fixe');
  assert.ok(V.errors({ error: { ...e.error, code: 'BUSINESS_RULE' } }, schema('AggregatorTestInProgressErrorView')).length > 0, 'code CONFLICT');
  const c = F['x-changelog'].find((x) => x.version === '0.6.4');
  assert.ok(c);
  assert.equal(c.breaking, false);
  assert.match(c.changes.join(' '), /initie/);
});

// ---- 0.6.5 (revue de f0b8c7f : a7cb52c, f7aa24f, ac14773) ----
test('0.6.5 : 409 PAY-AGG-TEST-IN-PROGRESS tant que le rapport n est pas enregistre ; perdant de la course : rapport stocke ou 409 ; rapport relu passe TEST_REPORT_GRACE_MS', () => {
  const run = op('PaymentAggregatorTests_run');
  const d = run.responses['409'].description;
  assert.match(d, /tant que le RAPPORT de cet id n'est pas enregistre/);
  assert.match(d, /deja sorti de initie mais rapport pas encore ecrit/, 'fenetre entre l issue et le rapport');
  assert.match(d, /recoit le rapport enregistre \(200\) si le gagnant l'a deja ecrit, 409 PAY-AGG-TEST-IN-PROGRESS sinon/);
  assert.match(d, /sondeur de statut/, 'limite connue : sortie de initie par le sondeur, puis rapport relu');
  const ordre = d.slice(d.indexOf('Ordre :'));
  assert.ok(ordre.indexOf('PAY-IDEMPOTENCY') < ordre.indexOf('rapport relu (200)'), 'PAY-IDEMPOTENCY avant le rapport relu');
  const ok = run.responses['200'].description;
  for (const s of [/TEST_REPORT_GRACE_MS \(5 min\)/, /sorti de initie/, /raw\.outcome et raw\.error_code/, /latency_ms 0/, /jamais enregistre/, /replayed true/]) assert.match(ok, s);
  const view = F.components.schemas.AggregatorTestView;
  assert.equal(view.properties.replayed.const, true);
  assert.ok(!view.required.includes('replayed'), 'replayed optionnel : absent sur un rapport enregistre');
  const relu = { id: '3f2c8a1e-5b7d-4c9e-8a10-2b3c4d5e6f70', kind: 'paiement_plafonne', version: 1, sha256: 'f'.repeat(64), passed: false, ran_at: '2026-12-04T08:00:00Z', ran_by: '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d', payment_id: '3f2c8a1e-5b7d-4c9e-8a10-2b3c4d5e6f70', replayed: true, steps: [{ name: 'initiate', ok: false, outcome: 'inconnu', latency_ms: 0, rule_index: null, error: 'delai' }] };
  assert.deepEqual(V.errors(relu, schema('AggregatorTestView')), [], 'rapport relu valide');
  const { replayed, ...enregistre } = relu;
  assert.deepEqual(V.errors(enregistre, schema('AggregatorTestView')), [], 'rapport enregistre sans replayed');
  assert.ok(V.errors({ ...relu, replayed: false }, schema('AggregatorTestView')).length > 0, 'replayed vaut true ou est absent');
  assert.equal(replayed, true);
});

test('0.6.5 : le schema du 409 de la route des tests est un anyOf et valide un exemple PAY-AGG-TEST-IN-PROGRESS (conforme aux deux alternatives)', () => {
  const s = op('PaymentAggregatorTests_run').responses['409'].content['application/json'].schema;
  assert.equal(s.oneOf, undefined, 'oneOf rejetterait un corps conforme aux deux alternatives');
  const exemple = { error: { code: 'CONFLICT', message: 'Ce paiement de test est en cours. Relancez dans quelques secondes pour lire son résultat.', details: { rule: 'PAY-AGG-TEST-IN-PROGRESS', payment_id: '3f2c8a1e-5b7d-4c9e-8a10-2b3c4d5e6f70' } } };
  assert.deepEqual(V.errors(exemple, s), [], '409 PAY-AGG-TEST-IN-PROGRESS');
  assert.deepEqual(V.errors({ error: { code: 'CONFLICT', message: 'x', details: { rule: 'PAY-AGG-ID' } } }, s), [], '409 PAY-AGG-ID (ErrorView)');
  assert.ok(V.errors({ error: { code: 'CONFLICT' } }, s).length > 0, 'message requis');
  const c = F['x-changelog'][0];
  assert.equal(c.version, '0.6.5');
  assert.equal(c.breaking, false);
  assert.match(c.changes.join(' '), /anyOf/);
});
