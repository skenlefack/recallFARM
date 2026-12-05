// Q-02 : contrat des schemas agregateur-descripteur / agregateur-modele (ADR-017, fragment 0.4.0) :
// validite, cas positifs, cas negatifs du SCHEMA. Les regles que le schema ne peut pas exprimer (R1, R3, R4 sur hote,
// R5, R9...) sont dans model-rules.contract.test.mjs.
// Lancer : node --test tests/contract/payment-aggregators/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSchemas, makeValidator } from './lib/schema-validator.mjs';
import { normalize } from './lib/model-rules.mjs';

const S = loadSchemas();
const clone = (x) => structuredClone(x);
const model = () => clone(S.nokash);
const desc = () => clone(S.nokash.descriptor);

const minimal = () => ({
  base_url: 'https://api.exemple-agregateur.test/v1',
  inbound_auth: { type: 'header', name: 'x-token', value: '${secret:webhook_token}' },
  payment: {
    initiate: { method: 'POST', url: '/pay', format: 'json', result: { ref: 'data.id' } },
    webhook: { status: 'status', status_map: { OK: 'confirme' }, amount_minor: 'amount' },
    methods: { mtn_momo: {} },
  },
});

const assertRefused = (errors, fragment) => {
  assert.ok(errors.length > 0, `refus attendu (${fragment})`);
  assert.ok(errors.some((e) => e.includes(fragment)), `erreur attendue contenant "${fragment}", obtenu :\n${errors.join('\n')}`);
};

test('les schemas sont bien formes : tous les $ref se resolvent et chaque mot-cle est connu du validateur', () => {
  // Le validateur leve sur un mot-cle inconnu et sur un $ref introuvable ; valider un document qui traverse tout
  // (NOKASH + minimal) ne couvre pas toutes les branches, donc on resout chaque $ref explicitement.
  const refs = [];
  JSON.stringify(S.descripteur, (k, v) => { if (k === '$ref') refs.push(['descripteur', v]); return v; });
  JSON.stringify(S.modele, (k, v) => { if (k === '$ref') refs.push(['modele', v]); return v; });
  assert.ok(refs.length > 20);
  for (const [doc, ref] of refs) {
    const [file, frag = ''] = ref.split('#');
    const root = file ? S.docs[file.split('/').pop()] : S.docs[`agregateur-${doc}.schema.json`];
    assert.ok(root, `document du $ref ${ref}`);
    let node = root;
    for (const p of frag.split('/').filter(Boolean)) node = node?.[p];
    assert.notEqual(node, undefined, `$ref ${ref} introuvable`);
  }
  // Chaque sous-schema est execute au moins une fois sur une valeur neutre : un mot-cle inconnu leverait.
  const v = makeValidator(S.descripteur, S.docs);
  for (const name of Object.keys(S.descripteur.$defs)) {
    assert.doesNotThrow(() => v.errors({}, { $ref: `#/$defs/${name}` }), `$defs/${name}`);
    assert.doesNotThrow(() => v.errors('x', { $ref: `#/$defs/${name}` }), `$defs/${name} (chaine)`);
  }
});

test('positif : modele NOKASH livre dans infra/providers/modeles est conforme au schema du modele', () => {
  assert.deepEqual(S.modeleValidator.errors(S.nokash), []);
});

test('positif : descripteur NOKASH conforme au schema du descripteur', () => {
  assert.deepEqual(S.descripteurValidator.errors(desc()), []);
});

test('positif : descripteur minimal (sans extension X1..X13) accepte', () => {
  assert.deepEqual(S.descripteurValidator.errors(minimal()), []);
});

test('negatif : montant du rappel et du statut exiges (webhook.amount_minor, status.result.amount_minor)', () => {
  const d = minimal();
  delete d.payment.webhook.amount_minor;
  assertRefused(S.descripteurValidator.errors(d), 'amount_minor');
  const n = desc();
  delete n.payment.status.result.amount_minor;
  assertRefused(S.descripteurValidator.errors(n), 'amount_minor');
});

test('positif : NOKASH declare trois variantes de moyen, la carte exige nom et courriel, pas les moyens mobiles', () => {
  const m = S.nokash.descriptor.payment.methods;
  assert.deepEqual(Object.keys(m).sort(), ['carte', 'mtn_momo', 'orange_money']);
  assert.deepEqual(m.carte.payer_fields.map((f) => f.name), ['payer_name', 'payer_email']);
  assert.equal(m.mtn_momo.payer_fields, undefined);
  assert.equal(m.orange_money.payer_fields, undefined);
});

