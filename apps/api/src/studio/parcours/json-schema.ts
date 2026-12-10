/**
 * JSON Schema validator (subset of draft 2020-12) for the studio's input rules (ADR-007: rules of INPUT, never applied when
 * reading a published version). No dependency: no 2020-12 validator is installed in apps/api (ajv 6 is draft-07 and transitive).
 * Same keywords and semantics as tests/contract/payment-aggregators/lib/schema-validator.mjs, the validator of the contract
 * tests, so that the studio and the contract tests agree on packages/params/schemas/*.json.
 *
 * An unknown keyword THROWS (a schema that evolves must never make a document pass by omission); `supportedSchema()` lets a
 * test prove, once, that a schema only uses known keywords. `format` is an annotation, never checked.
 */

export const SCHEMA_ANNOTATIONS: ReadonlySet<string> = new Set([
  '$schema', '$id', '$defs', 'title', 'description', 'default', 'format', 'examples', 'deprecated', 'readOnly', 'writeOnly',
]);
export const SCHEMA_ASSERTIONS: ReadonlySet<string> = new Set([
  '$ref', 'type', 'enum', 'const', 'pattern', 'required', 'properties', 'additionalProperties', 'propertyNames', 'items',
  'minItems', 'maxItems', 'uniqueItems', 'minimum', 'maximum', 'minLength', 'maxLength', 'minProperties', 'maxProperties',
  'oneOf', 'anyOf', 'allOf', 'not', 'if', 'then', 'else',
]);

type Schema = boolean | Record<string, unknown>;
type Obj = Record<string, unknown>;

