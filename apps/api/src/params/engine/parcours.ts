/**
 * Breeding path engine ("parcours", packages/params/ENGINES.md §9, D-17 P-1 to P-12, ADR-023, RG-PAR-02).
 * Twin of apps/mobile/lib/core/params/parcours_engine.dart: both replay packages/params/vectors/parcours.json, whose
 * behaviour reference is the architect's oracle tests/contract/parcours/lib/parcours-oracle.mjs (never imported here).
 * Pure functions: no species, no country, no I/O, no clock ("today" is an input), no random identifier, no Date.parse.
 * Business dates are `YYYY-MM-DD` read with a strict grammar and counted in whole UTC days; amounts are integers in
 * minor units with their currency.
 */
import { createHash } from 'crypto';
import { civilFromDays, daysFromCivil } from '../expr/dates';

// ---- Types ------------------------------------------------------------------------------------------------------------

/**
 * Untrusted JSON (a path document, an overlay, a journal entry): every property is read behind a runtime guard
 * (`isObj`, `isInt`, `isStr`...) before use, exactly like the oracle and the Dart twin. `any` is the reading type of
 * such data here; typed views (`ParcoursDoc`...) are only used once `parcoursErrors` has accepted the document.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = any;

export type ParcoursErrorCode =
  | 'not_object'
  | 'duration_invalid'
  | 'lead_days_invalid'
  | 'phases_invalid'
  | 'phase_invalid'
  | 'phase_code_invalid'
  | 'phase_duplicate'
  | 'phase_bounds'
  | 'phase_gap'
  | 'phase_end'
  | 'tasks_invalid'
  | 'task_invalid'
  | 'task_code_invalid'
  | 'task_code_reserved'
  | 'task_duplicate'
  | 'task_phase_unknown'
  | 'task_schedule'
  | 'task_day_invalid'
  | 'task_day_outside_phase'
  | 'task_day_param_invalid'
  | 'task_every_invalid'
  | 'task_range_invalid'
  | 'task_window_invalid'
  | 'task_late_limit_invalid'
  | 'task_window_adjust_forbidden'
  | 'task_window_adjust_invalid'
  | 'health_steps_invalid'
  | 'step_invalid'
  | 'step_code_invalid'
  | 'step_duplicate'
  | 'step_disease_invalid'
  | 'step_offset_invalid'
  | 'step_day_param_invalid'
  | 'step_window_invalid'
  | 'params_invalid'
  | 'param_invalid'
  | 'param_code_invalid'
  | 'param_duplicate'
  | 'param_type_invalid'
  | 'param_bounds'
  | 'param_values'
  | 'param_money'
  | 'param_adjustable_invalid'
  | 'param_sanitary_adjustable'
  | 'kpis_invalid'
  | 'kpi_invalid'
  | 'kpi_code_invalid'
  | 'kpi_duplicate'
  | 'kpi_ref_invalid'
  | 'kpi_direction_invalid'
  | 'kpi_target_invalid'
  | 'kpi_curve_invalid'
  | 'kpi_tolerance_invalid'
  | 'alerts_invalid'
  | 'alert_invalid'
  | 'alert_code_invalid'
  | 'alert_duplicate'
  | 'alert_kpi_unknown'
  | 'alert_op_invalid'
  | 'alert_threshold_invalid'
  | 'alert_severity_invalid'
  | 'alert_phase_unknown'
  | 'budget_loss_param_invalid'
  | 'budget_lines_invalid'
  | 'line_invalid'
  | 'line_code_invalid'
  | 'line_duplicate'
  | 'line_kind_invalid'
  | 'line_basis_invalid'
  | 'line_loss_missing'
  | 'line_quantity_invalid'
  | 'line_price_invalid'
  | 'milestones_invalid'
  | 'milestone_invalid'
  | 'milestone_day_invalid'
  | 'milestone_shift_invalid'
  | 'anchor_invalid'
  | 'start_adjust_invalid';

export interface ParcoursIssue {
  path: string;
  code: ParcoursErrorCode;
}

/** Function errors (ENGINES.md §9.15). */
export type ParcoursError =
  | 'invalid_parcours'
  | 'invalid_date'
  | 'invalid_start_day'
  | 'invalid_currency'
  | 'invalid_count'
  | 'invalid_loss'
  | 'invalid_quantity'
  | 'overflow'
  | 'too_many_occurrences'
  | 'not_anchored'
  | 'invalid_required'
  | 'invalid_reference'
  | 'too_long'
  | 'invalid_days';

export interface Failure<E extends ParcoursError = ParcoursError> {
  ok: false;
  error: E;
}

export interface ParcoursWindow {
  before_days: number;
  after_days: number;
}

export interface Money {
  amount_minor: number;
  currency: string;
}

export type ParamValue = number | string | Money | null;

export interface ParcoursPhase {
  code: string;
  from_day: number;
  to_day: number;
  [k: string]: unknown;
}

export interface ParcoursTask {
  code: string;
  phase?: string | null;
  day?: number | null;
  day_param?: string | null;
  /** Day = value of `day_param` + this offset (integer, default 0). */
  day_param_offset?: number | null;
  every_days?: number | null;
  from_day?: number | null;
  to_day?: number | null;
  window?: ParcoursWindow | null;
  window_adjust?: { before_max: number; after_max: number } | null;
  late_limit_days?: number | null;
  critical?: boolean;
  sanitary?: boolean;
  category?: string;
  reminder?: { enabled?: boolean; channel_class?: string; farm_can_disable?: boolean } | null;
  [k: string]: unknown;
}

export interface ParcoursStep {
  code: string;
  disease: string;
  /** Either `offset_days`, or `day_param` (+ `day_param_offset`). */
  offset_days?: number | null;
  day_param?: string | null;
  day_param_offset?: number | null;
  window?: ParcoursWindow | null;
  late_limit_days?: number | null;
  critical?: boolean;
  [k: string]: unknown;
}

export interface ParcoursParam {
  code: string;
  type: 'integer' | 'decimal' | 'money' | 'choice';
  default?: number | string;
  min?: number;
  max?: number;
  values?: string[];
  by_currency?: Record<string, { default: number; min?: number; max?: number }>;
  adjustable: boolean;
  sanitary?: boolean;
  locked_by_org?: boolean;
  [k: string]: unknown;
}

export interface CurvePoint {
  day: number;
  value: number;
}

export interface ParcoursKpi {
  code: string;
  kpi: string;
  direction: 'max' | 'min';
  target?: number | null;
  curve?: CurvePoint[] | null;
  tolerance_pct?: number | null;
  provisional?: boolean;
  [k: string]: unknown;
}

export interface ParcoursAlert {
  code: string;
  kpi: string;
  op: '>' | '>=' | '<' | '<=';
  threshold?: number | null;
  threshold_curve?: CurvePoint[] | null;
  severity: 'info' | 'attention' | 'critique';
  phases?: string[] | null;
  propose?: unknown;
  blocks?: unknown;
  [k: string]: unknown;
}

export interface ParcoursBudgetLine {
  code: string;
  kind: 'cout' | 'recette';
  basis: 'sujet_initial' | 'sujet_final' | 'lot';
  quantity?: number | null;
  quantity_param?: string | null;
  price_param: string;
  [k: string]: unknown;
}

export interface ParcoursMilestone {
  code: string;
  day: number;
  max_shift_days: number;
  [k: string]: unknown;
}

/** A document accepted by `parcoursErrors` (only then are these fields trusted). */
export interface ParcoursDoc {
  kind?: string;
  code: string;
  version: string;
  level: string;
  subject?: { species?: string; [k: string]: unknown };
  production_type?: unknown;
  duration_days: number;
  lead_days?: number | null;
  phases: ParcoursPhase[];
  tasks?: ParcoursTask[] | null;
  health_steps?: ParcoursStep[] | null;
  params?: ParcoursParam[] | null;
  kpis?: ParcoursKpi[] | null;
  alerts?: ParcoursAlert[] | null;
  budget_loss_param?: string | null;
  budget_lines?: ParcoursBudgetLine[] | null;
  milestones?: ParcoursMilestone[] | null;
  anchor?: { type: 'debut' | 'cible'; target_day?: number } | null;
  start_date_adjust?: { max_days_before: number; max_days_after: number } | null;
  allow_personal_tasks?: boolean;
  override?: Record<string, unknown>;
  [k: string]: unknown;
}

// ---- Constants and helpers ----------------------------------------------------------------------------------------------

const SNAKE = /^[a-z0-9_]{1,50}$/;
const PERSO = /^f_[a-z0-9_]{1,48}$/;
const CURRENCY = /^[A-Z]{3}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const INSTANT = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;
const MAX_SAFE = Number.MAX_SAFE_INTEGER;

/** The 8 execution statuses (closed list, P-10). */
export const PARCOURS_STATUSES = [
  'a_venir',
  'en_cours',
  'reportee',
  'realisee_dans_les_delais',
  'realisee_hors_delais',
  'non_realisee',
  'annulee',
  'sans_objet',
] as const;
export type ParcoursStatus = (typeof PARCOURS_STATUSES)[number];

/** Closed list of reasons for a cancelled or postponed task. */
export const PARCOURS_REASONS = [
  'lot_vendu',
  'lot_cloture',
  'sujet_mort',
  'produit_indisponible',
  'materiel_indisponible',
  'avis_veterinaire',
  'meteo',
  'deja_fait_ailleurs',
  'erreur_de_saisie',
  'autre',
] as const;

/** Limits of ENGINES.md §9.15. */
export const PARCOURS_MAX_OCCURRENCES = 10000;
export const PARCOURS_MAX_DURATION = 3650;
export const PARCOURS_MAX_LEAD = 90;
export const PARCOURS_REMINDER_HORIZON_DAYS = 7;

