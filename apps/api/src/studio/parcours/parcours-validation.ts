/**
 * Studio checks of a breeding path ("parcours", packages/params/ENGINES.md §9.14, D-17 P-5, P-12, P-13, ADR-023), TS only.
 * Blocking errors on top of the engine's structure rules (§9.2), on the document RESOLVED (organisation overlay, §9.3) in every
 * resolution stack checked (global.core + filiere + pays [+ org]); warnings never block.
 *
 *  - SEC-PARC-20 limits (canonical content <= 256 KiB, JSON depth <= 8, texts and keys <= 2 000 characters, finite numbers)
 *    and SEC-PARC-19 forbidden keys (`__proto__`, `constructor`, `prototype`), checked FIRST on the raw document in one
 *    linear walk. Every one of them is fatal: when one fails, nothing else (schema patterns, reference checks, text scans)
 *    reads the document, so no regular expression ever runs on a text longer than 2 000 characters (no ReDoS).
 *  - Input schema packages/params/schemas/parcours.schema.json (draft 2020-12: closed objects, so no expression, no
 *    `when`, https URLs only, integer amounts in minor units per ISO 4217 currency).
 *  - References to the stack: species profile, production type, speculation, disease, input (stock_item), kpi object,
 *    checklist, currency.
 *  - Sources: every cited source exists; every field named in `field_sources` exists on its element; every SANITARY value
 *    (window, late limit, withdrawal periods, sanitary parameter bounds) cites its own source or is marked `a_valider`
 *    (SEC-PARC-22, SEC-PARC-36: "une fenetre cite sa source ou porte estimation").
 *  - Mandatory protocols of the stack (D-17 P-12, revue v2 point 6): for every disease covered by a `vaccination_protocol`
 *    `mandatory: true` applicable to the subject (species, production type), a step of the path may be neither declared
 *    non critical, nor spaced more than the protocol (intervals, recurrence), nor removed, delayed or widened against the
 *    served version. No disease and no species is named here: everything is read from the stack.
 *  - Critical antimicrobials: an input that the stack marks `critical_antimicrobial: true` (set by the country pack, never by
 *    the code) cannot be scheduled by the path (a scheduled step or ration is routine preventive use, SEC-PARC-22).
 *  - A global path declares explicit override policies on phases, tasks, health_steps, biosecurity, params.
 *  - `a_valider` marks (SEC-PARC-24): listed in `markers`; blocking for validation and publication only.
 * Warnings: step of a disease already covered by a national protocol (reminders of §2 already sent), overlay whose base is no
 * longer served, text that looks like a phone number or an e-mail address (SEC-PARC-17), missing English label, missing
 * difficulty (D-17 P-13), frequent external reminders (capped at 2 per farm and per day, D-17 P-12).
 *
 * `taskTrackingPolicyIssues` checks a `task_tracking_policy` pack object (D-17 P-12 quotas, SEC-PARC-37).
 * Never throws on a malformed document: every problem is an issue.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { canonicalJson } from '../../common/keys.service';
import { defaultPacksDir } from '../../params/engine/packs-loader';
import { parcoursErrors, ParcoursDoc, resolveParcours } from '../../params/engine/parcours';
import { objectsOfKind, resolvePacks } from '../../params/engine/resolution';
import { PackDoc, Resolved } from '../../params/engine/types';
import { SchemaValidator } from './json-schema';

/** SEC-PARC-20 (Q-PARC-SEC-10). */
export const PARCOURS_LIMITS = { canonical_bytes: 256 * 1024, depth: 8, text_chars: 2000 } as const;
/** SEC-PARC-19. */
export const FORBIDDEN_KEYS: readonly string[] = ['__proto__', 'constructor', 'prototype'];
/** Language of the interface (CLAUDE.md): a label missing in it blocks; English is a warning. */
const MAIN_LANGUAGE = 'fr';
const SECOND_LANGUAGE = 'en';
/** Lists whose elements carry `code`, `sources`, `field_sources`, `a_valider` (schema). */
const ELEMENT_LISTS = ['phases', 'tasks', 'health_steps', 'feeding', 'biosecurity', 'kpis', 'alerts', 'params', 'budget_lines', 'milestones'] as const;
/** A global path must declare its policy on these lists (§9.14, ADR-023 point 5). */
export const REQUIRED_POLICIES: readonly string[] = ['phases', 'tasks', 'health_steps', 'biosecurity', 'params'];
const POLICIES = ['libre', 'bornee', 'ajout_seulement', 'verrouillee'];
/** Sanitary values that need their own source (or an `a_valider` mark), by list (SEC-PARC-22, 36). */
const SANITARY_FIELDS: Record<string, readonly string[]> = {
  health_steps: ['window', 'late_limit_days', 'withdrawal_meat_days', 'withdrawal_eggs_days', 'withdrawal_milk_days', 'withdrawal_meat_degree_days'],
  tasks: ['window', 'late_limit_days'],
  params: ['default', 'min', 'max'],
};
/** Recurring external reminders at least this frequent hit the daily quota (D-17 P-12: 2 per farm and per day). */
const FREQUENT_EXTERNAL_DAYS = 2;

