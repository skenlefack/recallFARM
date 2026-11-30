/**
 * packages/params/vectors/workflows.json (version 1), every group: ENGINES.md §7, EF-PAR-08, RG-PAR-02.
 * The Dart twin (apps/mobile/test/engines/workflows_test.dart) reads the same file: a divergence fails one of them.
 */
import { loadVectors } from './packs-loader';
import { resolvePacks } from './resolution';
import { PackDoc } from './types';
import { availableTransitions, validateTransition, workflowErrors, WORKFLOW_ACTION_TYPES } from './workflows';

interface WfCase {
  name: string;
  ref?: string;
  inline?: unknown;
  state?: unknown;
  transition?: unknown;
  context?: Record<string, unknown>;
  errors?: unknown;
  expect?: unknown;
}

const v = loadVectors('workflows');
const def = (c: WfCase): unknown => (c.ref !== undefined ? v.workflows[c.ref] : c.inline);
const cases = (g: string): WfCase[] => v[g];

describe('workflows.json (shared vectors, TS)', () => {
  it('every group of the vector is read by this file', () => {
    expect(v.version).toBe(1);
    expect(Object.keys(v).sort()).toEqual(['available', 'note', 'resolution', 'structure', 'validate', 'version', 'workflows']);
    for (const g of ['structure', 'available', 'validate']) for (const c of cases(g)) if (c.ref !== undefined) expect(v.workflows[c.ref]).toBeDefined();
  });

  describe('structure', () => {
    it.each(cases('structure').map((c) => [c.name, c] as const))('%s', (_n, c) => {
      expect(workflowErrors(def(c))).toEqual(c.errors);
    });
  });

  describe('available', () => {
    it.each(cases('available').map((c) => [c.name, c] as const))('%s', (_n, c) => {
      expect(availableTransitions(def(c), c.state, c.context ?? {})).toEqual(c.expect);
    });
  });

  describe('validate', () => {
    it.each(cases('validate').map((c) => [c.name, c] as const))('%s', (_n, c) => {
      expect(validateTransition(def(c), c.state, c.transition, c.context ?? {})).toEqual(c.expect);
    });
  });

  describe('resolution (generic resolution, then the engine on the resolved workflow)', () => {
    it.each((v.resolution as Array<{ name: string; packs: PackDoc[]; code: string; expect: any }>).map((c) => [c.name, c] as const))('%s', (_n, c) => {
      const r = resolvePacks(c.packs);
      const wf = r.objects[`workflow:${c.code}`];
      expect(r.rejected).toEqual(c.expect.rejected);
      expect((wf.transitions as Array<{ code: string }>).map((t) => t.code)).toEqual(c.expect.transition_codes);
      expect(workflowErrors(wf)).toEqual(c.expect.errors);
      const a = c.expect.available;
      expect(availableTransitions(wf, a.state, a.context)).toEqual(a.result);
      const t = c.expect.validate;
      expect(validateTransition(wf, t.state, t.transition, t.context)).toEqual(t.result);
    });
  });
});

describe('workflow engine: behaviour outside the vectors', () => {
  const wf = v.workflows.pension;

  it('a guard over the expression budget is a guard_error "budget" (both engines: 10 000 operations per guard)', () => {
    const big = { ...wf, transitions: [{ code: 'lourde', from: ['demande'], to: 'admis', guard: `size([${Array(10_001).fill('1').join(', ')}]) > 0` }] };
    expect(validateTransition(big, 'demande', 'lourde', {})).toEqual({ ok: false, error: 'guard_error', expr_error: 'budget' });
  });

  it('the returned actions are copies: mutating them does not touch the workflow', () => {
    const r = validateTransition(wf, 'demande', 'admettre', { subject: { rabies_status: 'a_jour' } });
    if (!r.ok) throw new Error('expected ok');
    (r.actions[0] as Record<string, unknown>).template = 'x';
    expect(wf.transitions[0].actions[0].template).toBe('pension_admission');
  });

  it('the action catalogue is the one of ENGINES.md §7', () => {
    expect([...WORKFLOW_ACTION_TYPES]).toEqual(['notify', 'create_task', 'set_field', 'emit_event']);
  });

  it('measures the evaluation of every transition of a state (EF-PAR-08 budget, mesure)', () => {
    const ctx = { subject: { rabies_status: 'a_jour' } };
    const n = 10_000;
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < n; i++) availableTransitions(wf, 'demande', ctx);
    const perCallUs = Number(process.hrtime.bigint() - t0) / 1000 / n;
    // eslint-disable-next-line no-console
    console.log(`workflows TS: availableTransitions(pension, demande) = ${perCallUs.toFixed(1)} us par appel (${n} appels)`);
    // Worst case of one guard, close to the 10 000 operation budget (the TS evaluator parses at every call).
    const big = { ...wf, transitions: [{ code: 'lourde', from: ['demande'], to: 'admis', guard: `size([${Array(9990).fill('1').join(', ')}]) > 0` }] };
    const t1 = process.hrtime.bigint();
    const r = availableTransitions(big, 'demande', {});
    // eslint-disable-next-line no-console
    console.log(`workflows TS: garde proche du budget : analyse + evaluation = ${(Number(process.hrtime.bigint() - t1) / 1000).toFixed(0)} us`);
    expect(r).toEqual({ ok: true, transitions: [{ code: 'lourde', to: 'admis', allowed: true }] });
    expect(perCallUs).toBeGreaterThan(0);
  });
});
