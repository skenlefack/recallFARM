// ADR-018 / D-11 : contrat du fragment docs/contracts/inscription-essai.openapi.json (0.2.0) et des schemas d'objets de pack
// `trial` et `entitlement_policy`. Structure, routes publiques bornees, DTO stricts, absence d'oracle d'existence de compte,
// code e-mail avant le SMS (revue M-5), droits par ferme dans le jeton (revue B-1), statuts alignes sur les vecteurs communs,
// erreur de lecture seule commune, politique d'ecriture coherente avec apps/api/openapi.json (confirmation de rappel permise,
// Q-ESSAI-07), page publique sans prix en dur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readJson, makeValidator, unknownKeywords, ROOT } from '../payment-aggregators/lib/schema-validator.mjs';

const F = readJson('docs/contracts/inscription-essai.openapi.json');
const API = readJson('apps/api/openapi.json');
const PACK = readJson('docs/contracts/schemas/pack-objet-essai.schema.json');
const POLICY = readJson('docs/contracts/schemas/pack-objet-politique-droits.schema.json');
const VEC = readJson('packages/params/vectors/entitlements.json');
const GLOBAL = readJson('packages/params/packs/global.core.json');
const V = makeValidator(F, { 'pack-objet-essai.schema.json': PACK, 'pack-objet-politique-droits.schema.json': POLICY });
const VP = makeValidator(PACK);
const VPol = makeValidator(POLICY);
const S = F.components.schemas;
const schema = (name) => ({ $ref: `#/components/schemas/${name}` });
const OPS = Object.entries(F.paths).flatMap(([path, item]) =>
  Object.entries(item).filter(([m]) => ['get', 'post', 'put', 'patch', 'delete'].includes(m)).map(([method, op]) => ({ path, method, op })));
const label = ({ method, path }) => `${method.toUpperCase()} ${path}`;
const UUID = '6f1c2a4e-8b3d-4c5e-9f70-1a2b3c4d5e6f';
const pol = F['x-read-only-policy'];

const signup = (over = {}) => ({
  id: UUID,
  phone: '+237690000001',
  email: 'awa.eleveuse@example.org',
  full_name: 'Awa N.',
  locale: 'fr',
  consents: { cgu_confidentialite: { granted: true, text_version: '2026-11' }, messages_sms: { granted: true, text_version: '2026-11' } },
  ...over,
});

const entitlements = (over = {}) => ({
  plan: 'pro', status: 'essai', read_only: false, read_only_since: null, read_only_reason: null, ends_at: '2026-12-20T23:00:00.000Z',
  expires_at: '2026-12-20T23:00:00.000Z', grace_until: null, features: ['carnet'], quotas: { sms_per_month: 10 },
  trial: { code: 'essai_standard', plan: 'pro', duration_days: 5, started_at: '2026-12-15T10:00:00.000Z', expires_at: '2026-12-20T23:00:00.000Z', last_day: '2026-12-20', timezone: 'Africa/Douala' },
  grants: [{ ...VEC.state[1].grants[0], features: ['carnet', 'rappels_sms'], quotas: { sms_per_month: 10, farms: 1, cameras: 0 } }],
  account: [0], farms: [{ farm_id: UUID, grants: [0] }], farms_truncated: false, allowed_actions: ['rappel_fait'],
  source: { account_type: 'user', account_id: UUID }, server_time: '2026-12-20T12:00:00.000Z', token: 'eyJ.x.y',
  ...over,
});

test('structure : OpenAPI 3.1, version 0.2.1, operationId uniques, 5 operations', () => {
  assert.match(F.openapi, /^3\.1\./);
  assert.equal(F.info.version, '0.2.1');
  const ids = OPS.map((o) => o.op.operationId);
  assert.ok(ids.every(Boolean));
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids.sort(), ['Billing_current', 'Signup_request', 'Signup_resend', 'Signup_verify', 'Signup_verifyEmail']);
});

