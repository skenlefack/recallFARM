/**
 * ADR-017 D5 (M4): the priming step in front of the integrations' provider. Before every operation the EXACT version of the payment is
 * loaded (a retired one on demand), the call is a pass-through of the same arguments, and nothing else.
 */
import { Payment } from '../../database/entities';
import { ConnectorPaymentProvider } from '../payment.providers';
import { paymentAlertSink, PrimedPaymentProvider } from './aggregator.payment-provider';
import { PaymentRegistry } from './aggregator.registry';

const payment = (over: Partial<Payment> = {}) => Object.assign(new Payment(), { id: 'p1', connector: 'nokash', connector_version: 2, method: 'mtn_momo', ...over });

function setup() {
  const order: string[] = [];
  const registry = {
    connectorFor: jest.fn(async (c: string, v: number | null) => {
      order.push(`prime:${c}@${v}`);
    }),
    current: jest.fn(async () => {
      order.push('current');
    }),
  };
  const inner = {
    initiate: jest.fn(async () => {
      order.push('initiate');
      return { provider_ref: 'R', ussd_push: true };
    }),
    status: jest.fn(async () => {
      order.push('status');
      return null;
    }),
    refund: jest.fn(async () => {
      order.push('refund');
      return { status: 'rembourse' as const };
    }),
    refundStatus: jest.fn(async () => {
      order.push('refundStatus');
      return null;
    }),
    refundStatusAvailable: jest.fn(() => true),
    list: jest.fn(async () => {
      order.push('list');
      return null;
    }),
    methods: jest.fn(() => ['mtn_momo']),
    routeOf: jest.fn(() => 'file'),
    connectors: jest.fn(() => ['nokash']),
  };
  return { order, registry, inner, provider: new PrimedPaymentProvider(registry as unknown as PaymentRegistry, inner as unknown as ConnectorPaymentProvider) };
}

describe('PrimedPaymentProvider', () => {
  it('initiate: primes the RECORDED connector and version (the argument wins over the payment), then passes the same arguments', async () => {
    const t = setup();
    const p = payment();
    const extra = { payer_name: 'Helene', budget_ms: 8000 };
    await t.provider.initiate(p, { connector: 'agg', version: 5 }, extra);
    expect(t.order).toEqual(['prime:agg@5', 'initiate']);
    expect(t.inner.initiate).toHaveBeenCalledWith(p, { connector: 'agg', version: 5 }, extra);
    t.order.length = 0;
    await t.provider.initiate(p);
    expect(t.order).toEqual(['prime:nokash@2', 'initiate']);
    t.order.length = 0;
    await t.provider.initiate(payment({ connector: null }));
    expect(t.order).toEqual(['current', 'initiate']); // a legacy row with no connector: the registry is read, nothing is primed
  });

  it.each([
    ['status', (p: PrimedPaymentProvider, pay: Payment) => p.status(pay)],
    ['refund', (p: PrimedPaymentProvider, pay: Payment) => p.refund(pay, 'rid', 'why')],
    ['refundStatus', (p: PrimedPaymentProvider, pay: Payment) => p.refundStatus(pay, 'rid', 'ref')],
  ])('%s: primes the exact version of the payment BEFORE the call, never another one', async (name, call) => {
    const t = setup();
    await call(t.provider, payment({ connector_version: 1 }));
    expect(t.order).toEqual(['prime:nokash@1', name]);
    t.order.length = 0;
    await call(t.provider, payment({ connector_version: null }));
    expect(t.order).toEqual(['prime:nokash@null', name]);
  });

  it('list primes the connector (current version); the synchronous and descriptive methods are plain pass-throughs', async () => {
    const t = setup();
    await t.provider.list('nokash', '2026-12-04', 'a', 'b');
    expect(t.order).toEqual(['prime:nokash@null', 'list']);
    expect(t.provider.methods()).toEqual(['mtn_momo']);
    expect(t.provider.routeOf('mtn_momo')).toBe('file');
    expect(t.provider.connectors()).toEqual(['nokash']);
    expect(t.provider.refundStatusAvailable(payment())).toBe(true);
    expect(t.registry.connectorFor).toHaveBeenCalledTimes(1); // the synchronous ones prime nothing
  });

  it('an error of the inner provider reaches the caller unchanged', async () => {
    const t = setup();
    const boom = new Error('refused');
    t.inner.status.mockRejectedValueOnce(boom);
    await expect(t.provider.status(payment())).rejects.toBe(boom);
  });
});

describe('R-01 minor 7: the sink of the provider alerts counts the R7 refusal per connector', () => {
  it('PAY-REDIRECT-HOST increments rf_payment_redirect_refused_total{connector}; any other code, and no metrics, change nothing', () => {
    const inc = jest.fn();
    const sink = paymentAlertSink({ paymentRedirectRefused: { inc } });
    sink('PAY-REDIRECT-HOST', 'nokash');
    sink('AUTRE', 'nokash');
    expect(inc).toHaveBeenCalledTimes(1);
    expect(inc).toHaveBeenCalledWith({ connector: 'nokash' });
    expect(() => paymentAlertSink()('PAY-REDIRECT-HOST', 'nokash')).not.toThrow();
  });
});
