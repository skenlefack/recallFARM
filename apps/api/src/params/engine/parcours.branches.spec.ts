/**
 * Branch coverage of the parcours engine (ENGINES.md §9, MP-PARC-01): every guard and every refusal the shared vectors
 * (parcours.spec.ts) do not reach. Expectations are written by hand from ENGINES.md §9 and the architect's oracle; a case
 * that reveals a behaviour the Dart twin must share belongs in packages/params/vectors/parcours.json (architect only).
 */
import { loadVectors } from './packs-loader';
import * as P from './parcours';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const V = loadVectors('parcours');
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const mini = (patch: Record<string, unknown> = {}): Json => {
  const d = clone(V.fixtures.mini);
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete d[k];
    else d[k] = clone(v);
  }
  return d;
};
/** Smallest valid document: one phase, no list. */
const bare = (extra: Record<string, unknown> = {}): Json => ({
  kind: 'parcours',
  code: 'z',
  version: '1.0.0',
  level: 'global',
  subject: { type: 'batch', species: 'esp_a' },
  duration_days: 10,
  phases: [{ code: 'a', from_day: 0, to_day: 9 }],
  ...extra,
});
const errs = (extra: Record<string, unknown>): P.ParcoursIssue[] => P.parcoursErrors(bare(extra));
const XAF = { currency: 'XAF', start_date: '2026-03-01' };
const policy: P.TrackingPolicy = clone(V.fixtures.policy);
const integer = (code: string, extra: Record<string, unknown> = {}): Json => ({ code, type: 'integer', default: 1, min: 0, max: 2, adjustable: true, ...extra });

describe('parcours engine: dates', () => {
  it('strict YYYY-MM-DD with a real calendar, any year', () => {
    expect(P.parcoursDay('1970-01-02')).toBe(1);
    expect(P.parcoursDay('2024-02-29')).not.toBeNull();
    expect(P.parcoursDay('2000-02-29')).not.toBeNull();
    expect(P.parcoursDay('1900-02-29')).toBeNull();
    expect(P.parcoursDay('2026-02-29')).toBeNull();
    expect(P.parcoursDay('2026-00-10')).toBeNull();
    expect(P.parcoursDay('2026-13-10')).toBeNull();
    expect(P.parcoursDay('2026-01-00')).toBeNull();
    expect(P.parcoursDay('2026-1-01')).toBeNull();
    expect(P.parcoursDay(20260101)).toBeNull();
    // Years below 100 are real years (no Date.UTC two-digit mapping).
    expect(P.parcoursDate(P.parcoursDay('0050-03-01')!)).toBe('0050-03-01');
  });
});