export type ParcoursPurpose = 'brouillon' | 'soumission' | 'validation' | 'publication';

export interface ParcoursCheck {
  /** Dotted path in the candidate document (`health_steps[2].window`), '' for the document. */
  path: string;
  /** Stable code (engine codes of §9.2, or the studio codes below). */
  code: string;
  /** Plain French for the console. */
  message: string;
}

export interface ParcoursStack {
  /** Shown in the messages (`pays.CM`, `org:<code>`...). */
  name: string;
  packs: PackDoc[];
}

export interface ParcoursValidationInput {
  doc: unknown;
  purpose: ParcoursPurpose;
  /** Resolution stacks in which the path will be served (one per country, plus the organisation's when relevant). */
  stacks: ParcoursStack[];
  /** Organisation overlay (`base`): the served global path it applies to. */
  global?: unknown;
  /** Served version of the same path (complete document): mandatory steps may not be removed, delayed or widened. */
  served?: unknown;
  /** Codes of the paths the caller knows (served or in the same import): a child path must be one of them. Required for
   *  validation and publication. */
  knownParcours?: ReadonlySet<string>;
}

export interface ParcoursValidationResult {
  errors: ParcoursCheck[];
  warnings: ParcoursCheck[];
  /** Paths of the `a_valider` marks of the candidate (`''` = the document itself). */
  markers: string[];
  /** Same marks with their list and element code (`list: null, code: null` = the document), the stable reference. */
  marked: MarkerRef[];
  /** The document the farms would read (overlay resolved on its global), null when the limits or the base fail. */
  resolved: Record<string, unknown> | null;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isInt = (v: unknown): v is number => Number.isInteger(v);
const own = (o: Obj, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
const at = (path: string, k: string | number): string => (typeof k === 'number' ? `${path}[${k}]` : path ? `${path}.${k}` : k);

let schemaValidator: SchemaValidator | null = null;

/** Location of the input schema (monorepo layout, or PARCOURS_SCHEMA). */
export function parcoursSchemaPath(): string {
  return process.env.PARCOURS_SCHEMA || resolve(defaultPacksDir(), '../schemas/parcours.schema.json');
}

function parcoursSchema(): SchemaValidator {
  if (!schemaValidator) schemaValidator = new SchemaValidator(JSON.parse(readFileSync(parcoursSchemaPath(), 'utf8')) as Obj);
  return schemaValidator;
}

// ---- SEC-PARC-19, 20: raw limits ------------------------------------------------------------------------------------------

const tooLong = (v: string): boolean => v.length > PARCOURS_LIMITS.text_chars && (v.length > 2 * PARCOURS_LIMITS.text_chars || [...v].length > PARCOURS_LIMITS.text_chars);

/**
 * Limits of the raw document (one linear walk). Every issue is fatal (text or key too long, forbidden key, depth, size, non
 * finite number) and stops the validation: nothing else reads a document that could be a denial of service (ReDoS on a long
 * text, huge document) or a prototype pollution.
 */
export function parcoursLimitIssues(doc: unknown): { fatal: ParcoursCheck[] } {
  const fatal: ParcoursCheck[] = [];
  let deep = false;
  const textIssue = (path: string, what: string): ParcoursCheck => ({ path, code: 'texte_trop_long', message: `${what} de plus de ${PARCOURS_LIMITS.text_chars} caracteres` });
  const walk = (v: unknown, path: string, depth: number): void => {
    if (typeof v === 'string') {
      if (tooLong(v)) fatal.push(textIssue(path, 'texte'));
      return;
    }
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) fatal.push({ path, code: 'nombre_invalide', message: 'nombre fini attendu' });
      return;
    }
    if (typeof v !== 'object' || v === null) return;
    if (depth > PARCOURS_LIMITS.depth) {
      if (!deep) fatal.push({ path, code: 'profondeur', message: `document trop imbrique : ${PARCOURS_LIMITS.depth} niveaux au plus` });
      deep = true;
      return;
    }
    if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, at(path, i), depth + 1));
      return;
    }
    for (const k of Object.keys(v)) {
      if (tooLong(k)) {
        fatal.push(textIssue(path, 'cle'));
        continue;
      }
      if (FORBIDDEN_KEYS.includes(k)) {
        fatal.push({ path: at(path, k), code: 'cle_interdite', message: `cle interdite : ${k}` });
        continue;
      }
      walk((v as Obj)[k], at(path, k), depth + 1);
    }
  };
  walk(doc, '', 1);
  if (!fatal.length) {
    const bytes = Buffer.byteLength(canonicalJson(doc), 'utf8');
    if (bytes > PARCOURS_LIMITS.canonical_bytes) {
      fatal.push({ path: '', code: 'taille', message: `contenu de ${bytes} octets, ${PARCOURS_LIMITS.canonical_bytes} au plus (256 Kio)` });
    }
  }
  return { fatal };
}

