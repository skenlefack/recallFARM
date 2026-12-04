// Q-02 : regles R1-R9 d'ADR-017 (D2) que le schema ne peut pas exprimer, sur le modele NOKASH et des mutations.
// L'oracle (lib/model-rules.mjs) est la specification executable ; en vague 2 le meme jeu de cas est rejoue contre
// connector.validation.ts (I-06, "test de contrat schema = validateur") : voir README, section « a brancher ».
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSchemas } from './lib/schema-validator.mjs';
import { checkModelRules, redirectAllowed, CODES } from './lib/model-rules.mjs';

const S = loadSchemas();
const model = () => structuredClone(S.nokash);
const CONFIG = { allowedHosts: ['api.nokash.app'], envAllowlist: [], importedEnv: [], secretValues: {} };
const rules = (m, cfg = CONFIG) => checkModelRules(m, cfg);
const only = (list, rule) => list.filter((v) => v.rule === rule);

test('positif : le modele NOKASH ne viole aucune des regles R1-R9', () => {
  assert.deepEqual(rules(model()), []);
});

test('positif : le modele NOKASH est aussi conforme au schema (les deux contrats tiennent ensemble)', () => {
  assert.deepEqual(S.modeleValidator.errors(model()), []);
});

test('R1 : ${env:JWT_ACCESS_SECRET} refuse (variable ni declaree par le modele ni dans la liste blanche)', () => {
  const m = model();
  m.descriptor.inbound_auth.secret = '${env:JWT_ACCESS_SECRET}';
  const v = only(rules(m), 'R1');
  assert.equal(v.length, 1);
  assert.equal(v[0].code, 'PAY-AGG-ENV-FORBIDDEN');
  assert.equal(v[0].path, 'inbound_auth.secret');
});
test('R1 : variantes de l\'attaque (DATABASE_URL, PATH, majuscules/minuscules, a un chemin de secret ou non) refusees', () => {
  for (const name of ['DATABASE_URL', 'PATH', 'JWT_REFRESH_SECRET', 'NOKASH', 'NOKASHX_KEY']) {
    const m = model();
    m.descriptor.payment.initiate.sign.secret = `\${env:${name}}`;
    assert.equal(only(rules(m), 'R1').length, 1, name);
  }
});
test('R1 : variable couverte par PAYMENT_ENV_ALLOWLIST (NOKASH_*) admise, meme non declaree par fields[].env', () => {
  const m = model();
  m.descriptor.inbound_auth.secret = '${env:NOKASH_AUTRE_CLE}';
  assert.equal(only(rules(m, CONFIG), 'R1').length, 1);
  assert.equal(only(rules(m, { ...CONFIG, envAllowlist: ['NOKASH_*'] }), 'R1').length, 0);
});

test('R2 : un litteral a un chemin de secret_paths est refuse', () => {
  const m = model();
  m.descriptor.payment.initiate.body.i_space_key = 'cle-litterale-0123456789';
  const v = only(rules(m), 'R2');
  assert.equal(v.length >= 1, true);
  assert.equal(v[0].code, 'PAY-AGG-LITERAL-SECRET');
});

test('R3 : une valeur de secret (>= 16 caracteres) retrouvee telle quelle ou comme jeton du descripteur est refusee', () => {
  const secret = 'Zx9QpLmN2vBcT7wA';
  const cfg = { ...CONFIG, secretValues: { i_space_key: secret } };
  let m = model();
  m.descriptor.payment.probe.url = `/transaction-options/payin?country={{country}}&k=${secret}`;
  assert.equal(only(rules(m, cfg), 'R3').length, 1, 'jeton dans une URL');
  m = model();
  m.descriptor.label = secret;
  assert.equal(only(rules(m, cfg), 'R3').length, 1, 'valeur entiere');
  m = model();
  assert.equal(only(rules(m, cfg), 'R3').length, 0, 'modele propre');
});
test('R3 : pas d\'oracle sur les secrets courts (< 16 caracteres) ni de refus par sous-chaine', () => {
  const m = model();
  m.descriptor.label = 'NOKASH';
  assert.equal(only(rules(m, { ...CONFIG, secretValues: { court: 'NOKASH' } }), 'R3').length, 0);
  const m2 = model();
  m2.descriptor.label = 'prefixe Zx9QpLmN2vBcT7wA';
  assert.equal(only(rules(m2, { ...CONFIG, secretValues: { x: 'Zx9QpLmN2vBcT7wAsuite' } }), 'R3').length, 0, 'sous-chaine : pas de refus');
});

test('R4 : URL http, hote hors liste et 169.254.169.254 refuses ; hote de la liste admis', () => {
  for (const [path, url] of [
    ['payment.initiate.url', 'http://api.nokash.app/trans'],
    ['payment.status.url', 'https://169.254.169.254/latest/meta-data/'],
    ['payment.status.url', 'http://169.254.169.254/latest/meta-data/'],
    ['base_url', 'https://evil.example/lapas-on-trans'],
    ['payment.balance.url', 'https://api.nokash.app@evil.example/x'],
    ['payment.probe.url', '//evil.example/x'],
    ['payment.probe.url', 'https://localhost/x'],
    ['payment.probe.url', 'https://127.0.0.1/x'],
    ['payment.probe.url', 'https://[::1]/x'],
  ]) {
    const m = model();
    const segs = path.split('.');
    const last = segs.pop();
    segs.reduce((o, k) => o[k], m.descriptor)[last] = url;
    const v = only(rules(m), 'R4');
    assert.ok(v.length >= 1, `${url} doit etre refuse`);
    assert.equal(v[0].code, 'PAY-AGG-HOST');
  }
  const m = model();
  m.descriptor.payment.status.url = 'https://api.nokash.app/trans/611/status-request';
  assert.equal(only(rules(m), 'R4').length, 0);
});