describe('parcours engine: parcoursErrors', () => {
  it('a bare document is valid', () => {
    expect(errs({})).toEqual([]);
    expect(errs({ tasks: null, health_steps: null, params: null, kpis: null, alerts: null, budget_lines: null, milestones: null, anchor: null, start_date_adjust: null, lead_days: null })).toEqual([]);
  });

  it('duration, lead days, lists that are not lists', () => {
    expect(errs({ duration_days: 0 })).toEqual([{ path: 'duration_days', code: 'duration_invalid' }]);
    expect(errs({ duration_days: 3651 })).toEqual([{ path: 'duration_days', code: 'duration_invalid' }]);
    expect(errs({ lead_days: 91 })).toEqual([{ path: 'lead_days', code: 'lead_days_invalid' }]);
    expect(errs({ lead_days: 'x' })).toEqual([{ path: 'lead_days', code: 'lead_days_invalid' }]);
    expect(errs({ tasks: {} })).toEqual([{ path: 'tasks', code: 'tasks_invalid' }]);
    expect(errs({ health_steps: new Array(201).fill(null) })).toEqual([{ path: 'health_steps', code: 'health_steps_invalid' }]);
    expect(errs({ params: 'x' })).toEqual([{ path: 'params', code: 'params_invalid' }]);
    expect(errs({ params: new Array(51).fill(null) })).toEqual([{ path: 'params', code: 'params_invalid' }]);
    expect(errs({ kpis: 1 })).toEqual([{ path: 'kpis', code: 'kpis_invalid' }]);
    expect(errs({ alerts: 1 })).toEqual([{ path: 'alerts', code: 'alerts_invalid' }]);
    expect(errs({ budget_lines: 1 })).toEqual([{ path: 'budget_lines', code: 'budget_lines_invalid' }]);
    expect(errs({ milestones: new Array(21).fill(null) })).toEqual([{ path: 'milestones', code: 'milestones_invalid' }]);
  });

  it('unknown duration: days are bounded by the maximum duration', () => {
    expect(errs({ duration_days: 'x', phases: [{ code: 'a', from_day: 0, to_day: 3649 }], tasks: [{ code: 't', day: 3649 }] })).toEqual([{ path: 'duration_days', code: 'duration_invalid' }]);
  });

  it('phases', () => {
    expect(errs({ phases: [] })).toEqual([{ path: 'phases', code: 'phases_invalid' }]);
    expect(errs({ phases: 'x' })).toEqual([{ path: 'phases', code: 'phases_invalid' }]);
    expect(errs({ phases: new Array(61).fill({}) })).toEqual([{ path: 'phases', code: 'phases_invalid' }]);
    expect(errs({ phases: [{ code: 'a', from_day: 0, to_day: 4 }, 3, { code: 'b', from_day: 6, to_day: 9 }] })).toEqual([{ path: 'phases[1]', code: 'phase_invalid' }]);
    expect(errs({ phases: [{ code: 'A', from_day: 0, to_day: 4 }, { code: 'a', from_day: 5, to_day: 9 }] })).toEqual([{ path: 'phases[0].code', code: 'phase_code_invalid' }]);
    expect(errs({ phases: [{ code: 5, from_day: 0, to_day: 9 }] })).toEqual([{ path: 'phases[0].code', code: 'phase_code_invalid' }]);
    expect(errs({ phases: [{ code: 'a', from_day: 0, to_day: 4 }, { code: 'a', from_day: 5, to_day: 9 }] })).toEqual([{ path: 'phases[1].code', code: 'phase_duplicate' }]);
    expect(errs({ phases: [{ code: 'a', from_day: 0, to_day: 4 }, { code: 'b', from_day: 8, to_day: 5 }, { code: 'c', from_day: 3, to_day: 9 }] })).toEqual([
      { path: 'phases[1]', code: 'phase_bounds' },
    ]);
    expect(errs({ phases: [{ code: 'a', from_day: -1, to_day: 9 }] })).toEqual([{ path: 'phases[0]', code: 'phase_bounds' }]);
    expect(errs({ phases: [{ code: 'a', from_day: 0, to_day: 3650 }] })).toEqual([
      { path: 'phases[0]', code: 'phase_bounds' },
      { path: 'phases', code: 'phase_end' },
    ]);
    // A last phase that is not an object or has no readable end is reported once, by phase_invalid / phase_bounds.
    expect(errs({ phases: [{ code: 'a', from_day: 0, to_day: 9 }, null] })).toEqual([{ path: 'phases[1]', code: 'phase_invalid' }]);
  });

  it('params', () => {
    expect(errs({ params: [null] })).toEqual([{ path: 'params[0]', code: 'param_invalid' }]);
    expect(errs({ params: [{ code: 'P' }] })).toEqual([{ path: 'params[0].code', code: 'param_code_invalid' }]);
    expect(errs({ params: [integer('p'), integer('p')] })).toEqual([{ path: 'params[1].code', code: 'param_duplicate' }]);
    expect(errs({ params: [integer('p', { default: 3 })] })).toEqual([{ path: 'params[0]', code: 'param_bounds' }]);
    expect(errs({ params: [{ code: 'p', type: 'decimal', default: 1.0001, min: 0, max: 2, adjustable: false }] })).toEqual([{ path: 'params[0]', code: 'param_bounds' }]);
    expect(errs({ params: [{ code: 'p', type: 'decimal', default: 1.5, min: 0, max: 2, adjustable: false }] })).toEqual([]);
    expect(errs({ params: [{ code: 'p', type: 'choice', default: 'c', values: ['a', 'b'], adjustable: false }] })).toEqual([{ path: 'params[0]', code: 'param_values' }]);
    expect(errs({ params: [{ code: 'p', type: 'choice', default: 'a', values: ['a', 'a'], adjustable: false }] })).toEqual([{ path: 'params[0]', code: 'param_values' }]);
    expect(errs({ params: [{ code: 'p', type: 'choice', default: 'a', values: [], adjustable: false }] })).toEqual([{ path: 'params[0]', code: 'param_values' }]);
    expect(errs({ params: [{ code: 'p', type: 'choice', default: 'a', values: ['a', 'B'], adjustable: false }] })).toEqual([{ path: 'params[0]', code: 'param_values' }]);
    expect(errs({ params: [{ code: 'p', type: 'text', adjustable: false }] })).toEqual([{ path: 'params[0].type', code: 'param_type_invalid' }]);
    expect(errs({ params: [integer('p', { adjustable: 'oui' })] })).toEqual([{ path: 'params[0].adjustable', code: 'param_adjustable_invalid' }]);
    expect(errs({ params: [integer('p', { adjustable: false, sanitary: true })] })).toEqual([]);
    const money = (bc: unknown): P.ParcoursIssue[] => errs({ params: [{ code: 'p', type: 'money', by_currency: bc, adjustable: true }] });
    expect(money({ XAF: { default: 10 } })).toEqual([]);
    expect(money({ XAF: { default: 10, min: 0, max: 10 } })).toEqual([]);
    expect(money({})).toEqual([{ path: 'params[0]', code: 'param_money' }]);
    expect(money([])).toEqual([{ path: 'params[0]', code: 'param_money' }]);
    expect(money({ xaf: { default: 10 } })).toEqual([{ path: 'params[0]', code: 'param_money' }]);
    expect(money({ XAF: 10 })).toEqual([{ path: 'params[0]', code: 'param_money' }]);
    expect(money({ XAF: { default: -1 } })).toEqual([{ path: 'params[0]', code: 'param_money' }]);
    expect(money({ XAF: { default: 1.5 } })).toEqual([{ path: 'params[0]', code: 'param_money' }]);
    expect(money({ XAF: { default: 10, min: -1 } })).toEqual([{ path: 'params[0]', code: 'param_money' }]);
    expect(money({ XAF: { default: 10, min: 0.5 } })).toEqual([{ path: 'params[0]', code: 'param_money' }]);
    expect(money({ XAF: { default: 10, max: 9 } })).toEqual([{ path: 'params[0]', code: 'param_money' }]);
    expect(money({ XAF: { default: 10, max: 10.5 } })).toEqual([{ path: 'params[0]', code: 'param_money' }]);
  });

  it('tasks', () => {
    const t = (task: unknown, extra: Record<string, unknown> = {}): P.ParcoursIssue[] => errs({ tasks: [task], ...extra });
    expect(t(null)).toEqual([{ path: 'tasks[0]', code: 'task_invalid' }]);
    expect(t({ code: 'X', day: 1 })).toEqual([{ path: 'tasks[0].code', code: 'task_code_invalid' }]);
    expect(t({ code: 3, day: 1 })).toEqual([{ path: 'tasks[0].code', code: 'task_code_invalid' }]);
    expect(errs({ tasks: [{ code: 'x', day: 1 }, { code: 'x', day: 2 }] })).toEqual([{ path: 'tasks[1].code', code: 'task_duplicate' }]);
    expect(t({ code: 'x', day: 1, phase: 'zz' })).toEqual([{ path: 'tasks[0].phase', code: 'task_phase_unknown' }]);
    expect(t({ code: 'x', day: 1, phase: 4 })).toEqual([{ path: 'tasks[0].phase', code: 'task_phase_unknown' }]);
    // A phase whose code is known but whose bounds are invalid gives no range to the task.
    expect(errs({ phases: [{ code: 'a', from_day: 0, to_day: 9 }, { code: 'b', from_day: 'x', to_day: 9 }], tasks: [{ code: 'x', phase: 'b', day: 1 }] })).toEqual([
      { path: 'phases[1]', code: 'phase_bounds' },
    ]);
    expect(t({ code: 'x' })).toEqual([{ path: 'tasks[0]', code: 'task_schedule' }]);
    expect(t({ code: 'x', day: 1, to_day: 3 })).toEqual([{ path: 'tasks[0]', code: 'task_schedule' }]);
    expect(t({ code: 'x', day: 1, from_day: 3 })).toEqual([{ path: 'tasks[0]', code: 'task_schedule' }]);
    expect(t({ code: 'x', day: 1.5 })).toEqual([{ path: 'tasks[0].day', code: 'task_day_invalid' }]);
    expect(t({ code: 'x', day: -1 })).toEqual([{ path: 'tasks[0].day', code: 'task_day_invalid' }]);
    expect(t({ code: 'x', day: 10 })).toEqual([{ path: 'tasks[0].day', code: 'task_day_invalid' }]);
    expect(t({ code: 'x', day: 1, phase: 'a' })).toEqual([]);
    // day_param
    expect(t({ code: 'x', day_param: 'zz' })).toEqual([{ path: 'tasks[0].day_param', code: 'task_day_param_invalid' }]);
    expect(t({ code: 'x', day_param: 'p' }, { params: [{ code: 'p', type: 'decimal', default: 1, min: 0, max: 2, adjustable: true }] })).toEqual([
      { path: 'tasks[0].day_param', code: 'task_day_param_invalid' },
    ]);
    expect(t({ code: 'x', day_param: 'p' }, { params: [integer('p', { min: -1, default: 0 })] })).toEqual([{ path: 'tasks[0].day_param', code: 'task_day_param_invalid' }]);
    expect(t({ code: 'x', day_param: 'p' }, { params: [integer('p', { max: 10 })] })).toEqual([{ path: 'tasks[0].day_param', code: 'task_day_param_invalid' }]);
    const two = [
      { code: 'a', from_day: 0, to_day: 4 },
      { code: 'b', from_day: 5, to_day: 9 },
    ];
    expect(t({ code: 'x', day_param: 'p', phase: 'a' }, { params: [integer('p')] })).toEqual([]);
    expect(t({ code: 'x', day_param: 'p', phase: 'b' }, { phases: two, params: [integer('p', { min: 4, default: 5, max: 6 })] })).toEqual([
      { path: 'tasks[0].day_param', code: 'task_day_outside_phase' },
    ]);
    expect(t({ code: 'x', day_param: 'p', phase: 'a' }, { phases: two, params: [integer('p', { min: 4, default: 5, max: 6 })] })).toEqual([
      { path: 'tasks[0].day_param', code: 'task_day_outside_phase' },
    ]);
    // every_days
    expect(t({ code: 'x', every_days: 0 })).toEqual([{ path: 'tasks[0].every_days', code: 'task_every_invalid' }]);
    expect(t({ code: 'x', every_days: 366 })).toEqual([{ path: 'tasks[0].every_days', code: 'task_every_invalid' }]);
    expect(t({ code: 'x', every_days: 'x' })).toEqual([{ path: 'tasks[0].every_days', code: 'task_every_invalid' }]);
    expect(t({ code: 'x', every_days: 2 })).toEqual([]);
    expect(t({ code: 'x', every_days: 2, from_day: 'a' })).toEqual([{ path: 'tasks[0]', code: 'task_range_invalid' }]);
    expect(t({ code: 'x', every_days: 2, to_day: 'a' })).toEqual([{ path: 'tasks[0]', code: 'task_range_invalid' }]);
    expect(t({ code: 'x', every_days: 2, from_day: -1 })).toEqual([{ path: 'tasks[0]', code: 'task_range_invalid' }]);
    expect(t({ code: 'x', every_days: 2, from_day: 5, to_day: 4 })).toEqual([{ path: 'tasks[0]', code: 'task_range_invalid' }]);
    expect(t({ code: 'x', every_days: 2, to_day: 10 })).toEqual([{ path: 'tasks[0]', code: 'task_range_invalid' }]);
    expect(t({ code: 'x', every_days: 2, phase: 'b', from_day: 4 }, { phases: two })).toEqual([{ path: 'tasks[0]', code: 'task_range_invalid' }]);
    expect(t({ code: 'x', every_days: 2, phase: 'a', to_day: 5 }, { phases: two })).toEqual([{ path: 'tasks[0]', code: 'task_range_invalid' }]);
    // windows, late limit, adjustable windows
    for (const w of [1, { before_days: -1, after_days: 0 }, { before_days: 0, after_days: 366 }, { before_days: 366, after_days: 0 }, { before_days: 0, after_days: -1 }, { before_days: 'a', after_days: 0 }, { before_days: 0 }])
      expect(t({ code: 'x', day: 1, window: w })).toEqual([{ path: 'tasks[0].window', code: 'task_window_invalid' }]);
    expect(t({ code: 'x', day: 1, late_limit_days: 366 })).toEqual([{ path: 'tasks[0].late_limit_days', code: 'task_late_limit_invalid' }]);
    expect(t({ code: 'x', day: 1, late_limit_days: -1 })).toEqual([{ path: 'tasks[0].late_limit_days', code: 'task_late_limit_invalid' }]);
    expect(t({ code: 'x', day: 1, late_limit_days: 1.5 })).toEqual([{ path: 'tasks[0].late_limit_days', code: 'task_late_limit_invalid' }]);
    expect(t({ code: 'x', day: 1, late_limit_days: 3 })).toEqual([]);
    expect(t({ code: 'x', day: 1, sanitary: true, window_adjust: { before_max: 1, after_max: 1 } })).toEqual([{ path: 'tasks[0].window_adjust', code: 'task_window_adjust_forbidden' }]);
    expect(t({ code: 'x', day: 1, window_adjust: { before_max: 1, after_max: 1 } })).toEqual([]);
    expect(t({ code: 'x', day: 1, window: 3, window_adjust: { before_max: 1, after_max: 1 } })).toEqual([{ path: 'tasks[0].window', code: 'task_window_invalid' }]);
    for (const wa of [
      2,
      { before_max: 'a', after_max: 1 },
      { before_max: 1, after_max: 'a' },
      { before_max: -1, after_max: 1 },
      { before_max: 1, after_max: -1 },
      { before_max: 366, after_max: 1 },
      { before_max: 1, after_max: 366 },
    ])
      expect(t({ code: 'x', day: 1, window_adjust: wa })).toEqual([{ path: 'tasks[0].window_adjust', code: 'task_window_adjust_invalid' }]);
    expect(t({ code: 'x', day: 1, window: { before_days: 2, after_days: 0 }, window_adjust: { before_max: 1, after_max: 1 } })).toEqual([
      { path: 'tasks[0].window_adjust', code: 'task_window_adjust_invalid' },
    ]);
    expect(t({ code: 'x', day: 1, window: { before_days: 0, after_days: 2 }, window_adjust: { before_max: 1, after_max: 1 } })).toEqual([
      { path: 'tasks[0].window_adjust', code: 'task_window_adjust_invalid' },
    ]);
  });

  it('health steps', () => {
    const s = (step: unknown): P.ParcoursIssue[] => errs({ health_steps: [step] });
    expect(s(null)).toEqual([{ path: 'health_steps[0]', code: 'step_invalid' }]);
    expect(s({ code: 'S', disease: 'd', offset_days: 1 })).toEqual([{ path: 'health_steps[0].code', code: 'step_code_invalid' }]);
    expect(s({ code: 3, disease: 'd', offset_days: 1 })).toEqual([{ path: 'health_steps[0].code', code: 'step_code_invalid' }]);
    expect(s({ code: 's', disease: 'D', offset_days: 1 })).toEqual([{ path: 'health_steps[0].disease', code: 'step_disease_invalid' }]);
    expect(s({ code: 's', disease: 4, offset_days: 1 })).toEqual([{ path: 'health_steps[0].disease', code: 'step_disease_invalid' }]);
    expect(s({ code: 's', disease: 'd', offset_days: 'x' })).toEqual([{ path: 'health_steps[0].offset_days', code: 'step_offset_invalid' }]);
    expect(s({ code: 's', disease: 'd', offset_days: -1 })).toEqual([{ path: 'health_steps[0].offset_days', code: 'step_offset_invalid' }]);
    expect(s({ code: 's', disease: 'd', offset_days: 10 })).toEqual([{ path: 'health_steps[0].offset_days', code: 'step_offset_invalid' }]);
    expect(s({ code: 's', disease: 'd', offset_days: 1, window: { before_days: 0, after_days: 400 } })).toEqual([{ path: 'health_steps[0].window', code: 'step_window_invalid' }]);
    expect(s({ code: 's', disease: 'd', offset_days: 1, window: null })).toEqual([]);
  });

  it('indicators', () => {
    const k = (kpi: unknown): P.ParcoursIssue[] => errs({ kpis: [kpi] });
    const ok = { code: 'k', kpi: 'kx', direction: 'max', target: 1 };
    expect(k(ok)).toEqual([]);
    expect(k(null)).toEqual([{ path: 'kpis[0]', code: 'kpi_invalid' }]);
    expect(k({ ...ok, code: 'K' })).toEqual([{ path: 'kpis[0].code', code: 'kpi_code_invalid' }]);
    expect(k({ ...ok, code: 1 })).toEqual([{ path: 'kpis[0].code', code: 'kpi_code_invalid' }]);
    expect(errs({ kpis: [ok, ok] })).toEqual([{ path: 'kpis[1].code', code: 'kpi_duplicate' }]);
    expect(k({ ...ok, kpi: 'KX' })).toEqual([{ path: 'kpis[0].kpi', code: 'kpi_ref_invalid' }]);
    expect(k({ ...ok, kpi: 1 })).toEqual([{ path: 'kpis[0].kpi', code: 'kpi_ref_invalid' }]);
    expect(k({ ...ok, direction: 'up' })).toEqual([{ path: 'kpis[0].direction', code: 'kpi_direction_invalid' }]);
    expect(k({ ...ok, direction: 'min' })).toEqual([]);
    expect(k({ ...ok, target: null })).toEqual([{ path: 'kpis[0]', code: 'kpi_target_invalid' }]);
    expect(k({ ...ok, target: 'x' })).toEqual([{ path: 'kpis[0].target', code: 'kpi_target_invalid' }]);
    const curve = (c: unknown): P.ParcoursIssue[] => k({ ...ok, target: null, curve: c });
    expect(curve([{ day: 0, value: 1 }, { day: 2, value: 2 }])).toEqual([]);
    for (const c of [
      'x',
      [{ day: 0, value: 1 }],
      new Array(401).fill(0).map((_x, i) => ({ day: i, value: 1 })),
      [{ day: 0, value: 1 }, 3],
      [{ day: 0, value: 1 }, { day: 1.5, value: 2 }],
      [{ day: -1, value: 1 }, { day: 2, value: 2 }],
      [{ day: 0, value: 1 }, { day: 10, value: 2 }],
      [{ day: 0, value: 1 }, { day: 2, value: 'x' }],
      [{ day: 2, value: 1 }, { day: 2, value: 2 }],
    ])
      expect(curve(c)).toEqual([{ path: 'kpis[0].curve', code: 'kpi_curve_invalid' }]);
    expect(k({ ...ok, tolerance_pct: 101 })).toEqual([{ path: 'kpis[0].tolerance_pct', code: 'kpi_tolerance_invalid' }]);
    expect(k({ ...ok, tolerance_pct: -1 })).toEqual([{ path: 'kpis[0].tolerance_pct', code: 'kpi_tolerance_invalid' }]);
    expect(k({ ...ok, tolerance_pct: 'x' })).toEqual([{ path: 'kpis[0].tolerance_pct', code: 'kpi_tolerance_invalid' }]);
  });

  it('alerts', () => {
    const kpis = [{ code: 'k', kpi: 'kx', direction: 'max', target: 1 }];
    const ok = { code: 'a', kpi: 'k', op: '>=', threshold: 1, severity: 'critique' };
    const al = (a: unknown): P.ParcoursIssue[] => errs({ kpis, alerts: [a] });
    expect(al(ok)).toEqual([]);
    expect(al(null)).toEqual([{ path: 'alerts[0]', code: 'alert_invalid' }]);
    expect(al({ ...ok, code: 'A' })).toEqual([{ path: 'alerts[0].code', code: 'alert_code_invalid' }]);
    expect(al({ ...ok, code: 2 })).toEqual([{ path: 'alerts[0].code', code: 'alert_code_invalid' }]);
    expect(errs({ kpis, alerts: [ok, ok] })).toEqual([{ path: 'alerts[1].code', code: 'alert_duplicate' }]);
    expect(al({ ...ok, op: '==' })).toEqual([{ path: 'alerts[0].op', code: 'alert_op_invalid' }]);
    expect(al({ ...ok, threshold: null })).toEqual([{ path: 'alerts[0].threshold', code: 'alert_threshold_invalid' }]);
    expect(al({ ...ok, threshold: 'x' })).toEqual([{ path: 'alerts[0].threshold', code: 'alert_threshold_invalid' }]);
    expect(al({ ...ok, threshold_curve: [{ day: 0, value: 1 }, { day: 1, value: 2 }] })).toEqual([{ path: 'alerts[0].threshold', code: 'alert_threshold_invalid' }]);
    const tc = (c: unknown): P.ParcoursIssue[] => al({ ...ok, threshold: null, threshold_curve: c });
    expect(tc([{ day: 0, value: 1 }, { day: 1, value: 2 }])).toEqual([]);
    for (const c of ['x', [{ day: 0, value: 1 }], [{ day: 0, value: 1 }, null], [{ day: 0, value: 1 }, { day: 0.5, value: 1 }], [{ day: 0, value: 1 }, { day: 1, value: 'x' }], [{ day: 1, value: 1 }, { day: 1, value: 2 }]])
      expect(tc(c)).toEqual([{ path: 'alerts[0].threshold_curve', code: 'alert_threshold_invalid' }]);
    expect(al({ ...ok, severity: 'haute' })).toEqual([{ path: 'alerts[0].severity', code: 'alert_severity_invalid' }]);
    expect(al({ ...ok, phases: ['a'] })).toEqual([]);
    expect(al({ ...ok, phases: [] })).toEqual([{ path: 'alerts[0].phases', code: 'alert_phase_unknown' }]);
    expect(al({ ...ok, phases: 'a' })).toEqual([{ path: 'alerts[0].phases', code: 'alert_phase_unknown' }]);
    expect(al({ ...ok, phases: ['zz'] })).toEqual([{ path: 'alerts[0].phases', code: 'alert_phase_unknown' }]);
    // An indicator with an error is not a valid target for an alert.
    expect(errs({ kpis: [{ ...kpis[0], direction: 'x' }], alerts: [ok] })).toEqual([
      { path: 'kpis[0].direction', code: 'kpi_direction_invalid' },
      { path: 'alerts[0].kpi', code: 'alert_kpi_unknown' },
    ]);
  });

  it('budget', () => {
    const money = { code: 'pm', type: 'money', by_currency: { XAF: { default: 10 } }, adjustable: true };
    const loss = { code: 'pl', type: 'decimal', default: 5, min: 0, max: 50, adjustable: true };
    const ok = { code: 'l', kind: 'cout', basis: 'lot', quantity: 1, price_param: 'pm' };
    const b = (l: unknown, extra: Record<string, unknown> = {}): P.ParcoursIssue[] => errs({ params: [money, loss, integer('pi'), integer('pn', { min: -1 })], budget_lines: [l], ...extra });
    expect(b(ok)).toEqual([]);
    expect(b(ok, { budget_loss_param: 'pm' })).toEqual([{ path: 'budget_loss_param', code: 'budget_loss_param_invalid' }]);
    expect(b(ok, { budget_loss_param: 'zz' })).toEqual([{ path: 'budget_loss_param', code: 'budget_loss_param_invalid' }]);
    expect(b({ ...ok, basis: 'sujet_final' }, { budget_loss_param: 'pl' })).toEqual([]);
    expect(b(null)).toEqual([{ path: 'budget_lines[0]', code: 'line_invalid' }]);
    expect(b({ ...ok, code: 'L' })).toEqual([{ path: 'budget_lines[0].code', code: 'line_code_invalid' }]);
    expect(b({ ...ok, code: 1 })).toEqual([{ path: 'budget_lines[0].code', code: 'line_code_invalid' }]);
    expect(errs({ params: [money], budget_lines: [ok, ok] })).toEqual([{ path: 'budget_lines[1].code', code: 'line_duplicate' }]);
    expect(b({ ...ok, kind: 'x' })).toEqual([{ path: 'budget_lines[0].kind', code: 'line_kind_invalid' }]);
    expect(b({ ...ok, kind: 'recette' })).toEqual([]);
    expect(b({ ...ok, basis: 'x' })).toEqual([{ path: 'budget_lines[0].basis', code: 'line_basis_invalid' }]);
    expect(b({ ...ok, basis: 'sujet_initial' })).toEqual([]);
    const q = [{ path: 'budget_lines[0].quantity', code: 'line_quantity_invalid' }];
    expect(b({ ...ok, quantity: null })).toEqual(q);
    expect(b({ ...ok, quantity_param: 'pi' })).toEqual(q);
    expect(b({ ...ok, quantity: 1.0001 })).toEqual(q);
    expect(b({ ...ok, quantity: -1 })).toEqual(q);
    expect(b({ ...ok, quantity: 1e6 + 1 })).toEqual(q);
    expect(b({ ...ok, quantity: null, quantity_param: 'pi' })).toEqual([]);
    expect(b({ ...ok, quantity: null, quantity_param: 'pl' })).toEqual([]);
    expect(b({ ...ok, quantity: null, quantity_param: 'zz' })).toEqual(q);
    expect(b({ ...ok, quantity: null, quantity_param: 'pm' })).toEqual(q);
    expect(b({ ...ok, quantity: null, quantity_param: 'pn' })).toEqual(q);
    expect(b({ ...ok, price_param: 'pi' })).toEqual([{ path: 'budget_lines[0].price_param', code: 'line_price_invalid' }]);
    expect(b({ ...ok, price_param: 'zz' })).toEqual([{ path: 'budget_lines[0].price_param', code: 'line_price_invalid' }]);
  });

  it('milestones, anchor, start date adjustment', () => {
    const m = { code: 'm', day: 1, max_shift_days: 1 };
    expect(errs({ milestones: [m, { ...m, code: 'n', day: 2 }] })).toEqual([]);
    expect(errs({ milestones: [null] })).toEqual([{ path: 'milestones[0]', code: 'milestone_invalid' }]);
    expect(errs({ milestones: [{ ...m, code: 3 }] })).toEqual([{ path: 'milestones[0]', code: 'milestone_invalid' }]);
    expect(errs({ milestones: [{ ...m, code: 'M' }] })).toEqual([{ path: 'milestones[0]', code: 'milestone_invalid' }]);
    expect(errs({ milestones: [m, m] })).toEqual([{ path: 'milestones[1]', code: 'milestone_invalid' }]);
    expect(errs({ milestones: [null, m] })).toEqual([{ path: 'milestones[0]', code: 'milestone_invalid' }]);
    expect(errs({ milestones: [{ ...m, day: 'x' }, { ...m, code: 'n' }] })).toEqual([{ path: 'milestones[0].day', code: 'milestone_day_invalid' }]);
    expect(errs({ milestones: [{ ...m, day: -1 }] })).toEqual([{ path: 'milestones[0].day', code: 'milestone_day_invalid' }]);
    expect(errs({ milestones: [{ ...m, day: 10 }] })).toEqual([{ path: 'milestones[0].day', code: 'milestone_day_invalid' }]);
    expect(errs({ milestones: [{ ...m, max_shift_days: 'x' }] })).toEqual([{ path: 'milestones[0].max_shift_days', code: 'milestone_shift_invalid' }]);
    expect(errs({ milestones: [{ ...m, max_shift_days: -1 }] })).toEqual([{ path: 'milestones[0].max_shift_days', code: 'milestone_shift_invalid' }]);
    expect(errs({ milestones: [{ ...m, max_shift_days: 366 }] })).toEqual([{ path: 'milestones[0].max_shift_days', code: 'milestone_shift_invalid' }]);
    const an = [{ path: 'anchor', code: 'anchor_invalid' }];
    expect(errs({ anchor: { type: 'debut' } })).toEqual([]);
    expect(errs({ anchor: { type: 'cible', target_day: 9 } })).toEqual([]);
    expect(errs({ anchor: 'x' })).toEqual(an);
    expect(errs({ anchor: { type: 'fin' } })).toEqual(an);
    expect(errs({ anchor: { type: 'cible' } })).toEqual(an);
    expect(errs({ anchor: { type: 'cible', target_day: -1 } })).toEqual(an);
    expect(errs({ anchor: { type: 'cible', target_day: 10 } })).toEqual(an);
    const sd = [{ path: 'start_date_adjust', code: 'start_adjust_invalid' }];
    expect(errs({ start_date_adjust: { max_days_before: 30, max_days_after: 90 } })).toEqual([]);
    for (const v of ['x', { max_days_before: 'a', max_days_after: 0 }, { max_days_before: 0, max_days_after: 'a' }, { max_days_before: -1, max_days_after: 0 }, { max_days_before: 0, max_days_after: -1 }, { max_days_before: 0, max_days_after: 91 }])
      expect(errs({ start_date_adjust: v })).toEqual(sd);
  });

  it('lead days open the path before day 0', () => {
    expect(errs({ lead_days: 2, phases: [{ code: 'a', from_day: -2, to_day: 9 }], tasks: [{ code: 'x', every_days: 1 }], health_steps: [{ code: 's', disease: 'd', offset_days: -2 }] })).toEqual([]);
  });
});

