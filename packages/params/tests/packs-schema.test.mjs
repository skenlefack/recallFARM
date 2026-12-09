// Packs du depot valides par JSON Schema draft 2020-12 (MP-03, MP-04, ADR-018) : enveloppe packages/params/schemas/pack.schema.json
// pour chaque pack source et sa copie embarquee du mobile, objets `trial` et `entitlement_policy` contre les schemas de
// contrat docs/contracts/schemas/pack-objet-essai.schema.json et pack-objet-politique-droits.schema.json.
// Validateur sans dependance des tests de contrat (tests/contract/payment-aggregators/lib/schema-validator.mjs : un mot-cle
// inconnu leve une erreur, jamais ignore). Les regles que les schemas ne savent pas dire (pile, formule, niveaux) sont dans
// apps/api/src/studio/pack-validation.ts (specs jest pack-entitlement-validation, repo-packs-validation).
//
// Lancer : node --test packages/params/tests/*.test.mjs (Node >= 22, aucun reseau).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { makeValidator, readJson, ROOT, unknownKeywords } from '../../../tests/contract/payment-aggregators/lib/schema-validator.mjs';

const ENVELOPE = readJson('packages/params/schemas/pack.schema.json');
const TRIAL = readJson('docs/contracts/schemas/pack-objet-essai.schema.json');
const POLICY = readJson('docs/contracts/schemas/pack-objet-politique-droits.schema.json');
const packsDir = resolve(ROOT, 'packages/params/packs');
const files = readdirSync(packsDir).filter((f) => f.endsWith('.json')).sort();
const packs = files.map((f) => ({ file: f, doc: JSON.parse(readFileSync(resolve(packsDir, f), 'utf8')) }));

test('les trois schemas n emploient que des mots-cles connus du validateur', () => {
  for (const s of [ENVELOPE, TRIAL, POLICY]) assert.deepEqual(unknownKeywords(s), []);
});

test('chaque pack source respecte l enveloppe pack.schema.json', () => {
  assert.ok(files.includes('global.core.json'));
  const V = makeValidator(ENVELOPE);
  for (const { file, doc } of packs) assert.deepEqual([file, V.errors(doc)], [file, []]);
});

test('la copie embarquee du mobile est identique a l octet pres a chaque source (meme validation)', () => {
  for (const f of files) {
    assert.equal(readFileSync(resolve(ROOT, 'apps/mobile/assets/packs', f), 'utf8'), readFileSync(resolve(packsDir, f), 'utf8'), f);
  }
});

test('global.core : un objet trial et un objet entitlement_policy conformes aux schemas de contrat (D-11 points 3, 6, 7)', () => {
  const global = packs.find((p) => p.file === 'global.core.json').doc;
  const trials = global.objects.filter((o) => o.kind === 'trial');
  const policies = global.objects.filter((o) => o.kind === 'entitlement_policy');
  assert.equal(trials.length, 1);
  assert.equal(policies.length, 1);
  assert.deepEqual(makeValidator(TRIAL).errors(trials[0]), []);
  assert.deepEqual(makeValidator(POLICY).errors(policies[0]), []);
  assert.deepEqual([trials[0].plan, trials[0].duration_days, trials[0].quotas, trials[0].quota_period], ['pro', 5, { sms_per_month: 10, farms: 1, cameras: 0 }, 'essai']);
  assert.deepEqual([policies[0].sync_drain_hours, policies[0].read_only_allowed_actions, policies[0].grace_days], [72, ['rappel_fait'], 7]);
});

test('aucun autre pack ne declare trial ni entitlement_policy (niveaux filiere et org exclus, pays : aucun aujourd hui)', () => {
  for (const { file, doc } of packs.filter((p) => p.file !== 'global.core.json')) {
    assert.deepEqual([file, doc.objects.filter((o) => o.kind === 'trial' || o.kind === 'entitlement_policy')], [file, []]);
  }
});

test('contre-epreuve : le validateur refuse un trial ou une politique hors bornes', () => {
  const trial = packs.find((p) => p.file === 'global.core.json').doc.objects.find((o) => o.kind === 'trial');
  assert.equal(makeValidator(TRIAL).valid({ ...trial, duration_days: 31 }), false);
  assert.equal(makeValidator(POLICY).valid({ kind: 'entitlement_policy', code: 'p', sync_drain_hours: 72, read_only_allowed_actions: ['ecriture'] }), false);
  assert.equal(makeValidator(ENVELOPE).valid({ pack: 'global.core', version: '1.2', level: 'global', objects: [] }), false);
});

