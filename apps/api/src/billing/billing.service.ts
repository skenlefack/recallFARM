import { Inject, Injectable, Logger, OnApplicationBootstrap, Optional } from '@nestjs/common';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { OPEN_PAYMENT_STATUSES } from './billing.constants';
import { DataSource, EntityManager } from 'typeorm';
import { AccessService, ORG_MANAGER_ROLES } from '../common/access.service';
import { AuthUser, hasPlatformRole } from '../common/auth';
import { AppError, Errors } from '../common/errors';
import { config } from '../config';
import { Payment, Subscription } from '../database/entities';
import { ParamsService } from '../params/params.service';
import { checkPayerValue } from '../connectors/aggregator-validation';
import { hasForbiddenSegment, isKept } from '../connectors/aggregator/kept';
import { getPath } from '../connectors/template';
import { PaymentRegistry } from './aggregators/aggregator.registry';
import { AggregatorTestService } from './aggregators/aggregator-tests.service';
import type { TestCheckoutInput, TestCheckoutResult } from '../connectors/aggregator/admin-tests';
import { PAYMENT_SECRET_BOX } from './aggregators/secrets.box';
import type { SecretBox } from '../common/security/secret-box';
import { OutcomeClass } from './aggregators/payment-breaker';
import { BreakerOpenRefusal, PaymentRoutingService, RouteDecision } from './aggregators/payment-routing.service';
import { EntitlementsService } from './entitlements.service';
import { initiationStep, storedInitiationStep, InitiateExtra, PAYMENT_PROVIDER, PaymentProvider, PaymentProviderError, SimulatorPaymentProvider } from './payment.providers';

/** Effect of a refund on the subscription (contract SubscriptionEffectView, Q-PAY-29). */
export interface SubscriptionEffect {
  kind: 'droits_retires_jusqu_au' | 'retour_gratuit' | 'droits_gardes' | 'a_verifier' | 'sans_objet';
  subscription_id: string | null;
  expires_before: string | null;
  expires_after: string | null;
  /** End of the paid rights after the refund (before the grace): set for `droits_retires_jusqu_au`; null for `retour_gratuit` and `sans_objet`; `expires_at` unchanged otherwise. */
  rights_until: string | null;
  plan_after: string | null;
  reason: string | null;
}

/**
 * A paid test older than this whose report is missing is no longer running (the initiation budget is 25 s at most): its report is read back from
 * the payment (m-6, review of f0b8c7f).
 */
export const TEST_REPORT_GRACE_MS = 5 * 60_000;

/** A calendar period of a subscription payment, UTC: one month or one year (the SAME calculation for the activation and for its refund). */
export function addPeriod(from: Date, period: string | null, sign: 1 | -1): Date {
  const d = new Date(from);
  if (period === 'annuel') d.setUTCFullYear(d.getUTCFullYear() + sign);
  else d.setUTCMonth(d.getUTCMonth() + sign);
  return d;
}

/** What a client declares it can do at a payment (header `X-RF-Client-Capabilities`, Q-PAY-33). */
export const CLIENT_CAPABILITIES = ['payer_fields', 'redirect'] as const;
export type ClientCapability = (typeof CLIENT_CAPABILITIES)[number];

/** Tokens without case, unknown ones ignored; absent, unreadable or longer than 200 characters: no capability (an old client). */
export function parseCapabilities(header: string | undefined): Set<ClientCapability> {
  const out = new Set<ClientCapability>();
  if (!header || header.length > 200) return out;
  for (const t of header.split(',')) {
    const token = t.trim().toLowerCase();
    if ((CLIENT_CAPABILITIES as readonly string[]).includes(token)) out.add(token as ClientCapability);
  }
  return out;
}

/** The capabilities a payment method needs from its client: payer fields to ask, a payment page to open. */
export function capabilitiesNeeded(v: { redirect: boolean; payer_fields: unknown[] }): ClientCapability[] {
  return [...(v.payer_fields.length > 0 ? (['payer_fields'] as const) : []), ...(v.redirect ? (['redirect'] as const) : [])];
}

export interface CheckoutInput {
  account_type: 'user' | 'organisation';
  account_id: string;
  plan: string;
  period: 'monthly' | 'yearly';
  method: string;
  phone: string;
  /** UUID v4 created by the client: a repeated checkout with the same id returns the same payment. */
  id?: string;
  /** Alternative to `id` (header Idempotency-Key): the payment id is derived from (user, key). */
  idempotency_key?: string;
  /** After 409 PAY-RECENT: details.payment_id, the recent payment the payer saw and confirms paying again. */
  confirm_repeat?: string;
  /** Asked only when the routed method declares `payer_fields` (card): normalised, sent to the aggregator, never stored (ADR-017 D8). */
  payer_name?: string;
  payer_email?: string;
  /** Capabilities the client declared (X-RF-Client-Capabilities); none by default. */
  capabilities?: ReadonlySet<ClientCapability>;
}

/** Statuses after which nothing can change the money flow without an operator (refund in progress or done). */
const REFUND_STATUSES = ['remboursement_en_cours', 'rembourse'];

/**
 * Payments whose money may still be taken (EF-ABO-01, PAY-OPEN): while one of them exists for a payer
 * (any plan: an account has one subscription), a new checkout is refused. Same list as the partial
 * unique index payments_open_payer_uq (migration 1761500000005), which makes the rule hold under
 * concurrent requests (checked against pg_indexes by test/payment-open-migration.e2e-spec.ts).
 */
export { OPEN_PAYMENT_STATUSES };

/** Inserts ignored without a readable open payment before answering 409 PAY-RETRY. */
const MAX_INSERT_ATTEMPTS = 3;

export type PaymentEventSource = 'webhook' | 'statut' | 'operateur' | 'client';
/** Refused events kept on the payment. An event from another connector is never written on it (log + counter). */
export type IgnoredReason = 'montant' | 'devise';
export type EventDetail = 'repeat_confirmed' | 'late_confirm_after_resolve';

/** Provider or operator event as shown to clients: no raw aggregator body (Q-WEB-03). */
export interface PaymentEvent {
  at: string;
  status: string;
  source: PaymentEventSource;
  /** Administration only: event received but not applied. */
  ignored?: true;
  /** Administration only: what the refused event carried (amount in minor units, null when unreadable; currency), for the audit of an amount refusal. */
  received?: { amount_minor: number | null; currency: string | null };
  reason?: IgnoredReason;
  detail?: EventDetail;
}

/** The amount and currency a refused event carried, as stored by `decide`; anything else is dropped. */
function receivedOf(v: unknown): { received?: { amount_minor: number | null; currency: string | null } } {
  if (!v || typeof v !== 'object') return {};
  const { amount_minor, currency } = v as { amount_minor?: unknown; currency?: unknown };
  return { received: { amount_minor: typeof amount_minor === 'number' && Number.isFinite(amount_minor) ? amount_minor : null, currency: typeof currency === 'string' ? currency.slice(0, 8) : null } };
}

const SOURCES: PaymentEventSource[] = ['webhook', 'statut', 'operateur', 'client'];
const REASONS: IgnoredReason[] = ['montant', 'devise'];
const DETAILS: EventDetail[] = ['repeat_confirmed', 'late_confirm_after_resolve'];

/**
 * Cleans the journal kept in payments.raw.events (webhook bodies may hold phone numbers or names).
 * `source` is the one written by our code when the event was recorded, never read from the body
 * (an event recorded before it existed shows "webhook"). The payer view leaves out refused events:
 * they never gave the payment its status; the administration sees them with the reason.
 */
export function paymentEvents(raw: unknown, view: 'payeur' | 'admin' = 'payeur'): PaymentEvent[] {
  const events = raw && typeof raw === 'object' ? (raw as { events?: unknown }).events : undefined;
  if (!Array.isArray(events)) return [];
  return events.flatMap((e): PaymentEvent[] => {
    if (!e || typeof e !== 'object') return [];
    const { at, status, source, ignored, reason, detail, received } = e as { at?: unknown; status?: unknown; source?: unknown; ignored?: unknown; reason?: unknown; detail?: unknown; received?: unknown };
    if (typeof at !== 'string' || typeof status !== 'string') return [];
    const src = SOURCES.includes(source as PaymentEventSource) ? (source as PaymentEventSource) : 'webhook';
    const det = DETAILS.includes(detail as EventDetail) ? { detail: detail as EventDetail } : {};
    if (ignored === true) {
      if (view === 'payeur') return [];
      return [{ at, status, source: src, ignored: true, ...(REASONS.includes(reason as IgnoredReason) ? { reason: reason as IgnoredReason } : {}), ...receivedOf(received), ...det }];
    }
    return [{ at, status, source: src, ...det }];
  });
}

/** PostgreSQL lock_not_available (lock_timeout reached), as raised by pg or wrapped by TypeORM. */
export function isLockTimeout(e: unknown): boolean {
  const err = e as { code?: string; driverError?: { code?: string } } | null;
  return err?.code === '55P03' || err?.driverError?.code === '55P03';
}