describe('parcours engine: resolveParcours', () => {
  const overlay = (extra: Record<string, unknown>): Json => ({ kind: 'parcours', code: 'o', version: '0.1.0', level: 'org', base: { code: 'z', version_range: '^1.0.0' }, ...extra });

  it('version ranges (npm semantics, strict MAJOR.MINOR.PATCH)', () => {
    const cases: [string, string, boolean][] = [
      ['1.2.3', '^1.2.0', true],
      ['2.0.0', '^1.2.0', false],
      ['1.1.9', '^1.2.0', false],
      ['0.2.5', '^0.2.3', true],
      ['0.3.0', '^0.2.3', false],
      ['0.2.2', '^0.2.3', false],
      ['0.0.3', '^0.0.3', true],
      ['0.0.4', '^0.0.3', false],
      ['1.2.9', '~1.2.3', true],
      ['1.3.0', '~1.2.3', false],
      ['1.2.2', '~1.2.3', false],
      ['1.2.3', '=1.2.3', true],
      ['1.2.3', '1.2.3', true],
      ['1.2.4', '1.2.3', false],
      ['1.3.3', '1.2.3', false],
      ['2.2.3', '1.2.3', false],
      ['1.2', '1.2.3', false],
      ['1.2.3', '>1.2.3', false],
    ];
    for (const [v, r, ok] of cases) expect([v, r, P.parcoursRangeSatisfied(v, r)]).toEqual([v, r, ok]);
    expect(P.parcoursRangeSatisfied(1, '^1.0.0')).toBe(false);
    expect(P.parcoursRangeSatisfied('1.0.0', null)).toBe(false);
  });

  it('base incompatible when the overlay has no base', () => {
    expect(P.resolveParcours(bare(), overlay({ base: null })).base_incompatible).toBe(true);
    expect(P.resolveParcours(bare(), overlay({ base: { code: 'other', version_range: '^1.0.0' } })).base_incompatible).toBe(true);
  });

  it('policies: absent, libre, locked, bounded by values, by delta, by min/max, add-only on scalars', () => {
    const g = bare({
      title_key: 't',
      note: 1,
      size: 5,
      tag: 'a',
      shape: { x: 1 },
      override: {
        title_key: { policy: 'libre' },
        note: 'oops',
        size: { policy: 'bornee', min: 2, max: 8 },
        tag: { policy: 'bornee', values: [{ b: 1, a: [1, 2] }, 'c'] },
        weight: { policy: 'bornee', min_delta: -1 },
        color: { policy: 'bornee', max_delta: 1 },
        kind2: { policy: 'ajout_seulement' },
        level2: { policy: 'inconnue' },
        'shape.x': { policy: 'verrouillee' },
        'free.x': { policy: 'libre' },
        'nul.x': null,
      },
    });
    const r = P.resolveParcours(g, overlay({ title_key: 'u', note: 2, size: 9, tag: { a: [1, 2], b: 1 }, weight: 3, color: 'x', kind2: 'y', level2: 1, shape: 3, free: 1, nul: 2, i18n: { fr: { a: 'b' }, en: 3 } }));
    expect(r.rejected).toEqual([
      { property: 'note', reason: 'verrouillee' },
      { property: 'size', reason: 'bornee' },
      { property: 'weight', reason: 'bornee' },
      { property: 'color', reason: 'bornee' },
      { property: 'kind2', reason: 'ajout_seulement' },
      { property: 'level2', reason: 'verrouillee' },
      { property: 'shape', reason: 'verrouillee' },
    ]);
    const d: Json = r.doc;
    expect([d.title_key, d.tag, d.free, d.nul, d.i18n]).toEqual(['u', { a: [1, 2], b: 1 }, 1, 2, { fr: { a: 'b' }, en: {} }]);
    expect(r.stamp).toBe('global:z@1.0.0+org:o@0.1.0');
    const ok = P.resolveParcours(
      bare({ size: 5, weight: 4, shape: { x: 1 }, i18n: { fr: { a: 'z', c: 'd' } }, override: { size: { policy: 'bornee', min: 2 }, height: { policy: 'bornee', max: 8 }, weight: { policy: 'bornee', min_delta: -1, max_delta: 1 }, tag: { policy: 'bornee', values: ['c'] }, 'shape.x': { policy: 'verrouillee' } } }),
      overlay({ size: 9, height: 3, weight: 5, tag: 'x', shape: { x: 2 }, i18n: { fr: { a: 'b' } } }),
    );
    expect(ok.rejected).toEqual([{ property: 'tag', reason: 'bornee' }]);
    expect([ok.doc.size, ok.doc.height, ok.doc.weight, ok.doc.shape, ok.doc.i18n]).toEqual([9, 3, 5, { x: 2 }, { fr: { a: 'b', c: 'd' } }]);
    const low = P.resolveParcours(bare({ size: 5, weight: 4, override: { size: { policy: 'bornee', min: 2, max: 8 }, weight: { policy: 'bornee', min_delta: -1, max_delta: 1 } } }), overlay({ size: 1, weight: 2 }));
    expect(low.rejected).toEqual([
      { property: 'size', reason: 'bornee' },
      { property: 'weight', reason: 'bornee' },
    ]);
    // A delta policy needs a numeric old value.
    expect(P.resolveParcours(bare({ override: { weight: { policy: 'bornee', min_delta: -1 } } }), overlay({ weight: 2 })).rejected).toEqual([{ property: 'weight', reason: 'bornee' }]);
    // Without override object, every property is libre.
    expect(P.resolveParcours(bare({ override: 'x' }), overlay({ size: 3 })).doc.size).toBe(3);
  });

  it('add-only lists: new elements, field policies (dotted or bare), non-coded lists', () => {
    const g = bare({
      tasks: [{ code: 'x', day: 1, label_key: 'a', note: 1 }],
      health_steps: [{ code: 's', disease: 'd', offset_days: 2 }],
      override: { tasks: { policy: 'ajout_seulement' }, 'tasks.label_key': { policy: 'libre' }, note: { policy: 'verrouillee' }, health_steps: { policy: 'ajout_seulement' }, extra: { policy: 'ajout_seulement' } },
    });
    const r = P.resolveParcours(g, overlay({ tasks: [{ code: 'x', label_key: 'b', note: 2, day: 2 }, { code: 'y', day: 3 }], health_steps: [{ code: 't', disease: 'd', offset_days: 3 }], extra: [{ code: 'e' }] }));
    expect(r.rejected).toEqual([{ property: 'tasks.x.note', reason: 'verrouillee' }]);
    const d: Json = r.doc;
    expect(d.tasks).toEqual([
      { code: 'x', day: 2, label_key: 'b', note: 1 },
      { code: 'y', day: 3 },
    ]);
    expect(d.health_steps.map((s: Json) => s.code)).toEqual(['s', 't']);
    expect(d.extra).toEqual([{ code: 'e' }]);
    // A field set to undefined by a TS caller (never in JSON) is copied as is, without throwing.
    expect(P.resolveParcours(g, overlay({ tasks: [{ code: 'x', label_key: undefined }] })).doc.tasks![0].label_key).toBeUndefined();
    // A list whose elements have no code falls back to the scalar rule of the policy.
    expect(P.resolveParcours(g, overlay({ tasks: [{ day: 1 }] })).rejected).toEqual([{ property: 'tasks', reason: 'ajout_seulement' }]);
    expect(P.resolveParcours(g, overlay({ tasks: 'x' })).rejected).toEqual([{ property: 'tasks', reason: 'ajout_seulement' }]);
    expect(P.resolveParcours(bare({ tasks: 'x', override: { tasks: { policy: 'ajout_seulement' } } }), overlay({ tasks: [{ code: 'a' }] })).rejected).toEqual([{ property: 'tasks', reason: 'ajout_seulement' }]);
  });

  it('sanitary tightening, whatever the policies (SEC-PARC-36)', () => {
    const g = bare({
      tasks: [
        { code: 'c', day: 1, critical: true },
        { code: 's', day: 2, sanitary: true, window: { before_days: 1, after_days: 1 } },
        { code: 'n', day: 3 },
        { code: 'gone', day: 4 },
      ],
      health_steps: [{ code: 'h', disease: 'd', offset_days: 2 }],
    });
    const r = P.resolveParcours(
      g,
      overlay({
        tasks: [
          { code: 'c', day: 1, critical: false, window: { before_days: 0, after_days: 1 } },
          { code: 's', day: 2, sanitary: false, window: { before_days: 2, after_days: 0 } },
          { code: 'n', day: 3, window: { before_days: 5, after_days: 5 } },
          'junk',
        ],
        health_steps: [{ code: 'h', disease: 'd', offset_days: 2, window: { before_days: 0, after_days: 3 } }],
      }),
    );
    expect(r.rejected).toEqual([
      { property: 'tasks.c.critical', reason: 'desserrement' },
      { property: 'tasks.c.window', reason: 'desserrement' },
      { property: 'tasks.s.sanitary', reason: 'desserrement' },
      { property: 'tasks.s.window', reason: 'desserrement' },
      { property: 'health_steps.h.window', reason: 'desserrement' },
    ]);
    const d: Json = r.doc;
    expect(d.tasks[0]).toEqual({ code: 'c', day: 1, critical: true });
    expect(d.tasks[1]).toEqual({ code: 's', day: 2, sanitary: true, window: { before_days: 1, after_days: 1 } });
    expect(d.tasks[2].window).toEqual({ before_days: 5, after_days: 5 });
    expect(d.health_steps[0].window).toBeUndefined();
    // A tighter window is kept; protected elements missing from the overlay (or a list that is not a list) come back,
    // unprotected ones may go (B1).
    const t = P.resolveParcours(g, overlay({ tasks: [{ code: 's', day: 2, sanitary: true, window: { before_days: 0, after_days: 1 } }], health_steps: 5 }));
    expect(t.rejected).toEqual([
      { property: 'tasks.c', reason: 'desserrement' },
      { property: 'health_steps.h', reason: 'desserrement' },
    ]);
    expect(t.doc.tasks!.map((x) => x.code)).toEqual(['s', 'c']);
    expect(t.doc.health_steps).toEqual([{ code: 'h', disease: 'd', offset_days: 2 }]);
  });

  it('tightening on effective values: steps critical by default, late limits, biosecurity (B1)', () => {
    const g = bare({
      tasks: [{ code: 'c', day: 1, critical: true, late_limit_days: 2 }],
      health_steps: [
        { code: 'h', disease: 'd', offset_days: 2, window: { before_days: 0, after_days: 1 }, late_limit_days: 1 },
        { code: 'k', disease: 'd', offset_days: 3, critical: false },
      ],
      biosecurity: [{ code: 'b1', critical: true, window: { before_days: 0, after_days: 0 } }, { code: 'b2', sanitary: true }, { code: 'b3' }],
    });
    const r = P.resolveParcours(
      g,
      overlay({
        tasks: [{ code: 'c', day: 1, critical: true, late_limit_days: 5 }],
        health_steps: [
          { code: 'h', disease: 'd', offset_days: 2, critical: false, window: { before_days: 0, after_days: 1 } },
          { code: 'k', disease: 'd', offset_days: 3, critical: false, late_limit_days: 9 },
        ],
        biosecurity: [{ code: 'b1', critical: false, window: { before_days: 3, after_days: 3 } }],
      }),
    );
    expect(r.rejected).toEqual([
      { property: 'tasks.c.late_limit_days', reason: 'desserrement' },
      { property: 'health_steps.h.critical', reason: 'desserrement' },
      { property: 'health_steps.h.late_limit_days', reason: 'desserrement' },
      { property: 'biosecurity.b1.critical', reason: 'desserrement' },
      { property: 'biosecurity.b2', reason: 'desserrement' },
    ]);
    const d: Json = r.doc;
    expect(d.health_steps[0].critical).toBeUndefined();
    expect(d.health_steps[0].late_limit_days).toBe(1);
    expect(d.health_steps[1].late_limit_days).toBe(9);
    expect(d.biosecurity.map((x: Json) => x.code)).toEqual(['b1', 'b2']);
    expect(d.biosecurity[0].window).toEqual({ before_days: 3, after_days: 3 });
    // A list replaced by a non-list gets back its protected elements.
    expect(P.resolveParcours(g, overlay({ biosecurity: 'x' })).doc.biosecurity).toEqual([{ code: 'b1', critical: true, window: { before_days: 0, after_days: 0 } }, { code: 'b2', sanitary: true }]);
  });

  it('parameters never loosen (B1): sanitary, fixed, type, bounds, choices, defaults; removed protected ones come back', () => {
    const g = bare({
      params: [
        integer('ps', { adjustable: false, sanitary: true, min: 2, max: 8, default: 5 }),
        integer('pf', { adjustable: false }),
        { code: 'pc', type: 'choice', default: 'a', values: ['a', 'b'], adjustable: true },
        integer('pt'),
        integer('pn'),
        integer('pg', { min: 2, max: 8, default: 5 }),
        { code: 'pm', type: 'money', by_currency: { XAF: { default: 10 } }, adjustable: true },
      ],
    });
    const r = P.resolveParcours(
      g,
      overlay({
        params: [
          integer('ps', { adjustable: true, sanitary: false, min: 0, max: 10, default: 9 }),
          { code: 'pc', type: 'choice', default: 'z', values: ['a', 'z'], adjustable: true },
          { code: 'pt', type: 'decimal', default: 1, min: 0, max: 2, adjustable: true },
          integer('pn', { min: 0, max: 1, default: 1 }),
          { code: 'pg', type: 'integer', default: 1, adjustable: true },
          { code: 'pm', type: 'money', by_currency: { XAF: { default: 99 } }, adjustable: true },
          { code: 'px', type: 'integer', default: 1, min: 0, max: 2, adjustable: true },
        ],
      }),
    );
    expect(r.rejected).toEqual([
      { property: 'params.ps.sanitary', reason: 'desserrement' },
      { property: 'params.ps.adjustable', reason: 'desserrement' },
      { property: 'params.ps.min', reason: 'desserrement' },
      { property: 'params.ps.max', reason: 'desserrement' },
      { property: 'params.pf', reason: 'desserrement' },
      { property: 'params.pc.values', reason: 'desserrement' },
      { property: 'params.pt.type', reason: 'desserrement' },
      { property: 'params.pg.min', reason: 'desserrement' },
      { property: 'params.pg.max', reason: 'desserrement' },
    ]);
    const p = (c: string): Json => r.doc.params!.find((x) => x.code === c);
    expect(p('ps')).toMatchObject({ sanitary: true, adjustable: false, min: 2, max: 8, default: 8 });
    expect(p('pf')).toMatchObject({ adjustable: false });
    expect(p('pc')).toMatchObject({ values: ['a', 'b'], default: 'a' });
    expect(p('pt')).toEqual(integer('pt'));
    expect(p('pn')).toMatchObject({ min: 0, max: 1 });
    expect(p('pg')).toMatchObject({ min: 2, max: 8, default: 2 });
    expect(p('pm').by_currency.XAF.default).toBe(99);
    expect(p('px')).toBeDefined();
    // Defaults brought back into the (tightened) bounds, choice default kept when still allowed.
    const low = P.resolveParcours(bare({ params: [integer('pi', { min: 2, max: 8, default: 5 }), { code: 'pc', type: 'choice', default: 'a', values: ['a', 'b'], adjustable: true }] }), overlay({ params: [integer('pi', { min: 3, max: 4, default: 9 }), { code: 'pc', type: 'choice', default: 'b', values: ['b'], adjustable: true }] }));
    expect(low.rejected).toEqual([]);
    expect(low.doc.params).toEqual([integer('pi', { min: 3, max: 4, default: 4 }), { code: 'pc', type: 'choice', default: 'b', values: ['b'], adjustable: true }]);
    // A parameters list replaced by a non-list gets back sanitary and fixed parameters only.
    expect(P.resolveParcours(g, overlay({ params: 'x' })).doc.params!.map((x) => x.code)).toEqual(['ps', 'pf']);
  });

  it('organisation locks tighten only (SEC-PARC-41)', () => {
    const g = bare({
      params: [
        integer('pi', { min: 0, max: 10, default: 5 }),
        { code: 'pd', type: 'decimal', default: 2.5, min: 1, max: 5, adjustable: true },
        { code: 'pc', type: 'choice', default: 'a', values: ['a', 'b'], adjustable: true },
        { code: 'pm', type: 'money', by_currency: { XAF: { default: 10 } }, adjustable: true },
      ],
    });
    const lock = (...locks: unknown[]): P.ResolveResult => P.resolveParcours(g, overlay({ param_locks: locks }));
    const r = lock(
      { code: 'pi', min: 6, max: 8 },
      { code: 'pd', value: 1.5 },
      { code: 'pc', value: 'b', adjustable: false },
      { code: 'pi', adjustable: false },
      'junk',
      { code: 'zz' },
      { code: 'pm', min: 1 },
      { code: 'pc', max: 1 },
      { code: 'pd', min: 'x' },
      { code: 'pd', min: 0 },
      { code: 'pd', min: 6 },
      { code: 'pd', max: 'x' },
      { code: 'pd', max: 6 },
      { code: 'pd', max: 0.5 },
      { code: 'pd', value: 1.0001 },
      { code: 'pd', value: 0.5 },
      { code: 'pd', value: 9 },
      { code: 'pc', value: 'z' },
      { code: 'pm', value: 1 },
      { code: 'pi', value: 1.5 },
      { code: 'pi', value: 2 },
      { code: 'pi', adjustable: true },
    );
    expect(r.rejected).toEqual([
      { property: 'param_locks.undefined', reason: 'inconnu' },
      { property: 'param_locks.zz', reason: 'inconnu' },
      ...['pm', 'pc', 'pd', 'pd', 'pd', 'pd', 'pd', 'pd', 'pd', 'pd', 'pd', 'pc', 'pm', 'pi', 'pi', 'pi'].map((c) => ({ property: `param_locks.${c}`, reason: 'desserrement' })),
    ]);
    const p = (c: string): Json => r.doc.params!.find((x) => x.code === c);
    expect(p('pi')).toMatchObject({ min: 6, max: 8, default: 6, adjustable: false, locked_by_org: true });
    expect(p('pd')).toMatchObject({ default: 1.5, adjustable: false, locked_by_org: true });
    expect(p('pc')).toMatchObject({ default: 'b', adjustable: false, locked_by_org: true });
    expect(p('pm').locked_by_org).toBeUndefined();
    expect(lock({ code: 'pi', max: 3 }).doc.params![0]).toMatchObject({ max: 3, default: 3 });
    expect(P.resolveParcours(g, overlay({ param_locks: 'x' })).rejected).toEqual([]);
    expect(P.resolveParcours(bare(), overlay({ param_locks: [{ code: 'pi' }] })).rejected).toEqual([{ property: 'param_locks.pi', reason: 'inconnu' }]);
  });
});

