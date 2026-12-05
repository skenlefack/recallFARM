import { isDeepStrictEqual } from 'util';
import { collectCalls, EXPR_MAX_SOURCE_LENGTH, isKnownFunction, parse } from '../params/expr';
import { ExprError } from '../params/expr/errors';
import { objectKey, objectsOfKind, resolvePacks } from '../params/engine/resolution';
import { READ_ONLY_ACTIONS } from '../params/engine/entitlements';
import { PackDoc, Resolved } from '../params/engine/types';
import { workflowErrors, WorkflowErrorCode } from '../params/engine/workflows';
import { isPackVersion } from '../params/engine/semver';
import { countryPhoneOf, phoneBlockErrors } from '../params/phone';
import { isTimeZone } from '../common/dates';

export interface ValidationIssue {
  path: string;
  message: string;
}

export const KNOWN_KINDS = [
  'species_profile', 'production_type', 'form', 'kpi', 'vaccination_protocol', 'task_template', 'alert_rule', 'checklist', 'projection_model',
  'workflow', 'message_template', 'plan', 'plan_price', 'payment_method', 'export_mapping', 'sensor_profile', 'disease', 'unit', 'currency',
  'stock_item', 'reminder_plan', 'ussd_menu', 'i18n', 'trial', 'entitlement_policy',
];
const POLICIES = ['libre', 'bornee', 'ajout_seulement', 'verrouillee'];
const FIELD_TYPES = ['text', 'integer', 'decimal', 'date', 'datetime', 'select', 'multiselect', 'boolean', 'photo', 'geo', 'rfid', 'qr', 'subject_ref', 'money', 'signature', 'computed'];

/**
 * Properties that carry an expression in a pack (checked by checkExpr below): object conditions and values (`when`,
 * `warn`, `expr`), workflow guards (`guard`), form conditions (`visible_if`, `required_if`). Exported for the farm
 * settings route (ADR-015, Q-PAR-WF-06 point 3): a farm never sets one of them, at any depth.
 */
export const EXPRESSION_PROPERTIES: readonly string[] = ['when', 'warn', 'expr', 'guard', 'visible_if', 'required_if'];

function checkExpr(expr: unknown, path: string, out: ValidationIssue[]): void {
  if (typeof expr !== 'string') {
    out.push({ path, message: 'expression attendue (chaîne)' });
    return;
  }
  // Same limit as parse() (UTF-16 code units, Q-PAR-WF-03), reported in plain words before any analysis.
  if (expr.length > EXPR_MAX_SOURCE_LENGTH) {
    out.push({ path, message: `expression trop longue (budget) : ${expr.length} caractères, ${EXPR_MAX_SOURCE_LENGTH} au plus` });
    return;
  }
  try {
    const node = parse(expr);
    for (const fn of collectCalls(node)) {
      if (!isKnownFunction(fn)) out.push({ path, message: `fonction inconnue : ${fn}` });
    }
  } catch (e) {
    out.push({ path, message: e instanceof ExprError ? `expression invalide (${e.code}) : ${e.message}` : 'expression invalide' });
  }
}

export function semverSatisfies(version: string, range: string): boolean {
  const v = version.split('.').map(Number);
  const r = range.replace(/^[\^~]/, '').split('.').map(Number);
  if (range.startsWith('^')) return v[0] === r[0] && (v[1] > r[1] || (v[1] === r[1] && v[2] >= r[2]));
  if (range.startsWith('~')) return v[0] === r[0] && v[1] === r[1] && v[2] >= r[2];
  return version === range.replace(/^=/, '');
}

