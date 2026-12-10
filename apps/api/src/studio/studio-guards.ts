import { isDeepStrictEqual } from 'util';
import { AuthUser } from '../common/auth';
import { canonicalJson, sha256Hex } from '../common/keys.service';
import { PackDoc } from '../params/engine/types';

/**
 * Security rules of the pack studio (MP-PARC-05, docs/security/modele-menace-parcours.md C-01 to C-05). Pure functions:
 * no species, no country (CLAUDE.md), every health notion is read from the shape of the pack objects.
 */

/** Platform role held EXPLICITLY: `platform_admin` never inherits an expert role (C-01, SEC-PARC-07). */
export function holdsRoleExplicitly(user: AuthUser | undefined, role: string): boolean {
  return !!user && user.platform_roles.includes(role);
}

/** SHA-256 hex of the canonical JSON (same function as KeysService.signPack, ENGINES.md). */
export function contentHash(content: unknown): string {
  return sha256Hex(canonicalJson(content ?? null));
}

/**
 * Health kinds (C-02): protocols (vaccination, treatment, deworming: one kind, ENGINES.md §2) and diseases or health acts
 * (`act`, `notifiable`). Any other kind is a health object only when it carries a health field (HEALTH_FIELD).
 */
export const HEALTH_KINDS: readonly string[] = ['vaccination_protocol', 'disease'];

/**
 * Field names that make any object health content (C-02): withdrawal periods (`withdrawal_*`, degree-days included),
 * antimicrobials, molecules and active substances, doses, health steps and biosecurity of a journey, treatments.
 */
export const HEALTH_FIELD = /^(withdrawal|antimicrobial|antibiotic|molecule|active_substance|dose|health_step|biosecurity|treatment)/;

/** Stock categories of medicinal products (pack vocabulary of `stock_item.category`, global.core): a change is health content. */
export const HEALTH_STOCK_CATEGORIES: readonly string[] = ['medicament', 'vaccin'];

function hasHealthField(v: unknown, depth = 0): boolean {
  if (depth > 16 || v === null || typeof v !== 'object') return false;
  if (Array.isArray(v)) return v.some((x) => hasHealthField(x, depth + 1));
  return Object.entries(v as Record<string, unknown>).some(([k, x]) => HEALTH_FIELD.test(k) || hasHealthField(x, depth + 1));
}

/** Is [o] health content (protocol, disease, medicinal stock item, or any object with a health field)? */
export function isHealthObject(o: unknown): boolean {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) return false;
  const obj = o as Record<string, unknown>;
  if (HEALTH_KINDS.includes(String(obj.kind))) return true;
  if (obj.kind === 'stock_item' && HEALTH_STOCK_CATEGORIES.includes(String(obj.category))) return true;
  return hasHealthField(obj);
}

/**
 * Does [after] add, change or remove a health object compared to [before] (the served version of the same pack, or
 * nothing)? Objects are matched by `kind:code` (+ `lang` for a localised object); a malformed entry counts as a change
 * when it is health content on either side.
 */
export function touchesHealthContent(before: PackDoc | null, after: PackDoc): boolean {
  const key = (o: unknown) => {
    const r = (o ?? {}) as Record<string, unknown>;
    return `${String(r.kind)}:${String(r.code)}${r.lang !== undefined ? `:${String(r.lang)}` : ''}`;
  };
  const index = (d: PackDoc | null) => {
    const m = new Map<string, unknown[]>();
    for (const o of (Array.isArray(d?.objects) ? d!.objects : []) as unknown[]) m.set(key(o), [...(m.get(key(o)) ?? []), o]);
    return m;
  };
  const a = index(before);
  const b = index(after);
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(k) ?? [];
    const y = b.get(k) ?? [];
    if (![...x, ...y].some(isHealthObject)) continue;
    if (!isDeepStrictEqual(x, y)) return true;
  }
  return false;
}

/** One operation of a JSON Patch (RFC 6902): only add, remove and replace are produced. */
export type PatchOp = { op: 'add' | 'remove' | 'replace'; path: string; value?: unknown };

const pointer = (base: string, k: string | number) => `${base}/${String(k).replace(/~/g, '~0').replace(/\//g, '~1')}`;
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * RFC 6902 patch that turns [before] into [after] (applied in order by applyJsonPatch, any conforming tool too). Objects
 * are compared key by key, arrays element by element (extra elements added at the end, missing ones removed from the end).
 */
export function jsonPatch(before: unknown, after: unknown, path = ''): PatchOp[] {
  if (isDeepStrictEqual(before, after)) return [];
  if (isObj(before) && isObj(after)) {
    const ops: PatchOp[] = [];
    for (const k of Object.keys(before)) if (!(k in after)) ops.push({ op: 'remove', path: pointer(path, k) });
    for (const k of Object.keys(after)) {
      if (!(k in before)) ops.push({ op: 'add', path: pointer(path, k), value: after[k] });
      else ops.push(...jsonPatch(before[k], after[k], pointer(path, k)));
    }
    return ops;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const ops: PatchOp[] = [];
    const common = Math.min(before.length, after.length);
    for (let i = 0; i < common; i++) ops.push(...jsonPatch(before[i], after[i], pointer(path, i)));
    for (let i = before.length - 1; i >= common; i--) ops.push({ op: 'remove', path: pointer(path, i) });
    for (let i = common; i < after.length; i++) ops.push({ op: 'add', path: pointer(path, '-'), value: after[i] });
    return ops;
  }
  return [{ op: 'replace', path, value: after }];
}

/** Applies [ops] (add, remove, replace of RFC 6902) to a copy of [doc]: replays a journal of edits. */
export function applyJsonPatch(doc: unknown, ops: PatchOp[]): unknown {
  let root: unknown = structuredClone(doc);
  for (const o of ops) {
    if (o.path === '') {
      if (o.op === 'remove') throw new Error('remove de la racine');
      root = structuredClone(o.value);
      continue;
    }
    const parts = o.path.slice(1).split('/').map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
    const last = parts.pop()!;
    let parent = root as Record<string, unknown> | unknown[];
    for (const p of parts) parent = (Array.isArray(parent) ? parent[Number(p)] : parent[p]) as Record<string, unknown> | unknown[];
    if (parent === null || typeof parent !== 'object') throw new Error(`chemin introuvable : ${o.path}`);
    if (Array.isArray(parent)) {
      const i = last === '-' ? parent.length : Number(last);
      if (o.op === 'add') parent.splice(i, 0, structuredClone(o.value));
      else if (o.op === 'remove') parent.splice(i, 1);
      else parent[i] = structuredClone(o.value);
    } else if (o.op === 'remove') delete parent[last];
    else parent[last] = structuredClone(o.value);
  }
  return root;
}

/** Bound of the diff kept in audit_log (SEC-PARC-16): beyond it, the hashes only (content found by the version). */
export const AUDIT_DIFF_MAX_BYTES = 64 * 1024;

/** Diff of an edit for audit_log: the patch when it fits in [max] bytes, else only its size. */
export function boundedPatch(before: unknown, after: unknown, max = AUDIT_DIFF_MAX_BYTES): { patch: PatchOp[] } | { patch_omitted: true; patch_bytes: number } {
  const patch = jsonPatch(before, after);
  const bytes = Buffer.byteLength(JSON.stringify(patch), 'utf8');
  return bytes <= max ? { patch } : { patch_omitted: true, patch_bytes: bytes };
}