describe('parcours engine: applyFarmAdjustments', () => {
  const adj = (journal: unknown, doc: Json = mini(), ctx: Json = XAF): Json => P.applyFarmAdjustments(doc, ctx, journal);
  const rej = (journal: unknown[], doc?: Json, ctx?: Json): unknown => adj(journal, doc, ctx).rejected;

  it('function errors', () => {
    expect(adj([], { x: 1 })).toEqual({ ok: false, error: 'invalid_parcours' });
    expect(adj([], mini(), null)).toEqual({ ok: false, error: 'invalid_currency' });
    expect(adj([], mini(), { currency: 'xaf', start_date: '2026-03-01' })).toEqual({ ok: false, error: 'invalid_currency' });
    expect(adj([], mini(), { currency: 1, start_date: '2026-03-01' })).toEqual({ ok: false, error: 'invalid_currency' });
    expect(adj([], mini(), { currency: 'XAF', start_date: '2026-02-30' })).toEqual({ ok: false, error: 'invalid_date' });
  });

  it('a document without lists, a journal that is not a list, a currency without money default', () => {
    const r = adj('x', bare());
    expect(r).toMatchObject({ ok: true, values: {}, start_date: '2026-03-01', accepted: [], rejected: [] });
    expect(adj([], mini(), { currency: 'EUR', start_date: '2026-03-01' }).values.p_money).toBeNull();
  });

  it('entries without object, id or known type; reverts and their inverses (B2, point 9)', () => {
    expect(rej([3, { type: 'param' }, { id: '', type: 'param' }, { id: 'a', type: 'zz' }, { id: 'b', type: '_milestone_clear', code: 'm1' }, { type: 'revert', target: 'a' }])).toEqual([
      { id: '#0', reason: 'type_inconnu' },
      { id: '#1', reason: 'id_invalide' },
      { id: '', reason: 'id_invalide' },
      { id: 'a', reason: 'type_inconnu' },
      { id: 'b', reason: 'type_inconnu' },
      { id: '#5', reason: 'id_invalide' },
    ]);
    const at = '2026-03-01T06:00:00Z';
    const r = adj([
      { id: 'a', type: 'param', code: 'p_day', value: 8 },
      { id: 'r1', type: 'revert', target: 3 },
      { id: 'r2', type: 'revert', target: 'a' },
      { id: 'r3', type: 'revert', target: 'r2' },
      { id: 'r4', type: 'revert', target: 'a' },
      { id: 'r5', type: 'revert', target: 'zz' },
      { id: 'b', type: 'reminder_off', task: 't_j5' },
      { id: 'c', type: 'reminder_on', task: 't_j5' },
      { id: 'r6', type: 'revert', target: 'c' },
      { id: 'd', type: 'milestone', code: 'm1', date: '2026-03-07', at: '2026-03-12T08:00:00Z' },
      { id: 'e', type: 'milestone', code: 'm1', date: '2026-03-08', at: '2026-03-12T08:00:00Z' },
      { id: 'r7', type: 'revert', target: 'e', at: '2026-03-12T08:00:00Z' },
      { id: 'f', type: 'task_window', task: 't_j5', before_days: 2, after_days: 3, at },
      { id: 'g', type: 'task_window', task: 't_j5', before_days: 0, after_days: 0, at },
      { id: 'r8', type: 'revert', target: 'g', at },
      { id: 'h', type: 'start_date', date: '2026-03-02', at },
      { id: 'r9', type: 'revert', target: 'h', at },
      { id: 'r10', type: 'revert', target: 'd', at: '2026-03-12T08:00:00Z' },
    ]);
    expect(r.rejected).toEqual([
      { id: 'r1', reason: 'revert_invalide' },
      { id: 'r3', reason: 'revert_invalide' },
      { id: 'r4', reason: 'revert_invalide' },
      { id: 'r5', reason: 'revert_invalide' },
    ]);
    expect(r.values.p_day).toBe(7);
    expect(r.reminders_off).toEqual(['t_j5']);
    expect(r.milestones).toEqual({});
    expect(r.windows).toEqual({ t_j5: { before_days: 2, after_days: 3 } });
    expect(r.window_events.t_j5.length).toBe(3);
    expect(r.adjusted).toEqual({ params: [], tasks: ['t_j5'], start_date: false });
    // A window put back to the one of the parcours is not an adjustment.
    expect(adj([{ id: 'f', type: 'task_window', task: 't_j5', before_days: 1, after_days: 2, at }]).adjusted.tasks).toEqual([]);
    // The inverse is refused like its type: a frozen start date is not reopened (B2).
    const frozen = adj([{ id: 'h', type: 'start_date', date: '2026-03-02', at }, { id: 'r', type: 'revert', target: 'h', at: '2026-03-03T06:00:00Z' }]);
    expect([frozen.start_date, frozen.rejected]).toEqual(['2026-03-01', []]);
  });

  it('param values by type', () => {
    const doc = mini({ params: [...mini().params, { code: 'p_free', type: 'money', by_currency: { XAF: { default: 5 } }, adjustable: true }] });
    const r = adj(
      [
        { id: '1', type: 'param', code: 'p_dec', value: 5.5 },
        { id: '2', type: 'param', code: 'p_dec', value: 'x' },
        { id: '3', type: 'param', code: 'p_ch', value: 1 },
        { id: '4', type: 'param', code: 'p_ch', value: 'z' },
        { id: '5', type: 'param', code: 'p_ch', value: 'b' },
        { id: '6', type: 'param', code: 'p_money', value: 5 },
        { id: '7', type: 'param', code: 'p_money', value: { amount_minor: 60, currency: 'EUR' } },
        { id: '8', type: 'param', code: 'p_money', value: { amount_minor: 10, currency: 'XAF' } },
        { id: '9', type: 'param', code: 'p_free', value: { amount_minor: 999999, currency: 'XAF' } },
        { id: '10', type: 'param', code: 'p_fixed', value: 1 },
        { id: '11', type: 'param', code: 'p_day', value: 1.5 },
        { id: '12', type: 'param', code: 'p_money', value: { amount_minor: 1.5, currency: 'XAF' } },
        { id: '13', type: 'param', code: 'p_money', value: { amount_minor: 60 } },
      ],
      doc,
    );
    expect(r.rejected).toEqual([
      { id: '1', reason: 'hors_bornes' },
      { id: '2', reason: 'type' },
      { id: '3', reason: 'type' },
      { id: '4', reason: 'hors_bornes' },
      { id: '6', reason: 'type' },
      { id: '7', reason: 'devise' },
      { id: '8', reason: 'hors_bornes' },
      { id: '10', reason: 'non_ajustable' },
      { id: '11', reason: 'type' },
      { id: '12', reason: 'type' },
      { id: '13', reason: 'type' },
    ]);
    expect(r.values.p_free).toEqual({ amount_minor: 999999, currency: 'XAF' });
    // A money parameter without bounds for another currency: devise.
    expect(rej([{ id: 'e', type: 'param', code: 'p_money', value: { amount_minor: 60, currency: 'EUR' } }], mini(), { currency: 'EUR', start_date: '2026-03-01' })).toEqual([{ id: 'e', reason: 'devise' }]);
  });

  it('start date: type, frozen, bounds, without adjustment allowed', () => {
    const at = '2026-03-01T08:00:00Z';
    expect(rej([{ id: 'a', type: 'start_date', date: '2026-03-02', at: 'hier' }])).toEqual([{ id: 'a', reason: 'type' }]);
    expect(rej([{ id: 'a', type: 'start_date', date: '2026-02-30', at }])).toEqual([{ id: 'a', reason: 'type' }]);
    expect(rej([{ id: 'a', type: 'start_date', date: '2026-02-26', at }])).toEqual([{ id: 'a', reason: 'hors_bornes' }]);
    expect(rej([{ id: 'a', type: 'start_date', date: '2026-02-28', at: '2026-03-02T00:00:00.5Z' }], mini(), { ...XAF, first_realisation_at: '2026-03-02T00:00:00.500Z' })).toEqual([{ id: 'a', reason: 'fige' }]);
    const ok = adj([{ id: 'a', type: 'start_date', date: '2026-02-28', at: '2026-03-01T00:00:00.4Z' }], mini(), { ...XAF, first_realisation_at: '2026-03-01T00:00:00.500Z' });
    expect([ok.start_date, ok.adjusted.start_date]).toEqual(['2026-02-28', true]);
    // B3: once the nearest window is closed (business date of at, country offset), the start date is frozen.
    expect(rej([{ id: 'a', type: 'start_date', date: '2026-02-28', at: '2026-03-01T23:30:00Z' }])).toEqual([]);
    expect(rej([{ id: 'a', type: 'start_date', date: '2026-02-28', at: '2026-03-01T23:30:00Z' }], mini(), { ...XAF, utc_offset_minutes: 60 })).toEqual([]); // P-14: a closed window no longer freezes the date
    // Point 8: type before fige.
    expect(rej([{ id: 'a', type: 'start_date', date: 'x', at: '2026-03-05T00:00:00Z' }])).toEqual([{ id: 'a', reason: 'type' }]);
    // Point 12: an entered milestone that the new start date would put out of its bounds.
    expect(
      rej([
        { id: 'm', type: 'milestone', code: 'm1', date: '2026-03-09', at: '2026-03-12T08:00:00Z' },
        { id: 'a', type: 'start_date', date: '2026-02-27', at: '2026-02-28T00:00:00Z' },
      ]),
    ).toEqual([{ id: 'a', reason: 'jalon' }]);
    expect(rej([{ id: 'm', type: 'milestone', code: 'm1', date: '2026-03-07', at: '2026-03-12T08:00:00Z' }, { id: 'a', type: 'start_date', date: '2026-03-02', at: '2026-02-28T00:00:00Z' }])).toEqual([]);
    const back = adj([{ id: 'a', type: 'start_date', date: '2026-03-01', at }]);
    expect(back.adjusted.start_date).toBe(false);
    expect(rej([{ id: 'a', type: 'start_date', date: '2026-03-02', at }], mini({ start_date_adjust: null }))).toEqual([{ id: 'a', reason: 'non_ajustable' }]);
    // Instants: hour, minute and second ranges, UTC only.
    for (const bad of ['2026-03-01T24:00:00Z', '2026-03-01T08:60:00Z', '2026-03-01T08:00:60Z', '2026-03-01T08:00:00+01:00', '2026-02-30T08:00:00Z'])
      expect(rej([{ id: 'a', type: 'start_date', date: '2026-03-02', at: bad }])).toEqual([{ id: 'a', reason: 'type' }]);
  });

  it('task windows: parcours task, personal task, step, unknown', () => {
    const at = '2026-03-01T06:00:00Z';
    const add = { id: 'p', type: 'task_add', task: { code: 'f_x', label: 'Eau', day: 2 } };
    const r = adj([
      add,
      { id: '1', type: 'task_window', task: 'f_x', before_days: 30, after_days: 30, at },
      { id: '2', type: 'task_window', task: 'f_x', before_days: 31, after_days: 0, at },
      { id: '3', type: 'task_window', task: 's1', before_days: 0, after_days: 0, at },
      { id: '4', type: 'task_window', task: 'zz', before_days: 0, after_days: 0, at },
      { id: '5', type: 'task_window', task: 't_daily', before_days: 0, after_days: 0, at },
      { id: '6', type: 'task_window', task: 't_j5', before_days: 'x', after_days: 0, at },
      { id: '7', type: 'task_window', task: 't_j5', before_days: 0, after_days: 'x', at },
      { id: '8', type: 'task_window', task: 't_j5', before_days: -1, after_days: 0, at },
      { id: '9', type: 'task_window', task: 't_j5', before_days: 0, after_days: -1, at },
      { id: '10', type: 'task_window', task: 't_j5', before_days: 0, after_days: 4, at },
      { id: '11', type: 'task_window', task: 't_crit', before_days: 0, after_days: 0, at },
      { id: '12', type: 'task_window', task: 'f_x', before_days: 0, after_days: 31, at },
    ]);
    expect(r.rejected).toEqual([
      { id: '2', reason: 'hors_bornes' },
      { id: '3', reason: 'non_ajustable' },
      { id: '4', reason: 'inconnu' },
      { id: '5', reason: 'non_ajustable' },
      { id: '6', reason: 'type' },
      { id: '7', reason: 'type' },
      { id: '8', reason: 'hors_bornes' },
      { id: '9', reason: 'hors_bornes' },
      { id: '10', reason: 'hors_bornes' },
      { id: '11', reason: 'non_ajustable' },
      { id: '12', reason: 'hors_bornes' },
    ]);
    expect(r.windows).toEqual({ f_x: { before_days: 30, after_days: 30 } });
    expect(rej([{ id: '1', type: 'task_window', task: 't_j5', before_days: 0, after_days: 0 }])).toEqual([{ id: '1', reason: 'type' }]);
  });

  it('personal tasks: add, refusals, remove', () => {
    const add = (id: string, task: unknown): Json => ({ id, type: 'task_add', task });
    const r = adj([
      add('1', { code: 'f_a', label: 'A', every_days: 2, from_day: 1, to_day: 8, window: { before_days: 1, after_days: 2 }, category: 'eau' }),
      add('2', { code: 'f_b', label: 'B', every_days: 3, category: 'Eau' }),
      add('3', 'x'),
      add('4', { code: 'x_a', label: 'A', day: 1 }),
      add('5', { code: 'f_c', label: '', day: 1 }),
      add('6', { code: 'f_c', label: 'x'.repeat(281), day: 1 }),
      add('7', { code: 'f_c', label: 3, day: 1 }),
      add('8', { code: 'f_a', label: 'A', day: 1 }),
      add('9', { code: 'f_c', label: 'C' }),
      add('10', { code: 'f_c', label: 'C', day: 1, every_days: 2 }),
      add('11', { code: 'f_c', label: 'C', day: 1.5 }),
      add('12', { code: 'f_c', label: 'C', day: 1, every_days: 'x' }),
      add('13', { code: 'f_c', label: 'C', day: -1 }),
      add('14', { code: 'f_c', label: 'C', day: 10 }),
      add('15', { code: 'f_c', label: 'C', every_days: 2, from_day: 'a' }),
      add('16', { code: 'f_c', label: 'C', every_days: 2, to_day: 'a' }),
      add('17', { code: 'f_c', label: 'C', every_days: 0 }),
      add('18', { code: 'f_c', label: 'C', every_days: 366 }),
      add('19', { code: 'f_c', label: 'C', every_days: 2, from_day: -1 }),
      add('20', { code: 'f_c', label: 'C', every_days: 2, from_day: 5, to_day: 4 }),
      add('21', { code: 'f_c', label: 'C', every_days: 2, to_day: 10 }),
      add('22', { code: 'f_c', label: 'C', day: 1, window: 3 }),
      add('23', { code: 'f_c', label: 'C', day: 1, window: { before_days: 'a', after_days: 0 } }),
      add('24', { code: 'f_c', label: 'C', day: 1, window: { before_days: 0, after_days: 'a' } }),
      add('25', { code: 'f_c', label: 'C', day: 1, window: { before_days: 31, after_days: 0 } }),
      add('26', { code: 'f_c', label: 'C', day: 1, window: { before_days: 0, after_days: -1 } }),
      { id: '27', type: 'task_remove', code: 'f_b' },
      { id: '28', type: 'task_remove', code: 't_daily' },
      { id: '29', type: 'task_remove', code: 's1' },
      { id: '30', type: 'task_remove', code: 'f_zz' },
    ]);
    expect(r.rejected).toEqual([
      ...['3', '4', '5', '6', '7'].map((id) => ({ id, reason: 'type' })),
      { id: '8', reason: 'doublon' },
      ...['9', '10', '11', '12'].map((id) => ({ id, reason: 'type' })),
      { id: '13', reason: 'hors_bornes' },
      { id: '14', reason: 'hors_bornes' },
      { id: '15', reason: 'type' },
      { id: '16', reason: 'type' },
      ...['17', '18', '19', '20', '21'].map((id) => ({ id, reason: 'hors_bornes' })),
      { id: '22', reason: 'type' },
      { id: '23', reason: 'type' },
      { id: '24', reason: 'type' },
      { id: '25', reason: 'hors_bornes' },
      { id: '26', reason: 'hors_bornes' },
      { id: '28', reason: 'non_ajustable' },
      { id: '29', reason: 'non_ajustable' },
      { id: '30', reason: 'inconnu' },
    ]);
    expect(r.personal_tasks).toEqual([{ code: 'f_a', label: 'A', every_days: 2, from_day: 1, to_day: 8, window: { before_days: 1, after_days: 2 }, category: 'eau' }]);
    expect(rej([add('1', { code: 'f_a', label: 'A', day: 1 })], mini({ allow_personal_tasks: false }))).toEqual([{ id: '1', reason: 'non_ajustable' }]);
    expect(rej([add('1', { code: 'f_a', label: 'A', day: 1 })], mini(), { ...XAF, max_personal_tasks: 0 })).toEqual([{ id: '1', reason: 'limite' }]);
  });

  it('reminders on and off', () => {
    const doc = mini({ tasks: [...mini().tasks, { code: 't_keep', day: 1, reminder: { enabled: true, farm_can_disable: false }, category: 'c' }] });
    const r = adj(
      [
        { id: 'p', type: 'task_add', task: { code: 'f_x', label: 'X', day: 2 } },
        { id: '1', type: 'reminder_off', task: 'f_x' },
        { id: '2', type: 'reminder_off', task: 't_j5' },
        { id: '3', type: 'reminder_on', task: 't_j5' },
        { id: '4', type: 'reminder_off', task: 't_crit' },
        { id: '5', type: 'reminder_off', task: 't_daily' },
        { id: '6', type: 'reminder_off', task: 't_keep' },
        { id: '7', type: 'reminder_off', task: 's1' },
        { id: '8', type: 'reminder_on', task: 'zz' },
        { id: '9', type: 'task_remove', code: 'f_x' },
      ],
      doc,
    );
    expect(r.rejected).toEqual([
      { id: '4', reason: 'non_ajustable' },
      { id: '5', reason: 'non_ajustable' },
      { id: '6', reason: 'non_ajustable' },
      { id: '7', reason: 'non_ajustable' },
      { id: '8', reason: 'inconnu' },
    ]);
    expect(r.reminders_off).toEqual([]);
    expect(r.adjusted.tasks).toEqual([]);
    // A removed personal task comes back with its window and its silenced reminder when the removal is reverted.
    const restored = adj([
      { id: 'p', type: 'task_add', task: { code: 'f_x', label: 'X', day: 2 } },
      { id: 'q', type: 'task_add', task: { code: 'f_y', label: 'Y', day: 3 } },
      { id: 'w', type: 'task_window', task: 'f_x', before_days: 1, after_days: 1, at: '2026-03-01T06:00:00Z' },
      { id: 'o', type: 'reminder_off', task: 'f_x' },
      { id: 'd', type: 'task_remove', code: 'f_x' },
      { id: 'r', type: 'revert', target: 'd' },
    ]);
    expect([restored.personal_tasks.map((t: Json) => t.code), restored.windows, restored.reminders_off, restored.adjusted.tasks]).toEqual([
      ['f_x', 'f_y'],
      { f_x: { before_days: 1, after_days: 1 } },
      ['f_x'],
      ['f_x'],
    ]);
    // Without window nor silenced reminder; and refused when the code was taken again in between (doublon).
    const plain = adj([
      { id: 'p', type: 'task_add', task: { code: 'f_x', label: 'X', day: 2 } },
      { id: 'd', type: 'task_remove', code: 'f_x' },
      { id: 'r', type: 'revert', target: 'd' },
      { id: 'd2', type: 'task_remove', code: 'f_x' },
      { id: 'p2', type: 'task_add', task: { code: 'f_x', label: 'X2', day: 4 } },
      { id: 'r2', type: 'revert', target: 'd2' },
      { id: 'r3', type: 'revert', target: 'p2' },
    ]);
    expect([plain.rejected, plain.personal_tasks]).toEqual([[{ id: 'r2', reason: 'doublon' }], []]);
  });

  it('milestones: unknown, date, shift', () => {
    expect(rej([{ id: '1', type: 'milestone', code: 'zz', date: '2026-03-06', at: '2026-03-12T08:00:00Z' }])).toEqual([{ id: '1', reason: 'inconnu' }]);
    expect(rej([{ id: '1', type: 'milestone', code: 'm1', date: 'x', at: '2026-03-12T08:00:00Z' }])).toEqual([{ id: '1', reason: 'type' }]);
    expect(rej([{ id: '1', type: 'milestone', code: 'm1', date: '2026-03-10', at: '2026-03-12T08:00:00Z' }])).toEqual([{ id: '1', reason: 'hors_bornes' }]);
    expect(adj([{ id: '1', type: 'milestone', code: 'm1', date: '2026-03-06', at: '2026-03-12T08:00:00Z' }], mini(), { ...XAF, start_day: 2 }).milestones).toEqual({ m1: '2026-03-06' });
    expect(rej([{ id: '1', type: 'milestone', code: 'm1', date: '2026-03-08', at: '2026-03-12T08:00:00Z' }], mini(), { ...XAF, start_day: 2 })).toEqual([{ id: '1', reason: 'hors_bornes' }]);
    expect(rej([{ id: '1', type: 'milestone', code: 'm1', date: '2026-03-06', at: '2026-03-12T08:00:00Z' }], mini({ milestones: null }))).toEqual([{ id: '1', reason: 'inconnu' }]);
  });
});