// ---- engine and resolution ------------------------------------------------------------------------------------------------

const ENGINE_MESSAGE = 'regle de structure du parcours non respectee (ENGINES.md §9.2)';
const ENGINE_MESSAGES: Record<string, string> = {
  duration_invalid: 'duree invalide (1 a 3 650 jours)',
  lead_days_invalid: 'jours de preparation invalides (0 a 90)',
  phases_invalid: 'liste de phases invalide (1 a 60)',
  phase_gap: 'les phases doivent se suivre sans trou ni chevauchement',
  phase_end: 'la derniere phase doit finir au dernier jour du parcours',
  task_day_outside_phase: 'le jour de la tache sort de sa phase',
  task_window_adjust_forbidden: 'une tache critique ou sanitaire ne peut pas avoir de fenetre ajustable par la ferme',
  param_sanitary_adjustable: 'un parametre sanitaire ne peut pas etre ajustable par la ferme (SEC-PARC-26)',
  start_adjust_invalid: 'bornes de la date de demarrage invalides (30 jours avant, 90 apres au plus, D-17 P-12)',
};

function engineChecks(doc: unknown): ParcoursCheck[] {
  return parcoursErrors(doc).map((e) => ({ path: e.path, code: e.code, message: ENGINE_MESSAGES[e.code] ?? `${ENGINE_MESSAGE} : ${e.code}` }));
}

const REJECT_MESSAGES: Record<string, string> = {
  verrouillee: 'surcharge refusee : valeur verrouillee par le parcours global',
  ajout_seulement: 'surcharge refusee : la liste accepte seulement des ajouts',
  bornee: 'surcharge refusee : hors des bornes du parcours global',
  desserrement: 'surcharge refusee : elle affaiblirait une regle sanitaire ou un verrou (SEC-PARC-36, 41)',
  inconnu: 'verrou refuse : parametre inconnu du parcours global',
};

// ---- stack ----------------------------------------------------------------------------------------------------------------

interface StackView {
  name: string;
  resolved: Resolved;
  codes: (kind: string) => Set<string>;
  speculations: Set<string>;
  countryCurrencies: string[];
}

function stackView(stack: ParcoursStack): StackView {
  const resolved = resolvePacks(stack.packs);
  const cache = new Map<string, Set<string>>();
  const speculations = new Set<string>();
  const countryCurrencies: string[] = [];
  for (const p of stack.packs) {
    if (p.level === 'filiere' && Array.isArray(p.speculations)) for (const s of p.speculations) if (isStr(s)) speculations.add(s);
    if (p.level === 'pays' && isStr(p.currency)) countryCurrencies.push(p.currency);
  }
  return {
    name: stack.name,
    resolved,
    speculations,
    countryCurrencies,
    codes: (kind) => {
      let s = cache.get(kind);
      if (!s) {
        s = new Set(objectsOfKind(resolved, kind).map((o) => o.code));
        cache.set(kind, s);
      }
      return s;
    },
  };
}

const speciesOf = (o: Obj): string[] => (Array.isArray(o.species) ? o.species.filter(isStr) : isStr(o.species) ? [o.species] : []);

/** Mandatory protocols of the stack applicable to the subject: disease -> offsets of its steps and recurrence. */
interface MandatoryRule {
  protocol: string;
  offsets: number[];
  every: number | null;
}

