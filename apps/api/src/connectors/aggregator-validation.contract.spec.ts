/**
 * I-06, test de contrat « schema = validateur » (ADR-017 D8) : le validateur refuse AU MOINS ce que refuse
 * docs/contracts/schemas/agregateur-descripteur.schema.json.
 *
 * Pas d'ajv dans le depot (ajv 6, transitif, ne lit pas le brouillon 2020-12) et aucune dependance nouvelle :
 * un interpreteur minimal des mots-cles PRESENTS dans ce schema est ecrit ici (il echoue sur tout mot-cle inconnu,
 * pour ne jamais accepter en silence). Corpus : chaque noeud du descripteur NOKASH reel est remplace par des
 * valeurs de mauvais type, supprime, ou complete d'une cle inconnue ; plus des valeurs ciblees. Pour chaque
 * mutation que le schema refuse, le validateur doit refuser.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { AggregatorTemplateRef, validateAggregatorDescriptor } from './aggregator-validation';
import { toContract05 } from '../testing/nokash-kit';

/** Keywords read by the interpreter; any other keyword makes it throw (see KNOWN). */
interface SchemaObject {
  [keyword: string]: unknown;
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  required?: string[];
  properties?: Record<string, Schema>;
  additionalProperties?: Schema;
  propertyNames?: Schema;
  minProperties?: number;
  maxProperties?: number;
  unevaluatedProperties?: boolean;
  items?: Schema;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  oneOf?: Schema[];
  anyOf?: Schema[];
  not?: Schema;
}
type Schema = SchemaObject | boolean;

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** A JSON Schema is an object or a boolean; anything else in the schema file is an error of the test. */
function asSchema(v: unknown): Schema {
  if (typeof v === 'boolean') return v;
  if (isRecord(v)) return v as SchemaObject;
  throw new Error('schema attendu (objet ou booleen)');
}

const ROOT = join(__dirname, '../../../..');
/** payer_fields of contract 0.5.0 (closed `format`, `pattern` refused); a no-op once the architect's schema is merged. */
function schemaContract05(raw: Record<string, unknown>): Record<string, unknown> {
  const defs = raw.$defs as Record<string, { properties: Record<string, { items: { properties: Record<string, unknown>; required: string[] } }> }>;
  const items = defs.methodVariant.properties.payer_fields.items;
  if ('format' in items.properties) return raw;
  delete items.properties.pattern;
  items.properties.format = { enum: ['ascii_alnum_space', 'digits', 'phone_e164', 'email'] };
  items.properties.min_length = { type: 'integer', minimum: 1, maximum: 254 };
  items.required = ['name', 'format'];
  return raw;
}
const SCHEMA = asSchema(schemaContract05(JSON.parse(readFileSync(join(ROOT, 'docs/contracts/schemas/agregateur-descripteur.schema.json'), 'utf8'))));
// Template and schema of contract 0.5.0 (feat/P1.2v2-architecte): no-ops once the architect's files are merged.
const MODEL = toContract05(JSON.parse(readFileSync(join(ROOT, 'infra/providers/modeles/nokash.json'), 'utf8'))) as unknown as {
  fields: AggregatorTemplateRef['fields'];
  secret_paths: string[];
  descriptor: Record<string, unknown>;
};

/* ------------------------------------------------------------- interpreteur minimal (brouillon 2020-12) */

const KNOWN = new Set([
  '$schema', '$id', 'title', 'description', 'default', 'examples', 'format', '$ref', '$defs',
  'type', 'enum', 'const', 'pattern', 'minLength', 'maxLength', 'minimum', 'maximum',
  'required', 'properties', 'additionalProperties', 'propertyNames', 'minProperties', 'maxProperties', 'unevaluatedProperties',
  'items', 'minItems', 'maxItems', 'uniqueItems', 'oneOf', 'anyOf', 'not',
]);

function resolveRef(ref: string): Schema {
  if (!ref.startsWith('#/')) throw new Error(`$ref non gere : ${ref}`);
  let cur: unknown = SCHEMA;
  for (const k of ref.slice(2).split('/')) {
    if (!isRecord(cur) || !Object.hasOwn(cur, k)) throw new Error(`$ref introuvable : ${ref}`);
    cur = cur[k];
  }
  return asSchema(cur);
}