describe('parcours engine: phaseOn and generateTasks', () => {
  const enr = { start_date: '2026-03-01', start_day: 0 };
  const ctx = { today: '2026-03-04' };

  it('enrollment errors', () => {
    expect(P.phaseOn({}, enr, '2026-03-01')).toEqual({ ok: false, error: 'invalid_parcours' });
    expect(P.phaseOn(mini(), null, '2026-03-01')).toEqual({ ok: false, error: 'invalid_date' });
    expect(P.phaseOn(mini(), { start_date: '2026-03-01', start_day: 10 }, '2026-03-01')).toEqual({ ok: false, error: 'invalid_start_day' });
    expect(P.phaseOn(mini(), { start_date: '2026-03-01', start_day: 'x' }, '2026-03-01')).toEqual({ ok: false, error: 'invalid_start_day' });
    expect(P.phaseOn(mini(), { start_date: '2026-03-01' }, '2026-03-02')).toMatchObject({ ok: true, day: 1, phase: 'a' });
    expect(P.phaseOn(bare({ lead_days: 2, phases: [{ code: 'a', from_day: -2, to_day: 9 }] }), { start_date: '2026-03-01', start_day: -2 }, '2026-03-01')).toMatchObject({ ok: true, day: -2, day0_date: '2026-03-03' });
    expect(P.generateTasks({}, enr, null, [], ctx)).toEqual({ ok: false, error: 'invalid_parcours' });
    expect(P.generateTasks(mini(), enr, null, [], null as unknown as P.GenerateContext)).toEqual({ ok: false, error: 'invalid_date' });
    expect(P.generateTasks(mini(), { ...enr, closed_on: '2026-02-30' }, null, [], ctx)).toEqual({ ok: false, error: 'invalid_date' });
  });

  it('without adjustments: defaults (day_param default, no milestone), entries not a list', () => {
    const r: Json = P.generateTasks(mini(), enr, null, 'x', ctx);
    expect(r.ok).toBe(true);
    expect(r.occurrences.find((o: Json) => o.code === 't_param')).toMatchObject({ day: 7, ajuste: false });
    const noVal: Json = P.generateTasks(mini(), enr, { values: {}, personal_tasks: [], reminders_off: [], adjusted: { params: [], tasks: [], start_date: false } }, [], ctx);
    expect(noVal.occurrences.find((o: Json) => o.code === 't_param').day).toBe(7);
    expect((P.generateTasks(bare(), enr, null, [], ctx) as Json).occurrences).toEqual([]);
  });

  it('recurrence without phase nor range, external reminder, step not critical, personal tasks by day and silenced', () => {
    const doc = bare({
      tasks: [
        { code: 'r', every_days: 5, reminder: { enabled: true, channel_class: 'externe' }, category: 'c' },
        { code: 'q', day: 1 },
      ],
      health_steps: [{ code: 'h', disease: 'd', offset_days: 3, critical: false, route: 'eau', withdrawal_meat_days: 2 }],
    });
    const adj: Json = P.applyFarmAdjustments(doc, XAF, [
      { id: '1', type: 'task_add', task: { code: 'f_d', label: 'D', day: 2 } },
      { id: '2', type: 'reminder_off', task: 'f_d' },
    ]);
    const r: Json = P.generateTasks(doc, enr, adj, [], ctx);
    expect(r.occurrences.map((o: Json) => [o.key, o.reminder, o.critical, o.category])).toEqual([
      ['r#0', 'externe', false, 'c'],
      ['q#0', 'aucun', false, undefined],
      ['f_d#0', 'aucun', false, 'autre'],
      ['h#0', 'protocole', false, 'sante'],
      ['r#1', 'externe', false, 'c'],
    ]);
  });

  it('too many occurrences, at each source', () => {
    const big = (extra: Record<string, unknown>): Json => bare({ duration_days: 3650, phases: [{ code: 'a', from_day: 0, to_day: 3649 }], ...extra });
    const daily = (code: string, to_day = 3649): Json => ({ code, every_days: 1, from_day: 0, to_day });
    expect(P.generateTasks(big({ tasks: [daily('a'), daily('b'), daily('c')] }), enr, null, [], ctx)).toEqual({ ok: false, error: 'too_many_occurrences' });
    const full = [daily('a'), daily('b'), daily('c', 2699)];
    expect((P.generateTasks(big({ tasks: full }), enr, null, [], ctx) as Json).occurrences.length).toBe(10000);
    expect(P.generateTasks(big({ tasks: full, health_steps: [{ code: 's', disease: 'd', offset_days: 1 }] }), enr, null, [], ctx)).toEqual({ ok: false, error: 'too_many_occurrences' });
    const doc = big({ tasks: full });
    const adj: Json = P.applyFarmAdjustments(doc, XAF, [{ id: '1', type: 'task_add', task: { code: 'f_d', label: 'D', day: 2 } }]);
    expect(P.generateTasks(doc, enr, adj, [], ctx)).toEqual({ ok: false, error: 'too_many_occurrences' });
  });

  it('entries: every refusal, postponed then cancelled, latest wins', () => {
    const entries = [
      3,
      { id: 'e1', key: 1, at: '2026-03-01T00:00:00Z' },
      { id: 'e2', key: 't_j5#0', at: 'x' },
      { id: 'e3', key: 't_j5#0', at: '2026-03-01T00:00:00Z', state: 'fait', done_date: 'x' },
      { id: 'e4', key: 't_j5#0', at: '2026-03-01T00:00:00Z', state: 'fait', done_date: '2026-03-05' },
      { id: 'e5', key: 't_j5#0', at: '2026-03-01T00:00:00Z', state: 'fait', done_date: '2026-02-28' },
      { id: 'e6', key: 't_j5#0', at: '2026-03-01T00:00:00Z', state: 'zz' },
      { id: 'e7', key: 't_j5#0', at: '2026-03-01T00:00:00Z', state: 'annule', reason: 'zz' },
      { id: 'e8', key: 't_crit#0', at: '2026-03-01T00:00:00Z', state: 'annule', reason: 'autre' },
      { id: 'e9', key: 't_j5#0', at: '2026-03-01T00:00:00Z', state: 'reporte', reason: 'meteo' },
      { id: 'e10', key: 'zz#0', at: '2026-03-01T00:00:00Z', state: 'fait' },
      { id: 'e11', key: 'zz#0', at: '2026-03-01T00:00:00Z', state: 'fait' },
      { id: 'e12', key: 't_param#0', at: '2026-03-02T00:00:00Z', state: 'annule', reason: 'autre' },
      { id: 'e13', key: 't_param#0', at: '2026-03-01T00:00:00Z', state: 'fait', done_date: '2026-03-01' },
    ];
    const r: Json = P.generateTasks(mini(), enr, null, entries, ctx);
    expect(r.ignored_entries).toEqual([
      { index: 0, reason: 'cle_invalide' },
      { index: 1, reason: 'cle_invalide' },
      { index: 2, reason: 'horodatage_invalide' },
      { index: 3, reason: 'date_invalide' },
      { index: 4, reason: 'date_future' },
      { index: 5, reason: 'avant_demarrage' },
      { index: 6, reason: 'etat_invalide' },
      { index: 7, reason: 'motif_requis' },
      { index: 8, reason: 'critique' },
      { index: 9, reason: 'statut_inactif' },
    ]);
    expect(r.orphans).toEqual(['zz#0']);
    expect(r.occurrences.find((o: Json) => o.key === 't_param#0')).toMatchObject({ status: 'annulee', reason: 'autre' });
    const opt = { today: '2026-03-04', optional_statuses: ['reportee'] };
    const post: Json = P.generateTasks(
      mini(),
      enr,
      null,
      [
        { id: 'e14', key: 't_j5#0', at: '2026-03-01T00:00:00Z', state: 'reporte', reason: 'meteo', new_date: 'x' },
        { id: 'e15', key: 't_crit#0', at: '2026-03-01T00:00:00Z', state: 'reporte', reason: 'meteo', new_date: '2026-03-01' },
        { id: 'e16', key: 't_crit#0', at: '2026-03-01T00:00:00Z', state: 'reporte', reason: 'meteo', new_date: '2026-03-06' },
        { id: 'e17', key: 't_crit#0', at: '2026-03-02T00:00:00Z', state: 'reporte', reason: 'meteo', new_date: '2026-03-05' },
        { id: 'e18', key: 't_j5#0', at: '2026-03-01T00:00:00Z', state: 'reporte', reason: 'meteo', new_date: '2026-03-04' },
      ],
      opt,
    );
    expect(post.ignored_entries).toEqual([
      { index: 0, reason: 'date_invalide' },
      { index: 1, reason: 'critique' },
      { index: 2, reason: 'critique' },
    ]);
    expect(post.occurrences.find((o: Json) => o.key === 't_crit#0')).toMatchObject({ reportee: true, due_date: '2026-03-05', status: 'reportee' });
    expect(post.occurrences.find((o: Json) => o.key === 't_j5#0')).toMatchObject({ reportee: true, status: 'en_cours', window_start: '2026-03-03', window_end: '2026-03-06' });
  });

  it('done with a snapshot, suspended version, closed batch', () => {
    const r: Json = P.generateTasks(
      mini(),
      enr,
      null,
      [
        { id: 'e19', key: 't_crit#0', at: '2026-03-05T00:00:00Z', state: 'fait', done_date: '2026-03-02', window_snapshot: { start: '2026-03-02', end: 'x' } },
        { id: 'e20', key: 't_rec#0', at: '2026-03-05T00:00:00Z', state: 'fait', done_date: '2026-03-02', window_snapshot: { start: '2026-03-02', end: '2026-03-02' } },
        { id: 'e21', key: 't_daily#0', at: '2026-03-05T00:00:00Z', state: 'fait', done_date: '2026-03-01', window_snapshot: 'x' },
      ],
      { today: '2026-03-06', suspended: true },
    );
    const by = (k: string): Json => r.occurrences.find((o: Json) => o.key === k);
    expect(by('t_crit#0')).toMatchObject({ status: 'realisee_hors_delais', ecart_jours: -2 });
    expect(by('t_rec#0')).toMatchObject({ status: 'realisee_dans_les_delais', ecart_jours: 0 });
    expect(by('t_daily#0')).toMatchObject({ status: 'realisee_dans_les_delais' });
    expect(by('s1#0')).toMatchObject({ status: 'en_cours' }); // window open: the suspension does not apply
    const early: Json = P.generateTasks(mini(), enr, null, [], { today: '2026-03-02', suspended: true });
    expect(early.occurrences.find((o: Json) => o.key === 's1#0')).toMatchObject({ status: 'sans_objet', reason: 'version_suspendue' });
    const closed: Json = P.generateTasks(mini(), { ...enr, closed_on: '2026-03-05' }, null, [], { today: '2026-03-06' });
    expect(closed.occurrences.find((o: Json) => o.key === 't_j5#0')).toMatchObject({ status: 'sans_objet', reason: 'lot_cloture' });
    expect(closed.occurrences.find((o: Json) => o.key === 't_daily#0')).toMatchObject({ status: 'non_realisee' });
  });
});

