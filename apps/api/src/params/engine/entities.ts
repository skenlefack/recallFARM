import { compareSemver } from './semver';
import { PackDoc, ParamObject } from './types';

/**
 * Speculations and entities declared by the filiere packs (ENGINES.md §4, ADR-011, Q-PAR-SPEC-01).
 * The code knows no species: aliases, entity species and validity rules come from the packs. Twin of
 * apps/mobile/lib/core/params/resolution.dart (RG-PAR-02), proved by packages/params/vectors/speculations.json.
 * Text rules are coded by hand (no trim(), toLowerCase() or localeCompare: they differ between JS and Dart).
 */

/** Entity types of the data model (neutral), in processing order. */
export const ENTITY_TYPES: readonly string[] = ['batch', 'dog', 'animal'];
/** Entity types whose species is stored in a column (`dog` has none: its species always comes from a pack). */
export const SPECIES_COLUMN_TYPES: readonly string[] = ['batch', 'animal'];

export interface ValidityRule {
  disease: string;
  default_every_days: number;
}

export interface EntityDecl {
  species: string;
  validity_rule?: ValidityRule;
  /** `code@version` of the pack that provides it. */
  pack: string;
  source: 'declaree' | 'implicite';
}

export interface EntityIgnored {
  entity: string;
  pack: string;
  reason: 'invalide' | 'deja_declaree' | 'type_inconnu';
}

export interface EntitiesOutcome {
  entities: Record<string, EntityDecl>;
  ignored: EntityIgnored[];
  entities_invalid: string[];
}

export interface SpeculationIndex {
  /** Normalised alias -> filiere pack code. */
  aliases: Record<string, string>;
  /** Pack code -> canonical alias (its first effective alias). */
  canonical: Record<string, string>;
  conflicts: Array<{ alias: string; packs: string[] }>;
  /** Packs whose `speculations` list is present but invalid (implicit list used instead). */
  invalid_lists: string[];
  /** Pack code -> effective aliases, in the order of its list. */
  effective: Record<string, string[]>;
}

export type EntityOf = (Partial<EntityDecl> & { species: string; from: 'ferme' | 'base' | 'speculation' }) | null;

/** Minimal resolution read by these rules (objects in resolution order). */
export interface ResolvedObjects {
  objects: Record<string, ParamObject>;
  param_version?: string;
  entities?: Record<string, EntityDecl>;
}

const SPACES = [0x20, 0x09, 0x0a, 0x0d];

/** `^[a-z0-9_]{1,50}$`, coded by hand. */
export function isSnake(v: unknown): v is string {
  if (typeof v !== 'string' || v.length < 1 || v.length > 50) return false;
  for (let i = 0; i < v.length; i++) {
    const c = v.charCodeAt(i);
    if (!((c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39) || c === 0x5f)) return false;
  }
  return true;
}

/** Strips U+0020, U+0009, U+000A, U+000D at both ends, then A-Z -> a-z; nothing else changes. */
export function normalise(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && SPACES.includes(s.charCodeAt(start))) start++;
  while (end > start && SPACES.includes(s.charCodeAt(end - 1))) end--;
  let out = '';
  for (let i = start; i < end; i++) {
    const c = s.charCodeAt(i);
    out += c >= 0x41 && c <= 0x5a ? String.fromCharCode(c + 0x20) : s[i];
  }
  return out;
}

/** Code-unit order, never localeCompare. */
export function compareCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Integer in JSON terms (365 and 365.0 alike, as in Dart). */
export function isIntegral(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function has(o: Record<string, unknown>, k: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, k);
}

/** Objects of a pack that are objects (a malformed source never throws here, as the Dart reader filters them). */
function objectsOf(p: PackDoc): ParamObject[] {
  return Array.isArray(p.objects) ? p.objects.filter(isPlainObject) : [];
}

/** Highest semver version per code, sorted by code; [level] filters first. */
export function latestByCode(available: PackDoc[], level?: string): PackDoc[] {
  const best = new Map<string, PackDoc>();
  for (const p of available) {
    if (level !== undefined && p.level !== level) continue;
    const cur = best.get(p.pack);
    if (!cur || compareSemver(p.version, cur.version) > 0) best.set(p.pack, p);
  }
  return [...best.values()].sort((a, b) => compareCode(a.pack, b.pack));
}

/** Explicit list of a filiere pack, or null when absent (undefined / null) or invalid ([invalid] = true). */
function explicitList(p: PackDoc): { list: string[] | null; invalid: boolean } {
  const s = p.speculations;
  if (s === undefined || s === null) return { list: null, invalid: false };
  if (!Array.isArray(s) || s.length < 1 || s.length > 50 || !s.every(isSnake) || new Set(s).size !== s.length) return { list: null, invalid: true };
  return { list: s as string[], invalid: false };
}

