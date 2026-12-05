// ADR-018 / D-11 : contrat du fragment docs/contracts/inscription-essai.openapi.json (0.1.0) et du schema de l'objet de
// pack `trial` (docs/contracts/schemas/pack-objet-essai.schema.json). Structure, routes publiques limitees, DTO stricts,
// absence d'oracle d'existence de compte, statuts essai / lecture_seule alignes sur les vecteurs communs, erreur de
// lecture seule commune, politique d'ecriture coherente avec apps/api/openapi.json, page publique sans prix en dur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readJson, makeValidator, unknownKeywords, ROOT } from '../payment-aggregators/lib/schema-validator.mjs';

const F = readJson('docs/contracts/inscription-essai.openapi.json');
const API = readJson('apps/api/openapi.json');
const PACK = readJson('docs/contracts/schemas/pack-objet-essai.schema.json');
const VEC = readJson('packages/params/vectors/entitlements.json');
const GLOBAL = readJson('packages/params/packs/global.core.json');
const V = makeValidator(F, { 'pack-objet-essai.schema.json': PACK });
const VP = makeValidator(PACK);
const S = F.components.schemas;
const schema = (name) => ({ $ref: `#/components/schemas/${name}` });
const OPS = Object.entries(F.paths).flatMap(([path, item]) =>
  Object.entries(item).filter(([m]) => ['get', 'post', 'put', 'patch', 'delete'].includes(m)).map(([method, op]) => ({ path, method, op })));
const label = ({ method, path }) => `${method.toUpperCase()} ${path}`;
const UUID = '6f1c2a4e-8b3d-4c5e-9f70-1a2b3c4d5e6f';

const signup = (over = {}) => ({
  id: UUID,
  phone: '+237690000001',
  email: 'awa.eleveuse@example.org',
  full_name: 'Awa N.',
  locale: 'fr',
  consents: { cgu_confidentialite: { granted: true, text_version: '2026-11' }, messages_sms: { granted: true, text_version: '2026-11' } },
  ...over,
});

test('structure : OpenAPI 3.1, version 0.1.0, operationId uniques, 4 operations', () => {
  assert.match(F.openapi, /^3\.1\./);
  assert.equal(F.info.version, '0.1.0');
  const ids = OPS.map((o) => o.op.operationId);
  assert.ok(ids.every(Boolean));
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids.sort(), ['Billing_current', 'Signup_request', 'Signup_resend', 'Signup_verify']);
});

test('structure : tous les $ref se resolvent, y compris le schema de l objet de pack', () => {
  const refs = new Set();
  JSON.stringify(F, (k, v) => { if (k === '$ref') refs.add(v); return v; });
  for (const ref of refs) {
    if (ref.startsWith('#/')) {
      let n = F;
      for (const p of ref.slice(2).split('/')) n = n?.[p];
      assert.notEqual(n, undefined, ref);
    } else {
      assert.ok(existsSync(`${ROOT}/docs/contracts/${ref.split('#')[0]}`), `fichier ${ref}`);
    }
  }
});

test('structure : le validateur de test connait tous les mots-cles des schemas (rien d ignore en silence)', () => {
  for (const [name, s] of Object.entries(S)) assert.deepEqual(unknownKeywords(s), [], name);
  assert.deepEqual(unknownKeywords(PACK), []);
});

test('coherence avec apps/api/openapi.json : chemins nouveaux absents, chemin modifie present avec le meme operationId', () => {
  for (const o of OPS) {
    const existing = API.paths[o.path]?.[o.method];
    if (o.op['x-existing']) {
      assert.ok(existing, `${label(o)} doit exister dans apps/api/openapi.json`);
      assert.equal(existing.operationId, o.op.operationId, label(o));
    } else {
      assert.equal(existing, undefined, `${label(o)} est nouveau : absent de apps/api/openapi.json`);
    }
  }
});