export interface PackIssues {
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

/**
 * The document reduced to what the resolution can read: its objects that are plain objects (the Dart reader keeps only
 * those too). Validation reports the others ("objet attendu"); the studio's tests and simulations run on the rest.
 */
export function resolvableDoc(doc: PackDoc): PackDoc {
  const objects = Array.isArray(doc.objects) ? doc.objects.filter((o) => o !== null && typeof o === 'object' && !Array.isArray(o)) : [];
  return { ...doc, objects };
}

/**
 * Static validation of a pack (schema, expression types, override policies — RG-PAR-01), errors and warnings.
 * `stackWith(doc)` returns the resolution stack with the candidate inserted at its level; objects already defined by
 * the other packs of that stack (upper levels) are overrides: only the properties they change are checked.
 * [served]: served version of the same pack (workflows of an earlier form, ENGINES.md §7.6).
 * Never throws on a malformed document: every problem is an issue (revue v8-workflows M1).
 */
export function validatePack(
  doc: PackDoc,
  expected: { code: string; level: string },
  stackWith: (doc: PackDoc) => PackDoc[],
  published: Array<{ pack: string; version: string }>,
  served: PackDoc | null = null,
): PackIssues {
  const out: ValidationIssue[] = [];
  if (!doc || typeof doc !== 'object') return { errors: [{ path: '', message: 'document JSON attendu' }], warnings: [] };
  if (doc.pack !== expected.code) out.push({ path: 'pack', message: `doit valoir ${expected.code}` });
  if (!isPackVersion(doc.version)) out.push({ path: 'version', message: 'version MAJOR.MINOR.PATCH numérique attendue (x.y.z, sans zéro de tête)' });
  if (doc.level !== expected.level) out.push({ path: 'level', message: `doit valoir ${expected.level}` });
  if (!Array.isArray(doc.objects)) return { errors: [...out, { path: 'objects', message: 'liste attendue' }], warnings: [] };
  for (const [dep, range] of Object.entries(doc.requires ?? {})) {
    if (!published.some((p) => p.pack === dep && semverSatisfies(p.version, String(range)))) {
      out.push({ path: `requires.${dep}`, message: `dépendance non satisfaite (${range})` });
    }
  }
  // Upper levels of the stack (the candidate removed) and the full resolution, both on the readable objects only.
  const candidate = resolvableDoc(doc);
  let upper: Resolved | null = null;
  let resolved: Resolved | null = null;
  try {
    const stack = stackWith(candidate);
    upper = resolvePacks(stack.filter((p) => p !== candidate));
    resolved = resolvePacks(stack);
  } catch (e) {
    out.push({ path: '', message: `résolution impossible : ${(e as Error).message}` });
  }
  const inherited = new Set(Object.keys(upper?.objects ?? {}));
  const seen = new Set<string>();
  doc.objects.forEach((o, i) => {
    const p = `objects[${i}]`;
    if (!o || typeof o !== 'object') {
      out.push({ path: p, message: 'objet attendu' });
      return;
    }
    if (!KNOWN_KINDS.includes(o.kind)) out.push({ path: `${p}.kind`, message: `type inconnu : ${String(o.kind)}` });
    if (typeof o.code !== 'string' || !/^[a-z0-9_]+$/.test(o.code)) out.push({ path: `${p}.code`, message: 'code snake_case attendu' });
    const key = objectKey(o);
    if (seen.has(key)) out.push({ path: `${p}.code`, message: `doublon ${key}` });
    seen.add(key);
    const isOverride = inherited.has(`${o.kind}:${o.code}`) || inherited.has(key);
    for (const prop of ['when', 'warn', 'expr']) if (o[prop] !== undefined) checkExpr(o[prop], `${p}.${prop}`, out);
    if (!isOverride && o.kind === 'kpi' && o.expr === undefined) out.push({ path: `${p}.expr`, message: 'expression obligatoire' });
    if (!isOverride && o.kind === 'alert_rule' && o.when === undefined) out.push({ path: `${p}.when`, message: 'condition obligatoire' });
    if (o.kind === 'sensor_profile' && (o.default_alert as { when?: unknown })?.when !== undefined) {
      checkExpr((o.default_alert as { when: unknown }).when, `${p}.default_alert.when`, out);
    }
    if (o.kind === 'form') {
      if (!Array.isArray(o.fields)) out.push({ path: `${p}.fields`, message: 'liste de champs attendue' });
      else {
        const codes = new Set<string>();
        (o.fields as Array<Record<string, unknown>>).forEach((f, j) => {
          const fp = `${p}.fields[${j}]`;
          if (typeof f.code !== 'string') out.push({ path: `${fp}.code`, message: 'code attendu' });
          else if (codes.has(f.code)) out.push({ path: `${fp}.code`, message: 'champ en double' });
          else codes.add(f.code);
          if (!FIELD_TYPES.includes(f.type as string)) out.push({ path: `${fp}.type`, message: `type de champ inconnu : ${String(f.type)}` });
          for (const ek of ['visible_if', 'required_if', 'expr']) if (f[ek] !== undefined) checkExpr(f[ek], `${fp}.${ek}`, out);
          if (f.type === 'computed' && f.expr === undefined) out.push({ path: `${fp}.expr`, message: 'expression obligatoire pour un champ calculé' });
          if (f.pattern !== undefined) {
            try {
              new RegExp(String(f.pattern));
            } catch {
              out.push({ path: `${fp}.pattern`, message: 'expression régulière invalide' });
            }
          }
          if (typeof f.min === 'number' && typeof f.max === 'number' && f.min > f.max) out.push({ path: `${fp}.min`, message: 'min > max' });
          if (f.type === 'select' && f.options !== undefined && !Array.isArray(f.options)) out.push({ path: `${fp}.options`, message: 'liste attendue' });
        });
      }
    }
    if (o.kind === 'vaccination_protocol') {
      if (!isOverride && typeof o.reference !== 'string') out.push({ path: `${p}.reference`, message: 'référence obligatoire (start_date | birth_date)' });
      if (o.steps !== undefined && !Array.isArray(o.steps)) out.push({ path: `${p}.steps`, message: 'liste attendue' });
      (Array.isArray(o.steps) ? (o.steps as Array<Record<string, unknown>>) : []).forEach((s, j) => {
        const sp = `${p}.steps[${j}]`;
        if (typeof s.code !== 'string') out.push({ path: `${sp}.code`, message: 'code attendu' });
        if (s.offset_days !== undefined && (!Number.isInteger(s.offset_days) || (s.offset_days as number) < 0)) out.push({ path: `${sp}.offset_days`, message: 'entier ≥ 0 attendu' });
      });
      const rec = o.recurring as Record<string, unknown> | undefined;
      if (rec && rec.every_days !== undefined && (!Number.isInteger(rec.every_days) || (rec.every_days as number) <= 0)) {
        out.push({ path: `${p}.recurring.every_days`, message: 'entier > 0 attendu' });
      }
    }
    if (o.override !== undefined) {
      if (typeof o.override !== 'object' || o.override === null) out.push({ path: `${p}.override`, message: 'objet attendu' });
      else
        for (const [k, pol] of Object.entries(o.override)) {
          if (!POLICIES.includes((pol as { policy?: string })?.policy ?? '')) out.push({ path: `${p}.override.${k}`, message: 'politique inconnue' });
        }
    }
  });
  out.push(...entitlementObjectIssues(doc, resolved));
  // Override policies of upper levels (RG-PAR-01): refused at publication.
  for (const rej of resolved?.rejected.filter((x) => x.by_pack === `${doc.pack}@${doc.version}`) ?? []) {
    out.push({ path: `${rej.kind}:${rej.code}.${rej.property}`, message: `surcharge refusée (${rej.reason})` });
  }
  // Workflows (ENGINES.md §7.6): the engine's structural errors on the pack's own objects and on the resolved ones.
  const wf = workflowIssues(doc, resolved, upper, served);
  return { errors: [...out, ...wf.errors], warnings: wf.warnings };
}

const SNAKE_64 = /^[a-z][a-z0-9_]{1,63}$/;
const LABEL_KEY = /^[a-z][a-z0-9_.]{1,127}$/;
const SNAKE_MESSAGE = 'code attendu : minuscule, puis minuscules, chiffres ou _ (2 à 64 caractères)';
const TRIAL_PROPS = ['kind', 'code', 'plan', 'duration_days', 'quotas', 'quota_period', 'exclude_features', 'notices_days_before_end', 'label_key', 'override'];
const POLICY_PROPS = ['kind', 'code', 'sync_drain_hours', 'read_only_allowed_actions', 'grace_days', 'override'];
/** Levels that may define or override `trial` and `entitlement_policy` (schemas: global, surchargeable by the country only). */
const ENTITLEMENT_LEVELS = ['global', 'pays'];

const intIn = (v: unknown, min: number, max: number): boolean => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const plain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const distinct = (l: unknown[]): boolean => new Set(l.map((x) => JSON.stringify(x))).size === l.length;

/** A list of at most [max] distinct items, each checked by [item] (path `<p>[j]`). */
function listIssues(v: unknown, p: string, max: number, listMessage: string, item: (x: unknown) => string | null, out: ValidationIssue[]): void {
  if (!Array.isArray(v) || v.length > max || !distinct(v)) {
    out.push({ path: p, message: listMessage });
    return;
  }
  v.forEach((x, j) => {
    const m = item(x);
    if (m) out.push({ path: `${p}[${j}]`, message: m });
  });
}

/** Shape of a resolved `trial` object (schema docs/contracts/schemas/pack-objet-essai.schema.json). */
function trialShapeIssues(o: Record<string, unknown>, p: string, out: ValidationIssue[]): void {
  for (const k of Object.keys(o)) if (!TRIAL_PROPS.includes(k)) out.push({ path: `${p}.${k}`, message: 'propriété inconnue' });
  if (typeof o.code !== 'string' || !SNAKE_64.test(o.code)) out.push({ path: `${p}.code`, message: SNAKE_MESSAGE });
  if (typeof o.plan !== 'string' || !SNAKE_64.test(o.plan)) out.push({ path: `${p}.plan`, message: `formule : ${SNAKE_MESSAGE}` });
  if (!intIn(o.duration_days, 1, 30)) out.push({ path: `${p}.duration_days`, message: 'entier de 1 à 30 attendu' });
  if (!plain(o.quotas) || Object.keys(o.quotas).length === 0) out.push({ path: `${p}.quotas`, message: 'objet non vide attendu (quotas d’essai bornés)' });
  else
    for (const [k, q] of Object.entries(o.quotas)) {
      if (!SNAKE_64.test(k)) out.push({ path: `${p}.quotas.${k}`, message: `nom de quota : ${SNAKE_MESSAGE}` });
      else if (!intIn(q, 0, 100_000)) out.push({ path: `${p}.quotas.${k}`, message: 'entier de 0 à 100000 attendu' });
    }
  if (o.quota_period !== 'essai') out.push({ path: `${p}.quota_period`, message: 'doit valoir essai (quotas comptés sur toute la durée de l’essai)' });
  if (o.exclude_features !== undefined) {
    const item = (x: unknown) => (typeof x === 'string' && SNAKE_64.test(x) ? null : `fonction : ${SNAKE_MESSAGE}`);
    listIssues(o.exclude_features, `${p}.exclude_features`, 50, 'liste de 50 fonctions distinctes au plus attendue', item, out);
  }
  if (o.notices_days_before_end !== undefined) {
    const item = (x: unknown) => (intIn(x, 0, 30) ? null : 'entier de 0 à 30 attendu');
    listIssues(o.notices_days_before_end, `${p}.notices_days_before_end`, 5, 'liste de 5 jours distincts au plus attendue', item, out);
  }
  if (o.label_key !== undefined && (typeof o.label_key !== 'string' || !LABEL_KEY.test(o.label_key))) {
    out.push({ path: `${p}.label_key`, message: 'clé i18n attendue (ex. trial.label)' });
  }
}

/** Shape of a resolved `entitlement_policy` object (schema docs/contracts/schemas/pack-objet-politique-droits.schema.json). */
function policyShapeIssues(o: Record<string, unknown>, p: string, out: ValidationIssue[]): void {
  for (const k of Object.keys(o)) if (!POLICY_PROPS.includes(k)) out.push({ path: `${p}.${k}`, message: 'propriété inconnue' });
  if (typeof o.code !== 'string' || !SNAKE_64.test(o.code)) out.push({ path: `${p}.code`, message: SNAKE_MESSAGE });
  if (!intIn(o.sync_drain_hours, 0, 168)) out.push({ path: `${p}.sync_drain_hours`, message: 'entier de 0 à 168 attendu (heures)' });
  const action = (x: unknown) => (READ_ONLY_ACTIONS.includes(x as string) ? null : `action inconnue du moteur : ${String(x)} (permises : ${READ_ONLY_ACTIONS.join(', ')})`);
  listIssues(o.read_only_allowed_actions, `${p}.read_only_allowed_actions`, 10, 'liste de 10 actions distinctes au plus attendue', action, out);
  if (o.grace_days !== undefined && !intIn(o.grace_days, 0, 60)) out.push({ path: `${p}.grace_days`, message: 'entier de 0 à 60 attendu (jours)' });
}

/** Stack rules (schema rules 1, 2, 3 and 5): one trial and one policy per stack, plan present and not retired, quotas and features within the plan. */
function trialStackIssues(resolved: Resolved, out: ValidationIssue[]): void {
  for (const kind of ['trial', 'entitlement_policy']) {
    const codes = objectsOfKind(resolved, kind).map((o) => o.code).sort();
    if (codes.length > 1) out.push({ path: kind, message: `un seul objet ${kind} par pile résolue (${codes.join(', ')})` });
  }
  for (const t of objectsOfKind(resolved, 'trial')) {
    if (typeof t.plan !== 'string') continue;
    const tp = `trial:${t.code}`;
    const ref = resolved.objects[`plan:${t.plan}`];
    if (!ref) {
      out.push({ path: `${tp}.plan`, message: `formule inconnue de la pile : ${t.plan}` });
      continue;
    }
    if (ref.retired === true) out.push({ path: `${tp}.plan`, message: `formule retirée : ${t.plan}` });
    const planQuotas = plain(ref.quotas) ? ref.quotas : {};
    for (const [k, q] of Object.entries(plain(t.quotas) ? t.quotas : {})) {
      const max = planQuotas[k];
      if (typeof max !== 'number') out.push({ path: `${tp}.quotas.${k}`, message: `quota inconnu de la formule ${t.plan}` });
      else if (typeof q === 'number' && q > max) out.push({ path: `${tp}.quotas.${k}`, message: `quota d’essai supérieur à celui de la formule (${q} > ${max})` });
    }
    const features = Array.isArray(ref.features) ? (ref.features as unknown[]) : [];
    if (!features.includes('*') && Array.isArray(t.exclude_features)) {
      for (const f of t.exclude_features) if (!features.includes(f)) out.push({ path: `${tp}.exclude_features.${String(f)}`, message: `fonction absente de la formule ${t.plan}` });
    }
  }
}

/**
 * Rules of the objects `trial` and `entitlement_policy` and of the `retired` mark of a plan (MP-04, ADR-018), the parts
 * the JSON schemas of docs/contracts/schemas cannot express included. Level: global or pays only (org and farm levels
 * override nothing: an org or filiere pack is refused here, a farm setting is closed by default, ADR-015). Shape:
 * checked on the RESOLVED object (a country override may be partial). Stack (when the pack declares a trial, a policy
 * or a plan): one trial and one policy per stack, reference plan present and not retired, quotas and excluded
 * features within the plan. Without a resolution (stack error, reported apart), only the level and `retired`.
 */
export function entitlementObjectIssues(doc: PackDoc, resolved: Resolved | null): ValidationIssue[] {
  const out: ValidationIssue[] = [];
  let concerned = false;
  (Array.isArray(doc.objects) ? doc.objects : []).forEach((o, i) => {
    if (!plain(o)) return;
    const p = `objects[${i}]`;
    if (o.kind === 'plan') {
      concerned = true;
      if (o.retired !== undefined && typeof o.retired !== 'boolean') out.push({ path: `${p}.retired`, message: 'booléen attendu' });
      return;
    }
    if (o.kind !== 'trial' && o.kind !== 'entitlement_policy') return;
    concerned = true;
    if (!ENTITLEMENT_LEVELS.includes(doc.level)) {
      out.push({ path: `${p}.kind`, message: `objet ${o.kind} réservé aux packs global et pays` });
      return;
    }
    const r = resolved?.objects[objectKey(o)];
    if (!r) return;
    if (o.kind === 'trial') trialShapeIssues(r, p, out);
    else policyShapeIssues(r, p, out);
  });
  if (concerned && resolved) trialStackIssues(resolved, out);
  return out;
}

const WORKFLOW_MESSAGES: Record<WorkflowErrorCode, string> = {
  not_object: 'objet attendu',
  states_invalid: 'liste de 1 à 100 états attendue',
  state_invalid: "code d'état snake_case attendu (1 à 50 caractères)",
  state_duplicate: 'état en double',
  initial_missing: 'état initial obligatoire',
  initial_unknown: 'état initial inconnu',
  final_invalid: "liste d'au moins un état final attendue",
  final_unknown: 'état final inconnu',
  transitions_invalid: 'liste de 0 à 200 transitions attendue',
  transition_invalid: 'transition : objet attendu',
  transition_code_invalid: 'code de transition snake_case attendu (1 à 50 caractères)',
  transition_duplicate: 'transition en double',
  from_invalid: "liste non vide d'états de départ attendue",
  from_unknown: 'état de départ inconnu (transition orpheline)',
  from_final: "une transition ne part jamais d'un état final",
  to_unknown: "état d'arrivée inconnu (transition orpheline)",
  guard_invalid: 'garde : expression attendue (chaîne)',
  actions_invalid: 'liste de 0 à 20 actions attendue',
  action_invalid: 'action : objet attendu',
  action_unknown: "type d'action inconnu (notify, create_task, set_field, emit_event)",
  action_param: "paramètre d'action manquant ou invalide",
};

const WORKFLOW_LEVELS = ['global', 'org'];

/** States reachable from [from] following the transitions forwards (or backwards with [reverse]), guards ignored. */
function reach(from: string[], transitions: Array<{ from: string[]; to: string }>, reverse: boolean): Set<string> {
  const seen = new Set(from);
  const todo = [...from];
  while (todo.length) {
    const s = todo.pop() as string;
    for (const t of transitions) {
      const next = reverse ? (t.to === s ? t.from : []) : t.from.includes(s) ? [t.to] : [];
      for (const n of next) {
        if (seen.has(n)) continue;
        seen.add(n);
        todo.push(n);
      }
    }
  }
  return seen;
}

/** Graph warnings of a structurally valid workflow: unreachable states, reachable states with no way to a final state. */
function workflowGraphWarnings(wf: Record<string, unknown>, path: string): ValidationIssue[] {
  const states = wf.states as string[];
  const transitions = wf.transitions as Array<{ from: string[]; to: string }>;
  const forward = reach([wf.initial as string], transitions, false);
  const exits = reach(wf.final as string[], transitions, true);
  const out: ValidationIssue[] = [];
  for (const s of states) {
    if (!forward.has(s)) out.push({ path, message: `état ${s} inaccessible depuis l'état initial` });
    else if (!exits.has(s)) out.push({ path, message: `aucun chemin vers un état final depuis ${s} (impasse ou cycle sans sortie)` });
  }
  return out;
}

/** Root properties of a `workflow` object (ENGINES.md §7.1, schemas/workflow.schema.json). */
const WORKFLOW_KEYS = ['kind', 'code', 'entity', 'states', 'initial', 'final', 'transitions', 'override'];

type Tr = { code?: unknown; from?: unknown; to?: unknown; guard?: unknown };

function isTr(x: unknown): x is Tr {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}

/** Transitions of [wf], with their index, that are objects (the structure check reports the others). */
function transitionsOf(wf: unknown): Array<[Tr, number]> {
  const t = (wf as { transitions?: unknown }).transitions;
  return Array.isArray(t) ? t.map((x, j): [unknown, number] => [x, j]).filter((e): e is [Tr, number] => isTr(e[0])) : [];
}

/**
 * Workflow graph on state PAIRS, with integer ids and typed arrays (built once per graph). Parallel transitions of a pair
 * are collapsed: `free` = one of them is unguarded; `bits` = their guards (bitset over the shared guard index, W words);
 * `single` = the guard when every transition of the pair carries that same guard (only then does removing one guard cut
 * the pair), -1 otherwise.
 */
interface IdGraph {
  start: Int32Array; // pairs of state s: [start[s], start[s + 1])
  to: Int32Array;
  free: Uint8Array;
  single: Int32Array;
  bits: Uint32Array; // pair p: bits[p * W .. p * W + W)
}

interface RawPair {
  from: number;
  to: number;
  free: boolean;
  guards: Set<number>;
}

function rawPairs(wf: unknown, stateId: (s: string) => number, guardId: (g: string) => number): RawPair[] {
  const pairs = new Map<string, RawPair>();
  for (const [t] of transitionsOf(wf)) {
    if (typeof t.to !== 'string') continue;
    const to = stateId(t.to);
    const g = typeof t.guard === 'string' ? guardId(t.guard) : -1;
    for (const f of Array.isArray(t.from) ? t.from : []) {
      if (typeof f !== 'string') continue;
      const from = stateId(f);
      const k = `${from},${to}`;
      let p = pairs.get(k);
      if (!p) pairs.set(k, (p = { from, to, free: false, guards: new Set() }));
      if (g < 0) p.free = true;
      else p.guards.add(g);
    }
  }
  return [...pairs.values()].sort((a, b) => a.from - b.from || a.to - b.to);
}

function idGraph(raw: RawPair[], n: number, w: number): IdGraph {
  const start = new Int32Array(n + 1);
  for (const p of raw) start[p.from + 1]++;
  for (let s = 0; s < n; s++) start[s + 1] += start[s];
  const to = new Int32Array(raw.length);
  const free = new Uint8Array(raw.length);
  const single = new Int32Array(raw.length);
  const bits = new Uint32Array(raw.length * w);
  raw.forEach((p, i) => {
    to[i] = p.to;
    free[i] = p.free ? 1 : 0;
    single[i] = !p.free && p.guards.size === 1 ? [...p.guards][0] : -1;
    for (const g of p.guards) bits[i * w + (g >>> 5)] |= 1 << (g & 31);
  });
  return { start, to, free, single, bits };
}

/**
 * States reachable from [s0] (included) without the transitions whose guards are all in [skip] (null: none removed,
 * 'free': every guarded transition removed). O(states + pairs).
 */
/**
 * Operation budget of one bypass analysis (N11): every costly loop spends units (walk and must: states and pairs
 * visited, times the bitset words when they compare guards; the single-guard loop, the unions of G(f, T), the cache keys).
 * Beyond the limit the precise analysis stops and the generic warning takes over (ENGINES.md §7.6).
 */
let bypassUnits = 0;
let bypassLimit = Infinity;

/** Production budget: about 150 ms of CPU on the dev workstation (calibrated on the worst cases: 15 million units). */
export const BYPASS_BUDGET_DEFAULT = 15_000_000;
let bypassBudget = BYPASS_BUDGET_DEFAULT;

/** Sets the budget of the bypass analysis (tests, configuration); returns the previous one. */
export function setBypassBudget(units: number): number {
  const previous = bypassBudget;
  bypassBudget = units;
  return previous;
}

/** Raised when the budget is exhausted; caught by bypassMessages, which falls back to the generic warning. */
class BypassBudgetExceeded extends Error {}

function spend(units: number): void {
  bypassUnits += units;
  if (bypassUnits > bypassLimit) throw new BypassBudgetExceeded('budget');
}

/** New or weakened pairs examined by the precise analysis at most (N11); beyond, the generic warning only. */
const MAX_PRECISE_PAIRS = 2000;

function walk(g: IdGraph, n: number, w: number, s0: number, skip: Uint32Array | 'free' | null = null): Uint8Array {
  const seen = new Uint8Array(n);
  const stack = new Int32Array(n);
  let top = 0;
  seen[s0] = 1;
  stack[top++] = s0;
  while (top) {
    const s = stack[--top];
    spend(1 + (g.start[s + 1] - g.start[s]) * (skip !== null && skip !== 'free' ? w : 1));
    for (let p = g.start[s]; p < g.start[s + 1]; p++) {
      const t = g.to[p];
      if (seen[t]) continue;
      if (!g.free[p]) {
        if (skip === 'free') continue;
        if (skip !== null) {
          let survives = false;
          for (let i = 0; i < w; i++) if ((g.bits[p * w + i] & ~skip[i]) !== 0) survives = true;
          if (!survives) continue;
        }
      }
      seen[t] = 1;
      stack[top++] = t;
    }
  }
  return seen;
}

/**
 * MUST[t] (W words at t * W) = guards g such that every path from [f] to t crosses a pair cut by removing g: greatest
 * fixpoint of MUST[t] = AND over pairs (s, t) of (MUST[s] OR single(s, t)), MUST[f] = {}, on the states reachable from f
 * ([reach]).
 */
function must(g: IdGraph, n: number, w: number, f: number, reach: Uint8Array): Uint32Array {
  const m = new Uint32Array(n * w).fill(0xffffffff);
  for (let i = 0; i < w; i++) m[f * w + i] = 0;
  // Worklist seeded with f: a state is re-examined only when its set shrinks; the first update of every reachable state
  // shrinks it from the full set, so each one is examined at least once after a predecessor. Sets only shrink: the
  // fixpoint is reached after at most G shrinks per state.
  const queue = new Int32Array(n);
  const queued = new Uint8Array(n);
  let head = 0;
  let size = 1;
  queue[0] = f;
  queued[f] = 1;
  while (size) {
    const s = queue[head];
    head = (head + 1) % n;
    size--;
    queued[s] = 0;
    spend(1 + (g.start[s + 1] - g.start[s]) * w);
    for (let p = g.start[s]; p < g.start[s + 1]; p++) {
      const t = g.to[p];
      if (t === f || !reach[t]) continue;
      const sg = g.single[p];
      let changed = false;
      for (let i = 0; i < w; i++) {
        let cand = m[s * w + i];
        if (sg >= 0 && sg >>> 5 === i) cand |= 1 << (sg & 31);
        const next = m[t * w + i] & cand;
        if (next !== m[t * w + i]) {
          m[t * w + i] = next;
          changed = true;
        }
      }
      if (changed && !queued[t]) {
        queued[t] = 1;
        queue[(head + size) % n] = t;
        size++;
      }
    }
  }
  return m;
}

const statesOf = (wf: unknown): string[] => {
  const s = (wf as { states?: unknown }).states;
  return Array.isArray(s) ? s.filter((x): x is string => typeof x === 'string') : [];
};

const ADVICE = 'pour une règle qui ne doit pas être contournée, le niveau supérieur déclare transitions en verrouillee (ENGINES.md §7.6)';

/**
 * Precise warnings: guards of the upper level that an override makes avoidable ("mandatory guard" rule, ENGINES.md
 * §7.6; revue v8-workflows M2, N1, relecteur, architecte). Guards are compared by their text. For each departure f:
 * - g is mandatory from f to T when T is reachable from f above and no longer once the transitions guarded by g are
 *   removed: warning when the RESOLVED workflow, deprived of them, still reaches T from f (MUST dataflow on both
 *   graphs: bypassed = MUST_above[T] minus MUST_resolved[T]);
 * - otherwise, when every upper path from f to T crosses a guard (T outside the unguarded reach of f): warning when the
 *   resolved workflow reaches T from f without any of the guards G(f, T) of the upper paths from f to T;
 * - T not reachable from f above but reached through guarded transitions from other states: warning when the resolved
 *   workflow reaches T from f without those guards.
 * Pruning (sound): only resolved pairs that are new or weaker than above (D) can open a bypass, so only departures that
 * reach a D source, and targets reachable from a D target, are examined. Cost per departure: at most two bitset
 * fixpoints O(passes x pairs x W), O(V^2 x W) unions for G(f, T), one walk O(V + P) per distinct guard set (cached).
 */
/**
 * Last analysis, keyed by the serialised (upper, resolved) workflows: the studio validates a draft once per country
 * stack (ENGINES.md §1) and the workflow is usually the same in every stack; the result depends only on that input.
 */
let lastBypass: { key: string; result: BypassResult } | null = null;

/** Displayed length of a state name or a code (N14: the bypass report stays bounded, about 32 KB at worst). */
const NAME_MAX = 64;
/** Displayed length of a guard text in a bypass message. */
const GUARD_MAX = 120;
/** Names listed in one bypass message or one summary group, the rest counted. */
const LIST_MAX = 10;
/** Groups (by target state) in the summary of the cap, and characters of that summary. */
const SUMMARY_GROUPS_MAX = 50;
const SUMMARY_CHARS_MAX = 8_000;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const shown = (name: string) => clip(name, NAME_MAX);
const listed = (names: string[]) => names.slice(0, LIST_MAX).map(shown).join(', ') + (names.length > LIST_MAX ? `, … (+${names.length - LIST_MAX})` : '');

/** Precise messages with the (departure, target) pairs they name, generic entries (one per new pair not free above). */
interface BypassResult {
  precise: Array<{ text: string; covers: string[] }>;
  generic: Array<{ text: string; codes: string[]; from: string; to: string; key: string }>;
  interrupted: boolean;
  units: number;
}

/** Maximum bypass messages per workflow (N10), the rest summed up in one last message. */
export const BYPASS_MESSAGE_CAP = 20;

/** Units spent by the last bypass analysis that was actually computed (not served by the memo). */
export function lastBypassUnits(): number {
  return lastBypass?.result.units ?? 0;
}

/**
 * Bypass warnings of a workflow, at most BYPASS_MESSAGE_CAP plus a summary (N10, N13): a new pair is covered only when a
 * SHOWN precise message from its source names its target (N12); the largest prefix of precise messages is kept such that
 * every pair it leaves uncovered still gets its generic message within the cap (places reserved); when no arrangement
 * can show them all, half the places go to precise messages and the summary names every pair that was cut.
 */
function bypassWarnings(o: Record<string, unknown>, up: unknown, resolved: unknown, path: string): ValidationIssue[] {
  const key = `${bypassBudget}:${JSON.stringify([up, resolved])}`;
  if (lastBypass?.key !== key) lastBypass = { key, result: bypassMessages(up, resolved, bypassBudget) };
  const { precise, generic, interrupted } = lastBypass.result;
  const mine = transitionsOf(o);
  const genericIssue = (g: BypassResult['generic'][number]) => {
    const own = mine.find(([t]) => g.codes.includes(String(t.code)));
    return { path: own ? `${path}.transitions[${own[1]}]` : `${path}.transitions`, message: g.text };
  };
  const head: ValidationIssue[] = interrupted
    ? [{ path, message: `analyse interrompue : workflow trop complexe (budget de ${bypassBudget} opérations dépassé) ; avertissement générique pour chaque paire nouvelle ; seul transitions: verrouillee garantit les gardes` }]
    : [];
  const cap = BYPASS_MESSAGE_CAP - head.length;
  // Largest prefix of the precise messages such that it and the generic messages it leaves uncovered fit in the cap.
  let k = Math.min(precise.length, cap);
  const uncoveredBy = (n: number) => {
    const covered = new Set(precise.slice(0, n).flatMap((m) => m.covers));
    return generic.filter((g) => !covered.has(g.key));
  };
  while (k > 0 && k + uncoveredBy(k).length > cap) k--;
  // No arrangement shows every uncovered pair: half of the places for precise messages, the rest for generic ones, and
  // the summary names every pair that could not be detailed.
  if (k === 0 && uncoveredBy(0).length > cap) k = Math.min(precise.length, Math.floor(cap / 2));
  const gens = uncoveredBy(k);
  const shownGen = gens.slice(0, cap - k);
  const cutGen = gens.slice(cap - k);
  const out = [...head, ...shownGen.map(genericIssue), ...precise.slice(0, k).map((m) => ({ path, message: m.text }))];
  const cutPrecise = precise.length - k;
  if (cutGen.length || cutPrecise) {
    // Cut pairs grouped by target state (N14): « vers T depuis k états (…) », at most SUMMARY_GROUPS_MAX groups and
    // SUMMARY_CHARS_MAX characters, then the number of the other targets.
    const byTarget = new Map<string, string[]>();
    for (const g of cutGen) byTarget.set(g.to, [...(byTarget.get(g.to) ?? []), g.from]);
    const groups: string[] = [];
    let length = 0;
    for (const [to, froms] of byTarget) {
      const group = `vers ${shown(to)} depuis ${froms.length} état${froms.length > 1 ? 's' : ''} (${listed(froms)})`;
      if (groups.length >= SUMMARY_GROUPS_MAX || length + group.length > SUMMARY_CHARS_MAX) break;
      groups.push(group);
      length += group.length + 3;
    }
    const others = byTarget.size - groups.length;
    const pairs = cutGen.length ? ` ; paires non détaillées : ${groups.join(' ; ')}${others ? ` ; … et ${others} autres cibles` : ''}` : '';
    out.push({ path, message: `contournements : et ${cutGen.length + cutPrecise} autres avertissements non détaillés pour ce workflow${pairs} ; ${ADVICE}` });
  }
  return out;
}

function bypassMessages(up: unknown, resolved: unknown, budget: number): BypassResult {
  const path = '';
  const names: string[] = [];
  const ids = new Map<string, number>();
  const stateId = (s: string) => {
    let i = ids.get(s);
    if (i === undefined) {
      ids.set(s, (i = names.length));
      names.push(s);
    }
    return i;
  };
  const guardText: string[] = [];
  const gids = new Map<string, number>();
  const guardId = (g: string) => {
    let i = gids.get(g);
    if (i === undefined) {
      gids.set(g, (i = guardText.length));
      guardText.push(g);
    }
    return i;
  };
  [...statesOf(up), ...statesOf(resolved)].forEach(stateId);
  const rawU = rawPairs(up, stateId, guardId);
  const rawR = rawPairs(resolved, stateId, guardId);
  const n = names.length;
  const w = Math.max(1, Math.ceil(guardText.length / 32));
  // D: resolved pairs new or weaker than the upper pair of the same states.
  const upperPair = new Map(rawU.map((p) => [`${p.from},${p.to}`, p]));
  const dSources: number[] = [];
  const dTargets: number[] = [];
  const dPairs: RawPair[] = [];
  for (const p of rawR) {
    const q = upperPair.get(`${p.from},${p.to}`);
    if (q?.free) continue;
    if (q && !p.free && [...p.guards].every((g) => q.guards.has(g))) continue;
    dSources.push(p.from);
    dTargets.push(p.to);
    dPairs.push(p);
  }
  if (!dSources.length) return { precise: [], generic: [], interrupted: false, units: 0 };
  const isDSource = new Uint8Array(n);
  for (const s0 of dSources) isDSource[s0] = 1;
  const U = idGraph(rawU, n, w);
  const R = idGraph(rawR, n, w);
  const reachAbove: Array<Uint8Array | undefined> = new Array(n);
  const above = (s: number) => (reachAbove[s] ??= walk(U, n, w, s));
  const changed = new Uint8Array(n);
  bypassUnits = 0;
  bypassLimit = budget;
  const out: ValidationIssue[] = [];
  const covers: string[][] = [];
  let interrupted = dPairs.length > MAX_PRECISE_PAIRS;
  try {
    if (interrupted) throw new BypassBudgetExceeded('pairs');
    for (const t of dTargets) walk(R, n, w, t).forEach((v, i) => (changed[i] |= v));
    // Guards of the upper pairs, by target state (any departure).
    const intoBits = new Uint32Array(n * w);
    for (const p of rawU) for (const g of p.guards) intoBits[p.to * w + (g >>> 5)] |= 1 << (g & 31);
    const has = (b: Uint32Array, off: number, g: number) => (b[off + (g >>> 5)] & (1 << (g & 31))) !== 0;
    const gftCache = new Map<string, { entering: Uint32Array; gft: Map<number, Uint32Array> }>();
    const t1Walks = new Map<number, Uint8Array>();
    const fromT1 = (t1: number, g: number) => {
      const k = t1 * guardText.length + g;
      spend(1);
      let r = t1Walks.get(k);
      if (!r) {
        const skip = new Uint32Array(w);
        skip[g >>> 5] |= 1 << (g & 31);
        t1Walks.set(k, (r = walk(R, n, w, t1, skip)));
      }
      return r;
    };
    for (let f = 0; f < n; f++) {
      const below = walk(R, n, w, f);
      spend(dSources.length);
      if (!dSources.some((s) => below[s])) continue;
      const fromF = above(f);
      const targets: number[] = [];
      spend(n);
      for (let t = 0; t < n; t++) if (t !== f && fromF[t] && below[t] && changed[t]) targets.push(t);
      const reported = new Uint8Array(n);
      // Single-guard rule at the sources of new or weakened pairs only, on paths that START with such a pair (f, t1): a
      // bypass from any departure has a first such pair (s, t1) on its path, s being reached without g above, so g is
      // mandatory from s to T as well (T reachable from s above) and the bypass is reported from s by its suffix; when T is
      // not reachable from s above, the rules below or the generic warning report it. "The resolved workflow without g
      // reaches T from t1" is a walk cached per (t1, g), shared by every departure.
      if (targets.length && isDSource[f]) {
        const mu = must(U, n, w, f, fromF);
        const byGuard = new Map<number, string[]>();
        for (const d of dPairs) {
          if (d.from !== f) continue;
          for (const t of targets) {
            spend(w);
            for (let i = 0; i < w; i++) {
              for (let word = mu[t * w + i]; word !== 0; word &= word - 1) {
                spend(1);
                const g = i * 32 + (31 - Math.clz32(word & -word));
                // The first pair must survive the removal of g, then the rest of the path in the resolved graph without g.
                if (!(d.free || [...d.guards].some((x) => x !== g)) || !fromT1(d.to, g)[t]) continue;
                const list = byGuard.get(g);
                if (!list) byGuard.set(g, [names[t]]);
                else if (!list.includes(names[t])) list.push(names[t]);
                reported[t] = 1;
              }
            }
          }
        }
        for (const [g, ts] of [...byGuard].sort((a, b) => a[0] - b[0])) {
          // Only the targets the message displays are covered (the others get their generic or reach the summary).
          covers.push(ts.slice(0, LIST_MAX).map((t) => `${names[f]}>${t}`));
          out.push({ path, message: `garde « ${clip(guardText[g], GUARD_MAX)} » contournée : depuis ${shown(names[f])}, ${listed(ts)} reste atteignable sans elle, alors que le niveau supérieur l'exige ; ${ADVICE}` });
        }
      }
      const walks = new Map<string, Uint8Array>();
      const cached = (skip: Uint32Array) => {
        spend(w);
        const k = skip.join(',');
        let r = walks.get(k);
        if (!r) walks.set(k, (r = walk(R, n, w, f, skip)));
        return r;
      };
      // Every upper path from f to T crosses a guard of G(f, T), none mandatory alone. G(f, T) = guards of the upper
      // pairs (s, x) with s reachable from f and T reachable from x (x = T included).
      // G(f, T) depends on f only through its upper reach: computed once per distinct reach set (one in a dense graph).
      const unguarded = walk(U, n, w, f, 'free');
      spend(n);
      const reachKey = fromF.join('');
      let byReach = gftCache.get(reachKey);
      if (!byReach) {
        const entering = new Uint32Array(n * w);
        spend(rawU.length);
        for (const p of rawU) if (fromF[p.from]) for (const g of p.guards) entering[p.to * w + (g >>> 5)] |= 1 << (g & 31);
        gftCache.set(reachKey, (byReach = { entering, gft: new Map() }));
      }
      const anyGuard: string[] = [];
      for (const t of targets) {
        if (unguarded[t] || reported[t]) continue;
        let gft = byReach.gft.get(t);
        if (!gft) {
          gft = new Uint32Array(w);
          spend(n * w);
          for (let x = 0; x < n; x++) {
            if (x !== t && !(fromF[x] && above(x)[t])) continue;
            for (let i = 0; i < w; i++) gft[i] |= byReach.entering[x * w + i];
          }
          byReach.gft.set(t, gft);
        }
        if (cached(gft)[t]) anyGuard.push(names[t]);
      }
      if (anyGuard.length) {
        covers.push(anyGuard.slice(0, LIST_MAX).map((t) => `${names[f]}>${t}`));
        out.push({ path, message: `gardes contournées : depuis ${shown(names[f])}, ${listed(anyGuard)} reste atteignable sans aucune des gardes des chemins du niveau supérieur ; ${ADVICE}` });
      }
      // Targets the upper level does not reach from f, but reaches through guarded transitions from other states.
      spend(n);
      for (let t = 0; t < n; t++) {
        if (fromF[t] || !below[t] || !changed[t]) continue;
        spend(w);
        const into = intoBits.slice(t * w, t * w + w);
        if (!into.some((x) => x !== 0) || !cached(into)[t]) continue;
        const gs = guardText.filter((_, g) => has(into, 0, g));
        covers.push([`${names[f]}>${names[t]}`]);
        // « a », « b », … (+N)
        const gsShown = gs.slice(0, LIST_MAX).map((x) => `« ${clip(x, GUARD_MAX)} »`).join(', ') + (gs.length > LIST_MAX ? `, … (+${gs.length - LIST_MAX})` : '');
        out.push({ path, message: `garde contournée : depuis ${shown(names[f])}, ${shown(names[t])} devient atteignable sans les gardes qui seules y mènent au niveau supérieur (${gsShown}) ; ${ADVICE}` });
      }
    }
  } catch (e) {
    if (!(e instanceof BypassBudgetExceeded)) throw e;
    interrupted = true;
  }
  const units = bypassUnits;
  bypassLimit = Infinity;
  // Interrupted: no precise message is kept (partial results could hide a pair), the generic warning covers everything.
  const precise = interrupted ? [] : out.map((x, i) => ({ text: x.message, covers: covers[i] }));
  // Generic entries (N8): every new or weakened pair whose target the upper level did not already reach WITHOUT guard from
  // its source (a loop, an exit already free are not reported), for a workflow guarded above whose `transitions` is not
  // locked. Safe: a bypass path holds at least one such pair (otherwise each new pair could be replaced by a free upper
  // path, giving an upper path without the guard). Whether a precise message covers a pair is decided at display (N12).
  const generic: BypassResult['generic'] = [];
  const guardedAbove = rawU.some((q) => q.guards.size > 0);
  const policy = ((up as { override?: Record<string, { policy?: unknown }> }).override ?? {}).transitions?.policy;
  if (guardedAbove && policy !== 'verrouillee') {
    const upper = transitionsOf(up).map(([t]) => t);
    const sameAsUpper = (t: Tr) =>
      upper.some((u) => u.code === t.code && u.to === t.to && (u.guard ?? null) === (t.guard ?? null) && JSON.stringify([...new Set(u.from as unknown[])].sort()) === JSON.stringify([...new Set(t.from as unknown[])].sort()));
    const changedTransitions = transitionsOf(resolved).map(([t]) => t).filter((t) => !sameAsUpper(t));
    // At most V free walks (one per source), O(V x (V + P)): bounded by the structure limits, outside the budget.
    const freeAbove: Array<Uint8Array | undefined> = new Array(n);
    for (const d of dPairs) {
      if ((freeAbove[d.from] ??= walk(U, n, w, d.from, 'free'))[d.to]) continue;
      const codes = changedTransitions
        .filter((t) => t.to === names[d.to] && Array.isArray(t.from) && t.from.includes(names[d.from]))
        .map((t) => String(t.code));
      const pair = `${shown(names[d.from])} → ${shown(names[d.to])}`;
      generic.push({
        text: `surcharge d'un workflow gardé (${pair}, transition ${listed(codes)}) : vérifiez qu'aucune garde n'est contournée ; seul transitions: verrouillee le garantit`,
        codes,
        from: names[d.from],
        to: names[d.to],
        key: `${names[d.from]}>${names[d.to]}`,
      });
    }
  }
  return { precise, generic, interrupted, units };
}

/**
 * Workflow objects of a pack (ENGINES.md §7.6). Errors: the engine's structural errors (`workflowErrors`) on each own
 * object (paths `objects[i]...`), guards that do not parse or call an unknown function, a `guard` at the root (ignored by
 * the engine), a non snake_case `entity`, and the errors of the resolved workflow (paths `workflow:<code>...`) when the
 * pack's own object is valid or is an override of an upper level.
 * Warnings: a workflow outside the levels of dossier 12 §3 (global, org; Q-PAR-WF-01), unknown root properties,
 * unreachable states, states without any path to a final state (the dossier does not forbid them: warning only), and an
 * override adding a transition that bypasses a guarded one. [upper]: resolution of the upper levels (keys already
 * defined there are overrides, checked once resolved). [served]: served version of the same pack; a workflow object
 * identical to its object of the same code keeps its errors as warnings (published versions are immutable, ADR-007:
 * `boarding_admission` of filiere.canin 1.0.0/1.1.0 predates §7 and does not block a new draft that leaves it untouched;
 * a new or modified workflow must conform).
 */
export function workflowIssues(doc: PackDoc, resolved: Resolved | null, upper: Resolved | null = null, served: PackDoc | null = null): PackIssues {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  let hasWorkflow = false;
  (Array.isArray(doc.objects) ? doc.objects : []).forEach((o, i) => {
    if (!o || typeof o !== 'object' || o.kind !== 'workflow' || typeof o.code !== 'string') return;
    hasWorkflow = true;
    const p = `objects[${i}]`;
    const key = `workflow:${o.code}`;
    const up = upper?.objects[key];
    const own = up === undefined;
    const mine: ValidationIssue[] = [];
    const ownErrors = own ? workflowErrors(o) : [];
    for (const e of ownErrors) mine.push({ path: e.path ? `${p}.${e.path}` : p, message: WORKFLOW_MESSAGES[e.code] });
    if (o.entity !== undefined && (typeof o.entity !== 'string' || !/^[a-z0-9_]{1,50}$/.test(o.entity))) {
      mine.push({ path: `${p}.entity`, message: "type d'entité snake_case attendu" });
    }
    if (o.guard !== undefined) mine.push({ path: `${p}.guard`, message: 'garde à la racine ignorée par le moteur : la porter par une transition (transitions[].guard)' });
    for (const [t, j] of transitionsOf(o)) if (typeof t.guard === 'string') checkExpr(t.guard, `${p}.transitions[${j}].guard`, mine);
    const before = served?.pack === doc.pack ? served.objects?.find((x) => x?.kind === 'workflow' && x.code === o.code) : undefined;
    if (mine.length && before && isDeepStrictEqual(before, o)) {
      const from = `${served!.pack}@${served!.version}`;
      for (const e of mine) warnings.push({ path: e.path, message: `forme antérieure tolérée (inchangée depuis ${from}), à convertir : ${e.message}` });
      return;
    }
    errors.push(...mine);
    for (const k of Object.keys(o)) {
      if (!WORKFLOW_KEYS.includes(k) && k !== 'guard') warnings.push({ path: `${p}.${k}`, message: `propriété inconnue, ignorée par le moteur : ${k}` });
    }
    const r = resolved?.objects[key];
    if (!r || ownErrors.length) return;
    const resolvedErrors = workflowErrors(r);
    for (const e of resolvedErrors) errors.push({ path: `${key}.${e.path}`, message: `après résolution : ${WORKFLOW_MESSAGES[e.code]}` });
    if (resolvedErrors.length) return;
    warnings.push(...workflowGraphWarnings(r, key));
    if (!own) {
      warnings.push(...bypassWarnings(o, up, r, p));
    }
  });
  if (hasWorkflow && !WORKFLOW_LEVELS.includes(doc.level)) {
    warnings.push({ path: 'level', message: `workflow au niveau ${doc.level} : le dossier (12 §3) les réserve aux niveaux global et org (Q-PAR-WF-01)` });
  }
  return { errors, warnings };
}

/**
 * Phone block of a country pack (ENGINES.md §3): an invalid block is an error (refused at submission and
 * publication); a missing block is a warning (new OTP sign-ups of that country would be refused); a calling code
 * already owned by another published country pack is an error (the country of a number would be ambiguous).
 * `published` lists the published packs (any level; other versions of the same pack are ignored).
 */
export function countryPhoneIssues(doc: PackDoc, published: PackDoc[], served: PackDoc | null = null): { errors: ValidationIssue[]; warnings: ValidationIssue[] } {
  if (doc.level !== 'pays') return { errors: [], warnings: [] };
  if (doc.phone === undefined || doc.phone === null) {
    const lost = rollbackPhoneError(doc, served);
    if (lost) return { errors: [{ path: 'phone', message: lost }], warnings: [] };
    return { errors: [], warnings: [{ path: 'phone', message: 'aucun bloc phone : les inscriptions par SMS (OTP) de nouveaux numéros de ce pays seront refusées' }] };
  }
  const errors: ValidationIssue[] = phoneBlockErrors(doc.phone);
  const mine = countryPhoneOf(doc);
  if (mine) {
    const owners = published
      .filter((p) => p.level === 'pays' && p.pack !== doc.pack && countryPhoneOf(p)?.calling_code === mine.calling_code)
      .map((p) => p.pack);
    const unique = [...new Set(owners)].sort();
    if (unique.length) errors.push({ path: 'phone.calling_code', message: `indicatif +${mine.calling_code} déjà porté par ${unique.join(', ')}` });
  }
  return { errors, warnings: [] };
}

/**
 * Refusal reason when `next` (draft to publish, or version to roll back to) of a country pack has no valid phone
 * block while the served version `served` has one: the country would lose its calling code (contre-revue v7 B1).
 */
export function rollbackPhoneError(next: PackDoc, served: PackDoc | null): string | null {
  if (next.level !== 'pays' || !served || !countryPhoneOf(served) || countryPhoneOf(next)) return null;
  return `bloc phone obligatoire : la version servie ${served.pack}@${served.version} en porte un (indicatif +${countryPhoneOf(served)!.calling_code}) ; le reprendre dans cette version`;
}

/**
 * Time zone of a country pack (ENGINES.md §6): unknown to the runtime -> error; absent -> warning (business dates of
 * the country in the deployment's zone); absent while the served version has one -> error, at publication and
 * rollback alike (like `phone`).
 */
export function countryTimezoneIssues(doc: PackDoc, served: PackDoc | null): { errors: ValidationIssue[]; warnings: ValidationIssue[] } {
  if (doc.level !== 'pays') return { errors: [], warnings: [] };
  if (doc.timezone === undefined || doc.timezone === null) {
    const lost = rollbackTimezoneError(doc, served);
    if (lost) return { errors: [{ path: 'timezone', message: lost }], warnings: [] };
    return { errors: [], warnings: [{ path: 'timezone', message: 'aucun fuseau : les dates metier de ce pays suivront le fuseau du deploiement (TZ)' }] };
  }
  if (!isTimeZone(doc.timezone)) return { errors: [{ path: 'timezone', message: `fuseau inconnu : ${String(doc.timezone)} (nom IANA canonique attendu, ex. Region/Ville ; ni decalage ni abreviation)` }], warnings: [] };
  return { errors: [], warnings: [] };
}

/** Refusal reason when [next] (draft or rollback target) of a country pack has no valid timezone while [served] has one. */
export function rollbackTimezoneError(next: PackDoc, served: PackDoc | null): string | null {
  if (next.level !== 'pays' || !served || !isTimeZone(served.timezone) || isTimeZone(next.timezone)) return null;
  return `fuseau obligatoire : la version servie ${served.pack}@${served.version} en porte un (${served.timezone}) ; le reprendre dans cette version`;
}

export interface DiffEntry {
  op: '+' | '-' | '~';
  path: string;
  from?: unknown;
  to?: unknown;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function diffValues(a: unknown, b: unknown, path: string, out: DiffEntry[]): void {
  if (JSON.stringify(a) === JSON.stringify(b)) return;
  if (isObj(a) && isObj(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in a)) out.push({ op: '+', path: `${path}.${k}`, to: b[k] });
      else if (!(k in b)) out.push({ op: '-', path: `${path}.${k}`, from: a[k] });
      else diffValues(a[k], b[k], `${path}.${k}`, out);
    }
    return;
  }
  const coded = (l: unknown) => Array.isArray(l) && l.every((x) => isObj(x) && typeof x.code === 'string');
  if (coded(a) && coded(b)) {
    const la = a as Array<Record<string, unknown>>;
    const lb = b as Array<Record<string, unknown>>;
    for (const x of la) {
      const y = lb.find((e) => e.code === x.code);
      if (!y) out.push({ op: '-', path: `${path}.${String(x.code)}`, from: x });
      else diffValues(x, y, `${path}.${String(x.code)}`, out);
    }
    for (const y of lb) if (!la.some((e) => e.code === y.code)) out.push({ op: '+', path: `${path}.${String(y.code)}`, to: y });
    return;
  }
  out.push({ op: '~', path, from: a, to: b });
}

