// D-13 / ADR-020 : contrat du fragment docs/contracts/auth-mot-de-passe.openapi.json (0.1.0) : connexion par identifiant et mot de
// passe, inscription confirmee par lien e-mail, oubli et reinitialisation, changement connecte. Structure, routes publiques bornees
// (429), DTO stricts, aucun oracle d'existence de compte, politique et hachage, jetons de lien, sessions revoquees, commande
// d'exploitation accounts:password-link, deprecation des codes OTP, coherence avec apps/api/openapi.json et avec le code (AuthService.issue).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readJson, makeValidator, unknownKeywords, ROOT } from '../payment-aggregators/lib/schema-validator.mjs';

const F = readJson('docs/contracts/auth-mot-de-passe.openapi.json');
const API = readJson('apps/api/openapi.json');
const V = makeValidator(F);
const S = F.components.schemas;
const schema = (name) => ({ $ref: `#/components/schemas/${name}` });
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const OPS = Object.entries(F.paths).flatMap(([path, item]) =>
  Object.entries(item).filter(([m]) => METHODS.includes(m)).map(([method, op]) => ({ path, method, op })));
const label = ({ method, path }) => `${method.toUpperCase()} ${path}`;
const op = (path, method = 'post') => F.paths[path][method];
const NEW = OPS.filter((o) => !o.op['x-existing']);
const PUBLIC_NEW = NEW.filter((o) => o.path.startsWith('/v1/auth/'));
const UUID = '6f1c2a4e-8b3d-4c5e-9f70-1a2b3c4d5e6f';
const TOKEN = 'Q2hvaXNpcyB1biBub3V2ZWF1IG1vdCBkZSBwYXNzZQ0'; // 43 caracteres base64url
const POLICY = F['x-password-policy'];
const HASH = F['x-password-hashing'];
const LINKS = F['x-link-tokens'];
const LIMITS = F['x-rate-limits-auth'];

const register = (over = {}) => ({
  id: UUID,
  phone: '+237690000001',
  email: 'awa.eleveuse@example.org',
  password: 'cheval bleu du nord',
  full_name: 'Awa N.',
  locale: 'fr',
  consents: { cgu_confidentialite: { granted: true, text_version: '2026-11' }, messages_sms: { granted: false, text_version: '2026-11' } },
  ...over,
});

const errorsOf = (s) => (s.anyOf ?? [s]).map((x) => S[x.$ref.split('/').pop()]);
const ruleOf = (view) => {
  const r = view.properties.error.properties.details?.properties?.rule;
  return r?.const ?? r?.enum ?? null;
};
const responseSchema = (path, method, status) => op(path, method).responses[String(status)]?.content?.['application/json']?.schema;

test('structure : OpenAPI 3.1, version 0.4.1, operationId uniques, 10 operations dont 2 existantes', () => {
  assert.match(F.openapi, /^3\.1\./);
  assert.equal(F.info.version, '0.4.1');
  const ids = OPS.map((o) => o.op.operationId);
  assert.ok(ids.every(Boolean));
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual([...ids].sort(), [
    'Auth_forgotPassword', 'Auth_login', 'Auth_register', 'Auth_request', 'Auth_resendEmail', 'Auth_resetPassword', 'Auth_verify',
    'Auth_verifyEmail', 'Me_changeEmail', 'Me_changePassword',
  ]);
});

test('structure : tous les $ref sont internes et se resolvent (fragment fusionnable par openapi-fragments.ts)', () => {
  const refs = new Set();
  JSON.stringify(F, (k, v) => { if (k === '$ref') refs.add(v); return v; });
  assert.ok(refs.size > 10);
  for (const ref of refs) {
    assert.ok(ref.startsWith('#/components/schemas/'), `${ref} : seul #/components/schemas/ est fusionnable`);
    assert.ok(S[ref.split('/').pop()], ref);
  }
});

test('structure : le validateur de test connait tous les mots-cles des schemas (rien d ignore en silence)', () => {
  for (const [name, s] of Object.entries(S)) assert.deepEqual(unknownKeywords(s), [], name);
});

