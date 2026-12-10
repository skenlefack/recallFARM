import { computeEntities, filierePackFor as packOf, latestByCode, SpeculationIndex, speculationIndex } from './entities';
import { FarmSettingsOverrides, OverridePolicy, PackDoc, ParamObject, Rejection, Resolved } from './types';

/**
 * Pack resolution engine (ENGINES.md §1, dossier 12 §2).
 * Merges packs from the most general to the most specific level, key by key, honouring the
 * override policies declared by the level that defined each object.
 */

const FARM_PACK = 'ferme';

export function objectKey(o: { kind: string; code: string; channel?: unknown; lang?: unknown }): string {
  if (o.kind === 'message_template') return `${o.kind}:${o.code}:${String(o.channel ?? '')}:${String(o.lang ?? '')}`;
  return `${o.kind}:${o.code}`;
}

function clone<T>(v: T): T {
  return v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Canonical JSON for structural equality (ENGINES.md §1 rule (g), R-BB01-03): keys of every object sorted recursively in
 * code unit order, lists in their order, numbers by value (7 = 7.0). Never raw JSON.stringify: PostgreSQL jsonb reorders
 * keys, and an equal value would be refused.
 */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (isPlainObject(v)) {
    const keys = Object.keys(v).sort(); // default sort = UTF-16 code unit order; keys are unique
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

function isCodedList(v: unknown): v is Array<Record<string, unknown>> {
  return Array.isArray(v) && v.every((x) => isPlainObject(x) && typeof x.code === 'string');
}

/**
 * Filiere pack of a farm speculation through the alias index of the available packs (ENGINES.md §4.1). No
 * correspondence is written in the code (Q-PAR-SPEC-01, ADR-011): the index is always passed by the caller.
 */
export function filierePackFor(speculation: string, index: SpeculationIndex): string | null {
  return packOf(speculation, index);
}

export { speculationIndex };

type FarmScope = { country?: string | null; speculations?: string[] | null; organisation_id?: string | null };

/**
 * Orders the applicable packs (ENGINES.md §1): every global pack (by code), the filiere packs of the farm
 * speculations (farm order, through the alias index, once each), the country pack, then [orgPackCodes]. Highest
 * semver per code. [index] defaults to the index of [available].
 */
export function selectPacks(available: PackDoc[], farm: FarmScope, orgPackCodes: string[] = [], index: SpeculationIndex = speculationIndex(available)): PackDoc[] {
  const byCode = new Map(latestByCode(available).map((p) => [p.pack, p]));
  const out: PackDoc[] = [];
  const push = (code: string | null) => {
    const p = code === null ? undefined : byCode.get(code);
    if (p && !out.includes(p)) out.push(p);
  };
  latestByCode(available, 'global').forEach((p) => push(p.pack));
  for (const s of farm.speculations ?? []) push(packOf(s, index));
  if (farm.country) push(`pays.${farm.country}`);
  orgPackCodes.forEach(push);
  return out;
}

/**
 * Stack without farm (ENGINES.md §1, server only): every global pack, every filiere pack (by code), the packs of
 * [country] (level pays), then the org packs of [orgPackCodes]. Highest semver per code.
 */
export function selectBaseStack(available: PackDoc[], country: string, orgPackCodes: string[] = []): PackDoc[] {
  const latest = latestByCode(available);
  return [
    ...latest.filter((p) => p.level === 'global'),
    ...latest.filter((p) => p.level === 'filiere'),
    ...latest.filter((p) => p.level === 'pays' && (p.country ?? p.pack.slice(p.pack.indexOf('.') + 1)) === country),
    ...orgPackCodes.flatMap((c) => latest.filter((p) => p.level === 'org' && p.pack === c)),
  ];
}

interface Entry {
  obj: ParamObject;
  policies: Record<string, OverridePolicy>;
  provenance: Record<string, string>;
}

function checkPolicy(
  policy: OverridePolicy | undefined,
  oldValue: unknown,
  newValue: unknown,
): { ok: boolean; reason?: string } {
  if (!policy || policy.policy === 'libre') return { ok: true };
  switch (policy.policy) {
    case 'verrouillee':
      return { ok: false, reason: 'verrouillee' };
    case 'bornee': {
      if (Array.isArray(policy.values)) {
        return policy.values.some((x) => canonicalJson(x) === canonicalJson(newValue)) ? { ok: true } : { ok: false, reason: 'bornee' };
      }
      if (typeof newValue !== 'number') return { ok: false, reason: 'bornee' };
      if (policy.min_delta !== undefined || policy.max_delta !== undefined) {
        if (typeof oldValue !== 'number') return { ok: false, reason: 'bornee' };
        const delta = newValue - oldValue;
        if (policy.min_delta !== undefined && delta < policy.min_delta) return { ok: false, reason: 'bornee' };
        if (policy.max_delta !== undefined && delta > policy.max_delta) return { ok: false, reason: 'bornee' };
        return { ok: true };
      }
      if (policy.min !== undefined && newValue < policy.min) return { ok: false, reason: 'bornee' };
      if (policy.max !== undefined && newValue > policy.max) return { ok: false, reason: 'bornee' };
      return { ok: true };
    }
    case 'ajout_seulement':
      // Only meaningful for lists; handled by the caller. For scalars, behave as locked.
      return { ok: false, reason: 'ajout_seulement' };
    default:
      return { ok: true };
  }
}

/** A policy that can restrict a value: present (not null) and not `libre` (Q-PAR-WF-05 f). */
function restricts(p: unknown): boolean {
  return p !== undefined && p !== null && !(isPlainObject(p) && p.policy === 'libre');
}

/**
 * The shape of [prop] is governed (Q-PAR-WF-05 f, ENGINES.md §1): a dotted policy `<prop>.<key>` that restricts, or,
 * for `params`, a key of the old or of the new object whose policy (`params.<key>`, else `<key>`) restricts. Such a property only accepts an
 * object over an object; any other value would bypass those policies.
 */
function governedShape(policies: Record<string, OverridePolicy>, prop: string, old: unknown, value: unknown): boolean {
  if (Object.entries(policies).some(([k, p]) => k.startsWith(`${prop}.`) && restricts(p))) return true;
  if (prop !== 'params') return false;
  // Keys of the old object and of the new one (revue m2: an absent old object must not hide a bare `<key>` policy).
  const keys = [...(isPlainObject(old) ? Object.keys(old) : []), ...(isPlainObject(value) ? Object.keys(value) : [])];
  return keys.some((k) => restricts(own(policies, `params.${k}`) ?? own(policies, k)));
}

/**
 * Own entry of a table read by key (policies, old values): never the prototype chain (`constructor`, `toString`...), as
 * in Dart (revue v9-resolution-f m1).
 */
function own(o: Record<string, unknown>, k: string): unknown {
  return Object.hasOwn(o, k) ? o[k] : undefined;
}

/** Writes an own data property, even for `__proto__` (an ordinary key in JSON and in Dart). */
function put(o: Record<string, unknown>, k: string, v: unknown): void {
  Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });
}