function mandatoryRules(view: StackView, species: unknown, productionType: unknown): Map<string, MandatoryRule[]> {
  const rules = new Map<string, MandatoryRule[]>();
  for (const p of objectsOfKind(view.resolved, 'vaccination_protocol') as unknown as Obj[]) {
    if (p.mandatory !== true || !isStr(species) || !speciesOf(p).includes(species)) continue;
    if (isStr(p.production_type) && p.production_type !== productionType) continue;
    const diseases = new Set<string>();
    for (const s of list(p.steps)) if (isStr(s.disease)) diseases.add(s.disease);
    const rec = isObj(p.recurring) ? p.recurring : null;
    if (rec && isStr(rec.disease)) diseases.add(rec.disease);
    for (const d of diseases) {
      const offsets = list(p.steps)
        .filter((s) => s.disease === d && isInt(s.offset_days))
        .map((s) => s.offset_days as number)
        .sort((a, b) => a - b);
      const every = rec && rec.disease === d && isInt(rec.every_days) ? (rec.every_days as number) : null;
      rules.set(d, [...(rules.get(d) ?? []), { protocol: String(p.code), offsets, every }]);
    }
  }
  return rules;
}

/** Diseases of every protocol of the stack applicable to the subject (mandatory or not): warning "deja couverte". */
function coveredDiseases(view: StackView, species: unknown, productionType: unknown): Set<string> {
  const out = new Set<string>();
  for (const p of objectsOfKind(view.resolved, 'vaccination_protocol') as unknown as Obj[]) {
    if (!isStr(species) || !speciesOf(p).includes(species)) continue;
    if (isStr(p.production_type) && p.production_type !== productionType) continue;
    for (const s of list(p.steps)) if (isStr(s.disease)) out.add(s.disease);
    if (isObj(p.recurring) && isStr(p.recurring.disease)) out.add(p.recurring.disease);
  }
  return out;
}

function stackChecks(doc: Obj, view: StackView, errors: ParcoursCheck[], warnings: ParcoursCheck[]): void {
  const where = ` (pile ${view.name})`;
  const subject = isObj(doc.subject) ? doc.subject : {};
  const species = subject.species;
  const ref = (path: string, kind: string, code: unknown, errCode: string, what: string): void => {
    if (isStr(code) && !view.codes(kind).has(code)) errors.push({ path, code: errCode, message: `${what} inconnu(e) de la pile : ${code}${where}` });
  };
  ref('subject.species', 'species_profile', species, 'espece_inconnue', 'espece');
  ref('production_type', 'production_type', doc.production_type, 'type_production_inconnu', 'type de production');
  if (isStr(doc.speculation) && !view.speculations.has(doc.speculation)) {
    errors.push({ path: 'speculation', code: 'speculation_inconnue', message: `speculation d'aucun pack filiere de la pile : ${doc.speculation}${where}` });
  }
  const diseases = new Map((objectsOfKind(view.resolved, 'disease') as unknown as Obj[]).map((d) => [String(d.code), d]));
  const inputs = new Map((objectsOfKind(view.resolved, 'stock_item') as unknown as Obj[]).map((d) => [String(d.code), d]));
  list(doc.health_steps).forEach((s, i) => {
    const p = at('health_steps', i);
    ref(at(p, 'disease'), 'disease', s.disease, 'maladie_inconnue', 'maladie');
    const d = isStr(s.disease) ? diseases.get(s.disease) : undefined;
    if (d && isStr(species) && speciesOf(d).length && !speciesOf(d).includes(species)) {
      warnings.push({ path: at(p, 'disease'), code: 'maladie_autre_espece', message: `la maladie ${String(s.disease)} ne vise pas l'espece ${species}${where}` });
    }
    ref(at(p, 'stock_item'), 'stock_item', s.stock_item, 'intrant_inconnu', 'intrant');
  });
  list(doc.feeding).forEach((f, i) => ref(at(at('feeding', i), 'stock_item'), 'stock_item', f.stock_item, 'intrant_inconnu', 'intrant'));
  list(doc.kpis).forEach((k, i) => ref(at(at('kpis', i), 'kpi'), 'kpi', k.kpi, 'indicateur_inconnu', 'indicateur'));
  list(doc.biosecurity).forEach((b, i) => ref(at(at('biosecurity', i), 'checklist'), 'checklist', b.checklist, 'checklist_inconnue', 'liste de controle'));

  // Critical antimicrobials (list of the country pack, never of the code): a scheduled use is routine preventive use.
  const scheduled: Array<[string, unknown]> = [
    ...list(doc.health_steps).map((s, i): [string, unknown] => [at(at('health_steps', i), 'stock_item'), s.stock_item]),
    ...list(doc.feeding).map((f, i): [string, unknown] => [at(at('feeding', i), 'stock_item'), f.stock_item]),
  ];
  for (const [path, code] of scheduled) {
    if (isStr(code) && inputs.get(code)?.critical_antimicrobial === true) {
      errors.push({ path, code: 'antimicrobien_critique_preventif', message: `antimicrobien classe critique par la pile, interdit en usage preventif programme : ${code}${where} (SEC-PARC-22)` });
    }
  }

  // Currencies: known to the stack; the country's currency present (otherwise the budget has no price for it).
  const currencies = view.codes('currency');
  list(doc.params).forEach((pm, i) => {
    if (pm.type !== 'money' || !isObj(pm.by_currency)) return;
    for (const c of Object.keys(pm.by_currency)) {
      if (!currencies.has(c)) errors.push({ path: at(at(at('params', i), 'by_currency'), c), code: 'devise_inconnue', message: `devise inconnue de la pile : ${c}${where}` });
    }
    for (const c of view.countryCurrencies) {
      if (!own(pm.by_currency, c)) warnings.push({ path: at(at('params', i), 'by_currency'), code: 'devise_pays_absente', message: `aucun prix en ${c} : le budget de ces fermes restera incomplet${where}` });
    }
  });

  // Mandatory protocols (D-17 P-12): never non critical, never spaced more than the protocol.
  const rules = mandatoryRules(view, species, doc.production_type);
  const covered = coveredDiseases(view, species, doc.production_type);
  const steps = list(doc.health_steps).map((s, i) => ({ s, i }));
  for (const { s, i } of steps) {
    if (!isStr(s.disease)) continue;
    if (rules.has(s.disease) && s.critical === false) {
      errors.push({ path: at(at('health_steps', i), 'critical'), code: 'obligatoire_non_critique', message: `etape d'une maladie a protocole obligatoire du pays : toujours critique${where} (D-17 P-12)` });
    }
    if (covered.has(s.disease)) {
      warnings.push({ path: at('health_steps', i), code: 'deja_couverte', message: `maladie deja couverte par un protocole national applicable : ses rappels sont deja envoyes, eviter le doublon${where}` });
    }
  }
  for (const [disease, protocols] of rules) {
    const mine = steps.filter(({ s }) => s.disease === disease && isInt(s.offset_days)).sort((a, b) => (a.s.offset_days as number) - (b.s.offset_days as number) || a.i - b.i);
    for (const rule of protocols) {
      const gaps = rule.offsets.slice(1).map((o, k) => o - rule.offsets[k]);
      for (let k = 1; k < mine.length; k++) {
        const gap = (mine[k].s.offset_days as number) - (mine[k - 1].s.offset_days as number);
        const limit = k - 1 < gaps.length ? gaps[k - 1] : rule.every;
        if (limit !== null && gap > limit) {
          errors.push({
            path: at(at('health_steps', mine[k].i), 'offset_days'),
            code: 'obligatoire_espacee',
            message: `etape espacee de ${gap} jours, le protocole obligatoire ${rule.protocol} en prevoit ${limit} au plus${where}`,
          });
        }
      }
    }
  }
}