/** Payment id derived from (user, idempotency key): same key, same payment (RFC 9562 version 8 layout). */
export function idFromKey(userId: string, key: string): string {
  const h = createHash('sha256').update(`${userId}:${key}`).digest('hex');
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Grace of a paid subscription when the packs of its country carry no `entitlement_policy` (the value of the published policy, global.core). */
const DEFAULT_GRACE_DAYS = 7;

/** Longest text kept from a callback field: a reference or a status, never free text. */
const KEPT_TEXT_MAX = 200;

/**
 * Callback body reduced to the fields of `webhook.keep_fields` (ADR-017 D6, N13): everything else (name, email, phone...) is dropped before
 * storage. Only scalars are kept. No list (a connector of the providers file has none) = nothing kept.
 */
export function keepCallbackFields(body: unknown, keep: readonly string[]): Record<string, unknown> | null {
  if (!keep.length || body === null || typeof body !== 'object') return null;
  const out: Record<string, unknown> = {};
  for (const path of keep) {
    if (hasForbiddenSegment(path)) continue;
    const v = getPath(body, path);
    const scalar = typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v.length <= KEPT_TEXT_MAX);
    if (!scalar) continue;
    // Nested result: `data.id` is kept as { data: { id } }, like the callback.
    const parts = path.split('.');
    let at = out;
    for (const part of parts.slice(0, -1)) at = (at[part] ??= {}) as Record<string, unknown>;
    at[parts[parts.length - 1]] = v;
  }
  return Object.keys(out).length ? out : null;
}

/** Statuses in which a payment page may still be served to its payer; the sealed URL is purged when the payment leaves them. */
const REDIRECT_OPEN = ['initie', 'en_attente'];

/**
 * Outcome class of an initiation that failed (contract OutcomeClass), as the provider exposes it (`initiationStep`, X3): what the breaker
 * counts. A failure before any byte was written (DNS, TLS, guard: Q-PAY-24) is `indisponible`; an unknown answer is `inconnu`.
 */
export function outcomeOfFailure(e: unknown): OutcomeClass {
  return initiationStep(e, 0).outcome ?? 'inconnu';
}

/** Where a result comes from; written by our code into the payment journal. */
export interface ResultSource {
  source: PaymentEventSource;
  /** Required for provider events: the connector that sends them. */
  connector?: string;
  amount_minor?: number;
  currency?: string;
  /** Kept for audit in payments.raw, never shown. */
  body?: unknown;
  /** Applied only from this status (operator decision), 409 PAY-RESOLVE-STATUS otherwise. */
  expect_status?: string;
}

@Injectable()
export class BillingService implements OnApplicationBootstrap {
  private readonly logger = new Logger('Billing');

  constructor(
    private readonly ds: DataSource,
    private readonly params: ParamsService,
    private readonly entitlements: EntitlementsService,
    private readonly access: AccessService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    // No @Optional on the three below: missing, the application must not start (unit tests pass undefined explicitly).
    private readonly routing?: PaymentRoutingService,
    private readonly registry?: PaymentRegistry,
    /** Sealed box of S-01 (null without a usable keyring): seals the payment page URL kept for a replay. */
    @Inject(PAYMENT_SECRET_BOX) private readonly box?: SecretBox | null,
    /** Executor of the admin tests (I-07): it gets this service's `testCheckout` for the capped paid test (B-06). */
    @Optional() aggregatorTests?: AggregatorTestService,
  ) {
    aggregatorTests?.bindTestCheckout((input) => this.testCheckout(input));
    if (provider instanceof SimulatorPaymentProvider) {
      provider.onAutoConfirm = async (id) => {
        await this.applyResult({ payment_id: id, status: 'confirme' });
      };
    }
  }

  /** Routed method codes absent from every published country pack are reported at start-up (m12). */
  async onApplicationBootstrap(): Promise<void> {
    if (config().openapiExport) return;
    // Connector mode: something should route payments, in the providers file (`routing.payment`) or in the table of the database. On a first
    // deployment the table is empty while the aggregator is in the database (RB-13): the API STARTS, the checkout stays closed (422
    // PAY-SUSPENDED), the administration can write the table. An error log, the gauge `rf_payment_without_route` (alert PaymentWithoutRoute)
    // and the `warnings` of GET /admin/payment-routing say so. Only a real inconsistency refuses to start: the file routes a method to a
    // connector the file does not describe.
    let routed = this.provider.methods?.();
    if (config().paymentProvider === 'connector' && this.registry) {
      const snap = await this.registry.current();
      // Never loaded (generation -1: database unreachable at start-up): the codes are not known, nothing can be said about consistency.
      for (const [method, connector] of snap.generation === -1 ? [] : Object.entries(snap.fileRouting)) {
        if (!snap.current.has(connector) && !snap.knownCodes.has(connector)) {
          throw new Error(`PAYMENT_PROVIDER=connector : routing.payment.${method} designe le connecteur ${connector}, absent de PROVIDERS_CONFIG(_FILE) et de la base`);
        }
      }
      routed = [...new Set([...Object.keys(snap.fileRouting), ...snap.routes.map((r) => r.method)])];
      if (this.registry.noRoute(snap)) this.logger.error('ALERTE paiement sans route : ni routing.payment du fichier ni table de routage en base. Le checkout repond 422 PAY-SUSPENDED ; ecrire la table (PUT /v1/admin/payment-routing)');
    }
    if (!routed?.length) return;
    try {
      const packs = await this.params.publishedPacks();
      const known = new Set(packs.flatMap((p) => (p.doc.objects ?? []).filter((o) => o.kind === 'payment_method').map((o) => o.code)));
      const unknown = routed.filter((m) => !known.has(m));
      if (known.size && unknown.length) this.logger.warn(`routing.payment : moyens absents des packs pays publies : ${unknown.join(', ')}`);
    } catch (e) {
      this.logger.warn(`controle des moyens de paiement impossible : ${(e as Error).message}`);
    }
  }

  /**
   * Currency of a country (ISO 4217), from its published country pack (`currency`). Never a default
   * written in the code: null when no country pack gives one.
   */
  async countryCurrency(country: string): Promise<string | null> {
    const packs = await this.params.publishedPacks();
    const pack = packs
      .filter((p) => p.doc.level === 'pays' && p.doc.country === country && typeof p.doc.currency === 'string' && /^[A-Z]{3}$/.test(p.doc.currency))
      .at(-1);
    return pack?.doc.currency ?? null;
  }

  /**
   * Price of a subscription. Recorded without its currency: the currency of the account's country pack;
   * without one, no price (null) rather than an invented currency or an error on the whole answer.
   */
  private async subscriptionPrice(sub: Subscription): Promise<{ amount_minor: number; currency: string } | null> {
    if (sub.currency) return { amount_minor: Number(sub.price_minor), currency: sub.currency };
    const table = sub.account_type === 'organisation' ? 'organisations' : 'users';
    const rows: Array<{ country: string }> = await this.ds.query(`SELECT country FROM ${table} WHERE id = $1`, [sub.account_id]);
    const country = rows[0]?.country;
    const currency = country ? await this.countryCurrency(country) : null;
    if (!currency) {
      this.logger.warn(`abonnement ${sub.id} : prix sans devise et aucune devise pour le pays ${country ?? 'inconnu'} (price: null)`);
      return null;
    }
    return { amount_minor: Number(sub.price_minor), currency };
  }

  /**
   * Days of grace of a paid subscription: `entitlement_policy.grace_days` of the country packs (RG-ABO-01, ecart E4). A country whose packs carry no
   * policy keeps the former 7 days (the value of the published policy, Q-ESSAI-BB-08) and an error is logged: a payment must never lose its grace to a pack gap.
   */
  private async graceDays(country: string): Promise<number> {
    const policy = this.params.entitlementPolicy(await this.params.resolveBase(country));
    if (policy) return policy.grace_days;
    this.logger.error(`pays ${country} : aucun objet entitlement_policy dans les packs, delai de grace de ${DEFAULT_GRACE_DAYS} jours par defaut`);
    return DEFAULT_GRACE_DAYS;
  }

  /** Forgets the cached rights of a payer (activation, refund): called once the transaction has committed. */
  invalidateRights(p: Pick<Payment, 'payer_type' | 'payer_id'>): void {
    this.entitlements.invalidate(p.payer_type as 'user' | 'organisation', p.payer_id);
  }

  /** Country of a paying account (user or organisation). */
  private async accountCountry(type: 'user' | 'organisation', id: string): Promise<string> {
    const table = type === 'organisation' ? 'organisations' : 'users';
    const rows: Array<{ country: string | null }> = await this.ds.query(`SELECT country FROM ${table} WHERE id = $1`, [id]);
    if (!rows[0]) throw Errors.notFound(type === 'organisation' ? 'Organisation' : 'Compte');
    if (!rows[0].country) throw Errors.validation({ country: 'pays du compte inconnu' });
    return rows[0].country;
  }