test('coherence avec apps/api/openapi.json : codes d erreur identiques (aucun code nouveau, regles dans details.rule)', () => {
  assert.deepEqual(S.ErrorView.properties.error.properties.code.enum, API.components.schemas.ErrorDetailView.properties.code.enum);
});

test('securite : seules les trois routes d inscription sont publiques ; 429 documente sur chacune avec ses limites', () => {
  for (const o of OPS) {
    if (o.path.startsWith('/v1/auth/signup')) {
      assert.deepEqual(o.op.security, [], `${label(o)} publique`);
      assert.ok(o.op.responses['429'], `${label(o)} 429`);
      assert.ok(o.op['x-rate-limits'] && Object.keys(o.op['x-rate-limits']).length >= 2, `${label(o)} x-rate-limits`);
    } else {
      assert.deepEqual(o.op.security, [{ bearer: [] }], label(o));
      assert.ok(o.op.responses['401'], `${label(o)} 401`);
    }
  }
  const lim = F.paths['/v1/auth/signup'].post['x-rate-limits'];
  for (const k of ['per_phone', 'per_email', 'per_ip', 'sms_daily_budget']) assert.ok(lim[k], k);
});

test('validation stricte : tout DTO d entree interdit les proprietes inconnues', () => {
  const dtos = Object.entries(S).filter(([n]) => n.endsWith('Dto'));
  assert.ok(dtos.length >= 4);
  for (const [name, s] of dtos) if (s.type === 'object') assert.equal(s.additionalProperties, false, name);
});

test('inscription : charge valide acceptee ; e-mail, telephone E.164, CGU acceptees et id UUID obligatoires', () => {
  const D = schema('SignupDto');
  assert.deepEqual(V.errors(signup(), D), []);
  const { email, ...sansEmail } = signup();
  assert.equal(V.valid(sansEmail, D), false, 'e-mail obligatoire (D-11)');
  assert.equal(V.valid(signup({ phone: '690000001' }), D), false, 'E.164');
  assert.equal(V.valid(signup({ email: 'pas-une-adresse' }), D), false, 'e-mail');
  assert.equal(V.valid(signup({ id: 'abc' }), D), false, 'UUID');
  assert.equal(V.valid(signup({ consents: { cgu_confidentialite: { granted: false, text_version: '2026-11' } } }), D), false, 'CGU refusees');
  assert.equal(V.valid(signup({ consents: { messages_sms: { granted: true, text_version: '2026-11' } } }), D), false, 'CGU absentes');
  assert.equal(V.valid(signup({ plan: 'pro' }), D), false, 'propriete inconnue');
  assert.equal(V.valid(signup({ consents: { cgu_confidentialite: { granted: true, text_version: '2026-11' }, marketing_tiers: { granted: true, text_version: '1' } } }), D), false, 'portee de consentement inconnue');
});

test('inscription : la reponse 202 ne revele jamais si le numero ou l e-mail ont deja un compte', () => {
  const A = S.SignupAcceptedView;
  assert.equal(A.additionalProperties, false);
  for (const p of Object.keys(A.properties)) assert.ok(!/exist|known|account|user|already|deja/i.test(p), `SignupAcceptedView.${p}`);
  assert.ok(F.paths['/v1/auth/signup'].post.responses['202']);
  assert.equal(F.paths['/v1/auth/signup'].post.responses['200'], undefined);
  assert.equal(F.paths['/v1/auth/signup'].post.responses['409'].content['application/json'].schema.$ref, '#/components/schemas/SignupIdempotencyErrorView');
});

test('verification : deux codes a 6 chiffres obligatoires (SMS ET e-mail) ; issue documentee', () => {
  const D = schema('SignupVerifyDto');
  assert.deepEqual(V.errors({ sms_code: '123456', email_code: '654321' }, D), []);
  assert.equal(V.valid({ sms_code: '123456' }, D), false);
  assert.equal(V.valid({ sms_code: '12345', email_code: '654321' }, D), false);
  assert.deepEqual(S.SignupVerifiedView.properties.outcome.enum, ['compte_cree', 'compte_existant', 'essai_deja_utilise']);
  assert.ok(F.paths['/v1/auth/signup/{id}/verify'].post.responses['201']);
  assert.deepEqual(V.errors({ channel: 'email' }, schema('SignupResendDto')), []);
  assert.equal(V.valid({ channel: 'whatsapp' }, schema('SignupResendDto')), false);
});