// ---- sources and marks ------------------------------------------------------------------------------------------------------

function sourceChecks(doc: Obj, errors: ParcoursCheck[]): void {
  const known = new Set(list(doc.sources).map((s) => s.code).filter(isStr));
  const cite = (path: string, refs: unknown): void => {
    if (!Array.isArray(refs)) return;
    refs.forEach((r, k) => {
      if (isStr(r) && !known.has(r)) errors.push({ path: at(path, k), code: 'source_inconnue', message: `source citee absente de la liste des sources : ${r}` });
    });
  };
  for (const name of ELEMENT_LISTS) {
    list(doc[name]).forEach((el, i) => {
      const p = at(name, i);
      cite(at(p, 'sources'), el.sources);
      const fs = isObj(el.field_sources) ? el.field_sources : {};
      for (const [field, refs] of Object.entries(fs)) {
        if (!own(el, field)) errors.push({ path: at(at(p, 'field_sources'), field), code: 'source_champ_inconnu', message: `source d'une valeur absente de l'element : ${field}` });
        cite(at(at(p, 'field_sources'), field), refs);
      }
      const sanitary = name === 'health_steps' || (name === 'tasks' && el.sanitary === true) || (name === 'params' && el.sanitary === true);
      if (!sanitary || el.a_valider === true) return;
      for (const field of SANITARY_FIELDS[name] ?? []) {
        if (own(el, field) && !(Array.isArray(fs[field]) && (fs[field] as unknown[]).length > 0)) {
          errors.push({ path: at(p, field), code: 'valeur_sanitaire_non_sourcee', message: `valeur sanitaire sans source propre : citer la source de « ${field} » ou garder la marque « a valider » (SEC-PARC-22, 36)` });
        }
      }
    });
  }
}

