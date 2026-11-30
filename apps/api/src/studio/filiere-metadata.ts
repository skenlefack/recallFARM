import { compareCode, computeEntities, ENTITY_TYPES, isIntegral, isSnake, normalise, speculationIndex } from '../params/engine/entities';
import { PackDoc } from '../params/engine/types';
import { ValidationIssue } from './pack-validation';

/**
 * Publication checks of the metadata of a filiere pack (ENGINES.md §4.5, ADR-011, Q-PAR-SPEC-01): one function for the
 * studio (validation, publication, rollback) and for the import of the sources at startup (ParamsService.ensureSourcePacks).
 * Pure: the usage counts come from the caller (ParamsService.filiereUsage).
 */
export interface FiliereContext {
  /** True for a version not published yet (draft, source): `speculations` and `entities` are mandatory. */
  isNew: boolean;
  /** Version of the same pack currently served (null: none). */
  served: PackDoc | null;
  /** Other filiere packs served (one per code, excluding this pack), sources of the same startup included. */
  others: PackDoc[];
  /** species_profile and disease codes of the stack. */
  speciesProfiles: string[];
  diseases: string[];
  /** Non-deleted farms per normalised speculation value. */
  farmsByAlias: Record<string, number>;
  /** Non-deleted subjects per entity type whose entity is provided by this pack, before or after the change. */
  subjectsByType: Record<string, number>;
}