function typeOk(t: string, v: unknown): boolean {
  switch (t) {
    case 'object':
      return !!v && typeof v === 'object' && !Array.isArray(v);
    case 'array':
      return Array.isArray(v);
    case 'string':
      return typeof v === 'string';
    case 'integer':
      return typeof v === 'number' && Number.isInteger(v);
    case 'number':
      return typeof v === 'number';
    case 'boolean':
      return typeof v === 'boolean';
    case 'null':
      return v === null;
    default:
      throw new Error(`type inconnu ${t}`);
  }
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v);
}

/** Property names evaluated by a schema (properties, additionalProperties, through $ref), for unevaluatedProperties. */
function evaluatedKeys(schema: Schema, v: Record<string, unknown>): Set<string> | 'all' {
  if (typeof schema === 'boolean') return new Set();
  if (schema.additionalProperties !== undefined) return 'all';
  const keys = new Set<string>(Object.keys(schema.properties ?? {}).filter((k) => Object.hasOwn(v, k)));
  if (schema.$ref) {
    const inner = evaluatedKeys(resolveRef(schema.$ref), v);
    if (inner === 'all') return 'all';
    inner.forEach((k) => keys.add(k));
  }
  return keys;
}

export function schemaValid(schema: Schema, v: unknown): boolean {
  if (schema === true) return true;
  if (schema === false) return false;
  for (const k of Object.keys(schema)) if (!KNOWN.has(k)) throw new Error(`mot-cle non gere par l'interpreteur : ${k}`);
  if (schema.$ref && !schemaValid(resolveRef(schema.$ref), v)) return false;
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => typeOk(t, v))) return false;
  }
  if (schema.enum && !schema.enum.some((e: unknown) => canonical(e) === canonical(v))) return false;
  if ('const' in schema && canonical(schema.const) !== canonical(v)) return false;
  if (typeof v === 'string') {
    const len = [...v].length;
    if (schema.minLength !== undefined && len < schema.minLength) return false;
    if (schema.maxLength !== undefined && len > schema.maxLength) return false;
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(v)) return false;
  }
  if (typeof v === 'number') {
    if (schema.minimum !== undefined && v < schema.minimum) return false;
    if (schema.maximum !== undefined && v > schema.maximum) return false;
  }
  if (Array.isArray(v)) {
    if (schema.minItems !== undefined && v.length < schema.minItems) return false;
    if (schema.maxItems !== undefined && v.length > schema.maxItems) return false;
    if (schema.uniqueItems && new Set(v.map(canonical)).size !== v.length) return false;
    const items = schema.items;
    if (items !== undefined && !v.every((x) => schemaValid(items, x))) return false;
  }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o);
    if (schema.required && !schema.required.every((r) => Object.hasOwn(o, r))) return false;
    if (schema.minProperties !== undefined && keys.length < schema.minProperties) return false;
    if (schema.maxProperties !== undefined && keys.length > schema.maxProperties) return false;
    const names = schema.propertyNames;
    if (names !== undefined && !keys.every((k) => schemaValid(names, k))) return false;
    const props = schema.properties ?? {};
    const extra = schema.additionalProperties;
    for (const k of keys) {
      if (Object.hasOwn(props, k)) {
        if (!schemaValid(props[k], o[k])) return false;
      } else if (extra !== undefined && !schemaValid(extra, o[k])) return false;
    }
    if (schema.unevaluatedProperties === false) {
      const ev = evaluatedKeys(schema, o);
      if (ev !== 'all' && keys.some((k) => !ev.has(k))) return false;
    }
  }
  if (schema.oneOf && schema.oneOf.filter((s) => schemaValid(s, v)).length !== 1) return false;
  if (schema.anyOf && !schema.anyOf.some((s) => schemaValid(s, v))) return false;
  if (schema.not && schemaValid(schema.not, v)) return false;
  return true;
}

/* ------------------------------------------------------------- corpus de mutations */