const isObj = (v: unknown): v is Record<string, Raw> => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o: unknown, k: string): boolean => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
/** Absent in the sense of the oracle: undefined or null. */
const has = (v: unknown): boolean => v !== undefined && v !== null;
/** At most [n] decimals (ENGINES.md §9.1). */
const dec = (v: unknown, n: number): v is number => isNum(v) && Math.abs(v * 10 ** n - Math.round(v * 10 ** n)) < 1e-6;
const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
/** Canonical JSON (sorted keys): equality of policy values. */
const canon = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canon).join(',')}]`
    : isObj(v)
      ? `{${Object.keys(v)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canon(v[k])}`)
          .join(',')}}`
      : JSON.stringify(v);
const inWindow = (w: unknown, max: number): w is ParcoursWindow =>
  isObj(w) && isInt(w.before_days) && isInt(w.after_days) && w.before_days >= 0 && w.after_days >= 0 && w.before_days <= max && w.after_days <= max;

/** Day number (days from 1970-01-01) of a strict `YYYY-MM-DD`, else null. */
export function parcoursDay(s: unknown): number | null {
  if (!isStr(s)) return null;
  const m = DATE.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return null;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const dim = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  if (d > dim) return null;
  return daysFromCivil(y, mo, d);
}

/** `YYYY-MM-DD` of a day number. */
export const parcoursDate = (n: number): string => civilFromDays(n);

/** Normalised UTC instant (comparable as text, millisecond precision), else null. */
function instantKey(s: unknown): string | null {
  if (!isStr(s)) return null;
  const m = INSTANT.exec(s);
  if (!m || parcoursDay(m[1]) === null || Number(m[2]) > 23 || Number(m[3]) > 59 || Number(m[4]) > 59) return null;
  return `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${(m[5] ?? '').padEnd(3, '0')}Z`;
}

/** Half-up rounding of n/d, n >= 0 and d > 0 exact integers. */
const roundDiv = (n: number, d: number): number => {
  const q = Math.floor(n / d);
  const r = n - q * d;
  return 2 * r >= d ? q + 1 : q;
};
/** Half away from zero for a negative n. */
const roundDivSigned = (n: number, d: number): number => (n < 0 ? -roundDiv(-n, d) : roundDiv(n, d));
/** a x b checked before the multiplication (a >= 0, b >= 0); null on overflow. */
const mul = (a: number, b: number): number | null => (a !== 0 && b > Math.floor(MAX_SAFE / a) ? null : a * b);

// ---- Identifier of a parcours_task_logs row (contract `x-task-log`, review v2 B4): UUID v5, RFC 4122 -------------------------

/** Namespace of the task log identifiers (docs/contracts/parcours.openapi.json `x-task-log.namespace`). */
export const TASK_LOG_NAMESPACE = '6f1d3c2a-8b4e-5a7f-9c0d-1e2f3a4b5c6d';

/** Name-based UUID version 5 (SHA-1) of [name] in [namespace] (RFC 4122 §4.3). */
export function uuidV5(namespace: string, name: string): string {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const h = createHash('sha1').update(Buffer.concat([ns, Buffer.from(name, 'utf8')])).digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/** Deterministic id of the task log row of an enrollment for a business date: two phones agree without a server round trip. */
export const taskLogId = (enrollmentId: string, logDate: string): string => uuidV5(TASK_LOG_NAMESPACE, `${enrollmentId.toLowerCase()}/${logDate}`);

// ---- §9.2 Structure errors ----------------------------------------------------------------------------------------------

interface PhaseInfo {
  from: number;
  to: number;
}

function analyse(doc: unknown): ParcoursIssue[] {
  const errors: ParcoursIssue[] = [];
  const e = (path: string, code: ParcoursErrorCode): void => {
    errors.push({ path, code });
  };
  if (!isObj(doc)) return [{ path: '', code: 'not_object' }];
  const phases = new Map<string, PhaseInfo>();
  const phaseCodes = new Set<string>();
  const validParams = new Map<string, Raw>();
  const kpiCodes = new Set<string>();
  const codes = new Set<string>();

  const duration = isInt(doc.duration_days) && doc.duration_days >= 1 && doc.duration_days <= PARCOURS_MAX_DURATION ? doc.duration_days : null;
  if (duration === null) e('duration_days', 'duration_invalid');
  const lead = has(doc.lead_days) ? doc.lead_days : 0;
  const first = isInt(lead) && lead >= 0 && lead <= PARCOURS_MAX_LEAD ? -lead : 0;
  if (first === 0 && lead !== 0) e('lead_days', 'lead_days_invalid');
  const last = duration === null ? PARCOURS_MAX_DURATION - 1 : duration - 1;
  const list = (name: string, max: number): Raw[] | null => {
    const v = doc[name];
    if (!has(v)) return [];
    if (!Array.isArray(v) || v.length > max) {
      e(name, `${name}_invalid` as ParcoursErrorCode);
      return null;
    }
    return v;
  };

  // phases
  if (!Array.isArray(doc.phases) || doc.phases.length === 0 || doc.phases.length > 60) e('phases', 'phases_invalid');
  else {
    let prevTo = first - 1;
    let prevOk = true;
    doc.phases.forEach((p: Raw, i: number) => {
      const at = `phases[${i}]`;
      if (!isObj(p)) {
        e(at, 'phase_invalid');
        prevOk = false;
        return;
      }
      let codeOk = isStr(p.code) && SNAKE.test(p.code);
      if (!codeOk) e(`${at}.code`, 'phase_code_invalid');
      else if (phaseCodes.has(p.code)) {
        e(`${at}.code`, 'phase_duplicate');
        codeOk = false;
      } else phaseCodes.add(p.code);
      if (!(isInt(p.from_day) && isInt(p.to_day) && p.from_day >= first && p.from_day <= p.to_day && p.to_day <= PARCOURS_MAX_DURATION - 1)) {
        e(at, 'phase_bounds');
        prevOk = false;
        return;
      }
      if (prevOk && p.from_day !== prevTo + 1) e(`${at}.from_day`, 'phase_gap');
      if (codeOk) phases.set(p.code, { from: p.from_day, to: p.to_day });
      prevTo = p.to_day;
      prevOk = true;
    });
    const lp = doc.phases[doc.phases.length - 1];
    if (duration !== null && isObj(lp) && isInt(lp.to_day) && lp.to_day !== duration - 1) e('phases', 'phase_end');
  }

  // params: pre-pass (their validity is needed by tasks and budget), reported after the health steps
  const paramErrors: ParcoursIssue[] = [];
  const params: Raw[] | null = !has(doc.params) ? [] : Array.isArray(doc.params) && doc.params.length <= 50 ? doc.params : null;
  if (params) {
    const seen = new Set<string>();
    params.forEach((p: Raw, i: number) => {
      const at = `params[${i}]`;
      const pe = (path: string, code: ParcoursErrorCode): void => {
        paramErrors.push({ path, code });
      };
      if (!isObj(p)) return pe(at, 'param_invalid');
      if (!isStr(p.code) || !SNAKE.test(p.code)) return pe(`${at}.code`, 'param_code_invalid');
      if (seen.has(p.code)) return pe(`${at}.code`, 'param_duplicate');
      seen.add(p.code);
      const n0 = paramErrors.length;
      if (p.type === 'integer') {
        if (!(isInt(p.default) && isInt(p.min) && isInt(p.max) && p.min <= p.default && p.default <= p.max)) pe(at, 'param_bounds');
      } else if (p.type === 'decimal') {
        if (!(dec(p.default, 3) && dec(p.min, 3) && dec(p.max, 3) && p.min <= p.default && p.default <= p.max)) pe(at, 'param_bounds');
      } else if (p.type === 'choice') {
        const vs = p.values;
        if (!(Array.isArray(vs) && vs.length > 0 && vs.every((x) => isStr(x) && SNAKE.test(x)) && new Set(vs).size === vs.length && vs.includes(p.default))) pe(at, 'param_values');
      } else if (p.type === 'money') {
        const bc = p.by_currency;
        const ok =
          isObj(bc) &&
          Object.keys(bc).length > 0 &&
          Object.entries(bc).every(
            ([c, m]) =>
              CURRENCY.test(c) &&
              isObj(m) &&
              isInt(m.default) &&
              m.default >= 0 &&
              (m.min === undefined || (isInt(m.min) && m.min >= 0 && m.min <= m.default)) &&
              (m.max === undefined || (isInt(m.max) && m.max >= m.default)),
          );
        if (!ok) pe(at, 'param_money');
      } else pe(`${at}.type`, 'param_type_invalid');
      if (typeof p.adjustable !== 'boolean') pe(`${at}.adjustable`, 'param_adjustable_invalid');
      else if (p.adjustable && p.sanitary === true) pe(`${at}.adjustable`, 'param_sanitary_adjustable');
      if (paramErrors.length === n0) validParams.set(p.code, p);
    });
  }

  // tasks
  const tasks = list('tasks', 1000);
  if (tasks)
    tasks.forEach((t: Raw, i: number) => {
      const at = `tasks[${i}]`;
      if (!isObj(t)) return e(at, 'task_invalid');
      if (!isStr(t.code) || !SNAKE.test(t.code)) return e(`${at}.code`, 'task_code_invalid');
      if (t.code.startsWith('f_')) return e(`${at}.code`, 'task_code_reserved');
      if (codes.has(t.code)) return e(`${at}.code`, 'task_duplicate');
      codes.add(t.code);
      let phase: PhaseInfo | null = null;
      if (has(t.phase)) {
        if (!isStr(t.phase) || !phaseCodes.has(t.phase)) e(`${at}.phase`, 'task_phase_unknown');
        else phase = phases.get(t.phase) ?? null;
      }
      const hasDay = has(t.day);
      const hasParam = has(t.day_param);
      const hasEvery = has(t.every_days);
      const hasOffset = has(t.day_param_offset);
      if (Number(hasDay) + Number(hasParam) + Number(hasEvery) !== 1 || (!hasEvery && (has(t.from_day) || has(t.to_day))) || (hasOffset && !hasParam)) e(at, 'task_schedule');
      else if (hasDay) {
        if (!isInt(t.day) || t.day < first || t.day > last) e(`${at}.day`, 'task_day_invalid');
        else if (phase && (t.day < phase.from || t.day > phase.to)) e(`${at}.day`, 'task_day_outside_phase');
      } else if (hasParam) {
        // Day = value of the parameter + day_param_offset (integer, default 0): every allowed value must give a day of the
        // path (and of the phase).
        const p = validParams.get(t.day_param);
        const off = hasOffset ? t.day_param_offset : 0;
        if (!p || p.type !== 'integer' || !isInt(off) || p.min + off < first || p.max + off > last) e(`${at}.day_param`, 'task_day_param_invalid');
        else if (phase && (p.min + off < phase.from || p.max + off > phase.to)) e(`${at}.day_param`, 'task_day_outside_phase');
      } else {
        if (!isInt(t.every_days) || t.every_days < 1 || t.every_days > 365) e(`${at}.every_days`, 'task_every_invalid');
        const from = has(t.from_day) ? t.from_day : phase ? phase.from : first;
        const to = has(t.to_day) ? t.to_day : phase ? phase.to : last;
        if (!isInt(from) || !isInt(to) || from < first || from > to || to > last || (phase && (from < phase.from || to > phase.to))) e(at, 'task_range_invalid');
      }
      if (has(t.window) && !inWindow(t.window, 365)) e(`${at}.window`, 'task_window_invalid');
      if (has(t.late_limit_days) && !(isInt(t.late_limit_days) && t.late_limit_days >= 0 && t.late_limit_days <= 365)) e(`${at}.late_limit_days`, 'task_late_limit_invalid');
      if (has(t.window_adjust)) {
        const wa = t.window_adjust;
        const w = isObj(t.window) ? t.window : {};
        if (t.critical === true || t.sanitary === true) e(`${at}.window_adjust`, 'task_window_adjust_forbidden');
        else if (
          !(
            isObj(wa) &&
            isInt(wa.before_max) &&
            isInt(wa.after_max) &&
            wa.before_max >= 0 &&
            wa.after_max >= 0 &&
            wa.before_max <= 365 &&
            wa.after_max <= 365 &&
            (w.before_days ?? 0) <= wa.before_max &&
            (w.after_days ?? 0) <= wa.after_max
          )
        )
          e(`${at}.window_adjust`, 'task_window_adjust_invalid');
      }
    });

  // health_steps
  const steps = list('health_steps', 200);
  if (steps)
    steps.forEach((s: Raw, i: number) => {
      const at = `health_steps[${i}]`;
      if (!isObj(s)) return e(at, 'step_invalid');
      if (!isStr(s.code) || !SNAKE.test(s.code)) return e(`${at}.code`, 'step_code_invalid');
      if (codes.has(s.code)) return e(`${at}.code`, 'step_duplicate');
      codes.add(s.code);
      if (!isStr(s.disease) || !SNAKE.test(s.disease)) e(`${at}.disease`, 'step_disease_invalid');
      if (has(s.day_param)) {
        const sp = validParams.get(s.day_param);
        const off = has(s.day_param_offset) ? s.day_param_offset : 0;
        if (has(s.offset_days) || !sp || sp.type !== 'integer' || !isInt(off) || sp.min + off < first || sp.max + off > last) e(`${at}.day_param`, 'step_day_param_invalid');
      } else if (has(s.day_param_offset) || !isInt(s.offset_days) || s.offset_days < first || s.offset_days > last) e(`${at}.offset_days`, 'step_offset_invalid');
      if (has(s.window) && !inWindow(s.window, 365)) e(`${at}.window`, 'step_window_invalid');
    });

  if (params === null) e('params', 'params_invalid');
  else errors.push(...paramErrors);

  // kpis
  const kpis = list('kpis', 50);
  if (kpis) {
    const seen = new Set<string>();
    kpis.forEach((k: Raw, i: number) => {
      const at = `kpis[${i}]`;
      if (!isObj(k)) return e(at, 'kpi_invalid');
      if (!isStr(k.code) || !SNAKE.test(k.code)) return e(`${at}.code`, 'kpi_code_invalid');
      if (seen.has(k.code)) return e(`${at}.code`, 'kpi_duplicate');
      seen.add(k.code);
      const n0 = errors.length;
      if (!isStr(k.kpi) || !SNAKE.test(k.kpi)) e(`${at}.kpi`, 'kpi_ref_invalid');
      if (k.direction !== 'max' && k.direction !== 'min') e(`${at}.direction`, 'kpi_direction_invalid');
      const hasT = has(k.target);
      const hasC = has(k.curve);
      if (!hasT && !hasC) e(at, 'kpi_target_invalid');
      if (hasT && !isNum(k.target)) e(`${at}.target`, 'kpi_target_invalid');
      if (hasC) {
        const c = k.curve;
        const ok =
          Array.isArray(c) &&
          c.length >= 2 &&
          c.length <= 400 &&
          c.every((p: Raw, j: number) => isObj(p) && isInt(p.day) && p.day >= first && p.day <= last && isNum(p.value) && (j === 0 || p.day > c[j - 1].day));
        if (!ok) e(`${at}.curve`, 'kpi_curve_invalid');
      }
      if (has(k.tolerance_pct) && !(isNum(k.tolerance_pct) && k.tolerance_pct >= 0 && k.tolerance_pct <= 100)) e(`${at}.tolerance_pct`, 'kpi_tolerance_invalid');
      if (errors.length === n0) kpiCodes.add(k.code);
    });
  }

  // alerts
  const alerts = list('alerts', 50);
  if (alerts) {
    const seen = new Set<string>();
    alerts.forEach((a: Raw, i: number) => {
      const at = `alerts[${i}]`;
      if (!isObj(a)) return e(at, 'alert_invalid');
      if (!isStr(a.code) || !SNAKE.test(a.code)) return e(`${at}.code`, 'alert_code_invalid');
      if (seen.has(a.code)) return e(`${at}.code`, 'alert_duplicate');
      seen.add(a.code);
      if (!kpiCodes.has(a.kpi)) e(`${at}.kpi`, 'alert_kpi_unknown');
      if (!['>', '>=', '<', '<='].includes(a.op)) e(`${at}.op`, 'alert_op_invalid');
      const hc = has(a.threshold_curve);
      const tc = a.threshold_curve;
      if (hc === isNum(a.threshold) || (has(a.threshold) && !isNum(a.threshold))) e(`${at}.threshold`, 'alert_threshold_invalid');
      else if (hc && !(Array.isArray(tc) && tc.length >= 2 && tc.every((p: Raw, j: number) => isObj(p) && isInt(p.day) && isNum(p.value) && (j === 0 || p.day > tc[j - 1].day))))
        e(`${at}.threshold_curve`, 'alert_threshold_invalid');
      if (!['info', 'attention', 'critique'].includes(a.severity)) e(`${at}.severity`, 'alert_severity_invalid');
      if (has(a.phases) && !(Array.isArray(a.phases) && a.phases.length > 0 && a.phases.every((p: unknown) => phaseCodes.has(p as string)))) e(`${at}.phases`, 'alert_phase_unknown');
    });
  }

  // budget
  const lossOk = !has(doc.budget_loss_param) ? null : validParams.get(doc.budget_loss_param)?.type === 'decimal';
  if (lossOk === false) e('budget_loss_param', 'budget_loss_param_invalid');
  const lines = list('budget_lines', 100);
  if (lines) {
    const seen = new Set<string>();
    lines.forEach((l: Raw, i: number) => {
      const at = `budget_lines[${i}]`;
      if (!isObj(l)) return e(at, 'line_invalid');
      if (!isStr(l.code) || !SNAKE.test(l.code)) return e(`${at}.code`, 'line_code_invalid');
      if (seen.has(l.code)) return e(`${at}.code`, 'line_duplicate');
      seen.add(l.code);
      if (l.kind !== 'cout' && l.kind !== 'recette') e(`${at}.kind`, 'line_kind_invalid');
      if (!['sujet_initial', 'sujet_final', 'lot'].includes(l.basis)) e(`${at}.basis`, 'line_basis_invalid');
      else if (l.basis === 'sujet_final' && lossOk !== true) e(`${at}.basis`, 'line_loss_missing');
      const hq = has(l.quantity);
      const hp = has(l.quantity_param);
      const qp = hp ? validParams.get(l.quantity_param) : undefined;
      if (
        hq === hp ||
        (hq && !(dec(l.quantity, 3) && l.quantity >= 0 && l.quantity <= 1e6)) ||
        (hp && !(qp && (qp.type === 'integer' || qp.type === 'decimal') && qp.min >= 0))
      )
        e(`${at}.quantity`, 'line_quantity_invalid');
      if (validParams.get(l.price_param)?.type !== 'money') e(`${at}.price_param`, 'line_price_invalid');
    });
  }

  // milestones, anchor, start date adjustment
  const ms = list('milestones', 20);
  if (ms) {
    const seen = new Set<string>();
    ms.forEach((m: Raw, i: number) => {
      const at = `milestones[${i}]`;
      if (!isObj(m) || !isStr(m.code) || !SNAKE.test(m.code) || seen.has(m.code)) return e(at, 'milestone_invalid');
      seen.add(m.code);
      const prev = i > 0 ? ms[i - 1] : null;
      if (!isInt(m.day) || m.day < first || m.day > last || (isObj(prev) && isInt(prev.day) && m.day <= prev.day)) e(`${at}.day`, 'milestone_day_invalid');
      if (!isInt(m.max_shift_days) || m.max_shift_days < 0 || m.max_shift_days > 365) e(`${at}.max_shift_days`, 'milestone_shift_invalid');
    });
  }
  const an = doc.anchor;
  if (has(an) && !(isObj(an) && (an.type === 'debut' || (an.type === 'cible' && isInt(an.target_day) && an.target_day >= first && an.target_day <= last)))) e('anchor', 'anchor_invalid');
  const sda = doc.start_date_adjust;
  if (
    has(sda) &&
    !(isObj(sda) && isInt(sda.max_days_before) && isInt(sda.max_days_after) && sda.max_days_before >= 0 && sda.max_days_before <= 30 && sda.max_days_after >= 0 && sda.max_days_after <= 90)
  )
    e('start_date_adjust', 'start_adjust_invalid');
  return errors;
}

/** Structure errors of a path document, in control order (ENGINES.md §9.2); empty = valid. */
export function parcoursErrors(doc: unknown): ParcoursIssue[] {
  return analyse(doc);
}

const valid = (doc: unknown): doc is ParcoursDoc => analyse(doc).length === 0;

// ---- §9.3 Global + organisation overlay ------------------------------------------------------------------------------------

export type ResolveRejectReason = 'verrouillee' | 'ajout_seulement' | 'bornee' | 'desserrement' | 'inconnu';

export interface ResolveResult {
  doc: ParcoursDoc;
  stamp: string;
  rejected: { property: string; reason: ResolveRejectReason }[];
  base_incompatible: boolean;
}

/** Never merged from an overlay (i18n is merged key by key afterwards). */
const RESERVED = new Set(['kind', 'code', 'version', 'level', 'base', 'override', 'param_locks', 'i18n', 'derived_from']);

function checkValue(pol: unknown, nv: unknown, ov: unknown, hasOld: boolean): ResolveRejectReason | null {
  if (!has(pol)) return null;
  if (!isObj(pol)) return 'verrouillee';
  if (pol.policy === 'libre') return null;
  if (pol.policy === 'ajout_seulement') return 'ajout_seulement';
  if (pol.policy !== 'bornee') return 'verrouillee';
  if (Array.isArray(pol.values)) return pol.values.some((x: unknown) => canon(x) === canon(nv)) ? null : 'bornee';
  if (!isNum(nv)) return 'bornee';
  if (pol.min_delta !== undefined || pol.max_delta !== undefined) {
    if (!hasOld || !isNum(ov)) return 'bornee';
    const d = nv - ov;
    return (pol.min_delta === undefined || d >= pol.min_delta) && (pol.max_delta === undefined || d <= pol.max_delta) ? null : 'bornee';
  }
  return (pol.min === undefined || nv >= pol.min) && (pol.max === undefined || nv <= pol.max) ? null : 'bornee';
}

/** npm semantics of `^`, `~`, `=` or bare on strict MAJOR.MINOR.PATCH. */
export function parcoursRangeSatisfied(v: unknown, range: unknown): boolean {
  const m = /^([\^~=]?)(\d+)\.(\d+)\.(\d+)$/.exec(isStr(range) ? range : '');
  const n = /^(\d+)\.(\d+)\.(\d+)$/.exec(isStr(v) ? v : '');
  if (!m || !n) return false;
  const a = Number(m[2]);
  const b = Number(m[3]);
  const c = Number(m[4]);
  const x = Number(n[1]);
  const y = Number(n[2]);
  const z = Number(n[3]);
  const ge = x !== a ? x > a : y !== b ? y > b : z >= c;
  if (m[1] === '^') return a > 0 ? x === a && ge : b > 0 ? x === 0 && y === b && ge : x === 0 && y === 0 && z === c;
  if (m[1] === '~') return x === a && y === b && ge;
  return x === a && y === b && z === c;
}

/** Timing fields of a protected task or step: they only move under an explicit `bornee` policy (S6). */
const TIMING_FIELDS = ['day', 'day_param', 'day_param_offset', 'offset_days', 'from_day', 'to_day'];
const windowGuarded = (t: Raw): boolean => t.critical === true || t.sanitary === true;
const codedList = (v: unknown): Raw[] => (Array.isArray(v) ? v.filter(isObj) : []);

/**
 * Resolution of a global path and its organisation overlay (ENGINES.md §9.3): generic policies, then tightening of the
 * sanitary and critical content and of the parameters (SEC-PARC-26, 36, B1), then the organisation's locks (SEC-PARC-41).
 */
export function resolveParcours(globalDoc: ParcoursDoc, overlay: Record<string, unknown> | null | undefined): ResolveResult {
  const out: Raw = clone(globalDoc);
  const rejected: ResolveResult['rejected'] = [];
  const stampOf = (d: ParcoursDoc): string => `${d.level}:${d.code}@${d.version}`;
  if (!has(overlay)) return { doc: out, stamp: stampOf(globalDoc), rejected, base_incompatible: false };
  const o = overlay as Record<string, Raw>;
  if (!isObj(o.base) || o.base.code !== globalDoc.code || !parcoursRangeSatisfied(globalDoc.version, o.base.version_range)) {
    return { doc: out, stamp: stampOf(globalDoc), rejected, base_incompatible: true };
  }
  const ov: Record<string, Raw> = isObj(globalDoc.override) ? globalDoc.override : {};
  const pol = (k: string): unknown => (own(ov, k) ? ov[k] : undefined);
  for (const prop of Object.keys(o)) {
    if (RESERVED.has(prop)) continue;
    const nv = o[prop];
    const old = out[prop];
    const p = pol(prop);
    if (has(p) && !(isObj(p) && p.policy === 'libre')) {
      const oldList = has(old) ? old : [];
      if (isObj(p) && p.policy === 'ajout_seulement' && Array.isArray(nv) && Array.isArray(oldList) && [...nv, ...oldList].every((x) => isObj(x) && isStr(x.code))) {
        for (const el of nv) {
          const i = oldList.findIndex((x: Raw) => x.code === el.code);
          if (i < 0) {
            oldList.push(clone(el));
            continue;
          }
          for (const f of Object.keys(el)) {
            if (f === 'code') continue;
            const fp = own(ov, `${prop}.${f}`) ? ov[`${prop}.${f}`] : pol(f);
            const r = checkValue(fp, el[f], oldList[i][f], own(oldList[i], f));
            if (r) rejected.push({ property: `${prop}.${el.code}.${f}`, reason: r });
            else oldList[i][f] = clone(el[f]);
          }
        }
        out[prop] = oldList;
        continue;
      }
      const r = checkValue(p, nv, old, own(out, prop));
      if (r) rejected.push({ property: prop, reason: r });
      else out[prop] = clone(nv);
      continue;
    }
    const pointed = Object.keys(ov).some((k) => k.startsWith(`${prop}.`) && ov[k] !== null && !(isObj(ov[k]) && ov[k].policy === 'libre'));
    if (pointed && !(isObj(nv) && isObj(old))) {
      rejected.push({ property: prop, reason: 'verrouillee' });
      continue;
    }
    out[prop] = clone(nv);
  }
  if (isObj(o.i18n)) {
    out.i18n = isObj(out.i18n) ? out.i18n : {};
    for (const [lang, keys] of Object.entries(o.i18n)) out.i18n[lang] = { ...(isObj(out.i18n[lang]) ? out.i18n[lang] : {}), ...(isObj(keys) ? keys : {}) };
  }
  // Tightening only (SEC-PARC-26, 36; review v2 B1), whatever the declared policies, on EFFECTIVE values: a health step
  // is critical unless `critical: false`; a task or a biosecurity element only with `critical: true`. A protected element
  // removed by the overlay is restored.
  const restore = (x: Raw, g: Raw, f: string): void => {
    if (own(g, f)) x[f] = clone(g[f]);
    else delete x[f];
  };
  const effCritical = (name: string, x: Raw): boolean => (name === 'health_steps' ? x.critical !== false : x.critical === true);
  const findIn = (name: string, code: unknown): Raw | undefined => codedList(out[name]).find((x) => x.code === code);
  const putBack = (name: string, g: Raw): void => {
    if (!Array.isArray(out[name])) out[name] = [];
    out[name].push(clone(g));
    rejected.push({ property: `${name}.${g.code}`, reason: 'desserrement' });
  };
  for (const name of ['tasks', 'health_steps', 'biosecurity']) {
    for (const g of codedList(globalDoc[name])) {
      const isStep = name === 'health_steps';
      const guarded = isStep || effCritical(name, g) || g.sanitary === true;
      const r = findIn(name, g.code);
      if (!r) {
        if (guarded) putBack(name, g);
        continue;
      }
      if (effCritical(name, g) && !effCritical(name, r)) {
        restore(r, g, 'critical');
        rejected.push({ property: `${name}.${g.code}.critical`, reason: 'desserrement' });
      }
      if (g.sanitary === true && r.sanitary !== true) {
        r.sanitary = true;
        rejected.push({ property: `${name}.${g.code}.sanitary`, reason: 'desserrement' });
      }
      if (name !== 'biosecurity' && guarded) {
        const gw = has(g.window) ? g.window : { before_days: 0, after_days: 0 };
        const rw = isObj(r.window) ? r.window : { before_days: 0, after_days: 0 };
        if (!(rw.before_days <= gw.before_days && rw.after_days <= gw.after_days)) {
          restore(r, g, 'window');
          rejected.push({ property: `${name}.${g.code}.window`, reason: 'desserrement' });
        }
        if (isInt(g.late_limit_days) && !(isInt(r.late_limit_days) && r.late_limit_days <= g.late_limit_days)) {
          r.late_limit_days = g.late_limit_days;
          rejected.push({ property: `${name}.${g.code}.late_limit_days`, reason: 'desserrement' });
        }
        // Review S6: no loosening in time of a protected element. The disease never changes; the period never gets longer;
        // the day, the offset and the range only move under an explicit `bornee` policy of the global (already applied by
        // §1), never under `libre` or without policy.
        if (own(g, 'disease') && r.disease !== g.disease) {
          restore(r, g, 'disease');
          rejected.push({ property: `${name}.${g.code}.disease`, reason: 'desserrement' });
        }
        if (isInt(g.every_days) && !(isInt(r.every_days) && r.every_days <= g.every_days)) {
          restore(r, g, 'every_days');
          rejected.push({ property: `${name}.${g.code}.every_days`, reason: 'desserrement' });
        }
        for (const f of TIMING_FIELDS) {
          if (canon(r[f]) === canon(g[f])) continue;
          const pf = own(ov, `${name}.${f}`) ? ov[`${name}.${f}`] : pol(f);
          if (isObj(pf) && pf.policy === 'bornee') continue;
          restore(r, g, f);
          rejected.push({ property: `${name}.${g.code}.${f}`, reason: 'desserrement' });
        }
      }
    }
  }
  // Parameters: never sanitary -> not sanitary, fixed -> adjustable, type changed, bounds or choices widened; a sanitary
  // or fixed parameter removed is restored (B1). Prices (`by_currency`) are not checked here (no sanitary stake).
  for (const g of codedList(globalDoc.params)) {
    const r = findIn('params', g.code);
    if (!r) {
      if (g.sanitary === true || g.adjustable === false) putBack('params', g);
      continue;
    }
    const tighten = (f: string): void => {
      rejected.push({ property: `params.${g.code}.${f}`, reason: 'desserrement' });
    };
    if (g.sanitary === true && r.sanitary !== true) {
      r.sanitary = true;
      tighten('sanitary');
    }
    if (g.adjustable === false && r.adjustable !== false) {
      r.adjustable = false;
      tighten('adjustable');
    }
    if (r.type !== g.type) {
      for (const k of Object.keys(r)) if (k !== 'code') delete r[k];
      Object.assign(r, clone(g));
      tighten('type');
      continue;
    }
    if (isNum(g.min) && !(isNum(r.min) && r.min >= g.min)) {
      r.min = g.min;
      tighten('min');
    }
    if (isNum(g.max) && !(isNum(r.max) && r.max <= g.max)) {
      r.max = g.max;
      tighten('max');
    }
    if (Array.isArray(g.values) && !(Array.isArray(r.values) && r.values.every((v: unknown) => g.values.includes(v)))) {
      r.values = clone(g.values);
      tighten('values');
    }
    if (isNum(r.default) && isNum(r.min) && r.default < r.min) r.default = r.min;
    if (isNum(r.default) && isNum(r.max) && r.default > r.max) r.default = r.max;
    if (Array.isArray(r.values) && !r.values.includes(r.default)) r.default = g.default;
  }
  // Organisation locks for its members (SEC-PARC-41): accepted only when they tighten, each one whole or nothing.
  const locks: unknown[] = Array.isArray(o.param_locks) ? o.param_locks : [];
  const outParams = codedList(out.params);
  for (const lock of locks) {
    const code: unknown = isObj(lock) ? lock.code : undefined;
    const p = outParams.find((x) => x.code === code);
    const prop = `param_locks.${String(code)}`;
    if (!p || !isObj(lock)) {
      rejected.push({ property: prop, reason: 'inconnu' });
      continue;
    }
    const next = clone(p);
    const bounded = p.type === 'integer' || p.type === 'decimal';
    let reason: ResolveRejectReason | null = null;
    if (own(lock, 'min')) {
      if (!isNum(lock.min) || !bounded || lock.min < p.min || lock.min > p.max) reason = 'desserrement';
      else next.min = lock.min;
    }
    if (!reason && own(lock, 'max')) {
      if (!isNum(lock.max) || !bounded || lock.max > p.max || lock.max < next.min) reason = 'desserrement';
      else next.max = lock.max;
    }
    if (!reason && own(lock, 'value')) {
      const v = lock.value;
      const ok =
        p.type === 'choice' ? p.values.includes(v) : p.type === 'integer' ? isInt(v) && v >= next.min && v <= next.max : p.type === 'decimal' && dec(v, 3) && v >= next.min && v <= next.max;
      if (!ok) reason = 'desserrement';
      else {
        next.default = v;
        next.adjustable = false;
      }
    }
    if (!reason && own(lock, 'adjustable')) {
      if (lock.adjustable !== false) reason = 'desserrement';
      else next.adjustable = false;
    }
    if (reason) {
      rejected.push({ property: prop, reason });
      continue;
    }
    if (bounded && next.default < next.min) next.default = next.min;
    if (bounded && next.default > next.max) next.default = next.max;
    next.locked_by_org = true;
    Object.assign(p, next);
  }
  return { doc: out, stamp: `${stampOf(globalDoc)}+org:${String(o.code)}@${String(o.version)}`, rejected, base_incompatible: false };
}

// ---- §9.4 Farm adjustments (replayed journal) ------------------------------------------------------------------------------

export interface PersonalTask {
  code: string;
  label: string;
  day?: number;
  every_days?: number;
  from_day?: number;
  to_day?: number;
  window: ParcoursWindow;
  category: string;
}

export type AdjustRejectReason =
  | 'inconnu'
  | 'verrouille_structure'
  | 'non_ajustable'
  | 'type'
  | 'devise'
  | 'hors_bornes'
  | 'fige'
  | 'antidate'
  | 'date_future'
  | 'jalon'
  | 'doublon'
  | 'limite'
  | 'revert_invalide'
  | 'type_inconnu'
  | 'id_invalide';

/** A window change of a task: from the business day `date` (day number, see `parcoursDay`), occurrences still open use `window` (B3). */
export interface WindowEvent {
  date: number;
  window: ParcoursWindow;
  /** Rank of the entry in the journal: tie-break with the start date moves on the same day (P-14). */
  seq: number;
}

/**
 * A move of the start date (D-17 P-14): from the business date `date` (effective instant max(at, received_at)), the
 * occurrences still open follow `day0`; closed ones keep their due date and window (`start_frozen`).
 */
export interface StartEvent {
  date: string;
  day0: string;
  seq: number;
}

/**
 * A milestone entered or cleared (review J1): from the business date `date` (effective instant), the occurrences still
 * open follow its real date `value` (null = cleared).
 */
export interface MilestoneEvent {
  date: string;
  code: string;
  value: string | null;
  seq: number;
}

export interface FarmAdjustments {
  ok: true;
  values: Record<string, ParamValue>;
  start_date: string;
  /** Start date chosen at the opening (before any move). */
  start_origin: string;
  /** Moves of the start date in journal order (P-14), read by `generateTasks`. */
  start_events: StartEvent[];
  /** Milestones entered or cleared, in journal order (J1), read by `generateTasks`. */
  milestone_events: MilestoneEvent[];
  /** Latest window of each adjusted task (display). */
  windows: Record<string, ParcoursWindow>;
  /** Window changes in journal order, read by `generateTasks`. */
  window_events: Record<string, WindowEvent[]>;
  milestones: Record<string, string>;
  personal_tasks: PersonalTask[];
  reminders_off: string[];
  accepted: string[];
  rejected: { id: string; reason: AdjustRejectReason }[];
  adjusted: { params: string[]; tasks: string[]; start_date: boolean };
}

export interface AdjustContext {
  currency: string;
  /** Date chosen when the batch was opened. */
  start_date: string;
  start_day?: number | null;
  /** `firstRealisationAt(entries)`: the start date is frozen from then on (D-17 P-12). */
  first_realisation_at?: string | null;
  /** Fixed UTC offset of the country at that date, in minutes (Africa/Douala: 60); default 0. */
  utc_offset_minutes?: number | null;
  /** Tracking policy limit (default 20). */
  max_personal_tasks?: number | null;
  /** Server reception instant of the entry judged now (A6); an entry's own `received_at` wins. Absent offline. */
  received_at?: string | null;
  /** An entry whose `at` is more than this many business days before its reception is refused `antidate` (default 7). */
  max_backdate_days?: number | null;
}

function paramValueIssue(p: ParcoursParam, v: Raw, currency: string): AdjustRejectReason | null {
  if (p.type === 'integer') return !isInt(v) ? 'type' : v >= p.min! && v <= p.max! ? null : 'hors_bornes';
  if (p.type === 'decimal') return !dec(v, 3) ? 'type' : v >= p.min! && v <= p.max! ? null : 'hors_bornes';
  if (p.type === 'choice') return !isStr(v) ? 'type' : p.values!.includes(v) ? null : 'hors_bornes';
  if (!isObj(v) || !isInt(v.amount_minor) || !isStr(v.currency)) return 'type';
  const m = p.by_currency![currency];
  if (v.currency !== currency || !m) return 'devise';
  return v.amount_minor >= (m.min ?? 0) && (m.max === undefined || v.amount_minor <= m.max) ? null : 'hors_bornes';
}

function defaultValue(p: ParcoursParam, currency: string): ParamValue {
  if (p.type !== 'money') return p.default as number | string;
  const m = p.by_currency![currency];
  return m ? { amount_minor: m.default, currency } : null;
}

/**
 * Business day (day number) of a UTC instant `...Z` for a fixed country offset in minutes (ENGINES.md §9.4; the phone has
 * no IANA database, Q-PAR-SPEC-04: the caller gives the offset of the country at that date). Null if unreadable.
 */
export function businessDate(at: unknown, offsetMinutes: number = 0): number | null {
  const k = instantKey(at);
  if (k === null || !isInt(offsetMinutes)) return null;
  const minutes = Number(k.slice(11, 13)) * 60 + Number(k.slice(14, 16)) + offsetMinutes;
  return parcoursDay(k.slice(0, 10))! + Math.floor(minutes / 1440);
}

/**
 * First realisation of a batch (P-12, review v2 point 7): smallest normalised `at` of the `fait` entries whose id, instant
 * and realisation date are readable (all the batch's lines, orphans included); null otherwise. Computable offline.
 */
export function firstRealisationAt(entries: unknown): string | null {
  let best: string | null = null;
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!isObj(e) || e.state !== 'fait' || !isStr(e.id) || e.id.length === 0 || parcoursDay(e.done_date) === null) continue;
    // min(at, received_at): received_at is set by the server (not forgeable), so a realisation dated in the future by the
    // client does not delay the freezing of the start date.
    const at = instantKey(e.at);
    if (at === null) continue;
    const rc = instantKey(e.received_at);
    const k = rc !== null && rc < at ? rc : at;
    if (best === null || k < best) best = k;
  }
  return best;
}