// ---- R2 / secret en clair (le schema impose une reference aux emplacements de secret) ----
const CLAIR = '0123456789abcdef0123456789abcdef';
test('negatif R2 : secret en clair dans inbound_auth.secret refuse', () => {
  const d = desc();
  d.inbound_auth.secret = CLAIR;
  assertRefused(S.descripteurValidator.errors(d), '/inbound_auth');
});
test('negatif R2 : secret en clair dans sign.secret refuse', () => {
  const d = desc();
  d.payment.initiate.sign.secret = CLAIR;
  assertRefused(S.descripteurValidator.errors(d), 'sign/secret');
});
test('negatif R2 : secret en clair dans auth bearer / basic / oauth2 refuse', () => {
  for (const auth of [
    { type: 'bearer', token: CLAIR },
    { type: 'basic', username: 'u', password: CLAIR },
    { type: 'header', name: 'x-key', value: CLAIR },
    { type: 'oauth2_client_credentials', token_url: 'https://api.nokash.app/token', client_id: 'c', client_secret: CLAIR },
  ]) {
    const d = desc();
    d.auth = auth;
    assert.ok(S.descripteurValidator.errors(d).length > 0, `refus attendu pour ${auth.type}`);
  }
});
test('negatif R2 : reference mal formee refusee (espaces, majuscules cote secret, vide)', () => {
  for (const ref of ['${secret:}', '${secret:Cle Maitre}', '${ secret:x }', '${vault:x}', '$secret:x', '${env:minuscule}']) {
    const d = desc();
    d.inbound_auth.secret = ref;
    assert.ok(S.descripteurValidator.errors(d).length > 0, `refus attendu pour ${ref}`);
  }
});
test('positif R2 : references ${secret:} et ${env:} bien formees acceptees par le schema', () => {
  for (const ref of ['${secret:i_space_key}', '${env:NOKASH_I_SPACE_KEY}']) {
    const d = desc();
    d.inbound_auth.secret = ref;
    assert.deepEqual(S.descripteurValidator.errors(d), [], ref);
  }
});

test("limite du schema (documentee) : `${env:JWT_ACCESS_SECRET}` a la forme d'une reference valide, donc le SCHEMA l'accepte ; R1 la refuse (model-rules)", () => {
  const d = desc();
  d.inbound_auth.secret = '${env:JWT_ACCESS_SECRET}';
  assert.deepEqual(S.descripteurValidator.errors(d), []);
});

// ---- R4 : https obligatoire ----
test('negatif R4 : URL http refusee (url, base_url, token_url)', () => {
  let d = desc();
  d.payment.initiate.url = 'http://api.nokash.app/trans';
  assertRefused(S.descripteurValidator.errors(d), 'initiate/url');
  d = desc();
  d.base_url = 'http://api.nokash.app/lapas-on-trans';
  assertRefused(S.descripteurValidator.errors(d), 'base_url');
  d = desc();
  d.auth = { type: 'oauth2_client_credentials', token_url: 'http://api.nokash.app/token', client_id: 'c', client_secret: '${secret:s}' };
  assertRefused(S.descripteurValidator.errors(d), '/auth');
});
test('negatif R4 : http://169.254.169.254 (metadonnees cloud) refuse par le schema', () => {
  for (const u of ['http://169.254.169.254/latest/meta-data/', 'http://169.254.169.254']) {
    const d = desc();
    d.payment.status.url = u;
    assert.ok(S.descripteurValidator.errors(d).length > 0, u);
  }
  const d = desc();
  d.base_url = 'http://169.254.169.254/';
  assert.ok(S.descripteurValidator.errors(d).length > 0);
});
test('negatif R4 : file:, ftp: et chemin relatif sans barre refuses', () => {
  for (const u of ['file:///etc/passwd', 'ftp://x.test/y', 'x/relatif-sans-barre']) {
    const d = desc();
    d.payment.initiate.url = u;
    assert.ok(S.descripteurValidator.errors(d).length > 0, u);
  }
});
test('limite du schema (ecart a signaler a integrations) : « //evil.test/x » (URL protocole-relative) passe le motif ^(/|https://) ; le refus doit venir de R4 (model-rules). Suggestion : ^(/(?!/)|https://)', () => {
  const d = desc();
  d.payment.initiate.url = '//evil.test/x';
  assert.deepEqual(S.descripteurValidator.errors(d), []);
});
test('limite du schema (documentee) : https://169.254.169.254 est de forme valide ; le refus vient de la liste PAYMENT_ALLOWED_HOSTS (R4, model-rules)', () => {
  const d = desc();
  d.payment.status.url = 'https://169.254.169.254/latest/meta-data/';
  assert.deepEqual(S.descripteurValidator.errors(d), []);
});