function mergeInto(entry: Entry, inc: ParamObject, byPack: string, rejected: Rejection[]): void {
  const obj = entry.obj;
  const cur = obj as unknown as Record<string, unknown>;
  const pol = (k: string) => own(entry.policies, k) as OverridePolicy | undefined;
  const reject = (property: string, reason: string) =>
    rejected.push({ kind: obj.kind, code: obj.code, property, by_pack: byPack, reason });

  // Farm closed by default (Q-PAR-WF-06 point 2, ADR-015): at the farm level only, a property, a sub-key or a field of
  // an existing element is accepted only under a present policy (that policy then applies: verrouillee refuses).
  const closed = byPack === FARM_PACK;

  for (const [prop, rawValue] of Object.entries(inc)) {
    if (prop === 'kind' || prop === 'code') continue;
    const value = clone(rawValue);

    if (prop === 'override') {
      // A farm never declares policies: refused, nothing added (Q-PAR-WF-05 b, farm part; revue v9-resolution-f B1).
      if (closed) {
        reject('override', 'verrouillee');
        continue;
      }
      // A lower level may only add policies for keys not already governed (tightening).
      if (isPlainObject(value)) {
        for (const [k, p] of Object.entries(value)) {
          if (!pol(k)) put(entry.policies, k, p);
        }
      }
      continue;
    }

    const policy = pol(prop);
    const dottedPolicies = Object.keys(entry.policies).filter((k) => k.startsWith(`${prop}.`));
    let accepted = false;

    const old = own(cur, prop);
    if (prop === 'params' && isPlainObject(value) && isPlainObject(old)) {
      // Alert-rule thresholds: params.<key> governed by override.<key> (or override["params.<key>"]).
      const target = old;
      for (const [k, v] of Object.entries(value)) {
        const p = pol(`params.${k}`) ?? pol(k);
        // At the farm, a key without policy passes only under an explicit `libre` policy of `params` itself.
        if (closed && p == null && policy?.policy !== 'libre') {
          reject(`params.${k}`, 'verrouillee');
          continue;
        }
        const res = checkPolicy(p, own(target, k), v);
        if (res.ok) {
          put(target, k, v);
          accepted = true;
        } else reject(`params.${k}`, res.reason!);
      }
    } else if (policy && policy.policy === 'ajout_seulement' && isCodedList(old) && isCodedList(value)) {
      const list = old;
      for (const item of value) {
        const existing = list.find((x) => x.code === item.code);
        if (!existing) {
          // New element at the farm (Q-PAR-WF-08): each field passes its policy with an absent old value, or the
          // whole element is refused (one rejection per refused field). Pack levels add it unchecked.
          let refused = false;
          if (closed) {
            for (const [ik, iv] of Object.entries(item)) {
              if (ik === 'code') continue;
              const p = pol(`${prop}.${ik}`) ?? pol(ik);
              const res = p == null ? { ok: false, reason: 'verrouillee' } : checkPolicy(p, undefined, iv);
              if (!res.ok) {
                reject(`${prop}.${item.code as string}.${ik}`, res.reason!);
                refused = true;
              }
            }
          }
          if (!refused) {
            list.push(item);
            accepted = true;
          }
          continue;
        }
        for (const [ik, iv] of Object.entries(item)) {
          if (ik === 'code') continue;
          const p = pol(`${prop}.${ik}`) ?? pol(ik);
          // At the farm, changing a field of an existing element needs an explicit field policy (a new code is added).
          if (closed && p == null) {
            reject(`${prop}.${String(item.code)}.${ik}`, 'verrouillee');
            continue;
          }
          const res = checkPolicy(p, own(existing, ik), iv);
          if (res.ok) {
            put(existing, ik, iv);
            accepted = true;
          } else reject(`${prop}.${String(item.code)}.${ik}`, res.reason!);
        }
      }
    } else if (policy) {
      const res = checkPolicy(policy, old, value);
      if (res.ok) {
        put(cur, prop, value);
        accepted = true;
      } else reject(prop, res.reason!);
    } else if (dottedPolicies.length > 0 && isPlainObject(value) && isPlainObject(old)) {
      const target = old;
      for (const [k, v] of Object.entries(value)) {
        const p = pol(`${prop}.${k}`);
        // At the farm, a sub-key without its own dotted policy is refused (the property itself has none: step 4).
        if (closed && p == null) {
          reject(`${prop}.${k}`, 'verrouillee');
          continue;
        }
        const res = checkPolicy(p, own(target, k), v);
        if (res.ok) {
          put(target, k, v);
          accepted = true;
        } else reject(`${prop}.${k}`, res.reason!);
      }
    } else if (governedShape(entry.policies, prop, old, value)) {
      // Old or new value not an object under a governed shape: the whole property is refused (Q-PAR-WF-05 f).
      reject(prop, 'verrouillee');
    } else if (closed) {
      // No policy at all for this property: closed at the farm (Q-PAR-WF-06 point 2).
      reject(prop, 'verrouillee');
    } else {
      put(cur, prop, value);
      accepted = true;
    }

    if (accepted) entry.provenance[prop] = byPack;
  }
}