/** Inverse of an accepted journal entry (applied by a `revert`, ENGINES.md §9.4). Internal types start with `_`. */
type Inverse = Record<string, Raw>;

/** Replays a farm's adjustment journal on a valid document (ENGINES.md §9.4). Each entry is accepted or refused. */
export function applyFarmAdjustments(doc: unknown, ctx: AdjustContext, journal: unknown): FarmAdjustments | Failure<'invalid_parcours' | 'invalid_currency' | 'invalid_date'> {
  if (!valid(doc)) return { ok: false, error: 'invalid_parcours' };
  const c: Raw = ctx;
  if (!isObj(c) || !isStr(c.currency) || !CURRENCY.test(c.currency)) return { ok: false, error: 'invalid_currency' };
  const origin = parcoursDay(c.start_date);
  if (origin === null) return { ok: false, error: 'invalid_date' };
  const currency: string = c.currency;
  const maxPerso = isInt(c.max_personal_tasks) ? c.max_personal_tasks : 20;
  const offset = isInt(c.utc_offset_minutes) ? c.utc_offset_minutes : 0;
  const startDay = isInt(c.start_day) ? c.start_day : 0;
  const firstDone = instantKey(c.first_realisation_at);
  const docParams = doc.params ?? [];
  const docTasks = doc.tasks ?? [];
  const docSteps = doc.health_steps ?? [];
  const params = new Map(docParams.map((p) => [p.code, p]));
  const tasks = new Map(docTasks.map((t) => [t.code, t]));
  const steps = new Set(docSteps.map((s) => s.code));
  const last = doc.duration_days - 1;
  const defaults: Record<string, ParamValue> = {};
  for (const p of docParams) defaults[p.code] = defaultValue(p, currency);
  const values: Record<string, ParamValue> = clone(defaults);
  let start = origin;
  const events = new Map<string, WindowEvent[]>();
  const milestones: Record<string, string> = {};
  const personal: PersonalTask[] = [];
  const off = new Set<string>();
  const startEvents: StartEvent[] = [];
  const milestoneEvents: MilestoneEvent[] = [];
  const accepted: string[] = [];
  const rejected: FarmAdjustments['rejected'] = [];
  const inverses = new Map<string, Inverse>();
  const reverted = new Set<string>();
  const windowOf = (code: string, base: ParcoursWindow | null | undefined): ParcoursWindow | null | undefined => {
    const ev = events.get(code);
    return ev ? ev[ev.length - 1].window : base;
  };

  const maxBack = isInt(c.max_backdate_days) ? c.max_backdate_days : 7;
  /**
   * A6: effective instant of an entry = max(at, received_at) (its own reception, else ctx.received_at for the entry judged
   * at reception; absent offline). An `at` more than max_backdate_days (business days) before the reception: `back`.
   */
  const effective = (x: Raw): { eff: string; back: boolean } | null => {
    const at = instantKey(x.at);
    if (at === null) return null;
    const rc = instantKey(has(x.received_at) ? x.received_at : c.received_at);
    if (rc === null) return { eff: at, back: false };
    return { eff: rc > at ? rc : at, back: businessDate(rc, offset)! - businessDate(at, offset)! > maxBack };
  };

  /** Applies an entry (from the journal, or the inverse of a reverted one): the refusal, or the inverse of this entry. */
  const apply = (x: Raw, seq: number): AdjustRejectReason | Inverse => {
    switch (x.type) {
      case 'param': {
        const p = params.get(x.code);
        if (!p) return 'inconnu';
        if (p.adjustable !== true) return p.locked_by_org ? 'verrouille_structure' : 'non_ajustable';
        const r = paramValueIssue(p, x.value, currency);
        if (r) return r;
        const before = values[p.code];
        values[p.code] = clone(x.value);
        return { type: 'param', code: p.code, value: before };
      }
      case 'start_date': {
        const sda = doc.start_date_adjust;
        if (!isObj(sda)) return 'non_ajustable';
        const d = parcoursDay(x.date);
        const ef = effective(x);
        if (d === null || ef === null) return 'type';
        if (ef.back) return 'antidate';
        // D-17 P-14: frozen by the first realisation only; the move is a dated event that applies only to the occurrences
        // still open at its effective date (§9.6 rule 3).
        if (firstDone !== null && ef.eff >= firstDone) return 'fige';
        if (d - origin < -sda.max_days_before || d - origin > sda.max_days_after) return 'hors_bornes';
        for (const m of doc.milestones ?? []) {
          const md = parcoursDay(milestones[m.code]);
          if (md !== null && Math.abs(md - (d - startDay + m.day)) > m.max_shift_days) return 'jalon';
        }
        const before = start;
        start = d;
        startEvents.push({ date: parcoursDate(businessDate(ef.eff, offset)!), day0: parcoursDate(d - startDay), seq });
        return { type: 'start_date', date: parcoursDate(before) };
      }
      case 'task_window': {
        const t = tasks.get(x.task);
        const pt = personal.find((y) => y.code === x.task);
        if (!t && !pt) return steps.has(x.task) ? 'non_ajustable' : 'inconnu';
        if (t && (windowGuarded(t) || !isObj(t.window_adjust))) return 'non_ajustable';
        const ef = effective(x);
        if (!isInt(x.before_days) || !isInt(x.after_days) || ef === null) return 'type';
        if (ef.back) return 'antidate';
        const atD = businessDate(ef.eff, offset)!;
        const maxB = t ? t.window_adjust!.before_max : 30;
        const maxA = t ? t.window_adjust!.after_max : 30;
        if (x.before_days < 0 || x.after_days < 0 || x.before_days > maxB || x.after_days > maxA) return 'hors_bornes';
        const before = windowOf(x.task, t ? t.window : pt!.window) ?? { before_days: 0, after_days: 0 };
        const list = events.get(x.task) ?? [];
        list.push({ date: atD, window: { before_days: x.before_days, after_days: x.after_days }, seq });
        events.set(x.task, list);
        return { type: 'task_window', task: x.task, before_days: before.before_days, after_days: before.after_days };
      }
      case 'task_add': {
        if (doc.allow_personal_tasks === false) return 'non_ajustable';
        const t = x.task;
        if (!isObj(t) || !isStr(t.code) || !PERSO.test(t.code) || !isStr(t.label) || t.label.length < 1 || t.label.length > 280) return 'type';
        if (personal.some((y) => y.code === t.code)) return 'doublon';
        if (personal.length >= maxPerso) return 'limite';
        const hd = isInt(t.day);
        const he = isInt(t.every_days);
        if (hd === he || (t.day !== undefined && !hd) || (t.every_days !== undefined && !he)) return 'type';
        let from = 0;
        let to = last;
        if (hd && (t.day < 0 || t.day > last)) return 'hors_bornes';
        if (he) {
          from = t.from_day ?? 0;
          to = t.to_day ?? last;
          if (!isInt(from) || !isInt(to)) return 'type';
          if (t.every_days < 1 || t.every_days > 365 || from < 0 || from > to || to > last) return 'hors_bornes';
        }
        if (t.window !== undefined && !(isObj(t.window) && isInt(t.window.before_days) && isInt(t.window.after_days))) return 'type';
        if (t.window !== undefined && !inWindow(t.window, 30)) return 'hors_bornes';
        const schedule = hd ? { day: t.day as number } : { every_days: t.every_days as number, from_day: from, to_day: to };
        personal.push({
          code: t.code,
          label: t.label,
          ...schedule,
          window: t.window !== undefined ? clone(t.window as ParcoursWindow) : { before_days: 0, after_days: 0 },
          category: isStr(t.category) && SNAKE.test(t.category) ? t.category : 'autre',
        });
        return { type: 'task_remove', code: t.code };
      }
      case 'task_remove': {
        const k = personal.findIndex((y) => y.code === x.code);
        if (k < 0) return tasks.has(x.code) || steps.has(x.code) ? 'non_ajustable' : 'inconnu';
        const [removed] = personal.splice(k, 1);
        const ev = events.get(x.code);
        events.delete(x.code);
        const wasOff = off.delete(x.code);
        return { type: '_restore_personal', task: removed, events: ev, off: wasOff, index: k };
      }
      case '_restore_personal': {
        const task = x.task as PersonalTask;
        if (personal.some((y) => y.code === task.code)) return 'doublon';
        if (personal.length >= maxPerso) return 'limite'; // A5
        personal.splice(Math.min(x.index, personal.length), 0, task);
        if (x.events) events.set(task.code, x.events);
        if (x.off) off.add(task.code);
        return { type: 'task_remove', code: task.code };
      }
      case 'reminder_off':
      case 'reminder_on': {
        const t = tasks.get(x.task);
        const pt = personal.some((y) => y.code === x.task);
        if (!t && !pt) return steps.has(x.task) ? 'non_ajustable' : 'inconnu';
        if (x.type === 'reminder_off' && t && (t.critical === true || t.reminder?.enabled !== true || t.reminder.farm_can_disable === false)) return 'non_ajustable';
        const was = off.has(x.task);
        if (x.type === 'reminder_off') off.add(x.task);
        else off.delete(x.task);
        return { type: was ? 'reminder_off' : 'reminder_on', task: x.task };
      }
      case 'milestone':
      case '_milestone_clear': {
        // Review J1: a milestone is a dated event (effective instant max(at, received_at), backdating checked) applied only
        // to the occurrences still open at its effective date; its date cannot be in the future.
        const m = (doc.milestones ?? []).find((y) => y.code === x.code);
        if (!m) return 'inconnu';
        const ef = effective(x);
        if (ef === null) return 'type';
        if (ef.back) return 'antidate';
        const effD = businessDate(ef.eff, offset)!;
        const before = milestones[m.code];
        if (x.type === '_milestone_clear') delete milestones[m.code];
        else {
          const d = parcoursDay(x.date);
          if (d === null) return 'type';
          if (d > effD) return 'date_future';
          if (Math.abs(d - (start - startDay + m.day)) > m.max_shift_days) return 'hors_bornes';
          milestones[m.code] = x.date;
        }
        milestoneEvents.push({ date: parcoursDate(effD), code: m.code, value: x.type === '_milestone_clear' ? null : x.date, seq });
        return before === undefined ? { type: '_milestone_clear', code: m.code } : { type: 'milestone', code: m.code, date: before };
      }
      default:
        return 'type_inconnu';
    }
  };

  const entries: Raw[] = Array.isArray(journal) ? journal : [];
  entries.forEach((x, i) => {
    const id = isObj(x) && isStr(x.id) ? x.id : `#${i}`;
    let r: AdjustRejectReason | Inverse;
    if (!isObj(x)) r = 'type_inconnu';
    else if (!isStr(x.id) || x.id.length === 0) r = 'id_invalide';
    else if (x.type === 'revert') {
      // The inverse of its target, at ITS position with ITS instant and the same refusals (B2: a frozen start date is not
      // reopened by a revert). If refused, the target stays applied.
      const inv = isStr(x.target) && !reverted.has(x.target) ? inverses.get(x.target) : undefined;
      r = inv ? apply({ ...inv, at: x.at, received_at: x.received_at }, i) : 'revert_invalide';
      if (typeof r !== 'string') reverted.add(x.target);
    } else if (isStr(x.type) && x.type.startsWith('_')) r = 'type_inconnu';
    else {
      r = apply(x, i);
      if (typeof r !== 'string') inverses.set(x.id, r);
    }
    if (typeof r === 'string') rejected.push({ id, reason: r });
    else accepted.push(id);
  });

  const windows: Record<string, ParcoursWindow> = {};
  const windowEvents: Record<string, WindowEvent[]> = {};
  for (const [code, ev] of events) {
    windows[code] = clone(ev[ev.length - 1].window);
    windowEvents[code] = ev;
  }
  const baseWindow = (code: string): ParcoursWindow => tasks.get(code)?.window ?? personal.find((y) => y.code === code)?.window ?? { before_days: 0, after_days: 0 };
  // A1: written order = order of the path's tasks, then of the personal tasks (never the key order of an object).
  const isAdjusted = (code: string): boolean => (events.has(code) && canon(windows[code]) !== canon(baseWindow(code))) || off.has(code);
  const adjustedTasks = [...docTasks.map((t) => t.code), ...personal.map((t) => t.code)].filter(isAdjusted);
  return {
    ok: true,
    values,
    start_date: parcoursDate(start),
    start_origin: parcoursDate(origin),
    start_events: startEvents,
    milestone_events: milestoneEvents,
    windows,
    window_events: windowEvents,
    milestones,
    personal_tasks: personal,
    reminders_off: [...off],
    accepted,
    rejected,
    adjusted: {
      params: docParams.map((p) => p.code).filter((code) => canon(values[code]) !== canon(defaults[code])),
      tasks: adjustedTasks,
      start_date: start !== origin,
    },
  };
}

