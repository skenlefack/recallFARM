import { readFileSync } from 'fs';
import { resolve } from 'path';
import { MERGED_OPERATIONS, mergeFragment, OpenApiDoc } from './openapi-fragments';

const fragment = JSON.parse(readFileSync(resolve(__dirname, '../../../../docs/contracts/paiement-agregateurs.openapi.json'), 'utf8')) as OpenApiDoc;

/** A generated document with every merged operation, bare as Swagger leaves them (200 without content). */
function bare(): OpenApiDoc {
  const paths: OpenApiDoc['paths'] = {};
  for (const { method, path } of MERGED_OPERATIONS) {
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

  it('fails loudly on a route missing from the generated document or a file $ref', () => {
    const doc = bare();
    delete doc.paths['/v1/admin/notifications'];
    expect(() => mergeFragment(doc, fragment)).toThrow(/absent du document genere/);
    const bad = JSON.parse(JSON.stringify(fragment)) as OpenApiDoc;
    (bad.paths['/v1/admin/notifications'].get as { responses: Record<string, unknown> }).responses['200'] = { description: 'x', content: { 'application/json': { schema: { $ref: 'schemas/x.json' } } } };
    expect(() => mergeFragment(bare(), bad)).toThrow(/non fusionnable/);
  });
});