export interface SchemaIssue {
  /** Dotted path of the value (`tasks[3].window.before_days`), '' for the document. */
  path: string;
  message: string;
}

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const isType = (v: unknown, t: string): boolean => (t === 'number' ? typeof v === 'number' && Number.isFinite(v) : t === 'integer' ? Number.isInteger(v) : typeOf(v) === t);
/** Order-independent equality (enum, const, uniqueItems). */
const canon = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canon).join(',')}]`
    : isObj(v)
      ? `{${Object.keys(v)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canon(v[k])}`)
          .join(',')}}`
      : JSON.stringify(v);
const own = (o: Obj, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const child = (path: string, k: string | number): string => (typeof k === 'number' ? `${path}[${k}]` : path ? `${path}.${k}` : k);

/** Keywords where a sub-schema (object or boolean) is expected. */
const SUBSCHEMA_KEYS = ['items', 'additionalProperties', 'propertyNames', 'not', 'if', 'then', 'else'];
/** Nested `$ref` hops followed without reading deeper into the value: beyond, the schema loops (a -> b -> a). */
export const MAX_REF_HOPS = 32;
/** Nested applicators at one value position (an honest schema stays far below). */
const MAX_SAME_VALUE_HOPS = 256;

/**
 * Keywords of [schema] (at any depth) that the validator does not know, and sub-schemas that are neither an object nor a
 * boolean (`items` as a tuple array, a string...); empty = supported.
 */
export function unsupportedKeywords(schema: unknown, at = ''): string[] {
  const out: string[] = [];
  const walk = (s: unknown, p: string): void => {
    if (typeof s === 'boolean') return;
    if (!isObj(s)) {
      out.push(`${p} (sous-schema ni objet ni booleen)`);
      return;
    }
    for (const [k, v] of Object.entries(s)) {
      if (!SCHEMA_ANNOTATIONS.has(k) && !SCHEMA_ASSERTIONS.has(k)) out.push(`${p}/${k}`);
      if (k === 'properties' || k === '$defs') {
        if (isObj(v)) for (const [name, sub] of Object.entries(v)) walk(sub, `${p}/${k}/${name}`);
        else out.push(`${p}/${k} (objet attendu)`);
      } else if (k === 'allOf' || k === 'anyOf' || k === 'oneOf') {
        if (Array.isArray(v)) v.forEach((sub, i) => walk(sub, `${p}/${k}/${i}`));
        else out.push(`${p}/${k} (liste attendue)`);
      } else if (SUBSCHEMA_KEYS.includes(k)) walk(v, `${p}/${k}`);
    }
  };
  walk(schema, at);
  return out;
}

export class SchemaValidator {
  private readonly patterns = new Map<string, RegExp>();

  /**
   * Throws on a schema it cannot apply faithfully: unknown keyword, malformed sub-schema, invalid `pattern` (all patterns are
   * compiled here, once), unresolved `$ref`, or a cycle that reads nothing (`$ref` chain beyond MAX_REF_HOPS, applicators
   * looping on the dry run).
   */
  constructor(private readonly root: Obj) {
    const unknown = unsupportedKeywords(root);
    if (unknown.length) throw new Error(`mots-cles JSON Schema non geres : ${unknown.join(', ')}`);
    const walk = (s: unknown): void => {
      if (!isObj(s)) return;
      if (typeof s.pattern === 'string') this.patterns.set(s.pattern, new RegExp(s.pattern, 'u'));
      if (typeof s.$ref === 'string') {
        let node: Schema = s;
        for (let hops = 0; isObj(node) && typeof node.$ref === 'string'; hops++) {
          if (hops >= MAX_REF_HOPS) throw new Error(`cycle de $ref : ${s.$ref}`);
          node = this.resolveRef(node.$ref as string);
        }
      }
      for (const [k, v] of Object.entries(s)) {
        if (k === 'properties' || k === '$defs') Object.values(v as Obj).forEach(walk);
        else if (Array.isArray(v) && (k === 'allOf' || k === 'anyOf' || k === 'oneOf')) v.forEach(walk);
        else if (SUBSCHEMA_KEYS.includes(k)) walk(v);
      }
    };
    walk(root);
    // Dry run on an empty object and on null: an applicator cycle that reads nothing (allOf -> $ref -> allOf...) throws at
    // start-up rather than on the first document.
    this.errors({});
    this.errors(null);
  }

  /** Issues of [value] against the root schema (or [schema]); empty = valid. Never throws on a value. */
  errors(value: unknown, schema: Schema = this.root): SchemaIssue[] {
    const out: SchemaIssue[] = [];
    this.visit(schema, value, '', out);
    return out;
  }

  private regex(p: string): RegExp {
    const r = this.patterns.get(p);
    if (!r) throw new Error(`motif non compile : ${p}`); // every pattern of the schema is compiled by the constructor
    return r;
  }

  private resolveRef(ref: string): Schema {
    if (!ref.startsWith('#')) throw new Error(`$ref externe non gere : ${ref}`);
    let node: unknown = this.root;
    for (const part of ref.slice(1).split('/').filter(Boolean)) {
      const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
      node = isObj(node) && own(node, key) ? node[key] : undefined;
      if (node === undefined) throw new Error(`$ref introuvable : ${ref}`);
    }
    return node as Schema;
  }

  private ok(schema: Schema, value: unknown, path: string, hops = 0): boolean {
    const e: SchemaIssue[] = [];
    this.visit(schema, value, path, e, hops + 1);
    return e.length === 0;
  }

  private visit(schema: Schema, value: unknown, path: string, out: SchemaIssue[], hops = 0): void {
    // Applicators at the same value (ref, allOf...) without reading deeper: a schema that loops through them is refused.
    if (hops > MAX_SAME_VALUE_HOPS) throw new Error(`schema cyclique a ${path || '/'}`);
    if (schema === true) return;
    const err = (message: string): void => {
      out.push({ path, message });
    };
    if (schema === false) return err('valeur interdite');
    const s = schema;
    if (typeof s.$ref === 'string') this.visit(this.resolveRef(s.$ref), value, path, out, hops + 1);
    if (s.type !== undefined) {
      const types = (Array.isArray(s.type) ? s.type : [s.type]) as string[];
      if (!types.some((t) => isType(value, t))) return err(`type ${typeOf(value)} au lieu de ${types.join(' ou ')}`);
    }
    if (Array.isArray(s.enum) && !s.enum.some((e) => canon(e) === canon(value))) err(`valeur non prevue (${s.enum.map((e) => JSON.stringify(e)).join(', ')})`);
    if (own(s, 'const') && canon(s.const) !== canon(value)) err(`doit valoir ${JSON.stringify(s.const)}`);
    if (typeof value === 'string') {
      if (typeof s.pattern === 'string' && !this.regex(s.pattern).test(value)) err(`forme invalide (motif ${s.pattern})`);
      const len = [...value].length;
      if (typeof s.minLength === 'number' && len < s.minLength) err(`texte trop court (${s.minLength} au moins)`);
      if (typeof s.maxLength === 'number' && len > s.maxLength) err(`texte trop long (${s.maxLength} au plus)`);
    }
    if (typeof value === 'number') {
      if (typeof s.minimum === 'number' && value < s.minimum) err(`inferieur a ${s.minimum}`);
      if (typeof s.maximum === 'number' && value > s.maximum) err(`superieur a ${s.maximum}`);
    }
    if (Array.isArray(value)) {
      if (typeof s.minItems === 'number' && value.length < s.minItems) err(`moins de ${s.minItems} element(s)`);
      if (typeof s.maxItems === 'number' && value.length > s.maxItems) err(`plus de ${s.maxItems} elements`);
      if (s.uniqueItems === true && new Set(value.map(canon)).size !== value.length) err('elements en double');
      if (s.items !== undefined) value.forEach((v, i) => this.visit(s.items as Schema, v, child(path, i), out));
    }
    if (isObj(value)) {
      const keys = Object.keys(value);
      for (const r of (s.required as string[] | undefined) ?? []) if (!own(value, r)) err(`champ obligatoire absent : ${r}`);
      if (typeof s.minProperties === 'number' && keys.length < s.minProperties) err(`moins de ${s.minProperties} champ(s)`);
      if (typeof s.maxProperties === 'number' && keys.length > s.maxProperties) err(`plus de ${s.maxProperties} champs`);
      if (s.propertyNames !== undefined) for (const k of keys) if (!this.ok(s.propertyNames as Schema, k, path)) err(`nom de champ invalide : ${k}`);
      const props = isObj(s.properties) ? s.properties : {};
      for (const k of keys) {
        if (own(props, k)) this.visit(props[k] as Schema, value[k], child(path, k), out);
        else if (s.additionalProperties === false) err(`champ non prevu : ${k}`);
        else if (s.additionalProperties !== undefined && s.additionalProperties !== true) this.visit(s.additionalProperties as Schema, value[k], child(path, k), out);
      }
    }
    for (const sub of (s.allOf as Schema[] | undefined) ?? []) this.visit(sub, value, path, out, hops + 1);
    if (Array.isArray(s.anyOf) && !s.anyOf.some((sub) => this.ok(sub as Schema, value, path, hops))) err('aucune des formes possibles ne convient');
    if (Array.isArray(s.oneOf)) {
      const n = s.oneOf.filter((sub) => this.ok(sub as Schema, value, path, hops)).length;
      if (n !== 1) err(n === 0 ? 'aucune des formes possibles ne convient' : 'plusieurs formes conviennent (une seule attendue)');
    }
    if (s.not !== undefined && this.ok(s.not as Schema, value, path, hops)) err('combinaison de champs interdite');
    if (s.if !== undefined) {
      const branch = this.ok(s.if as Schema, value, path, hops) ? s.then : s.else;
      if (branch !== undefined) this.visit(branch as Schema, value, path, out, hops + 1);
    }
  }
}
