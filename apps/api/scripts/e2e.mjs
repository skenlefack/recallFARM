// M-1 (BE-A02-10) : e2e puis controle des reponses reelles contre le fragment de contrat du paiement.
//
//   npm run test:e2e [-- <arguments jest>]   tous les e2e, reponses capturees dans RF_CONTRACT_CAPTURE, puis le controle
//   npm run test:contract                    seulement les e2e qui capturent (payment-a02, payment-refund-keep, payment-routing), puis le controle
//
// RF_CONTRACT_CAPTURE (repertoire, defaut var/contract-capture) est vide au depart : une capture d'un autre jour ne valide jamais rien.
// Un sous-ensemble (chemin de spec, -t) ne verifie pas le contrat hors CI (les captures seraient partielles) ; en CI le controle tourne
// toujours, et une capture absente y ECHOUE (contract-fragment.check.mjs).
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const API = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const JEST = require.resolve('jest/bin/jest');
const CAPTURE_SPECS = ['test/payment-a02.e2e-spec.ts', 'test/payment-refund-keep.e2e-spec.ts', 'test/payment-routing.e2e-spec.ts'];
const IN_CI = !!process.env.CI && process.env.CI !== 'false' && process.env.CI !== '0';

const args = process.argv.slice(2);
const contractOnly = args[0] === '--contract';
const jestArgs = contractOnly ? [...CAPTURE_SPECS, ...args.slice(1)] : args;
const subset = !contractOnly && args.some((a, i) => /e2e-spec|^test[\\/]/.test(a) || ['-t', '--testNamePattern', '--testPathPattern'].includes(a) || (i > 0 && args[i - 1] === '--testPathPattern'));

const capture = resolve(API, process.env.RF_CONTRACT_CAPTURE ?? 'var/contract-capture');
rmSync(capture, { recursive: true, force: true });
const env = { ...process.env, RF_CONTRACT_CAPTURE: capture };

const run = (cmd, argv) => spawnSync(cmd, argv, { cwd: API, env, stdio: 'inherit' }).status ?? 1;

const jest = run(process.execPath, [JEST, '--config', 'test/jest-e2e.config.js', '--runInBand', ...jestArgs]);
if (jest !== 0) process.exit(jest);
if (subset && !IN_CI) {
  console.log('\ncontrat du paiement non verifie (sous-ensemble des e2e) : npm run test:contract');
  process.exit(0);
}
console.log(`\ncontrat du paiement : reponses capturees dans ${capture}`);
process.exit(run(process.execPath, ['--test', 'test/contract-fragment.ci.test.mjs', 'test/contract-fragment.check.mjs']));
