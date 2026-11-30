import { isDeepStrictEqual } from 'util';
import { collectCalls, isKnownFunction, parse } from '../params/expr';
import { ExprError } from '../params/expr/errors';
import { objectKey, resolvePacks } from '../params/engine/resolution';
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
  'stock_item', 'reminder_plan', 'ussd_menu', 'i18n',
];
const POLICIES = ['libre', 'bornee', 'ajout_seulement', 'verrouillee'];
const FIELD_TYPES = ['text', 'integer', 'decimal', 'date', 'datetime', 'select', 'multiselect', 'boolean', 'photo', 'geo', 'rfid', 'qr', 'subject_ref', 'money', 'signature', 'computed'];

function checkExpr(expr: unknown, path: string, out: ValidationIssue[]): void {
  if (typeof expr !== 'string') {
    out.push({ path, message: 'expression attendue (chaîne)' });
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
    for (const prop of ['when', 'expr']) if (o[prop] !== undefined) checkExpr(o[prop], `${p}.${prop}`, out);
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
  // Override policies of upper levels (RG-PAR-01): refused at publication.
  for (const rej of resolved?.rejected.filter((x) => x.by_pack === `${doc.pack}@${doc.version}`) ?? []) {
    out.push({ path: `${rej.kind}:${rej.code}.${rej.property}`, message: `surcharge refusée (${rej.reason})` });
  }
  // Workflows (ENGINES.md §7.6): the engine's structural errors on the pack's own objects and on the resolved ones.
  const wf = workflowIssues(doc, resolved, upper, served);
  return { errors: [...out, ...wf.errors], warnings: wf.warnings };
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

const fromList = (t: Tr): string[] => (Array.isArray(t.from) ? t.from.filter((f): f is string => typeof f === 'string') : []);

/** States reachable from [start] (included) through [edges]. */
function reachable(start: string, edges: Tr[]): Set<string> {
  const seen = new Set([start]);
  const todo = [start];
  while (todo.length) {
    const s = todo.pop() as string;
    for (const e of edges) {
      if (typeof e.to !== 'string' || seen.has(e.to) || !fromList(e).includes(s)) continue;
      seen.add(e.to);
      todo.push(e.to);
    }
  }
  return seen;
}

const statesOf = (wf: unknown): string[] => {
  const s = (wf as { states?: unknown }).states;
  return Array.isArray(s) ? s.filter((x): x is string => typeof x === 'string') : [];
};

const ADVICE = 'pour une règle qui ne doit pas être contournée, le niveau supérieur déclare transitions en verrouillee (ENGINES.md §7.6)';

/**
 * Guards of the upper level that an override makes avoidable ("mandatory guard" rule, ENGINES.md §7.6; revue
 * v8-workflows M2, N1, then the reviewer's rule replacing the path heuristics). On the upper graph, a guard g (same text)
 * is mandatory from f to T when T is reachable from f, and no longer once the transitions guarded by g are removed.
 * Warning when the RESOLVED workflow, deprived of the transitions guarded by g, still reaches T from f: every
 * combination of added or changed transitions is covered (several steps, an upper unguarded continuation, another guard
 * of the path). Also: T not reachable from f above, but reached above through guarded transitions from other states,
 * and reachable from f in the resolved workflow without any of those guards. Cost: at most 200 guards x 100 states, one
 * graph walk each. An aid only: `transitions: verrouillee` above is the sole guarantee.
 */
function bypassWarnings(up: unknown, resolved: unknown, path: string): ValidationIssue[] {
  const above = transitionsOf(up).map(([t]) => t);
  const below = transitionsOf(resolved).map(([t]) => t);
  const states = [...new Set([...statesOf(up), ...statesOf(resolved)])];
  const guards = [...new Set(above.map((t) => t.guard).filter((g): g is string => typeof g === 'string'))];
  const out: ValidationIssue[] = [];
  const without = (edges: Tr[], gs: Set<string>) => edges.filter((t) => typeof t.guard !== 'string' || !gs.has(t.guard));
  const allGuards = new Set(guards);
  for (const f of states) {
    const reachAbove = reachable(f, above);
    const reported = new Set<string>();
    for (const g of guards) {
      const freeAbove = reachable(f, without(above, new Set([g])));
      const mandatory = [...reachAbove].filter((t) => !freeAbove.has(t));
      if (!mandatory.length) continue;
      const freeBelow = reachable(f, without(below, new Set([g])));
      const bypassed = mandatory.filter((t) => freeBelow.has(t));
      bypassed.forEach((t) => reported.add(t));
      if (bypassed.length) {
        out.push({ path, message: `garde « ${g} » contournée : depuis ${f}, ${bypassed.join(', ')} reste atteignable sans elle, alors que le niveau supérieur l'exige ; ${ADVICE}` });
      }
    }
    // Every upper path from f to T crosses SOME guard (none mandatory alone: several guarded paths), and the resolved
    // workflow reaches T from f without any upper guard (U(f) / A(f) rule of the architect).
    const freeAboveAll = reachable(f, without(above, allGuards));
    const freeBelowAll = reachable(f, without(below, allGuards));
    const anyGuard = [...reachAbove].filter((t) => !freeAboveAll.has(t) && !reported.has(t) && freeBelowAll.has(t));
    if (anyGuard.length) {
      out.push({ path, message: `gardes contournées : depuis ${f}, ${anyGuard.join(', ')} reste atteignable sans aucune garde, alors que chaque chemin du niveau supérieur en franchit une ; ${ADVICE}` });
    }
    // Targets the upper level does not reach from f, but reaches through guarded transitions from other states.
    for (const t of states) {
      if (reachAbove.has(t)) continue;
      const into = new Set(above.filter((x) => x.to === t && typeof x.guard === 'string').map((x) => x.guard as string));
      if (!into.size || !reachable(f, without(below, into)).has(t)) continue;
      out.push({ path, message: `garde contournée : depuis ${f}, ${t} devient atteignable sans les gardes qui seules y mènent au niveau supérieur (« ${[...into].join(' », « ')} ») ; ${ADVICE}` });
    }
  }
  return out;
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
    if (!own) warnings.push(...bypassWarnings(up, r, p));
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
