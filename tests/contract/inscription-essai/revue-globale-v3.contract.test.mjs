// Decisions de l'architecte sur la revue globale de la vague 3 (2026-12-09) : preavis par e-mail non verifie (Q-V3-16, M-2), annulation
// d'un import en lecture seule, SMS « mot de passe change » a tout compte qui n'est pas un compte du site (F-3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readJson } from '../payment-aggregators/lib/schema-validator.mjs';

const P = readJson('docs/contracts/purge-decouverte.criteria.json');
const F = readJson('docs/contracts/inscription-essai.openapi.json');
const A = readJson('docs/contracts/auth-mot-de-passe.openapi.json');

test('purge 1.4.0 : e-mail vers adresse non verifiee seulement si le numero est prouve ; il ne date jamais le preavis', () => {
  const r = P.notice.channels_rule;
  assert.match(r, /cree avant SIGNUP_CUTOVER_AT .* ET dont le numero est PROUVE \(users\.phone_verified_at non nul/);
  const d = P.notice.delivery.rule;
  assert.match(d, /users\.email_verified_at IS NOT NULL AND users\.email_verified_at <= o\.queued_at/);
  assert.match(d, /ne date jamais le preavis/);
  assert.match(P.notice.delivery.qa_case, /QA-05-PREAVIS-EMAIL-NON-VERIFIE/);
  assert.match(P['x-changelog'].at(-1).change, /Q-V3-16/);
  // Meme regle que forgot (auth-mot-de-passe 0.4.x).
  assert.match(A.paths['/v1/auth/password/forgot'].post.description, /ET son numero est prouve/);
});

test('annulation d un import errone : annoncee permise en lecture seule ; jamais les deux etats a la fois', () => {
  const pol = F['x-read-only-policy'];
  const announced = pol.future_allowed.some((x) => x.startsWith('POST /v1/imports/{id}/cancel'));
  const allowed = pol.allowed_writes.some((w) => w.method === 'POST' && w.path === '/v1/imports/{id}/cancel');
  const refused = pol.write_inventory.refused.includes('POST /v1/imports/{id}/cancel');
  assert.notEqual(announced, allowed, 'annoncee OU permise');
  assert.equal(refused, announced, 'refusee tant qu elle n est qu annoncee');
  // L import lui-meme et sa validation restent refuses en lecture seule.
  assert.ok(pol.write_inventory.refused.includes('POST /v1/imports'));
  assert.ok(pol.write_inventory.refused.includes('POST /v1/imports/{id}/commit'));
});

test('F-3 : SMS auth_password_changed a tout compte qui n est pas un compte du site (condition !isSiteAccount)', () => {
  const d = A.paths['/v1/auth/password/reset'].post.description;
  assert.match(d, /TOUT compte qui n est pas un compte du site au sens de x-account-origin\.site_account/);
  assert.match(d, /aucun SMS pour un compte du site, numero non prouve/);
  assert.match(A['x-account-origin'].reset_rules, /isSiteAccount faux/);
  assert.match(A['x-changelog'].at(-1).change, /!isSiteAccount\(compte\)/);
});

test('DI-05bis : exemption conditionnelle unique du garde pour le rejeu d un commit d import deja importe ; tout autre commit reste refuse', () => {
  const pol = F['x-read-only-policy'];
  assert.equal(pol.conditional_exemptions.length, 1, 'liste fermee');
  const e = pol.conditional_exemptions[0];
  assert.equal(e.method, 'POST');
  assert.equal(e.path, '/v1/imports/{id}/commit');
  assert.match(e.condition, /import_jobs\.status = 'importe'/);
  assert.match(e.response, /already_committed: true/);
  assert.match(e.otherwise, /403 SUB-READ-ONLY/);
  assert.match(e.implementation, /write-target\.ts/);
  assert.match(e.tests, /pas du corps ni d'un en-tete/);
  assert.ok(pol.write_inventory.refused.includes('POST /v1/imports/{id}/commit'), 'le commit a valider reste refuse');
  assert.ok(!pol.allowed_writes.some((w) => w.path === '/v1/imports/{id}/commit'), 'jamais une exception inconditionnelle');
});