describe('parcours engine: reports, reminders, budget, targets, alerts and helpers', () => {
  const occ = (extra: Partial<P.Occurrence>): P.Occurrence => ({
    key: 'k#0',
    code: 'k',
    n: 0,
    kind: 'tache',
    day: 0,
    due_date: '2026-03-02',
    window_start: '2026-03-02',
    window_end: '2026-03-02',
    phase: null,
    critical: false,
    category: undefined,
    reminder: 'app',
    ajuste: false,
    status: 'a_venir',
    ...extra,
  });

  it('health protocol: errors, no steps, copied fields, no subject, production type', () => {
    expect(P.healthProtocol({}, null)).toEqual({ ok: false, error: 'invalid_parcours' });
    expect(P.healthProtocol(bare(), null)).toMatchObject({ ok: true, protocol: { code: 'parcours.z', species: 'esp_a', steps: [] } });
    const doc = bare({ subject: null, production_type: 'chair', health_steps: [{ code: 'h', disease: 'd', offset_days: 1, route: 'eau', withdrawal_eggs_days: 3 }] });
    expect(P.healthProtocol(doc, ['d'])).toEqual({
      ok: true,
      protocol: { kind: 'vaccination_protocol', code: 'parcours.z', species: undefined, production_type: 'chair', reference: 'start_date', mandatory: false, steps: [{ code: 'h', disease: 'd', offset_days: 1, route: 'eau', withdrawal_eggs_days: 3 }] },
      ignored: [],
    });
  });

  it('task reminders: invalid date, outside the horizon, ties on one date, external escalation', () => {
    expect(P.taskReminders([], policy, 'x')).toEqual({ ok: false, error: 'invalid_date' });
    const pol: P.TrackingPolicy = { ...policy, reminders: { before_open_days: 0, at_close: false, after_close_days: 0, escalation: { after_close_days: 0, critical_only: false } } };
    const r = P.taskReminders([occ({ key: 'a#0' }), occ({ key: 'b#0', reminder: 'externe' }), occ({ key: 'c#0', status: 'annulee' }), occ({ key: 'd#0', reminder: 'aucun' }), occ({ key: 'e#0', window_start: '2026-04-01', window_end: '2026-04-01' })], pol, '2026-03-02');
    expect(r).toEqual({
      ok: true,
      reminders: [
        { key: 'a#0', moment: 'ouverture', send_date: '2026-03-02', channel_class: 'app', critical: false },
        { key: 'b#0', moment: 'ouverture', send_date: '2026-03-02', channel_class: 'externe', critical: false },
      ],
    });
    const noEsc = P.taskReminders([occ({ window_start: '2026-03-02', window_end: '2026-03-04' })], { ...policy, reminders: { before_open_days: 0, at_close: true, after_close_days: 0, escalation: null } }, '2026-03-01');
    expect(noEsc).toMatchObject({ reminders: [{ moment: 'ouverture' }, { moment: 'fermeture' }] });
    const capped = P.taskReminders([occ({ critical: true })], { ...policy, limits: { max_relances_per_task: 0 } }, '2026-03-01');
    expect(capped).toMatchObject({ reminders: [{ moment: 'ouverture' }] });
  });

  it('execution report: adjusted, null category grouped as _, nothing late', () => {
    const r = P.executionReport([occ({ ajuste: true, category: 'b' }), occ({ status: 'realisee_dans_les_delais', ecart_jours: 0 }), occ({ category: 'a', status: 'realisee_hors_delais', ecart_jours: -1 })], { grave_delay_days: 2 });
    expect(r).toMatchObject({ total: 3, adjusted: 1, on_time_bp: 5000, late_mean_tenths: null, grave: 0 });
    expect(Object.keys(r.by_category)).toEqual(['_', 'a', 'b']);
    expect(Object.keys(r.by_phase)).toEqual(['_']);
    expect(P.executionReport([], { grave_delay_days: 2 })).toMatchObject({ total: 0, on_time_bp: null });
  });

  it('budget: errors, no values, no loss, lot basis, missing price, overflow of the sum', () => {
    const money = { code: 'pm', type: 'money', by_currency: { XAF: { default: 10 } }, adjustable: true };
    const line = { code: 'l', kind: 'cout', basis: 'lot', quantity: 2, price_param: 'pm' };
    const doc = bare({ params: [money, integer('pq')], budget_lines: [line] });
    expect(P.budget({}, {}, 1, 'XAF')).toEqual({ ok: false, error: 'invalid_parcours' });
    expect(P.budget(doc, {}, 0, 'XAF')).toEqual({ ok: false, error: 'invalid_count' });
    expect(P.budget(doc, {}, 10000001, 'XAF')).toEqual({ ok: false, error: 'invalid_count' });
    expect(P.budget(doc, {}, 1.5, 'XAF')).toEqual({ ok: false, error: 'invalid_count' });
    expect(P.budget(doc, { pm: { amount_minor: 7, currency: 'XAF' } }, 3, 'XAF')).toMatchObject({ ok: true, final_count: 3, cost_minor: 14, revenue_minor: 0, margin_minor: -14, margin_per_subject_minor: -5 });
    expect(P.budget(doc, null, 3, 'XAF')).toMatchObject({ ok: true, missing: ['l'], cost_minor: null, margin_minor: null, margin_per_subject_minor: null });
    expect(P.budget(doc, { pm: { amount_minor: 1.5, currency: 'XAF' } }, 3, 'XAF')).toMatchObject({ missing: ['l'] });
    expect(P.budget(bare(), null, 3, 'XAF')).toMatchObject({ ok: true, lines: [], cost_minor: 0, margin_per_subject_minor: 0 });
    const lossDoc = bare({ params: [money, { code: 'pl', type: 'decimal', default: 5, min: 0, max: 50, adjustable: true }], budget_loss_param: 'pl', budget_lines: [{ ...line, basis: 'sujet_final' }] });
    for (const v of [-1, 101, 'x', 1.234]) expect(P.budget(lossDoc, { pl: v }, 3, 'XAF')).toEqual({ ok: false, error: 'invalid_loss' });
    const qDoc = bare({ params: [money, integer('pq')], budget_lines: [{ ...line, quantity: null, quantity_param: 'pq' }] });
    expect(P.budget(qDoc, { pq: -1 }, 3, 'XAF')).toEqual({ ok: false, error: 'invalid_quantity', line: 'l' });
    expect(P.budget(qDoc, { pq: 'x' }, 3, 'XAF')).toEqual({ ok: false, error: 'invalid_quantity', line: 'l' });
    const big = Math.floor(Number.MAX_SAFE_INTEGER / 2000);
    const two = bare({ params: [money], budget_lines: [line, { ...line, code: 'm', kind: 'recette' }] });
    expect(P.budget(two, { pm: { amount_minor: big, currency: 'XAF' } }, 1, 'XAF')).toMatchObject({ ok: true, cost_minor: 2 * big, revenue_minor: 2 * big });
    expect(P.budget(two, { pm: { amount_minor: big + 1, currency: 'XAF' } }, 1, 'XAF')).toEqual({ ok: false, error: 'overflow', line: 'l' });
    // quantity x base checked before the price: 10^9 milli x 10^7 subjects.
    const huge = bare({ params: [money], budget_lines: [{ ...line, basis: 'sujet_initial', quantity: 1e6 }] });
    expect(P.budget(huge, { pm: { amount_minor: 1, currency: 'XAF' } }, 10000000, 'XAF')).toEqual({ ok: false, error: 'overflow', line: 'l' });
    expect(P.budget(bare({ params: [money], budget_lines: [{ ...line, quantity: 0 }] }), { pm: { amount_minor: Number.MAX_SAFE_INTEGER, currency: 'XAF' } }, 1, 'XAF')).toMatchObject({ ok: true, cost_minor: 0 });
  });

  it('targets, comparisons, gaps and alerts', () => {
    expect(P.targetOn({ target: 'x' as unknown as number }, 1)).toBeNull();
    expect(P.targetOn({ curve: [{ day: 0, value: 1 }], target: 3 }, 1)).toBe(3);
    expect(P.compare('max', undefined, 10, 11)).toEqual({ status: 'ecart', delta: 1 });
    expect(P.evolution('min', null, 10, 11)).toEqual({ status: 'amelioration', delta: 1 });
    expect(P.kpiGaps({}, 1, {}, false)).toEqual({ ok: false, error: 'invalid_parcours' });
    expect(P.kpiGaps(bare(), 1, null, false)).toEqual({ ok: true, gaps: [] });
    expect(P.alertsOn({}, null, {}, 1)).toEqual({ ok: false, error: 'invalid_parcours' });
    expect(P.alertsOn(bare(), null, {}, 1)).toEqual({ ok: true, alerts: [] });
    const kpis = [{ code: 'k', kpi: 'kx', direction: 'max', target: 1 }];
    const al = (op: string, extra: Record<string, unknown> = {}): Json => ({ code: `a${op.length}${op[0] === '<' ? 'l' : 'g'}`, kpi: 'k', op, threshold: 5, severity: 'info', ...extra });
    const doc = bare({ kpis, alerts: [al('>='), al('<=', { propose: 'appeler' }), al('>'), al('<')] });
    expect(P.alertsOn(doc, 'a', { k: 5 }, 1)).toEqual({
      ok: true,
      alerts: [
        { code: 'a2g', kpi: 'k', value: 5, threshold: 5, severity: 'info' },
        { code: 'a2l', kpi: 'k', value: 5, threshold: 5, severity: 'info', propose: 'appeler' },
      ],
    });
    expect(P.alertsOn(doc, 'a', { k: 'x' }, 1)).toEqual({ ok: true, alerts: [] });
    expect(P.alertsOn(doc, 'a', null, 1)).toEqual({ ok: true, alerts: [] });
  });

  it('degree days, countdown start, withdrawal: errors', () => {
    expect(P.degreeDaysEnd('x', 10, {}, 20)).toEqual({ ok: false, error: 'invalid_date' });
    expect(P.degreeDaysEnd('2026-03-01', 10.05, {}, 20)).toEqual({ ok: false, error: 'invalid_required' });
    expect(P.degreeDaysEnd('2026-03-01', 10, {}, 0)).toEqual({ ok: false, error: 'invalid_reference' });
    expect(P.degreeDaysEnd('2026-03-01', 10, {}, 2.25)).toEqual({ ok: false, error: 'invalid_reference' });
    expect(P.degreeDaysEnd('2026-03-01', 40, null, 20)).toEqual({ ok: true, end_date: '2026-03-03', days: 2, estimated_days: 2 });
    // 0.1 degree a day for 3 650 days = 365 degree-days: 366 is too long, 365 ends on the last day.
    expect(P.degreeDaysEnd('2026-03-01', 366, {}, 0.1)).toEqual({ ok: false, error: 'too_long' });
    expect(P.degreeDaysEnd('2026-03-01', 365, {}, 0.1)).toMatchObject({ ok: true, days: 3650, estimated_days: 3650 });
    expect(P.startFromTarget({}, '2026-06-16')).toEqual({ ok: false, error: 'invalid_parcours' });
    expect(P.startFromTarget(bare({ anchor: { type: 'cible', target_day: 9 } }), 'x')).toEqual({ ok: false, error: 'invalid_date' });
    expect(P.startFromTarget(bare({ anchor: { type: 'debut' } }), '2026-06-16')).toEqual({ ok: false, error: 'not_anchored' });
    expect(P.withdrawalUntil('x', 1, 1)).toEqual({ ok: false, error: 'invalid_date' });
    for (const [a, b] of [
      [-1, 1],
      [1, 3651],
      [1.5, null],
      [null, 'x'],
    ])
      expect(P.withdrawalUntil('2026-03-01', a as number, b as number)).toEqual({ ok: false, error: 'invalid_days' });
  });
});

