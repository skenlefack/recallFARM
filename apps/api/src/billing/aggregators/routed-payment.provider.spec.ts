/**
 * ADR-017 D4, D5 (B-02, B-04): the provider of the connector mode. Every operation goes to the connector AND the version recorded on the
 * payment (a switch of route never moves a payment), the initiation gets the context and the delay budget, and the connectors that take part
 * in the reconciliation are the routed file ones plus every aggregator of the database.
 */
import { ConnectorHttp } from '../../connectors/connector-http';
import { ConnectorSpec } from '../../connectors/connector.types';
import { Payment } from '../../database/entities';
import { PaymentProviderError } from '../payment.providers';
import { LoadedConnector, RegistrySnapshot } from './aggregator.registry';
import { RoutedPaymentProvider } from './routed-payment.provider';

const spec = (over: object = {}): ConnectorSpec =>
  ({
    base_url: 'https://agg.example/api',
    inbound_auth: { type: 'none' },
    payment: {
      initiate: { url: '/pay', timeout_ms: 20_000, body: { r: '{{reference}}' }, result: { ref: 'id' } },
      webhook: { status: 's', status_map: { OK: 'confirme' } },
      status: { method: 'GET', url: '/status/{{reference}}', result: { status: 'state', status_map: { OK: 'confirme' } } },
      refund: { url: '/refund', body: { k: '{{refund_id}}' }, result: { status: 'state', status_map: { DONE: 'rembourse' } } },
      refund_status: { method: 'GET', url: '/refund/{{refund_id}}', result: { status: 'state', status_map: { DONE: 'rembourse' } } },
      list: { method: 'GET', url: '/list', result: { items: 'items', status: 'status', status_map: { OK: 'confirme' } } },
      ...over,
    },
  }) as unknown as ConnectorSpec;

