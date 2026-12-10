/**
 * Cross corpus of the parcours engine (RG-PAR-02, review (c)): packages/params/vectors/parcours-corpus.json, generated
 * deterministically on the contract side (tests/contract/parcours/tools/make-corpus.mjs, mulberry32, fixed seed). The TS
 * and Dart engines replay the SAME cases against `result`: each case is `fn` + `args` where `{ $doc: i }` is a copy of
 * `docs[i]`; equality is deep JSON equality (undefined dropped, an undefined result is null).
 */
import { loadVectors } from './packs-loader';
import * as P from './parcours';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const C = loadVectors('parcours-corpus');
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const isDocRef = (a: Json): boolean => a !== null && typeof a === 'object' && !Array.isArray(a) && Object.keys(a).length === 1 && Number.isInteger(a.$doc);
const argsOf = (args: Json[]): Json[] => args.map((a) => (isDocRef(a) ? clone(C.docs[a.$doc]) : clone(a)));

const FNS: Record<string, (...args: Json[]) => unknown> = {
  parcoursErrors: P.parcoursErrors,
  phaseOn: P.phaseOn,
  applyFarmAdjustments: P.applyFarmAdjustments,
  generateTasks: P.generateTasks,
  taskReminders: P.taskReminders,
  executionReport: P.executionReport,
  budget: P.budget,
  resolveParcours: P.resolveParcours,
  kpiGaps: P.kpiGaps,
  alertsOn: P.alertsOn,
  healthProtocol: P.healthProtocol,
  startFromTarget: P.startFromTarget,
  degreeDaysEnd: P.degreeDaysEnd,
  withdrawalUntil: P.withdrawalUntil,
  businessDate: P.businessDate,
  firstRealisationAt: P.firstRealisationAt,
  previewStartDate: P.previewStartDate,
};

function run(c: Json): unknown {
  const r = FNS[c.fn](...argsOf(c.args));
  if (c.fn === 'businessDate') return r === null ? null : P.parcoursDate(r as number);
  return r === undefined ? null : JSON.parse(JSON.stringify(r));
}

describe('parcours-corpus.json (shared cross corpus, TS)', () => {
  it('version 1, at least 600 cases, the 17 functions of the corpus are known here', () => {
    expect(C.version).toBe(1);
    expect(C.cases.length).toBeGreaterThanOrEqual(600);
    expect([...new Set(C.cases.map((c: Json) => c.fn))].sort()).toEqual(Object.keys(FNS).sort());
  });

  it.each((C.cases as Json[]).map((c, i) => [i, c.fn, c] as const))('case %i: %s', (_i, _fn, c) => {
    expect(run(c)).toEqual(c.result);
  });
});