describe('parcours engine: contracts v2 (B2, B3, B4, points 4, 6, 7, 11, 16)', () => {
  it('business date defaults to UTC; first realisation of a non-list is null', () => {
    expect(P.parcoursDate(P.businessDate('2026-03-01T23:00:00Z')!)).toBe('2026-03-01');
    expect(P.firstRealisationAt('x')).toBeNull();
  });

  it('B3: nearest window end over every source, from start_day on (recurrences, personal tasks, default windows)', () => {
    const doc = bare({
      start_date_adjust: { max_days_before: 2, max_days_after: 3 },
      tasks: [
        { code: 'r1', every_days: 5, from_day: 0, to_day: 1 },
        { code: 'r2', every_days: 3 },
        { code: 'wa', day: 4, window_adjust: { before_max: 1, after_max: 1 } },
      ],
    });
    const ctx = { ...XAF, start_date: '2026-03-03', start_day: 2 };
    const perso = [
      { id: 'p1', type: 'task_add', task: { code: 'f_d', label: 'D', day: 1 } },
      { id: 'p2', type: 'task_add', task: { code: 'f_e', label: 'E', every_days: 4 } },
    ];
    // Day 0 = 1 March; first occurrence >= day 2: r2 on day 3 (4 March) is the nearest window end.
    const late: Json = P.applyFarmAdjustments(doc, ctx, [...perso, { id: 's', type: 'start_date', date: '2026-03-04', at: '2026-03-05T08:00:00Z' }]);
    expect(late.rejected).toEqual([]) // P-14: only a realisation freezes the date;
    const r: Json = P.applyFarmAdjustments(doc, ctx, [
      ...perso,
      { id: 's', type: 'start_date', date: '2026-03-04', at: '2026-03-04T08:00:00Z' },
      { id: 'w', type: 'task_window', task: 'wa', before_days: 1, after_days: 1, at: '2026-03-04T08:00:00Z' },
      { id: 'rw', type: 'revert', target: 'w', at: '2026-03-04T09:00:00Z' },
    ]);
    expect(r.rejected).toEqual([]);
    expect([r.start_date, r.windows.wa, r.adjusted.tasks]).toEqual(['2026-03-04', { before_days: 0, after_days: 0 }, []]);
    const w: Json = P.applyFarmAdjustments(doc, ctx, [{ id: 'w', type: 'task_window', task: 'wa', before_days: 1, after_days: 1, at: '2026-03-02T08:00:00Z' }]);
    expect(w.adjusted.tasks).toEqual(['wa']);
  });

  it('point 11: backdating limit from the context', () => {
    const e = [{ id: 'e1', key: 't_crit#0', state: 'fait', done_date: '2026-03-01', at: '2026-03-04T08:00:00Z' }];
    const enr = { start_date: '2026-03-01', start_day: 0 };
    expect((P.generateTasks(mini(), enr, null, e, { today: '2026-03-04', max_backdate_days: 2 }) as Json).ignored_entries).toEqual([{ index: 0, reason: 'antidate' }]);
    expect((P.generateTasks(mini(), enr, null, e, { today: '2026-03-04' }) as Json).ignored_entries).toEqual([]);
  });

  it('point 6: the latest withdrawal decides; a realisation before it no longer counts', () => {
    const enr = { start_date: '2026-03-01', start_day: 0 };
    const r: Json = P.generateTasks(
      mini(),
      enr,
      null,
      [
        { id: 'e1', key: 't_j5#0', state: 'fait', done_date: '2026-03-02', at: '2026-03-02T12:00:00Z' },
        { id: 'e2', key: 't_j5#0', state: 'retire', reason: 'erreur_de_saisie', at: '2026-03-03T08:00:00Z' },
        { id: 'e3', key: 't_j5#0', state: 'retire', reason: 'erreur_de_saisie', at: '2026-03-02T08:00:00Z' },
        { id: 'e4', key: 't_rec#0', state: 'retire', reason: 'autre', at: '2026-03-02T08:00:00Z' },
      ],
      { today: '2026-03-04' },
    );
    const by = (k: string): Json => r.occurrences.find((o: Json) => o.key === k);
    expect(by('t_j5#0')).toMatchObject({ realisation_retiree: true, status: 'a_venir' });
    expect(by('t_rec#0').realisation_retiree).toBeUndefined();
  });

  it('point 16: remap errors, entries not a list, non-object entries kept', () => {
    const enr = { start_date: '2026-03-01', start_day: 0 };
    expect(P.remapEntries(mini(), mini(), enr, null, null, [], 'x')).toEqual({ ok: false, error: 'invalid_date' });
    expect(P.remapEntries({}, mini(), enr, null, null, [], '2026-03-08T00:00:00Z')).toEqual({ ok: false, error: 'invalid_parcours' });
    expect(P.remapEntries(mini(), {}, enr, null, null, [], '2026-03-08T00:00:00Z')).toEqual({ ok: false, error: 'invalid_parcours' });
    expect(P.remapEntries(mini(), mini(), enr, null, null, 'x', '2026-03-08T00:00:00Z')).toEqual({ ok: true, entries: [], orphans: [], orphan_entries: [] });
    expect(P.remapEntries(mini(), mini(), enr, null, null, [3, { key: 't_j5#0', at: 'x' }], '2026-03-08T00:00:00Z')).toEqual({ ok: true, entries: [3, { key: 't_j5#0', at: 'x' }], orphans: [], orphan_entries: [] });
  });

  it('point 4: an unreadable closing date is an error', () => {
    expect(P.taskReminders([], policy, '2026-03-01', '2026-02-30')).toEqual({ ok: false, error: 'invalid_date' });
  });
});

describe('parcours engine: review of MP-PARC-01 (A3, A4, S2)', () => {
  const enr = { start_date: '2026-03-01', start_day: 0 };
  const ctx = { today: '2026-03-04' };
  const adjOf = (extra: Record<string, unknown>): Json => ({ values: {}, personal_tasks: [], reminders_off: [], adjusted: { params: [], tasks: [], start_date: false }, ...extra });

  it('A3 (journal guard): reminder_off on a critical task is refused non_ajustable', () => {
    const r: Json = P.applyFarmAdjustments(mini(), XAF, [{ id: 'o', type: 'reminder_off', task: 't_crit' }]);
    expect([r.rejected, r.reminders_off]).toEqual([[{ id: 'o', reason: 'non_ajustable' }], []]);
  });

  it('A3 (generation guard): a critical task keeps its app reminder even if an adjusted state silences it', () => {
    const g: Json = P.generateTasks(mini(), enr, adjOf({ reminders_off: ['t_crit', 't_j5'] }), [], ctx);
    expect(g.occurrences.find((o: Json) => o.key === 't_crit#0').reminder).toBe('app');
    expect(g.occurrences.find((o: Json) => o.key === 't_j5#0').reminder).toBe('aucun');
  });

  it('A4: done t1, withdrawn t2, done t3, withdrawn t4 -> t3 no longer counts', () => {
    const r: Json = P.generateTasks(
      mini(),
      enr,
      null,
      [
        { id: 'e1', key: 't_crit#0', state: 'fait', done_date: '2026-03-02', at: '2026-03-02T08:00:00Z' },
        { id: 'e2', key: 't_crit#0', state: 'retire', reason: 'erreur_de_saisie', at: '2026-03-02T09:00:00Z' },
        { id: 'e3', key: 't_crit#0', state: 'fait', done_date: '2026-03-03', at: '2026-03-03T08:00:00Z' },
        { id: 'e4', key: 't_crit#0', state: 'retire', reason: 'erreur_de_saisie', at: '2026-03-03T09:00:00Z' },
      ],
      ctx,
    );
    const o = r.occurrences.find((x: Json) => x.key === 't_crit#0');
    expect(o).toMatchObject({ realisation_retiree: true, status: 'en_cours' });
    expect(o.done_date).toBeUndefined();
  });

  it('S2: an unreadable series or a non-integer adjusted day gives defaults, never an endless loop', () => {
    const forged = (t: Record<string, unknown>): Json =>
      P.generateTasks(bare(), enr, adjOf({ personal_tasks: [{ code: 'f_x', label: 'X', window: { before_days: 0, after_days: 0 }, category: 'autre', ...t }] }), [], ctx);
    for (const t of [
      { every_days: 0, from_day: 0, to_day: 9 },
      { every_days: -1, from_day: 0, to_day: 9 },
      { every_days: 366, from_day: 0, to_day: 9 },
      { every_days: 'x', from_day: 0, to_day: 9 },
      { every_days: 1, from_day: 'a', to_day: 9 },
      { every_days: 1, from_day: 0, to_day: null },
    ])
      expect(forged(t).occurrences).toEqual([]);
    // A huge range is cut to the path, keys keep their rank in the whole series.
    expect(forged({ every_days: 4, from_day: -8, to_day: 1e9 }).occurrences.map((o: Json) => o.key)).toEqual(['f_x#2', 'f_x#3', 'f_x#4']);
    const g: Json = P.generateTasks(mini(), enr, adjOf({ values: { p_day: '8' } }), [], ctx);
    expect(g.occurrences.find((o: Json) => o.code === 't_param').day).toBe(7);
  });
});

