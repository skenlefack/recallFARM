/**
 * A-02-bis (ADR-017): merges into the generated OpenAPI document what the Swagger decorators do not describe for the payment
 * aggregators, taken from the contract fragment docs/contracts/paiement-agregateurs.openapi.json (the fragment is the source of
 * truth for these views; nothing is written twice by hand).
 *
 * Rules, deterministic and idempotent:
 * - only the operations of MERGED_OPERATIONS are touched; an operation absent from the generated document is an error (route renamed);
 * - a response code the code does not declare is added from the fragment; a declared response without content gets the fragment's
 *   content and headers; a response the code already describes with content is kept (the code is authoritative);
 * - `x-roles` of the fragment is copied; the summary is copied only when the operation is listed with `summary: true`;
 * - every schema reached from what was copied is added when absent; a schema the code already generates is never replaced;
 * - a `$ref` outside `#/components/schemas/` in what is copied is an error (the fragment's relative file refs do not resolve here).
 */
export type OpenApiDoc = {
  paths: Record<string, Record<string, unknown>>;
  components: { schemas: Record<string, unknown> } & Record<string, unknown>;
} & Record<string, unknown>;

type Operation = { responses?: Record<string, Response>; summary?: string; 'x-roles'?: string[] } & Record<string, unknown>;
type Response = { description?: string; content?: unknown; headers?: unknown } & Record<string, unknown>;

/** method + path -> copy the fragment summary too. */
export const MERGED_OPERATIONS: ReadonlyArray<{ method: string; path: string; summary?: boolean }> = [
  { method: 'get', path: '/v1/admin/payment-routing' },
  { method: 'put', path: '/v1/admin/payment-routing' },
  { method: 'post', path: '/v1/admin/payment-routing/halt' },
  { method: 'post', path: '/v1/admin/payment-routing/resume' },
  { method: 'get', path: '/v1/admin/payment-routing/journal' },
  { method: 'get', path: '/v1/admin/payment-aggregators' },
  { method: 'post', path: '/v1/admin/payment-aggregators' },
  { method: 'get', path: '/v1/admin/payment-aggregators/{code}' },
  { method: 'get', path: '/v1/admin/payment-aggregators/{code}/journal' },
  { method: 'get', path: '/v1/admin/notifications' },
  { method: 'post', path: '/v1/admin/notifications/read' },
  { method: 'post', path: '/v1/admin/payments/{id}/refund', summary: true },
];

const SCHEMA_PREFIX = '#/components/schemas/';

function refsOf(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) {
    for (const n of node) refsOf(n, out);
    return;
  }
  if (!node || typeof node !== 'object') return;
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === '$ref') {
      if (typeof v !== 'string' || !v.startsWith(SCHEMA_PREFIX)) throw new Error(`openapi-fragments: $ref non fusionnable ${String(v)}`);
      out.add(v.slice(SCHEMA_PREFIX.length));
    } else refsOf(v, out);
  }
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Returns a new document; `doc` and `fragment` are not modified. */
export function mergeFragment(doc: OpenApiDoc, fragment: OpenApiDoc): OpenApiDoc {
  const out = clone(doc);
  const copied = new Set<string>();
  for (const { method, path, summary } of MERGED_OPERATIONS) {
    const src = fragment.paths[path]?.[method] as Operation | undefined;
    const dst = out.paths[path]?.[method] as Operation | undefined;
    if (!src) throw new Error(`openapi-fragments: ${method.toUpperCase()} ${path} absent du fragment`);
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