// ---- §9.5 Phase of the day -------------------------------------------------------------------------------------------------

export interface Enrollment {
  start_date: string;
  start_day?: number | null;
  closed_on?: string | null;
}

interface Bound {
  doc: ParcoursDoc;
  s: number;
  sd: number;
  day0: number;
}

function bind(doc: unknown, enr: unknown): Bound | Failure<'invalid_parcours' | 'invalid_date' | 'invalid_start_day'> {
  if (!valid(doc)) return { ok: false, error: 'invalid_parcours' };
  const e: Raw = enr;
  const s = parcoursDay(isObj(e) ? e.start_date : undefined);
  if (s === null) return { ok: false, error: 'invalid_date' };
  const sd = has(e.start_day) ? e.start_day : 0;
  if (!isInt(sd) || sd < -(doc.lead_days ?? 0) || sd > doc.duration_days - 1) return { ok: false, error: 'invalid_start_day' };
  return { doc, s, sd, day0: s - sd };
}

/** Phase of a day of the path: phases tile `[-lead_days, duration_days - 1]` in a valid document. */
const phaseAt = (doc: ParcoursDoc, d: number): ParcoursPhase => doc.phases.find((p) => p.from_day <= d && d <= p.to_day)!;

export interface PhaseOnResult {
  ok: true;
  day: number;
  day0_date: string;
  status: 'avant' | 'en_cours' | 'termine';
  phase: string | null;
  phase_index: number | null;
  day_in_phase: number | null;
  days_left_in_phase: number | null;
}

