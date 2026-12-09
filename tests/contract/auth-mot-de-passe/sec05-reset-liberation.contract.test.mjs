// SEC-05 (C22, C24, C27 ; Q-SEC05-01 et 02), auth-mot-de-passe 0.4.0, amendement d'ADR-022 : aucun lien de reinitialisation pour un
// compte sans aucune preuve ; avertissement par SMS du titulaire du numero au reset d'un compte hors_site ; liberation d'un numero
// occupe par un compte du site ; texte de forgot sans la phrase perimee sur la colonne d'origine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readJson, ROOT } from '../payment-aggregators/lib/schema-validator.mjs';

const A = readJson('docs/contracts/auth-mot-de-passe.openapi.json');
const forgot = A.paths['/v1/auth/password/forgot'].post.description;
const reset = A.paths['/v1/auth/password/reset'].post.description;
const GSM7 = /^[A-Za-z0-9 .,:;!?'()\-@\/]*$/;

test('version 0.4.x ou plus et entree de changelog 0.4.0 SEC-05', () => {
  assert.ok(['0.4.0', '0.4.1'].includes(A.info.version) || Number(A.info.version.split('.')[1]) > 4, A.info.version);
  const e = A['x-changelog'].find((c) => c.version === '0.4.0');
  assert.match(e.change, /C24/);
  assert.match(e.change, /accounts:release-phone/);
});

test('C24 : forgot exige un numero prouve pour un compte d avant la bascule a adresse non verifiee ; reset relit la regle', () => {
  assert.match(forgot, /users\.created_at < SIGNUP_CUTOVER_AT, ET son numero est prouve \(phone_verified_at non nul/);
  assert.match(forgot, /sans AUCUNE preuve ne recoit jamais de lien/);
  assert.match(reset, /satisfait ENCORE la regle d envoi de forgot/);
  assert.match(reset, /422 AUTH-LINK-INVALID, rien ecrit/);
  assert.match(A['x-account-origin'].reset_rules, /403 AUTH-EMAIL-UNVERIFIED/);
});

test('C24 : reset d un compte hors_site -> SMS auth_password_changed apres le COMMIT et audit email_proven_by_reset ; jamais pour un compte du site', () => {
  assert.match(reset, /email_proven_by_reset/);
  assert.match(reset, /SMS auth_password_changed \(x-sms\) mis en file vers users\.phone par MessagingService APRES le COMMIT/);
  assert.match(reset, /aucun SMS pour un compte du site/);
  const s = A['x-sms'].auth_password_changed;
  for (const lang of ['fr', 'en']) {
    assert.ok(s[lang].length <= 160, `${lang} : un segment`);
    assert.match(s[lang], GSM7, `${lang} : GSM-7`);
    assert.doesNotMatch(s[lang], /\{\{|https?:|@/, `${lang} : aucune donnee ni lien`);
  }
  assert.match(s.source, /global\.core 1\.4\.0 \(tache MP-06\)/);
  assert.match(s.source, /le reset reussit quand meme/);
});

test('C22 : accounts:release-phone limitee au compte du site a numero non prouve, dry-run, operateur et ticket, audit sans numero', () => {
  const r = A['x-operations']['accounts:release-phone'];
  assert.equal(r.dry_run_default, true);
  assert.equal(r.operator_required_with_execute, true);
  assert.equal(r.ticket_required_with_execute, true);
  assert.match(r.scope, /account_origin = 'site' AND phone_verified_at IS NULL/);
  assert.match(r.execute, /'libere:' \|\| id/);
  assert.match(r.execute, /SANS le numero/);
  assert.match(r.never, /jamais sur un compte dont le numero est prouve/);
  assert.match(r.status, /Q-SEC05-01/);
});

test('C27 : forgot ne dit plus que la colonne d origine est ecartee ; ADR-022 porte l amendement', () => {
  assert.doesNotMatch(forgot, /migration evitable/);
  assert.match(forgot, /Marqueur d anteriorite retenu pour CETTE regle : SIGNUP_CUTOVER_AT/);
  const adr = readFileSync(resolve(ROOT, 'docs/adr/ADR-022-marqueur-origine-du-compte.md'), 'utf8');
  assert.match(adr, /Amendement du 2026-12-09 \(SEC-05/);
});
