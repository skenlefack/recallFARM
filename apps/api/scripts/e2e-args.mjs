// Pure helpers of scripts/e2e.mjs (tested by test/e2e-args.test.mjs).
import { isAbsolute, relative, resolve } from 'node:path';

/**
 * The capture directory, EMPTIED before each run: only a strict sub-directory of apps/api/var/ is accepted (var/ itself holds the keys of a dev
 * run). Anything else is refused, never deleted.
 */
export function captureDir(api, value) {
  const base = resolve(api, 'var');
  const dir = resolve(api, value ?? 'var/contract-capture');
  const rel = relative(base, dir);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`RF_CONTRACT_CAPTURE doit etre un sous-repertoire de ${base} (il est vide a chaque lancement) : ${dir} refuse`);
  }
  return dir;
}

/** Jest options followed by a value (`--flag value`): that value is not a test path. */
const VALUE_FLAGS = new Set([
  '-c', '--config', '--coverageDirectory', '--coverageReporters', '--maxWorkers', '-w', '--reporters', '--testTimeout', '--seed', '--outputFile',
  '--collectCoverageFrom', '--coverageProvider', '--logHeapUsage', '--testEnvironment', '--rootDir', '--roots', '--selectProjects', '--testRunner',
]);
/** Jest options that restrict the tests run (with or without `=value`). */
const FILTER_FLAGS = ['-t', '--testNamePattern', '--testPathPattern', '--testPathPatterns', '--shard', '-o', '--onlyChanged', '--findRelatedTests', '--changedSince', '--onlyFailures', '-f', '--lastCommit', '--listTests'];

/** True when the arguments run only part of the e2e: any positional argument (a path pattern such as `payment-a02`) or a filtering option. */
export function isSubset(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const flag = a.split('=')[0];
    if (FILTER_FLAGS.includes(flag)) return true;
    if (a.startsWith('-')) {
      if (VALUE_FLAGS.has(a)) i++; // its value follows
      continue;
    }
    return true; // positional: a test path pattern
  }
  return false;
}
