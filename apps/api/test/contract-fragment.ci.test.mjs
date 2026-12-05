// M-1 : le controle du contrat ne passe jamais pour vert sans reponses capturees en CI (il les saute seulement en local).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CHECK = join(dirname(fileURLToPath(import.meta.url)), 'contract-fragment.check.mjs');
const check = (env) => {
  const base = { ...process.env };
  delete base.CI;
  delete base.RF_CONTRACT_CAPTURE;
  // NODE_TEST_CONTEXT would make the child report to this runner instead of exiting with its own status
  delete base.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, ['--test', CHECK], { env: { ...base, ...env }, encoding: 'utf8' });
};

test('CI=true et repertoire de capture vide : le controle ECHOUE', () => {
  const r = check({ CI: 'true', RF_CONTRACT_CAPTURE: mkdtempSync(join(tmpdir(), 'rf-capture-')) });
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stdout, /aucune capture/);
});

test('CI=true sans RF_CONTRACT_CAPTURE : le controle ECHOUE', () => {
  assert.notEqual(check({ CI: 'true' }).status, 0);
});

test('en local sans capture : saute (rien a valider), sans echec', () => {
  const r = check({});
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /# skipped 4/);
});
