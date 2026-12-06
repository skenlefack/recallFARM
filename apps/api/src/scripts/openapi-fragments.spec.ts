import { readFileSync } from 'fs';
import { resolve } from 'path';
import { componentNameOf, fileRefsOf, fragmentOperations, mergeFragment as merge, OpenApiDoc, pickOperations } from './openapi-fragments';

const CONTRACTS = resolve(__dirname, '../../../../docs/contracts');
const fragment = JSON.parse(readFileSync(resolve(CONTRACTS, 'paiement-agregateurs.openapi.json'), 'utf8')) as OpenApiDoc;
const files = Object.fromEntries(fileRefsOf(fragment).map((f) => [f, JSON.parse(readFileSync(resolve(CONTRACTS, f), 'utf8')) as unknown]));
const mergeFragment = (doc: OpenApiDoc, f: OpenApiDoc) => merge(doc, f, files);

/** A generated document with every merged operation, bare as Swagger leaves them (200 without content). */
function bare(): OpenApiDoc {
  const paths: OpenApiDoc['paths'] = {};
  for (const { method, path } of fragmentOperations(fragment)) {
    paths[path] = { ...(paths[path] ?? {}), [method]: { operationId: `gen_${method}_${path}`, responses: { 200: { description: '' } } } };
  }
  return { openapi: '3.1.0', paths, components: { schemas: { ErrorView: { type: 'object', description: 'genere' } } } };
}

