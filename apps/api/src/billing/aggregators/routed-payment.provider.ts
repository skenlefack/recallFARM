import { ConnectorRegistry } from '../../connectors/connector-registry';
import { ConnectorSpec } from '../../connectors/connector.types';
import { Payment } from '../../database/entities';
import {
  ConnectorPaymentProvider, PaymentInitResult, PaymentProvider, PaymentProviderError, ProviderPaymentStatus, ProviderTransaction, RefundResult,
} from '../payment.providers';
import { LoadedConnector, PaymentRegistry } from './aggregator.registry';

/**
 * What the checkout knows about the payer and the attempt, handed to the initiation in memory only. Payer data is never stored: it is
 * written nowhere (not in `payments.raw`, not in logs) and goes out with the request of the aggregator and nowhere else (ADR-017 D8 X7/X8).
 */
export interface InitiateContext {
  country?: string;
  payer?: { payer_name?: string; payer_email?: string };
  /** Delay of the single attempt in ms: min(timeout_ms of the descriptor, initiate_budget_s). */
  budgetMs?: number;
}

export type PaymentProviderWithContext = PaymentProvider & { initiate(payment: Payment, ctx?: InitiateContext): Promise<PaymentInitResult> };

/** A registry of ONE connector, in the shape `ConnectorPaymentProvider` reads: every operation of that provider then goes to this connector and no other. */
function singleView(c: LoadedConnector, spec: ConnectorSpec = c.spec): ConnectorRegistry {
  const routing: Record<string, string> = {};
  for (const m of c.methods) routing[m] = c.code;
  return {
    config: { connectors: { [c.code]: spec }, routing: { payment: routing } },
    get: (name: string) => (name === c.code ? { client: c.client, spec } : null),
    paymentRoute: () => c.code,
    route: () => undefined,
    summary: () => [],
  } as unknown as ConnectorRegistry;
}

/**
 * Payment provider of the connector mode (PAYMENT_PROVIDER=connector) on top of the registry file UNION database (ADR-017 D1, D4, D5).
 *
 * A payment stays with the connector that initiated it: every operation reads `payments.connector` and `payments.connector_version` and
 * is executed by exactly that version (a switch of route, a new active version or a suspension never move it). The initiation gets the
 * connector the routing recorded (N10): no second routing at the call. The mechanics of one request (templates, signature, outcome) stay in
 * `ConnectorPaymentProvider` (task I-*): one provider object per call, built on a one-connector view.
 */
export class RoutedPaymentProvider implements PaymentProviderWithContext {
  readonly name = 'connector';

  constructor(private readonly registry: PaymentRegistry) {}

  private async providerFor(payment: Payment, override?: Partial<ConnectorSpec>): Promise<ConnectorPaymentProvider> {
    const code = payment.connector;
    const c = code ? await this.registry.connectorFor(code, payment.connector_version) : null;
    if (!c?.spec.payment) throw new PaymentProviderError('not_configured', `aucun connecteur pour le paiement ${payment.id}`, true);
    return new ConnectorPaymentProvider(singleView(c, override ? { ...c.spec, ...override } : c.spec));
  }

  /** Methods any connector routes (file routing and table): startup control of the packs. */
  methods(): string[] {
    const s = this.registry.last();
    if (!s) return [];
    return [...new Set([...Object.keys(s.fileRouting), ...s.routes.map((r) => r.method)])];
  }

  connectors(): string[] {
    const s = this.registry.last();
    if (!s) return [];
    // A connector of the file takes part only when the file routes a method to it; an aggregator of the database always does.
    const routedByFile = new Set(Object.values(s.fileRouting));
    return [...s.current.values()].filter((c) => c.spec.payment && (c.source === 'admin' || routedByFile.has(c.code))).map((c) => c.code);
  }

  async initiate(payment: Payment, ctx: InitiateContext = {}): Promise<PaymentInitResult> {
    const code = payment.connector;
    const c = code ? await this.registry.connectorFor(code, payment.connector_version) : null;
    if (!c?.spec.payment) throw new PaymentProviderError('not_configured', `aucun connecteur pour le moyen ${payment.method}`, true);
    // One attempt, delay min(timeout_ms, initiate_budget_s) (ADR-017 D4).
    const initiate = ctx.budgetMs ? { ...c.spec.payment.initiate, timeout_ms: Math.min(c.spec.payment.initiate.timeout_ms ?? ctx.budgetMs, ctx.budgetMs) } : c.spec.payment.initiate;
    const inner = new ConnectorPaymentProvider(singleView(c, { ...c.spec, payment: { ...c.spec.payment, initiate } }));
    // The context goes along for the providers that read it (payer fields, country); the current one ignores what it does not know.
    return (inner.initiate as (p: Payment, x?: InitiateContext) => Promise<PaymentInitResult>).call(inner, payment, ctx);
  }

  async status(payment: Payment): Promise<ProviderPaymentStatus | null> {
    return (await this.providerFor(payment)).status(payment);
  }

  async refund(payment: Payment, refundId: string, reason: string): Promise<RefundResult> {
    return (await this.providerFor(payment)).refund(payment, refundId, reason);
  }

  async refundStatus(payment: Payment, refundId: string, refundRef?: string): Promise<RefundResult | null> {
    return (await this.providerFor(payment)).refundStatus(payment, refundId, refundRef);
  }

  /** Synchronous by contract: read from what the registry holds (the refund that precedes it has loaded the connector). */
  refundStatusAvailable(payment: Payment): boolean {
    const c = payment.connector ? this.registry.peek(payment.connector, payment.connector_version) : null;
    return !!c?.spec.payment?.refund_status;
  }

  async list(connector: string, day: string, fromIso: string, toIso: string): Promise<ProviderTransaction[] | null> {
    const c = await this.registry.connectorFor(connector, null);
    if (!c?.spec.payment?.list) return null;
    return new ConnectorPaymentProvider(singleView(c)).list(connector, day, fromIso, toIso);
  }
}