test('coherence avec apps/api/openapi.json : operations existantes presentes (meme operationId), nouvelles absentes ou conformes', () => {
  for (const o of OPS) {
    const existing = API.paths[o.path]?.[o.method];
    if (o.op['x-existing']) {
      assert.ok(existing, `${label(o)} doit exister dans apps/api/openapi.json`);
      assert.equal(existing.operationId, o.op.operationId, label(o));
      continue;
    }
    // Contrat d'abord : la route n'existe pas encore. Une fois implementee (BE-MDP-03 a 08) et le fragment branche dans
    // export-openapi.ts, elle doit porter le meme operationId et tous les statuts du fragment.
    if (!existing) continue;
    assert.equal(existing.operationId, o.op.operationId, label(o));
    for (const code of Object.keys(o.op.responses)) assert.ok(existing.responses?.[code], `${label(o)} ${code} absent de apps/api/openapi.json`);
  }
});

test('coherence avec apps/api/openapi.json : codes d erreur identiques (aucun code nouveau, regles dans details.rule)', () => {
  assert.deepEqual(S.ErrorDetailView.properties.code.enum, API.components.schemas.ErrorDetailView.properties.code.enum);
  for (const [name, s] of Object.entries(S)) {
    if (!name.endsWith('ErrorView') || name === 'ErrorView') continue;
    const code = s.properties.error.properties.code;
    for (const c of code.enum ?? [code.const]) assert.ok(API.components.schemas.ErrorDetailView.properties.code.enum.includes(c), `${name} : ${c}`);
    assert.ok(ruleOf(s), `${name} : details.rule obligatoire`);
  }
});

test('coherence avec le code : AuthTokensView a exactement les champs rendus par AuthService.issue (meme reponse que /otp/verify)', () => {
  const src = readFileSync(resolve(ROOT, 'apps/api/src/users/auth.service.ts'), 'utf8');
  const m = /async issue\(user: User(?:, persisted\?: SessionTokens)?\) \{[\s\S]*?return \{([^}]*)\};/.exec(src);
  assert.ok(m, 'AuthService.issue introuvable : mettre a jour ce test et le contrat ensemble');
  const keys = m[1].split(',').map((p) => p.split(':')[0].trim()).filter(Boolean).sort();
  assert.deepEqual(keys, [...S.AuthTokensView.required].sort());
  assert.deepEqual(Object.keys(S.AuthTokensView.properties).sort(), keys);
  assert.deepEqual(responseSchema('/v1/auth/login', 'post', 200), schema('AuthTokensView'));
  assert.deepEqual(responseSchema('/v1/auth/otp/verify', 'post', 200), schema('AuthTokensView'));
  assert.deepEqual(responseSchema('/v1/me/password', 'post', 200), schema('AuthTokensView'));
});

test('securite : routes /v1/auth publiques et bornees (429 avec retry_after_s) ; /v1/me exige un jeton', () => {
  for (const o of NEW) {
    assert.ok(o.op.responses['429'], `${label(o)} 429`);
    for (const view of errorsOf(o.op.responses['429'].content['application/json'].schema)) {
      assert.ok(view.properties.error.properties.details.required.includes('retry_after_s'), `${label(o)} retry_after_s`);
    }
    assert.ok(o.op['x-rate-limits'] && Object.keys(o.op['x-rate-limits']).length >= 1, `${label(o)} x-rate-limits`);
    if (o.path.startsWith('/v1/auth/')) assert.deepEqual(o.op.security, [], `${label(o)} publique`);
    else {
      assert.deepEqual(o.op.security, [{ bearer: [] }], label(o));
      assert.ok(o.op.responses['401'], `${label(o)} 401`);
    }
  }
});

test('aucun oracle : register, forgot, resend et me/email rendent un seul 202 de forme et valeurs fixes', () => {
  for (const [path, view] of [['/v1/auth/register', 'RegisterAcceptedView'], ['/v1/auth/password/forgot', 'SentView'], ['/v1/auth/email/resend', 'SentView'], ['/v1/me/email', 'SentView']]) {
    const o = op(path);
    const ok = Object.keys(o.responses).filter((c) => c.startsWith('2'));
    assert.deepEqual(ok, ['202'], `${path} : un seul statut de succes`);
    assert.deepEqual(responseSchema(path, 'post', 202), schema(view), path);
    assert.match(o.description, /identique|meme forme/i, `${path} : la description dit que la reponse est identique`);
  }
  assert.deepEqual(S.SentView.properties.sent, { const: true, description: S.SentView.properties.sent.description });
  assert.equal(S.RegisterAcceptedView.properties.status.const, 'lien_envoye');
  // Aucune vue de succes publique ne porte un champ qui dirait si un compte, une adresse ou un mot de passe existe.
  const leak = /exist|known|found|registered|has_|account|user|email|phone/i;
  for (const o of PUBLIC_NEW) {
    for (const [code, r] of Object.entries(o.op.responses)) {
      if (!code.startsWith('2')) continue;
      const ref = r.content?.['application/json']?.schema?.$ref;
      if (!ref || ref.endsWith('/AuthTokensView')) continue;
      for (const p of Object.keys(S[ref.split('/').pop()].properties)) assert.doesNotMatch(p, leak, `${label(o)} ${code} : champ ${p}`);
    }
  }
});