describe('mergeFragment (A-02-bis, ADR-017)', () => {
  it('fills the bare responses from the fragment and adds the views they reach', () => {
    const out = mergeFragment(bare(), fragment);
    const get = out.paths['/v1/admin/payment-routing'].get as { responses: Record<string, { content?: unknown }>; 'x-roles': string[] };
    expect(JSON.stringify(get.responses['200'].content)).toContain('#/components/schemas/PaymentRoutingView');
    expect(get['x-roles']).toEqual(['platform_admin', 'ops']);
    for (const s of ['PaymentRoutingView', 'FileRouteView', 'CountryMethodsView', 'RoutingWarningView', 'RoutingJournalEntryView', 'AggregatorSummaryView', 'AggregatorJournalEntryView', 'AdminNotificationView', 'RouteCoverageErrorView']) {
      expect(out.components.schemas[s]).toBeDefined();
    }
  });

  it('m-1: EVERY operation of the fragment is merged: tests (409, 422, 429, replayed, in-progress view), versions, secrets', () => {
    expect(fragmentOperations(fragment).length).toBeGreaterThanOrEqual(34);
    const out = mergeFragment(bare(), fragment);
    const tests = out.paths['/v1/admin/payment-aggregators/{code}/tests'].post as { responses: Record<string, { content?: unknown }> };
    expect(Object.keys(tests.responses).sort()).toEqual(['200', '401', '403', '404', '409', '422', '429']);
    expect(JSON.stringify(tests.responses['409'].content)).toContain('AggregatorTestInProgressErrorView');
    expect((out.components.schemas.AggregatorTestView as { properties: Record<string, unknown> }).properties.replayed).toEqual(expect.objectContaining({ const: true }));
    expect(out.components.schemas.AggregatorTestInProgressErrorView).toBeDefined();
    for (const [method, path] of [['put', '/v1/admin/payment-aggregators/{code}/versions/{version}'], ['put', '/v1/admin/payment-aggregators/{code}/secrets/{name}'], ['post', '/v1/admin/payment-aggregators/{code}/secrets/import-env']]) {
      const op = out.paths[path][method] as { responses: Record<string, unknown>; 'x-roles'?: string[] };
      expect(Object.keys(op.responses).length).toBeGreaterThan(1);
      expect(op['x-roles']).toBeDefined();
    }
  });

  it('never replaces a schema or a response the code generates, and keeps the operationId', () => {
    const doc = bare();
    (doc.paths['/v1/admin/payments/{id}/refund'].post as { responses: Record<string, unknown> }).responses['200'] = { description: 'genere', content: { 'application/json': { schema: { type: 'object' } } } };
    const out = mergeFragment(doc, fragment);
    expect(out.components.schemas.ErrorView).toEqual({ type: 'object', description: 'genere' });
    const refund = out.paths['/v1/admin/payments/{id}/refund'].post as { operationId: string; summary: string; responses: Record<string, { description: string }> };
    expect(refund.responses['200'].description).toBe('genere');
    expect(refund.operationId).toBe('gen_post_/v1/admin/payments/{id}/refund');
    expect(Object.keys(refund.responses).sort()).toEqual(['200', '401', '403', '404', '409', '422']);
    expect(refund.summary).toContain('Q-PAY-29');
  });

  it('is idempotent and leaves its inputs untouched', () => {
    const doc = bare();
    const before = JSON.stringify(doc);
    const once = mergeFragment(doc, fragment);
    expect(JSON.stringify(doc)).toBe(before);
    expect(mergeFragment(once, fragment)).toEqual(once);
  });

  it('the descriptor file of the fragment is inlined as AgregateurDescripteur, its own $defs rewritten under it; no file $ref is left', () => {
    expect(fileRefsOf(fragment)).toEqual(['schemas/agregateur-descripteur.schema.json']);
    expect(componentNameOf('schemas/agregateur-descripteur.schema.json')).toBe('AgregateurDescripteur');
    const out = mergeFragment(bare(), fragment);
    const d = out.components.schemas.AgregateurDescripteur as Record<string, unknown>;
    expect(d.$id).toBeUndefined();
    expect(d.$schema).toBeUndefined();
    const text = JSON.stringify(out);
    expect(text).not.toContain('schemas/agregateur-descripteur.schema.json');
    expect(text).not.toMatch(/"\$ref":"#\/\$defs/);
    expect(text).toContain('#/components/schemas/AgregateurDescripteur/$defs/');
    // without the file the reference cannot be merged
    expect(() => merge(bare(), fragment)).toThrow(/non fusionnable/);
  });

  it('fails loudly on a route missing from the generated document or a file $ref', () => {
    const doc = bare();
    delete doc.paths['/v1/admin/notifications'];
    expect(() => mergeFragment(doc, fragment)).toThrow(/absent du document genere/);
    const bad = JSON.parse(JSON.stringify(fragment)) as OpenApiDoc;
    (bad.paths['/v1/admin/notifications'].get as { responses: Record<string, unknown> }).responses['200'] = { description: 'x', content: { 'application/json': { schema: { $ref: 'schemas/x.json' } } } };
    expect(() => mergeFragment(bare(), bad)).toThrow(/non fusionnable/);
  });
});

describe('pickOperations (D-13: a contract delivered in phases)', () => {
  const auth = JSON.parse(readFileSync(resolve(CONTRACTS, 'auth-mot-de-passe.openapi.json'), 'utf8')) as OpenApiDoc;
  const PHASE_1 = new Set(['post /v1/auth/login', 'post /v1/auth/password/forgot', 'post /v1/auth/password/reset', 'post /v1/me/password']);

  it('keeps only the named operations; the merge of the others is no longer required, and only the schemas they reach are copied', () => {
    const picked = pickOperations(auth, PHASE_1);
    expect(fragmentOperations(picked).map((o) => `${o.method} ${o.path}`).sort()).toEqual([...PHASE_1].sort());
    const doc: OpenApiDoc = { openapi: '3.1.0', paths: {}, components: { schemas: {} } };
    for (const key of PHASE_1) {
      const [method, path] = key.split(' ');
      doc.paths[path] = { [method]: { responses: { 200: { description: '' } } } };
    }
    const out = merge(doc, picked);
    expect(out.components.schemas.AuthRateLimitedErrorView).toBeDefined();
    expect(out.components.schemas.PasswordPolicyErrorView).toBeDefined();
    expect(out.components.schemas.EmailVerifiedView).toBeUndefined(); // reached only by email/verify (phase 2)
    // the whole fragment still refuses an operation the code does not expose
    expect(() => merge(doc, auth)).toThrow(/absent du document genere/);
  });

  it('refuses a name the fragment does not describe (a typo must not drop an operation silently)', () => {
    expect(() => pickOperations(auth, new Set(['post /v1/auth/logn']))).toThrow(/absente du fragment/);
  });
});