/** Day and phase of a batch on [date] (ENGINES.md §9.5). Milestones never move the phase of the day. */
export function phaseOn(doc: unknown, enrollment: unknown, date: unknown): PhaseOnResult | Failure<'invalid_parcours' | 'invalid_date' | 'invalid_start_day'> {
  const b = bind(doc, enrollment);
  if ('ok' in b) return b;
  const t = parcoursDay(date);
  if (t === null) return { ok: false, error: 'invalid_date' };
  const day = t - b.day0;
  const status = t < b.s ? 'avant' : day >= b.doc.duration_days ? 'termine' : 'en_cours';
  const p = status === 'en_cours' ? phaseAt(b.doc, day) : null;
  return {
    ok: true,
    day,
    day0_date: parcoursDate(b.day0),
    status,
    phase: p ? p.code : null,
    phase_index: p ? b.doc.phases.indexOf(p) : null,
    day_in_phase: p ? day - p.from_day : null,
    days_left_in_phase: p ? p.to_day - day : null,
  };
}

// ---- §9.6 Generated tasks and execution statuses ---------------------------------------------------------------------------

export type OccurrenceKind = 'tache' | 'soin' | 'perso';
export type OccurrenceReminder = 'aucun' | 'app' | 'externe' | 'protocole';

export interface Occurrence {
  key: string;
  code: string;
  n: number;
  kind: OccurrenceKind;
  day: number;
  due_date: string;
  window_start: string;
  window_end: string;
  phase: string | null;
  critical: boolean;
  category: string | undefined;
  reminder: OccurrenceReminder;
  ajuste: boolean;
  status: ParcoursStatus;
  reason?: string;
  done_date?: string;
  ecart_jours?: number;
  trop_tard?: boolean;
  reportee?: boolean;
  /** Closed before a move of the start date: keeps its due date and window (D-17 P-14). */
  start_frozen?: boolean;
  /** A realisation of this occurrence was withdrawn (`retire`, entered by mistake): it no longer counts. */
  realisation_retiree?: boolean;
  /** `non_realisee` only: still catchable (farm label « En retard ») or not (« Pas faite »), D-17 P-13. */
  rattrapable?: boolean;
}

export type EntryIgnoreReason =
  | 'cle_invalide'
  | 'id_invalide'
  | 'horodatage_invalide'
  | 'date_invalide'
  | 'date_future'
  | 'antidate'
  | 'avant_demarrage'
  | 'motif_requis'
  | 'critique'
  | 'statut_inactif'
  | 'report_hors_bornes'
  | 'etat_invalide';

export interface GenerateResult {
  ok: true;
  day0_date: string;
  occurrences: Occurrence[];
  ignored_entries: { index: number; reason: EntryIgnoreReason }[];
  orphans: string[];
}

/** What generation reads of an adjusted state (output of `applyFarmAdjustments`). */
export type GenerationAdjustments = Pick<FarmAdjustments, 'values' | 'personal_tasks' | 'reminders_off' | 'adjusted'> & {
  window_events?: Record<string, WindowEvent[]>;
  milestones?: Record<string, string>;
  start_origin?: string;
  start_events?: StartEvent[];
  milestone_events?: MilestoneEvent[];
};

export interface GenerateContext {
  today: string;
  /** Optional statuses enabled by the tracking policy (`reportee`). */
  optional_statuses?: string[] | null;
  /** The followed version is suspended: health steps not yet open become `sans_objet`. */
  suspended?: boolean;
  /** Fixed UTC offset of the country at that date, in minutes (default 0): business date of an entry's `at`. */
  utc_offset_minutes?: number | null;
  /** A realisation may be dated at most this many days before the business date of its entry (default 7). */
  max_backdate_days?: number | null;
  /** Diseases of the `mandatory` protocols of the resolved stack that apply to the subject: their steps are critical (P-12). */
  mandatory_diseases?: string[] | null;
}

interface RawOcc {
  /** Generation rank: explicit tie-break on equal due dates (no reliance on a stable sort). */
  g: number;
  key: string;
  code: string;
  n: number;
  kind: OccurrenceKind;
  day: number;
  due: number;
  ws: number;
  we: number;
  w: ParcoursWindow;
  phase: string | null;
  late_limit: number | null;
  critical: boolean;
  category: string | undefined;
  reminder: OccurrenceReminder;
  ajuste: boolean;
  start_frozen: boolean;
}

/**
 * Day of a `day_param` task or step: adjusted value (defensive: an integer within [min, max] of the parameter, else its
 * default) + `day_param_offset` (default 0).
 */
function paramDay(doc: ParcoursDoc, values: unknown, code: string, offset: unknown): number {
  const p = doc.params!.find((x) => x.code === code)!;
  const v = isObj(values) ? values[code] : undefined;
  return (isInt(v) && v >= p.min! && v <= p.max! ? v : (p.default as number)) + (isInt(offset) ? offset : 0);
}

/** A readable window (0..365 days on each side). */
const okWindow = (w: unknown): w is ParcoursWindow => inWindow(w, 365);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter(isStr) : []);

/**
 * Defensive reading of an adjusted state (review (a), SEC-PARC-28: the local base may have been modified): every
 * unreadable part becomes its neutral value, never an exception.
 */
function readAdjustments(
  adj: unknown,
): Required<Omit<GenerationAdjustments, 'start_origin' | 'start_events' | 'milestone_events'>> & { start_origin: unknown; start_events: Raw[]; milestone_events: Raw[] } {
  const a0: Raw = isObj(adj) ? adj : {};
  const ad: Raw = isObj(a0.adjusted) ? a0.adjusted : {};
  return {
    start_origin: a0.start_origin,
    start_events: Array.isArray(a0.start_events) ? a0.start_events : [],
    milestone_events: Array.isArray(a0.milestone_events) ? a0.milestone_events : [],
    values: isObj(a0.values) ? a0.values : {},
    window_events: isObj(a0.window_events) ? a0.window_events : {},
    milestones: isObj(a0.milestones) ? a0.milestones : {},
    personal_tasks: Array.isArray(a0.personal_tasks) ? a0.personal_tasks : [],
    reminders_off: strings(a0.reminders_off),
    adjusted: { params: strings(ad.params), tasks: strings(ad.tasks), start_date: ad.start_date === true },
  };
}

