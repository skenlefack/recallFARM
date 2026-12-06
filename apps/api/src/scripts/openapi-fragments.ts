/**
 * A-02-bis (ADR-017): merges into the generated OpenAPI document what the Swagger decorators do not describe for the payment
 * aggregators, taken from the contract fragment docs/contracts/paiement-agregateurs.openapi.json (the fragment is the source of
 * truth for these views; nothing is written twice by hand).
 *
 * Rules, deterministic and idempotent:
 * - EVERY operation of the fragment is merged (revue vague 2 m-1: the 12 first ones left tests, versions and secrets bare); each one must
 *   exist in the generated document (a fragment operation the code does not expose, or a renamed route, is an error);
 * - a response code the code does not declare is added from the fragment; a declared response without content gets the fragment's
 *   content and headers; a response the code already describes with content is kept (the code is authoritative);
 * - `x-roles` of the fragment is copied; the summary is copied only for the operations of SUMMARY_FROM_FRAGMENT;
 * - every schema reached from what was copied is added when absent; a schema the code already generates is never replaced;
 * - a relative file `$ref` of the fragment (`schemas/agregateur-descripteur.schema.json`) is inlined as a component named after the file
 *   (`AgregateurDescripteur`, its own `#/$defs/...` rewritten under it) when the caller provides the file; any other `$ref` outside
 *   `#/components/schemas/` in what is copied is an error.
 */
export type OpenApiDoc = {
  paths: Record<string, Record<string, unknown>>;
  components: { schemas: Record<string, unknown> } & Record<string, unknown>;
} & Record<string, unknown>;

type Operation = { responses?: Record<string, Response>; summary?: string; 'x-roles'?: string[] } & Record<string, unknown>;
type Response = { description?: string; content?: unknown; headers?: unknown } & Record<string, unknown>;

const METHODS = ['get', 'put', 'post', 'patch', 'delete'] as const;

/** Operations whose summary comes from the fragment (the others keep the summary of their decorators). */
export const SUMMARY_FROM_FRAGMENT: ReadonlySet<string> = new Set(['post /v1/admin/payments/{id}/refund']);

/** Every operation the fragment describes, in its order. */
export function fragmentOperations(fragment: OpenApiDoc): Array<{ method: string; path: string }> {
  return Object.entries(fragment.paths).flatMap(([path, item]) => METHODS.filter((m) => item[m]).map((method) => ({ method, path })));
}

/**
 * The fragment reduced to the operations named in `keep` (`post /v1/auth/login`), for a contract delivered in phases (D-13: the console
 * phase implements 4 of the 10 operations of auth-mot-de-passe.openapi.json). A name the fragment does not describe is an error (a
 * typo must not silently drop an operation); the operations left out are merged by the phase that implements them, by extending `keep`.
 */
export function pickOperations(fragment: OpenApiDoc, keep: ReadonlySet<string>): OpenApiDoc {
  const known = new Set(fragmentOperations(fragment).map((o) => `${o.method} ${o.path}`));
  for (const k of keep) if (!known.has(k)) throw new Error(`openapi-fragments: operation ${k} absente du fragment`);
  const paths: OpenApiDoc['paths'] = {};
  for (const [path, item] of Object.entries(fragment.paths)) {
    const kept = Object.fromEntries(Object.entries(item).filter(([m]) => keep.has(`${m} ${path}`)));
    if (Object.keys(kept).length) paths[path] = kept;
  }
  return { ...fragment, paths };
}

const SCHEMA_PREFIX = '#/components/schemas/';

/** `schemas/agregateur-descripteur.schema.json` -> `AgregateurDescripteur`. */
export function componentNameOf(file: string): string {
  const base = file.split('/').pop()!.replace(/\.schema\.json$|\.json$/, '');
  return base.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');
}

function walkRefs(node: unknown, f: (ref: string) => string): unknown {
  if (Array.isArray(node)) return node.map((n) => walkRefs(n, f));
  if (!node || typeof node !== 'object') return node;
  return Object.fromEntries(Object.entries(node as Record<string, unknown>).map(([k, v]) => [k, k === '$ref' && typeof v === 'string' ? f(v) : walkRefs(v, f)]));
}

