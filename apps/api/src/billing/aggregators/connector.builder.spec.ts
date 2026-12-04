/**
 * ADR-017 D2, D3 (B-02): the descriptor of a stored version becomes a connector. References resolved once through the restricted resolver
 * (R9 at run time), `{{variables}}` kept for the call, URL references percent-encoded, a resolved value that looks like a reference refused,
 * and the connector's fetch is the egress guard (https and listed hosts only).
 */
import { DefaultConnectorBuilder, DescriptorResolveError, resolveDescriptorRefs } from './connector.builder';
import { RestrictedResolver } from '../../connectors/ref-resolver';

const resolver = (secrets: Record<string, string>, secretPaths: string[], params: Record<string, string> = {}) =>
  new RestrictedResolver({ secretPaths, templateEnv: [], secrets: (n) => secrets[n], params });

describe('resolveDescriptorRefs', () => {
  it('resolves secrets at their paths and params anywhere, keeps {{variables}}, and walks arrays', () => {
    const r = resolver({ key: 'KEY-0123456789abcdef' }, ['payment.initiate.headers.x-key', 'payment.initiate.body.list.*'], { country: 'CM' });
    const out = resolveDescriptorRefs(
      { payment: { initiate: { headers: { 'x-key': '${secret:key}' }, body: { amount: '{{amount_minor}}', c: '${param:country}', list: ['${secret:key}'] } } } },
      r,
    ) as { payment: { initiate: { headers: Record<string, string>; body: unknown } } };
    expect(out.payment.initiate.headers['x-key']).toBe('KEY-0123456789abcdef');
    expect(out.payment.initiate.body).toEqual({ amount: '{{amount_minor}}', c: 'CM', list: ['KEY-0123456789abcdef'] });
  });

  it('refuses a secret outside secret_paths (R9), an invalid reference form, and a key with a dot', () => {
    const r = resolver({ key: 'KEY-0123456789abcdef' }, ['payment.initiate.headers.x-key']);
    expect(() => resolveDescriptorRefs({ payment: { status: { url: '/s?k=${secret:key}' } } }, r)).toThrow(/interdite/);
    expect(() => resolveDescriptorRefs({ a: '${secret:key' }, r)).toThrow(DescriptorResolveError);
    expect(() => resolveDescriptorRefs({ a: '${weird}' }, r)).toThrow(/reference invalide/);
    expect(() => resolveDescriptorRefs({ 'a.b': 'x' }, r)).toThrow(/point/);
  });

  it('percent-encodes a reference inside a url value only', () => {
    const r = resolver({ key: 'a&b=c d/é' }, ['payment.status.url', 'payment.status.headers.x']);
    const out = resolveDescriptorRefs({ payment: { status: { url: '/s?k=${secret:key}', headers: { x: '${secret:key}' } } } }, r) as { payment: { status: { url: string; headers: { x: string } } } };
    expect(out.payment.status.url).toBe(`/s?k=${encodeURIComponent('a&b=c d/é')}`);
    expect(out.payment.status.headers.x).toBe('a&b=c d/é');
  });

  it('refuses a resolved value that would be read again as a reference or a template variable', () => {
    const r = resolver({ a: 'x${env:HOME}y', b: 'x{{amount}}y' }, ['h.*']);
    expect(() => resolveDescriptorRefs({ h: { a: '${secret:a}' } }, r)).toThrow(/inutilisable/);
    expect(() => resolveDescriptorRefs({ h: { b: '${secret:b}' } }, r)).toThrow(/inutilisable/);
  });

  it('a missing secret is an error that names the path and the secret, never a value; scalars pass through', () => {
    const r = resolver({}, ['h.*']);
    expect(() => resolveDescriptorRefs({ h: { a: '${secret:a}' } }, r)).toThrow(/h\.a/);
    expect(resolveDescriptorRefs({ n: 3, b: true, z: null }, r)).toEqual({ n: 3, b: true, z: null });
  });
});

describe('DefaultConnectorBuilder', () => {
  const descriptor = {
    base_url: 'https://agg.example/api',
    inbound_auth: { type: 'header', name: 'x-in', value: '${secret:k}' },
    payment: { methods: { mtn_momo: {} }, initiate: { url: '/pay', headers: { 'x-key': '${secret:k}' }, result: { ref: 'id' } }, webhook: { status: 's', status_map: { OK: 'confirme' } } },
  };
  const template = { code: 't', version: '1', label: 'T', descriptor: {}, paramNames: [], fields: [], secret_paths: ['payment.initiate.headers.x-key', 'inbound_auth.value'] };

  it('builds a connector named by the aggregator code, with the resolved spec and the list of resolved values (for masking)', () => {
    const b = new DefaultConnectorBuilder().build({ code: 'demo', version: 2, mode: 'integration', descriptor, params: {}, secrets: { k: 'SECRET-0123456789abcdef' }, template });
    expect(b.client.name).toBe('demo');
    expect(b.spec.payment?.initiate.headers).toEqual({ 'x-key': 'SECRET-0123456789abcdef' });
    expect(b.spec.inbound_auth).toEqual({ type: 'header', name: 'x-in', value: 'SECRET-0123456789abcdef' });
    expect(b.resolved).toEqual(['SECRET-0123456789abcdef', 'SECRET-0123456789abcdef']);
  });

  it('refuses ${env:} at run time (a version in force never reads the environment, Q-PAY-19) and a reference outside the template paths', () => {
    process.env.NOKASH_TEST_VAR = 'value-0123456789abcdef';
    try {
      const withEnv = { ...descriptor, payment: { ...descriptor.payment, initiate: { ...descriptor.payment.initiate, headers: { 'x-key': '${env:NOKASH_TEST_VAR}' } } } };
      expect(() => new DefaultConnectorBuilder().build({ code: 'demo', version: 1, mode: null, descriptor: withEnv, params: {}, secrets: {}, template })).toThrow();
      expect(() => new DefaultConnectorBuilder().build({ code: 'demo', version: 1, mode: null, descriptor, params: {}, secrets: { k: 'S-0123456789abcdef' }, template: null })).toThrow(/interdite/);
    } finally {
      delete process.env.NOKASH_TEST_VAR;
    }
  });

  it('the connector can only reach the listed https hosts: an unlisted host is refused before any network access', async () => {
    process.env.PAYMENT_ALLOWED_HOSTS = 'agg.example';
    const b = new DefaultConnectorBuilder().build({ code: 'demo', version: 1, mode: null, descriptor: { ...descriptor, base_url: 'https://elsewhere.example/api' }, params: {}, secrets: { k: 'S-0123456789abcdef' }, template });
    try {
      await expect(b.client.call(b.spec.payment!.initiate, { reference: 'r' })).rejects.toMatchObject({ code: 'EGRESS_HOST' });
    } finally {
      delete process.env.PAYMENT_ALLOWED_HOSTS;
    }
  });
});
