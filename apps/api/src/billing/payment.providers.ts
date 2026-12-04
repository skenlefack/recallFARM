import { Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { config } from '../config';
import { ConnectorRegistry } from '../connectors/connector-registry';
import { ConnectorHttp, HttpResult } from '../connectors/connector-http';
import type { OutcomeSpec } from '../connectors/aggregator/descriptor.types';
import { classifyOutcome, isDefinitiveRefusal } from '../connectors/aggregator/outcome';
import { ConnectorSpec, PaymentSpec } from '../connectors/connector.types';
import { amountMajor, formatPhone, getPath, getString, usesVar } from '../connectors/template';
import { Payment } from '../database/entities';
import { parseMinor } from '../notifications/providers';

export interface PaymentInitResult {
  provider_ref: string;
  ussd_push: boolean;
  redirect_url?: string;
  /** Connector that initiated the payment; only it may later confirm it. */
  connector?: string;
}

/** Connector (and version, for a descriptor stored in the database) recorded on a payment before the call (N10). */
export interface RecordedConnector {
  connector: string;
  version?: number | null;
}

/** Status read from the aggregator (status query or transaction list). */
export interface ProviderPaymentStatus {
  status: 'confirme' | 'echoue' | 'en_attente' | 'inconnu';
  /** Aggregator wording, for the report (never a secret). */
  raw_status: string;
  fees_minor?: number;
  amount_minor?: number;
  currency?: string;
}

/** One transaction of the aggregator's daily list. */
export interface ProviderTransaction extends ProviderPaymentStatus {
  payment_id?: string;
  provider_ref?: string;
}

export interface RefundResult {
  /** "inconnu": the aggregator's answer says nothing the descriptor can interpret. */
  status: 'rembourse' | 'echoue' | 'en_attente' | 'inconnu';
  refund_ref?: string;
  http_status?: number;
}

/** Network-level failure (outcome unknown), as opposed to a programming error (m7). */
export function isNetworkError(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  if (e.name === 'TimeoutError' || e.name === 'AbortError') return true;
  return e.name === 'TypeError' && (/fetch failed|network|socket|ECONN|ENOTFOUND|ETIMEDOUT/i.test(e.message) || !!(e as { cause?: unknown }).cause);
}

/** Mobile-money aggregator adapter (05 §16). Optional operations depend on what the aggregator offers. */
export interface PaymentProvider {
  readonly name: string;
  /**
   * Initiates a payment with the connector RECORDED on it (ADR-017 D4, N10): `recorded` (written before the call, in the
   * transaction that inserted the payment) wins; without it, `payment.connector` / `payment.connector_version`; the current
   * route is read only for a payment that has none (legacy rows). Never follows a route change made in between.
   */
  initiate(payment: Payment, recorded?: RecordedConnector): Promise<PaymentInitResult>;
  /** Method codes that can be paid (undefined = every method of the country pack). */
  methods?(): string[];
  /** Connector that will initiate a payment by this method (recorded before the call). */
  routeOf?(method: string): string | undefined;
  /** Asks the aggregator for the status of a payment; null when it offers no status query. */
  status?(payment: Payment): Promise<ProviderPaymentStatus | null>;
  /** Refunds a confirmed payment; `refundId` is stable for the payment (idempotency key). */
  refund?(payment: Payment, refundId: string, reason: string): Promise<RefundResult>;
  /** Asks the outcome of a refund; null when the aggregator offers no such query. */
  refundStatus?(payment: Payment, refundId: string, refundRef?: string): Promise<RefundResult | null>;
  /** Whether the connector of this payment describes a refund status query. */
  refundStatusAvailable?(payment: Payment): boolean;
  /** Connectors involved in payments (for the daily reconciliation). */
  connectors?(): string[];
  /** Transactions of one day for a connector; null when it offers no list. */
  list?(connector: string, day: string, fromIso: string, toIso: string): Promise<ProviderTransaction[] | null>;
}

export const PAYMENT_PROVIDER = 'PAYMENT_PROVIDER';

/**
 * Simulator: accepts every payment and, unless disabled (PAYMENT_SIM_AUTOCONFIRM_MS=0),
 * confirms it automatically after 5 s through the same code path as the webhook.
 */
@Injectable()
export class SimulatorPaymentProvider implements PaymentProvider {
  readonly name = 'simulator';
  private readonly logger = new Logger('PaymentSimulator');
  onAutoConfirm: ((paymentId: string) => Promise<void>) | null = null;

  async initiate(payment: Payment): Promise<PaymentInitResult> {
    const ref = `SIM-${randomBytes(5).toString('hex').toUpperCase()}`;
    const delay = config().paymentSimAutoConfirmMs;
    if (delay > 0 && this.onAutoConfirm) {
      const cb = this.onAutoConfirm;
      setTimeout(() => {
        cb(payment.id).catch((e) => this.logger.warn(`auto-confirm failed: ${e.message}`));
      }, delay).unref();
    }
    return { provider_ref: ref, ussd_push: true };
  }

  /** The simulator has no status query: pending payments are handled like with a minimal aggregator. */
  async status(): Promise<ProviderPaymentStatus | null> {
    return null;
  }

  async refund(): Promise<RefundResult> {
    return { status: 'rembourse', refund_ref: `SIMREF-${randomBytes(5).toString('hex').toUpperCase()}` };
  }
}

/**
 * Any mobile-money aggregator described in the providers configuration (ADR-002),
 * routed by payment method code (pack pays.*: orange_money, mtn_momo, ...).
 */
export class ConnectorPaymentProvider implements PaymentProvider {
  readonly name = 'connector';

  constructor(private readonly registry: ConnectorRegistry) {}

  /** Methods that have a configured connector. */
  methods(): string[] {
    return Object.keys(this.registry.config.routing?.payment ?? {});
  }

  routeOf(method: string): string | undefined {
    return this.registry.paymentRoute(method);
  }

  connectors(): string[] {
    return [...new Set(Object.values(this.registry.config.routing?.payment ?? {}))];
  }

  /** Connector that initiated the payment (it alone may answer for it), else the current route. */
  private connectorOf(payment: Payment): { client: ConnectorHttp; spec: ConnectorSpec; p: PaymentSpec } {
    const { name } = this.recordedOf(payment);
    const found = name ? this.registry.get(name) : null;
    if (!found?.spec.payment) throw new PaymentProviderError('not_configured', `aucun connecteur pour le paiement ${payment.id}`, true);
    return { client: found.client, spec: found.spec, p: found.spec.payment };
  }

  private vars(payment: Payment, spec: ConnectorSpec) {
    return {
      payment_id: payment.id,
      reference: payment.id,
      provider_ref: payment.provider_ref ?? '',
      amount_minor: Number(payment.amount_minor),
      amount: amountMajor(Number(payment.amount_minor), payment.currency),
      currency: payment.currency,
      phone: formatPhone(payment.phone ?? '', spec.phone_format, spec.national_prefix),
      phone_e164: payment.phone ?? '',
      method: payment.method,
    };
  }

  private mapStatus(body: unknown, r: { status: string; status_map: Record<string, ProviderPaymentStatus['status']>; fees_minor?: string; amount_minor?: string; currency?: string }): ProviderPaymentStatus {
    const raw = getString(body, r.status) ?? '';
    const status = Object.hasOwn(r.status_map, raw) ? r.status_map[raw] : 'inconnu';
    const fees = parseMinor(getPath(body, r.fees_minor));
    const amount = parseMinor(getPath(body, r.amount_minor));
    const currency = getString(body, r.currency);
    return { status, raw_status: raw.slice(0, 40), ...(fees !== undefined ? { fees_minor: fees } : {}), ...(amount !== undefined ? { amount_minor: amount } : {}), ...(currency ? { currency } : {}) };
  }

  /** A request that needs the aggregator reference is not sent without it (M1). */
  private needsRef(req: unknown, payment: Payment, client: ConnectorHttp): void {
    const r = req as { url?: unknown; headers?: unknown; body?: unknown };
    if (!payment.provider_ref && usesVar([r.url, r.headers, r.body], 'provider_ref'))
      throw new PaymentProviderError('non_interrogeable_sans_reference', `${client.name}: paiement ${payment.id} sans reference agregateur`, true, client.name);
  }

  async status(payment: Payment): Promise<ProviderPaymentStatus | null> {
    const { client, spec, p } = this.connectorOf(payment);
    if (!p.status) return null;
    this.needsRef(p.status, payment, client);
    const res = await client.call(p.status, this.vars(payment, spec));
    if (!res.ok) throw new PaymentProviderError(`http_${res.http_status}`, `${client.name}: statut illisible`, false, client.name);
    return this.mapStatus(res.body, p.status.result);
  }

  async refund(payment: Payment, refundId: string, reason: string): Promise<RefundResult> {
    const { client, spec, p } = this.connectorOf(payment);
    if (!p.refund) throw new PaymentProviderError('not_supported', `${client.name} ne propose pas de remboursement`, true, client.name);
    this.needsRef(p.refund, payment, client);
    const res = await client.call(p.refund, { ...this.vars(payment, spec), refund_id: refundId, reason });
    const r = p.refund.result;
    const ref = getString(res.body, r?.ref);
    const raw = r?.status ? (getString(res.body, r.status) ?? '') : '';
    const code = String(res.http_status);
    // Body status, then HTTP code, as the descriptor says; otherwise never concluded (M3).
    const status: RefundResult['status'] =
      r?.status_map && raw && Object.hasOwn(r.status_map, raw)
        ? r.status_map[raw]
        : r?.http_map && Object.hasOwn(r.http_map, code)
          ? r.http_map[code]
          : res.http_status >= 200 && res.http_status < 300
            ? 'en_attente'
            : 'inconnu';
    return { status, http_status: res.http_status, ...(ref ? { refund_ref: ref } : {}) };
  }

  refundStatusAvailable(payment: Payment): boolean {
    return !!this.connectorOf(payment).p.refund_status;
  }

  async refundStatus(payment: Payment, refundId: string, refundRef?: string): Promise<RefundResult | null> {
    const { client, spec, p } = this.connectorOf(payment);
    if (!p.refund_status) return null;
    if (!refundRef && usesVar([p.refund_status.url, p.refund_status.headers, p.refund_status.body], 'refund_ref')) return null;
    const res = await client.call(p.refund_status, { ...this.vars(payment, spec), refund_id: refundId, refund_ref: refundRef ?? '', reason: '' });
    if (!res.ok) return { status: 'inconnu', http_status: res.http_status };
    const raw = getString(res.body, p.refund_status.result.status) ?? '';
    const m = p.refund_status.result.status_map;
    return { status: Object.hasOwn(m, raw) ? m[raw] : 'en_attente', http_status: res.http_status };
  }

  async list(connector: string, day: string, fromIso: string, toIso: string): Promise<ProviderTransaction[] | null> {
    const found = this.registry.get(connector);
    const l = found?.spec.payment?.list;
    if (!found || !l) return null;
    const res = await found.client.call(l, { date: day, from: fromIso, to: toIso });
    if (!res.ok) throw new PaymentProviderError(`http_${res.http_status}`, `${connector}: liste des transactions illisible`, false, connector);
    const items = getPath(res.body, l.result.items);
    if (!Array.isArray(items)) throw new PaymentProviderError('no_items', `${connector}: liste absente de la reponse`, false, connector);
    return items.map((it) => {
      const paymentId = getString(it, l.result.payment_id);
      const ref = getString(it, l.result.ref);
      return { ...this.mapStatus(it, l.result), ...(paymentId ? { payment_id: paymentId } : {}), ...(ref ? { provider_ref: ref } : {}) };
    });
  }

  /** Connector recorded for the payment (N10): explicit argument, then the columns, then raw (legacy), then the route. */
  private recordedOf(payment: Payment, recorded?: RecordedConnector): { name: string | undefined; version: number | null; fromRoute: boolean } {
    if (recorded) return { name: recorded.connector, version: recorded.version ?? null, fromRoute: false };
    if (payment.connector) return { name: payment.connector, version: payment.connector_version ?? null, fromRoute: false };
    const raw = (payment.raw as { connector?: unknown } | null)?.connector;
    if (typeof raw === 'string') return { name: raw, version: null, fromRoute: false };
    return { name: this.registry.paymentRoute(payment.method), version: null, fromRoute: true };
  }

  async initiate(payment: Payment, recorded?: RecordedConnector): Promise<PaymentInitResult> {
    const { name, fromRoute } = this.recordedOf(payment, recorded);
    const found = name ? this.registry.get(name) : null;
    if (!found?.spec.payment) {
      // Nothing was sent: a definitive refusal. A recorded connector that disappeared is never replaced by the route (N10).
      throw new PaymentProviderError('not_configured', fromRoute ? `aucun connecteur pour le moyen ${payment.method}` : `connecteur ${name} du paiement introuvable`, true, name);
    }
    const { client, spec } = found;
    const p = spec.payment!;
    const cfg = config();
    const res = await client.call(p.initiate, {
      payment_id: payment.id,
      reference: payment.id,
      amount_minor: Number(payment.amount_minor),
      amount: amountMajor(Number(payment.amount_minor), payment.currency),
      currency: payment.currency,
      phone: formatPhone(payment.phone ?? '', spec.phone_format, spec.national_prefix),
      phone_e164: payment.phone ?? '',
      method: payment.method,
      description: `RecallFarm ${payment.plan ?? payment.purpose} ${payment.period ?? ''}`.trim(),
      callback_url: `${cfg.publicApiUrl.replace(/\/+$/, '')}/v1/connectors/${client.name}/payment`,
      return_url: cfg.publicAppUrl,
    });
    initiateVerdict(client.name, p.initiate.outcome, res);
    const ref = getString(res.body, p.initiate.result.ref);
    if (!ref) throw new PaymentProviderError('no_reference', `${client.name} n'a pas renvoye de reference`, false, client.name);
    const redirect = getString(res.body, p.initiate.result.redirect_url);
    return { provider_ref: ref, ussd_push: p.initiate.ussd_push ?? true, connector: client.name, ...(redirect ? { redirect_url: redirect } : {}) };
  }
}

/**
 * Verdict on an initiation answer (N3). With `outcome` (X3): `accepte` goes on, `refus_sur` / `indisponible` are definitive
 * refusals (nothing debited), `inconnu` leaves the payment pending. Without `outcome`: only a 4xx is a refusal; a 5xx, or a
 * 2xx whose business check (`success.path`) fails, is an UNKNOWN outcome (a 200 "_ERROR" / "_UNKNOW" is never a failure).
 */
export function initiateVerdict(connector: string, outcome: OutcomeSpec | undefined, res: HttpResult): void {
  if (outcome) {
    const c = classifyOutcome(outcome, { http_status: res.http_status, body: res.body });
    if (c.class === 'accepte') return;
    throw new PaymentProviderError(c.class, `${connector} : issue ${c.class} (HTTP ${res.http_status})`, isDefinitiveRefusal(c.class), connector);
  }
  if (res.ok) return;
  const http2xx = res.http_status >= 200 && res.http_status < 300;
  if (http2xx) throw new PaymentProviderError('statut_inconnu', `${connector} : statut metier non reconnu (HTTP ${res.http_status})`, false, connector);
  throw new PaymentProviderError(`http_${res.http_status}`, `${connector} a refuse le paiement`, res.http_status >= 400 && res.http_status < 500, connector);
}

export class PaymentProviderError extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** True when the aggregator explicitly refused (nothing can have been debited). */
    readonly definitive = false,
    readonly connector?: string,
  ) {
    super(message);
  }
}