// ---- R8 : failover ----
test('negatif R8 : failover true refuse par le schema dans une regle outcome', () => {
  const d = desc();
  d.payment.initiate.outcome.rules[0].failover = true;
  assertRefused(S.descripteurValidator.errors(d), 'failover');
});
test('positif R8 : failover false accepte', () => {
  const d = desc();
  d.payment.initiate.outcome.rules[0].failover = false;
  assert.deepEqual(S.descripteurValidator.errors(d), []);
});

// ---- autres negatifs du descripteur ----
test('negatif : cles inconnues, classe d\'issue inconnue, statut metier inconnu, moyen mal nomme', () => {
  const cases = [
    (d) => { d.extension_inconnue = 1; },
    (d) => { d.payment.initiate.outcome.rules[0].class = 'repli'; },
    (d) => { d.payment.webhook.status_map.SUCCESS = 'paye'; },
    (d) => { d.payment.methods['Orange Money'] = {}; },
    (d) => { delete d.payment.webhook; },
    (d) => { d.payment.initiate.timeout_ms = 120000; },
    (d) => { d.payment.initiate.format = 'xml'; },
    (d) => { d.payment.methods.carte.payer_fields[0].name = 'payer_phone'; },
    (d) => { d.payment.methods.carte.payer_fields[0].normalize = 'rot13'; },
    (d) => { d.inbound_auth.variants = []; },
    (d) => { d.inbound_auth.variants[0].fields = []; },
  ];
  cases.forEach((mutate, i) => {
    const d = desc();
    mutate(d);
    assert.ok(S.descripteurValidator.errors(d).length > 0, `cas ${i} : refus attendu`);
  });
});

// ---- schema du modele ----
test('negatif modele : champ secret sans min_length, avec valeur par defaut, ou min_length < 12 refuses', () => {
  let m = model();
  delete m.fields[0].min_length;
  assert.ok(S.modeleValidator.errors(m).length > 0, 'min_length absent');
  m = model();
  m.fields[0].min_length = 8;
  assert.ok(S.modeleValidator.errors(m).length > 0, 'min_length 8');
  m = model();
  m.fields[0].default = 'abc';
  assert.ok(S.modeleValidator.errors(m).length > 0, 'default sur secret');
  m = model();
  m.fields[0].min_length = 12;
  assert.deepEqual(S.modeleValidator.errors(m), [], 'min_length 12 admis');
});
test('negatif modele : secret_paths vide, modele sans hotes, code ou version mal formes, variable d\'env en minuscules', () => {
  const cases = [
    (m) => { m.secret_paths = []; },
    (m) => { m.template.hosts = []; },
    (m) => { m.template.code = 'NOKASH!'; },
    (m) => { m.template.version = '1.0'; },
    (m) => { m.fields[0].env = 'nokash_i_space_key'; },
    (m) => { m.template.modes = ['sandbox']; },
    (m) => { m.template.docs_url = 'http://api.nokash.app/doc'; },
    (m) => { delete m.descriptor; },
    (m) => { m.valeur_reelle = 'x'; },
  ];
  cases.forEach((mutate, i) => {
    const m = model();
    mutate(m);
    assert.ok(S.modeleValidator.errors(m).length > 0, `cas ${i} : refus attendu`);
  });
});
test('le modele ne contient aucune valeur de secret : 0 chaine ressemblant a une cle de 32 caracteres', () => {
  const texte = JSON.stringify(S.nokash);
  assert.equal(/\b[A-Za-z0-9]{32,}\b/.test(texte), false);
});