test('structure : tous les $ref se resolvent, y compris les schemas d objets de pack', () => {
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
  assert.deepEqual(unknownKeywords(POLICY), []);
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

test('securite : seules les routes d inscription sont publiques ; 429 documente sur chacune avec ses limites', () => {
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
  for (const k of ['per_phone', 'per_phone_range', 'per_email', 'per_ip', 'per_ip_prefix', 'sms_daily_budget']) assert.ok(lim[k], k);
  assert.match(lim.per_ip_prefix, /\/24/);
  assert.match(lim.per_ip_prefix, /\/64/);
});

test('validation stricte : tout DTO d entree interdit les proprietes inconnues', () => {
  const dtos = Object.entries(S).filter(([n]) => n.endsWith('Dto'));
  assert.ok(dtos.length >= 5);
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

test('inscription (M-5) : la demande n envoie que le code e-mail ; le SMS ne part qu apres validation de l e-mail', () => {
  assert.deepEqual(S.SignupAcceptedView.properties.channels.const, ['email']);
  const ve = F.paths['/v1/auth/signup/{id}/verify-email'].post;
  assert.ok(ve.responses['200']);
  assert.equal(S.SignupEmailVerifiedView.properties.status.const, 'sms_envoye');
  assert.match(F.paths['/v1/auth/signup'].post.description, /aucun SMS/i);
  assert.match(JSON.stringify(F.paths['/v1/auth/signup/{id}/resend'].post.responses['422']), /SIGNUP-STEP/);
  // n-3 : numerotation alignee des etapes.
  assert.match(F.paths['/v1/auth/signup'].post.description, /Etape 1 sur 3/);
  assert.match(F.paths['/v1/auth/signup/{id}/verify-email'].post.description, /Etape 2 sur 3/);
  assert.match(F.paths['/v1/auth/signup/{id}/verify'].post.description, /Etape 3 sur 3/);
  // n-4 : inscription assistee par un agent (meme IP) : option ecrite, a trancher par SEC-01.
  assert.match(F.paths['/v1/auth/signup'].post['x-rate-limits'].assisted_signup, /SEC-01/);
});

test('inscription : les reponses avant la verification finale ne revelent jamais si un compte existe', () => {
  for (const name of ['SignupAcceptedView', 'SignupEmailVerifiedView']) {
    const A = S[name];
    assert.equal(A.additionalProperties, false, name);
    for (const p of Object.keys(A.properties)) assert.ok(!/exist|known|account|user|already|deja/i.test(p), `${name}.${p}`);
  }
  assert.ok(F.paths['/v1/auth/signup'].post.responses['202']);
  assert.equal(F.paths['/v1/auth/signup'].post.responses['200'], undefined);
  assert.equal(F.paths['/v1/auth/signup'].post.responses['409'].content['application/json'].schema.$ref, '#/components/schemas/SignupIdempotencyErrorView');
});

test('verification : deux codes a 6 chiffres au total (e-mail puis SMS) ; issue et consentements documentes', () => {
  assert.deepEqual(V.errors({ email_code: '654321' }, schema('SignupVerifyEmailDto')), []);
  assert.equal(V.valid({ email_code: '65432' }, schema('SignupVerifyEmailDto')), false);
  assert.deepEqual(V.errors({ sms_code: '123456' }, schema('SignupVerifyDto')), []);
  assert.equal(V.valid({}, schema('SignupVerifyDto')), false);
  assert.equal(V.valid({ sms_code: '12345' }, schema('SignupVerifyDto')), false);
  assert.deepEqual(S.SignupVerifiedView.properties.outcome.enum, ['compte_cree', 'compte_existant', 'essai_deja_utilise']);
  const verify = F.paths['/v1/auth/signup/{id}/verify'].post;
  assert.ok(verify.responses['201']);
  assert.match(verify.description, /compte_existant[^.]*consentement/i, 'compte_existant : sort des consentements ecrit (m-9)');
  assert.deepEqual(V.errors({ channel: 'email' }, schema('SignupResendDto')), []);
  assert.equal(V.valid({ channel: 'whatsapp' }, schema('SignupResendDto')), false);
});

test('erreurs : chaque regle SIGNUP-* et SUB-READ-ONLY d ADR-018 est documentee dans le fragment', () => {
  const texte = JSON.stringify(F);
  for (const r of ['SIGNUP-RATE', 'SIGNUP-CODE', 'SIGNUP-EXPIRED', 'SIGNUP-EMAIL-TAKEN', 'SIGNUP-ALREADY-VERIFIED', 'SIGNUP-IDEMPOTENCY', 'SIGNUP-COUNTRY', 'SIGNUP-STEP', 'SUB-READ-ONLY']) {
    assert.ok(texte.includes(r), r);
  }
});

test('lecture seule : erreur commune 403 PLAN_REQUIRED + details.rule SUB-READ-ONLY, exemple valide, autre regle refusee', () => {
  const E = schema('ReadOnlyErrorView');
  const ok = { error: { code: 'PLAN_REQUIRED', message: 'Votre essai est termine. Vos donnees restent visibles ; payez pour continuer a saisir.', details: { rule: 'SUB-READ-ONLY', reason: 'essai_termine', required_plan: 'pro', read_only_since: '2026-12-20T23:00:00.000Z', scope: 'ferme' } } };
  assert.deepEqual(V.errors(ok, E), []);
  assert.equal(V.valid({ error: { ...ok.error, code: 'FORBIDDEN' } }, E), false);
  assert.equal(V.valid({ error: { ...ok.error, details: { ...ok.error.details, rule: 'PAY-LIMIT' } } }, E), false);
  assert.equal(pol.http_status, 403);
  assert.deepEqual(S.ReadOnlyErrorView.properties.error.properties.details.properties.reason.enum, ['essai_termine', 'abonnement_termine', 'aucun_droit']);
});

test('lecture seule : exceptions reelles (export, suppression, consentements, paiement, auth, retrait de membre, rappel fait)', () => {
  const allowed = pol.allowed_writes.map((w) => `${w.method} ${w.path}`);
  for (const must of [
    'POST /v1/me/export', 'POST /v1/exports', 'DELETE /v1/me', 'POST /v1/me/delete/cancel', 'POST /v1/me/requests/{id}/cancel',
    'POST /v1/me/consents', 'POST /v1/subscriptions/checkout', 'POST /v1/auth/refresh', 'POST /v1/auth/logout',
    'POST /v1/auth/otp/request', 'POST /v1/auth/otp/verify', 'POST /v1/auth/signup', 'POST /v1/auth/signup/{id}/verify-email',
    'DELETE /v1/members/{id}', 'POST /v1/reminders/{id}/confirm',
  ]) assert.ok(allowed.includes(must), must);
  assert.ok(!allowed.includes('POST /v1/sync/push'), 'la synchro n est pas exemptee en bloc : changements retenus (held)');
  assert.ok(!allowed.includes('POST /v1/reminders/{id}/snooze'), 'seul « fait » est permis (D-11 point 6)');
  for (const w of pol.allowed_writes) {
    const inApi = API.paths[w.path]?.[w.method.toLowerCase()];
    const inFragment = F.paths[w.path]?.[w.method.toLowerCase()];
    assert.ok(inApi || inFragment, `${w.method} ${w.path} doit exister (apps/api/openapi.json ou fragment)`);
    assert.ok(w.why, `${w.method} ${w.path} : raison`);
  }
  assert.ok(pol.reads_always_allowed === true);
});

test('lecture seule (Q-ESSAI-07, M-2) : la confirmation de rappel passe par TOUS les canaux, regle dans les services metier', () => {
  const rf = pol.allowed_actions.find((a) => a.action === 'rappel_fait');
  assert.ok(rf, 'action rappel_fait');
  assert.deepEqual(rf.channels.map((c) => c.channel).sort(), ['action_en_file', 'rest', 'sms_entrant', 'synchro', 'ussd']);
  assert.match(JSON.stringify(rf), /\/v1\/inbound\/ussd|\/v1\/connectors\/\{name\}\/ussd/);
  assert.match(pol.service_level, /service/i);
  assert.ok(VEC.per_farm.every((c) => Array.isArray(c.allowed_actions)), 'politique du pack passee au moteur');
  assert.deepEqual(F['x-pack-policy-example'].read_only_allowed_actions, ['rappel_fait']);
  // n-1 : « rappel ouvert » defini par le moteur de rappels, pas par une ligne reminders.
  assert.match(rf.open_reminder, /moteur de rappels/);
  assert.match(rf.open_reminder, /sujet/);
});

test('lecture seule (m-14) : prefixes hors politique explicites (plateforme, systeme), sans y mettre de route eleveur', () => {
  for (const p of ['/v1/admin/', '/v1/studio/', '/v1/dev/', '/v1/payments/webhook', '/v1/ingest/']) assert.ok(pol.out_of_policy.some((x) => x.prefix === p), p);
  for (const x of pol.out_of_policy) assert.ok(!/reminders|sync|farms|batches/.test(x.prefix), x.prefix);
});

test('rejeu hors ligne (M-1, M-6) : file conservee pour la synchro ET les actions en file, critere et fenetre ecrits', () => {
  const r = pol.replay;
  assert.equal(r.header, 'X-RF-Replay');
  assert.match(r.criterion, /heure du serveur/);
  assert.match(r.criterion, /read_only_since/);
  assert.match(r.window_source, /entitlement_policy/);
  assert.match(r.when_since_null, /nulle/);
  assert.match(r.mobile_queued_actions, /retenu/);
  assert.match(r.mobile_queued_actions, /tentative/);
  assert.match(r.web_clients, /jamais/, 'n-6 : le web n envoie jamais X-RF-Replay');
  const H = schema('SyncHeldEntryView');
  assert.deepEqual(V.errors({ id: UUID, entity: 'batches', error: { code: 'PLAN_REQUIRED', message: 'Lecture seule', details: { rule: 'SUB-READ-ONLY', reason: 'abonnement_termine', read_only_since: null } } }, H), []);
  const change = F['x-changes-to-existing'].find((c) => c.path === 'POST /v1/sync/push');
  assert.ok(change && /held/.test(change.change) && /file/.test(change.change) && /handled/.test(change.change));
});

test('droits (B-1) : jeton par ferme ; chaque entree des vecteurs per_farm et state est valide contre le contrat', () => {
  const st = S.EntitlementsView.properties.status.enum;
  for (const s of ['essai', 'actif', 'grace', 'lecture_seule']) assert.ok(st.includes(s), s);
  for (const c of VEC.state) {
    for (const g of c.grants) assert.deepEqual(V.errors(g, schema('GrantCoreView')), [], `${c.name} grant`);
    assert.ok(st.includes(c.expected.status), c.name);
    assert.ok(S.EntitlementsView.properties.read_only_reason.enum.includes(c.expected.read_only_reason), c.name);
  }
  for (const c of VEC.per_farm) {
    for (const g of c.grants) assert.deepEqual(V.errors(g, schema('GrantCoreView')), [], `${c.name} grant`);
    for (const f of c.farms) assert.deepEqual(V.errors({ farm_id: UUID, grants: f.grants }, schema('FarmGrantsView')), [], c.name);
  }
  assert.deepEqual(V.errors(entitlements(), schema('EntitlementsView')), []);
  const { farms, ...sansFermes } = entitlements();
  assert.equal(V.valid(sansFermes, schema('EntitlementsView')), false, 'farms obligatoire (B-1)');
  assert.equal(V.valid(entitlements({ trial: { ...entitlements().trial, last_day: '20/12/2026' } }), schema('EntitlementsView')), false, 'date metier YYYY-MM-DD');
  const { features, ...sansFonctions } = entitlements().grants[0];
  assert.equal(V.valid(sansFonctions, schema('GrantClaimView')), false, 'fonctions par droit (m-1)');
  const claims = F['x-entitlement-token'].claims;
  for (const k of ['grants', 'account', 'farms', 'allowed_actions', 'status']) assert.ok(claims[k], k);
  assert.match(F['x-entitlement-token'].expired_vs_absent, /expire/);
});

test('argent : aucun type number dans le fragment ni dans les schemas de pack ; quotas entiers', () => {
  for (const doc of [F, PACK, POLICY]) {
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
  assert.match(txt, /pendant l'essai/, 'quota SMS sur la duree de l essai (m-12)');
  const offer = { code: 'essai_standard', plan: 'pro', duration_days: 5, features: ['carnet', 'rappels_sms'], quotas: { sms_per_month: 10, farms: 1 } };
  assert.deepEqual(V.errors(offer, schema('TrialOfferView')), []);
});

test('pack : objet trial conforme (quotas PO 10 / 1 / 0), bornes, plan de reference dans global.core, sans fenetre de synchro', () => {
  const ex = F['x-pack-object-example'];
  assert.deepEqual(VP.errors(ex), []);
  assert.deepEqual(ex.quotas, { sms_per_month: 10, farms: 1, cameras: 0 }, 'D-11 point 7');
  assert.ok(GLOBAL.objects.some((o) => o.kind === 'plan' && o.code === ex.plan), 'plan de reference du pack global');
  for (const bad of [{ ...ex, duration_days: 0 }, { ...ex, duration_days: 31 }, { ...ex, duration_days: 2.5 }, { ...ex, quotas: { sms_per_month: -1 } },
    { ...ex, kind: 'plan' }, { ...ex, country: 'XX' }, { ...ex, sync_drain_hours: 72 }]) assert.equal(VP.valid(bad), false, JSON.stringify(bad));
  const { quotas, ...sansQuotas } = ex;
  assert.equal(VP.valid(sansQuotas), false, 'quotas d essai obligatoires (sms bornes)');
  assert.match(PACK.properties.quotas.description, /duree de l'essai/);
  assert.equal(ex.quota_period, 'essai', 'n-2 : periode des quotas explicite');
  assert.ok(PACK.required.includes('quota_period'));
  assert.equal(VP.valid({ ...ex, quota_period: 'mois' }), false);
});

test('pack : objet entitlement_policy (M-6) : fenetre de rejeu, actions permises en lecture seule, grace', () => {
  const ex = F['x-pack-policy-example'];
  assert.deepEqual(VPol.errors(ex), []);
  for (const bad of [{ ...ex, sync_drain_hours: 200 }, { ...ex, read_only_allowed_actions: ['ecriture'] }, { ...ex, grace_days: -1 }, { ...ex, kind: 'trial' }]) {
    assert.equal(VPol.valid(bad), false, JSON.stringify(bad));
  }
});
