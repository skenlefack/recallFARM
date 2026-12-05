import { Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { config } from '../config';
import { ConnectorRegistry } from '../connectors/connector-registry';
import { RefPolicyError } from '../connectors/ref-resolver';
import { ConnectorHttp, HttpResult } from '../connectors/connector-http';
import type { AggregatorHttp, AggCall, AggStep } from '../connectors/aggregator/aggregator-http';
import { toMinorUnits } from '../connectors/aggregator/amount';
import type { OutcomeSpec } from '../connectors/aggregator/descriptor.types';
import { classifyOutcome, isDefinitiveRefusal } from '../connectors/aggregator/outcome';
import type { AggregatorSource } from '../connectors/aggregator/source';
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
  /** Version of a database aggregator that initiated the payment (status and refund use it, D5). */
  connector_version?: number;
}

/** Payer data for a method that declares `payer_fields` (X7, X8): normalised at checkout, sent and signed as is, never stored. */
export interface InitiateExtra {
  payer_name?: string;
  payer_email?: string;
  /** Delay of the single attempt in ms (ADR-017 D4: min(timeout_ms, initiate_budget_s)); applied to the request of a database aggregator. */
  budget_ms?: number;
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
  initiate(payment: Payment, recorded?: RecordedConnector, extra?: InitiateExtra): Promise<PaymentInitResult>;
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
  private readonly logger = new Logger('PaymentConnector');

  constructor(
    private readonly registry: ConnectorRegistry,
    /** Database aggregators (B-02); they win over a file connector of the same name (ADR-017 D1). */
    private readonly aggregators?: AggregatorSource,
    /** Alert sink (R7: payment page outside redirect_hosts). An error log line is always written. */
    private readonly onAlert: (code: string, connector: string) => void = () => undefined,
  ) {}

  private alert(code: string, connector: string, detail: string): void {
    this.logger.error(`ALERTE ${code} ${connector} : ${detail}`);
    this.onAlert(code, connector);
  }

  /** True when `name` exists in the database, whatever its state: the file registry never answers for it (ADR-017 D1). */
  private knownInDb(name: string | undefined): name is string {
    return !!name && !!this.aggregators?.knows(name);
  }

  /**
   * Database aggregator recorded for the payment (at its version), or null for a file connector. A database aggregator that
   * is suspended, unavailable or without this version is a definitive refusal WITHOUT any call: never the file connector of
   * the same name (revue M2).
   */
  private aggregatorOf(payment: Payment, recorded?: RecordedConnector): AggregatorHttp | null {
    const { name, version } = this.recordedOf(payment, recorded);
    if (!this.knownInDb(name)) return null;
    const client = this.aggregators!.client(name, version);
    if (!client) throw new PaymentProviderError('suspended', `agregateur ${name} suspendu ou indisponible`, true, name);
    return client;
  }

  /** Methods that have a configured connector. */
  methods(): string[] {
    return Object.keys(this.registry.config.routing?.payment ?? {});
  }

  routeOf(method: string): string | undefined {
    return this.registry.paymentRoute(method);
  }

  connectors(): string[] {
    return [...new Set([...Object.values(this.registry.config.routing?.payment ?? {}), ...(this.aggregators?.codes() ?? [])])];
  }

  /** Connector that initiated the payment (it alone may answer for it), else the current route. */
  private connectorOf(payment: Payment): { client: ConnectorHttp; spec: ConnectorSpec; p: PaymentSpec } {
    const { name, version } = this.recordedOf(payment);
    // A recorded VERSION designates a database aggregator (initiation rule, N10): the file never answers for it, even for a code it also has.
    if (name && version !== null) throw new PaymentProviderError('not_configured', `agregateur ${name} v${version} indisponible`, true, name);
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
    const agg = this.aggregatorOf(payment);
    if (agg) return aggregatorStatus(agg, payment);
    const { client, spec, p } = this.connectorOf(payment);
    if (!p.status) return null;
    this.needsRef(p.status, payment, client);
    const res = await client.call(p.status, this.vars(payment, spec));
    if (!res.ok) throw new PaymentProviderError(`http_${res.http_status}`, `${client.name}: statut illisible`, false, client.name);
    return this.mapStatus(res.body, p.status.result);
  }

