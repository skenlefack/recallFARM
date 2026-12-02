/**
 * packages/params/vectors/workflows.json (version 1), every group: ENGINES.md §7, EF-PAR-08, RG-PAR-02.
 * The Dart twin (apps/mobile/test/engines/workflows_test.dart) reads the same file: a divergence fails one of them.
 */
import { loadVectors } from './packs-loader';
import { resolvePacks } from './resolution';
import { PackDoc } from './types';
import { AvailableResult, availableTransitions, logGuardException, validateTransition, ValidateResult, workflowErrors, WorkflowIssue, WORKFLOW_ACTION_TYPES } from './workflows';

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

/** A case of the `resolution` group (typed: no `any`, revue v8-workflows m8). */
interface ResolutionCase {
  name: string;
  packs: PackDoc[];
  code: string;
  expect: {
    rejected: unknown[];
    transition_codes: string[];
    errors: WorkflowIssue[];
    available: { state: unknown; context: Record<string, unknown>; result: AvailableResult };
    validate: { state: unknown; transition: unknown; context: Record<string, unknown>; result: ValidateResult };
  };
}

/** Opt-in benches (like test/perf): WORKFLOWS_BENCH=1 npx jest src/params/engine/workflows.spec.ts */
const bench = process.env.WORKFLOWS_BENCH === '1' ? it : it.skip;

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
    it.each((v.resolution as ResolutionCase[]).map((c) => [c.name, c] as const))('%s', (_n, c) => {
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

  it('a guard over the expression budget is a guard_error "budget" (both engines: 1 000 UTF-16 code units of source, Q-PAR-WF-03)', () => {
    const big = { ...wf, transitions: [{ code: 'lourde', from: ['demande'], to: 'admis', guard: `size([${Array(10_001).fill('1').join(', ')}]) > 0` }] };
    expect(validateTransition(big, 'demande', 'lourde', {})).toEqual({ ok: false, error: 'guard_error', expr_error: 'budget' });
    const longest = `size([${Array(494).fill('1').join(',')}]) >= 0`; // 1 000 code units: accepted
    expect(longest.length).toBe(1000);
    const atLimit = { ...wf, transitions: [{ code: 'lourde', from: ['demande'], to: 'admis', guard: longest }] };
    expect(validateTransition(atLimit, 'demande', 'lourde', {})).toMatchObject({ ok: true });
    const over = { ...wf, transitions: [{ code: 'lourde', from: ['demande'], to: 'admis', guard: ` ${longest}` }] };
    expect(validateTransition(over, 'demande', 'lourde', {})).toEqual({ ok: false, error: 'guard_error', expr_error: 'budget' });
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

  it('an exception outside the language blocks that transition only, as guard_error / internal, and is logged (m5)', () => {
    const hostile = { subject: Object.defineProperty({}, 'rabies_status', { get: () => { throw new Error('boom'); }, enumerable: true }) };
    const logged: Array<[string, unknown]> = [];
    const log = (t: string, e: unknown) => logged.push([t, e]);
    expect(availableTransitions(wf, 'demande', hostile, log)).toEqual({
      ok: true,
      transitions: [
        { code: 'admettre', to: 'admis', allowed: false, reason: 'guard_error', expr_error: 'internal' },
        { code: 'differer', to: 'differe', allowed: false, reason: 'guard_error', expr_error: 'internal' },
        { code: 'refuser', to: 'refuse', allowed: true },
      ],
    });
    expect(logged.map(([t, e]) => [t, (e as Error).message])).toEqual([['admettre', 'boom'], ['differer', 'boom']]);
    expect(validateTransition(wf, 'demande', 'admettre', hostile, log)).toEqual({ ok: false, error: 'guard_error', expr_error: 'internal' });
  });

  it('the default logger writes one structured line on stderr', () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const hostile = { subject: Object.defineProperty({}, 'rabies_status', { get: () => { throw 'pas une Error'; } }) };
      expect(validateTransition(wf, 'demande', 'admettre', hostile)).toEqual({ ok: false, error: 'guard_error', expr_error: 'internal' });
      logGuardException('t', new Error('e'));
      const lines = spy.mock.calls.map((c) => JSON.parse(String(c[0])));
      expect(lines[0]).toEqual({ msg: 'workflow_guard_exception', transition: 'admettre', error: 'pas une Error', stack: null });
      expect(lines[1]).toMatchObject({ msg: 'workflow_guard_exception', transition: 't', error: 'e' });
      // The call stack is logged (N3): it names this test file.
      expect(lines[1].stack).toEqual(expect.stringContaining('workflows.spec.ts'));
      const noStack = new Error('sans pile');
      noStack.stack = undefined;
      logGuardException('u', noStack);
      expect(JSON.parse(String(spy.mock.calls[2][0]))).toEqual({ msg: 'workflow_guard_exception', transition: 'u', error: 'sans pile', stack: null });
    } finally {
      spy.mockRestore();
    }
  });

  it('realistic workflow: every transition of a state under 1 ms per call (10 ms budget, dossier 12 §5; margin for a slow phone)', () => {
    const ctx = { subject: { rabies_status: 'a_jour' } };
    const n = 2_000;
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < n; i++) availableTransitions(wf, 'demande', ctx);
    const perCallUs = Number(process.hrtime.bigint() - t0) / 1000 / n;
    expect(perCallUs).toBeLessThan(1000);
  });

  bench('bench: realistic workflow and the heaviest guards within the 1 000 code units of source (figures printed)', () => {
    const ctx = { subject: { rabies_status: 'a_jour' } };
    const n = 10_000;
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < n; i++) availableTransitions(wf, 'demande', ctx);
    const perCallUs = Number(process.hrtime.bigint() - t0) / 1000 / n;
    // eslint-disable-next-line no-console
    console.log(`workflows TS: availableTransitions(pension, demande) = ${perCallUs.toFixed(1)} us par appel (${n} appels)`);
    // Worst guards allowed by the source limit (Q-PAR-WF-03): the widest list and the deepest nesting, parsed and
    // evaluated at the first call (cold cache), then evaluated again from the parse cache.
    const guards: Array<[string, string]> = [
      ['liste', `size([${Array(494).fill('1').join(',')}]) >= 0`],
      ['imbrication', `${'('.repeat(494)}true${')'.repeat(494)} == true`],
    ];
    for (const [label, guard] of guards) {
      expect(guard.length).toBeLessThanOrEqual(1000);
      const big = { ...wf, transitions: [{ code: 'lourde', from: ['demande'], to: 'admis', guard }] };
      const t1 = process.hrtime.bigint();
      const r = availableTransitions(big, 'demande', {});
      const coldUs = Number(process.hrtime.bigint() - t1) / 1000;
      const t2 = process.hrtime.bigint();
      for (let i = 0; i < 100; i++) availableTransitions(big, 'demande', {});
      const warmUs = Number(process.hrtime.bigint() - t2) / 1000 / 100;
      // eslint-disable-next-line no-console
      console.log(`workflows TS: garde ${label} (${guard.length} car.) : premier appel = ${coldUs.toFixed(0)} us, appels suivants = ${warmUs.toFixed(0)} us`);
      expect(r).toEqual({ ok: true, transitions: [{ code: 'lourde', to: 'admis', allowed: true }] });
    }
  });
});