type Path = Array<string | number>;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function nodes(v: unknown, path: Path = [], out: Array<{ path: Path; value: unknown }> = []) {
  out.push({ path, value: v });
  if (Array.isArray(v)) v.forEach((x, i) => nodes(x, [...path, i], out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) nodes(x, [...path, k], out);
  return out;
}

function setAt(doc: unknown, path: Path, value: unknown, del = false): unknown {
  const d = clone(doc);
  if (!path.length) return value;
  let o: unknown = d;
  for (const k of path.slice(0, -1)) o = child(o, k);
  const last = path[path.length - 1];
  if (Array.isArray(o)) {
    if (del) o.splice(Number(last), 1);
    else o[Number(last)] = value;
  } else if (isRecord(o)) {
    if (del) delete o[String(last)];
    else o[String(last)] = value;
  } else throw new Error(`chemin ${path.join('.')} hors du document`);
  return d;
}

function child(o: unknown, k: string | number): unknown {
  if (Array.isArray(o)) return o[Number(k)];
  if (isRecord(o)) return o[String(k)];
  throw new Error(`segment ${String(k)} hors du document`);
}

const PROTO_KEYS = ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty'];

function withOwnKey(o: unknown, k: string, v: unknown): unknown {
  Object.defineProperty(o, k, { value: v, enumerable: true, configurable: true, writable: true });
  return o;
}

const WRONG = [7, 1.5, -1, '', 'x', 'http://evil.example', true, null, [], {}, ['x'], { zz: 1 }];

function mutations(doc: Record<string, unknown>): Array<{ name: string; doc: unknown }> {
  const out: Array<{ name: string; doc: unknown }> = [];
  for (const { path, value } of nodes(doc)) {
    const at = path.join('.') || '(racine)';
    for (const w of WRONG) if (canonical(w) !== canonical(value)) out.push({ name: `${at} = ${JSON.stringify(w)}`, doc: setAt(doc, path, w) });
    if (path.length) out.push({ name: `${at} supprime`, doc: setAt(doc, path, undefined, true) });
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      out.push({ name: `${at} + cle inconnue`, doc: setAt(doc, path, { ...value, zz_inconnue: 'x' }) });
      // Revue I-06 majeur 2 : cles heritees du prototype, en cles PROPRES (comme les produit JSON.parse).
      for (const k of PROTO_KEYS) out.push({ name: `${at} + ${k}`, doc: setAt(doc, path, withOwnKey(clone(value), k, 'x')) });
    }
    if (Array.isArray(value) && value.length) out.push({ name: `${at} + doublon`, doc: setAt(doc, path, [...value, clone(value[0])]) });
    if (typeof value === 'string') {
      out.push({ name: `${at} tres long`, doc: setAt(doc, path, value + 'x'.repeat(600)) });
      out.push({ name: `${at} en majuscules`, doc: setAt(doc, path, value.toUpperCase()) });
      out.push({ name: `${at} avec espace`, doc: setAt(doc, path, `${value} x`) });
    }
    if (typeof value === 'number') {
      out.push({ name: `${at} = 0`, doc: setAt(doc, path, 0) });
      out.push({ name: `${at} = 1e9`, doc: setAt(doc, path, 1e9) });
    }
  }
  return out;
}

const template: AggregatorTemplateRef = { fields: MODEL.fields, secret_paths: MODEL.secret_paths };

