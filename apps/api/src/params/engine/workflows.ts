import { evaluate } from '../expr';

/**
 * Configurable workflow engine (ENGINES.md §7, dossier 12 §3 and §6, EF-PAR-08). Pure functions over a resolved
 * `workflow` object and a caller-provided context: no species, no country, no I/O. The server is the authority, the
 * mobile twin (apps/mobile/lib/core/params/workflow_engine.dart) anticipates offline; both pass vectors/workflows.json.
 */

export const WORKFLOW_MAX_STATES = 100;
export const WORKFLOW_MAX_TRANSITIONS = 200;
export const WORKFLOW_MAX_ACTIONS = 20;

/** Declarative actions and their required parameters (ENGINES.md §7.3). The engine returns them, never runs them. */
export const WORKFLOW_ACTION_TYPES = ['notify', 'create_task', 'set_field', 'emit_event'] as const;

export type WorkflowErrorCode =
  | 'not_object'
  | 'states_invalid'
  | 'state_invalid'
  | 'state_duplicate'
  | 'initial_missing'
  | 'initial_unknown'
  | 'final_invalid'
  | 'final_unknown'
  | 'transitions_invalid'
  | 'transition_invalid'
  | 'transition_code_invalid'
  | 'transition_duplicate'
  | 'from_invalid'
  | 'from_unknown'
  | 'from_final'
  | 'to_unknown'
  | 'guard_invalid'
  | 'actions_invalid'
  | 'action_invalid'
  | 'action_unknown'
  | 'action_param';

export interface WorkflowIssue {
  path: string;
  code: WorkflowErrorCode;
}

export type WorkflowAction = Record<string, unknown>;

export interface TransitionOption {
  code: string;
  to: string;
  allowed: boolean;
  reason?: 'guard_failed' | 'guard_error';
  expr_error?: string;
}

export type AvailableResult = { ok: true; transitions: TransitionOption[] } | { ok: false; error: 'invalid_workflow' | 'unknown_state' };