/** Dated occurrences of a batch and their execution status (ENGINES.md §9.6, P-10). Idempotent. */
export function generateTasks(
  doc: unknown,
  enrollment: unknown,
  adj: GenerationAdjustments | null | undefined,
  entries: unknown,
  ctx: GenerateContext,
): GenerateResult | Failure<'invalid_parcours' | 'invalid_date' | 'invalid_start_day' | 'too_many_occurrences'> {
  const b = bind(doc, enrollment);
  if ('ok' in b) return b;
  const d0 = b.doc;
  const c: Raw = ctx;
  const today = parcoursDay(isObj(c) ? c.today : undefined);
  if (today === null) return { ok: false, error: 'invalid_date' };
  const closedRaw = (enrollment as Raw).closed_on;
  const closed = has(closedRaw) ? parcoursDay(closedRaw) : null;
  if (has(closedRaw) && closed === null) return { ok: false, error: 'invalid_date' };
  const a = readAdjustments(adj);
  const optional: unknown[] = Array.isArray(c.optional_statuses) ? c.optional_statuses : [];
  const offset = isInt(c.utc_offset_minutes) ? c.utc_offset_minutes : 0;
  const maxBack = isInt(c.max_backdate_days) ? c.max_backdate_days : 7;
  const mandatory = new Set(Array.isArray(c.mandatory_diseases) ? c.mandatory_diseases.filter(isStr) : []);
  const events: Record<string, unknown> = a.window_events;
  const last = d0.duration_days - 1;
  const lastDate = b.day0 + last;
  const lead = d0.lead_days ?? 0;
  const off = new Set(a.reminders_off);

  // Milestones: only through dated events (milestone_events, review J1); a milestone table without events (forged or old
  // adjusted state) is ignored. The shift uses the day 0 and the milestones known to the occurrence.
  const milestoneEvents = a.milestone_events.flatMap((e) => {
    if (!isObj(e) || !isStr(e.code)) return [];
    const date = parcoursDay(e.date);
    const value = e.value === null ? null : parcoursDay(e.value);
    return date === null || (e.value !== null && value === null) ? [] : [{ date, code: e.code, value, seq: isInt(e.seq) ? e.seq : 0 }];
  });
  /** Milestone shift of day d for a day 0 (planned date = day0 + milestone day) and the milestones applied so far. */
  const shift = (d: number, day0: number, known: Map<string, number>): number => {
    let k = 0;
    for (const m of d0.milestones ?? []) {
      const real = known.get(m.code);
      if (m.day <= d && real !== undefined) k = real - (day0 + m.day);
    }
    return k;
  };
  // D-17 P-14: moves of the start date, read defensively; without a readable origin they are ignored.
  const startEvents = a.start_events.flatMap((e) => {
    const date = isObj(e) ? parcoursDay(e.date) : null;
    const day0 = isObj(e) ? parcoursDay(e.day0) : null;
    return date === null || day0 === null ? [] : [{ date, seq: isInt(e.seq) ? e.seq : 0, day0 }];
  });
  const origin = parcoursDay(a.start_origin);
  const originDay0 = startEvents.length && origin !== null ? origin - (isInt((enrollment as Raw).start_day) ? (enrollment as Raw).start_day : 0) : null;
  /**
   * Days `[day, n]` of the series from, from + every... up to to, `n` = rank in the WHOLE series (stable key), kept to
   * [start_day, last day]. Defensive (review S2): a series that is not readable (adjusted state forged by a caller:
   * every_days outside 1..365, bounds not integers) gives no day, never an endless loop.
   */
  const series = (from: unknown, to: unknown, every: unknown): [number, number][] => {
    if (!isInt(from) || !isInt(to) || !isInt(every) || every < 1 || every > 365) return [];
    const r: [number, number][] = [];
    const k0 = from >= b.sd ? 0 : Math.ceil((b.sd - from) / every);
    const hi = Math.min(to, last);
    for (let k = k0; from + k * every <= hi; k++) r.push([from + k * every, k]);
    return r;
  };

  const occ: RawOcc[] = [];
  const push = (
    code: string,
    kind: OccurrenceKind,
    days: [number, number][],
    win: ParcoursWindow | null | undefined,
    extra: Pick<RawOcc, 'late_limit' | 'critical' | 'category' | 'reminder' | 'ajuste'>,
  ): boolean => {
    // B3, D-17 P-14 and J1: the window changes of this source, the moves of the start date and the milestones, in order
    // (effective date, then rank in the journal, then start date, milestone, window); each applies only if the occurrence
    // is not closed at its date; at the first closed one nothing applies any more (no requalification).
    const list: unknown[] = Array.isArray(events[code]) ? (events[code] as unknown[]) : [];
    const evs: { date: number; seq: number; kind: 0 | 1 | 2; window?: ParcoursWindow; day0?: number; code?: string; value?: number | null }[] = [];
    for (const ev of list) if (isObj(ev) && isInt(ev.date) && okWindow(ev.window)) evs.push({ date: ev.date, seq: isInt(ev.seq) ? ev.seq : 0, kind: 2, window: ev.window });
    if (originDay0 !== null) for (const ev of startEvents) evs.push({ date: ev.date, seq: ev.seq, kind: 0, day0: ev.day0 });
    for (const ev of milestoneEvents) evs.push({ date: ev.date, seq: ev.seq, kind: 1, code: ev.code, value: ev.value });
    const order = evs.map((ev, i) => ({ ev, i })).sort((x, y) => x.ev.date - y.ev.date || x.ev.seq - y.ev.seq || x.ev.kind - y.ev.kind || x.i - y.i);
    for (const [d, n] of days) {
      if (d < b.sd || d > last) continue;
      let day0 = originDay0 ?? b.day0;
      let w = okWindow(win) ? win : { before_days: 0, after_days: 0 };
      let frozen = false;
      const known = new Map<string, number>();
      for (let i = 0; i < order.length; i++) {
        const ev = order[i].ev;
        if (day0 + d + shift(d, day0, known) + w.after_days < ev.date) {
          frozen = order.slice(i).some((x) => x.ev.kind === 0 && x.ev.day0 !== day0);
          break;
        }
        if (ev.kind === 2) w = ev.window!;
        else if (ev.kind === 0) day0 = ev.day0!;
        else if (ev.value === null) known.delete(ev.code!);
        else known.set(ev.code!, ev.value!);
      }
      const due = day0 + d + shift(d, day0, known);
      occ.push({ g: occ.length, key: `${code}#${n}`, code, n, kind, day: d, due, ws: due - w.before_days, we: due + w.after_days, w, phase: phaseAt(d0, d).code, start_frozen: frozen, ...extra });
    }
    return occ.length <= PARCOURS_MAX_OCCURRENCES;
  };
  const reminderOf = (t: ParcoursTask, critical: boolean): OccurrenceReminder => {
    if (off.has(t.code) && !critical) return 'aucun';
    if (t.reminder?.enabled === true) return t.reminder.channel_class === 'externe' ? 'externe' : 'app';
    return critical ? 'app' : 'aucun';
  };

  for (const t of d0.tasks ?? []) {
    const ph = has(t.phase) ? d0.phases.find((p) => p.code === t.phase)! : null;
    let days: [number, number][];
    if (isInt(t.day)) days = [[t.day, 0]];
    else if (has(t.day_param)) {
      days = [[paramDay(d0, a.values, t.day_param!, t.day_param_offset), 0]];
    } else days = series(t.from_day ?? (ph ? ph.from_day : -lead), t.to_day ?? (ph ? ph.to_day : last), t.every_days);
    const critical = t.critical === true;
    const ok = push(t.code, 'tache', days, t.window, {
      late_limit: isInt(t.late_limit_days) ? t.late_limit_days : null,
      critical,
      category: t.category,
      reminder: reminderOf(t, critical),
      ajuste: a.adjusted.tasks.includes(t.code) || off.has(t.code) || (has(t.day_param) && a.adjusted.params.includes(t.day_param!)),
    });
    if (!ok) return { ok: false, error: 'too_many_occurrences' };
  }
  for (const s of d0.health_steps ?? []) {
    const day = has(s.day_param) ? paramDay(d0, a.values, s.day_param!, s.day_param_offset) : (s.offset_days as number);
    const ok = push(s.code, 'soin', [[day, 0]], s.window, {
      late_limit: isInt(s.late_limit_days) ? s.late_limit_days : null,
      critical: s.critical !== false || mandatory.has(s.disease),
      category: 'sante',
      reminder: 'protocole',
      ajuste: false,
    });
    if (!ok) return { ok: false, error: 'too_many_occurrences' };
  }
  for (const t of a.personal_tasks as Raw[]) {
    if (!isObj(t) || !isStr(t.code) || !PERSO.test(t.code)) continue; // forged personal task: ignored
    const days: [number, number][] = isInt(t.day) ? [[t.day, 0]] : series(t.from_day, t.to_day, t.every_days);
    const ok = push(t.code, 'perso', days, t.window, { late_limit: null, critical: false, category: t.category, reminder: off.has(t.code) ? 'aucun' : 'app', ajuste: true });
    if (!ok) return { ok: false, error: 'too_many_occurrences' };
  }
  // B5: explicit tie-break (due date, then generation rank), never a sort assumed stable.
  occ.sort((x, y) => x.due - y.due || x.g - y.g);

  const byKey = new Map(occ.map((o) => [o.key, o]));
  const ignored: GenerateResult['ignored_entries'] = [];
  const orphans: string[] = [];
  const latest = new Map<string, { at: string; en: Raw }>();
  const valids = new Map<string, { at: string; en: Raw }[]>();
  /** Latest valid `retire` instant of each key. */
  const retired = new Map<string, string>();
  const check = (en: Raw, o: RawOcc): EntryIgnoreReason | null => {
    if (en.state === 'fait') {
      const d = parcoursDay(en.done_date);
      if (d === null) return 'date_invalide';
      // Point 11: at most max_backdate_days before the business date of the entry, never after it.
      const da = businessDate(en.at, offset)!;
      if (d > today || d > da) return 'date_future';
      if (da - d > maxBack) return 'antidate';
      return d < b.s ? 'avant_demarrage' : null;
    }
    if (en.state !== 'annule' && en.state !== 'reporte' && en.state !== 'retire') return 'etat_invalide';
    if (!(PARCOURS_REASONS as readonly unknown[]).includes(en.reason)) return 'motif_requis';
    // Withdrawal of a realisation entered by mistake (counter-review v2 point 6): allowed on a critical task, it is NOT a
    // cancellation: the occurrence is not done again and its status is computed again.
    if (en.state === 'retire') return null;
    if (en.state === 'annule') return o.critical ? 'critique' : null;
    if (!optional.includes('reportee')) return 'statut_inactif';
    const nd = parcoursDay(en.new_date);
    if (nd === null) return 'date_invalide';
    // Point 10: postponed within [business date of the entry, last day of the path].
    if (nd < businessDate(en.at, offset)! || nd > lastDate) return 'report_hors_bornes';
    return o.critical && (nd < o.ws || nd > o.we) ? 'critique' : null;
  };
  (Array.isArray(entries) ? entries : []).forEach((en: Raw, i: number) => {
    if (!isObj(en) || !isStr(en.key)) return ignored.push({ index: i, reason: 'cle_invalide' });
    if (!isStr(en.id) || en.id.length === 0) return ignored.push({ index: i, reason: 'id_invalide' });
    const at = instantKey(en.at);
    if (at === null) return ignored.push({ index: i, reason: 'horodatage_invalide' });
    const o = byKey.get(en.key);
    if (!o) {
      if (!orphans.includes(en.key)) orphans.push(en.key);
      return;
    }
    const reason = check(en, o);
    if (reason) return ignored.push({ index: i, reason });
    if (en.state === 'retire') {
      const r0 = retired.get(en.key);
      if (r0 === undefined || at > r0) retired.set(en.key, at);
      return;
    }
    const list = valids.get(en.key) ?? [];
    list.push({ at, en });
    valids.set(en.key, list);
  });
  // B4: only a VALID entry counts; on equal instants the greatest id (code unit order) wins, whatever the row order.
  // Point 6: a `fait` entry earlier than the latest `retire` of its key no longer counts.
  const voided = new Set<string>();
  for (const [key, list] of valids) {
    const rt = retired.get(key);
    let best: { at: string; en: Raw } | null = null;
    for (const v of list) {
      if (rt !== undefined && v.en.state === 'fait' && v.at < rt) {
        voided.add(key);
        continue;
      }
      if (!best || v.at > best.at || (v.at === best.at && v.en.id > best.en.id)) best = v;
    }
    if (best) latest.set(key, best);
  }

  const out = occ.map((o): Occurrence => {
    const r: Occurrence = {
      key: o.key,
      code: o.code,
      n: o.n,
      kind: o.kind,
      day: o.day,
      due_date: parcoursDate(o.due),
      window_start: parcoursDate(o.ws),
      window_end: parcoursDate(o.we),
      phase: o.phase,
      critical: o.critical,
      category: o.category,
      reminder: o.reminder,
      ajuste: o.ajuste,
      status: 'a_venir',
    };
    if (o.start_frozen) r.start_frozen = true;
    const en = latest.get(o.key)?.en;
    if (voided.has(o.key)) r.realisation_retiree = true;
    if (en?.state === 'fait') {
      // Status frozen at realisation when the window snapshot is readable (SEC-PARC-39).
      const snap = en.window_snapshot;
      const sws = isObj(snap) ? parcoursDay(snap.start) : null;
      const swe = isObj(snap) ? parcoursDay(snap.end) : null;
      const ws = sws !== null && swe !== null ? sws : o.ws;
      const we = sws !== null && swe !== null ? swe : o.we;
      const d = parcoursDay(en.done_date)!;
      r.done_date = en.done_date;
      r.ecart_jours = d < ws ? d - ws : d > we ? d - we : 0;
      r.status = r.ecart_jours === 0 ? 'realisee_dans_les_delais' : 'realisee_hors_delais';
      if (o.late_limit !== null && r.ecart_jours > o.late_limit) {
        r.status = 'non_realisee';
        r.trop_tard = true;
      }
      return r;
    }
    if (en?.state === 'annule') {
      r.status = 'annulee';
      r.reason = en.reason;
      return r;
    }
    let ws = o.ws;
    let we = o.we;
    if (en) {
      const nd = parcoursDay(en.new_date)!;
      ws = nd - o.w.before_days;
      we = nd + o.w.after_days;
      r.reportee = true;
      r.due_date = en.new_date;
      r.window_start = parcoursDate(ws);
      r.window_end = parcoursDate(we);
      r.reason = en.reason;
    }
    if (closed !== null && we >= closed) {
      r.status = 'sans_objet';
      r.reason = 'lot_cloture';
      return r;
    }
    if (c.suspended === true && o.kind === 'soin' && ws > today) {
      r.status = 'sans_objet';
      r.reason = 'version_suspendue';
      return r;
    }
    r.status = today < ws ? (r.reportee ? 'reportee' : 'a_venir') : today <= we ? 'en_cours' : 'non_realisee';
    // D-17 P-13: a missed occurrence stays catchable while today <= window end + late_limit_days (no limit: until the
    // last day of the path).
    if (r.status === 'non_realisee') r.rattrapable = o.late_limit !== null ? today - we <= o.late_limit : today <= lastDate;
    return r;
  });
  return { ok: true, day0_date: parcoursDate(b.day0), occurrences: out, ignored_entries: ignored, orphans };
}