test('aucun oracle : login rend une seule erreur 401 (compte inconnu, mot de passe faux, compte sans mot de passe)', () => {
  const o = op('/v1/auth/login');
  assert.deepEqual(responseSchema('/v1/auth/login', 'post', 401), schema('InvalidCredentialsErrorView'));
  assert.equal(ruleOf(S.InvalidCredentialsErrorView), 'AUTH-INVALID-CREDENTIALS');
  assert.match(o.description, /sans mot de passe/);
  assert.match(o.description, /inconnu/);
  // 403 seulement apres un mot de passe juste.
  const r403 = errorsOf(responseSchema('/v1/auth/login', 'post', 403)).map(ruleOf).sort();
  assert.deepEqual(r403, ['AUTH-ACCOUNT-INACTIVE', 'AUTH-EMAIL-UNVERIFIED']);
  assert.match(o.responses['403'].description, /mot de passe juste/);
  assert.deepEqual(errorsOf(responseSchema('/v1/auth/login', 'post', 429)).map(ruleOf).flat().sort(), ['AUTH-BUSY', 'AUTH-RATE']);
});

test('DTO stricts : aucun champ inconnu, identifiant = E.164 ou adresse, mot de passe de connexion non soumis a la politique', () => {
  for (const [name, s] of Object.entries(S)) if (name.endsWith('Dto')) assert.equal(s.additionalProperties, false, name);
  const login = schema('LoginDto');
  assert.ok(V.valid({ identifier: '+237690000001', password: 'x' }, login), 'un ancien mot de passe court reste verifiable (401, pas 422)');
  assert.ok(V.valid({ identifier: 'awa@example.org', password: 'cheval bleu du nord' }, login));
  assert.ok(!V.valid({ identifier: '690000001', password: 'cheval bleu du nord' }, login), 'numero sans indicatif : 422 (aucun pays suppose)');
  assert.ok(!V.valid({ identifier: 'awa@example.org', password: '' }, login));
  assert.ok(!V.valid({ identifier: 'awa@example.org', password: 'p'.repeat(129) }, login));
  assert.ok(!V.valid({ identifier: 'awa@example.org', password: 'cheval bleu du nord', remember: true }, login));
  assert.ok(V.valid(register(), schema('RegisterDto')), V.errors(register(), schema('RegisterDto')).join(' ; '));
  assert.ok(!V.valid(register({ password: 'court' }), schema('RegisterDto')));
  assert.ok(!V.valid(register({ id: 'pas-un-uuid' }), schema('RegisterDto')));
  assert.ok(!V.valid(register({ consents: { cgu_confidentialite: { granted: false, text_version: '2026-11' } } }), schema('RegisterDto')), 'CGU obligatoires');
  const { password: _p, ...noPassword } = register();
  assert.ok(!V.valid(noPassword, schema('RegisterDto')));
  assert.ok(V.valid({ token: TOKEN, password: 'cheval bleu du nord' }, schema('PasswordResetDto')));
  assert.ok(V.valid({ new_password: 'cheval bleu du nord' }, schema('ChangePasswordDto')), 'premier mot de passe : ancien absent');
  assert.ok(V.valid({ current_password: 'ancien', new_password: 'cheval bleu du nord' }, schema('ChangePasswordDto')));
  assert.ok(V.valid({ email: 'awa@example.org' }, schema('ChangeEmailDto')));
});

