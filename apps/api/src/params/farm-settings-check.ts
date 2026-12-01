import { FARM_OVERRIDES_MAX_BYTES, FARM_REJECTIONS_MAX } from '../farms/farms.views';
import { EXPRESSION_PROPERTIES } from '../studio/pack-validation';
import { protocolIssues } from './engine/reminders';
import { resolvePacks } from './engine/resolution';
import { PackDoc } from './engine/types';

/** One rejected farm setting (contract FarmSettingRejectionView, ADR-015). */
export interface FarmSettingRejection {
  kind: string | null;
  code: string | null;
  property: string | null;
  by_pack: string;
  reason: string;
}

const FARM = 'ferme';

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Kind and code of a settings key, as the engine reads it: before the first `:`, then up to the second (or ''). */
function keyParts(key: string): { kind: string; code: string } {
  const [kind, code = ''] = key.split(':');
  return { kind, code };
}

/** Paths of the expression properties found at any depth in [value] (list elements by `code`, else by index). */
function expressionPaths(value: unknown, prefix: string, out: string[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, i) => expressionPaths(item, `${prefix}${isPlainObject(item) && typeof item.code === 'string' ? item.code : String(i)}.`, out));
  } else if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (EXPRESSION_PROPERTIES.includes(k)) out.push(`${prefix}${k}`);
      else expressionPaths(v, `${prefix}${k}.`, out);
    }
  }
}

/**
 * Rejections of farm settings [overrides] against the farm stack [stack] (Q-PAR-WF-06 point 3, ADR-015, RG-PAR-01),
 * the single function the route (PUT: 422 if not empty; GET: `rejected`) and the audit script call:
 * 1. serialised above FARM_OVERRIDES_MAX_BYTES (UTF-8): `trop_volumineux` alone;
 * 2. route checks, key by key: `objet_inconnu` (key absent from the resolved stack), `valeur_non_objet`, then
 *    `expression` (an expression property at any depth, whatever the policy);
 * 3. only when step 2 found nothing: the engine at the farm level, `resolvePacks(stack, overrides).rejected`;
 * 4. only when 3 found nothing: `element_invalide` (see inertProtocolElements).
 * At most FARM_REJECTIONS_MAX rejections.
 */
export function farmSettingsRejections(overrides: unknown, stack: PackDoc[]): FarmSettingRejection[] {
  if (Buffer.byteLength(JSON.stringify(overrides ?? null), 'utf8') > FARM_OVERRIDES_MAX_BYTES) {
    return [{ kind: null, code: null, property: null, by_pack: FARM, reason: 'trop_volumineux' }];
  }
  const entries = isPlainObject(overrides) ? Object.entries(overrides) : [];
  const known = new Set(Object.keys(resolvePacks(stack).objects));
  const route: FarmSettingRejection[] = [];
  for (const [key, value] of entries) {
    const { kind, code } = keyParts(key);
    if (!known.has(key)) route.push({ kind, code, property: null, by_pack: FARM, reason: 'objet_inconnu' });
    else if (!isPlainObject(value)) route.push({ kind, code, property: null, by_pack: FARM, reason: 'valeur_non_objet' });
    else {
      const paths: string[] = [];
      expressionPaths(value, '', paths);
      for (const property of paths) route.push({ kind, code, property, by_pack: FARM, reason: 'expression' });
    }
  }
  if (route.length) return route.slice(0, FARM_REJECTIONS_MAX);
  if (!entries.length) return [];
  const merged = resolvePacks(stack, overrides as Record<string, Record<string, unknown>>);
  if (merged.rejected.length) {
    return merged.rejected.slice(0, FARM_REJECTIONS_MAX).map((r) => ({ kind: r.kind, code: r.code, property: r.property, by_pack: r.by_pack, reason: r.reason }));
  }
  return inertProtocolElements(overrides as Record<string, Record<string, unknown>>, resolvePacks(stack).objects, merged.objects);
}

/**
 * 4. Only when nothing above rejected: a protocol element the farm adds that the reminder engine would ignore (ENGINES.md §2 rule 8,
 * `protocolIssues` non empty: `{code, route}` without `offset_days` and `disease`) is accepted by the policies yet does nothing, and warns at
 * every recomputation: `element_invalide` (ADR-015, contre-revue n5). Only the issues the setting ADDS to the served protocol count.
 * Property `<list>.<element code>.<field>` (empty code: `steps..code`), one rejection per issue in the order of protocolIssues.
 */
function inertProtocolElements(
  overrides: Record<string, Record<string, unknown>>,
  served: Record<string, unknown>,
  merged: Record<string, unknown>,
): FarmSettingRejection[] {
  const sig = (i: { step: string | null; field: string }) => `${i.step ?? ''}|${i.field}`;
  const out: FarmSettingRejection[] = [];
  for (const key of Object.keys(overrides).filter((k) => k.startsWith('vaccination_protocol:'))) {
    const known = new Set(protocolIssues(served[key]).map(sig));
    const { kind, code } = keyParts(key);
    for (const issue of protocolIssues(merged[key])) {
      if (known.has(sig(issue))) continue;
      const property = issue.field.startsWith('recurring') ? issue.field : `steps.${issue.step ?? ''}.${issue.field}`;
      out.push({ kind, code, property, by_pack: FARM, reason: 'element_invalide' });
    }
  }
  return out.slice(0, FARM_REJECTIONS_MAX);
}