describe('parcours engine: corrected spec (A6, B1 effective windows, defensive policy and adjusted state)', () => {
  const at = '2026-03-01T06:00:00Z';

  it('A6: effective instant max(at, received_at), refusal antidate, limit from the context', () => {
    const win = (extra: Record<string, unknown>): Json => ({ id: 'w', type: 'task_window', task: 't_j5', before_days: 0, after_days: 0, at, ...extra });
    const adj = (journal: unknown[], ctx: Json = XAF): Json => P.applyFarmAdjustments(mini(), ctx, journal);
    // Received 9 business days later: antidate (default 7), accepted with a limit of 10.
    expect(adj([win({ received_at: '2026-03-10T06:00:00Z' })]).rejected).toEqual([{ id: 'w', reason: 'antidate' }]);
    expect(adj([win({ received_at: '2026-03-10T06:00:00Z' })], { ...XAF, max_backdate_days: 10 }).window_events.t_j5[0].date).toBe(P.parcoursDay('2026-03-10'));
    // A reception before at (clock skew) keeps at; the context reception is used when the entry has none.
    expect(adj([win({ received_at: '2026-02-28T06:00:00Z' })]).window_events.t_j5[0].date).toBe(P.parcoursDay('2026-03-01'));
    expect(adj([win({})], { ...XAF, received_at: '2026-03-03T06:00:00Z' }).window_events.t_j5[0].date).toBe(P.parcoursDay('2026-03-03'));
    expect(adj([{ id: 's', type: 'start_date', date: '2026-03-02', at, received_at: '2026-03-12T06:00:00Z' }]).rejected).toEqual([{ id: 's', reason: 'antidate' }]);
  });

  it('generation ignores unreadable window events and windows of a forged state', () => {
    const enr = { start_date: '2026-03-01', start_day: 0 };
    const g: Json = P.generateTasks(
      mini(),
      enr,
      { values: {}, personal_tasks: [{ code: 'f_x', label: 'X', day: 2, window: { before_days: -1, after_days: 0 } }, 3, { code: 'zz', day: 1 }], reminders_off: [4], adjusted: 'x', window_events: { t_j5: [3, { date: 'x', window: { before_days: 0, after_days: 0 } }, { date: 1, window: { before_days: 400, after_days: 0 } }] }, milestones: 'x' } as Json,
      [],
      { today: '2026-03-04' },
    );
    const by = (k: string): Json => g.occurrences.find((o: Json) => o.key === k);
    expect([by('t_j5#0').window_start, by('t_j5#0').window_end]).toEqual(['2026-03-05', '2026-03-08']);
    expect([by('f_x#0').window_start, by('f_x#0').window_end]).toEqual(['2026-03-03', '2026-03-03']);
    expect(g.occurrences.filter((o: Json) => o.kind === 'perso').length).toBe(1);
    expect((P.generateTasks(mini(), enr, 'x' as Json, [], { today: '2026-03-04' }) as Json).ok).toBe(true);
  });

  it('a policy with missing or invalid keys skips the moments, never NaN', () => {
    const o: P.Occurrence = { key: 'k#0', code: 'k', n: 0, kind: 'tache', day: 0, due_date: '2026-03-02', window_start: '2026-03-02', window_end: '2026-03-03', phase: null, critical: true, category: undefined, reminder: 'app', ajuste: false, status: 'a_venir' };
    expect(P.taskReminders([o], null as Json, '2026-03-01')).toEqual({ ok: true, reminders: [] });
    expect(P.taskReminders([o], { reminders: 'x', limits: 'x' } as Json, '2026-03-01')).toEqual({ ok: true, reminders: [] });
    const r: Json = P.taskReminders([o], { reminders: { before_open_days: 31, at_close: 'oui', after_close_days: 1, escalation: { after_close_days: 'x' } }, limits: { max_relances_per_task: -1 } } as Json, '2026-03-01');
    expect(r.reminders).toEqual([]);
    const esc: Json = P.taskReminders([o], { reminders: { before_open_days: 0, after_close_days: 0, escalation: { after_close_days: 1 } }, limits: { max_relances_per_task: 1 } } as Json, '2026-03-01');
    expect(esc.reminders.map((x: Json) => x.moment)).toEqual(['ouverture', 'escalade']);
    expect(P.executionReport([o], null as Json)).toMatchObject({ grave: null });
    expect(P.executionReport([{ ...o, status: 'realisee_hors_delais', ecart_jours: 3 }], { grave_delay_days: 0 })).toMatchObject({ grave: null, late_mean_tenths: 30 });
  });

  it('remap gives orphaned entries back apart (orphan_entries)', () => {
    const enr = { start_date: '2026-03-01', start_day: 0 };
    const newDoc = mini({ tasks: mini().tasks.filter((t: Json) => t.code !== 't_j5') });
    const e = { id: 'e1', key: 't_j5#0', state: 'fait', done_date: '2026-03-06', at: '2026-03-06T08:00:00Z' };
    expect(P.remapEntries(mini(), newDoc, enr, null, null, [e, { ...e, id: 'e2' }], '2026-03-08T00:00:00Z')).toEqual({ ok: true, entries: [], orphans: ['t_j5#0'], orphan_entries: [e, { ...e, id: 'e2' }] });
  });
});

describe('parcours engine: B1, removed personal tasks still close the start date', () => {
  it('a removed personal task keeps its effective window (window change included) in the closing computation', () => {
    const doc = bare({ start_date_adjust: { max_days_before: 2, max_days_after: 3 }, tasks: [{ code: 't8', day: 8 }] });
    const base = [
      { id: 'p', type: 'task_add', task: { code: 'f_x', label: 'X', day: 1 } },
      { id: 'w', type: 'task_window', task: 'f_x', before_days: 0, after_days: 2, at: '2026-03-01T06:00:00Z' },
      { id: 'd', type: 'task_remove', code: 'f_x' },
    ];
    const run = (at: string): unknown => (P.applyFarmAdjustments(doc, XAF, [...base, { id: 's', type: 'start_date', date: '2026-03-02', at }]) as Json).rejected;
    expect(run('2026-03-03T06:00:00Z')).toEqual([]);
    expect(run('2026-03-05T06:00:00Z')).toEqual([]);
  });
});

describe('parcours engine: D-17 P-14 (start date movable until the first realisation)', () => {
  const enr = { start_date: '2026-03-01', start_day: 0 };
  const base = { values: {}, personal_tasks: [], reminders_off: [], adjusted: { params: [], tasks: [], start_date: false } };

  it('the date is frozen by a realisation only, revert included (B2)', () => {
    const ctx = { ...XAF, first_realisation_at: '2026-03-02T00:00:00Z' };
    const r: Json = P.applyFarmAdjustments(mini(), ctx, [
      { id: 'h', type: 'start_date', date: '2026-03-02', at: '2026-03-01T06:00:00Z' },
      { id: 'r', type: 'revert', target: 'h', at: '2026-03-03T06:00:00Z' },
    ]);
    expect([r.start_date, r.rejected, r.start_origin]).toEqual(['2026-03-02', [{ id: 'r', reason: 'fige' }], '2026-03-01']);
    expect(r.start_events).toEqual([{ date: '2026-03-01', day0: '2026-03-02', seq: 0 }]);
  });

  it('occurrences closed before a move keep due date and window (start_frozen); open ones follow', () => {
    const adj: Json = P.applyFarmAdjustments(mini(), XAF, [{ id: 'h', type: 'start_date', date: '2026-03-03', at: '2026-03-02T06:00:00Z' }]);
    const g: Json = P.generateTasks(mini(), { start_date: adj.start_date, start_day: 0 }, adj, [], { today: '2026-03-04' });
    const by = (k: string): Json => g.occurrences.find((o: Json) => o.key === k);
    expect(by('t_daily#0')).toMatchObject({ due_date: '2026-03-01', start_frozen: true });
    expect(by('t_daily#1').due_date).toBe('2026-03-04');
    expect(by('t_daily#1').start_frozen).toBeUndefined();
  });

  it('start events read defensively: unreadable ones ignored, no origin -> no event, seq and start_day defaults', () => {
    const run = (extra: Record<string, unknown>, e: Json = enr): Json => P.generateTasks(mini(), e, { ...base, ...extra } as Json, [], { today: '2026-03-04' });
    const plain = run({}).occurrences;
    expect(run({ start_events: [3, { date: 'x', day0: '2026-03-03' }, { date: '2026-03-02', day0: 'x' }], start_origin: '2026-03-01' }).occurrences).toEqual(plain);
    expect(run({ start_events: [{ date: '2026-03-02', day0: '2026-03-03' }], start_origin: 'x' }).occurrences).toEqual(plain);
    const moved = run({ start_events: [{ date: '2026-03-02', day0: '2026-03-03', seq: 'x' }], start_origin: '2026-03-01' }, { start_date: '2026-03-03' });
    expect(moved.occurrences.find((o: Json) => o.key === 't_daily#0')).toMatchObject({ due_date: '2026-03-01', start_frozen: true });
    // Same day and same rank: the window change comes first, then the move (explicit tie-break, never a stable sort).
    const tie = run({
      start_events: [{ date: '2026-03-02', day0: '2026-03-03', seq: 1 }],
      start_origin: '2026-03-01',
      window_events: { t_j5: [{ date: P.parcoursDay('2026-03-02'), window: { before_days: 2, after_days: 3 }, seq: 1 }, { date: P.parcoursDay('2026-03-02'), window: { before_days: 0, after_days: 0 }, seq: 'x' }] },
    });
    expect(tie.occurrences.find((o: Json) => o.key === 't_j5#0')).toMatchObject({ due_date: '2026-03-08', window_start: '2026-03-06', window_end: '2026-03-11' });
  });

  it('two window changes on the same day and rank apply in list order', () => {
    const d = P.parcoursDay('2026-03-02');
    const g: Json = P.generateTasks(mini(), enr, { ...base, window_events: { t_j5: [{ date: d, window: { before_days: 2, after_days: 3 } }, { date: d, window: { before_days: 1, after_days: 1 } }] } } as Json, [], { today: '2026-03-04' });
    expect(g.occurrences.find((o: Json) => o.key === 't_j5#0')).toMatchObject({ window_start: '2026-03-05', window_end: '2026-03-07' });
  });

  it('health protocol leaves out the steps closed before a move', () => {
    expect(P.healthProtocol(mini(), null, ['s1'])).toMatchObject({ ok: true, protocol: { steps: [] }, ignored: [{ step: 's1', reason: 'close' }] });
  });

  it('previewStartDate: errors, refusal, closing occurrences, reception instant and offset', () => {
    expect(P.previewStartDate({}, XAF, [], {})).toEqual({ ok: false, error: 'invalid_parcours' });
    expect(P.previewStartDate(mini(), XAF, 'x', 'x')).toEqual({ ok: true, accepted: false, reason: 'type', closing: [] });
    // Moving forward by 3 days on 4 March closes nothing open; moving back closes what was still open.
    const back: Json = P.previewStartDate(mini(), { ...XAF, utc_offset_minutes: 60, start_day: 0 }, [], { date: '2026-02-27', at: '2026-03-03T06:00:00Z', received_at: '2026-03-04T06:00:00Z' });
    expect(back.accepted).toBe(true);
    expect(back.closing.map((x: Json) => x.key)).toContain('t_daily#3');
    const ctxRc: Json = P.previewStartDate(mini(), { ...XAF, received_at: '2026-03-01T06:00:00Z' }, [], { date: '2026-03-02', at: '2026-03-01T07:00:00Z' });
    expect(ctxRc).toEqual({ ok: true, accepted: true, closing: [] });
    expect(P.previewStartDate(mini(), { ...XAF, start_day: 50 }, [], { date: '2026-03-02', at: '2026-03-01T07:00:00Z' })).toEqual({ ok: false, error: 'invalid_start_day' });
  });
});

describe('parcours engine: day_param_offset (tasks and health steps)', () => {
  it('a health step following a parameter, without adjusted values: default of the parameter + offset', () => {
    const doc = mini({ health_steps: [{ code: 's1', disease: 'd1', day_param: 'p_day', day_param_offset: -1 }] });
    expect(P.parcoursErrors(doc)).toEqual([]);
    expect(P.healthProtocol(doc, null)).toMatchObject({ ok: true, protocol: { steps: [{ code: 's1', offset_days: 6 }] } });
    expect(P.healthProtocol(doc, null, null, { p_day: 9 })).toMatchObject({ protocol: { steps: [{ offset_days: 8 }] } });
    expect(P.healthProtocol(doc, null, null, { p_day: 99 })).toMatchObject({ protocol: { steps: [{ offset_days: 6 }] } });
  });
});

describe('parcours engine: J1, milestones as dated events', () => {
  const enr = { start_date: '2026-03-01', start_day: 0 };
  const base = { values: {}, personal_tasks: [], reminders_off: [], adjusted: { params: [], tasks: [], start_date: false } };
  const gen = (milestone_events: unknown): Json => P.generateTasks(mini(), enr, { ...base, milestone_events } as Json, [], { today: '2026-03-04' });
  const t5 = (g: Json): Json => g.occurrences.find((o: Json) => o.key === 't_j5#0');

  it('journal: received too late -> antidate; date after the effective date -> date_future', () => {
    const r: Json = P.applyFarmAdjustments(mini(), XAF, [
      { id: 'a', type: 'milestone', code: 'm1', date: '2026-03-06', at: '2026-03-06T08:00:00Z', received_at: '2026-03-20T08:00:00Z' },
      { id: 'b', type: 'milestone', code: 'm1', date: '2026-03-07', at: '2026-03-06T08:00:00Z' },
    ]);
    expect(r.rejected).toEqual([
      { id: 'a', reason: 'antidate' },
      { id: 'b', reason: 'date_future' },
    ]);
  });

  it('generation reads milestone events defensively; a cleared milestone no longer shifts', () => {
    const plain = t5(gen([]));
    // Unreadable events are ignored (not an object, code not a string, bad date, bad value).
    expect(t5(gen([3, { date: '2026-03-02', code: 1, value: '2026-03-07' }, { date: 'x', code: 'm1', value: '2026-03-07' }, { date: '2026-03-02', code: 'm1', value: 'x' }]))).toEqual(plain);
    // Entered on 2 March (seq absent = 0): t_j5 (day 5 >= milestone day 5) follows the real date 7 March (+1).
    expect(t5(gen([{ date: '2026-03-02', code: 'm1', value: '2026-03-07' }])).due_date).toBe('2026-03-07');
    // Then cleared on 3 March: back to the planned date.
    expect(t5(gen([{ date: '2026-03-02', code: 'm1', value: '2026-03-07', seq: 1 }, { date: '2026-03-03', code: 'm1', value: null, seq: 2 }])).due_date).toBe('2026-03-06');
  });
});

describe('parcours engine: canonicalJournal (Q-PARC-MS01-02)', () => {
  it('not a list -> empty; entries without object or id: unreadable at last, empty id first on equal at', () => {
    expect(P.canonicalJournal('x')).toEqual([]);
    const at = '2026-03-01T06:00:00Z';
    const e = [3, { id: 'b', at }, { at }, { id: 'a', at: '2026-03-01T06:00:00.000Z' }, null, { id: 2, at }];
    expect(P.canonicalJournal(e)).toEqual([{ at }, e[5], { id: 'a', at: '2026-03-01T06:00:00.000Z' }, { id: 'b', at }, 3, null]);
  });
});