test('politique (ADR-020 P) : 8 a 128 caracteres, NFKC, sans regle de composition ni expiration, raisons fermees', () => {
  assert.equal(POLICY.min_length, 8);
  assert.equal(POLICY.max_length, 128);
  assert.ok(POLICY.max_bytes >= 4 * POLICY.max_length && POLICY.max_bytes <= 1024);
  assert.equal(POLICY.normalisation, 'NFKC');
  assert.equal(POLICY.composition_rules, false);
  assert.equal(POLICY.expiry, false);
  assert.equal(POLICY.truncation, false);
  assert.equal(POLICY.denylist, 'mots-de-passe-courants.json');
  assert.deepEqual(POLICY.reasons, ['too_short', 'too_long', 'too_common', 'contains_identifier']);
  for (const name of ['PasswordString']) {
    assert.equal(S[name].minLength, POLICY.min_length, name);
    assert.equal(S[name].maxLength, POLICY.max_length, name);
    assert.equal(S[name].writeOnly, true, name);
    assert.equal(S[name].pattern, undefined, `${name} : aucune regle de composition`);
  }
  assert.deepEqual(S.PasswordPolicyErrorView.properties.error.properties.details.properties.reason.enum, POLICY.reasons);
  assert.equal(ruleOf(S.PasswordPolicyErrorView), 'AUTH-PASSWORD-POLICY');
  for (const p of ['/v1/auth/register', '/v1/auth/password/reset', '/v1/me/password']) {
    assert.ok(errorsOf(responseSchema(p, 'post', 422)).includes(S.PasswordPolicyErrorView), `${p} : 422 AUTH-PASSWORD-POLICY`);
  }
});

test('hachage (ADR-020 H) : scrypt de Node, parametres OWASP, memoire bornee, format versionne, re-hachage, haché factice', () => {
  assert.equal(HASH.algorithm, 'scrypt');
  assert.equal(HASH.dependency, 'node:crypto');
  assert.ok(HASH.ln >= 15 && HASH.ln <= 17, 'N entre 2^15 et 2^17');
  assert.equal(HASH.r, 8);
  // Equivalences OWASP pour r = 8 : 2^17/p1, 2^16/p2, 2^15/p3 ; on exige au moins le cout de 2^15 x 3.
  assert.ok(2 ** HASH.ln * HASH.p >= 2 ** 15 * 3, 'cout CPU au moins celui de N=2^15, p=3');
  const mem = 128 * 2 ** HASH.ln * HASH.r;
  assert.ok(mem < HASH.maxmem_bytes, 'maxmem explicite au-dessus du besoin (le defaut de Node est 32 Mio, exactement le besoin de 2^15)');
  assert.ok(HASH.maxmem_bytes <= 256 * 2 ** 20);
  assert.ok(HASH.salt_bytes >= 16);
  assert.ok(HASH.key_bytes >= 32);
  assert.equal(HASH.compare, 'timingSafeEqual');
  assert.equal(HASH.rehash_on_login, true);
  assert.equal(HASH.dummy_hash_for_unknown, true);
  assert.equal(HASH.input, 'NFKC');
  assert.match('$scrypt$v=1$ln=15,r=8,p=3$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', new RegExp(HASH.format_pattern));
  assert.ok(HASH.concurrency.per_process >= 1 && HASH.concurrency.queue >= 1);
  assert.equal(HASH.concurrency.overflow_rule, 'AUTH-BUSY');
});