// ---- courriel et nom du payeur (R-X8) : `format` ferme du modele + normalisations de reference ----
// Controle de reference, lineaire, sans expression ecrite par un administrateur (miroir de matchesPayerFormat).
const carte = S.nokash.descriptor.payment.methods.carte.payer_fields;
const field = (n) => carte.find((f) => f.name === n);
const isAlnumSpace = (c) => /^[A-Za-z0-9 ]$/.test(c);
const isDigit = (c) => c >= '0' && c <= '9';
const formatOk = (format, v) => {
  const ch = [...v];
  if (format === 'ascii_alnum_space') return ch.every(isAlnumSpace);
  if (format === 'digits') return ch.every(isDigit);
  if (format === 'phone_e164') return ch[0] === '+' && ch.length > 1 && ch.slice(1).every(isDigit);
  if (format === 'email') {
    const at = ch.indexOf('@');
    if (at < 1 || ch.lastIndexOf('@') !== at) return false;
    const local = ch.slice(0, at), domain = ch.slice(at + 1);
    return local.length <= 64 && domain.length >= 1 && domain.length <= 190 && ch.every((c) => !/\s/.test(c));
  }
  return false;
};
const accepte = (nom, brut) => {
  const f = field(nom);
  const v = normalize(f.normalize, brut);
  const n = [...v].length;
  return n >= (f.min_length ?? 1) && n <= (f.max_length ?? 254) && formatOk(f.format, v);
};
test('payer_fields : format ferme exige, plus aucun motif libre (pattern refuse)', () => {
  for (const f of carte) assert.ok(['ascii_alnum_space', 'digits', 'phone_e164', 'email'].includes(f.format), f.name);
  const d = desc();
  d.payment.methods.carte.payer_fields[0].pattern = '^((a+))+$';
  assertRefused(S.descripteurValidator.errors(d), 'pattern');
  const e = desc();
  e.payment.methods.carte.payer_fields[1].format = 'regex';
  assertRefused(S.descripteurValidator.errors(e), 'format');
});
test('courriel : serge@gmail.com accepte, « a b@x.y » refuse (motif du modele apres lower_trim)', () => {
  assert.equal(accepte('payer_email', 'serge@gmail.com'), true);
  assert.equal(accepte('payer_email', '  Serge@Gmail.COM '), true);
  assert.equal(accepte('payer_email', 'serge@exemple.com'), true);
  assert.equal(accepte('payer_email', 'a b@x.y'), false);
  for (const mauvais of ['sans-arobase', '@x.y', 'a@@x.y', 'a@x y.z', '', 'a@']) assert.equal(accepte('payer_email', mauvais), false, mauvais);
});
test('nom : « Hélène N\'Guessan » devient « Helene N Guessan » (ascii_alnum_space), minimum 2 caracteres', () => {
  assert.equal(normalize('ascii_alnum_space', "Hélène N'Guessan"), 'Helene N Guessan');
  assert.equal(accepte('payer_name', "Hélène N'Guessan"), true);
  assert.equal(accepte('payer_name', 'A'), false);
  assert.equal(accepte('payer_name', '<script>'), true, 'les caracteres speciaux deviennent des espaces : "script" reste un nom valide, jamais de balise');
  assert.equal(normalize('ascii_alnum_space', '<script>'), 'script');
});

test('validateur de test : parcours statique de tout le schema (descripteur, modele, composants du fragment) sans mot-cle inconnu', async () => {
  const { unknownKeywords } = await import('./lib/schema-validator.mjs');
  const { readJson } = await import('./lib/schema-validator.mjs');
  assert.deepEqual(unknownKeywords(S.descripteur), []);
  assert.deepEqual(unknownKeywords(S.modele), []);
  const F = readJson('docs/contracts/paiement-agregateurs.openapi.json');
  for (const [name, s] of Object.entries(F.components.schemas)) assert.deepEqual(unknownKeywords(s), [], `composant ${name}`);
  assert.deepEqual(unknownKeywords({ properties: { a: { frobnicate: 1 } } }), ['/properties/a/frobnicate'], 'le detecteur detecte');
});

test('validateur de test : proprietes heritees (constructor, __proto__, toString) ne comptent pas comme presentes', () => {
  const v = makeValidator({ type: 'object', required: ['constructor'], properties: { toString: { type: 'string' } } });
  assert.ok(v.errors({}).length > 0, 'required: constructor sur {}');
  assert.deepEqual(v.errors(JSON.parse('{"constructor":1,"toString":"x"}')), []);
  const strict = makeValidator({ type: 'object', additionalProperties: false, properties: { a: { type: 'integer' } } });
  assert.ok(strict.errors(JSON.parse('{"__proto__":1}')).length > 0, '__proto__ propre = propriete inconnue');
  assert.ok(strict.errors({}).length === 0);
});

test('validateur de test : enum, const et uniqueItems comparent en profondeur, sans dependre de l\'ordre des cles', () => {
  const v = makeValidator({});
  assert.deepEqual(v.errors({ b: 1, a: [1, { y: 2, x: 1 }] }, { enum: [{ a: [1, { x: 1, y: 2 }], b: 1 }] }), []);
  assert.deepEqual(v.errors({ b: 1, a: 2 }, { const: { a: 2, b: 1 } }), []);
  assert.ok(v.errors([{ a: 1, b: 2 }, { b: 2, a: 1 }], { uniqueItems: true }).length > 0, 'doublon a l\'ordre pres');
  assert.deepEqual(v.errors([{ a: 1 }, { a: 2 }], { uniqueItems: true }), []);
  assert.ok(v.errors({ a: 1 }, { enum: [{ a: 2 }] }).length > 0);
});