  /** Country of an account for a view: like accountCountry, but an unknown account (a platform account asking for any id) gives null, never an error. */
  private async payerCountry(type: 'user' | 'organisation', id: string | undefined): Promise<string | null> {
    if (!id) return null;
    const rows: Array<{ country: string | null }> = await this.ds.query(`SELECT country FROM ${type === 'organisation' ? 'organisations' : 'users'} WHERE id = $1`, [id]);
    return rows[0]?.country ?? null;
  }

  private noCurrency(country: string) {
    return Errors.business('PAY-CURRENCY', `Aucune devise n’est paramétrée pour le pays ${country}.`, { country });
  }

  /** GET /plans: plans, prices (Money), features and quotas for a country. */
  async plans(country: string, capabilities: ReadonlySet<ClientCapability> = new Set()) {
    const r = await this.params.resolveBase(country);
    const prices = Object.values(r.objects).filter((o) => o.kind === 'plan_price');
    // Currency of the country pack; a pack without one but with prices uses the currency of its prices.
    const countryCurrency = (await this.countryCurrency(country)) ?? (prices.map((x) => x.currency).find((c) => typeof c === 'string') as string | undefined);
    if (!countryCurrency) throw this.noCurrency(country);
    // Only methods that can actually be paid: in connector mode, those with an active route for this country (ADR-017 D4), saying what
    // the payer must provide; otherwise (simulator) every method of the pack, which asks for nothing.
    const spec = this.connectorMode() ? await this.routing!.methodsFor(country) : null;
    const routed = spec ? spec.map((m) => m.code) : undefined;
    // A method that needs a capability the client does not declare is not offered (old clients never see the card, Q-PAY-33).
    const capable = (code: string) => {
      const m = spec?.find((x) => x.code === code);
      return !m || capabilitiesNeeded(m).every((c) => capabilities.has(c));
    };
    const methods = Object.values(r.objects)
      .filter((o) => o.kind === 'payment_method' && (!routed || routed.includes(o.code)) && capable(o.code))
      .map((o) => {
        const m = spec?.find((x) => x.code === o.code);
        const money = (v: number | undefined) => (v !== undefined && m?.limits.currency === countryCurrency ? { amount_minor: v, currency: countryCurrency } : null);
        return { code: o.code, label: o.label, payer_fields: m?.payer_fields ?? [], redirect: m?.redirect ?? false, min: money(m?.limits.min_amount_minor), max: money(m?.limits.max_amount_minor) };
      });
    // A plan retired from the packs (decouverte) is never offered (ADR-018, revue m-4): neither in `plans` nor in `data`.
    const plans = this.params.offeredPlans(r).map((p) => {
      const price = prices.find((x) => x.code === p.code) as { currency: string; monthly_minor: number; yearly_minor: number; note?: string } | undefined;
      const currency = price?.currency ?? countryCurrency;
      return {
        code: p.code,
        label: this.params.label(r, p.code),
        rank: p.rank,
        features: p.features,
        quotas: p.quotas,
        prices: {
          monthly: { amount_minor: price?.monthly_minor ?? 0, currency },
          yearly: { amount_minor: price?.yearly_minor ?? 0, currency },
          from: !!price?.note || p.code === 'structure', // Structure: per tranche of followed farmers (D-10)
        },
        purchasable: !!price,
        note: price?.note ?? null,
      };
    });
    // `data` mirrors `plans` in the shape used by the web client: price null = « sur devis ».
    const data = plans.map((p) => ({
      code: p.code,
      name: p.label,
      rank: p.rank,
      features: p.features,
      quotas: p.quotas,
      monthly: p.purchasable || p.rank === 0 ? p.prices.monthly : null,
      yearly: p.purchasable || p.rank === 0 ? p.prices.yearly : null,
      price: p.purchasable
        ? { monthly: p.prices.monthly, yearly: p.prices.yearly, from: p.prices.from }
        : p.rank === 0
          ? { monthly: { amount_minor: 0, currency: p.prices.monthly.currency }, yearly: { amount_minor: 0, currency: p.prices.monthly.currency }, from: false }
          : null,
    }));
    // Time zone of the business dates of the country, read from its pack (ENGINES.md §6; web request of 2026-11-13).
    // The trial of the country (object `trial` of the packs), null when the packs declare none: the public page shows its card from it, nothing in the web code.
    const t = this.params.trial(r);
    const trial = t ? { code: t.code, plan: t.plan, duration_days: t.duration_days, features: t.features, quotas: t.quotas, ...(t.label_key ? { label: this.params.label(r, t.label_key).replace('{{duration_days}}', String(t.duration_days)) } : {}) } : null;
    return { country, currency: countryCurrency, timezone: await this.params.countryTimezone(country), trial, data, plans, payment_methods: methods };
  }

  /** IANA time zone of a country, from its pack (business dates are dated there). */
  countryTimezone(country: string): Promise<string> {
    return this.params.countryTimezone(country);
  }

  /** Connector mode with the registry bound: routing, limits and breaker apply. The simulator (default) skips all of it. */
  private connectorMode(): boolean {
    return !!this.routing && config().paymentProvider === 'connector';
  }

  /**
   * Payer data the routed method asks for (X7/X8): required, normalised as the descriptor says (« Hélène N'Guessan » -> « Helene N Guessan »),
   * checked, and returned for the initiation ONLY. Fields the method does not ask for are dropped (minimisation); nothing is stored.
   */
  private payerFor(variant: ReturnType<RouteDecision['loaded']['methodVariant']>, input: CheckoutInput): InitiateExtra {
    const errors: Record<string, string> = {};
    const payer: Record<string, string> = {};
    for (const f of variant.payer_fields) {
      const given = f.name === 'payer_name' ? input.payer_name : input.payer_email;
      if (given === undefined || given === null || given === '') {
        errors[f.name] = 'requis pour ce moyen de paiement';
        continue;
      }
      const checked = checkPayerValue(f, given);
      if ('error' in checked) errors[f.name] = checked.error;
      else payer[f.name] = checked.value;
    }
    if (Object.keys(errors).length) throw Errors.validation(errors);
    return payer;
  }

