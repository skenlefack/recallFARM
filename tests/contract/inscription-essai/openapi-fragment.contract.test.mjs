// ADR-018 / D-11 / D-13 : contrat du fragment docs/contracts/inscription-essai.openapi.json (0.5.4) et des schemas d'objets de pack
// `trial` et `entitlement_policy`. Structure, une seule source par route (l'inscription register / email/verify / email/resend vit dans
// auth-mot-de-passe.openapi.json, D-13 I-1 a I-15), limites SIG-L01 a L12 sur register, demarrage de l'essai a la confirmation,
// droits par ferme dans le jeton (revue B-1), statuts alignes sur les vecteurs communs, erreur de lecture seule commune, politique
// d'ecriture coherente avec apps/api/openapi.json et le fragment d'authentification (confirmation de rappel permise, Q-ESSAI-07),
// page publique sans prix en dur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readJson, makeValidator, unknownKeywords, ROOT } from '../payment-aggregators/lib/schema-validator.mjs';

const F = readJson('docs/contracts/inscription-essai.openapi.json');
const A = readJson('docs/contracts/auth-mot-de-passe.openapi.json');
const API = readJson('apps/api/openapi.json');
const PARC = readJson('docs/contracts/parcours.openapi.json');
const PACK = readJson('docs/contracts/schemas/pack-objet-essai.schema.json');
const POLICY = readJson('docs/contracts/schemas/pack-objet-politique-droits.schema.json');
const VEC = readJson('packages/params/vectors/entitlements.json');
const GLOBAL = readJson('packages/params/packs/global.core.json');
const V = makeValidator(F, { 'pack-objet-essai.schema.json': PACK, 'pack-objet-politique-droits.schema.json': POLICY });
const VP = makeValidator(PACK);
const VPol = makeValidator(POLICY);
const S = F.components.schemas;
const VA = makeValidator(A);
const SA = A.components.schemas;
const schemaA = (name) => ({ $ref: `#/components/schemas/${name}` });
const schema = (name) => ({ $ref: `#/components/schemas/${name}` });
const OPS = Object.entries(F.paths).flatMap(([path, item]) =>
  Object.entries(item).filter(([m]) => ['get', 'post', 'put', 'patch', 'delete'].includes(m)).map(([method, op]) => ({ path, method, op })));
const label = ({ method, path }) => `${method.toUpperCase()} ${path}`;
const UUID = '6f1c2a4e-8b3d-4c5e-9f70-1a2b3c4d5e6f';
const pol = F['x-read-only-policy'];

const register = (over = {}) => ({
  id: UUID,
  phone: '+237690000001',
  email: 'awa.eleveuse@example.org',
  password: 'cheval bleu du nord',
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
  account: [0], farms: [{ farm_id: UUID, grants: [0] }], farms_truncated: false, allowed_actions: ['rappel_fait'], enforcement: 'on',
  source: { account_type: 'user', account_id: UUID }, server_time: '2026-12-20T12:00:00.000Z', token: 'eyJ.x.y',
  ...over,
});