// ---- §9.6 bis Version switch: key mapping (review v2 point 16) ----------------------------------------------------------------

export interface RemapResult {
  ok: true;
  entries: unknown[];
  orphans: string[];
  orphan_entries: unknown[];
}

/**
 * Realisations entered BEFORE the switch (`at < switched_at`) carry keys of the old version: each is attached to the
 * occurrence of the new version with the SAME code and SAME day of the path (new `key`, `previous_key` kept), otherwise it
 * becomes an orphan (kept, never deleted, never attached elsewhere). Later entries are kept as they are (ENGINES.md §9.6 bis).
 *
 * Output: `entries` = the entries to replay on the new version (attached ones with their new key, later and unreadable
 * ones unchanged); an orphaned entry is NOT in `entries`: its old key is listed once in `orphans` and the entry itself,
 * untouched, in `orphan_entries`. The caller keeps the orphaned rows in `parcours_task_logs` (append only, never deleted):
 * they stay readable in the history and are never counted on the new version.
 */
export function remapEntries(
  oldDoc: unknown,
  newDoc: unknown,
  enrollment: unknown,
  adjOld: GenerationAdjustments | null | undefined,
  adjNew: GenerationAdjustments | null | undefined,
  entries: unknown,
  switchedAt: string,
): RemapResult | Failure<'invalid_parcours' | 'invalid_date' | 'invalid_start_day' | 'too_many_occurrences'> {
  const sw = instantKey(switchedAt);
  if (sw === null) return { ok: false, error: 'invalid_date' };
  const ctx = { today: '9999-12-31' };
  const go = generateTasks(oldDoc, enrollment, adjOld, [], ctx);
  if (!go.ok) return go;
  const gn = generateTasks(newDoc, enrollment, adjNew, [], ctx);
  if (!gn.ok) return gn;
  const oldDay = new Map(go.occurrences.map((o) => [o.key, `${o.code}@${o.day}`]));
  const newKey = new Map(gn.occurrences.map((o) => [`${o.code}@${o.day}`, o.key]));
  const out: unknown[] = [];
  const orphans: string[] = [];
  const orphanEntries: unknown[] = [];
  for (const e of Array.isArray(entries) ? entries : []) {
    const at = isObj(e) ? instantKey(e.at) : null;
    if (at === null || at >= sw) {
      out.push(e);
      continue;
    }
    const k = newKey.get(oldDay.get(e.key) as string);
    if (k === undefined) {
      if (!orphans.includes(e.key)) orphans.push(e.key);
      orphanEntries.push(e);
      continue;
    }
    out.push(k === e.key ? e : { ...e, key: k, previous_key: e.key });
  }
  // Orphaned entries are NOT in `entries` (they count for no occurrence); they are given back apart, untouched, in
  // `orphan_entries` (never deleted).
  return { ok: true, entries: out, orphans, orphan_entries: orphanEntries };
}

// ---- §9.7 Health protocol for the reminder engine (§2) ----------------------------------------------------------------------

export interface ParcoursProtocolStep {
  code: string;
  disease: string;
  offset_days: number;
  route?: unknown;
  withdrawal_meat_days?: unknown;
  withdrawal_eggs_days?: unknown;
  withdrawal_milk_days?: unknown;
}

export interface HealthProtocolResult {
  ok: true;
  protocol: {
    kind: 'vaccination_protocol';
    code: string;
    species: unknown;
    production_type?: unknown;
    reference: 'start_date';
    mandatory: false;
    steps: ParcoursProtocolStep[];
  };
  ignored: { step: string; reason: 'maladie_inconnue' | 'close' }[];
}

const STEP_COPIED = ['route', 'withdrawal_meat_days', 'withdrawal_eggs_days', 'withdrawal_milk_days'] as const;

/** Health steps as a protocol of the reminder engine, subject `{ start_date: day0 }` (ENGINES.md §9.7). */
export function healthProtocol(
  doc: unknown,
  diseases: string[] | null | undefined,
  closedSteps?: string[] | null,
  values?: Record<string, unknown> | null,
): HealthProtocolResult | Failure<'invalid_parcours'> {
  if (!valid(doc)) return { ok: false, error: 'invalid_parcours' };
  const known = Array.isArray(diseases) ? new Set(diseases) : null;
  const steps: ParcoursProtocolStep[] = [];
  const ignored: HealthProtocolResult['ignored'] = [];
  for (const s of doc.health_steps ?? []) {
    if (known && !known.has(s.disease)) {
      ignored.push({ step: s.code, reason: 'maladie_inconnue' });
      continue;
    }
    // D-17 P-14: a step whose occurrence was closed before a move of the start date (start_frozen) is not computed again
    // by the reminder engine with the new reference date.
    if (Array.isArray(closedSteps) && closedSteps.includes(s.code)) {
      ignored.push({ step: s.code, reason: 'close' });
      continue;
    }
    // A step following a parameter: day = adjusted value (integer within [min, max], else default) + day_param_offset.
    const day = has(s.day_param) ? paramDay(doc, values, s.day_param!, s.day_param_offset) : (s.offset_days as number);
    const st: ParcoursProtocolStep = { code: s.code, disease: s.disease, offset_days: day };
    for (const k of STEP_COPIED) if (s[k] !== undefined) st[k] = s[k];
    steps.push(st);
  }
  const protocol: HealthProtocolResult['protocol'] = {
    kind: 'vaccination_protocol',
    code: `parcours.${doc.code}`,
    species: isObj(doc.subject) ? doc.subject.species : undefined,
    reference: 'start_date',
    mandatory: false,
    steps,
  };
  if (doc.production_type !== undefined) protocol.production_type = doc.production_type;
  return { ok: true, protocol, ignored };
}

// ---- §9.8 Task reminders --------------------------------------------------------------------------------------------------

/** What the engines read of a `task_tracking_policy` object (docs/contracts/schemas/pack-objet-suivi-taches.schema.json). */
export interface TrackingPolicy {
  grave_delay_days: number;
  reminders: {
    before_open_days: number;
    at_close: boolean;
    after_close_days: number;
    escalation?: { after_close_days: number; critical_only?: boolean } | null;
  };
  limits: { max_relances_per_task: number };
}

export type ReminderMoment = 'ouverture' | 'fermeture' | 'retard' | 'escalade';

export interface TaskReminder {
  key: string;
  moment: ReminderMoment;
  send_date: string;
  channel_class: 'app' | 'externe';
  critical: boolean;
}

const REMINDED: ParcoursStatus[] = ['a_venir', 'en_cours', 'reportee', 'non_realisee'];

/** Reminder dates within [today, today + 7], never after `closedOn` (ENGINES.md §9.8). Quotas, quiet hours and consents: the scheduler. */
export function taskReminders(
  occurrences: Occurrence[],
  policy: TrackingPolicy,
  today: string,
  closedOn?: string | null,
): { ok: true; reminders: TaskReminder[] } | Failure<'invalid_date'> {
  const t = parcoursDay(today);
  if (t === null) return { ok: false, error: 'invalid_date' };
  // Point 4: closed batch (business date; absent or null = open) -> nothing sent after the closing date.
  const closed = has(closedOn) ? parcoursDay(closedOn) : null;
  if (has(closedOn) && closed === null) return { ok: false, error: 'invalid_date' };
  const until = Math.min(t + PARCOURS_REMINDER_HORIZON_DAYS, closed ?? Number.MAX_SAFE_INTEGER);
  // Review (b): a missing or invalid key of the policy -> that moment is skipped (never NaN nor an implicit 0);
  // max_relances_per_task missing -> no late reminder nor escalation.
  const pol: Raw = isObj(policy) ? policy : {};
  const r: Raw = isObj(pol.reminders) ? pol.reminders : {};
  const days = (v: unknown): v is number => isInt(v) && v >= 0 && v <= 30;
  const limit = isObj(pol.limits) ? pol.limits.max_relances_per_task : undefined;
  const maxRel = isInt(limit) && limit >= 0 ? limit : 0;
  const esc: Raw = isObj(r.escalation) && days(r.escalation.after_close_days) ? r.escalation : null;
  const out: (TaskReminder & { i: number })[] = [];
  occurrences.forEach((o, i) => {
    // Point 3: a task done too late has nothing left to remind.
    if ((o.reminder !== 'app' && o.reminder !== 'externe') || !REMINDED.includes(o.status) || o.trop_tard === true) return;
    const ws = parcoursDay(o.window_start)!;
    const we = parcoursDay(o.window_end)!;
    const cand: [ReminderMoment, number, 'app' | 'externe'][] = [];
    if (days(r.before_open_days)) cand.push(['ouverture', ws - r.before_open_days, o.reminder]);
    if (r.at_close === true && we > ws) cand.push(['fermeture', we, o.reminder]);
    let rel = 0;
    if (days(r.after_close_days) && r.after_close_days > 0 && rel < maxRel) {
      cand.push(['retard', we + r.after_close_days, o.reminder]);
      rel++;
    }
    // Point 5: never an escalation for a personal task.
    if (esc && o.kind !== 'perso' && (o.critical || esc.critical_only !== true) && rel < maxRel) cand.push(['escalade', we + esc.after_close_days, 'externe']);
    const seen = new Set<number>();
    for (const [moment, d, cls] of cand) {
      // Closed batch: nothing after closed_on, and neither a late reminder nor an escalation on that very day (point 5).
      if (d < t || d > until || seen.has(d) || (d === closed && (moment === 'retard' || moment === 'escalade'))) continue;
      seen.add(d);
      out.push({ key: o.key, moment, send_date: parcoursDate(d), channel_class: cls, critical: o.critical, i });
    }
  });
  // Same date: occurrence rank (one reminder per key and date, so no further tie).
  out.sort((x, y) => (x.send_date < y.send_date ? -1 : x.send_date > y.send_date ? 1 : x.i - y.i));
  return { ok: true, reminders: out.map(({ key, moment, send_date, channel_class, critical }) => ({ key, moment, send_date, channel_class, critical })) };
}

// ---- §9.9 Execution report ------------------------------------------------------------------------------------------------

export interface ExecutionMetrics {
  total: number;
  by_status: Record<ParcoursStatus, number>;
  on_time_bp: number | null;
  late_mean_tenths: number | null;
  critical_missed: number;
  /** Null when the policy gives no valid `grave_delay_days` (review (b)). */
  grave: number | null;
  adjusted: number;
}

export interface ExecutionReport extends ExecutionMetrics {
  ok: true;
  by_phase: Record<string, ExecutionMetrics>;
  by_category: Record<string, ExecutionMetrics>;
}

function metrics(list: Occurrence[], grave: number | null): ExecutionMetrics {
  const by = Object.fromEntries(PARCOURS_STATUSES.map((s) => [s, 0])) as Record<ParcoursStatus, number>;
  let lateSum = 0;
  let lateN = 0;
  let crit = 0;
  let g = 0;
  let adj = 0;
  for (const o of list) {
    by[o.status]++;
    const gap = o.ecart_jours!;
    if (o.status === 'realisee_hors_delais' && gap > 0) {
      lateSum += gap;
      lateN++;
      if (grave !== null && gap >= grave) g++;
    }
    if (o.status === 'non_realisee') {
      g++;
      if (o.critical) crit++;
    }
    if (o.ajuste) adj++;
  }
  const den = by.realisee_dans_les_delais + by.realisee_hors_delais + by.non_realisee;
  return {
    total: list.length,
    by_status: by,
    on_time_bp: den ? roundDiv(10000 * by.realisee_dans_les_delais, den) : null,
    late_mean_tenths: lateN ? roundDiv(10 * lateSum, lateN) : null,
    critical_missed: crit,
    grave: grave === null ? null : g,
    adjusted: adj,
  };
}

/** Execution report of a batch, by phase and by category (null phase or category: `_`) (ENGINES.md §9.9). */
export function executionReport(occurrences: Occurrence[], policy: Pick<TrackingPolicy, 'grave_delay_days'>): ExecutionReport {
  // Review (b): grave_delay_days missing or invalid -> serious delays are not counted (`grave: null`).
  const g0: unknown = isObj(policy) ? policy.grave_delay_days : undefined;
  const grave = isInt(g0) && g0 >= 1 ? g0 : null;
  const group = (f: (o: Occurrence) => string | null | undefined): Record<string, ExecutionMetrics> => {
    const m = new Map<string, Occurrence[]>();
    for (const o of occurrences) {
      const k = f(o) ?? '_';
      const l = m.get(k);
      if (l) l.push(o);
      else m.set(k, [o]);
    }
    return Object.fromEntries([...m.keys()].sort((a, b) => (a < b ? -1 : 1)).map((k) => [k, metrics(m.get(k)!, grave)]));
  };
  return { ok: true, ...metrics(occurrences, grave), by_phase: group((o) => o.phase), by_category: group((o) => o.category) };
}

// ---- §9.10 Budget in minor units --------------------------------------------------------------------------------------------

export interface BudgetLineResult {
  code: string;
  kind: 'cout' | 'recette';
  quantity_milli: number;
  base_count: number;
  amount_minor: number | null;
}

export interface BudgetResult {
  ok: true;
  currency: string;
  count: number;
  final_count: number;
  lines: BudgetLineResult[];
  missing: string[];
  cost_minor: number | null;
  revenue_minor: number | null;
  margin_minor: number | null;
  margin_per_subject_minor: number | null;
}

export type BudgetFailure = Failure<'invalid_parcours' | 'invalid_count' | 'invalid_loss'> | { ok: false; error: 'invalid_quantity' | 'overflow'; line: string };