/** Distinct files named by the relative `$ref`s of the fragment (to be read beside it). */
export function fileRefsOf(fragment: OpenApiDoc): string[] {
  const out = new Set<string>();
  walkRefs(fragment, (r) => (r.startsWith('#') ? r : (out.add(r.split('#')[0]), r)));
  return [...out].sort();
}

/** The fragment with every provided file `$ref` turned into a component of its own (files not provided are left as they are). */
function inlineFiles(fragment: OpenApiDoc, files: Readonly<Record<string, unknown>>): OpenApiDoc {
  const added: Record<string, unknown> = {};
  const rewritten = walkRefs(fragment, (r) => {
    if (r.startsWith('#')) return r;
    const [file, pointer = ''] = r.split('#');
    if (!(file in files)) return r;
    const name = componentNameOf(file);
    if (!(name in added)) {
      if (name in fragment.components.schemas) throw new Error(`openapi-fragments: ${name} existe deja dans le fragment`);
      const { $schema: _s, $id: _i, ...body } = files[file] as Record<string, unknown>;
      added[name] = walkRefs(body, (inner) => (inner.startsWith('#/') ? `${SCHEMA_PREFIX}${name}${inner.slice(1)}` : inner));
    }
    return `${SCHEMA_PREFIX}${name}${pointer}`;
  }) as OpenApiDoc;
  return { ...rewritten, components: { ...rewritten.components, schemas: { ...(rewritten.components.schemas as Record<string, unknown>), ...added } } };
}

function refsOf(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) {
    for (const n of node) refsOf(n, out);
    return;
  }
  if (!node || typeof node !== 'object') return;
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === '$ref') {
      if (typeof v !== 'string' || !v.startsWith(SCHEMA_PREFIX)) throw new Error(`openapi-fragments: $ref non fusionnable ${String(v)}`);
      out.add(v.slice(SCHEMA_PREFIX.length).split('/')[0]);
    } else refsOf(v, out);
  }
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Returns a new document; `doc` and `fragment` are not modified. `files`: the schema files the fragment refers to, by their relative path. */
export function mergeFragment(doc: OpenApiDoc, given: OpenApiDoc, files: Readonly<Record<string, unknown>> = {}): OpenApiDoc {
  const fragment = inlineFiles(given, files);
  const out = clone(doc);
  const copied = new Set<string>();
  for (const { method, path } of fragmentOperations(fragment)) {
    const summary = SUMMARY_FROM_FRAGMENT.has(`${method} ${path}`);
    const src = fragment.paths[path][method] as Operation;
    const dst = out.paths[path]?.[method] as Operation | undefined;
    if (!dst) throw new Error(`openapi-fragments: ${method.toUpperCase()} ${path} absent du document genere`);
    if (src['x-roles']) dst['x-roles'] = [...src['x-roles']];
    if (summary && src.summary) dst.summary = src.summary;
    dst.responses = dst.responses ?? {};
    for (const [code, r] of Object.entries(src.responses ?? {})) {
      const mine = dst.responses[code];
      if (!mine) {
        dst.responses[code] = clone(r);
        refsOf(r, copied);
      } else if (!mine.content && r.content) {
        mine.content = clone(r.content);
        if (r.headers) mine.headers = clone(r.headers);
        if (!mine.description && r.description) mine.description = r.description;
        refsOf(r, copied);
      }
    }
  }
  // Schemas reached from what was copied, transitively; the generated ones stay as they are.
  const queue = [...copied];
  const seen = new Set<string>();
  while (queue.length) {
    const name = queue.shift()!;
    if (seen.has(name)) continue;
    seen.add(name);
    if (out.components.schemas[name]) continue;
    const s = fragment.components.schemas[name];
    if (!s) throw new Error(`openapi-fragments: schema ${name} absent du fragment`);
    out.components.schemas[name] = clone(s);
    const next = new Set<string>();
    refsOf(s, next);
    queue.push(...next);
  }
  return out;
}