export type ValidateResult =
  | { ok: true; to: string; actions: WorkflowAction[] }
  | { ok: false; error: 'invalid_workflow' | 'unknown_state' | 'unknown_transition' | 'not_from_state' | 'guard_failed' }
  | { ok: false; error: 'guard_error'; expr_error: string };

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** snake_case code of 1 to 50 characters [a-z0-9_], checked by hand (same rule in Dart, no regex). */
function isSnake(v: unknown): v is string {
  if (typeof v !== 'string' || v.length < 1 || v.length > 50) return false;
  for (let i = 0; i < v.length; i++) {
    const c = v.charCodeAt(i);
    if (!((c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95)) return false;
  }
  return true;
}

/** `set_field.field`: a column (`status`) or one nested key (`attributes.box`). */
function isFieldPath(v: unknown): boolean {
  if (typeof v !== 'string') return false;
  const parts = v.split('.');
  return parts.length <= 2 && parts.every(isSnake);
}

function isSnakeList(v: unknown): boolean {
  return Array.isArray(v) && v.length > 0 && v.every(isSnake);
}

/** Absent or JSON null: the optional members `guard` and `actions` treat both alike. */
function absent(o: Obj, k: string): boolean {
  return o[k] === undefined || o[k] === null;
}

function actionIssues(a: unknown, p: string, out: WorkflowIssue[]): void {
  if (!isObj(a)) {
    out.push({ path: p, code: 'action_invalid' });
    return;
  }
  switch (a.type) {
    case 'notify':
      if (!isSnake(a.template)) out.push({ path: `${p}.template`, code: 'action_param' });
      if (!absent(a, 'recipients') && !isSnakeList(a.recipients)) out.push({ path: `${p}.recipients`, code: 'action_param' });
      return;
    case 'create_task':
      if (!isSnake(a.task_template)) out.push({ path: `${p}.task_template`, code: 'action_param' });
      return;
    case 'set_field':
      if (!isFieldPath(a.field)) out.push({ path: `${p}.field`, code: 'action_param' });
      if (!Object.prototype.hasOwnProperty.call(a, 'value')) out.push({ path: `${p}.value`, code: 'action_param' });
      return;
    case 'emit_event':
      if (!isSnake(a.event)) out.push({ path: `${p}.event`, code: 'action_param' });
      return;
    default:
      out.push({ path: `${p}.type`, code: 'action_unknown' });
  }
}

/**
 * Structural errors of a workflow object, in a fixed order (ENGINES.md §7.4). An empty list means the engine can run it.
 * Guards are only checked to be strings here: their syntax is checked by the studio and reported at evaluation.
 */
export function workflowErrors(def: unknown): WorkflowIssue[] {
  if (!isObj(def)) return [{ path: '', code: 'not_object' }];
  const out: WorkflowIssue[] = [];
  const states = new Set<string>();
  if (!Array.isArray(def.states) || def.states.length === 0 || def.states.length > WORKFLOW_MAX_STATES) {
    out.push({ path: 'states', code: 'states_invalid' });
  } else {
    def.states.forEach((s, i) => {
      if (!isSnake(s)) out.push({ path: `states[${i}]`, code: 'state_invalid' });
      else if (states.has(s)) out.push({ path: `states[${i}]`, code: 'state_duplicate' });
      else states.add(s);
    });
  }
  if (typeof def.initial !== 'string') out.push({ path: 'initial', code: 'initial_missing' });
  else if (!states.has(def.initial)) out.push({ path: 'initial', code: 'initial_unknown' });
  const finals = new Set<string>();
  if (!Array.isArray(def.final) || def.final.length === 0) out.push({ path: 'final', code: 'final_invalid' });
  else
    def.final.forEach((s, i) => {
      if (typeof s === 'string' && states.has(s)) finals.add(s);
      else out.push({ path: `final[${i}]`, code: 'final_unknown' });
    });
  if (!Array.isArray(def.transitions) || def.transitions.length > WORKFLOW_MAX_TRANSITIONS) {
    out.push({ path: 'transitions', code: 'transitions_invalid' });
    return out;
  }
  const codes = new Set<string>();
  def.transitions.forEach((t, i) => {
    const p = `transitions[${i}]`;
    if (!isObj(t)) {
      out.push({ path: p, code: 'transition_invalid' });
      return;
    }
    if (!isSnake(t.code)) out.push({ path: `${p}.code`, code: 'transition_code_invalid' });
    else if (codes.has(t.code)) out.push({ path: `${p}.code`, code: 'transition_duplicate' });
    else codes.add(t.code);
    if (!Array.isArray(t.from) || t.from.length === 0) out.push({ path: `${p}.from`, code: 'from_invalid' });
    else
      t.from.forEach((s, j) => {
        if (typeof s !== 'string' || !states.has(s)) out.push({ path: `${p}.from[${j}]`, code: 'from_unknown' });
        else if (finals.has(s)) out.push({ path: `${p}.from[${j}]`, code: 'from_final' });
      });
    if (typeof t.to !== 'string' || !states.has(t.to)) out.push({ path: `${p}.to`, code: 'to_unknown' });
    if (!absent(t, 'guard') && typeof t.guard !== 'string') out.push({ path: `${p}.guard`, code: 'guard_invalid' });
    if (!absent(t, 'actions')) {
      if (!Array.isArray(t.actions) || t.actions.length > WORKFLOW_MAX_ACTIONS) out.push({ path: `${p}.actions`, code: 'actions_invalid' });
      else t.actions.forEach((a, j) => actionIssues(a, `${p}.actions[${j}]`, out));
    }
  });
  return out;
}

interface Transition {
  code: string;
  from: string[];
  to: string;
  guard?: string | null;
  actions?: WorkflowAction[] | null;
}

type GuardOutcome = { pass: true } | { pass: false; error?: string };

/** Receives an exception raised outside the expression language while a guard was evaluated (never thrown further). */
export type GuardExceptionLogger = (transition: string, error: unknown) => void;

/**
 * Default logger: one structured line on stderr with the call stack when there is one (the engine has no framework;
 * callers may pass their own). Revue v8-workflows N3: a systematic defect must be diagnosable.
 */
export const logGuardException: GuardExceptionLogger = (transition, error) => {
  const line = error instanceof Error
    ? { msg: 'workflow_guard_exception', transition, error: error.message, stack: error.stack ?? null }
    : { msg: 'workflow_guard_exception', transition, error: String(error), stack: null };
  // eslint-disable-next-line no-console
  console.error(JSON.stringify(line));
};

/**
 * A guard is a CEL expression of the shared language (EXPRESSIONS.md); only a boolean `true` lets the transition pass.
 * An exception outside the language (a bug, a hostile context) blocks this transition only, as `guard_error` /
 * `internal`, and is logged (ENGINES.md §7.2; revue v8-workflows m5).
 */
function runGuard(t: Transition, ctx: Record<string, unknown>, log: GuardExceptionLogger): GuardOutcome {
  if (t.guard === undefined || t.guard === null) return { pass: true };
  let r: ReturnType<typeof evaluate>;
  try {
    r = evaluate(t.guard, ctx);
  } catch (e) {
    log(t.code, e);
    return { pass: false, error: 'internal' };
  }
  if (!r.ok) return { pass: false, error: r.error };
  if (typeof r.value !== 'boolean') return { pass: false, error: 'type' };
  return r.value ? { pass: true } : { pass: false };
}

/** The checked workflow and the current state, or the first engine error (invalid_workflow, then unknown_state). */
function prepare(def: unknown, state: unknown): { error: 'invalid_workflow' | 'unknown_state' } | { transitions: Transition[]; state: string } {
  if (workflowErrors(def).length > 0) return { error: 'invalid_workflow' };
  const wf = def as { states: string[]; transitions: Transition[] };
  if (typeof state !== 'string' || !wf.states.includes(state)) return { error: 'unknown_state' };
  return { transitions: wf.transitions, state };
}

/**
 * Transitions leaving [state], in declaration order, each with its guard outcome (ENGINES.md §7.5). A final state has
 * none. Blocked transitions are listed too (`allowed: false`) so that a screen can show them with their reason.
 */
export function availableTransitions(def: unknown, state: unknown, ctx: Record<string, unknown>, log: GuardExceptionLogger = logGuardException): AvailableResult {
  const p = prepare(def, state);
  if ('error' in p) return { ok: false, error: p.error };
  const transitions: TransitionOption[] = [];
  for (const t of p.transitions) {
    if (!t.from.includes(p.state)) continue;
    const g = runGuard(t, ctx, log);
    if (g.pass) transitions.push({ code: t.code, to: t.to, allowed: true });
    else if (g.error === undefined) transitions.push({ code: t.code, to: t.to, allowed: false, reason: 'guard_failed' });
    else transitions.push({ code: t.code, to: t.to, allowed: false, reason: 'guard_error', expr_error: g.error });
  }
  return { ok: true, transitions };
}

/**
 * Validates the transition [transition] (its code) requested from [state] (ENGINES.md §7.5): the target state and a
 * copy of the declarative actions, or the first error in the order invalid_workflow, unknown_state,
 * unknown_transition, not_from_state, guard_failed / guard_error.
 */
export function validateTransition(def: unknown, state: unknown, transition: unknown, ctx: Record<string, unknown>, log: GuardExceptionLogger = logGuardException): ValidateResult {
  const p = prepare(def, state);
  if ('error' in p) return { ok: false, error: p.error };
  const t = p.transitions.find((x) => x.code === transition);
  if (!t) return { ok: false, error: 'unknown_transition' };
  if (!t.from.includes(p.state)) return { ok: false, error: 'not_from_state' };
  const g = runGuard(t, ctx, log);
  if (!g.pass) return g.error === undefined ? { ok: false, error: 'guard_failed' } : { ok: false, error: 'guard_error', expr_error: g.error };
  return { ok: true, to: t.to, actions: JSON.parse(JSON.stringify(t.actions ?? [])) as WorkflowAction[] };
}