test('erreurs : chaque regle SIGNUP-* et SUB-READ-ONLY d ADR-018 est documentee dans le fragment', () => {
  const texte = JSON.stringify(F);
  for (const r of ['SIGNUP-RATE', 'SIGNUP-CODE', 'SIGNUP-EXPIRED', 'SIGNUP-EMAIL-TAKEN', 'SIGNUP-ALREADY-VERIFIED', 'SIGNUP-IDEMPOTENCY', 'SIGNUP-COUNTRY', 'SUB-READ-ONLY']) {
    assert.ok(texte.includes(r), r);
  }
});

test('lecture seule : erreur commune 403 PLAN_REQUIRED + details.rule SUB-READ-ONLY, exemple valide, autre regle refusee', () => {
  const E = schema('ReadOnlyErrorView');
  const ok = { error: { code: 'PLAN_REQUIRED', message: 'Votre essai est termine. Vos donnees restent visibles ; payez pour continuer a saisir.', details: { rule: 'SUB-READ-ONLY', reason: 'essai_termine', required_plan: 'pro', read_only_since: '2026-12-20T23:00:00.000Z', scope: 'ferme' } } };
  assert.deepEqual(V.errors(ok, E), []);
  assert.equal(V.valid({ error: { ...ok.error, code: 'FORBIDDEN' } }, E), false);
  assert.equal(V.valid({ error: { ...ok.error, details: { ...ok.error.details, rule: 'PAY-LIMIT' } } }, E), false);
  assert.equal(F['x-read-only-policy'].http_status, 403);
});

test('lecture seule : la politique autorise export, suppression, consentements, paiement et authentification ; chemins reels', () => {
  const pol = F['x-read-only-policy'];
  const allowed = pol.allowed_writes.map((w) => `${w.method} ${w.path}`);
  for (const must of [
    'POST /v1/me/export', 'POST /v1/exports', 'DELETE /v1/me', 'POST /v1/me/delete/cancel', 'POST /v1/me/requests/{id}/cancel',
    'POST /v1/me/consents', 'POST /v1/subscriptions/checkout', 'POST /v1/auth/refresh', 'POST /v1/auth/logout',
    'POST /v1/auth/otp/request', 'POST /v1/auth/otp/verify', 'POST /v1/auth/signup',
  ]) assert.ok(allowed.includes(must), must);
  assert.ok(!allowed.includes('POST /v1/sync/push'), 'la synchro n est pas exemptee : changements retenus (held)');
  for (const w of pol.allowed_writes) {
    const inApi = API.paths[w.path]?.[w.method.toLowerCase()];
    const inFragment = F.paths[w.path]?.[w.method.toLowerCase()];
    assert.ok(inApi || inFragment, `${w.method} ${w.path} doit exister (apps/api/openapi.json ou fragment)`);
    assert.ok(w.why, `${w.method} ${w.path} : raison`);
  }
  assert.ok(pol.reads_always_allowed === true);
});

test('synchro : changements retenus (held) en lecture seule, distincts des rejets definitifs', () => {
  const H = schema('SyncHeldEntryView');
  assert.deepEqual(V.errors({ id: UUID, entity: 'batches', error: { code: 'PLAN_REQUIRED', message: 'Lecture seule', details: { rule: 'SUB-READ-ONLY', reason: 'abonnement_termine', read_only_since: null } } }, H), []);
  const change = F['x-changes-to-existing'].find((c) => c.path === 'POST /v1/sync/push');
  assert.ok(change && /held/.test(change.change) && /file/.test(change.change));
});