/** An `a_valider` mark: dotted path, list and element code (both null for the document-level mark). */
export interface MarkerRef {
  path: string;
  list: string | null;
  code: string | null;
}

/** The `a_valider: true` marks of [doc] (document, elements of its lists), in document order. */
export function parcoursMarkerRefs(doc: unknown): MarkerRef[] {
  if (!isObj(doc)) return [];
  const out: MarkerRef[] = doc.a_valider === true ? [{ path: '', list: null, code: null }] : [];
  for (const name of ELEMENT_LISTS) {
    list(doc[name]).forEach((el, i) => {
      if (el.a_valider === true) out.push({ path: at(name, i), list: name, code: isStr(el.code) ? el.code : null });
    });
  }
  return out;
}

/** Paths of the `a_valider: true` marks of [doc]. */
export function parcoursMarkers(doc: unknown): string[] {
  return parcoursMarkerRefs(doc).map((m) => m.path);
}

/**
 * Marks of [prev] lifted in [next] (SEC-PARC-23: only an attested expert's validation lifts a mark; the studio API answers
 * 422 to anyone else). Compared by list and element CODE, never by index (a reordering lifts nothing): a mark is lifted when
 * its element still exists in [next] (same list, same code) without the mark, or for the document-level mark when [next] no
 * longer carries it. An element removed from [next] is not a lifted mark (its removal is an edit, journalled as such);
 * marked elements without a readable code are compared by index as a last resort.
 */
export function removedMarkers(prev: unknown, next: unknown): MarkerRef[] {
  const out: MarkerRef[] = [];
  if (!isObj(prev)) return out;
  const n = isObj(next) ? next : {};
  for (const m of parcoursMarkerRefs(prev)) {
    if (m.list === null) {
      if (n.a_valider !== true) out.push(m);
      continue;
    }
    const items = list(n[m.list]);
    const same = m.code !== null ? items.find((el) => el.code === m.code) : items[Number(/\[(\d+)\]$/.exec(m.path)?.[1])];
    if (same && same.a_valider !== true) out.push(m);
  }
  return out;
}

function labelChecks(doc: Obj, views: StackView[], errors: ParcoursCheck[], warnings: ParcoursCheck[]): void {
  const keys: Array<[string, unknown]> = [
    ['title_key', doc.title_key],
    ['summary_key', doc.summary_key],
    ['anchor.label_key', isObj(doc.anchor) ? doc.anchor.label_key : undefined],
  ];
  for (const name of ELEMENT_LISTS) {
    list(doc[name]).forEach((el, i) => {
      for (const k of ['label_key', 'goal_key', 'note_key']) if (own(el, k)) keys.push([at(at(name, i), k), el[k]]);
      if (isObj(el.measure) && own(el.measure, 'label_key')) keys.push([at(at(at(name, i), 'measure'), 'label_key'), el.measure.label_key]);
    });
  }
  const i18n = isObj(doc.i18n) ? doc.i18n : {};
  const has = (lang: string, k: string): boolean => (isObj(i18n[lang]) && own(i18n[lang] as Obj, k)) || views.some((v) => own(v.resolved.i18n[lang] ?? {}, k));
  const missingSecond: string[] = [];
  for (const [path, k] of keys) {
    if (!isStr(k)) continue;
    if (!has(MAIN_LANGUAGE, k)) errors.push({ path, code: 'libelle_manquant', message: `libelle « ${k} » absent en ${MAIN_LANGUAGE}` });
    if (!has(SECOND_LANGUAGE, k)) missingSecond.push(k);
  }
  if (missingSecond.length) {
    warnings.push({ path: 'i18n', code: 'libelle_anglais_manquant', message: `${missingSecond.length} libelle(s) sans traduction ${SECOND_LANGUAGE} (ex. ${missingSecond[0]})` });
  }
}

// SEC-PARC-17: plain-text fields only; source URLs are never shown as text.
// Linear: the text (<= 2 000 characters, limits above) is cut into whitespace-separated tokens, each tested by an ANCHORED
// pattern without nested quantifiers, and only when it is at most 254 characters long (RFC 5321 address length); a phone
// number is a run of digits read once, character by character, with single separators.
const EMAIL_TOKEN = /^[^\s@]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){0,8}\.[a-z]{2,24}$/iu;
const TOKEN_MAX = 254;
const PHONE_DIGITS = 8;