test('R5 : un chemin lu par le rappel mais absent d\'une variante signee est refuse', () => {
  const m = model();
  m.descriptor.inbound_auth.variants[1].fields = ['id', 'orderId', 'status', 'user_name']; // retire amount
  const v = only(rules(m), 'R5');
  assert.equal(v.length, 1);
  assert.match(v[0].detail, /amount/);
  const m2 = model();
  m2.descriptor.inbound_auth.variants[0].fields = ['id', 'amount', 'orderId', 'phone']; // retire status
  assert.match(only(rules(m2), 'R5')[0].detail, /status/);
});

test('R6 : apres import du secret, ${env:} n\'est plus admis pour lui (aucun repli sur l\'environnement)', () => {
  const v = only(rules(model(), { ...CONFIG, importedEnv: ['NOKASH_I_SPACE_KEY'] }), 'R6');
  assert.ok(v.length >= 3, 'tous les emplacements de NOKASH_I_SPACE_KEY');
  assert.ok(v.every((x) => x.detail === 'NOKASH_I_SPACE_KEY'));
  const apres = model();
  JSON.parse(JSON.stringify(apres), (k, val) => val);
  const rewritten = JSON.parse(JSON.stringify(apres).replaceAll('${env:NOKASH_I_SPACE_KEY}', '${secret:i_space_key}'));
  assert.equal(only(rules(rewritten, { ...CONFIG, importedEnv: ['NOKASH_I_SPACE_KEY'] }), 'R6').length, 0);
});

test('R7 : redirect_url sans redirect_hosts refuse ; a l\'execution, https et hote de la liste seulement', () => {
  const m = model();
  delete m.descriptor.redirect_hosts;
  assert.equal(only(rules(m), 'R7').length, 1);
  const hosts = ['api.nokash.app'];
  assert.equal(redirectAllowed('https://api.nokash.app/pay/abc', hosts), true);
  for (const bad of ['http://api.nokash.app/pay', 'https://evil.example/pay', 'https://api.nokash.app.evil.example/', 'javascript:alert(1)', '', null, undefined]) {
    assert.equal(redirectAllowed(bad, hosts), false, String(bad));
  }
});

test('R8 : failover true refuse a toute profondeur', () => {
  let m = model();
  m.descriptor.payment.initiate.outcome.rules[1].failover = true;
  assert.equal(only(rules(m), 'R8').length, 1);
  m = model();
  m.descriptor.payment.methods.carte.initiate.failover = true;
  assert.equal(only(rules(m), 'R8').length, 1);
  m = model();
  m.descriptor.payment.initiate.outcome.rules[1].failover = false;
  assert.equal(only(rules(m), 'R8').length, 0);
});

test('R9 : ${secret:} / ${env:} hors des chemins secret_paths refuse (ex. dans ?country= d\'une sonde)', () => {
  let m = model();
  m.descriptor.payment.probe.url = '/transaction-options/payin?country=${secret:i_space_key}';
  let v = only(rules(m), 'R9');
  assert.equal(v.length, 1);
  assert.equal(v[0].code, 'PAY-AGG-SECRET-REF');
  assert.equal(v[0].path, 'payment.probe.url');
  m = model();
  m.descriptor.label = '${env:NOKASH_I_SPACE_KEY}';
  v = only(rules(m), 'R9');
  assert.equal(v.length, 1);
  m = model();
  m.descriptor.payment.status.body.transaction_id = '${secret:app_space_key}';
  assert.equal(only(rules(m), 'R9').length, 1);
});
test('R9 : une reference a un chemin secret_paths (chaine composee comprise : URL du solde) reste admise', () => {
  assert.equal(only(rules(model()), 'R9').length, 0);
  assert.ok(model().descriptor.payment.balance.url.includes('${env:NOKASH_I_SPACE_KEY}'));
});

test('les codes d\'erreur des regles sont ceux du fragment OpenAPI 0.4.0', async () => {
  const { readFileSync } = await import('node:fs');
  const { ROOT } = await import('./lib/schema-validator.mjs');
  const texte = readFileSync(`${ROOT}/docs/contracts/paiement-agregateurs.openapi.json`, 'utf8');
  for (const code of new Set(Object.values(CODES))) assert.ok(texte.includes(code), code);
});

test('R2 : une valeur faite de {{variables}} d\'execution ({{auth_code}} du solde NOKASH) n\'est pas un litteral ; un vrai litteral au meme emplacement l\'est', () => {
  const m = model();
  assert.equal(m.descriptor.payment.balance.headers['auth-code'], '{{auth_code}}');
  assert.equal(only(rules(m), 'R2').length, 0);
  m.descriptor.payment.balance.headers['auth-code'] = 'Bearer-litteral-0123456789';
  assert.equal(only(rules(m), 'R2').length, 1);
});

test('R3 : secret contenant - ou _ retrouve dans « Bearer <secret> », un parametre d\'URL ou une paire d\'en-tete : refuse ; sous-chaine : admise', () => {
  const secret = 'Zx9Q-pLmN_2vBcT7wA';
  const cfg = { ...CONFIG, secretValues: { cle: secret } };
  for (const valeur of [`Bearer ${secret}`, `k=${secret}&b=1`, `t=1,s=${secret}`, `/x?key=${secret}`, secret]) {
    const m = model();
    m.descriptor.label = valeur;
    assert.equal(only(rules(m, cfg), 'R3').length, 1, valeur);
  }
  const m = model();
  m.descriptor.label = `Bearer ${secret}xx`;
  assert.equal(only(rules(m, cfg), 'R3').length, 0, 'sous-chaine : pas de refus');
});