/** Implicit list: snake `species` texts of the objects (object order, unique), then the snake suffix of the normalised code. */
function implicitList(p: PackDoc): string[] {
  const out: string[] = [];
  for (const o of objectsOf(p)) if (isSnake(o.species) && !out.includes(o.species)) out.push(o.species);
  const code = normalise(p.pack);
  const dot = code.indexOf('.');
  const suffix = dot < 0 ? code : code.slice(dot + 1);
  if (isSnake(suffix) && !out.includes(suffix)) out.push(suffix);
  return out;
}

/** Alias index of the filiere packs among [available] (ENGINES.md §4.1): two passes, explicit lists first. */
export function speculationIndex(available: PackDoc[]): SpeculationIndex {
  const packs = latestByCode(available, 'filiere');
  const aliases: Record<string, string> = Object.create(null);
  const canonical: Record<string, string> = Object.create(null);
  const effective: Record<string, string[]> = Object.create(null);
  const conflicts: Array<{ alias: string; packs: string[] }> = [];
  const invalid: string[] = [];
  const lists = packs.map((p) => {
    const e = explicitList(p);
    if (e.invalid) invalid.push(p.pack);
    return { code: p.pack, explicit: e.list !== null, list: e.list ?? implicitList(p) };
  });
  for (const pass of [true, false]) {
    for (const l of lists.filter((x) => x.explicit === pass)) {
      const mine: string[] = [];
      for (const alias of l.list) {
        if (!has(aliases, alias)) {
          aliases[alias] = l.code;
          mine.push(alias);
          continue;
        }
        const c = conflicts.find((x) => x.alias === alias);
        if (c) c.packs.push(l.code);
        else conflicts.push({ alias, packs: [aliases[alias], l.code] });
      }
      effective[l.code] = mine;
      if (mine.length) canonical[l.code] = mine[0];
    }
  }
  return { aliases, canonical, conflicts, invalid_lists: invalid, effective };
}

/** Filiere pack selected by a farm speculation, or null (activity, unknown value). */
export function filierePackFor(speculation: string, index: SpeculationIndex): string | null {
  const s = normalise(speculation);
  return has(index.aliases, s) ? index.aliases[s] : null;
}

function validDeclaration(d: unknown): d is { species: string; validity_rule?: ValidityRule } {
  if (!isPlainObject(d) || !isSnake(d.species)) return false;
  if (Object.keys(d).some((k) => k !== 'species' && k !== 'validity_rule')) return false;
  if (!has(d, 'validity_rule')) return true;
  const r = d.validity_rule;
  if (!isPlainObject(r) || Object.keys(r).some((k) => k !== 'disease' && k !== 'default_every_days')) return false;
  return isSnake(r.disease) && isIntegral(r.default_every_days) && r.default_every_days >= 1 && r.default_every_days <= 3650;
}

/** Implicit validity: first resolved certificate recurrence of [species] (ENGINES.md §4.2). */
function implicitRule(species: string, resolved: ResolvedObjects | null): ValidityRule | undefined {
  for (const o of Object.values(resolved?.objects ?? {})) {
    if (o.kind !== 'vaccination_protocol' || o.species !== species || !isPlainObject(o.recurring)) continue;
    const r = o.recurring;
    if (r.certificate === true && isSnake(r.disease) && isIntegral(r.every_days) && r.every_days >= 1 && r.every_days <= 3650) {
      return { disease: r.disease, default_every_days: r.every_days };
    }
  }
  return undefined;
}

function keyOrder(keys: string[]): string[] {
  return [...ENTITY_TYPES.filter((t) => keys.includes(t)), ...keys.filter((k) => !ENTITY_TYPES.includes(k)).sort(compareCode)];
}

/**
 * Entities provided by the filiere packs of [packs], in their order (ENGINES.md §4.2): declared ones, or implicit
 * ones for a pack without `entities` (validity rules read from [resolved]). The first pack providing a type wins.
 */
export function computeEntities(packs: PackDoc[], resolved: ResolvedObjects | null): EntitiesOutcome {
  const entities: Record<string, EntityDecl> = {};
  const ignored: EntityIgnored[] = [];
  const invalid: string[] = [];
  for (const p of packs) {
    if (p.level !== 'filiere') continue;
    const label = `${p.pack}@${p.version}`;
    const e = p.entities;
    if (isPlainObject(e)) {
      for (const type of keyOrder(Object.keys(e))) {
        const d = e[type];
        if (!ENTITY_TYPES.includes(type)) ignored.push({ entity: type, pack: label, reason: 'type_inconnu' });
        else if (!validDeclaration(d)) ignored.push({ entity: type, pack: label, reason: 'invalide' });
        else if (has(entities, type)) ignored.push({ entity: type, pack: label, reason: 'deja_declaree' });
        else {
          entities[type] = {
            species: d.species,
            ...(d.validity_rule ? { validity_rule: { disease: d.validity_rule.disease, default_every_days: d.validity_rule.default_every_days } } : {}),
            pack: label,
            source: 'declaree',
          };
        }
      }
      continue;
    }
    if (e !== undefined && e !== null) invalid.push(label);
    for (const type of ENTITY_TYPES) {
      const form = objectsOf(p).find((o) => o.kind === 'form' && o.applies_to === type && isSnake(o.species));
      if (!form) continue;
      if (has(entities, type)) {
        ignored.push({ entity: type, pack: label, reason: 'deja_declaree' });
        continue;
      }
      const species = form.species as string;
      const rule = implicitRule(species, resolved);
      entities[type] = { species, ...(rule ? { validity_rule: rule } : {}), pack: label, source: 'implicite' };
    }
  }
  return { entities, ignored, entities_invalid: invalid };
}