export function looksLikeEmail(text: string): boolean {
  if (!text.includes('@')) return false;
  for (const raw of text.split(/\s+/u)) {
    if (raw.length > TOKEN_MAX + 8 || !raw.includes('@')) continue;
    const token = raw.replace(/^[(<«"']+/u, '').replace(/[)>»"'.,;:!?]+$/u, '');
    if (token.length <= TOKEN_MAX && EMAIL_TOKEN.test(token)) return true;
  }
  return false;
}

export function looksLikePhone(text: string): boolean {
  let digits = 0;
  let afterSeparator = false;
  for (const ch of text) {
    if (ch >= '0' && ch <= '9') {
      digits += 1;
      afterSeparator = false;
      if (digits >= PHONE_DIGITS) return true;
    } else if ((ch === ' ' || ch === '.' || ch === '-') && digits > 0 && !afterSeparator) {
      afterSeparator = true;
    } else {
      digits = 0;
      afterSeparator = false;
    }
  }
  return false;
}

function personalDataWarnings(doc: unknown, warnings: ParcoursCheck[]): void {
  const walk = (v: unknown, path: string, key: string): void => {
    if (isStr(v)) {
      if (key === 'url' || /^\d{4}-\d{2}-\d{2}$/.test(v)) return;
      if (looksLikeEmail(v) || looksLikePhone(v)) warnings.push({ path, code: 'donnee_personnelle', message: 'ce texte ressemble a un numero de telephone ou a une adresse e-mail : aucune donnee personnelle dans un parcours (SEC-PARC-17)' });
      return;
    }
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, at(path, i), key));
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) walk(x, at(path, k), k);
  };
  walk(doc, '', '');
}

function servedChecks(doc: Obj, served: Obj, views: StackView[], errors: ParcoursCheck[]): void {
  const species = isObj(doc.subject) ? doc.subject.species : undefined;
  const mandatory = new Set<string>();
  for (const v of views) for (const d of mandatoryRules(v, species, doc.production_type).keys()) mandatory.add(d);
  const mine = new Map(list(doc.health_steps).map((s, i) => [s.code, { s, i }]));
  for (const old of list(served.health_steps)) {
    if (!isStr(old.disease) || !mandatory.has(old.disease)) continue;
    const cur = mine.get(old.code);
    if (!cur) {
      errors.push({ path: 'health_steps', code: 'obligatoire_retiree', message: `etape ${String(old.code)} d'une maladie a protocole obligatoire retiree depuis la version servie` });
      continue;
    }
    const p = at('health_steps', cur.i);
    if (isInt(old.offset_days) && isInt(cur.s.offset_days) && cur.s.offset_days > old.offset_days) {
      errors.push({ path: at(p, 'offset_days'), code: 'obligatoire_espacee', message: `etape ${String(old.code)} retardee depuis la version servie (jour ${old.offset_days} -> ${cur.s.offset_days})` });
    }
    const ow = isObj(old.window) ? old.window : { before_days: 0, after_days: 0 };
    const nw = isObj(cur.s.window) ? cur.s.window : { before_days: 0, after_days: 0 };
    if (Number(nw.before_days) > Number(ow.before_days) || Number(nw.after_days) > Number(ow.after_days)) {
      errors.push({ path: at(p, 'window'), code: 'obligatoire_fenetre_elargie', message: `fenetre de l'etape ${String(old.code)} elargie depuis la version servie` });
    }
    if (isInt(old.late_limit_days) && !(isInt(cur.s.late_limit_days) && cur.s.late_limit_days <= old.late_limit_days)) {
      errors.push({ path: at(p, 'late_limit_days'), code: 'obligatoire_fenetre_elargie', message: `limite de retard de l'etape ${String(old.code)} relachee depuis la version servie` });
    }
  }
}