export interface FiliereIssues {
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  /** Errors that `force_entities` may lift (entity type removed or changed species while used), with their counts. */
  forcible: ValidationIssue[];
  forcedCounts: Record<string, number>;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Shape errors of a present `entities` field (ENGINES.md §4.2): object, types batch|dog|animal, declarations. */
function entitiesShape(e: unknown): ValidationIssue[] {
  if (!isPlainObject(e)) return [{ path: 'entities', message: 'objet attendu ({} si le pack ne fournit aucune entite)' }];
  const out: ValidationIssue[] = [];
  for (const type of Object.keys(e).sort(compareCode)) {
    const p = `entities.${type}`;
    if (!ENTITY_TYPES.includes(type)) {
      out.push({ path: p, message: `type d'entite inconnu (attendu : ${ENTITY_TYPES.join(', ')})` });
      continue;
    }
    const d = e[type];
    if (!isPlainObject(d)) {
      out.push({ path: p, message: 'objet attendu' });
      continue;
    }
    for (const k of Object.keys(d)) if (k !== 'species' && k !== 'validity_rule') out.push({ path: `${p}.${k}`, message: 'cle inconnue' });
    if (!isSnake(d.species)) out.push({ path: `${p}.species`, message: 'code snake_case attendu' });
    if (d.validity_rule === undefined) continue;
    const r = d.validity_rule;
    if (!isPlainObject(r)) {
      out.push({ path: `${p}.validity_rule`, message: 'objet attendu' });
      continue;
    }
    for (const k of Object.keys(r)) if (k !== 'disease' && k !== 'default_every_days') out.push({ path: `${p}.validity_rule.${k}`, message: 'cle inconnue' });
    if (!isSnake(r.disease)) out.push({ path: `${p}.validity_rule.disease`, message: 'code snake_case attendu' });
    if (!isIntegral(r.default_every_days) || r.default_every_days < 1 || r.default_every_days > 3650) {
      out.push({ path: `${p}.validity_rule.default_every_days`, message: 'entier de 1 a 3650 attendu' });
    }
  }
  return out;
}

/** Effective aliases of [doc] among [others] + [doc] (ENGINES.md §4.1). */
function effectiveOf(doc: PackDoc, others: PackDoc[]): string[] {
  return speculationIndex([...others.filter((o) => o.pack !== doc.pack), doc]).effective[doc.pack];
}

/** Own list of a pack (explicit if valid, else implicit), as the index reads it, alone. */
function ownList(doc: PackDoc): string[] {
  return speculationIndex([doc]).effective[doc.pack];
}

export function filiereMetadataIssues(doc: PackDoc, ctx: FiliereContext): FiliereIssues {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const forcible: ValidationIssue[] = [];
  const forcedCounts: Record<string, number> = {};
  if (doc.level !== 'filiere') {
    for (const f of ['speculations', 'entities']) {
      if (doc[f] !== undefined) errors.push({ path: f, message: `champ reserve aux packs filiere (niveau ${String(doc.level)})` });
    }
    return { errors, warnings, forcible, forcedCounts };
  }

  // Mandatory fields of a new version; shape of present ones.
  const sp = doc.speculations;
  const explicitOk = Array.isArray(sp) && sp.length >= 1 && sp.length <= 50 && sp.every(isSnake) && new Set(sp).size === sp.length;
  if (sp !== undefined && !explicitOk) errors.push({ path: 'speculations', message: 'liste de 1 a 50 codes snake_case sans doublon attendue (le premier est canonique)' });
  else if (sp === undefined && ctx.isNew) errors.push({ path: 'speculations', message: 'obligatoire pour une nouvelle version filiere (liste des alias, le premier est canonique)' });
  if (doc.entities !== undefined) errors.push(...entitiesShape(doc.entities));
  else if (ctx.isNew) errors.push({ path: 'entities', message: 'obligatoire pour une nouvelle version filiere ({} si le pack ne fournit aucune entite)' });

  // Aliases already effective in another served filiere pack.
  const otherIndex = speculationIndex(ctx.others.filter((o) => o.pack !== doc.pack));
  ownList(doc).forEach((alias) => {
    const owner = otherIndex.aliases[alias];
    if (!owner) return;
    const i = Array.isArray(sp) ? sp.indexOf(alias) : -1;
    errors.push({ path: i >= 0 ? `speculations[${i}]` : 'speculations', message: `alias ${alias} deja declare par ${owner}` });
  });

  // Effective aliases of the served version that disappear.
  if (ctx.served) {
    const kept = new Set(effectiveOf(doc, ctx.others));
    for (const alias of effectiveOf(ctx.served, ctx.others)) {
      if (kept.has(alias)) continue;
      const n = ctx.farmsByAlias[normalise(alias)] ?? 0;
      if (n > 0) errors.push({ path: 'speculations', message: `alias ${alias} retire alors que ${n} ferme(s) l'utilisent` });
      else warnings.push({ path: 'speculations', message: `alias ${alias} retire (aucune ferme ne l'utilise)` });
    }
  }

  // Effective entity types of the served version removed or of another species, while subjects use them.
  const after = computeEntities([doc], null).entities;
  if (ctx.served) {
    const before = computeEntities([ctx.served], null).entities;
    for (const type of ENTITY_TYPES) {
      const b = before[type];
      if (!b || after[type]?.species === b.species) continue;
      const n = ctx.subjectsByType[type] ?? 0;
      if (n === 0) continue;
      const what = after[type] ? `passe de l'espece ${b.species} a ${after[type].species}` : 'retire';
      const issue = { path: `entities.${type}`, message: `type d'entite ${type} ${what} alors que ${n} sujet(s) en dependent (forcage possible : force_entities)` };
      errors.push(issue);
      forcible.push(issue);
      forcedCounts[type] = n;
    }
  }

  // Species and diseases of the stack.
  for (const [type, e] of Object.entries(after)) {
    if (!ctx.speciesProfiles.includes(e.species)) errors.push({ path: `entities.${type}.species`, message: `espece ${e.species} absente de la pile (species_profile)` });
    if (e.validity_rule && !ctx.diseases.includes(e.validity_rule.disease)) {
      errors.push({ path: `entities.${type}.validity_rule.disease`, message: `maladie ${e.validity_rule.disease} absente de la pile (disease)` });
    }
    const clash = ctx.others.find((o) => {
      const theirs = computeEntities([o], null).entities[type];
      return theirs && theirs.species !== e.species;
    });
    if (clash) warnings.push({ path: `entities.${type}`, message: `entite ${type} deja fournie par ${clash.pack} avec une autre espece (la premiere de la pile de chaque ferme l'emporte)` });
  }
  return { errors, warnings, forcible, forcedCounts };
}