/**
 * Species of an entity [type] for a farm (ENGINES.md §4.3): the farm's resolution, then (type without species
 * column) the fallback filieres of [available], then (type with a column) the first normalised speculation that is
 * a resolved species_profile; else null. The caller tries a provided species column first.
 */
export function entityOf(type: string, farm: { speculations?: string[] | null }, resolved: ResolvedObjects, available: PackDoc[]): EntityOf {
  // Own keys only: a type such as `constructor` never reads Object.prototype (parity with the Dart Map, revue v11 m1).
  const own = resolved.entities && has(resolved.entities, type) ? resolved.entities[type] : undefined;
  if (own) return { ...own, from: 'ferme' };
  if (!ENTITY_TYPES.includes(type)) return null;
  if (!SPECIES_COLUMN_TYPES.includes(type)) {
    const fallback = computeEntities(latestByCode(available, 'filiere'), resolved).entities[type];
    return fallback ? { ...fallback, from: 'base' } : null;
  }
  for (const s of farm.speculations ?? []) {
    const n = normalise(s);
    if (has(resolved.objects, `species_profile:${n}`)) return { species: n, from: 'speculation' };
  }
  return null;
}

/** param_version recorded for a subject (RG-PAR-03): the farm's, plus `+pack@version` of a fallback pack not in its stack. */
export function subjectParamVersion(paramVersion: string, entity: EntityOf): string {
  if (!entity || entity.from !== 'base' || !entity.pack) return paramVersion;
  const parts = paramVersion ? paramVersion.split('+') : [];
  if (parts.includes(entity.pack)) return paramVersion;
  return [...parts, entity.pack].join('+');
}

/** Effective aliases of the pack of [speculation]; unknown -> [normalised input] (server only, ENGINES.md §4.1). */
export function aliasesOf(speculation: string, index: SpeculationIndex): string[] {
  const pack = filierePackFor(speculation, index);
  return pack ? [...index.effective[pack]] : [normalise(speculation)];
}

function packSpecies(p: PackDoc): string[] {
  return Object.values(computeEntities([p], null).entities).map((e) => e.species);
}

/** Aliases of the filiere packs (by code) one of whose valid entities carries one of [species] (server only). */
export function speculationsForSpecies(species: string[], available: PackDoc[], index: SpeculationIndex = speculationIndex(available)): string[] {
  const out: string[] = [];
  for (const p of latestByCode(available, 'filiere')) {
    if (packSpecies(p).some((s) => species.includes(s))) out.push(...index.effective[p.pack]);
  }
  return out;
}

/**
 * Population of the organisation coverage map (server only, ENGINES.md §4.1, RG-SUR-02): speculationsForSpecies, then the
 * normalised species codes of the disease missing from it (a farm may store a species_profile code). No species: null
 * (every farm). Depends on the disease only, never on a request filter.
 */
export function coverageSpeculations(species: string[], available: PackDoc[], index: SpeculationIndex = speculationIndex(available)): string[] | null {
  if (species.length === 0) return null;
  const out = speculationsForSpecies(species, available, index);
  for (const s of species) {
    const code = normalise(s);
    if (!out.includes(code)) out.push(code);
  }
  return out;
}

/**
 * Default disease of an organisation dashboard (server only): first resolved `disease` of the base stack
 * [baseResolved] with `notifiable: true` one of whose species is carried by an entity of the retained filieres
 * ([speculation]'s pack, every filiere when empty; unknown speculation -> none). Null when none.
 */
export function defaultDisease(speculation: string | null | undefined, baseResolved: ResolvedObjects, available: PackDoc[]): string | null {
  const filieres = latestByCode(available, 'filiere');
  let retained = filieres;
  if (speculation) {
    const pack = filierePackFor(speculation, speculationIndex(available));
    retained = filieres.filter((p) => p.pack === pack);
  }
  const species = new Set(retained.flatMap(packSpecies));
  for (const o of Object.values(baseResolved.objects)) {
    if (o.kind !== 'disease' || o.notifiable !== true) continue;
    const list = Array.isArray(o.species) ? o.species : [o.species];
    if (list.some((s) => typeof s === 'string' && species.has(s))) return o.code;
  }
  return null;
}
