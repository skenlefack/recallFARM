import { Payment } from '../../database/entities';
import {
  ConnectorPaymentProvider, InitiateExtra, PaymentInitResult, PaymentProvider, ProviderPaymentStatus, ProviderTransaction, RecordedConnector, RefundResult,
} from '../payment.providers';
import { PaymentRegistry } from './aggregator.registry';

/**
 * Provider of the connector mode: the `ConnectorPaymentProvider` of the integrations (file connectors and, through `AGGREGATOR_SOURCE`, the
 * aggregators of the database) behind ONE step of ours, the priming. The source is synchronous, so before an operation the registry is read
 * (cache of 2 s) and the EXACT version of the payment is loaded when it is not (a retired version, D5). Nothing else: the connector and
 * version are recorded on the payment, the provider executes exactly those, and every other method is a pass-through.
 */
export class PrimedPaymentProvider implements PaymentProvider {
  readonly name = 'connector';

  constructor(
    private readonly registry: PaymentRegistry,
    private readonly inner: ConnectorPaymentProvider,
  ) {}

  private async prime(connector: string | null | undefined, version: number | null | undefined): Promise<void> {
    if (connector) await this.registry.connectorFor(connector, version ?? null);
    else await this.registry.current();
  }

  async initiate(payment: Payment, recorded?: RecordedConnector, extra?: InitiateExtra): Promise<PaymentInitResult> {
    await this.prime(recorded?.connector ?? payment.connector, recorded ? recorded.version : payment.connector_version);
    return this.inner.initiate(payment, recorded, extra);
  }

  methods(): string[] {
    return this.inner.methods();
  }

  routeOf(method: string): string | undefined {
    return this.inner.routeOf(method);
  }

  connectors(): string[] {
    return this.inner.connectors();
  }

  async status(payment: Payment): Promise<ProviderPaymentStatus | null> {
    await this.prime(payment.connector, payment.connector_version);
    return this.inner.status(payment);
  }

  async refund(payment: Payment, refundId: string, reason: string): Promise<RefundResult> {
    await this.prime(payment.connector, payment.connector_version);
    return this.inner.refund(payment, refundId, reason);
  }

  async refundStatus(payment: Payment, refundId: string, refundRef?: string): Promise<RefundResult | null> {
    await this.prime(payment.connector, payment.connector_version);
    return this.inner.refundStatus(payment, refundId, refundRef);
  }

  /** Synchronous by contract: the refund that precedes it has primed the version. */
  refundStatusAvailable(payment: Payment): boolean {
    return this.inner.refundStatusAvailable(payment);
  }

  async list(connector: string, day: string, fromIso: string, toIso: string): Promise<ProviderTransaction[] | null> {
    await this.prime(connector, null);
    return this.inner.list(connector, day, fromIso, toIso);
  }
}

/**
 * Sink of the alerts of the connector provider (`ConnectorPaymentProvider.onAlert`): the R7 refusal of a payment page (`PAY-REDIRECT-HOST`)
 * counts on `rf_payment_redirect_refused_total{connector}`, which the alert PaymentRedirectRefused reads. Other codes are only logged by the provider.
 */
export function paymentAlertSink(metrics?: { paymentRedirectRefused: { inc(labels: { connector: string }): void } }): (code: string, connector: string) => void {
  return (code, connector) => {
    if (code === 'PAY-REDIRECT-HOST') metrics?.paymentRedirectRefused.inc({ connector });
  };
}