test('droits : statuts essai et lecture_seule, et chaque sortie des vecteurs communs est valide contre EntitlementsView', () => {
  const st = S.EntitlementsView.properties.status.enum;
  for (const s of ['essai', 'actif', 'grace', 'lecture_seule']) assert.ok(st.includes(s), s);
  for (const c of VEC.state) {
    for (const g of c.grants) assert.deepEqual(V.errors(g, schema('GrantClaimView')), [], `${c.name} grant`);
    assert.ok(st.includes(c.expected.status), c.name);
  }
  const e = {
    plan: 'pro', status: 'essai', read_only: false, read_only_since: null, read_only_reason: null, ends_at: '2026-12-20T23:00:00.000Z',
    expires_at: '2026-12-20T23:00:00.000Z', grace_until: null, features: ['carnet'], quotas: { sms_per_month: 10 },
    trial: { code: 'essai_standard', plan: 'pro', duration_days: 5, started_at: '2026-12-15T10:00:00.000Z', expires_at: '2026-12-20T23:00:00.000Z', last_day: '2026-12-20', timezone: 'Africa/Douala' },
    grants: [VEC.state[1].grants[0]], source: { account_type: 'user', account_id: UUID }, server_time: '2026-12-20T12:00:00.000Z', token: 'eyJ.x.y',
  };
  assert.deepEqual(V.errors(e, schema('EntitlementsView')), []);
  assert.equal(V.valid({ ...e, trial: { ...e.trial, last_day: '20/12/2026' } }, schema('EntitlementsView')), false, 'date metier YYYY-MM-DD');
  assert.ok(F['x-entitlement-token'].claims.grants && F['x-entitlement-token'].claims.status);
});

test('argent : aucun type number dans le fragment ni dans le schema de pack ; quotas entiers', () => {
  for (const doc of [F, PACK]) {
    JSON.stringify(doc, (k, v) => {
      if (k === 'type') assert.ok(v !== 'number' && !(Array.isArray(v) && v.includes('number')), 'number interdit');
      return v;
    });
  }
  assert.equal(S.EntitlementsView.properties.quotas.additionalProperties.type, 'integer');
});

test('page publique : offre d essai lue depuis GET /v1/plans (pack), aucun prix ni duree en dur dans le contrat', () => {
  const pub = F['x-public-page'];
  assert.ok(pub.source.includes('GET /v1/plans'));
  const txt = JSON.stringify(pub);
  assert.ok(!/\b(2500|25000|FCFA|XAF)\b/.test(txt), 'aucun prix ni devise en dur');
  assert.ok(/duration_days/.test(txt) && /decouverte/.test(txt));
  const offer = { code: 'essai_standard', plan: 'pro', duration_days: 5, features: ['carnet', 'rappels_sms'], quotas: { sms_per_month: 10, farms: 1 } };
  assert.deepEqual(V.errors(offer, schema('TrialOfferView')), []);
});

test('pack : objet trial conforme, durees et quotas bornes, plan de reference present dans global.core', () => {
  const ex = F['x-pack-object-example'];
  assert.deepEqual(VP.errors(ex), []);
  assert.ok(GLOBAL.objects.some((o) => o.kind === 'plan' && o.code === ex.plan), 'plan de reference du pack global');
  for (const bad of [{ ...ex, duration_days: 0 }, { ...ex, duration_days: 31 }, { ...ex, duration_days: 2.5 }, { ...ex, quotas: { sms_per_month: -1 } },
    { ...ex, kind: 'plan' }, { ...ex, country: 'XX' }]) assert.equal(VP.valid(bad), false, JSON.stringify(bad));
  const { quotas, ...sansQuotas } = ex;
  assert.equal(VP.valid(sansQuotas), false, 'quotas d essai obligatoires (sms bornes)');
  assert.ok(Object.hasOwn(ex.quotas, 'sms_per_month'));
});