test('structure : OpenAPI 3.1, version >= 0.5.4 = plus haute entree du changelog (trie), operationId uniques, 5 operations, aucune route /v1/auth/signup (D-13)', () => {
  assert.match(F.openapi, /^3\.1\./);
  const semver = (v) => v.split('.').map(Number).reduce((a, n) => a * 1000 + n, 0);
  const versions = F['x-changelog'].map((c) => c.version);
  assert.deepEqual([...versions].sort((a, b) => semver(a) - semver(b)), versions, 'changelog trie (fusions de versions voisines : garder l ordre)');
  assert.ok(semver(F.info.version) >= semver('0.5.4'), F.info.version);
  const ids = OPS.map((o) => o.op.operationId);
  assert.ok(ids.every(Boolean));
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids.sort(), ['Billing_current', 'Countries_list', 'Legal_text', 'PurgeNotice_seen', 'Trial_start']);
  for (const doc of [F, A, API]) for (const p of Object.keys(doc.paths)) assert.ok(!p.startsWith('/v1/auth/signup'), `${p} abandonnee (D-13 I-2 a I-5)`);
  assert.equal(F['x-changelog'].at(-1).version, F.info.version);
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

test('coherence avec apps/api/openapi.json : chemin existant present avec le meme operationId ; chemin nouveau absent ou, s il est livre, conforme (operationId et statuts)', () => {
  for (const o of OPS) {
    const existing = API.paths[o.path]?.[o.method];
    if (o.op['x-existing']) {
      assert.ok(existing, `${label(o)} doit exister dans apps/api/openapi.json`);
      assert.equal(existing.operationId, o.op.operationId, label(o));
      continue;
    }
    if (!existing) continue; // contrat d'abord : pas encore livre
    assert.equal(existing.operationId, o.op.operationId, `${label(o)} livre : meme operationId`);
    for (const code of Object.keys(o.op.responses)) assert.ok(existing.responses?.[code], `${label(o)} ${code} absent de apps/api/openapi.json`);
  }
});

test('coherence avec apps/api/openapi.json : codes d erreur identiques (aucun code nouveau, regles dans details.rule)', () => {
  assert.deepEqual(S.ErrorView.properties.error.properties.code.enum, API.components.schemas.ErrorDetailView.properties.code.enum);
});

test('securite : pays et textes legaux publics en lecture ; le reste exige un jeton ; l inscription publique vit dans le fragment d authentification', () => {
  for (const o of OPS) {
    if (['/v1/countries', '/v1/legal/texts'].includes(o.path)) {
      assert.equal(o.method, 'get', label(o));
      assert.deepEqual(o.op.security, [], `${label(o)} publique`);
      continue;
    }
    assert.deepEqual(o.op.security, [{ bearer: [] }], label(o));
    assert.ok(o.op.responses['401'], `${label(o)} 401`);
  }
  for (const r of F['x-signup-routes'].routes) {
    const op = A.paths[r.path]?.[r.method.toLowerCase()];
    assert.ok(op, `${r.method} ${r.path} decrite dans auth-mot-de-passe`);
    assert.deepEqual(op.security, [], `${r.path} publique`);
    assert.ok(op.responses['429'], `${r.path} 429`);
  }
});
test('limites (SEC-01, D-13 I-7) : SIG-L01 a L12 sur register (cles propres C03, IP /64, prefixes /24 et /48 C05, budget e-mail) ; limites SMS sans objet', () => {
  const lim = F['x-register-rate-limits'];
  for (const k of ['per_phone', 'per_phone_range', 'per_email', 'per_email_domain', 'per_ip', 'per_ip_prefix', 'email_daily_budget']) assert.ok(lim[k], k);
  const txt = JSON.stringify([lim.per_phone, lim.per_phone_range, lim.per_email, lim.per_email_domain, lim.per_ip, lim.per_ip_prefix, lim.email_daily_budget]);
  for (let i = 1; i <= 12; i++) assert.match(txt, new RegExp(`SIG-L${String(i).padStart(2, '0')}|L${String(i).padStart(2, '0')}`), `SIG-L${i}`);
  assert.match(lim.per_phone, /propre a register/, 'C03 : cle propre, pas partagee avec otp/request');
  assert.match(lim.per_ip, /\/64/);
  assert.match(lim.per_ip_prefix, /\/24/);
  assert.match(lim.per_ip_prefix, /\/48/);
  assert.match(lim.source, /modele-menace-inscription-purge\.md/);
  assert.match(lim.applies_to, /POST \/v1\/auth\/register/);
  for (const k of ['SIG-L13 a L19', 'SIG-L21', 'SIG-L22 a L25', 'SIG-L26, L27']) assert.ok(lim.not_applicable[k], k);
  assert.ok(!/\d[ 0-9]* SMS|sms_/i.test(JSON.stringify(Object.fromEntries(Object.entries(lim).filter(([k]) => k.startsWith('per_') || k.endsWith('_budget'))))), 'aucune limite SMS sur register');
  assert.match(lim.assisted_signup, /TRANCHEE/);
  assert.match(lim.assisted_signup, /V1/);
  assert.match(lim.assisted_signup, /pilote/);
  // une seule source : le fragment d'authentification renvoie ici
  assert.match(A.paths['/v1/auth/register'].post['x-rate-limits'].source, /x-register-rate-limits/);
  const otp = F['x-changes-to-existing'].find((c) => c.path === 'POST /v1/auth/otp/request');
  assert.ok(otp && /SIG-L20/.test(otp.change) && /leurre/.test(otp.change) && /BE-07/.test(otp.change), 'C01');
});

test('identite (SEC-01 §6) : normalisation de l adresse pour l empreinte (NFKC, Gmail, IDNA) et motif phone de register aligne sur le code', () => {
  const n = F['x-identity-normalisation'];
  assert.match(n.email_fingerprint, /NFKC/);
  assert.match(n.email_fingerprint, /googlemail/);
  assert.match(n.email_fingerprint, /IDNA/);
  assert.match(n.reference, /signup-identity\.ts/);
  assert.equal(SA.RegisterDto.properties.phone.pattern, '^\\+[1-9][0-9]{7,14}$');
  assert.equal(VA.valid(register({ phone: '+1234567' }), schemaA('RegisterDto')), false, '7 chiffres refuses (C14)');
  assert.equal(VA.valid(register({ phone: '+12345678' }), schemaA('RegisterDto')), true);
});

test('validation stricte : tout DTO d entree (ce fragment et celui de l inscription) interdit les proprietes inconnues', () => {
  const dtos = [...Object.entries(S), ...Object.entries(SA)].filter(([n]) => n.endsWith('Dto'));
  assert.ok(dtos.length >= 5);
  for (const [name, s] of dtos) if (s.type === 'object') assert.equal(s.additionalProperties, false, name);
});

test('inscription (D-13 I-2) : register avec mot de passe ; e-mail, telephone E.164, CGU acceptees et id UUID obligatoires', () => {
  const D = schemaA('RegisterDto');
  assert.deepEqual(VA.errors(register(), D), []);
  const { email, ...sansEmail } = register();
  assert.equal(VA.valid(sansEmail, D), false, 'e-mail obligatoire (D-11)');
  const { password, ...sansMdp } = register();
  assert.equal(VA.valid(sansMdp, D), false, 'mot de passe obligatoire (D-13)');
  assert.equal(VA.valid(register({ phone: '690000001' }), D), false, 'E.164');
  assert.equal(VA.valid(register({ id: 'abc' }), D), false, 'UUID');
  assert.equal(VA.valid(register({ consents: { cgu_confidentialite: { granted: false, text_version: '2026-11' } } }), D), false, 'CGU refusees');
  assert.equal(VA.valid(register({ plan: 'pro' }), D), false, 'propriete inconnue');
  assert.equal(VA.valid(register({ email_code: '123456' }), D), false, 'plus aucun code');
});

test('inscription (D-13) : une seule source par route ; x-signup-routes renvoie aux operations du fragment d authentification', () => {
  const sr = F['x-signup-routes'];
  assert.equal(sr.source, 'auth-mot-de-passe.openapi.json');
  assert.deepEqual(sr.routes.map((r) => r.operationId).sort(), ['Auth_register', 'Auth_resendEmail', 'Auth_verifyEmail']);
  for (const r of sr.routes) {
    const [file, ptr] = r.ref.split('#');
    assert.equal(file, 'auth-mot-de-passe.openapi.json');
    let n = A;
    for (const p of ptr.slice(1).split('/')) n = n?.[p.replace(/~1/g, '/').replace(/~0/g, '~')];
    assert.ok(n, r.ref);
    assert.equal(n.operationId, r.operationId, r.ref);
  }
  assert.deepEqual(sr.abandoned.map((a) => a.line), ['I-2', 'I-3', 'I-4', 'I-5']);
  for (const k of ['SIGNUP-CODE', 'SIGNUP-EXPIRED', 'SIGNUP-STEP', 'SIGNUP-ALREADY-VERIFIED']) assert.ok(sr.abandoned_rules[k], k);
  for (const k of ['SIGNUP-PHONE-TAKEN', 'AUTH-PASSWORD-POLICY', 'AUTH-LINK-INVALID']) assert.ok(sr.new_rules.includes(k), k);
  assert.match(sr.phone_proof, /phone_verified_at nul/);
  assert.match(sr.existing_free_account, /SIGNUP-PHONE-TAKEN/);
  assert.match(sr.existing_free_account, /\/v1\/me\/trial/);
  // aucun schema d'inscription duplique ici
  for (const n of Object.keys(S)) assert.ok(!/^Signup|^Register|ConsentDto$|ConsentChoiceDto/.test(n), `${n} : decrit dans auth-mot-de-passe`);
});

test('inscription : register rend un seul 202 sans oracle (lien_envoye), aucun SMS, aucun code', () => {
  const reg = A.paths['/v1/auth/register'].post;
  assert.deepEqual(Object.keys(reg.responses).filter((c) => c.startsWith('2')), ['202']);
  assert.equal(SA.RegisterAcceptedView.properties.status.const, 'lien_envoye');
  assert.equal(SA.RegisterAcceptedView.additionalProperties, false);
  for (const p of Object.keys(SA.RegisterAcceptedView.properties)) assert.ok(!/exist|known|account|user|already|deja|code|channel/i.test(p), p);
  assert.equal(reg.responses['409'].content['application/json'].schema.$ref, '#/components/schemas/SignupIdempotencyErrorView');
  assert.match(F['x-signup-routes'].existence_revealed, /apres le clic du lien/);
});

test('confirmation (D-13 I-4) : email/verify cree le compte sans session ; trial et trial_last_day ; compte_existant supprime ; 409 numero ou adresse', () => {
  const v = A.paths['/v1/auth/email/verify'].post;
  const view = SA.EmailVerifiedView;
  for (const p of Object.keys(view.properties)) assert.doesNotMatch(p, /token/, 'aucune session');
  assert.deepEqual(view.properties.trial.enum, ['essai_demarre', 'essai_deja_utilise', 'essai_indisponible', null]);
  const ok = { status: 'compte_cree', trial: 'essai_demarre', trial_last_day: '2026-12-13' };
  assert.deepEqual(VA.errors(ok, schemaA('EmailVerifiedView')), []);
  assert.equal(VA.valid({ ...ok, trial_last_day: '13/12/2026' }, schemaA('EmailVerifiedView')), false, 'date metier YYYY-MM-DD');
  assert.equal(VA.valid({ ...ok, status: 'compte_existant' }, schemaA('EmailVerifiedView')), false, 'issue compte_existant supprimee');
  assert.deepEqual(VA.errors({ status: 'adresse_confirmee', trial: null, trial_last_day: null }, schemaA('EmailVerifiedView')), []);
  assert.deepEqual(SA.SignupConflictErrorView.properties.error.properties.details.properties.rule.enum, ['SIGNUP-PHONE-TAKEN', 'SIGNUP-EMAIL-TAKEN']);
  assert.match(v.description, /startTrial/);
  assert.match(v.description, /x-trial-start/);
  assert.match(v.description, /Aucune session/);
});

test('essai (D-13 point 2) : une seule fonction startTrial, demarree a la confirmation, atomique, trois issues', () => {
  const t = F['x-trial-start'];
  assert.match(t.function, /startTrial/);
  assert.match(t.function, /BB-01/);
  assert.deepEqual(t.triggers.map((x) => x.route), ['POST /v1/auth/email/verify', 'POST /v1/auth/otp/verify', 'POST /v1/me/trial']);
  assert.match(t.triggers[0].when, /transaction/);
  assert.match(t.eligibility, /trial_grants/);
  assert.match(t.eligibility, /hash_key_id/);
  assert.match(t.atomicity, /ON CONFLICT/);
  assert.deepEqual(Object.keys(t.outcomes), A.components.schemas.EmailVerifiedView.properties.trial.enum.filter(Boolean));
});

test('erreurs : chaque regle d ADR-018 et de D-13 est documentee (fragment ou authentification)', () => {
  const texte = JSON.stringify(F) + JSON.stringify(A);
  for (const r of ['SIGNUP-RATE', 'SIGNUP-EMAIL-TAKEN', 'SIGNUP-PHONE-TAKEN', 'SIGNUP-IDEMPOTENCY', 'SIGNUP-COUNTRY', 'AUTH-LINK-INVALID', 'AUTH-PASSWORD-POLICY', 'SUB-READ-ONLY', 'SIGNUP-TRIAL-USED']) {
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
    'POST /v1/auth/otp/request', 'POST /v1/auth/otp/verify', 'POST /v1/auth/register', 'POST /v1/auth/email/verify', 'POST /v1/auth/email/resend',
    'POST /v1/auth/login', 'POST /v1/auth/password/forgot', 'POST /v1/auth/password/reset', 'POST /v1/me/password', 'POST /v1/me/email',
    'DELETE /v1/members/{id}', 'POST /v1/reminders/{id}/confirm', 'POST /v1/me/trial',
  ]) assert.ok(allowed.includes(must), must);
  assert.ok(!allowed.some((a) => a.includes('/v1/auth/signup')), 'routes abandonnees retirees');
  assert.ok(!allowed.includes('POST /v1/sync/push'), 'la synchro n est pas exemptee en bloc : changements retenus (held)');
  assert.ok(!allowed.includes('POST /v1/reminders/{id}/snooze'), 'seul « fait » est permis (D-11 point 6)');
  for (const w of pol.allowed_writes) {
    const m = w.method.toLowerCase();
    assert.ok(API.paths[w.path]?.[m] || F.paths[w.path]?.[m] || A.paths[w.path]?.[m] || PARC.paths[w.path]?.[m], `${w.method} ${w.path} doit exister (apps/api/openapi.json ou un fragment)`);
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

test('page publique (D-13 I-15, revue m-5) : formulaire, « Verifiez votre boite mail », /compte/confirmer, « valable jusqu au … inclus », aucune session au clic', () => {
  const a = F['x-public-page'].after_signup;
  assert.match(a, /Verifiez votre boite mail/);
  assert.match(a, /\/compte\/confirmer/);
  assert.match(a, /valable jusqu'au \{trial_last_day\} inclus/);
  assert.doesNotMatch(a, /a minuit/, 'formule ambigue retiree (m-5)');
  assert.match(a, /aucune session/);
  assert.match(a, /localStorage/);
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

test('web (Q-WEB-INS-01 a 03) : pays servis et indicatif, textes legaux versionnes, lien Android hors API', () => {
  const c = schema('CountryView');
  assert.deepEqual(V.errors({ country: 'CM', name: 'Cameroun', calling_code: '237', national_numbers: [{ prefixes: ['6'], length: 9 }], national_example: '6 90 00 00 01', languages: ['fr', 'en'] }, c), []);
  assert.equal(V.valid({ country: 'CM', name: 'Cameroun', calling_code: '+237', national_numbers: [], languages: [] }, c), false, 'indicatif sans +');
  const t = schema('LegalTextView');
  assert.deepEqual(V.errors({ type: 'cgu', version: '2026-11', lang: 'fr', title: 'Conditions', body: 'Texte', published_at: '2026-11-01T00:00:00.000Z' }, t), []);
  assert.match(SA.RequiredConsentDto.properties.text_version.description, /GET \/v1\/legal\/texts/);
  assert.match(F['x-public-page'].android_download_url, /VITE_APP_DOWNLOAD_URL/);
});

test('essai en un geste (Q-SEC01-01, CONFIRME par le PO le 2026-12-08) : POST /v1/me/trial, source me_trial, 201 / 200 idempotent / 409 CONFLICT / 422, permis en lecture seule, sortie de la purge', () => {
  const op = F.paths['/v1/me/trial'].post;
  assert.deepEqual(op.security, [{ bearer: [] }]);
  assert.match(op.description, /CONFIRME par le PO le 2026-12-08 \(Q-SEC01-01/);
  assert.match(op.description, /startTrial\(user, 'me_trial', manager\)/);
  assert.match(op.description, /X-ACTIVE-DURING-NOTICE/);
  assert.match(op.description, /en ligne seulement/i);
  assert.deepEqual(Object.keys(op.responses).sort(), ['200', '201', '401', '409', '422', '429', '500']);
  assert.deepEqual(S.TrialUnavailableErrorView.properties.error.properties.details.properties.reason.enum, ['pays_sans_essai', 'aucun_identifiant_prouve', 'compte_inconnu', 'fenetre_impossible']);
  assert.match(op.description, /500 SERVER_ERROR journalise, jamais 422/);
  assert.match(op['x-rate-limits'].per_account, /10 \/ h par compte/);
  assert.match(op.responses['200'].description, /idempotence/);
  assert.match(op.responses['409'].description, /^CONFLICT details\.rule SIGNUP-TRIAL-USED/);
  assert.match(op.responses['422'].description, /^BUSINESS_RULE details\.rule TRIAL-UNAVAILABLE/);
  assert.deepEqual(V.errors({ error: { code: 'BUSINESS_RULE', message: 'x', details: { rule: 'TRIAL-UNAVAILABLE', reason: 'aucun_identifiant_prouve' } } }, schema('TrialUnavailableErrorView')), []);
  assert.equal(V.valid({ error: { code: 'BUSINESS_RULE', message: 'x', details: { rule: 'TRIAL-UNAVAILABLE', reason: 'poivre_absent' } } }, schema('TrialUnavailableErrorView')), false);
  const lotRows = readFileSync(resolve(ROOT, 'docs/plan/lots/P1.4.md'), 'utf8').split(/\r?\n/);
  assert.match(lotRows.find((l) => l.startsWith('| BE-02 |')), /source `otp_verify`/);
  assert.match(lotRows.find((l) => l.startsWith('| ME-03 |')), /Confirmez votre numero ou votre adresse e-mail/);
  assert.equal(F['x-trial-start'].triggers.find((t) => t.route === 'POST /v1/me/trial').source, 'me_trial');
  assert.ok(pol.allowed_writes.some((w) => w.path === '/v1/me/trial' && /confirme/.test(w.why)));
  assert.doesNotMatch(JSON.stringify(F), /hypothese Q-SEC01-01/);
  const lot = readFileSync(resolve(ROOT, 'docs/plan/lots/P1.4.md'), 'utf8');
  for (const id of ['BE-09 | backend-elevage', 'MS-07 | mobile-socle', 'ME-03 | mobile-ecrans']) assert.ok(lot.includes(`| ${id} |`), id);
});

test('numeros de questions : jamais Q-ESSAI-22 ni 23 pour l essai en un geste ou la preuve d adresse (sens de main : outbound_emails, item restaure)', () => {
  for (const doc of [F, A]) {
    JSON.stringify(doc, (k, v) => {
      if (typeof v === 'string' && /Q-ESSAI-2[23]\b/.test(v)) assert.match(v, /ex Q-ESSAI-2[23]|numerotees Q-ESSAI-22 et 23|collision|autrefois Q-ESSAI-22/, v.slice(0, 120));
      return v;
    });
  }
});

test('e-mail deja saisi sans preuve (Q-SEC01-02, hypothese) : la preuve l emporte au clic du lien, 409 seulement si verifie ailleurs', () => {
  const d = A.paths['/v1/auth/email/verify'].post.description;
  assert.match(d, /Q-SEC01-02/);
  assert.match(d, /retiree de cet autre compte/);
  assert.match(JSON.stringify(A.paths['/v1/auth/email/verify'].post.responses['409']), /SIGNUP-EMAIL-TAKEN/);
});

test('lecture seule (revue A-5, m9) : un seul mecanisme (garde globale + allowed-writes.ts) ; chaque ecriture de apps/api/openapi.json classee une fois', () => {
  assert.match(pol.rule, /ReadOnlyGuard/);
  assert.match(pol.rule, /allowed-writes\.ts/);
  assert.match(pol.rule, /aucun decorateur/);
  assert.doesNotMatch(JSON.stringify(F), /@AllowWhenReadOnly/, 'plus de decorateur');
  const allowed = new Set(pol.allowed_writes.map((w) => `${w.method} ${w.path}`));
  const pub = new Set(pol.public_writes.map((w) => `${w.method} ${w.path}`));
  const refused = new Set(pol.write_inventory.refused);
  const oop = (x) => pol.out_of_policy.some((q) => x.split(' ')[1].startsWith(q.prefix));
  const writes = Object.entries(API.paths).flatMap(([p, o]) => ['post', 'put', 'patch', 'delete'].filter((m) => o[m]).map((m) => `${m.toUpperCase()} ${p}`));
  assert.ok(writes.length > 50);
  for (const w of writes) {
    const n = [allowed.has(w), pub.has(w), oop(w), refused.has(w)].filter(Boolean).length;
    assert.equal(n, 1, `${w} : classee ${n} fois (permise, publique, hors politique, refusee) ; une route nouvelle se classe dans x-read-only-policy`);
  }
  // Ecritures des fragments de contrat pas encore implementees (ex. parcours) : classees une fois elles aussi.
  const fragWrites = (pol.write_inventory.fragments ?? []).flatMap((f) => Object.entries(readJson(f).paths).flatMap(([p, o]) => ['post', 'put', 'patch', 'delete'].filter((m) => o[m]).map((m) => `${m.toUpperCase()} ${p}`)));
  for (const w of fragWrites.filter((x) => !writes.includes(x))) {
    const n = [allowed.has(w), pub.has(w), oop(w), refused.has(w)].filter(Boolean).length;
    assert.equal(n, 1, `${w} (fragment) : classee ${n} fois`);
  }
  for (const r of refused) assert.ok(writes.includes(r) || fragWrites.includes(r), `${r} : refusee mais absente de apps/api/openapi.json et des fragments`);
  for (const must of ['POST /v1/farms/{farmId}/parcours-enrollments', 'POST /v1/parcours-enrollments/{enrollmentId}/task-entries', 'POST /v1/parcours-enrollments/{enrollmentId}/adjustments']) assert.ok(refused.has(must), must);
  for (const must of ['POST /v1/sync/push', 'POST /v1/farms', 'POST /v1/reminders/{id}/snooze', 'POST /v1/health-events']) assert.ok(refused.has(must), must);
});

test('lecture seule (revue A-4, m11 ; BB-07) : PATCH /v1/me limite a language, name et analytics_opt_out ; ack et resolve d alertes permis', () => {
  const me = pol.allowed_writes.find((w) => w.method === 'PATCH' && w.path === '/v1/me');
  assert.deepEqual(me.fields, ['language', 'name', 'analytics_opt_out']);
  const body = API.components.schemas[API.paths['/v1/me'].patch.requestBody.content['application/json'].schema.$ref.split('/').pop()].properties;
  for (const f of me.fields) assert.ok(body[f], `${f} existe dans PatchMeDto`);
  for (const f of ['country', 'default_currency']) {
    assert.ok(body[f]);
    assert.ok(!me.fields.includes(f), `${f} refuse en lecture seule`);
  }
  for (const p of ['/v1/alerts/{id}/ack', '/v1/alerts/{id}/resolve']) assert.ok(pol.allowed_writes.some((w) => w.path === p && /securite des animaux/.test(w.why)), p);
});

test('empreintes (revue B-1, SEC-01 C21) : seuls les identifiants prouves, preuve tardive, jamais de sentinelle, e2e S-16', () => {
  const fp = F['x-trial-start'].fingerprints;
  assert.match(fp.decision, /PROUVE/);
  assert.match(fp.decision, /confirmee par le PO le 2026-12-08 \(Q-MDP-01 TRANCHEE\)/);
  assert.match(fp.register, /phone_hmac NULL/);
  assert.match(fp.later_proof, /UPDATE trial_grants/);
  assert.match(fp.never, /sentinelle/);
  assert.match(fp.never, /num_nonnulls/);
  assert.match(fp.e2e_s16, /S-16/);
  assert.match(F['x-trial-start'].eligibility, /PROUVE/);
  assert.match(F['x-trial-start'].function, /startTrial\(user, source, manager\)/);
  assert.match(F['x-trial-start'].atomicity, /409 SIGNUP-EMAIL-TAKEN/);
});

test('register (revue A-3, A-6, A-7, A-8, m10) : issue de chaque limite, 422 avant compteur, lien borne, envoi et budget, adresse verifiee ou non, forgot, connexion', () => {
  const lim = F['x-register-rate-limits'];
  const all = [...lim.outcomes.silent_202, ...lim.outcomes.error_429].sort();
  assert.deepEqual(all, Array.from({ length: 12 }, (_, i) => `SIG-L${String(i + 1).padStart(2, '0')}`));
  assert.deepEqual(lim.outcomes.error_429, ['SIG-L08', 'SIG-L09', 'SIG-L10', 'SIG-L11', 'SIG-L12']);
  assert.match(lim.input_check, /422 VALIDATION_ERROR/);
  assert.match(lim.input_check, /AVANT tout compteur/);
  assert.match(lim.request_life, /min\(now \+ 24 h, signup_requests\.expires_at\)/);
  assert.match(lim.email_daily_budget, /takeEmailBudget/);
  const sr = F['x-signup-routes'];
  assert.match(sr.sending, /MessagingService/);
  assert.match(sr.sending, /IN-01/);
  assert.match(sr.existing_email, /VERIFIEE/);
  assert.match(sr.existing_email, /auth_account_exists/);
  assert.match(sr.existing_email, /BE-MDP-04ter/);
  assert.match(sr.existing_email, /Q-MDP-18/);
  assert.match(sr.cutover, /SIGNUP_CUTOVER_AT/);
  assert.match(sr.cutover, /register n'est ouvert que si/);
  assert.match(sr.login, /email_verified_at OU phone_verified_at/);
  assert.match(sr.login, /ne permet jamais la connexion/);
  assert.match(sr.phone_proof, /Aucun SMS/);
});

test('jeton v2 (revue mobile M3) : revendication signee obligatoire enforcement (off | on) ; off ou absente -> jamais de lecture seule ; vecteurs inchanges', () => {
  const tok = F['x-entitlement-token'];
  assert.ok(tok.claims.enforcement, 'revendication enforcement');
  assert.match(tok.claims.enforcement, /TRIAL_ENFORCEMENT/);
  assert.ok(tok.required_claims.includes('enforcement'), 'obligatoire');
  assert.match(tok.enforcement_rule, /"off" -> JAMAIS de lecture seule/);
  assert.match(tok.enforcement_rule, /absente .* traitee comme "off"/);
  assert.match(tok.enforcement_rule, /aucun vecteur modifie/);
  assert.deepEqual(S.EntitlementsView.properties.enforcement.enum, ['off', 'on']);
  assert.ok(S.EntitlementsView.required.includes('enforcement'));
  const { enforcement, ...sans } = entitlements();
  assert.equal(V.valid(sans, schema('EntitlementsView')), false, 'enforcement obligatoire dans la vue');
  assert.equal(V.valid(entitlements({ enforcement: 'maybe' }), schema('EntitlementsView')), false, 'valeur fermee');
  assert.deepEqual(V.errors(entitlements({ enforcement: 'off' }), schema('EntitlementsView')), []);
  for (const c of [...VEC.state, ...VEC.per_farm]) assert.ok(!('enforcement' in c), `${c.name} : les vecteurs ne lisent pas enforcement`);
});

test('essai (revue m5) : sources alignees sur le code (email_verify, otp_verify, me_trial) ; confirmation explicite et login sans oracle cote site', () => {
  const t = F['x-trial-start'];
  assert.deepEqual(t.triggers.map((x) => x.source), ['email_verify', 'otp_verify', 'me_trial']);
  assert.match(t.sources, /trial_grants\.source/);
  assert.match(F['x-signup-routes'].one_link_per_request, /Chaque demande a son propre lien/);
  assert.match(F['x-signup-routes'].one_link_per_request, /mot de passe/);
  assert.match(F['x-public-page'].after_signup, /AUTH-SIGNUP-PASSWORD/);
  assert.match(F['x-register-rate-limits'].per_email, /OPS-02/);
  assert.match(F['x-signup-routes'].login_pending, /401 identique/);
  assert.match(F['x-public-page'].after_signup, /action apercu/);
  assert.match(F['x-public-page'].after_signup, /jamais de confirmation sans clic/);
  assert.match(F['x-public-page'].login_errors, /AUTH-EMAIL-UNVERIFIED/);
  assert.match(F['x-public-page'].login_errors, /sans bouton de renvoi/);
});

test('contre-revue (BB-01 amende) : essai_indisponible porte un reason, un poivre absent leve une erreur que la creation de compte rattrape', () => {
  const t = F['x-trial-start'];
  for (const r of ['pays_sans_essai', 'aucun_identifiant_prouve', 'compte_inconnu', 'fenetre_impossible']) assert.match(t.outcomes.essai_indisponible, new RegExp(r));
  assert.match(t.errors, /LEVE une erreur d'exploitation \(jamais une issue\)/);
  assert.match(t.errors, /creent le compte SANS essai/);
  assert.match(t.errors, /500 SERVER_ERROR/);
  const rows = readFileSync(resolve(ROOT, 'docs/plan/lots/P1.4.md'), 'utf8').split(/\r?\n/);
  const row = (id) => rows.find((l) => l.startsWith(`| ${id} |`));
  assert.match(row('BB-01'), /amendement/);
  assert.match(row('BE-09'), /amendement `reason`/);
  assert.match(row('BE-MDP-07'), /rattrapee dans `email\/verify`/);
  assert.match(row('BE-02'), /rattrapee dans `otp\/verify`/);
});

test('accuse d affichage du preavis : POST /v1/me/purge-notice/seen, 204 toujours, compte du jeton, aucun oracle, permis en lecture seule', () => {
  const op = F.paths['/v1/me/purge-notice/seen'].post;
  assert.deepEqual(op.security, [{ bearer: [] }]);
  assert.deepEqual(Object.keys(op.responses).sort(), ['204', '401', '422', '429']);
  assert.equal(op.responses['404'], undefined, 'aucun 404 : pas d oracle');
  assert.match(op.description, /TOUJOURS du jeton, jamais du corps/);
  assert.match(op.description, /WHERE run_id = :run_id AND user_id = <compte du jeton> AND notice_app_at IS NULL/);
  assert.match(op.description, /aucun effet, meme reponse/);
  assert.match(op.description, /X-RF-Replay/);
  assert.deepEqual(V.errors({ run_id: UUID }, schema('PurgeNoticeSeenDto')), []);
  assert.equal(V.valid({ run_id: UUID, user_id: UUID }, schema('PurgeNoticeSeenDto')), false, 'jamais de compte dans le corps');
  assert.ok(pol.allowed_writes.some((w) => w.method === 'POST' && w.path === '/v1/me/purge-notice/seen'));
  const rows = readFileSync(resolve(ROOT, 'docs/plan/lots/P1.4.md'), 'utf8').split(/\r?\n/);
  assert.match(rows.find((l) => l.startsWith('| ME-04 |')), /X-RF-Replay/);
});

test('inscription fermee (Q-WEB-MDP-12, PO) : signup_open dans GET /v1/countries, page « L inscription ouvre bientot » avec formulaire de rappel, register 422 SIGNUP-CLOSED', () => {
  const c = schema('CountriesView');
  assert.ok(S.CountriesView.required.includes('signup_open'));
  assert.deepEqual(V.errors({ data: [], signup_open: false }, c), []);
  assert.equal(V.valid({ data: [] }, c), false, 'signup_open obligatoire');
  assert.match(F.paths['/v1/countries'].get.description, /signup_open/);
  const pc = F['x-public-page'].signup_closed;
  assert.match(pc, /L'inscription ouvre bientot/);
  assert.match(pc, /POST \/v1\/leads/);
  assert.match(pc, /SIGNUP-CLOSED/);
  const A2 = readJson('docs/contracts/auth-mot-de-passe.openapi.json');
  const reg = A2.paths['/v1/auth/register'].post;
  const refs = JSON.stringify(reg.responses['422']);
  assert.match(refs, /SignupClosedErrorView/);
  assert.equal(A2.components.schemas.SignupClosedErrorView.properties.error.properties.details.properties.rule.const, 'SIGNUP-CLOSED');
  assert.match(A2.components.schemas.SignupClosedErrorView.description, /AVANT la validation, tout compteur et tout hachage/);
  assert.match(reg.description, /pour TOUT corps/);
  assert.equal(reg.responses['503'], undefined, 'aucun code nouveau');
});