test('jetons de lien (ADR-020 J) : >= 32 octets, haches, usage unique, durees bornees, jeton dans le fragment d URL', () => {
  assert.ok(LINKS.entropy_bytes >= 32);
  assert.equal(LINKS.encoding, 'base64url');
  assert.equal(LINKS.storage, 'sha256');
  assert.equal(LINKS.single_use, true);
  assert.equal(LINKS.revoke_previous_same_purpose, true);
  assert.ok(LINKS.ttl_s.email_verify <= 24 * 3600);
  assert.ok(LINKS.ttl_s.password_reset_email <= 3600);
  assert.equal(LINKS.ttl_s.password_reset_operator_default, 30 * 60);
  assert.ok(LINKS.ttl_s.password_reset_operator_max <= 3600);
  assert.ok(LINKS.ttl_s.password_reset_operator_min >= 5 * 60);
  for (const [k, page] of Object.entries(LINKS.pages)) {
    assert.match(page, /^\{PUBLIC_APP_URL\}\/[a-z/-]+#t=\{token\}$/, `${k} : jeton dans le fragment, jamais en requete`);
  }
  assert.equal(LINKS.session_on_verify, false, 'un clic (ou un scanner de liens) n ouvre jamais de session');
  const dto = schema('EmailVerifyDto');
  assert.ok(V.valid({ token: TOKEN, action: 'apercu' }, dto));
  assert.ok(!V.valid({ token: TOKEN }, dto), 'action obligatoire (revue M2)');
  assert.ok(!V.valid({ token: TOKEN.slice(1), action: 'apercu' }, dto));
  assert.ok(!V.valid({ token: `${TOKEN.slice(1)}=`, action: 'apercu' }, dto));
  assert.ok(!V.valid({ token: `${TOKEN.slice(1)}/`, action: 'apercu' }, dto));
  assert.equal(ruleOf(S.LinkInvalidErrorView), 'AUTH-LINK-INVALID');
  assert.match(S.LinkInvalidErrorView.description, /inconnu.*expire.*utilise|une seule regle/i);
});

test('sessions (ADR-020 S) : reinitialisation et changement revoquent tout ; aucune session au clic du lien de confirmation', () => {
  const s = F['x-sessions'].on_password_change;
  for (const k of ['set_password_changed_at', 'revoke_all_refresh_tokens', 'reject_access_tokens_issued_before', 'revoke_other_reset_tokens', 'clear_login_limits', 'notify_email', 'audit']) {
    assert.equal(s[k], true, k);
  }
  assert.deepEqual(responseSchema('/v1/auth/password/reset', 'post', 200), schema('PasswordResetView'));
  assert.deepEqual(responseSchema('/v1/auth/email/verify', 'post', 200), { anyOf: [schema('EmailVerifiedView'), schema('LinkPreviewView')] });
  for (const v of ['PasswordResetView', 'EmailVerifiedView', 'LinkPreviewView']) {
    for (const p of Object.keys(S[v].properties)) assert.doesNotMatch(p, /token/, `${v} ne rend aucun jeton`);
  }
});

test('confirmation (0.2.0, ADR-018) : issue de l essai et dernier jour rendus sans session, essai par startTrial, numero deja inscrit refuse', () => {
  const V2 = schema('EmailVerifiedView');
  assert.deepEqual(S.EmailVerifiedView.properties.trial.enum, ['essai_demarre', 'essai_deja_utilise', 'essai_indisponible', null]);
  assert.deepEqual(V.errors({ status: 'compte_cree', trial: 'essai_demarre', trial_last_day: '2026-12-13' }, V2), []);
  assert.deepEqual(V.errors({ status: 'compte_cree', trial: 'essai_indisponible', trial_last_day: null }, V2), []);
  assert.equal(V.valid({ status: 'compte_cree', trial: 'essai_demarre', trial_last_day: '13/12/2026' }, V2), false, 'YYYY-MM-DD');
  assert.equal(V.valid({ status: 'compte_existant', trial: null }, V2), false, 'D-13 I-4');
  const d = op('/v1/auth/email/verify').description;
  assert.match(d, /startTrial/);
  assert.match(d, /inscription-essai\.openapi\.json#\/x-trial-start/);
  assert.match(d, /SIGNUP-PHONE-TAKEN/);
  assert.doesNotMatch(d, /Q-ESSAI-23\)/, 'Q-ESSAI-23 designe sur main l item restaure : Q-SEC01-02');
  assert.match(d, /Q-SEC01-02/);
  assert.match(op('/v1/auth/register')['x-rate-limits'].source, /inscription-essai\.openapi\.json#\/x-register-rate-limits/);
  assert.deepEqual(S.EmailVerifiedView.required, ['status', 'trial', 'trial_last_day'], 'm6 : trial_last_day obligatoire (nullable)');
  assert.match(S.LinkInvalidErrorView.description, /Si vous avez deja confirme, connectez-vous\./);
  assert.match(F['x-link-tokens'].email_verify_expiry, /min\(now \+ ttl_s\.email_verify, signup_requests\.expires_at\)/);
});

test('connexion et envois (revue A-1, A-8, m3, m10) : compte du site connecte, demande en attente jamais, forgot vers une adresse verifiee', () => {
  const l = op('/v1/auth/login').description;
  assert.match(l, /email_verified_at OU phone_verified_at/);
  assert.match(l, /JAMAIS de session/);
  assert.match(l, /auth-password\.service\.ts/);
  const r = op('/v1/auth/register').description;
  assert.match(r, /VERIFIEE sur un compte \(e-mail auth_account_exists/);
  assert.match(r, /non verifiee sur un autre compte : le lien est envoye/);
  assert.match(r, /Chaque demande a son propre lien/);
  assert.match(r, /ne revoque jamais le lien d une autre/);
  assert.match(r, /hors de la requete/);
  assert.match(r, /422 VALIDATION_ERROR avant tout compteur/);
  assert.match(op('/v1/auth/email/verify').description, /users_email_lower_uq -> 409 SIGNUP-EMAIL-TAKEN/);
});

test('migration 028 (revue B-1, A-9, m1, m2, m9) : reversible sans perte, empreintes nullables bornees, copies jamais ecrasees, proprietaire donnees-interop', () => {
  const m = F['x-data'].migration_028;
  assert.equal(m.name, '1761500000028-SignupPassword');
  assert.match(m.owner, /donnees-interop \(tache DI-03\)/);
  assert.match(m.owner, /signup-trial\.ts/);
  assert.match(m.up, /password_hash text NULL/);
  assert.ok(m.up.includes("'^\\$[a-z0-9-]+\\$'"), 'm1 : meme motif que users_password_hash_format_ck (025)');
  assert.match(m.up, /phone_hmac et email_hmac DROP NOT NULL/);
  assert.match(m.up, /num_nonnulls\(phone_hmac, email_hmac\) >= 1/);
  assert.match(m.up, /UNIQUE .*gardes/);
  assert.match(m.up, /seuls id encore presents/);
  assert.match(m.down, /refuse .* existe deja/);
  assert.match(m.down, /expires_at > now\(\)/);
  assert.match(m.down, /rf_backup_password\.signup_requests_password/);
  assert.match(m.down, /rf_backup_trial\.trial_grants_partial/);
  assert.match(m.down, /jamais une sentinelle commune/);
  assert.match(m.down, /SET NOT NULL/);
  assert.match(m.down, /Aucune perte/);
  assert.match(m.indexes, /aucun nouvel index/);
  assert.match(m.unchanged, /gardees et inutilisees/);
  for (const k of ['up, down, up', 'deux cycles', 'demande expiree', 'sans phone_hmac', 'copie preexistante', '23514']) assert.ok(m.test.includes(k), k);
});

test('limites (ADR-020 L) : AUTH-L01 a L09, cles independantes de l existence du compte, verrou jamais au-dela de 60 min', () => {
  for (let i = 1; i <= 9; i++) assert.ok(LIMITS[`AUTH-L0${i}`], `AUTH-L0${i}`);
  assert.ok(LIMITS.max_lock_minutes <= 60);
  assert.deepEqual(LIMITS['AUTH-L02'].lock_minutes, [15, 30, 60]);
  assert.ok(Math.max(...LIMITS['AUTH-L02'].lock_minutes) <= LIMITS.max_lock_minutes);
  assert.equal(LIMITS.keys, 'hmac_of_normalised_identifier');
  assert.equal(LIMITS.depends_on_account_existence, false);
  assert.equal(LIMITS.checked_before_hashing, true);
  assert.equal(LIMITS.cleared_by_password_reset, true);
  assert.match(op('/v1/auth/login')['x-rate-limits'].per_identifier, /AUTH-L02/);
  assert.match(op('/v1/auth/register')['x-rate-limits'].source, /SIG-L01/);
});

test('commande accounts:password-link (ADR-020 O) : simulation par defaut, --execute --operator, audit, codes 0/64/2/1, lien affiche une fois', () => {
  const c = F['x-operations']['accounts:password-link'];
  assert.equal(c.dry_run_default, true);
  assert.equal(c.operator_required_with_execute, true);
  assert.deepEqual(Object.keys(c.exit_codes).sort(), ['0', '1', '2', '64']);
  assert.deepEqual(c.refusals.sort(), ['account_inactive', 'invalid_email', 'invalid_phone', 'no_account', 'not_platform_account']);
  assert.deepEqual(c.ttl_minutes, { min: 5, default: 30, max: 60 });
  assert.equal(c.link_output, 'stdout_once');
  assert.equal(c.token_in_audit, false);
  assert.equal(c.proves_email, false);
  assert.equal(c.scope, 'platform_roles');
  assert.deepEqual(c.identifier_options, ['--phone', '--email']);
  assert.match(c.usage, /--execute --operator/);
});

test('codes OTP (D-13) : operations existantes depreciees, conditions de retrait ecrites, canal e-mail coupe', () => {
  for (const p of ['/v1/auth/otp/request', '/v1/auth/otp/verify']) {
    assert.equal(op(p).deprecated, true, p);
    assert.equal(op(p)['x-existing'], true, p);
  }
  const d = F['x-otp-deprecation'];
  assert.ok(d.retire_when.length >= 3);
  assert.equal(d.retired_rule, 'AUTH-OTP-RETIRED');
  assert.match(d.email_channel, /OTP_EMAIL_ENABLED=false/);
  assert.match(d.unverified_phone, /jamais|identique/);
  assert.equal(ruleOf(S.OtpRetiredErrorView), 'AUTH-OTP-RETIRED');
});

test('e-mails : fr et en, lien dans les messages de lien, aucun code, aucune donnee personnelle envoyee au sous-traitant', () => {
  const E = F['x-emails'];
  for (const k of ['auth_email_verify', 'auth_email_change', 'auth_password_reset', 'auth_account_exists', 'auth_password_changed']) {
    for (const lang of ['fr', 'en']) {
      const t = E[k]?.[lang];
      assert.ok(t?.subject && t?.text, `${k}.${lang}`);
      assert.doesNotMatch(t.text, /\{\{(code|name|full_name|phone)\}\}/, `${k}.${lang}`);
    }
  }
  for (const k of ['auth_email_verify', 'auth_email_change', 'auth_password_reset']) for (const lang of ['fr', 'en']) assert.match(E[k][lang].text, /\{\{link\}\}/);
});

test('aucun pays dans les regles : ni indicatif, ni pays, ni devise, ni fuseau hors des exemples', () => {
  const offenders = [];
  const walk = (n, path) => {
    if (Array.isArray(n)) return n.forEach((x, i) => walk(x, `${path}/${i}`));
    if (n && typeof n === 'object') return Object.entries(n).forEach(([k, v]) => k !== 'example' && k !== 'examples' && walk(v, `${path}/${k}`));
    if (typeof n === 'string' && /\+237|Cameroun|FCFA|XAF|Africa\//.test(n)) offenders.push(path);
  };
  walk(F, '');
  assert.deepEqual(offenders, []);
});

test('donnees (ADR-020) : migration reversible sans perte, table serveur indexee sur ses cles de filtre', () => {
  const d = F['x-data'];
  assert.equal(d.reversible, true);
  assert.equal(d.down_keeps_data_in, 'rf_backup_password');
  assert.match(d.migrations.join(' '), /1761500000025-PasswordAuth/);
  assert.match(d.migrations.join(' '), /1761500000028-SignupPassword/);
  assert.match(d.depends_on.join(' '), /1761500000026-TrialAccountColumns/);
  assert.match(d.depends_on.join(' '), /1761500000027-SignupTrialTables/);
  for (const m of d.depends_on) assert.match(m, /pour 028 \(phase site\)/, m); // 025 ne depend que du schema de main (Q-MDP-08)
  // A-02 point 10 : aucune migration citee sous un numero anterieur a 025 (deja en production)
  for (const m of [...d.migrations, ...d.depends_on]) assert.ok(Number(m.slice(0, 13)) >= 1761500000025, m);
  const t = d.tables.auth_link_tokens;
  assert.equal(t.synchronised, false);
  for (const idx of ['token_hash UNIQUE', '(user_id, purpose) WHERE consumed_at IS NULL AND revoked_at IS NULL', '(expires_at)']) assert.ok(t.indexes.includes(idx), idx);
  for (const c of ['password_hash', 'password_changed_at', 'phone_verified_at']) assert.ok(d.users_columns.includes(c), c);
});

test('mot de passe oublie (Q-MDP-18, PO 2026-12-08) : adresse verifiee, ou non verifiee pour un compte d avant P1.4 tant que personne d autre ne l a prouvee ; 202 identique', () => {
  const o = op('/v1/auth/password/forgot');
  const d = o.description;
  assert.match(d, /Q-MDP-18/);
  assert.match(d, /\(a\) email_verified_at est non nul, OU \(b\) .*users\.created_at < SIGNUP_CUTOVER_AT/);
  assert.match(d, /register n est ouvert que si SIGNUP_CUTOVER_AT est pose et deja passe/, 'marqueur robuste : aucun compte du site avant la bascule');
  assert.match(d, /absente ou illisible : aucun compte n est « d avant »/, 'echec ferme');
  assert.match(d, /jamais modifie/);
  assert.match(d, /Marqueurs ecartes : ligne signup_requests/);
  assert.match(d, /users\.email = NULL/, 'adresse retiree a la preuve par un autre');
  assert.match(d, /liens password_reset ouverts sont revoques/);
  assert.match(d, /Reponse identique dans tous les cas/);
  assert.match(d, /adresse non eligible/);
  assert.deepEqual(Object.keys(o.responses).filter((c) => c.startsWith('2')), ['202']);
  assert.match(op('/v1/auth/email/verify').description, /liens password_reset ouverts sont revoques/);
});

test('revue B2 : une demande d inscription en attente ne change jamais la reponse de login (401 identique, meme travail) ; 403 AUTH-EMAIL-UNVERIFIED reserve aux comptes existants', () => {
  const l = op('/v1/auth/login');
  assert.match(l.description, /jamais le hache d une demande d inscription en attente/);
  assert.match(l.description, /ne change JAMAIS la reponse : 401 AUTH-INVALID-CREDENTIALS identique/);
  assert.doesNotMatch(l.description, /403 AUTH-EMAIL-UNVERIFIED \(proposer email\/resend\)/);
  assert.match(l.responses['403'].description, /Jamais pour une demande d inscription en attente/);
  assert.match(S.EmailUnverifiedErrorView.description, /compte EXISTANT/);
  assert.doesNotMatch(S.EmailUnverifiedErrorView.description, /proposer POST \/v1\/auth\/email\/resend/);
});

test('revues M2, A-1, A-2, n1 a n4 : un lien par demande, confirmer exige le mot de passe, apercu sans consommation, masque strict, discriminant ecrit', () => {
  const rs = op('/v1/auth/email/resend').description;
  assert.match(rs, /CHAQUE demande vivante/);
  assert.match(rs, /au plus les 3 plus recentes/);
  const dto = schema('EmailVerifyDto');
  assert.deepEqual(S.EmailVerifyDto.properties.action.enum, ['apercu', 'confirmer', 'refuser']);
  assert.ok(S.EmailVerifyDto.required.includes('action'));
  assert.ok(V.valid({ token: TOKEN, action: 'confirmer', password: 'cheval bleu du nord' }, dto));
  assert.equal(V.valid({ token: TOKEN, action: 'confirmer' }, dto), false, 'A-1 : confirmer sans mot de passe refuse');
  assert.equal(V.valid({ token: TOKEN, action: 'apercu', password: 'x' }, dto), false, 'mot de passe interdit pour apercu');
  assert.equal(V.valid({ token: TOKEN, action: 'refuser', password: 'x' }, dto), false, 'mot de passe interdit pour refuser');
  assert.ok(V.valid({ token: TOKEN, action: 'refuser' }, dto));
  const v = op('/v1/auth/email/verify');
  assert.equal(ruleOf(S.SignupPasswordErrorView), 'AUTH-SIGNUP-PASSWORD');
  assert.deepEqual(responseSchema('/v1/auth/email/verify', 'post', 403), schema('SignupPasswordErrorView'));
  assert.match(S.SignupPasswordErrorView.description, /n est PAS consomme/);
  assert.match(S.SignupPasswordErrorView.description, /5 echecs revoquent le lien/);
  const pv = schema('LinkPreviewView');
  const ok = { purpose: 'inscription', phone_masked: '+237 ••• ••• •01', name_initial: 'A', requested_at: '2026-12-08T10:02:00.000Z' };
  assert.deepEqual(V.errors(ok, pv), []);
  assert.equal(S.LinkPreviewView.properties.phone_masked.example, ok.phone_masked);
  for (const bad of ['+237690000001', '+237 690 000 001', '+237 6•• ••• •01', '+237 •01']) {
    assert.equal(V.valid({ ...ok, phone_masked: bad }, pv), bad === '+237 •01', `n2 : ${bad}`);
  }
  assert.ok(!('email' in S.LinkPreviewView.properties) && !('phone' in S.LinkPreviewView.properties), 'aucun identifiant en clair');
  const shared = Object.keys(S.LinkPreviewView.properties).filter((k) => k in S.EmailVerifiedView.properties);
  assert.deepEqual(shared, [], 'n4 : aucune propriete commune entre les deux vues de la reponse 200');
  assert.match(v.responses['200'].description, /Discriminant = action de la requete/);
  assert.match(v.description, /revue n3/);
  assert.match(v.description, /users\.email et email_verified_at du compte restent inchanges/);
  assert.ok(S.EmailVerifiedView.properties.status.enum.includes('demande_refusee'));
  assert.match(F['x-link-tokens'].page_behaviour, /jamais d envoi automatique de confirmer/);
  assert.match(F['x-link-tokens'].page_behaviour, /mot de passe saisi dans la page/);
  assert.match(v.description, /ne confirme jamais sans clic/);
  for (const lang of ['fr', 'en']) assert.doesNotMatch(F['x-emails'].auth_email_verify[lang].text, /phone/, 'aucun numero dans les e-mails (C02)');
});
