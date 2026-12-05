// Revue de f0b8c7f : scripts/e2e.mjs ne vide jamais un repertoire hors de apps/api/var/, et tout argument positionnel est un sous-ensemble.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureDir, isSubset } from '../scripts/e2e-args.mjs';

const API = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('captureDir : defaut et sous-repertoires de var/ acceptes ; var/ lui-meme, un parent, un autre disque ou un chemin absolu ailleurs refuses', () => {
  assert.equal(captureDir(API, undefined), join(API, 'var', 'contract-capture'));
  assert.equal(captureDir(API, 'var/x/y'), join(API, 'var', 'x', 'y'));
  assert.equal(captureDir(API, join(API, 'var', 'cap')), join(API, 'var', 'cap'));
  for (const bad of ['var', '.', '..', 'var/..', 'var/../src', tmpdir(), join(API, 'src'), '/']) assert.throws(() => captureDir(API, bad), /sous-repertoire/, bad);
});

test('scripts/e2e.mjs : RF_CONTRACT_CAPTURE hors de var/ refuse AVANT tout lancement, rien supprime', () => {
  const outside = mkdtempSync(join(tmpdir(), 'rf-not-mine-'));
  const marker = join(outside, 'garder.txt');
  writeFileSync(marker, 'a ne pas supprimer');
  // Should the guard ever regress, the run it would start reaches no database (port 1) and is cut after 60 s.
  const env = { ...process.env, RF_CONTRACT_CAPTURE: outside, TEST_DATABASE_URL: 'postgres://nobody:x@127.0.0.1:1/none', DATABASE_URL: 'postgres://nobody:x@127.0.0.1:1/none' };
  delete env.TEST_APP_DATABASE_URL;
  const r = spawnSync(process.execPath, [join(API, 'scripts', 'e2e.mjs'), 'aucune-spec-de-ce-nom'], { cwd: API, env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /sous-repertoire/);
  assert.ok(existsSync(marker));
});

test('isSubset : tout argument positionnel ou une option de filtre ; pas les options seules ni leurs valeurs', () => {
  for (const a of [['payment-a02'], ['test/sync.e2e-spec.ts'], ['--coverage', 'payment'], ['-t', 'refund'], ['--testNamePattern=refund'], ['--testPathPattern', 'x'], ['--shard=1/2'], ['--onlyChanged']]) {
    assert.equal(isSubset(a), true, a.join(' '));
  }
  for (const a of [[], ['--coverage'], ['--coverageDirectory', 'cov'], ['--maxWorkers', '2', '--silent'], ['--testTimeout=1000']]) assert.equal(isSubset(a), false, a.join(' '));
});