  async checkout(user: AuthUser, input: CheckoutInput) {
    if (input.account_type === 'user') {
      if (input.account_id !== user.id && !hasPlatformRole(user)) throw Errors.forbidden('Vous ne pouvez payer que pour votre propre compte');
    } else {
      // 'read': a checkout on behalf of an organisation by `support` is a designed flow (audited as support, PAY-RECENT); it writes no farm, setting or role (Q-SEC-02).
      await this.access.assertOrgManager(user, input.account_id, 'read');
    }
    const repo = this.ds.getRepository(Payment);
    // Idempotent checkout (M6): a double tap on a slow network gives one payment and one USSD prompt.
    const keyId = input.idempotency_key ? idFromKey(user.id, input.idempotency_key) : undefined;
    // Both given: they must designate the same payment, otherwise the replay would depend on which one wins.
    if (input.id && keyId && input.id !== keyId) throw Errors.validation({ 'Idempotency-Key': 'incompatible avec id : envoyer l’un ou l’autre' });
    const id = input.id ?? keyId ?? randomUUID();
    // The replay is answered before the catalogue checks (S6): a « Réessayer » after a pack change (plan or
    // method withdrawn) must keep following the payment that may exist, not get a refusal.
    const known = await repo.findOne({ where: { id } });
    if (known) return this.replayCheckout(user, known, input, input.plan);
    // The catalogue (prices, currency, methods) of the paying account's country, never a coded country.
    const country = await this.accountCountry(input.account_type, input.account_id);
    // The method must EXIST for the country whatever the client can do: a client that cannot pay it is told PAY-CLIENT-CAPABILITY below, not "unavailable".
    const catalog = await this.plans(country, new Set(CLIENT_CAPABILITIES));
    const plan = catalog.plans.find((p) => p.code === input.plan);
    const refusal: Record<string, string> | null = !plan || !plan.purchasable ? { plan: 'formule non disponible à l’achat' } : !catalog.payment_methods.some((m) => m.code === input.method) ? { method: 'moyen de paiement non disponible' } : null;
    if (!plan || refusal) {
      // A concurrent request with the same id may have created the payment meanwhile: still a replay.
      const created = await repo.findOne({ where: { id } });
      if (created) return this.replayCheckout(user, created, input, input.plan);
      throw Errors.validation(refusal ?? { plan: 'formule non disponible à l’achat' });
    }
    const price = input.period === 'yearly' ? plan.prices.yearly : plan.prices.monthly;
    // Everything that needs no state of the payment is decided BEFORE the row exists (ADR-017 D4): halt, route, suspension, unavailability,
    // amount per transaction, breaker. A refused payment never exists, so PAY-OPEN cannot hold the payer. 422 PAY-SUSPENDED / PAY-LIMIT.
    let decision: RouteDecision | null = null;
    let payer: InitiateExtra | undefined;
    if (this.connectorMode()) {
      try {
        decision = await this.routing!.decide({ country, method: input.method, amountMinor: price.amount_minor, currency: price.currency, paymentId: id });
      } catch (e) {
        // The breaker is open because THIS payer's own request holds the half-open trial (a double tap with another id): he gets his
        // open payment (409 PAY-OPEN), the way to follow it, not "unavailable".
        if (e instanceof BreakerOpenRefusal) {
          const open = await this.openPayment(this.ds, input.account_type, input.account_id);
          if (open) throw this.payOpen(open);
        }
        throw e;
      }
      try {
        const variant = decision.loaded.methodVariant(input.method);
        // BEFORE any insertion and before the payer's fields are asked: a client that cannot pay this method is told so (Q-PAY-33).
        const missing = capabilitiesNeeded(variant).filter((c) => !input.capabilities?.has(c));
        if (missing.length) throw Errors.business('PAY-CLIENT-CAPABILITY', 'Ce moyen de paiement n’est pas disponible sur cette version de l’application.', { method: input.method, missing });
        payer = this.payerFor(variant, input);
      } catch (e) {
        await this.routing!.release(decision);
        throw e;
      }
    }
    // PAY-OPEN, then PAY-RECENT (PO decision 2026-11-13), checked at each try in the insert transaction under
    // a per-payer lock: concurrent checkouts of a payer are decided one after the other. The partial unique
    // index payments_open_payer_uq stays the last guard (two simultaneous checkouts give one payment).
    const labelOf = (code: string | null) => catalog.plans.find((p) => p.code === code)?.label ?? code ?? '';
    // A half-open breaker lets ONE payment through as the trial: if it ends before the call (replay, PAY-OPEN, refusal, a failed reread), the
    // trial goes back, ONCE, in the `finally` below (the lock is owned: only its token releases it). Entered BEFORE the reread (R-01 minor 1).
    let started = false;
    try {
      // The state is reread HERE, outside the transaction (a rebuild queries and decrypts); inside, the verdict reads the registry as just read.
      if (decision) await this.routing!.refreshState();
      for (let attempt = 0; ; attempt++) {
        const outcome = await this.ds.transaction(async (m): Promise<{ same?: Payment; created?: boolean; refused?: { code: 'limit' | 'suspended'; remaining?: number } }> => {
          // Another checkout of this payer holding the lock longer than 5 s: 409 PAY-RETRY, not a hanging request.
          await m.query(`SET LOCAL lock_timeout = '5s'`);
          await m.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`checkout:${input.account_type}:${input.account_id}`]).catch((e: unknown) => {
            if (isLockTimeout(e)) throw Errors.conflict('Un autre paiement de ce compte est en cours de traitement. Réessayez dans un instant.', { rule: 'PAY-RETRY' });
            throw e;
          });
          // Same id created by a concurrent request a moment ago: answered like a replay.
          const same = await m.getRepository(Payment).findOne({ where: { id } });
          if (same) return { same };
          const open = await this.openPayment(m, input.account_type, input.account_id);
          if (open) throw this.payOpen(open);
          const repeatOf = await this.recentGuard(m, input, labelOf);
          const r = await m
            .createQueryBuilder()
            .insert()
            .into(Payment)
            .values({
              id,
              payer_type: input.account_type,
              payer_id: input.account_id,
              purpose: 'abonnement',
              plan: plan.code,
              period: input.period === 'yearly' ? 'annuel' : 'mensuel',
              amount_minor: price.amount_minor,
              currency: price.currency,
              method: input.method,
              phone: input.phone,
              status: 'initie',
              created_by: user.id,
              // ADR-017 D4/D6: the connector the routing chose, its version and the country are written WITH the row, before any call.
              connector: decision?.connector ?? null,
              connector_version: decision?.version ?? null,
              country,
              ...(repeatOf ? { raw: { events: [{ at: new Date().toISOString(), status: 'initie', source: 'client', detail: 'repeat_confirmed' }] } } : {}),
            })
            .orIgnore()
            .returning('id')
            .execute();
          const created = r.raw.length > 0;
          if (created && decision) {
            // The state may have changed since the decision (halt, suspension): the payment then ends `echoue` (suspended), no call.
            if (!this.routing!.admissibleNow(decision, input.method)) {
              await this.endWithoutCall(m, id, 'suspended');
              return { created, refused: { code: 'suspended' } };
            }
            // Daily cap (X12) under the advisory lock of the connector and day: over it, the payment ends `echoue` (limit), same transaction.
            const cap = await this.routing!.reserveDaily(m, decision, { id, amountMinor: price.amount_minor, currency: price.currency });
            if (!cap.ok) {
              await this.endWithoutCall(m, id, 'limit');
              return { created, refused: { code: 'limit', remaining: cap.remaining } };
            }
          }
          // The payer's confirmation is journaled with the payment, in the same transaction.
          if (created && repeatOf) {
            const role = await this.payerRole(user, input);
            await this.audit(m, id, 'checkout_repeat_confirmed', user, { recent_payment_id: repeatOf.id, plan: repeatOf.plan, paid_at: repeatOf.paid_at, new_plan: plan.code }, role);
          }
          return { created };
        });
        if (outcome.same) return this.replayCheckout(user, outcome.same, input, input.plan);
        if (outcome.refused) {
          if (outcome.refused.code === 'limit') throw this.routing!.dailyLimitError(input.method, outcome.refused.remaining ?? 0, price.currency, decision!.limits);
          throw this.routing!.suspendedError(input.method);
        }
        if (outcome.created) break;
        // Insert ignored by the index: another subscription payment of this payer is open (EF-ABO-01).
        const open = await this.openPayment(this.ds, input.account_type, input.account_id);
        if (open) throw this.payOpen(open);
        // The open payment ended between the insert and the read: tried again, then a clean 409.
        if (attempt >= MAX_INSERT_ATTEMPTS - 1) {
          this.logger.warn(`checkout ${id}: insertion ignoree ${MAX_INSERT_ATTEMPTS} fois sans paiement ouvert lisible`);
          throw Errors.conflict('Un autre paiement de ce compte vient de changer d’état. Réessayez dans un instant.', { rule: 'PAY-RETRY' });
        }
      }
      // The connector was recorded with the row, before the call: a webhook faster than the HTTP answer is accepted.
      const payment = (await repo.findOne({ where: { id } }))!;
      let init: Awaited<ReturnType<PaymentProvider['initiate']>>;
      // From here the outcome of the call resolves the breaker (record); before, a half-open trial must be given back.
      started = true;
      try {
        // The connector and version recorded with the row (N10): no second routing at the call. Payer data and the delay budget go as `extra`.
        init = await this.provider.initiate(
          payment,
          payment.connector ? { connector: payment.connector, version: payment.connector_version } : undefined,
          { ...(payer ?? {}), ...(decision ? { budget_ms: decision.budgetMs } : {}) },
        );
      } catch (e) {
        const known = e instanceof PaymentProviderError;
        const code = known ? e.code : (e as Error).name === 'TimeoutError' ? 'timeout' : 'network';
        const connector = known && e.connector ? { connector: e.connector } : {};
        const outcomeClass = outcomeOfFailure(e);
        if (decision) await this.routing!.record(decision, outcomeClass);
        this.logger.warn(`payment ${payment.id}: initiation failed (${code}) ${(e as Error).name}`);
        if (known && e.definitive) {
          // Explicit refusal by the aggregator: nothing can have been debited.
          await this.settle(id, { status: 'echoue' }, { error_code: code, outcome: outcomeClass }, connector.connector);
          throw Errors.business('PAY-INIT', 'Le paiement n’a pas pu être lancé. Réessayez dans quelques minutes.', { payment_id: payment.id, error_code: code });
        }
        // Unknown outcome (timeout, network, 5xx): the payer may still validate the request on the phone.
        // The payment stays pending so that a later confirmation (webhook or status query) is applied, never lost.
        await this.settle(id, { status: 'en_attente' }, { error_code: code, outcome: outcomeClass }, connector.connector);
        throw Errors.business('PAY-PENDING', 'Paiement en cours de vérification. Ne relancez pas : vous serez prévenu dès sa confirmation.', {
          payment_id: payment.id,
          status: 'en_attente',
          error_code: code,
        });
      }
      if (decision) await this.routing!.record(decision, 'accepte');
      await this.settle(
        id,
        { status: 'en_attente', provider_ref: init.provider_ref },
        { ussd_push: init.ussd_push, outcome: 'accepte', ...this.sealedRedirect(id, init.redirect_url) },
        init.connector,
      );
      return {
        payment_id: payment.id,
        status: 'initie' as const,
        ussd_push: init.ussd_push,
        ...(init.redirect_url ? { redirect_url: init.redirect_url } : {}),
        amount: { amount_minor: Number(payment.amount_minor), currency: payment.currency },
        provider_ref: init.provider_ref,
      };
    } finally {
      if (!started && decision) await this.routing!.release(decision);
    }
  }

  /**
   * Capped test payment of an administrator (`paiement_plafonne`, I-07, B-06): a REAL payment with `purpose = 'test'` (no subscription, no
   * entitlement, see `applyResult`), initiated by the very provider of the checkout with the connector and the version under test (approved or
   * active: the routing table does not apply, the version is named). The amount cap of the mode was checked by the executor; the daily cap
   * counts these payments (Q-PAY-31). The outcome does not feed the breaker (a test is not traffic). Idempotent by id: a retried test is the same
   * payment, the aggregator is not called again.
   */
  async testCheckout(i: TestCheckoutInput): Promise<TestCheckoutResult> {
    if (!this.connectorMode()) throw Errors.business('PAY-AGG-TEST-KIND', 'Le paiement de test n’existe qu’en mode connecteur');
    const repo = this.ds.getRepository(Payment);
    // m-6: the payment row (id = test id) IS the reservation, committed BEFORE any call to the aggregator. Whoever finds it gets 409
    // PAY-AGG-TEST-IN-PROGRESS, never a second call: the executor answers the stored report when there is one (it looks first), and a report is
    // never rebuilt from the payment (a synthetic step would not say what the real initiation said: a timeout is not `accepte`).
    const inFlight = (): AppError =>
      Errors.conflict('Ce paiement de test est en cours. Relancez dans quelques secondes pour lire son résultat.', { rule: 'PAY-AGG-TEST-IN-PROGRESS', payment_id: i.id });
    const sameTest = (p: Payment): boolean => p.purpose === 'test' && p.created_by === i.actor_id;
    const known = await repo.findOne({ where: { id: i.id } });
    if (known) {
      if (!sameTest(known)) throw Errors.conflict('Cet identifiant est déjà utilisé', { rule: 'PAY-IDEMPOTENCY' });
      // Long after it began (well beyond the initiation budget) and out of `initie` (settled, or taken over by the status poll after a crash):
      // the report was never written. Its step is read back from the payment, answered and never recorded. Otherwise the run is live: 409.
      if (known.status !== 'initie' && Date.now() - new Date(known.created_at).getTime() > TEST_REPORT_GRACE_MS) {
        return { payment_id: known.id, status: known.status, step: storedInitiationStep(known.raw as { outcome?: unknown; error_code?: unknown } | null), replayed: true, ran_at: new Date(known.created_at) };
      }
      throw inFlight();
    }
    // The registry as of NOW, rebuilt: a draft, a submission or an approval does not change the generation, so a code created a second ago
    // would not be known to the provider yet.
    await this.registry?.reload();
    // Same gates as a real payment naming its aggregator: global halt, suspended or unavailable aggregator, open breaker (422 PAY-SUSPENDED).
    await this.routing?.assertTestAdmissible(i.code);
    const limits = (await this.routing?.limitsOfVersion(i.code, i.version, i.method)) ?? {};
    // The daily cap (X12) counts THIS test too, under the advisory lock of the connector and day, in the insert transaction, as the checkout does:
    // over it the test payment ends `echoue` (limit) and the answer is 422 PAY-LIMIT with what is left (BE-A02-16, Q-PAY-34).
    const cap = await this.ds.transaction(async (m) => {
      await m.getRepository(Payment).insert({
        id: i.id, payer_type: 'user', payer_id: i.actor_id, purpose: 'test', plan: null, period: null, amount_minor: i.amount_minor, currency: i.currency,
        method: i.method, phone: i.phone, status: 'initie', created_by: i.actor_id, connector: i.code, connector_version: i.version, country: i.country,
      });
      // An open payment on a version that is not in service: every instance must keep that version loaded to verify its callback (D5), and it
      // only does so when it REBUILDS, which the generation triggers within 2 s.
      await m.query(`UPDATE payment_config_state SET generation = generation + 1`);
      const r = this.routing ? await this.routing.reserveDaily(m, { connector: i.code, limits }, { id: i.id, amountMinor: i.amount_minor, currency: i.currency }) : ({ ok: true } as const);
      if (!r.ok) await this.endWithoutCall(m, i.id, 'limit');
      return r;
    }).catch(async (e: unknown) => {
      // m-6: a simultaneous request with the same id inserted first (primary key). Its transaction is committed (the insert waited for it):
      // nothing of this one was written, so the daily cap counts the test once, and only the winner calls the aggregator.
      const err = e as { code?: string; constraint?: string };
      if (err.code !== '23505' || err.constraint !== 'payments_pkey') throw e;
      const winner = await repo.findOne({ where: { id: i.id } });
      if (!winner || !sameTest(winner)) throw Errors.conflict('Cet identifiant est déjà utilisé', { rule: 'PAY-IDEMPOTENCY' });
      throw inFlight();
    });
    if (!cap.ok) throw this.routing!.dailyLimitError(i.method, cap.remaining, i.currency, limits);
    // This instance sees it at once (its registry now holds the open payment's version).
    await this.registry?.reload();
    const payment = (await repo.findOne({ where: { id: i.id } }))!;
    const started = Date.now();
    let init: Awaited<ReturnType<PaymentProvider['initiate']>> | null = null;
    let failure: unknown = null;
    try {
      init = await this.provider.initiate(payment, { connector: i.code, version: i.version }, {});
    } catch (e) {
      failure = e;
    }
    const step = initiationStep(failure, Date.now() - started);
    if (init) {
      await this.settle(i.id, { status: 'en_attente', provider_ref: init.provider_ref }, { ussd_push: init.ussd_push, outcome: 'accepte', ...this.sealedRedirect(i.id, init.redirect_url) }, init.connector);
      return { payment_id: i.id, status: 'en_attente', step };
    }
    const typed = failure instanceof PaymentProviderError ? failure : null;
    const definitive = typed?.definitive === true;
    const code = typed ? typed.code : (failure as Error | null)?.name === 'TimeoutError' ? 'timeout' : 'network';
    this.logger.warn(`payment ${i.id} (test): initiation failed (${code})`);
    // Sure refusal: nothing was debited. Otherwise the payer may still validate on the phone: the payment stays pending for the status poll.
    await this.settle(i.id, { status: definitive ? 'echoue' : 'en_attente' }, { error_code: code, outcome: outcomeOfFailure(failure) }, i.code);
    return { payment_id: i.id, status: definitive ? 'echoue' : 'en_attente', step };
  }

  private payOpen(open: Payment) {
    return Errors.conflict('Un paiement d’abonnement est déjà en cours pour ce compte. Validez-le sur votre téléphone ou attendez son issue.', {
      rule: 'PAY-OPEN',
      payment_id: open.id,
      status: open.status,
      plan: open.plan,
    });
  }

  /**
   * PAY-RECENT: the most recent subscription payment of the payer confirmed within the window (database
   * clock). Paying again needs `confirm_repeat` = that payment's id, i.e. the payment shown to the payer;
   * a confirmation of an older payment gets a new 409 with the current one. Without a recent payment,
   * `confirm_repeat` is ignored. Returns the payment the new one repeats, or null.
   */
  private async recentGuard(m: EntityManager, input: CheckoutInput, labelOf: (code: string | null) => string) {
    const minutes = config().paymentRecentGuardMin;
    if (minutes <= 0) return null;
    const rows: Array<{ id: string; plan: string | null; paid_at: Date; ago_min: number }> = await m.query(
      `SELECT id, plan, paid_at, floor(extract(epoch FROM now() - paid_at) / 60)::int AS ago_min FROM payments
        WHERE payer_type = $1 AND payer_id = $2 AND purpose = 'abonnement' AND status = 'confirme'
          AND paid_at > now() - make_interval(mins => $3)
        ORDER BY paid_at DESC LIMIT 1`,
      [input.account_type, input.account_id, minutes],
    );
    const recent = rows[0];
    if (!recent) return null;
    if (input.confirm_repeat?.toLowerCase() === recent.id.toLowerCase()) return recent;
    throw Errors.conflict(`Vous avez déjà payé la formule ${labelOf(recent.plan)} il y a ${Math.max(1, recent.ago_min)} min. Confirmez pour payer encore.`, {
      rule: 'PAY-RECENT',
      payment_id: recent.id,
      plan: recent.plan,
      paid_at: new Date(recent.paid_at).toISOString(),
    });
  }

  /**
   * Who confirmed paying again, for the audit: the payer, a manager member of the organisation, or else
   * the platform roles of the account that paid for someone (support, administrator).
   */
  private async payerRole(user: AuthUser, input: CheckoutInput): Promise<string> {
    const platform = user.platform_roles.join(',');
    if (input.account_type === 'user') return input.account_id === user.id ? 'payeur' : platform || 'payeur';
    const membership = await this.access.membership(user, input.account_id);
    if (membership && ORG_MANAGER_ROLES.includes(membership.role)) return 'gestionnaire_org';
    return platform || 'gestionnaire_org';
  }

  /** Journal entry in audit_log; `user` null = the system. */
  private async audit(m: EntityManager, paymentId: string, action: string, user: AuthUser | null, diff: Record<string, unknown>, role?: string): Promise<void> {
    await m.query(`INSERT INTO audit_log (entity, entity_id, action, actor_id, actor_role, diff) VALUES ('payments', $1, $2, $3, $4, $5)`, [
      paymentId,
      action,
      user?.id ?? null,
      role ?? (user ? user.platform_roles.join(',') : 'systeme'),
      JSON.stringify(diff),
    ]);
  }

  /** Events from another connector than the payment's, refused without writing on the payment (per connector). */
  private readonly foreignEvents = new Map<string, number>();

  foreignEventCounts(): Record<string, number> {
    return Object.fromEntries(this.foreignEvents);
  }

  /** Open subscription payment of a payer, whatever the plan (at most one: partial unique index). */
  private openPayment(m: EntityManager | DataSource, payerType: string, payerId: string): Promise<Payment | null> {
    return m
      .getRepository(Payment)
      .createQueryBuilder('p')
      .where('p.payer_type = :payerType AND p.payer_id = :payerId AND p.purpose = :purpose AND p.status IN (:...open)', {
        payerType,
        payerId,
        purpose: 'abonnement',
        open: OPEN_PAYMENT_STATUSES,
      })
      .orderBy('p.created_at', 'DESC')
      .getOne();
  }

  /**
   * Records the outcome of the initiation. The status changes only while the payment is still
   * "initie" (a confirmation that arrived during the call is never overwritten); the aggregator
   * reference and `raw` are always kept (m5), `raw` merged, not replaced.
   */
  private async settle(id: string, set: { status?: string; provider_ref?: string }, raw: Record<string, unknown>, connector?: string): Promise<void> {
    // `payments.connector` (ADR-017 D6, m5) is written by the insert; here it is only completed when it was empty (simulator, legacy row),
    // never changed: a payment stays with the connector that initiated it.
    // The sealed payment page is written only while the payment is still open: a fast callback that closed it meanwhile must not get a URL
    // back (conditional merge, evaluated on the row at the time of the update).
    const { redirect_enc: sealed, ...rest } = raw;
    await this.ds.query(
      `UPDATE payments SET status = CASE WHEN status = 'initie' THEN COALESCE($2, status) ELSE status END,
              provider_ref = COALESCE(provider_ref, $3), connector = COALESCE(connector, $5),
              raw = raw || $4::jsonb || CASE WHEN status IN ('initie', 'en_attente') THEN $6::jsonb ELSE '{}'::jsonb END, updated_at = now()
        WHERE id = $1`,
      [id, set.status ?? null, set.provider_ref ?? null, JSON.stringify(rest), connector ?? null, JSON.stringify(sealed ? { redirect_enc: sealed } : {})],
    );
  }

  /** A payment refused after its insertion (cap, state changed): `echoue`, never `initie`, in the caller's transaction. */
  private async endWithoutCall(m: EntityManager, id: string, code: 'limit' | 'suspended'): Promise<void> {
    await m.query(`UPDATE payments SET status = 'echoue', raw = raw || $2::jsonb, updated_at = now() WHERE id = $1`, [id, JSON.stringify({ error_code: code, outcome: 'refus_sur' })]);
  }

  /**
   * Answer to a repeated checkout: same payment, same outcome, the aggregator is not called again.
   * The id belongs to its creator and to one set of parameters (409 PAY-IDEMPOTENCY otherwise; 404 for a user
   * not allowed to read the payment: neither status, reference nor payer is revealed, only that a known id
   * exists stays perceptible, acceptable with UUID v4 ids).
   */
  private async replayCheckout(user: AuthUser, p: Payment, input: CheckoutInput, plan: string) {
    if (p.created_by !== user.id) {
      // Someone else's id. A user allowed to read that payment (GET /payments/:id: payer, co-manager of the
      // paying organisation, platform) gets PAY-IDEMPOTENCY; anyone else 404: neither status, reference nor
      // payer is revealed (that a known id exists stays perceptible, acceptable with UUID v4 ids).
      if (await this.canRead(user, p)) throw Errors.conflict('Identifiant de paiement déjà utilisé pour une autre demande', { rule: 'PAY-IDEMPOTENCY' });
      throw Errors.notFound('Paiement');
    }
    const period = input.period === 'yearly' ? 'annuel' : 'mensuel';
    const same =
      p.payer_type === input.account_type && p.payer_id === input.account_id && p.plan === plan && p.period === period && p.method === input.method && p.phone === input.phone;
    if (!same) throw Errors.conflict('Identifiant de paiement déjà utilisé pour une autre demande', { rule: 'PAY-IDEMPOTENCY' });
    const raw = (p.raw ?? {}) as { error_code?: string; ussd_push?: boolean; redirect_enc?: { kid: string; envelope: string } };
    if (p.status === 'echoue' && raw.error_code === 'limit') throw Errors.business('PAY-LIMIT', 'Ce montant n’est pas accepté pour ce moyen de paiement.', { method: p.method, replayed: true });
    if (p.status === 'echoue' && raw.error_code === 'suspended') throw Errors.business('PAY-SUSPENDED', 'Le paiement est momentanément indisponible. Réessayez plus tard.', { method: p.method, replayed: true });
    if (p.status === 'echoue') {
      throw Errors.business('PAY-INIT', 'Le paiement n’a pas pu être lancé. Réessayez dans quelques minutes.', { payment_id: p.id, error_code: raw.error_code ?? null, replayed: true });
    }
    if (!p.provider_ref && raw.error_code && p.status !== 'confirme') {
      throw Errors.business('PAY-PENDING', 'Paiement en cours de vérification. Ne relancez pas : vous serez prévenu dès sa confirmation.', {
        payment_id: p.id,
        status: p.status,
        error_code: raw.error_code,
        replayed: true,
      });
    }
    return {
      payment_id: p.id,
      status: ['initie', 'en_attente'].includes(p.status) ? ('initie' as const) : p.status,
      ussd_push: raw.ussd_push ?? true,
      // The full page URL (its query carries the session token) is served again ONLY to the creator, while the payment is open: the
      // initiation is never run twice.
      ...this.openRedirect(p, raw.redirect_enc),
      amount: { amount_minor: Number(p.amount_minor), currency: p.currency },
      provider_ref: p.provider_ref,
      replayed: true,
    };
  }

  /** Same rule as GET /payments/:id: creator, payer, platform role, or manager of the paying organisation. */
  private async canRead(user: AuthUser, p: Payment): Promise<boolean> {
    if (p.created_by === user.id || p.payer_id === user.id || hasPlatformRole(user)) return true;
    if (p.payer_type !== 'organisation') return false;
    if (hasPlatformRole(user, 'support')) return true;
    const m = await this.access.membership(user, p.payer_id);
    return !!m && ORG_MANAGER_ROLES.includes(m.role);
  }

  async getPayment(user: AuthUser, id: string) {
    const p = await this.ds.getRepository(Payment).findOne({ where: { id } });
    if (!p) throw Errors.notFound('Paiement');
    if (p.created_by !== user.id && p.payer_id !== user.id && !hasPlatformRole(user)) {
      if (p.payer_type !== 'organisation') throw Errors.forbidden();
      await this.access.assertOrgManager(user, p.payer_id, 'read');
    }
    return this.serialize(p);
  }

  /** Payment view; `admin` adds the refused provider events to the journal. */
  serialize(p: Payment, view: 'payeur' | 'admin' = 'payeur') {
    return {
      id: p.id,
      status: p.status,
      purpose: p.purpose,
      plan: p.plan,
      period: p.period,
      amount: { amount_minor: Number(p.amount_minor), currency: p.currency },
      method: p.method,
      provider_ref: p.provider_ref,
      paid_at: p.paid_at,
      created_at: p.created_at,
      events: paymentEvents(p.raw, view),
    };
  }

  /** Verifies the aggregator HMAC (hex SHA-256 of the raw body) in X-Signature. */
  verifySignature(rawBody: Buffer | undefined, signature: string | undefined): boolean {
    if (!rawBody || !signature) return false;
    const expected = createHmac('sha256', config().paymentWebhookSecret).update(rawBody).digest('hex');
    const given = signature.replace(/^sha256=/, '');
    if (given.length !== expected.length) return false;
    return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  }

  /**
   * Applies a provider result (webhook, status query, simulator, dev endpoint) or an operator decision.
   * Idempotent and safe under concurrent webhooks (row lock). A confirmation always wins over a failure:
   * money taken must give the subscription. With `from`, the event is journaled with the source given
   * here by our code; a provider event must come from the connector that initiated the payment and,
   * when given, carry the same amount and currency, otherwise it is journaled as ignored (with its
   * reason) and not applied. `expect_status`: applied only from that status (409 otherwise).
   */
  async applyResult(
    input: { payment_id?: string; provider_ref?: string; status: string; fees_minor?: number },
    from?: ResultSource,
    /** Runs in the same transaction once the result is applied (e.g. the operator's audit entry). */
    within?: (m: EntityManager, p: Payment) => Promise<void>,
  ) {
    if (!input.payment_id && !input.provider_ref) throw Errors.notFound('Paiement');
    const ok = ['confirme', 'success', 'successful', 'paid'].includes(input.status.toLowerCase());
    const warnings: string[] = [];
    // The connector's `keep_fields` are read from the registry (a read at most every 2 s): loaded here, used synchronously below.
    if (from && from.source !== 'operateur') await this.registry?.current();
    try {
      const { p } = await this.ds.transaction(async (m) => {
        const result = await this.decide(m, input, ok, warnings, from);
        if (within && !result.refused) await within(m, result.p);
        return result;
      });
      // After the COMMIT: the rights of the payer changed (activation, refund): the 60 s cache is forgotten (ADR-018).
      this.invalidateRights(p);
      return this.serialize(p);
    } finally {
      warnings.forEach((w) => this.logger.warn(w));
    }
  }

  private async decide(
    m: EntityManager,
    input: { payment_id?: string; provider_ref?: string; status: string; fees_minor?: number },
    ok: boolean,
    warnings: string[],
    from?: ResultSource,
  ): Promise<{ p: Payment; refused: IgnoredReason | null }> {
    const repo = m.getRepository(Payment);
    const provider = from && from.source !== 'operateur';
    const q = repo.createQueryBuilder('p').setLock('pessimistic_write');
    if (input.payment_id) q.where('p.id = :id', { id: input.payment_id });
    else {
      q.where('p.provider_ref = :ref', { ref: input.provider_ref });
      // An aggregator reference is only looked up among the payments of the connector that sends it (column, index payments_connector_ref_idx).
      if (provider) q.andWhere(`p.connector = :connector`, { connector: from.connector ?? '' });
    }
    const found = await q.getOne();
    if (!found) throw Errors.notFound('Paiement');
    if (from?.expect_status && found.status !== from.expect_status) {
      throw Errors.conflict(`Ce paiement n’est plus « ${from.expect_status} ».`, { rule: 'PAY-RESOLVE-STATUS', status: found.status });
    }
    const raw = (found.raw ?? {}) as { events?: unknown[]; resolved?: { outcome?: string } };
    // A payment of an older row may only carry `raw.connector`; one with neither accepts any sender (the amount check below still applies).
    const owner = found.connector ?? (typeof (found.raw as { connector?: unknown } | null)?.connector === 'string' ? (found.raw as { connector: string }).connector : null);
    if (provider && owner !== null && from.connector !== undefined && owner !== from.connector) {
      // Another connector: nothing is written on the payment (its journal cannot be flooded); log + counter.
      const n = (this.foreignEvents.get(from.connector ?? '') ?? 0) + 1;
      this.foreignEvents.set(from.connector ?? '', n);
      warnings.push(`payment ${found.id}: ${input.status} de ${from.connector ?? '?'} refuse (connecteur different, ${n} depuis le demarrage)`);
      throw Errors.notFound('Paiement');
    }
    let event: Record<string, unknown> | null = null;
    if (from) {
      let ignored: IgnoredReason | null = null;
      if (ok && from.amount_minor !== undefined && from.amount_minor !== Number(found.amount_minor)) ignored = 'montant';
      else if (ok && from.currency !== undefined && from.currency !== found.currency) ignored = 'devise';
      const events = Array.isArray(raw.events) ? raw.events : [];
      // Provider events keep only the `keep_fields` of the connector (N13): names, emails and phones never reach `raw`. Our own events carry what we wrote.
      const body = from.source === 'operateur' || from.source === 'client' || isKept(from.body) ? (from.body ?? null) : keepCallbackFields(from.body, this.keepFieldsOf(found, from));
      event = { at: new Date().toISOString(), status: input.status, source: from.source, ...(ignored ? { ignored: true, reason: ignored, received: { amount_minor: from.amount_minor !== undefined && Number.isFinite(from.amount_minor) ? from.amount_minor : null, currency: from.currency ?? null } } : {}), body };
      found.raw = { ...found.raw, events: [...events, event].slice(-20) };
      // An operator decision is remembered: a later provider confirmation must be reviewed.
      if (from.source === 'operateur') found.raw = { ...found.raw, resolved: { outcome: ok ? 'confirme' : 'echoue', at: event.at } };
      if (ignored) {
        await repo.save(found);
        warnings.push(`payment ${found.id}: ${input.status} de ${from.connector ?? from.source} ignore (${ignored})`);
        return { p: found, refused: ignored };
      }
    }
    if (REFUND_STATUSES.includes(found.status)) {
      // Refunded money: a late provider event never re-activates nor fails it; the operator decides.
      warnings.push(`payment ${found.id}: ${input.status} recu pendant ou apres remboursement (ignore)`);
      if (from) await repo.save(found);
      return { p: found, refused: null };
    }
    if (found.status === 'confirme') {
      if (!ok) warnings.push(`payment ${found.id}: echec recu apres confirmation (ignore)`);
      if (from) await repo.save(found);
      return { p: found, refused: null };
    }
    if (!ok) {
      found.status = 'echoue';
      this.purgeRedirect(found);
      await repo.save(found);
      return { p: found, refused: null };
    }
    if (found.status === 'echoue') warnings.push(`payment ${found.id}: confirmation tardive apres echec, abonnement active`);
    if (found.status === 'echoue' && raw.resolved?.outcome === 'echoue') {
      // The operator had decided "echoue": the money arrived after all. Activated (a confirmation always
      // wins) but flagged for review, and journaled.
      found.raw = { ...found.raw, needs_review: true };
      if (event) event.detail = 'late_confirm_after_resolve';
      await this.audit(m, found.id, 'late_confirm_after_resolve', null, { resolved: raw.resolved, source: from?.source ?? 'webhook', connector: from?.connector ?? null });
      warnings.push(`payment ${found.id}: confirmation apres decision operateur "echoue" : a revoir (needs_review)`);
    }
    found.status = 'confirme';
    this.purgeRedirect(found);
    found.paid_at = new Date();
    found.fees_minor = input.fees_minor ?? null;
    if (found.purpose === 'test') {
      // A test payment (task I-07, `paiement_plafonne`) goes the whole way of a payment EXCEPT the rights: no subscription, no entitlement.
      await repo.save(found);
      this.logger.log(`payment ${found.id} (test) confirme : aucun droit active`);
      return { p: found, refused: null };
    }
    const sub = await this.activate(m.getRepository(Subscription), found);
    found.subscription_id = sub.id;
    await repo.save(found);
    this.logger.log(`payment ${found.id} confirmed → ${found.payer_type}:${found.payer_id} ${found.plan}`);
    return { p: found, refused: null };
  }

  /**
   * The payment page URL sealed with the box of S-01 (AAD: the payment id, then the key id of the wrap), to be shown again at a replay. Never
   * logged. Without a usable keyring nothing is kept (the payer who lost the page starts again once the payment ends).
   */
  private sealedRedirect(paymentId: string, url: string | undefined): { redirect_enc?: { kid: string; envelope: string } } {
    if (!url || !this.box) return {};
    try {
      const sealed = this.box.seal({ aggregatorId: paymentId, name: 'redirect_url', generation: 1 }, url);
      return { redirect_enc: { kid: sealed.kid, envelope: sealed.envelope } };
    } catch (e) {
      this.logger.warn(`payment ${paymentId}: page de paiement non conservee (${(e as Error).name})`);
      return {};
    }
  }

  private openRedirect(p: Payment, enc: { kid: string; envelope: string } | undefined): { redirect_url?: string } {
    if (!enc || !this.box || !REDIRECT_OPEN.includes(p.status)) return {};
    try {
      return { redirect_url: this.box.open({ aggregatorId: p.id, name: 'redirect_url', generation: 1 }, enc) };
    } catch (e) {
      this.logger.warn(`payment ${p.id}: page de paiement illisible (${(e as Error).name})`);
      return {};
    }
  }

  /** The sealed page URL leaves the payment as soon as it is no longer open. */
  private purgeRedirect(p: Payment): void {
    if (p.raw && 'redirect_enc' in p.raw) {
      const raw = { ...p.raw };
      delete raw.redirect_enc;
      p.raw = raw;
    }
  }

  /** `webhook.keep_fields` of the connector that sent the event, in the version of the payment; none = nothing is kept. */
  private keepFieldsOf(p: Payment, from: ResultSource): readonly string[] {
    const name = from.connector ?? p.connector;
    return name ? (this.registry?.peek(name, p.connector_version)?.keepFields ?? []) : [];
  }

  /**
   * What a refund does to the subscription (Q-PAY-29), IN the transaction that makes the payment `rembourse`:
   *  - `droits_gardes`: the commercial gesture (`keep`), nothing changes;
   *  - `sans_objet`: not a subscription payment, or no subscription;
   *  - `a_verifier`: the subscription carries another plan than the payment (changed since) or has no end: nothing is subtracted;
   *  - `droits_retires_jusqu_au` / `retour_gratuit` (audit action `droits_retires`): the paid period is subtracted from `expires_at`; still in the future: a new grace (usual delay); nothing left: the
   *    subscription ends NOW without grace and the account is back on the free plan (data kept, read-only, RG-ABO-01). A payment made DURING the trial
   *    (its period started at the end of the trial): what is left is the trial itself, given back as it was (status essai, its end, no grace: BB-06 a).
   * The trail is `audit_log` (entity subscription): `droits_retires` or `droits_gardes`.
   */
  async refundEffectOnSubscription(m: EntityManager, p: Payment, keep: { keep: boolean; reason?: string | null }, actor: AuthUser | null, now = new Date()): Promise<SubscriptionEffect> {
    const none: SubscriptionEffect = { kind: 'sans_objet', subscription_id: null, expires_before: null, expires_after: null, rights_until: null, plan_after: null, reason: null };
    if (p.purpose !== 'abonnement') return none;
    const repo = m.getRepository(Subscription);
    const sub = await repo.findOne({ where: { account_type: p.payer_type, account_id: p.payer_id }, lock: { mode: 'pessimistic_write' } });
    if (!sub) return none;
    const before = sub.expires_at;
    const audit = (action: 'droits_retires' | 'droits_gardes', diff: Record<string, unknown>) =>
      m.query(`INSERT INTO audit_log (entity, entity_id, action, actor_id, actor_role, diff) VALUES ('subscription', $1, $2, $3, $4, $5)`, [
        sub.id, action, actor?.id ?? null, actor ? actor.platform_roles.join(',') : 'systeme', JSON.stringify(diff),
      ]);
    if (keep.keep) {
      await audit('droits_gardes', { payment_id: p.id, reason: keep.reason ?? null });
      return { kind: 'droits_gardes', subscription_id: sub.id, expires_before: before?.toISOString() ?? null, expires_after: before?.toISOString() ?? null, rights_until: before?.toISOString() ?? null, plan_after: sub.plan, reason: keep.reason ?? null };
    }
    if (sub.plan !== p.plan || !before) {
      return { kind: 'a_verifier', subscription_id: sub.id, expires_before: before?.toISOString() ?? null, expires_after: before?.toISOString() ?? null, rights_until: before?.toISOString() ?? null, plan_after: sub.plan, reason: null };
    }
    const graceBefore = sub.grace_until;
    const left = addPeriod(before, p.period, -1);
    const ended = left <= now;
    const expires = ended ? now : left;
    // Paid during the trial (BB-06 a): what is left is the trial itself, which has no grace; it comes back as it was (status essai, its end).
    const trialStart = ended ? undefined : await this.trialBeforePayment(m, sub, p);
    let grace: Date | null;
    if (trialStart !== undefined) {
      grace = null;
      Object.assign(sub, { status: 'essai', price_minor: null, currency: null, payment_provider: null, ...(trialStart ? { started_at: trialStart } : {}) });
    } else {
      const graceMs = (await this.graceDays(p.country ?? (await this.accountCountry(p.payer_type as 'user' | 'organisation', p.payer_id)))) * 86400_000;
      grace = ended ? now : new Date(left.getTime() + graceMs);
    }
    sub.expires_at = expires;
    sub.grace_until = grace;
    await repo.save(sub);
    // Nothing left: the account is read-only (RG-ABO-01, D-11): no plan after the refund, and `decouverte` is never written (revue m-4, ecart E11).
    const planAfter = ended ? null : sub.plan;
    await audit('droits_retires', {
      payment_id: p.id, period: p.period, expires_before: before.toISOString(), expires_after: expires.toISOString(),
      grace_before: graceBefore?.toISOString() ?? null, grace_after: grace?.toISOString() ?? null, plan_after: planAfter,
    });
    return {
      kind: ended ? 'retour_gratuit' : 'droits_retires_jusqu_au', subscription_id: sub.id, expires_before: before.toISOString(), expires_after: expires.toISOString(),
      rights_until: ended ? null : expires.toISOString(), plan_after: planAfter, reason: null,
    };
  }

  /**
   * Whether the rights left before the refunded payment [p] are a trial (BB-06 a), and then its start: the trial grant (`trial_grants.granted_at`),
   * or null when the trial has no grant row (written before migration 028). `undefined`: not a trial. `activate` keeps `trial_code` and dates
   * `started_at` from the payment that replaced a RUNNING trial, and keeps `started_at` for a renewal of the same plan: so a row still carrying a trial
   * code, dated at or after [p], whose rights outlive the refund, was a trial before [p], unless a newer subscription payment still holds rights
   * (a renewal after it). Called only when rights are left (the end of the trial is still ahead).
   */
  private async trialBeforePayment(m: EntityManager, sub: Subscription, p: Payment): Promise<Date | null | undefined> {
    if (!sub.trial_code || sub.status === 'essai' || !sub.started_at || !p.created_at || sub.started_at < p.created_at) return undefined;
    const newer: unknown[] = await m.query(
      `SELECT id FROM payments WHERE payer_type = $1 AND payer_id = $2 AND id <> $3 AND purpose = 'abonnement' AND status IN ('confirme', 'remboursement_en_cours') AND created_at > $4 LIMIT 1`,
      [p.payer_type, p.payer_id, p.id, p.created_at],
    );
    if (newer.length) return undefined;
    if (p.payer_type !== 'user') return null;
    const grant: Array<{ granted_at: Date | string }> = await m.query(`SELECT granted_at FROM trial_grants WHERE user_id = $1 ORDER BY granted_at LIMIT 1`, [p.payer_id]);
    return grant[0] ? new Date(grant[0].granted_at) : null;
  }

  private async activate(repo: import('typeorm').Repository<Subscription>, p: Payment): Promise<Subscription> {
    const now = new Date();
    let sub = await repo.findOne({ where: { account_type: p.payer_type, account_id: p.payer_id } });
    // The paid period starts where the rights of the same plan end: the end of a running trial (D-11: paying during the trial loses no day of it) or
    // of a running subscription. Another plan, or nothing running: now.
    const startFrom = sub && sub.plan === p.plan && sub.expires_at && sub.expires_at > now ? sub.expires_at : now;
    const wasTrial = sub?.status === 'essai';
    const expires = addPeriod(startFrom, p.period, 1);
    const grace = new Date(expires.getTime() + (await this.graceDays(p.country ?? (await this.accountCountry(p.payer_type as 'user' | 'organisation', p.payer_id)))) * 86400_000);
    if (!sub) sub = repo.create({ account_type: p.payer_type, account_id: p.payer_id });
    Object.assign(sub, {
      plan: p.plan!,
      period: p.period ?? 'mensuel',
      price_minor: p.amount_minor,
      currency: p.currency,
      payment_provider: p.method,
      started_at: sub.started_at && sub.plan === p.plan && !wasTrial ? sub.started_at : now,
      expires_at: expires,
      grace_until: grace,
      status: 'actif',
    });
    sub = await repo.save(sub);
    return sub;
  }

  /**
   * GET /subscriptions/current — the subscription in force for the requested account
   * (default: the caller's organisation when they administer one, otherwise the caller).
   */
  async current(user: AuthUser, accountType?: 'user' | 'organisation', accountId?: string) {
    if (!accountType && accountId) accountType = accountId === user.id ? 'user' : 'organisation';
    if (!accountType) {
      const admin: Array<{ organisation_id: string }> = await this.ds.query(
        `SELECT organisation_id FROM memberships WHERE user_id = $1 AND status = 'actif' AND deleted_at IS NULL AND role IN ('admin','proprietaire') ORDER BY created_at LIMIT 1`,
        [user.id],
      );
      if (admin[0]) {
        accountType = 'organisation';
        accountId = admin[0].organisation_id;
      } else accountType = 'user';
    }
    let e;
    if (accountType === 'organisation') {
      if (!accountId) throw Errors.validation({ account_id: 'obligatoire' });
      await this.access.assertOrgMember(user, accountId);
      e = await this.entitlements.forOrganisation(accountId);
      e = { ...e, token: await this.entitlements.sign(accountId, e) };
    } else {
      if (accountId && accountId !== user.id && !hasPlatformRole(user)) throw Errors.forbidden();
      // A platform account asking for another user gets that user's subscription (S2).
      accountId = accountId ?? user.id;
      e = await this.entitlements.forUser(accountId);
    }
    // Subscription row actually in force (a member may benefit from their organisation's plan).
    const src = e.source.account_type !== 'none' ? e.source : { account_type: accountType, account_id: accountId };
    const sub = await this.ds.getRepository(Subscription).findOne({ where: { account_type: src.account_type, account_id: src.account_id! } });
    // Country of the payer account (BB-08, CurrentSubscriptionV2View.country): the client reads the plans of THAT country, never one written in its code.
    const country = await this.payerCountry(accountType, accountId);
    return {
      account_type: accountType,
      account_id: accountId,
      ...(country ? { country } : {}),
      plan: e.plan,
      status: e.status,
      period: sub?.period ?? null,
      started_at: sub?.started_at ?? null,
      expires_at: e.expires_at,
      grace_until: e.grace_until,
      price: sub?.price_minor !== null && sub?.price_minor !== undefined ? await this.subscriptionPrice(sub) : null,
      subscription: sub ? { id: sub.id, account_type: sub.account_type, account_id: sub.account_id } : null,
      entitlements: e,
    };
  }
}
