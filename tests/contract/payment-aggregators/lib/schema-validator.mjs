// Validateur JSON Schema (sous-ensemble draft 2020-12) sans dependance : aucun validateur 2020-12 n'est installe
// dans le depot (ajv 6 dans apps/api). Il couvre les mots-cles utilises par docs/contracts/schemas/*.json et le
// fragment OpenAPI ; un mot-cle inconnu LEVE une erreur (jamais ignore en silence : un schema qui evolue ne doit pas
// rendre un test vert par omission). `format` est une annotation (non verifiee) ; `default` et `description` aussi.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
export const readJson = (rel) => JSON.parse(readFileSync(resolve(ROOT, rel), 'utf8'));

const ANNOTATIONS = new Set([
  '$schema', '$id', '$defs', 'title', 'description', 'default', 'format', 'examples', 'example', 'deprecated',
  'writeOnly', 'readOnly', 'nullable', 'externalDocs', 'xml',
]);
const ASSERTIONS = new Set([
  '$ref', 'type', 'enum', 'const', 'pattern', 'required', 'properties', 'additionalProperties', 'propertyNames',
  'items', 'minItems', 'maxItems', 'uniqueItems', 'minimum', 'maximum', 'minLength', 'maxLength', 'minProperties',
  'maxProperties', 'oneOf', 'anyOf', 'allOf', 'not', 'if', 'then', 'else', 'unevaluatedProperties',
]);

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const isType = (v, t) => (t === 'number' ? typeof v === 'number' : t === 'integer' ? Number.isInteger(v) : typeOf(v) === t);
const deepEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** documents : { nomDeFichier -> schema } pour resoudre les $ref de fichier. */
export function makeValidator(root, documents = {}) {
  function resolveRef(ref, base) {
    const [file, frag = ''] = ref.split('#');
    let doc = base.doc;
    if (file) {
      const name = file.split('/').pop();
      doc = documents[name];
      if (!doc) throw new Error(`$ref de fichier non fourni : ${ref}`);
    }
    let node = doc;
    for (const part of frag.split('/').filter(Boolean)) {
      node = node?.[part.replace(/~1/g, '/').replace(/~0/g, '~')];
      if (node === undefined) throw new Error(`$ref introuvable : ${ref}`);
    }
    return { node, doc };
  }

  /** Accumule "chemin : message" dans errors ; retourne l'ensemble des proprietes evaluees. */
  function visit(schema, value, path, errors, ctx) {
    if (schema === true) return new Set();
    if (schema === false) { errors.push(`${path || '/'} : schema false`); return new Set(); }
    for (const k of Object.keys(schema)) {
      if (!ANNOTATIONS.has(k) && !ASSERTIONS.has(k)) throw new Error(`mot-cle non gere par le validateur de test : ${k}`);
    }
    const evaluated = new Set();
    const err = (m) => errors.push(`${path || '/'} : ${m}`);
    const sub = (s, v, p, c = ctx) => {
      const e = [];
      const ev = visit(s, v, p, e, c);
      return { ok: e.length === 0, e, ev };
    };

    if (schema.$ref) {
      const { node, doc } = resolveRef(schema.$ref, ctx);
      const r = sub(node, value, path, { doc });
      errors.push(...r.e);
      r.ev.forEach((x) => evaluated.add(x));
    }
    if (schema.type !== undefined) {
      const ts = Array.isArray(schema.type) ? schema.type : [schema.type];
      if (!ts.some((t) => isType(value, t))) { err(`type ${typeOf(value)} (attendu ${ts.join('|')})`); return evaluated; }
    }
    if (schema.enum && !schema.enum.some((e) => deepEq(e, value))) err('valeur hors enum');
    if ('const' in schema && !deepEq(schema.const, value)) err(`different de const ${JSON.stringify(schema.const)}`);
    if (typeof value === 'string') {
      if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) err(`ne respecte pas le motif ${schema.pattern}`);
      if (schema.minLength !== undefined && [...value].length < schema.minLength) err(`trop court (${schema.minLength})`);
      if (schema.maxLength !== undefined && [...value].length > schema.maxLength) err(`trop long (${schema.maxLength})`);
    }
    if (typeof value === 'number') {
      if (schema.minimum !== undefined && value < schema.minimum) err(`< ${schema.minimum}`);
      if (schema.maximum !== undefined && value > schema.maximum) err(`> ${schema.maximum}`);
    }
    if (Array.isArray(value)) {
      if (schema.minItems !== undefined && value.length < schema.minItems) err(`moins de ${schema.minItems} elements`);
      if (schema.maxItems !== undefined && value.length > schema.maxItems) err(`plus de ${schema.maxItems} elements`);
      if (schema.uniqueItems && new Set(value.map((v) => JSON.stringify(v))).size !== value.length) err('elements dupliques');
      if (schema.items) value.forEach((v, i) => errors.push(...sub(schema.items, v, `${path}/${i}`).e));
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const keys = Object.keys(value);
      for (const r of schema.required ?? []) if (!(r in value)) err(`propriete requise absente : ${r}`);
      if (schema.minProperties !== undefined && keys.length < schema.minProperties) err(`moins de ${schema.minProperties} proprietes`);
      if (schema.maxProperties !== undefined && keys.length > schema.maxProperties) err(`plus de ${schema.maxProperties} proprietes`);
      if (schema.propertyNames) for (const k of keys) errors.push(...sub(schema.propertyNames, k, `${path}/${k}(nom)`).e);
      for (const [k, s] of Object.entries(schema.properties ?? {})) {
        if (k in value) { evaluated.add(k); errors.push(...sub(s, value[k], `${path}/${k}`).e); }
      }
      if (schema.additionalProperties !== undefined) {
        for (const k of keys) {
          if (schema.properties && k in schema.properties) continue;
          evaluated.add(k);
          if (schema.additionalProperties === false) err(`propriete non prevue : ${k}`);
          else if (schema.additionalProperties !== true) errors.push(...sub(schema.additionalProperties, value[k], `${path}/${k}`).e);
        }
      }
    }
    if (schema.allOf) {
      for (const s of schema.allOf) { const r = sub(s, value, path); errors.push(...r.e); r.ev.forEach((x) => evaluated.add(x)); }
    }
    if (schema.anyOf) {
      const good = schema.anyOf.map((s) => sub(s, value, path)).filter((r) => r.ok);
      if (!good.length) err('aucune alternative anyOf ne convient');
      good.forEach((r) => r.ev.forEach((x) => evaluated.add(x)));
    }
    if (schema.oneOf) {
      const good = schema.oneOf.map((s) => sub(s, value, path)).filter((r) => r.ok);
      if (good.length !== 1) err(`oneOf : ${good.length} alternatives conviennent (1 attendue)`);
      good.forEach((r) => r.ev.forEach((x) => evaluated.add(x)));
    }
    if (schema.not && sub(schema.not, value, path).ok) err('correspond a un schema interdit (not)');
    if (schema.if) {
      const c = sub(schema.if, value, path);
      const branch = c.ok ? schema.then : schema.else;
      if (c.ok) c.ev.forEach((x) => evaluated.add(x));
      if (branch) { const r = sub(branch, value, path); errors.push(...r.e); r.ev.forEach((x) => evaluated.add(x)); }
    }
    if (schema.unevaluatedProperties === false && value && typeof value === 'object' && !Array.isArray(value)) {
      for (const k of Object.keys(value)) if (!evaluated.has(k)) err(`propriete non evaluee : ${k}`);
    }
    return evaluated;
  }

  return {
    errors(value, schema = root) {
      const errors = [];
      visit(schema, value, '', errors, { doc: root });
      return errors;
    },
    valid(value, schema = root) {
      return this.errors(value, schema).length === 0;
    },
  };
}

export function loadSchemas() {
  const descripteur = readJson('docs/contracts/schemas/agregateur-descripteur.schema.json');
  const modele = readJson('docs/contracts/schemas/agregateur-modele.schema.json');
  const docs = {
    'agregateur-descripteur.schema.json': descripteur,
    'agregateur-modele.schema.json': modele,
  };
  return {
    descripteur,
    modele,
    nokash: readJson('infra/providers/modeles/nokash.json'),
    descripteurValidator: makeValidator(descripteur, docs),
    modeleValidator: makeValidator(modele, docs),
    docs,
  };
}