const DIFF_METADATA = ['speculations', 'entities', 'timezone', 'phone'];

/** Changes from `base` (published) to `next` (draft), by object key then property, then first-level metadata. */
export function diffPacks(base: PackDoc | null, next: PackDoc): DiffEntry[] {
  const out: DiffEntry[] = [];
  const index = (d: PackDoc | null) => new Map((d?.objects ?? []).map((o) => [objectKey(o), o]));
  const a = index(base);
  const b = index(next);
  for (const [k, o] of a) if (!b.has(k)) out.push({ op: '-', path: k, from: o });
  for (const [k, o] of b) {
    if (!a.has(k)) out.push({ op: '+', path: k, to: o });
    else diffValues(a.get(k), o, k, out);
  }
  diffValues(base?.i18n ?? {}, next.i18n ?? {}, 'i18n', out);
  // First-level metadata (ENGINES.md §4.5, §3, §6): speculations, entities, timezone, phone.
  for (const f of DIFF_METADATA) {
    const a = base?.[f];
    const b = next[f];
    if (a === undefined && b === undefined) continue;
    if (a === undefined) out.push({ op: '+', path: f, to: b });
    else if (b === undefined) out.push({ op: '-', path: f, from: a });
    else diffValues(a, b, f, out);
  }
  return out;
}
