// ADR-022 (BE-MDP-04bis, P1.4 vague 3) : marqueur stable d'origine du compte. Le « compte du site » ne se deduit plus de l'etat de
// preuve de l'adresse ; la reinitialisation par lien e-mail prouve l'adresse sans jamais changer l'origine ; migration 032 reversible.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readJson, ROOT } from '../payment-aggregators/lib/schema-validator.mjs';

const A = readJson('docs/contracts/auth-mot-de-passe.openapi.json');
const O = A['x-account-origin'];
const M = A['x-data'].migration_032;

test('x-account-origin : colonne a deux valeurs, un seul ecrivain, immuable, ADR-022 presente', () => {
  assert.ok(existsSync(resolve(ROOT, O.adr)), 'ADR-022 presente');
  assert.match(O.column, /users\.account_origin text NOT NULL DEFAULT 'hors_site'/);
  assert.match(O.column, /CHECK \(account_origin IN \('site', 'hors_site'\)\)/);
  assert.match(O.writers, /Seul POST \/v1\/auth\/email\/verify/);
  assert.match(O.writers, /otp\/verify, invitation, import/);
  assert.match(O.immutable, /BEFORE UPDATE OF account_origin/);
});

test('compte du site = origine site ET numero non prouve ; l adresse n entre plus dans le predicat', () => {
  assert.match(O.site_account, /account_origin = 'site' AND phone_verified_at IS NULL/);
  assert.match(O.site_account, /email_verified_at\) n'entre plus/);
  assert.match(O.site_account, /common\/site-account\.ts/);
  // Le predicat de 0.2.0 ne doit plus apparaitre comme definition.
  assert.doesNotMatch(O.site_account, /phone_verified_at IS NULL AND email_verified_at IS NOT NULL/);
});

test('password/reset par lien e-mail : preuve d adresse + recordProof, origine jamais modifiee, lien d exploitation exclu', () => {
  const d = A.paths['/v1/auth/password/reset'].post.description;
  assert.match(d, /email_verified_at IS NULL/);
  assert.match(d, /pas pour un lien de la commande d exploitation/);
  assert.match(d, /recordProof\(compte, email\)/);
  assert.match(d, /account_origin n est jamais modifie/);
});

test('x-otp-deprecation corrige : la regle vise le compte du site, un compte importe est prouve par son premier code', () => {
  const u = A['x-otp-deprecation'].unverified_phone;
  assert.match(u, /COMPTE DU SITE/);
  assert.match(u, /premier code prouve son numero \(BE-02\)/);
});

test('migration 032 : reversible (copie, refus si copie presente), remplissage = predicat actuel, aucun index justifie', () => {
  assert.equal(M.name, '1761500000032-UsersAccountOrigin');
  assert.match(M.up, /rf_backup_users\.account_origin_site existe/);
  assert.match(M.up, /WHERE phone_verified_at IS NULL AND email_verified_at IS NOT NULL/);
  assert.match(M.up, /users_account_origin_immutable/);
  assert.match(M.down, /refuse .* si rf_backup_users\.account_origin_site existe deja/);
  assert.match(M.down, /Aucune perte/);
  assert.match(M.indexes, /aucun/);
  assert.match(M.indexes, /cle primaire/);
  assert.match(M.rollback_order, /AVANT le code de BE-MDP-04bis/);
  assert.match(M.test, /up\/down\/up deux cycles/);
  // Le numero 032 n'est pris par aucune autre migration du depot (une fois livree, elle porte ce nom).
  const dir = resolve(ROOT, 'apps/api/src/database/migrations');
  const others = readdirSync(dir).filter((n) => n.startsWith('1761500000032-') && !n.startsWith('1761500000032-UsersAccountOrigin'));
  assert.deepEqual(others, [], 'numero 032 deja pris');
  const lot = readFileSync(resolve(ROOT, 'docs/plan/lots/P1.4.md'), 'utf8');
  assert.match(lot, /1761500000032-UsersAccountOrigin/, 'tache DI-06 inscrite au lot');
});

test('changelog : entree 0.3.0 (ADR-022) presente, version courante >= 0.3.0', () => {
  const e = A['x-changelog'].find((c) => c.version === '0.3.0');
  assert.ok(e, 'entree 0.3.0');
  assert.match(e.change, /ADR-022/);
  const [maj, min] = A.info.version.split('.').map(Number);
  assert.ok(maj > 0 || min >= 3, A.info.version);
});

test('revue A-02 (0.4.1) : complement de l up de 032, meme image que BE-MDP-04bis, retour API arretee ; la migration livree fait ce que dit le contrat', () => {
  assert.match(M.up, /created_at >= date de la copie/);
  assert.match(M.up, /Q-V3-10/);
  assert.match(M.deploy, /MEME image/);
  assert.match(M.rollback_order, /API ARRETEE pendant le down/);
  const mig = readFileSync(resolve(ROOT, 'apps/api/src/database/migrations/1761500000032-UsersAccountOrigin.ts'), 'utf8');
  assert.match(mig, /created_at >= \$1::timestamptz AND phone_verified_at IS NULL AND email_verified_at IS NOT NULL/);
  assert.match(mig, /COMMENT ON TABLE \$\{ACCOUNT_ORIGIN_COPY\}/);
  assert.match(mig, /BEFORE UPDATE OF account_origin ON users FOR EACH ROW/);
});