describe('contrat : le validateur refuse au moins ce que refuse le schema', () => {
  it("l'interpreteur et le validateur acceptent le descripteur NOKASH du modele", () => {
    expect(schemaValid(SCHEMA, MODEL.descriptor)).toBe(true);
    expect(validateAggregatorDescriptor(MODEL.descriptor, { template })).toEqual([]);
  });

  it("l'interpreteur suit le schema sur des cas connus (garde-fou du test lui-meme)", () => {
    const d = MODEL.descriptor;
    expect(schemaValid(SCHEMA, { ...d, sms: {} })).toBe(false);
    const failover: Path = ['payment', 'initiate', 'outcome', 'rules', 0, 'failover'];
    expect(schemaValid(SCHEMA, setAt(d, failover, true))).toBe(false);
    expect(schemaValid(SCHEMA, setAt(d, failover, false))).toBe(true);
    expect(schemaValid(SCHEMA, setAt(d, ['payment', 'status', 'unknown'], 1))).toBe(false);
    expect(() => setAt(d, ['label', 'x', 'y'], 1)).toThrow(/hors du document/);
    expect(() => resolveRef('#/$defs/absent')).toThrow(/introuvable/);
    expect(() => asSchema(3)).toThrow(/schema attendu/);
    expect(() => schemaValid({ if: {} }, 1)).toThrow(/non gere/);
    expect(() => schemaValid({ $ref: 'autre.json' }, 1)).toThrow(/non gere/);
    expect(schemaValid(false, 1)).toBe(false);
    expect(schemaValid({ type: ['number', 'null'] }, null)).toBe(true);
    expect(() => schemaValid({ type: 'date' }, 1)).toThrow(/type inconnu/);
  });

  it('chaque mutation refusee par le schema est refusee par le validateur', () => {
    const corpus = mutations(MODEL.descriptor);
    const refusedBySchema = corpus.filter((m) => !schemaValid(SCHEMA, m.doc));
    const missed = refusedBySchema.filter((m) => validateAggregatorDescriptor(m.doc, { template }).length === 0).map((m) => m.name);
    expect(missed).toEqual([]);
    // Le corpus exerce vraiment le schema : des milliers de cas, la plupart refuses.
    expect(corpus.length).toBeGreaterThan(2000);
    expect(refusedBySchema.length).toBeGreaterThan(1500);
  });

  it('valeurs ciblees refusees par le schema', () => {
    const d = MODEL.descriptor;
    const targeted: Array<[string, unknown]> = [
      ['jsonPath', setAt(d, ['payment', 'webhook', 'ref'], 'a.')],
      ['jsonPath vide', setAt(d, ['payment', 'webhook', 'ref'], '')],
      ['secretRef litteral', setAt(d, ['inbound_auth', 'secret'], 'abcdef')],
      ['secretRef nom en majuscules', setAt(d, ['inbound_auth', 'secret'], '${secret:ABC}')],
      ['matcher a deux cles', setAt(d, ['payment', 'status', 'outcome', 'rules', 0, 'match'], { equals: 'a', prefix: 'b' })],
      ['http 600', setAt(d, ['payment', 'initiate', 'outcome', 'http'], { '600': 'inconnu' })],
      ['timeout 61000', setAt(d, ['payment', 'initiate', 'timeout_ms'], 61000)],
      ['min_interval_s 3601', setAt(d, ['payment', 'status', 'min_interval_s'], 3601)],
      ['ttl_s -1', setAt(d, ['payment', 'balance', 'pre', 'ttl_s'], -1)],
      ['methode DELETE', setAt(d, ['payment', 'status', 'method'], 'DELETE')],
      ['url ftp', setAt(d, ['payment', 'status', 'url'], 'ftp://x')],
      ['payout auth oauth sans token_url', setAt(d, ['auth'], { type: 'oauth2_client_credentials', client_id: 'a', client_secret: '${secret:i_space_key}' })],
      ['oauth token_url http', setAt(d, ['auth'], { type: 'oauth2_client_credentials', token_url: 'http://x', client_id: 'a', client_secret: '${secret:i_space_key}' })],
      ['refund_webhook statut paye', setAt(d, ['payment', 'refund_webhook'], { status: 's', status_map: { OK: 'paye' } })],
      ['amount_unit centimes', setAt(d, ['payment', 'webhook', 'amount_unit'], 'cents')],
      ['payer max_length 255', setAt(d, ['payment', 'methods', 'carte', 'payer_fields', 0, 'max_length'], 255)],
      ['normalize inconnu', setAt(d, ['payment', 'methods', 'carte', 'payer_fields', 0, 'normalize'], 'upper')],
      ['success.http texte', setAt(d, ['payment', 'initiate', 'success'], { http: ['200'] })],
      ['variant sans fields', setAt(d, ['inbound_auth', 'variants', 0], { name: 'x1' })],
      ['hmac_sha256 sans secret', setAt(d, ['inbound_auth'], { type: 'hmac_sha256', header: 'x' })],
      ['whatsapp', { ...d, whatsapp: {} }],
      ['ussd', { ...d, ussd: {} }],
    ];
    for (const [name, doc] of targeted) {
      expect([name, schemaValid(SCHEMA, doc)]).toEqual([name, false]);
      expect([name, validateAggregatorDescriptor(doc, { template }).length > 0]).toEqual([name, true]);
    }
  });
});