export function resolvePacks(packs: PackDoc[], farmSettings?: FarmSettingsOverrides | null): Resolved {
  const entries = new Map<string, Entry>();
  const rejected: Rejection[] = [];
  const i18n: Record<string, Record<string, string>> = {};

  for (const pack of packs) {
    const byPack = `${pack.pack}@${pack.version}`;
    for (const raw of pack.objects ?? []) {
      const key = objectKey(raw);
      const existing = entries.get(key);
      if (!existing) {
        const obj = clone(raw);
        const policies = (isPlainObject(obj.override) ? obj.override : {}) as Record<string, OverridePolicy>;
        delete obj.override;
        const provenance: Record<string, string> = {};
        for (const p of Object.keys(obj)) if (p !== 'kind' && p !== 'code') provenance[p] = byPack;
        entries.set(key, { obj, policies: clone(policies), provenance });
      } else {
        mergeInto(existing, raw, byPack, rejected);
      }
    }
    for (const [lang, labels] of Object.entries(pack.i18n ?? {})) {
      i18n[lang] = { ...(i18n[lang] ?? {}), ...labels };
    }
  }

  if (farmSettings) {
    for (const [key, partial] of Object.entries(farmSettings)) {
      const entry = entries.get(key);
      if (!entry || !isPlainObject(partial)) continue;
      const [kind, code] = key.split(':');
      mergeInto(entry, { ...(partial as Record<string, unknown>), kind, code } as ParamObject, FARM_PACK, rejected);
    }
  }

  const objects: Record<string, ParamObject> = {};
  const provenance: Record<string, Record<string, string>> = {};
  for (const [key, e] of entries) {
    objects[key] = Object.keys(e.policies).length ? { ...e.obj, override: e.policies } : e.obj;
    provenance[key] = e.provenance;
  }
  // Entities of the filiere packs of the stack, implicit validity read from this resolution (ENGINES.md §4.2).
  const ent = computeEntities(packs, { objects });
  return {
    objects,
    provenance,
    rejected,
    param_version: packs.map((p) => `${p.pack}@${p.version}`).join('+'),
    i18n,
    entities: ent.entities,
    entities_ignored: ent.ignored,
    entities_invalid: ent.entities_invalid,
  };
}

/** Returns all resolved objects of a kind. */
export function objectsOfKind<T = ParamObject>(r: Resolved, kind: string): T[] {
  return Object.values(r.objects).filter((o) => o.kind === kind) as unknown as T[];
}

export function getObject<T = ParamObject>(r: Resolved, kind: string, code: string): T | undefined {
  return r.objects[`${kind}:${code}`] as unknown as T | undefined;
}

/** Reads a dotted path ("recurring.every_days") from an object. */
export function getPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, k) => (isPlainObject(acc) ? acc[k] : undefined), obj);
}