/** Budget of a batch, integers only (ENGINES.md §9.10). [values]: adjusted values (`applyFarmAdjustments`). */
export function budget(doc: unknown, values: Record<string, unknown> | null | undefined, count: number, currency: string): BudgetResult | BudgetFailure {
  if (!valid(doc)) return { ok: false, error: 'invalid_parcours' };
  if (!isInt(count) || count < 1 || count > 10000000) return { ok: false, error: 'invalid_count' };
  const vals: Record<string, Raw> = values ?? {};
  let final = count;
  if (has(doc.budget_loss_param)) {
    const v = vals[doc.budget_loss_param!];
    if (!dec(v, 2) || v < 0 || v > 100) return { ok: false, error: 'invalid_loss' };
    final = count - roundDiv(count * Math.round(v * 100), 10000);
  }
  const lines: BudgetLineResult[] = [];
  const missing: string[] = [];
  let cost = 0;
  let revenue = 0;
  for (const l of doc.budget_lines ?? []) {
    const q = has(l.quantity) ? l.quantity : vals[l.quantity_param!]; // A2: null means absent
    if (!dec(q, 3) || q < 0) return { ok: false, error: 'invalid_quantity', line: l.code };
    const qm = Math.round(q * 1000);
    const base = l.basis === 'sujet_initial' ? count : l.basis === 'sujet_final' ? final : 1;
    const price = vals[l.price_param];
    if (!isObj(price) || price.currency !== currency || !isInt(price.amount_minor)) {
      lines.push({ code: l.code, kind: l.kind, quantity_milli: qm, base_count: base, amount_minor: null });
      missing.push(l.code);
      continue;
    }
    const a1 = mul(qm, base);
    const a2 = a1 === null ? null : mul(a1, price.amount_minor);
    if (a2 === null) return { ok: false, error: 'overflow', line: l.code };
    const amount = roundDiv(a2, 1000);
    // amount <= MAX_SAFE / 1000 and at most 100 lines (parcoursErrors): the sums stay exact integers.
    if (l.kind === 'cout') cost += amount;
    else revenue += amount;
    lines.push({ code: l.code, kind: l.kind, quantity_milli: qm, base_count: base, amount_minor: amount });
  }
  const done = missing.length === 0;
  const margin = done ? revenue - cost : null;
  return {
    ok: true,
    currency,
    count,
    final_count: final,
    lines,
    missing,
    cost_minor: done ? cost : null,
    revenue_minor: done ? revenue : null,
    margin_minor: margin,
    margin_per_subject_minor: margin === null ? null : roundDivSigned(margin, count),
  };
}

// ---- §9.11 Targets, gaps, evolution, alerts ----------------------------------------------------------------------------------

/** Target of an indicator on [day]: curve interpolated linearly (clamped at its ends), else `target`. */
export function targetOn(k: { curve?: CurvePoint[] | null; target?: number | null }, day: number): number | null {
  const c = k.curve;
  if (Array.isArray(c) && c.length >= 2) {
    if (day <= c[0].day) return c[0].value;
    if (day >= c[c.length - 1].day) return c[c.length - 1].value;
    for (let i = 0; i < c.length - 1; i++) {
      if (day === c[i].day) return c[i].value;
      if (day < c[i + 1].day) return c[i].value + ((c[i + 1].value - c[i].value) * (day - c[i].day)) / (c[i + 1].day - c[i].day);
    }
  }
  return isNum(k.target) ? k.target : null;
}

export interface Comparison {
  status: 'atteint' | 'proche' | 'ecart' | 'inconnu';
  delta: number | null;
}

export function compare(direction: 'max' | 'min', tol: number | null | undefined, target: number | null | undefined, actual: number | null | undefined): Comparison {
  if (!isNum(target) || !isNum(actual)) return { status: 'inconnu', delta: null };
  const m = (Math.abs(target) * (tol ?? 0)) / 100;
  const delta = actual - target;
  if (direction === 'max') return { status: actual <= target ? 'atteint' : actual <= target + m ? 'proche' : 'ecart', delta };
  return { status: actual >= target ? 'atteint' : actual >= target - m ? 'proche' : 'ecart', delta };
}

export interface Evolution {
  status: 'amelioration' | 'stable' | 'degradation' | 'inconnu';
  delta: number | null;
}

export function evolution(direction: 'max' | 'min', tol: number | null | undefined, before: number | null | undefined, now: number | null | undefined): Evolution {
  if (!isNum(before) || !isNum(now)) return { status: 'inconnu', delta: null };
  const m = (Math.abs(before) * (tol ?? 0)) / 100;
  const delta = now - before;
  const lower = now < before - m;
  const higher = now > before + m;
  const better = direction === 'max' ? lower : higher;
  const worse = direction === 'max' ? higher : lower;
  return { status: better ? 'amelioration' : worse ? 'degradation' : 'stable', delta };
}

export interface KpiGap extends Comparison {
  code: string;
  kpi: string;
  target: number | null;
  actual: number | null;
  provisional: boolean;
}

/** One gap per indicator of the path on [day]; `provisional` while the batch is open. */
export function kpiGaps(doc: unknown, day: number, actuals: Record<string, unknown> | null | undefined, closed: boolean | null | undefined): { ok: true; gaps: KpiGap[] } | Failure<'invalid_parcours'> {
  if (!valid(doc)) return { ok: false, error: 'invalid_parcours' };
  return {
    ok: true,
    gaps: (doc.kpis ?? []).map((k) => {
      const target = targetOn(k, day);
      const v = actuals?.[k.code];
      const actual = isNum(v) ? v : null;
      return { code: k.code, kpi: k.kpi, target, actual, ...compare(k.direction, k.tolerance_pct, target, actual), provisional: k.provisional === true && closed !== true };
    }),
  };
}

export interface RaisedAlert {
  code: string;
  kpi: string;
  value: number;
  threshold: number;
  severity: ParcoursAlert['severity'];
  propose?: unknown;
  blocks?: unknown;
}

const OPS: Record<ParcoursAlert['op'], (a: number, b: number) => boolean> = {
  '>': (a, b) => a > b,
  '>=': (a, b) => a >= b,
  '<': (a, b) => a < b,
  '<=': (a, b) => a <= b,
};

/** Alerts raised on [day] in [phase] (null outside the path) by the indicator [values] (strict comparison of `op`). */
export function alertsOn(doc: unknown, phase: string | null, values: Record<string, unknown> | null | undefined, day: number): { ok: true; alerts: RaisedAlert[] } | Failure<'invalid_parcours'> {
  if (!valid(doc)) return { ok: false, error: 'invalid_parcours' };
  const alerts: RaisedAlert[] = [];
  for (const a of doc.alerts ?? []) {
    if (has(a.phases) && (phase === null || !a.phases!.includes(phase))) continue;
    const value = values?.[a.kpi];
    if (!isNum(value)) continue;
    // A valid alert has exactly one of threshold and threshold_curve (parcoursErrors).
    const threshold = (has(a.threshold_curve) ? targetOn({ curve: a.threshold_curve }, day) : a.threshold) as number;
    if (!OPS[a.op](value, threshold)) continue;
    const raised: RaisedAlert = { code: a.code, kpi: a.kpi, value, threshold, severity: a.severity };
    if (a.propose) raised.propose = a.propose;
    if (a.blocks) raised.blocks = a.blocks;
    alerts.push(raised);
  }
  return { ok: true, alerts };
}

// ---- §9.12 Degree-days ---------------------------------------------------------------------------------------------------------

/**
 * First date D > start where the daily temperatures (tenths of a degree) from start + 1 to D reach [requiredDd]; a day
 * without a reading, or with a reading outside ]0, 50[, counts [referenceC] (`estimated_days`). At most 3 650 days.
 */
export function degreeDaysEnd(
  start: string,
  requiredDd: number,
  temps: Record<string, unknown> | null | undefined,
  referenceC: number,
): { ok: true; end_date: string; days: number; estimated_days: number } | Failure<'invalid_date' | 'invalid_required' | 'invalid_reference' | 'too_long'> {
  const s = parcoursDay(start);
  if (s === null) return { ok: false, error: 'invalid_date' };
  if (!dec(requiredDd, 1) || requiredDd <= 0) return { ok: false, error: 'invalid_required' };
  if (!dec(referenceC, 1) || referenceC <= 0) return { ok: false, error: 'invalid_reference' };
  const need = Math.round(requiredDd * 10);
  const ref = Math.round(referenceC * 10);
  const readings: Record<string, unknown> = isObj(temps) ? temps : {};
  let sum = 0;
  let estimated = 0;
  for (let d = s + 1; d <= s + PARCOURS_MAX_DURATION; d++) {
    const v = readings[parcoursDate(d)];
    if (dec(v, 1) && v > 0 && v < 50) sum += Math.round(v * 10);
    else {
      estimated++;
      sum += ref;
    }
    if (sum >= need) return { ok: true, end_date: parcoursDate(d), days: d - s, estimated_days: estimated };
  }
  return { ok: false, error: 'too_long' };
}

// ---- §9.13 Countdown start and withdrawal period ------------------------------------------------------------------------------

/** Path anchored on a target date (e.g. a sale for a feast): day 0 = target - `anchor.target_day`. */
export function startFromTarget(doc: unknown, target: string): { ok: true; start_date: string; start_day: 0 } | Failure<'invalid_parcours' | 'not_anchored' | 'invalid_date'> {
  if (!valid(doc)) return { ok: false, error: 'invalid_parcours' };
  const an = doc.anchor;
  if (!isObj(an) || an.type !== 'cible') return { ok: false, error: 'not_anchored' };
  const t = parcoursDay(target);
  if (t === null) return { ok: false, error: 'invalid_date' };
  return { ok: true, start_date: parcoursDate(t - an.target_day!), start_day: 0 };
}

/** End of the withdrawal period = act + max(product notice, path floor); neither: null. Sales stay blocked until then (RG-VEN-02). */
export function withdrawalUntil(act: string, productDays: number | null | undefined, floorDays: number | null | undefined): { ok: true; until: string | null } | Failure<'invalid_date' | 'invalid_days'> {
  const d = parcoursDay(act);
  if (d === null) return { ok: false, error: 'invalid_date' };
  const ok = (v: unknown): boolean => !has(v) || (isInt(v) && v >= 0 && v <= PARCOURS_MAX_DURATION);
  if (!ok(productDays) || !ok(floorDays)) return { ok: false, error: 'invalid_days' };
  const ds = [productDays, floorDays].filter(isInt);
  return { ok: true, until: ds.length ? parcoursDate(d + Math.max(...ds)) : null };
}

// ---- §9.4 bis Preview of a move of the start date (D-17 P-14) -------------------------------------------------------------------

export type StartPreview =
  | { ok: true; accepted: false; reason: AdjustRejectReason; closing: [] }
  | { ok: true; accepted: true; closing: { key: string; due_date_before: string; due_date_after: string; critical: boolean }[] };

/**
 * BEFORE validation: the occurrences still open at the effective date that the move would close (`non_realisee`; moving
 * the date forward can close several windows at once), or the refusal the journal would give.
 */
export function previewStartDate(
  doc: unknown,
  ctx: AdjustContext,
  journal: unknown,
  candidate: unknown,
): StartPreview | Failure<'invalid_parcours' | 'invalid_currency' | 'invalid_date' | 'invalid_start_day' | 'too_many_occurrences'> {
  const j: unknown[] = Array.isArray(journal) ? journal : [];
  const a1 = applyFarmAdjustments(doc, ctx, j);
  if (!a1.ok) return a1;
  // Candidate: { date, at, received_at? } (a move) or { revert: <id of a start_date entry>, at, received_at? } (reverting a
  // move, which can close windows too).
  const cand: Raw = isObj(candidate) ? candidate : {};
  const entry: Raw = isStr(cand.revert)
    ? { id: '__apercu', type: 'revert', target: cand.revert, at: cand.at, received_at: cand.received_at }
    : { ...cand, id: '__apercu', type: 'start_date' };
  const a2 = applyFarmAdjustments(doc, ctx, [...j, entry]) as FarmAdjustments;
  const refused = a2.rejected.find((r) => r.id === '__apercu');
  if (refused) return { ok: true, accepted: false, reason: refused.reason, closing: [] };
  const c: Raw = ctx;
  const off = isInt(c.utc_offset_minutes) ? c.utc_offset_minutes : 0;
  const k1 = instantKey(entry.at)!;
  const k2 = instantKey(has(entry.received_at) ? entry.received_at : c.received_at);
  const today = parcoursDate(businessDate(k2 !== null && k2 > k1 ? k2 : k1, off)!);
  const sd = isInt(c.start_day) ? c.start_day : 0;
  const g1 = generateTasks(doc, { start_date: a1.start_date, start_day: sd }, a1, [], { today });
  if (!g1.ok) return g1;
  const g2 = generateTasks(doc, { start_date: a2.start_date, start_day: sd }, a2, [], { today }) as GenerateResult;
  const before = new Map(g1.occurrences.map((o) => [o.key, o]));
  const closing = g2.occurrences
    .filter((o) => o.status === 'non_realisee' && before.has(o.key) && before.get(o.key)!.status !== 'non_realisee')
    .map((o) => ({ key: o.key, due_date_before: before.get(o.key)!.due_date, due_date_after: o.due_date, critical: o.critical }));
  return { ok: true, accepted: true, closing };
}

// ---- §9.4 ter Canonical order of the adjustment journal (Q-PARC-MS01-02) ----------------------------------------------------

/**
 * Order in which the server, the phone and the engine replay a journal: `at` normalised to the millisecond, then `id` in
 * code unit order; entries with an unreadable `at` last, in their original order. Explicit tie-break on the original
 * rank (never a sort assumed stable). The rank in this order is the `seq` of the events.
 */
export function canonicalJournal<T>(entries: T[] | unknown): T[] {
  const list = (Array.isArray(entries) ? (entries as T[]) : []).map((e, i) => {
    const r: Raw = e;
    return { e, i, at: isObj(r) ? instantKey(r.at) : null, id: isObj(r) && isStr(r.id) ? r.id : '' };
  });
  list.sort((x, y) => {
    if (x.at === null || y.at === null) return x.at === y.at ? x.i - y.i : x.at === null ? 1 : -1;
    if (x.at !== y.at) return x.at < y.at ? -1 : 1;
    if (x.id !== y.id) return x.id < y.id ? -1 : 1;
    return x.i - y.i;
  });
  return list.map((x) => x.e);
}
