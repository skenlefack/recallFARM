/**
 * Validation of REAL responses against a contract fragment (docs/contracts/*.openapi.json) from the jest e2e, without a dependency:
 * the validator of tests/contract (ES module) cannot be loaded by ts-jest. Same discipline: a keyword that is not known THROWS (never ignored,
 * a schema that evolves must not turn a test green by omission); `format` date-time, date and uuid ARE checked here (stricter than an annotation).
 */
import { readFileSync } from 'fs';
import { join } from 'path';

type Schema = { [k: string]: unknown };

const ANNOTATIONS = new Set(['description', 'title', 'default', 'example', 'examples', 'deprecated', 'readOnly', 'writeOnly', 'nullable', 'externalDocs', '$schema', '$id']);
const ASSERTIONS = new Set(['$ref', 'type', 'enum', 'const', 'pattern', 'required', 'properties', 'additionalProperties', 'items', 'minItems', 'maxItems', 'minimum', 'maximum', 'oneOf', 'anyOf', 'allOf', 'format', 'if', 'then', 'else', 'maxLength', 'minLength', 'uniqueItems', 'multipleOf']);
const FORMATS: Record<string, RegExp> = {
  'date-time': /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/,
  date: /^\d{4}-\d{2}-\d{2}$/,
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
};

const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const isType = (v: unknown, t: string): boolean => (t === 'number' ? typeof v === 'number' : typeOf(v) === t);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export function loadFragment(file: string): { components: { schemas: Record<string, Schema> } } {
  return JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'docs', 'contracts', file), 'utf8'));
}

/** Validator for the schemas of a fragment; returns the list of differences (empty: conform). */
export function makeChecker(fragment: { components: { schemas: Record<string, Schema> } }) {
  const check = (value: unknown, schema: Schema | boolean, path: string): string[] => {
    // Boolean schemas (JSON Schema): true accepts everything, false nothing (e.g. `gap: false` = property forbidden).
    if (schema === true) return [];
    if (schema === false) return [`${path}: valeur interdite par le schema`];
    for (const k of Object.keys(schema)) {
      if (!ASSERTIONS.has(k) && !ANNOTATIONS.has(k) && !k.startsWith('x-')) throw new Error(`mot-cle de schema non gere : ${k} (${path})`);
    }
    if (typeof schema.$ref === 'string') {
      const name = schema.$ref.replace('#/components/schemas/', '');
      const target = fragment.components.schemas[name];
      if (!target) throw new Error(`schema ${name} absent du fragment`);
      return check(value, target, path);
    }
    const errs: string[] = [];
    if (schema.oneOf) {
      const results = (schema.oneOf as Schema[]).map((s) => check(value, s, path));
      const ok = results.filter((r) => r.length === 0).length;
      if (ok !== 1) errs.push(`${path}: ${ok} branches oneOf valides (${results.flat().join(' ; ')})`);
    }
    if (schema.anyOf && !(schema.anyOf as Schema[]).some((s) => check(value, s, path).length === 0)) errs.push(`${path}: aucune branche anyOf valide`);
    for (const s of (schema.allOf as Schema[] | undefined) ?? []) errs.push(...check(value, s, path));
    if (schema.if !== undefined) {
      const branch = check(value, schema.if as Schema, path).length === 0 ? schema.then : schema.else;
      if (branch !== undefined) errs.push(...check(value, branch as Schema, path));
    }
    if (schema.type) {
      const types = Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string];
      if (!types.some((t) => isType(value, t))) return [...errs, `${path}: type ${typeOf(value)}, attendu ${types.join('|')}`];
    }
    if ('const' in schema && !same(value, schema.const)) errs.push(`${path}: ${JSON.stringify(value)} different de la constante ${JSON.stringify(schema.const)}`);
    if (schema.enum && !(schema.enum as unknown[]).some((e) => same(e, value))) errs.push(`${path}: ${JSON.stringify(value)} hors enum`);
    if (typeof value === 'string') {
      if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(value)) errs.push(`${path}: ne respecte pas ${schema.pattern}`);
      const f = typeof schema.format === 'string' ? FORMATS[schema.format] : undefined;
      if (f && !f.test(value)) errs.push(`${path}: ${JSON.stringify(value)} n'est pas un(e) ${schema.format}`);
      if (typeof schema.maxLength === 'number' && [...value].length > schema.maxLength) errs.push(`${path}: plus de ${schema.maxLength} caracteres`);
      if (typeof schema.minLength === 'number' && [...value].length < schema.minLength) errs.push(`${path}: moins de ${schema.minLength} caracteres`);
    }
    if (typeof value === 'number') {
      if (typeof schema.minimum === 'number' && value < schema.minimum) errs.push(`${path}: ${value} < ${schema.minimum}`);
      if (typeof schema.maximum === 'number' && value > schema.maximum) errs.push(`${path}: ${value} > ${schema.maximum}`);
      if (typeof schema.multipleOf === 'number' && !Number.isInteger(value / schema.multipleOf)) errs.push(`${path}: ${value} n'est pas un multiple de ${schema.multipleOf}`);
    }
    if (Array.isArray(value)) {
      if (typeof schema.minItems === 'number' && value.length < schema.minItems) errs.push(`${path}: ${value.length} elements, ${schema.minItems} au moins`);
      if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) errs.push(`${path}: ${value.length} elements, ${schema.maxItems} au plus`);
      if (schema.uniqueItems === true && new Set(value.map((v) => JSON.stringify(v))).size !== value.length) errs.push(`${path}: elements en double`);
      if (schema.items) value.forEach((v, i) => errs.push(...check(v, schema.items as Schema, `${path}[${i}]`)));
    }
    if (typeOf(value) === 'object') {
      const o = value as Record<string, unknown>;
      const props = (schema.properties ?? {}) as Record<string, Schema | boolean>;
      for (const k of (schema.required as string[] | undefined) ?? []) if (!(k in o)) errs.push(`${path}.${k}: requis`);
      for (const [k, v] of Object.entries(o)) {
        if (Object.hasOwn(props, k)) errs.push(...check(v, props[k], `${path}.${k}`));
        else if (schema.additionalProperties === false) errs.push(`${path}.${k}: non documente`);
        else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') errs.push(...check(v, schema.additionalProperties as Schema, `${path}.${k}`));
      }
    }
    return errs;
  };
  return {
    /** Differences between [value] and the schema `components.schemas[name]` of the fragment. */
    errors: (value: unknown, name: string): string[] => check(value, { $ref: `#/components/schemas/${name}` }, '$'),
  };
}
