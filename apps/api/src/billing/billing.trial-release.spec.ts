/**
 * R-01 minor 1: a half-open trial lock goes back ONCE whatever ends the checkout before the call (daily cap, suspension, a failed reread of
 * the state), and the reread of the state is inside the try so that its failure also gives the trial back.
 */
import { DataSource } from 'typeorm';
import * as configModule from '../config';
import { AuthUser } from '../common/auth';
import { BillingService, CheckoutInput } from './billing.service';
import { PaymentRegistry } from './aggregators/aggregator.registry';
import { PaymentRoutingService } from './aggregators/payment-routing.service';

type Refusal = { created: boolean; refused: { code: 'limit' | 'suspended'; remaining?: number } };

function setup(transaction: () => Promise<Refusal>, refreshState: () => Promise<void> = async () => undefined) {
  jest.spyOn(configModule, 'config').mockReturnValue({ paymentProvider: 'connector', openapiExport: false } as never);
  const decision = { connector: 'nokash', version: 1, breaker: 'demi_ouvert', trial: 'tok-1', limits: {}, budgetMs: 1000, loaded: { methodVariant: () => ({ redirect: false, payer_fields: [] }) } };
  const routing = {
    decide: jest.fn(async () => decision),
    refreshState: jest.fn(refreshState),
    release: jest.fn(async () => undefined),
    dailyLimitError: jest.fn(() => new Error('limit')),
    suspendedError: jest.fn(() => new Error('suspended')),
  };
  const ds = { getRepository: () => ({ findOne: async () => null }), transaction: jest.fn(transaction) };
  const svc = new BillingService(ds as unknown as DataSource, {} as never, { invalidate: jest.fn() } as never, {} as never, { name: 'x', initiate: jest.fn() }, routing as unknown as PaymentRoutingService, {} as PaymentRegistry);
  const priv = svc as unknown as { accountCountry: () => Promise<string>; plans: () => Promise<unknown> };
  priv.accountCountry = async () => 'CM';
  priv.plans = async () => ({ plans: [{ code: 'pro', purchasable: true, label: 'Pro', prices: { monthly: { amount_minor: 2500, currency: 'XAF' }, yearly: { amount_minor: 25000, currency: 'XAF' } } }], payment_methods: [{ code: 'mtn_momo' }] });
  return { svc, routing };
}

const user = { id: 'f3f1c1a0-0000-4000-8000-000000000001', platform_roles: [] } as unknown as AuthUser;
const input: CheckoutInput = { account_type: 'user', account_id: user.id, plan: 'pro', period: 'monthly', method: 'mtn_momo', phone: '+237690000001' };

describe('checkout: the half-open trial goes back once', () => {
  afterEach(() => jest.restoreAllMocks());

  it('daily cap refusal: ONE release (not one in the branch and one in the finally)', async () => {
    const t = setup(async () => ({ created: true, refused: { code: 'limit', remaining: 0 } }));
    await expect(t.svc.checkout(user, input)).rejects.toThrow('limit');
    expect(t.routing.release).toHaveBeenCalledTimes(1);
  });

  it('suspension after the insertion: ONE release', async () => {
    const t = setup(async () => ({ created: true, refused: { code: 'suspended' } }));
    await expect(t.svc.checkout(user, input)).rejects.toThrow('suspended');
    expect(t.routing.release).toHaveBeenCalledTimes(1);
  });

  it('the reread of the state fails: the trial still goes back (refreshState is inside the try), once', async () => {
    const t = setup(
      async () => {
        throw new Error('non atteint');
      },
      async () => {
        throw new Error('lecture impossible');
      },
    );
    await expect(t.svc.checkout(user, input)).rejects.toThrow('lecture impossible');
    expect(t.routing.release).toHaveBeenCalledTimes(1);
  });
});