// MP-05 (D-11 point 10, Q-D14-02, purge-decouverte.criteria.json 1.3.0) : gabarits du preavis de purge dans global.core 1.3.0.
const TEMPLATE = readJson('docs/contracts/schemas/pack-objet-gabarit-message.schema.json');
const PURGE = readJson('docs/contracts/purge-decouverte.criteria.json');
const GSM7 = /^[A-Za-z0-9 @£$¥\n!"#%&'()*+,\-.\/:;<=>?_]*$/;

test('global.core 1.4.0 : chaque message_template est conforme a pack-objet-gabarit-message.schema.json, un seul par (code, canal, langue)', () => {
  assert.deepEqual(unknownKeywords(TEMPLATE), []);
  const global = packs.find((p) => p.file === 'global.core.json').doc;
  assert.equal(global.version, '1.4.0');
  const V = makeValidator(TEMPLATE);
  const tpls = global.objects.filter((o) => o.kind === 'message_template');
  for (const t of tpls) assert.deepEqual([`${t.code}/${t.channel}/${t.lang}`, V.errors(t)], [`${t.code}/${t.channel}/${t.lang}`, []]);
  const keys = tpls.map((t) => `${t.code}/${t.channel}/${t.lang}`);
  assert.equal(new Set(keys).size, keys.length);
});

test('global.core 1.3.0 : purge_notice_email et purge_notice_sms en fr et en, memes cles que notice.templates_example', () => {
  const global = packs.find((p) => p.file === 'global.core.json').doc;
  const purge = global.objects.filter((o) => o.kind === 'message_template' && o.code.startsWith('purge_notice_'));
  const key = (t) => `${t.code}/${t.channel}/${t.lang}`;
  assert.deepEqual(purge.map(key).sort(), PURGE.notice.templates_example.map(key).sort());
  assert.match(PURGE.notice.templates, /global\.core 1\.3\.0/);
  for (const t of purge) {
    // Variables : la date et le lien fixe seulement (aucune donnee du compte, lien sans jeton : link_carries_token = false).
    const vars = [...new Set(`${t.subject ?? ''} ${t.text}`.match(/\{\{[^}]*\}\}/g))].sort();
    assert.deepEqual([key(t), vars.filter((v) => !['{{date}}', '{{link}}'].includes(v))], [key(t), []]);
    assert.match(t.text, /\{\{date\}\}/, key(t));
    assert.match(t.text, /\{\{link\}\}/, key(t));
    assert.match(t.text, /essai|trial/i, `${key(t)} : proposition d essai en un geste`);
    assert.match(t.text, /export/i, `${key(t)} : export propose`);
    assert.doesNotMatch(`${t.subject ?? ''} ${t.text}`, /FCFA|XAF|\d+\s*(F|francs)|inscri|sign up/i, `${key(t)} : ni montant ni inscription du site (D-13)`);
    if (t.channel === 'email') assert.match(t.subject, /\{\{date\}\}/, key(t));
  }
  assert.equal(PURGE.notice.link_carries_token, false);
});

test('D-15 Q-V3-MP05-01 : purge_notice_* du pack = templates_example du contrat (accents de l e-mail francais mis a part), ecran Formules / Plans', () => {
  const global = packs.find((p) => p.file === 'global.core.json').doc;
  const plain = (t) => (t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  for (const ex of PURGE.notice.templates_example) {
    const t = global.objects.find((o) => o.kind === 'message_template' && o.code === ex.code && o.channel === ex.channel && o.lang === ex.lang);
    const k = `${ex.code}/${ex.channel}/${ex.lang}`;
    assert.deepEqual([k, plain(t.subject), plain(t.text)], [k, plain(ex.subject), plain(ex.text)]);
    if (ex.lang === 'en' || ex.channel === 'sms') assert.deepEqual([k, t.subject, t.text], [k, ex.subject, ex.text]);
  }
  const all = JSON.stringify(global.objects.filter((o) => o.code === 'purge_notice_email'));
  assert.ok(!all.includes('Mes formules') && !all.includes('My plans'));
  assert.ok(all.includes('(Formules)') && all.includes('(Plans)'));
});

test('m4 : purge_notice_sms tient en un segment GSM-7 (date JJ/MM/AAAA, lien fixe de 40 caracteres) ; contre-epreuve', () => {
  const global = packs.find((p) => p.file === 'global.core.json').doc;
  const sms = global.objects.filter((o) => o.kind === 'message_template' && o.code === 'purge_notice_sms');
  assert.equal(sms.length, 2);
  const render = (text) => text.replaceAll('{{date}}', '31/12/2027').replaceAll('{{link}}', 'https://recallfarm.com/c'.padEnd(40, 'x'));
  for (const t of sms) {
    assert.equal(t.channel, 'sms');
    const out = render(t.text);
    assert.ok(out.length <= 160, `${t.lang} : ${out.length} caracteres`);
    assert.match(out, GSM7, `${t.lang} : GSM-7`);
    assert.ok(!out.includes('{{'), `${t.lang} : variable inconnue`);
  }
  assert.doesNotMatch(render('supprimé le {{date}}'), GSM7);
  assert.ok(render(`${sms[0].text} ${'x'.repeat(160)}`).length > 160);
});

// MP-06 (SEC-05 C24, auth-mot-de-passe 0.4.0 x-sms.auth_password_changed) : SMS d'avertissement au reset d'un compte hors_site.
const AUTH = readJson('docs/contracts/auth-mot-de-passe.openapi.json');

test('global.core 1.4.0 : auth_password_changed canal sms, fr et en, textes exacts du contrat, un segment GSM-7, aucune donnee', () => {
  const global = packs.find((p) => p.file === 'global.core.json').doc;
  const spec = AUTH['x-sms'].auth_password_changed;
  assert.match(spec.source, /global\.core 1\.4\.0 \(tache MP-06\)/);
  const tpls = global.objects.filter((o) => o.kind === 'message_template' && o.code === 'auth_password_changed');
  assert.deepEqual(tpls.map((t) => `${t.channel}/${t.lang}`), ['sms/fr', 'sms/en']);
  const V = makeValidator(TEMPLATE);
  for (const t of tpls) {
    assert.deepEqual(V.errors(t), [], t.lang);
    assert.equal(t.text, spec[t.lang], `${t.lang} : texte exact du contrat`);
    assert.equal(t.subject, undefined);
    assert.ok(t.text.length <= 160, `${t.lang} : ${t.text.length} caracteres`);
    assert.match(t.text, GSM7, `${t.lang} : GSM-7`);
    assert.doesNotMatch(t.text, /\{\{|https?:|@/, `${t.lang} : aucune variable, aucun lien, aucune adresse`);
  }
});