function loaded(code: string, version: number | null, fetchFn: jest.Mock, s: ConnectorSpec = spec(), source: 'admin' | 'fichier' = 'admin'): LoadedConnector {
  return { code, version, source, mode: null, client: new ConnectorHttp(code, s, fetchFn as never), spec: s, methods: ['mtn_momo'], limits: () => ({}), minIntervalS: 0, keepFields: [], resolved: [], redirectHosts: [], methodVariant: () => ({ redirect: false, payer_fields: [] }) };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const payment = (over: Partial<Payment> = {}) =>
  Object.assign(new Payment(), { id: '0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f', amount_minor: 2500, currency: 'XAF', method: 'mtn_momo', phone: '+237690000001', provider_ref: 'TX-1', connector: 'agg', connector_version: 2, plan: 'pro', period: 'mensuel', raw: {}, ...over });

function setup(connectors: Record<string, LoadedConnector> = {}, snap?: Partial<RegistrySnapshot>) {
  const registry = {
    connectorFor: jest.fn(async (code: string, version: number | null) => connectors[`${code}@${version}`] ?? connectors[code] ?? null),
    peek: jest.fn((code: string, version: number | null) => connectors[`${code}@${version}`] ?? connectors[code] ?? null),
    last: jest.fn(() => (snap ? ({ fileRouting: {}, routes: [], current: new Map(), ...snap } as RegistrySnapshot) : null)),
  };
  return { registry, provider: new RoutedPaymentProvider(registry as never) };
}

describe('RoutedPaymentProvider: the payment stays with its connector and version', () => {
  it('initiates through the recorded connector with the delay budget; the context goes along', async () => {
    const f = jest.fn(async () => json({ id: 'R-1' }));
    const t = setup({ 'agg@2': loaded('agg', 2, f) });
    const spy = jest.spyOn(ConnectorHttp.prototype, 'call');
    const out = await t.provider.initiate(payment(), { country: 'CM', budgetMs: 8_000, payer: { payer_name: 'Helene' } });
    expect(out).toMatchObject({ provider_ref: 'R-1', connector: 'agg' });
    expect(t.registry.connectorFor).toHaveBeenCalledWith('agg', 2);
    expect(spy.mock.calls[0][0]).toMatchObject({ timeout_ms: 8_000 }); // min(20 000, 8 000)
    spy.mockRestore();
    // A budget longer than the descriptor's timeout does not lengthen it; without a budget the descriptor's own timeout stays.
    const spy2 = jest.spyOn(ConnectorHttp.prototype, 'call');
    await t.provider.initiate(payment(), { budgetMs: 25_000 });
    expect(spy2.mock.calls[0][0]).toMatchObject({ timeout_ms: 20_000 });
    await t.provider.initiate(payment());
    expect(spy2.mock.calls[1][0]).toMatchObject({ timeout_ms: 20_000 });
    spy2.mockRestore();
  });

  it('a payment whose connector is gone or has no payment spec: not_configured, definitive (nothing was sent)', async () => {
    const t = setup({ 'nopay@1': loaded('nopay', 1, jest.fn(), { base_url: 'https://x.example' } as ConnectorSpec) });
    for (const p of [payment({ connector: null }), payment({ connector: 'ghost' }), payment({ connector: 'nopay', connector_version: 1 })]) {
      await expect(t.provider.initiate(p)).rejects.toMatchObject({ code: 'not_configured', definitive: true });
      await expect(t.provider.status(p)).rejects.toBeInstanceOf(PaymentProviderError);
    }
  });

  it('status, refund and refund status are executed by the version of the payment, never by another one', async () => {
    const oldFetch = jest.fn(async (url: unknown) => (String(url).includes('/refund/') ? json({ state: 'DONE' }) : String(url).includes('/refund') ? json({ state: 'DONE' }) : json({ state: 'OK' })));
    const newFetch = jest.fn(async () => json({ state: 'NOPE' }));
    const t = setup({ 'agg@1': loaded('agg', 1, oldFetch), 'agg@2': loaded('agg', 2, newFetch), agg: loaded('agg', 2, newFetch) });
    expect(await t.provider.status(payment({ connector_version: 1 }))).toMatchObject({ status: 'confirme' });
    expect(await t.provider.refund(payment({ connector_version: 1 }), 'rid', 'why')).toMatchObject({ status: 'rembourse' });
    expect(await t.provider.refundStatus(payment({ connector_version: 1 }), 'rid', 'ref')).toMatchObject({ status: 'rembourse' });
    expect(oldFetch).toHaveBeenCalledTimes(3);
    expect(newFetch).not.toHaveBeenCalled();
  });

  it('refundStatusAvailable is synchronous and reads what the registry holds', () => {
    const t = setup({ 'agg@2': loaded('agg', 2, jest.fn()), 'other@1': loaded('other', 1, jest.fn(), spec({ refund_status: undefined })) });
    expect(t.provider.refundStatusAvailable(payment())).toBe(true);
    expect(t.provider.refundStatusAvailable(payment({ connector: 'other', connector_version: 1 }))).toBe(false);
    expect(t.provider.refundStatusAvailable(payment({ connector: null }))).toBe(false);
    expect(t.provider.refundStatusAvailable(payment({ connector: 'ghost' }))).toBe(false);
  });

  it('the list of a connector goes through that connector; none without a list or a connector', async () => {
    const f = jest.fn(async () => json({ items: [{ status: 'OK' }] }));
    const t = setup({ agg: loaded('agg', 2, f), nolist: loaded('nolist', 1, jest.fn(), spec({ list: undefined })) });
    expect(await t.provider.list('agg', '2026-12-04', 'a', 'b')).toEqual([expect.objectContaining({ status: 'confirme' })]);
    expect(await t.provider.list('nolist', '2026-12-04', 'a', 'b')).toBeNull();
    expect(await t.provider.list('ghost', '2026-12-04', 'a', 'b')).toBeNull();
  });
});

describe('RoutedPaymentProvider: what is involved in payments', () => {
  it('before any read nothing is listed; then the methods of the file and of the table, and the connectors that take part in the reconciliation', () => {
    expect(setup().provider.methods()).toEqual([]);
    expect(setup().provider.connectors()).toEqual([]);
    const filecon = loaded('filecon', null, jest.fn(), spec(), 'fichier');
    const unrouted = loaded('unrouted', null, jest.fn(), spec(), 'fichier');
    const admin = loaded('agg', 2, jest.fn());
    const nopay = loaded('nopay', 1, jest.fn(), { base_url: 'https://x.example' } as ConnectorSpec);
    const t = setup({}, {
      fileRouting: { orange_money: 'filecon' },
      routes: [{ method: 'mtn_momo', aggregator: 'agg', country: null, priority: 1, weight: 100, enabled: true }],
      current: new Map([['filecon', filecon], ['unrouted', unrouted], ['agg', admin], ['nopay', nopay]]),
    });
    expect(t.provider.methods().sort()).toEqual(['mtn_momo', 'orange_money']);
    expect(t.provider.connectors().sort()).toEqual(['agg', 'filecon']);
  });
});