  async refund(payment: Payment, refundId: string, reason: string): Promise<RefundResult> {
    const agg = this.aggregatorOf(payment);
    // Pilot: manual refunds (PO 2026-12-04); a database descriptor with `refund` is a later lot (X6, X13).
    if (agg) throw new PaymentProviderError('not_supported', `${agg.code} : remboursement manuel seulement`, true, agg.code);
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
    const rec = this.recordedOf(payment);
    if (this.knownInDb(rec.name) || (rec.name && rec.version !== null)) return false;
    return !!this.connectorOf(payment).p.refund_status;
  }

  async refundStatus(payment: Payment, refundId: string, refundRef?: string): Promise<RefundResult | null> {
    const rec = this.recordedOf(payment);
    if (this.knownInDb(rec.name) || (rec.name && rec.version !== null)) return null;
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
    // A database aggregator offers no list at the pilot; its file homonym never answers for it (D1).
    if (this.knownInDb(connector)) return null;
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

  async initiate(payment: Payment, recorded?: RecordedConnector, extra?: InitiateExtra): Promise<PaymentInitResult> {
    const { name, fromRoute, version } = this.recordedOf(payment, recorded);
    const agg = this.aggregatorOf(payment, recorded);
    if (agg) return this.initiateAggregator(agg, payment, extra);
    if (name && version !== null) {
      // A version was recorded: it designates a database aggregator, unknown or unavailable. Nothing is sent (N10).
      throw new PaymentProviderError('not_configured', `agregateur ${name} v${version} indisponible`, true, name);
    }
    const found = name ? this.registry.get(name) : null;
    if (!found?.spec.payment) {
      // Nothing was sent: a definitive refusal. A recorded connector that disappeared is never replaced by the route (N10).
      throw new PaymentProviderError('not_configured', fromRoute ? `aucun connecteur pour le moyen ${payment.method}` : `connecteur ${name} du paiement introuvable`, true, name);
    }
    const { client, spec } = found;
    const p = spec.payment!;
    const cfg = config();
    // The delay budget of the single attempt (D4) also bounds a file connector's request.
    const initiateReq = extra?.budget_ms ? { ...p.initiate, timeout_ms: Math.min(p.initiate.timeout_ms ?? extra.budget_ms, extra.budget_ms) } : p.initiate;
    const res = await client.call(initiateReq, {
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

  /**
   * Initiation through a database aggregator (ADR-017 D3, D4, D8): one attempt, classified by X3, no failover (Q-PAY-18).
   * After an accepted outcome, a `redirect_url` outside https + `redirect_hosts` leaves the payment pending (PAY-PENDING,
   * it will expire) and raises an alert (R7).
   */
  private async initiateAggregator(client: AggregatorHttp, payment: Payment, extra?: InitiateExtra): Promise<PaymentInitResult> {
    const d = client.descriptor;
    if (!Object.hasOwn(d.payment.methods, payment.method)) {
      throw new PaymentProviderError('not_configured', `${client.code} ne decrit pas le moyen ${payment.method}`, true, client.code);
    }
    const cfg = config();
    const { req, origin, variant } = client.initiateRequest(payment.method);
    const vars = aggregatorVars(client, payment, {
      description: `RecallFarm ${payment.plan ?? payment.purpose} ${payment.period ?? ''}`.trim(),
      callback_url: `${cfg.publicApiUrl.replace(/\/+$/, '')}/v1/connectors/${client.code}/payment`,
      return_url: cfg.publicAppUrl,
      payer_name: extra?.payer_name ?? '',
      payer_email: extra?.payer_email ?? '',
    });
    let r: AggCall;
    try {
      const bounded = extra?.budget_ms ? { ...req, timeout_ms: Math.min(req.timeout_ms ?? extra.budget_ms, extra.budget_ms) } : req;
      r = await client.call('initiate', bounded, vars, origin);
    } catch (e) {
      // R1/R9 refused at run time: nothing was sent, a definitive refusal (never PAY-PENDING).
      if (e instanceof RefPolicyError) throw new PaymentProviderError('reference_refusee', `${client.code} : ${e.code}`, true, client.code);
      throw e;
    }
    failUnlessAccepted(client, r, 'initiation');
    const result = (req.result ?? {}) as { ref?: string; redirect_url?: string };
    const ref = getString(r.body, result.ref);
    if (!ref) throw new PaymentProviderError('no_reference', `${client.code} n'a pas renvoye de reference`, false, client.code);
    const redirect = getString(r.body, result.redirect_url);
    if (result.redirect_url || variant?.redirect) {
      if (!redirect || !redirectAllowed(redirect, d.redirect_hosts ?? [])) {
        this.alert('PAY-REDIRECT-HOST', client.code, `page de paiement hors redirect_hosts pour ${payment.id}`);
        throw new PaymentProviderError('redirect_host', `${client.code} : page de paiement refusee`, false, client.code);
      }
    }
    const ussd = variant?.ussd_push ?? req.ussd_push ?? true;
    return { provider_ref: ref, ussd_push: ussd, connector: client.code, connector_version: client.version, ...(redirect ? { redirect_url: redirect } : {}) };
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
    /** Step of a database aggregator call (http_status, outcome, rule_index, our error code): for test reports (I-07). */
    readonly step?: AggStep,
  ) {
    super(message);
  }
}

/** Template variables of a payment for a database aggregator (X7: country, payer fields; X8: method.<key>). */
export function aggregatorVars(client: AggregatorHttp, payment: Payment, more: Record<string, string> = {}): Record<string, string | number> {
  const d = client.descriptor;
  const variant = Object.hasOwn(d.payment.methods, payment.method) ? d.payment.methods[payment.method] : undefined;
  const methodVars = Object.fromEntries(Object.entries(variant?.vars ?? {}).map(([k, v]) => [`method.${k}`, v]));
  return {
    payment_id: payment.id,
    reference: payment.id,
    provider_ref: payment.provider_ref ?? '',
    amount_minor: Number(payment.amount_minor),
    amount: amountMajor(Number(payment.amount_minor), payment.currency),
    currency: payment.currency,
    phone: formatPhone(payment.phone ?? '', d.phone_format, d.national_prefix),
    phone_e164: payment.phone ?? '',
    method: payment.method,
    country: payment.country ?? '',
    description: '',
    callback_url: '',
    return_url: '',
    payer_name: '',
    payer_email: '',
    ...methodVars,
    ...more,
  };
}

/** R7: https and a host of `redirect_hosts` (exact, case-insensitive, default port, no user info). */
export function redirectAllowed(url: string, hosts: readonly string[]): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false; // Not a URL: refused like a foreign host.
  }
  return u.protocol === 'https:' && !u.username && !u.password && u.port === '' && hosts.map((h) => h.toLowerCase()).includes(u.hostname.toLowerCase());
}

/** Raises the typed error of a call that is not `accepte`: definitive only for refus_sur / indisponible. */
function failUnlessAccepted(client: AggregatorHttp, r: AggCall, what: string): void {
  const c = r.classified.class;
  if (c === 'accepte') return;
  // Messages carry codes only; they still go through the single masker of S-02 (revue m1).
  const message = client.redact(`${client.code} : ${what} ${c}${r.step.http_status ? ` (HTTP ${r.step.http_status})` : ''}`);
  throw new PaymentProviderError(r.step.cause ?? r.step.error ?? c, message, isDefinitiveRefusal(c), client.code, r.step);
}

/** Status query of a database aggregator (X3 outcome, X12 amount_unit). The aggregator reference is required when used. */
async function aggregatorStatus(client: AggregatorHttp, payment: Payment): Promise<ProviderPaymentStatus | null> {
  const s = client.descriptor.payment.status;
  if (!s) return null;
  if (!payment.provider_ref && usesVar([s.url, s.headers, s.body], 'provider_ref'))
    throw new PaymentProviderError('non_interrogeable_sans_reference', `${client.code}: paiement ${payment.id} sans reference agregateur`, true, client.code);
  const r = await client.call('status', s, aggregatorVars(client, payment), () => 'payment.status');
  // A status that cannot be read is never a verdict on the payment (403 on an unknown id: inconnu).
  if (r.classified.class !== 'accepte')
    throw new PaymentProviderError(r.step.cause ?? r.step.error ?? r.classified.class, client.redact(`${client.code}: statut illisible`), false, client.code, r.step);
  const raw = getString(r.body, s.result.status) ?? '';
  const status = Object.hasOwn(s.result.status_map, raw) ? s.result.status_map[raw] : 'inconnu';
  // A described amount that is absent or unreadable is NaN, never omitted: the billing then refuses the confirmation
  // (reason "montant") instead of confirming without control (revue M1), exactly as for a callback.
  const amount = s.result.amount_minor ? (toMinorUnits(getString(r.body, s.result.amount_minor), s.amount_unit, payment.currency) ?? NaN) : null;
  const fees = s.result.fees_minor ? toMinorUnits(getString(r.body, s.result.fees_minor), s.amount_unit, payment.currency) : null;
  const currency = getString(r.body, s.result.currency);
  return {
    status,
    raw_status: raw.slice(0, 40),
    ...(fees !== null ? { fees_minor: fees } : {}),
    ...(amount !== null ? { amount_minor: amount } : {}),
    ...(currency ? { currency } : {}),
  };
}

const STEP_ERRORS = new Set(['delai', 'reseau', 'garde_sortie', 'reference_absente', 'cle_maitresse_absente']);
const CLASSES = new Set(['accepte', 'refus_sur', 'indisponible', 'inconnu']);

/**
 * Report step of an initiation (admin test `paiement_plafonne`, I-07): built from the result or the typed error of
 * `initiate`, never from a message. For the billing's `testCheckout` port (B-06).
 */
export function initiationStep(err: unknown, latencyMs: number): AggStep {
  if (!err) return { name: 'initiate', ok: true, outcome: 'accepte', latency_ms: latencyMs, rule_index: null, error: null };
  // The step of the aggregator call, when there was one, keeps http_status and rule_index (revue m3).
  if (err instanceof PaymentProviderError && err.step) return { ...err.step, name: 'initiate', latency_ms: latencyMs };
  const known = err instanceof PaymentProviderError;
  const code = known ? err.code : '';
  const definitive = known && err.definitive;
  const outcome = (CLASSES.has(code) ? code : definitive ? 'refus_sur' : 'inconnu') as AggStep['outcome'];
  const error = (STEP_ERRORS.has(code) ? code : known ? null : 'reseau') as AggStep['error'];
  const http = /^http_(\d{3})$/.exec(code);
  return { name: 'initiate', ok: false, ...(http ? { http_status: Number(http[1]) } : {}), outcome: STEP_ERRORS.has(code) ? (definitive ? 'indisponible' : 'inconnu') : outcome, latency_ms: latencyMs, rule_index: null, error };
}

/**
 * The initiation step as the payment recorded it (`raw.outcome`, `raw.error_code` written by the billing's `settle`), for a paid test whose report
 * was never written. The latency is unknown (0); nothing recorded: outcome `inconnu`, not ok.
 */
export function storedInitiationStep(raw: { outcome?: unknown; error_code?: unknown } | null | undefined): AggStep {
  const outcome = (typeof raw?.outcome === 'string' && CLASSES.has(raw.outcome) ? raw.outcome : 'inconnu') as AggStep['outcome'];
  const recorded = typeof raw?.error_code === 'string' ? raw.error_code : '';
  const code = ({ timeout: 'delai', network: 'reseau' } as Record<string, string>)[recorded] ?? recorded;
  return { name: 'initiate', ok: outcome === 'accepte', outcome, latency_ms: 0, rule_index: null, error: (STEP_ERRORS.has(code) ? code : null) as AggStep['error'] };
}