function dedupe(issues: ParcoursCheck[]): ParcoursCheck[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = `${i.path}\u0000${i.code}\u0000${i.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Studio validation of a path (ENGINES.md §9.14). */
export function validateParcours(input: ParcoursValidationInput): ParcoursValidationResult {
  const errors: ParcoursCheck[] = [];
  const warnings: ParcoursCheck[] = [];
  const doc = input.doc;
  if (!isObj(doc)) return { errors: [{ path: '', code: 'not_object', message: 'document JSON (objet) attendu' }], warnings, markers: [], marked: [], resolved: null };
  const limits = parcoursLimitIssues(doc);
  if (limits.fatal.length) return { errors: limits.fatal, warnings, markers: [], marked: [], resolved: null };
  for (const e of parcoursSchema().errors(doc)) errors.push({ path: e.path, code: 'schema', message: e.message });
  if (isObj(doc.override)) {
    for (const [k, pol] of Object.entries(doc.override)) {
      if (!isObj(pol) || !POLICIES.includes(pol.policy as string)) errors.push({ path: at('override', k), code: 'politique_inconnue', message: `politique de surcharge inconnue (${POLICIES.join(', ')})` });
    }
  }
  const marked = parcoursMarkerRefs(doc);
  const markers = marked.map((m) => m.path);
  if (input.purpose === 'validation' || input.purpose === 'publication') {
    for (const m of markers) errors.push({ path: m, code: 'a_valider', message: 'contenu marque « a valider » : seul un expert atteste peut lever la marque avant validation et publication (SEC-PARC-23, 24)' });
  }

  // The document the farms read: an overlay is resolved on its served global first (§9.3).
  let resolved: Obj = doc;
  if (own(doc, 'base')) {
    const limitsOfGlobal = isObj(input.global) ? parcoursLimitIssues(input.global).fatal : [];
    if (!isObj(input.global) || limitsOfGlobal.length || parcoursErrors(input.global).length) {
      errors.push({ path: 'base', code: 'base_absente', message: 'parcours global de base absent ou invalide : la surcharge ne peut pas etre controlee' });
      return { errors: dedupe(errors), warnings, markers, marked, resolved: null };
    }
    const r = resolveParcours(input.global as unknown as ParcoursDoc, doc);
    if (r.base_incompatible) {
      warnings.push({ path: 'base', code: 'base_non_servie', message: 'la base de cette surcharge n\'est plus servie : les fermes recoivent le parcours global seul' });
    }
    for (const rej of r.rejected) errors.push({ path: rej.property, code: 'surcharge_refusee', message: REJECT_MESSAGES[rej.reason] ?? `surcharge refusee (${rej.reason})` });
    resolved = r.doc as unknown as Obj;
  } else if (doc.level === 'global') {
    const override = isObj(doc.override) ? doc.override : {};
    for (const k of REQUIRED_POLICIES) {
      if (!own(override, k)) errors.push({ path: at('override', k), code: 'politique_manquante', message: `politique de surcharge explicite attendue sur ${k} (parcours global, ADR-023 point 5)` });
    }
  }
  errors.push(...engineChecks(resolved));
  sourceChecks(resolved, errors);

  if (!input.stacks.length) errors.push({ path: '', code: 'pile_absente', message: 'aucune pile de resolution : les references a la pile ne peuvent pas etre controlees' });
  if ((input.purpose === 'validation' || input.purpose === 'publication') && !input.knownParcours) {
    errors.push({ path: '', code: 'parcours_connus_absents', message: 'liste des parcours connus absente : les parcours enfants ne peuvent pas etre controles' });
  }
  const views: StackView[] = [];
  for (const stack of input.stacks) {
    try {
      views.push(stackView(stack));
    } catch (e) {
      errors.push({ path: '', code: 'pile_irresolvable', message: `pile ${stack.name} impossible a resoudre : ${(e as Error).message}` });
    }
  }
  for (const v of views) stackChecks(resolved, v, errors, warnings);
  if (isObj(input.served)) servedChecks(resolved, input.served, views, errors);
  labelChecks(resolved, views, errors, warnings);
  const milestones = new Set(list(resolved.milestones).map((m) => m.code));
  list(resolved.child_parcours).forEach((c, i) => {
    const p = at('child_parcours', i);
    if (!milestones.has(c.milestone)) errors.push({ path: at(p, 'milestone'), code: 'jalon_inconnu', message: `jalon absent du parcours : ${String(c.milestone)}` });
    if (input.knownParcours && isStr(c.parcours) && !input.knownParcours.has(c.parcours)) {
      errors.push({ path: at(p, 'parcours'), code: 'parcours_enfant_inconnu', message: `parcours enfant inconnu : ${c.parcours}` });
    }
  });

  if (!own(doc, 'base') && !own(doc, 'difficulte')) {
    warnings.push({ path: 'difficulte', code: 'difficulte_absente', message: 'difficulte non renseignee (facile, moyen, exigeant) : le catalogue ne l\'affichera pas (D-17 P-13)' });
  }
  list(resolved.tasks).forEach((t, i) => {
    const rem = isObj(t.reminder) ? t.reminder : {};
    if (rem.enabled === true && rem.channel_class === 'externe' && isInt(t.every_days) && t.every_days <= FREQUENT_EXTERNAL_DAYS) {
      warnings.push({ path: at(at('tasks', i), 'reminder'), code: 'rappels_externes_frequents', message: 'rappel externe tres frequent : plafonne a 2 messages par ferme et par jour, preferer l\'application (D-17 P-12)' });
    }
  });
  personalDataWarnings(doc, warnings);
  return { errors: dedupe(errors), warnings: dedupe(warnings), markers, marked, resolved };
}
