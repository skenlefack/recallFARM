import { createHmac } from 'crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuthUser, hasPlatformRole } from '../../common/auth';
import { AppError, Errors } from '../../common/errors';
import { config } from '../../config';
import { MetricsService } from '../../metrics/metrics.service';
import { AdminNotificationsService } from './admin-notifications.service';
import { ParamsService } from '../../params/params.service';
import { LoadedConnector, PaymentRegistry, RegistrySnapshot } from './aggregator.registry';
import { BreakerSettings, BreakerState, OutcomeClass, PaymentBreaker } from './payment-breaker';
import { CandidateAggregator, chooseRoute, coveredMethods, Limits } from './payment-routing.logic';

/** Entity name of the routing lines of `audit_log`. */
export const ROUTING_AUDIT_ENTITY = 'payment_routing';
/**
 * Statuses that count against a daily cap (ADR-017 D4, X12). The cap is the aggregator's limit on GROSS collection (payin): a payment that
 * was collected and then refunded (`remboursement_en_cours`, `rembourse`) used the cap that day and stays counted; only payments that never
 * took money (`echoue`, `expire`, ...) are left out (R-01 suggestion, Q-PAY-27).
 */
export const CAP_STATUSES = ['initie', 'en_attente', 'a_verifier', 'confirme', 'remboursement_en_cours', 'rembourse'];
/** Space 1 of the advisory locks is billing's (ADR-013 R2): two int4, objsubid 2, invisible to the sync cursor. */
const ADVISORY_SPACE_BILLING = 1;

/**
 * PAY-SUSPENDED because the breaker of the chosen aggregator is open. A subclass only so that the checkout can tell it apart: a payer whose
 * own duplicate request holds the half-open trial must be shown his open payment (409 PAY-OPEN), not "unavailable".
 */
export class BreakerOpenRefusal extends AppError {}

/** What the routing decided for one NEW payment, kept by the checkout until the initiation is recorded. */
export interface RouteDecision {
  connector: string;
  /** Version of the descriptor the payment will be initiated with (null: connector of the providers file). */
  version: number | null;
  limits: Limits;
  breaker: BreakerState;
  /** Owner token of the half-open trial lock (null unless `breaker` is `demi_ouvert`): the only value that releases it. */
  trial: string | null;
  /** Delay of the single attempt: min(timeout of the request, initiate_budget_s), in ms. */
  budgetMs: number;
  loaded: LoadedConnector;
  breakerSettings: BreakerSettings;
}

export interface Money {
  amount_minor: number;
  currency: string;
}

export interface RouteView {
  country: string | null;
  method: string;
  aggregator: string;
  priority: number;
  weight: number;
  enabled: boolean;
}

export interface RoutingSettingsView {
  breaker_window_s: number;
  breaker_min_calls: number;
  breaker_failure_ratio_pct: number;
  breaker_open_s: number;
  initiate_budget_s: number;
}

export interface FileRouteView { country: null; method: string; connector: string; shadowed: boolean }
export interface CountryMethodsView { country: string; pack_version: string; methods: Array<{ code: string; label: string }> }
export interface RoutingWarning { code: 'aucune_route' | 'moyen_non_couvert' | 'route_fichier_masquee' | 'agregateur_inutilisable'; country: string | null; method: string | null; aggregator: string | null; message: string }

export interface ReplaceRoutingInput {
  expected_generation: number;
  routes: Array<{ country?: string | null; method: string; aggregator: string; priority: number; weight?: number; enabled?: boolean }>;
  settings?: Partial<RoutingSettingsView>;
  accept_uncovered?: string[];
  reason: string;
}

const money = (amount: number | null | undefined, currency: string | undefined): Money | null =>
  amount === null || amount === undefined || !currency ? null : { amount_minor: amount, currency };

/**
 * Routing of new payments and its administration (ADR-017 D4; task B-04). One `platform_admin` edits the table, halts and resumes
 * (Q-PAY-06); every change is one transaction with its audit line and the increment of the generation, so every instance follows within 2 s.
 * There is NO automatic fallback from one aggregator to another (Q-PAY-18): the breaker fails fast, the administrator switches.
 */
@Injectable()
export class PaymentRoutingService {
  private readonly log = new Logger('PaymentRouting');
  private saltCache: string | null = null;

  constructor(
    private readonly ds: DataSource,
    private readonly registry: PaymentRegistry,
    private readonly breaker: PaymentBreaker,
    private readonly params: ParamsService,
    @Optional() private readonly metrics?: MetricsService,
    @Optional() private readonly notifications?: AdminNotificationsService,
  ) {}

  /** Secret of the weighted sharing (`HMAC(salt, payment_id)`): PAYMENT_ROUTING_SALT, else derived from the access-token secret. */
  private salt(): string {
    if (!this.saltCache) {
      const explicit = process.env.PAYMENT_ROUTING_SALT;
      this.saltCache = explicit && explicit.length >= 16 ? explicit : createHmac('sha256', config().jwtAccessSecret).update('payment-routing-salt-v1').digest('hex');
    }
    return this.saltCache;
  }

  /* ------------------------------ decision for a new payment ------------------------------ */

  private refuse(rule: 'PAY-SUSPENDED' | 'PAY-LIMIT', cause: string, method: string, extra: Record<string, unknown> = {}): AppError {
    this.metrics?.paymentRefusals.inc({ rule, cause });
    if (rule === 'PAY-LIMIT') return Errors.business(rule, 'Ce montant n’est pas accepté pour ce moyen de paiement.', { method, ...extra });
    return Errors.business(rule, 'Le paiement est momentanément indisponible. Réessayez plus tard.', { method, ...extra });
  }

  /** Candidates the pure rules choose among, from what the registry says now. */
  private candidates(s: RegistrySnapshot, method: string): Map<string, CandidateAggregator> {
    const out = new Map<string, CandidateAggregator>();
    const tableCodes = new Set(s.routes.map((r) => r.aggregator));
    const codes = new Set<string>([...tableCodes, ...Object.values(s.fileRouting)]);
    for (const code of codes) {
      const c = s.current.get(code);
      const rt = s.aggregators.get(code);
      // A code that exists in the database is never served by the FILE route of the same name (D1): only the table may name it.
      const shadowedFile = !tableCodes.has(code) && s.knownCodes.has(code);
      out.set(code, {
        code,
        usable: !!c && !shadowedFile && !rt?.suspended && !rt?.unavailable,
        describes: !!c && c.methods.includes(method),
        limits: c ? c.limits(method) : {},
        version: c?.version ?? null,
      });
    }
    return out;
  }

  /**
   * Everything that needs no state of the payment, BEFORE the row is inserted (a refused payment never exists, so PAY-OPEN never holds the
   * payer): global halt, route, suspension or unavailability, method not described, amount outside the limits, breaker.
   * Throws 422 PAY-SUSPENDED / PAY-LIMIT. The daily cap needs the row and the lock: `reserveDaily`.
   */
  async decide(i: { country: string; method: string; amountMinor: number; currency: string; paymentId: string }): Promise<RouteDecision> {
    const s = await this.registry.current();
    if (s.halted) throw this.refuse('PAY-SUSPENDED', 'arret', i.method);
    const out = chooseRoute({
      routes: s.routes, country: i.country, method: i.method, amountMinor: i.amountMinor, currency: i.currency, paymentId: i.paymentId, salt: this.salt(),
      aggregators: this.candidates(s, i.method), fileRoute: s.fileRouting[i.method],
    });
    if (!out.ok) {
      if (out.rule === 'PAY-LIMIT') {
        throw this.refuse('PAY-LIMIT', 'montant', i.method, { min: money(out.min, out.currency ?? i.currency), max: money(out.max, out.currency ?? i.currency), daily_remaining: null });
      }
      throw this.refuse('PAY-SUSPENDED', 'suspendu', i.method);
    }
    const loaded = s.current.get(out.choice.aggregator)!;
    const settings = s.settings;
    const { state, trial } = await this.breaker.admit(loaded.code, settings);
    if (state === 'ouvert') {
      const e = this.refuse('PAY-SUSPENDED', 'disjoncteur', i.method);
      throw new BreakerOpenRefusal(e.code, e.message, e.extra);
    }
    const timeoutMs = loaded.timeoutMs;
    const budgetMs = Math.min(timeoutMs ?? settings.initiate_budget_s * 1000, settings.initiate_budget_s * 1000);
    return { connector: loaded.code, version: loaded.version, limits: out.choice.limits, breaker: state, trial, budgetMs, loaded, breakerSettings: settings };
  }

  /**
   * Still admissible once the row exists (the state may have changed since `decide`)? Reads the registry again; a change within the cache
   * delay is covered by the next check. False: the payment ends `echoue` with `error_code = suspended`, in the same transaction.
   */
  async stillAdmissible(d: RouteDecision, method: string): Promise<boolean> {
    await this.refreshState();
    return this.admissibleNow(d, method);
  }

  /** Rereads the registry NOW (a write of this instance or another). Call it OUTSIDE any transaction: a rebuild decrypts and queries. */
  async refreshState(): Promise<void> {
    this.registry.invalidate();
    await this.registry.current();
  }

  /** The same verdict from the registry as last read, with no I/O: safe inside a transaction (after `refreshState`). */
  admissibleNow(d: RouteDecision, method: string): boolean {
    const s = this.registry.last();
    if (!s) return false;
    const rt = s.aggregators.get(d.connector);
    const c = s.current.get(d.connector);
    return !s.halted && !!c && c.version === d.version && !rt?.suspended && !rt?.unavailable && c.methods.includes(method);
  }

  /**
   * Daily cap (X12) under `pg_advisory_xact_lock` (ADR-013, space 1: connector + civil day in `day_tz`), counted over the payments of the
   * connector in the statuses initie, en_attente, a_verifier, confirme, the payment itself excluded. No limit, no lock, no query.
   * Call it inside the transaction that inserted the payment.
   */
  async reserveDaily(m: EntityManager, d: Pick<RouteDecision, 'connector' | 'limits'>, p: { id: string; amountMinor: number; currency: string }): Promise<{ ok: true } | { ok: false; remaining: number }> {
    const cap = d.limits.daily_payin_minor;
    if (cap === undefined) return { ok: true };
    const tz = this.safeTz(d.limits.day_tz);
    await m.query(`SELECT pg_advisory_xact_lock($1, hashtext($2 || ':' || to_char(now() AT TIME ZONE $3, 'YYYY-MM-DD')))`, [ADVISORY_SPACE_BILLING, `limit:${d.connector}`, tz]);
    const rows: Array<{ used: string }> = await m.query(
      `SELECT COALESCE(SUM(amount_minor), 0)::text AS used FROM payments
        WHERE connector = $1 AND currency = $2 AND id <> $3 AND status = ANY($4)
          AND created_at >= (date_trunc('day', now() AT TIME ZONE $5) AT TIME ZONE $5)`,
      [d.connector, p.currency, p.id, CAP_STATUSES, tz],
    );
    const used = Number(rows[0]?.used ?? 0);
    if (used + p.amountMinor > cap) {
      this.metrics?.paymentRefusals.inc({ rule: 'PAY-LIMIT', cause: 'plafond' });
      return { ok: false, remaining: Math.max(cap - used, 0) };
    }
    return { ok: true };
  }

  private safeTz(tz: string | undefined): string {
    if (!tz) return 'UTC';
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return tz;
    } catch (e) {
      this.log.warn(`day_tz "${tz.slice(0, 40)}" inconnu (${(e as Error).name}) : jour UTC`);
      return 'UTC';
    }
  }

  /** The error the checkout answers when `reserveDaily` refused: PAY-LIMIT with what is left today. */
  dailyLimitError(method: string, remaining: number, currency: string, limits: Limits): AppError {
    return Errors.business('PAY-LIMIT', 'Ce montant n’est pas accepté pour ce moyen de paiement.', {
      method,
      min: money(limits.min_amount_minor, limits.currency ?? currency),
      max: money(limits.max_amount_minor, limits.currency ?? currency),
      daily_remaining: { amount_minor: remaining, currency },
    });
  }

  suspendedError(method: string): AppError {
    return this.refuse('PAY-SUSPENDED', 'etat', method);
  }

  /** Outcome of the initiation: feeds the breaker. */
  async record(d: RouteDecision, outcome: OutcomeClass): Promise<void> {
    await this.breaker.record(d.connector, outcome, d.breakerSettings, d.breaker, d.trial);
  }

  /** A trial payment that never reached the aggregator (refused after `decide`): the trial lock must not stay taken. */
  async release(d: RouteDecision): Promise<void> {
    if (d.breaker === 'demi_ouvert') await this.breaker.release(d.connector, d.trial);
  }

  /**
   * Limits (X12) of the EXACT version a paid admin test names, for the daily cap of that test (BE-A02-16). The version may be an approved
   * one that no payment serves: it is loaded on demand. Without a loadable version: no limit known.
   */
  async limitsOfVersion(code: string, version: number, method: string): Promise<Limits> {
    return (await this.registry.connectorFor(code, version))?.limits(method) ?? {};
  }

  /**
   * A paid admin test (`paiement_plafonne`) goes through the same gates as a real payment that name its aggregator: 422 PAY-SUSPENDED for the
   * global halt, a suspended or unavailable aggregator, an open breaker. Read from the registry as it was just rebuilt by the caller.
   */
  async assertTestAdmissible(code: string): Promise<void> {
    const s = await this.registry.current();
    const rt = s.aggregators.get(code);
    if (s.halted) throw this.refuse('PAY-SUSPENDED', 'arret', '');
    if (rt?.suspended || rt?.unavailable) throw this.refuse('PAY-SUSPENDED', 'suspendu', '');
    if ((await this.breaker.health(code)).breaker === 'ouvert') throw this.refuse('PAY-SUSPENDED', 'disjoncteur', '');
  }

  /** Methods payable in a country with what the payer must provide (GET /plans). */
  async methodsFor(country: string): Promise<Array<{ code: string; payer_fields: Array<'payer_name' | 'payer_email'>; redirect: boolean; limits: Limits; currency?: string }>> {
    const s = await this.registry.current();
    // A file route to a code the database also holds is not a route (D1, M-3): the method is not offered, as `decide` would refuse it.
    const fileMethods = Object.entries(s.fileRouting).filter(([, code]) => !s.knownCodes.has(code)).map(([m]) => m);
    const codes = coveredMethods(s.routes, country, fileMethods);
    return codes.map((code) => {
      const best = this.bestFor(s, country, code);
      const mv = best?.methodVariant(code);
      return { code, payer_fields: [...new Set((mv?.payer_fields ?? []).map((f) => f.name))], redirect: mv?.redirect ?? false, limits: best?.limits(code) ?? {} };
    });
  }

  /** The connector a payment of this method would go to first (highest priority), for what it asks of the payer. */
  bestFor(s: RegistrySnapshot, country: string, method: string): LoadedConnector | null {
    const rows = s.routes.filter((r) => r.method === method && (r.country === country || r.country === null));
    const exact = rows.filter((r) => r.country === country);
    const pool = (exact.length ? exact : rows).sort((a, b) => a.priority - b.priority);
    for (const r of pool) {
      const c = s.current.get(r.aggregator);
      const rt = s.aggregators.get(r.aggregator);
      if (c && !rt?.suspended && !rt?.unavailable && c.methods.includes(method)) return c;
    }
    const file = s.fileRouting[method];
    return !s.routes.length && file && !s.knownCodes.has(file) ? (s.current.get(file) ?? null) : null;
  }

  /** The payer fields a method asks for, normalisation included, for a country (null: method unknown here). */
  async payerSpec(country: string, method: string) {
    const s = await this.registry.current();
    const c = this.bestFor(s, country, method);
    return c ? c.methodVariant(method) : null;
  }

  /* ------------------------------ administration ------------------------------ */

  private admin(user: AuthUser): void {
    if (!hasPlatformRole(user)) throw Errors.forbidden();
  }

  private async view(m: DataSource | EntityManager) {
    const [state]: Array<{ generation: string }> = await m.query(`SELECT generation FROM payment_config_state LIMIT 1`);
    const [st]: Array<RoutingSettingsView & { halted_at: Date | null; halted_by: string | null; halted_reason: string | null }> = await m.query(
      `SELECT breaker_window_s, breaker_min_calls, breaker_failure_ratio_pct, breaker_open_s, initiate_budget_s, halted_at, halted_by, halted_reason FROM payment_routing_settings LIMIT 1`,
    );
    const rows: Array<{ country: string | null; method: string; aggregator: string; priority: number; weight: number; enabled: boolean }> = await m.query(
      `SELECT r.country, r.method, a.code AS aggregator, r.priority, r.weight, r.enabled FROM payment_routes r JOIN payment_aggregators a ON a.id = r.aggregator_id
        WHERE r.deleted_at IS NULL ORDER BY r.method, r.country NULLS LAST, r.priority, a.code`,
    );
    const snap = this.registry.last();
    const file = snap?.fileRouting ?? {};
    const known = snap?.knownCodes ?? new Set<string>();
    const source: 'base' | 'fichier' | 'aucune' = rows.some((r) => r.enabled) ? 'base' : Object.keys(file).length ? 'fichier' : 'aucune';
    const fileRouting = Object.entries(file).map(([method, connector]): FileRouteView => ({ country: null, method, connector, shadowed: known.has(connector) }));
    const countries = await this.countryMethods();
    return {
      source,
      generation: Number(state?.generation ?? 0),
      routes: rows.map((r): RouteView => ({ country: r.country, method: r.method, aggregator: r.aggregator, priority: r.priority, weight: r.weight, enabled: r.enabled })),
      file_routing: fileRouting,
      countries,
      settings: {
        breaker_window_s: st.breaker_window_s, breaker_min_calls: st.breaker_min_calls, breaker_failure_ratio_pct: st.breaker_failure_ratio_pct,
        breaker_open_s: st.breaker_open_s, initiate_budget_s: st.initiate_budget_s,
      },
      halted: st.halted_at ? { at: st.halted_at.toISOString(), by: st.halted_by, reason: st.halted_reason } : null,
      warnings: this.warnings(source, rows, fileRouting, countries, snap),
    };
  }

  /**
   * Structured warnings (contract RoutingWarningView). They never block a write. `aucune_route`: nothing routes (connector mode only);
   * `moyen_non_couvert`: a method of a published country pack without a usable route; `route_fichier_masquee`: a file route hidden by a
   * database aggregator of the same code (source `fichier` only); `agregateur_inutilisable`: an active route to an aggregator that has no
   * active version, is suspended or unavailable.
   */
  private warnings(
    source: 'base' | 'fichier' | 'aucune',
    rows: Array<{ country: string | null; method: string; aggregator: string; enabled: boolean }>,
    fileRouting: FileRouteView[],
    countries: CountryMethodsView[],
    snap: RegistrySnapshot | null,
  ): RoutingWarning[] {
    const out: RoutingWarning[] = [];
    const usableFile = fileRouting.filter((f) => !f.shadowed);
    if ((source === 'aucune' || (source === 'fichier' && usableFile.length === 0)) && config().paymentProvider === 'connector') {
      out.push({ code: 'aucune_route', country: null, method: null, aggregator: null, message: 'Aucune route de paiement : le checkout est fermé (422 PAY-SUSPENDED) tant que la table n’est pas écrite.' });
    }
    if (source === 'fichier') {
      for (const f of fileRouting.filter((x) => x.shadowed)) {
        out.push({ code: 'route_fichier_masquee', country: null, method: f.method, aggregator: f.connector, message: `La route du fichier ${f.method} → ${f.connector} est masquée par un agrégateur de même code en base.` });
      }
    }
    if (source !== 'aucune') {
      for (const c of countries) {
        for (const m of c.methods) {
          const covered = source === 'base' ? rows.some((r) => r.enabled && r.method === m.code && (r.country === null || r.country === c.country)) : usableFile.some((f) => f.method === m.code);
          if (!covered) out.push({ code: 'moyen_non_couvert', country: c.country, method: m.code, aggregator: null, message: `Le moyen ${m.label} n’a aucune route utilisable pour ${c.country}.` });
        }
      }
    }
    if (snap) {
      for (const r of rows.filter((x) => x.enabled)) {
        const rt = snap.aggregators.get(r.aggregator);
        if (!rt || rt.activeVersion === null || rt.suspended || rt.unavailable) {
          out.push({ code: 'agregateur_inutilisable', country: r.country, method: r.method, aggregator: r.aggregator, message: `La route vers ${r.aggregator} ne sert rien : version active absente, agrégateur suspendu ou indisponible.` });
        }
      }
    }
    return out;
  }

  async get(user: AuthUser) {
    if (!hasPlatformRole(user, 'ops')) throw Errors.forbidden();
    await this.registry.current();
    return this.view(this.ds);
  }

  private async audit(m: EntityManager, user: AuthUser, action: string, diff: Record<string, unknown>): Promise<void> {
    await m.query(`INSERT INTO audit_log (entity, entity_id, action, actor_id, actor_role, diff) VALUES ($1, NULL, $2, $3, $4, $5)`, [
      ROUTING_AUDIT_ENTITY, action, user.id, user.platform_roles.join(',') || 'utilisateur', JSON.stringify(diff),
    ]);
  }

  /** Global halt: new payments answer 422 PAY-SUSPENDED within 2 s everywhere. Callbacks, statuses and refunds go on. Idempotent (a no-op notifies nobody). */
  async halt(user: AuthUser, reason: string) {
    this.admin(user);
    const changed = await this.ds.transaction(async (m) => {
      const [st]: Array<{ halted_at: Date | null }> = await m.query(`SELECT halted_at FROM payment_routing_settings FOR UPDATE`);
      if (st.halted_at) return false;
      await m.query(`UPDATE payment_routing_settings SET halted_at = now(), halted_by = $1, halted_reason = $2`, [user.id, reason.trim()]);
      await m.query(`UPDATE payment_config_state SET generation = generation + 1`);
      await this.audit(m, user, 'arret_global', { reason: reason.trim() });
      await this.notifications?.notify(m, user, { action: 'arret_global', entity: 'payment_routing', entityId: null, aggregatorCode: null, version: null, reason: reason.trim() });
      return true;
    });
    if (changed) this.notifications?.changed('arret_global');
    this.registry.invalidate();
    return this.get(user);
  }

  async resume(user: AuthUser, reason: string) {
    this.admin(user);
    const changed = await this.ds.transaction(async (m) => {
      const [st]: Array<{ halted_at: Date | null }> = await m.query(`SELECT halted_at FROM payment_routing_settings FOR UPDATE`);
      if (!st.halted_at) return false;
      await m.query(`UPDATE payment_routing_settings SET halted_at = NULL, halted_by = NULL, halted_reason = NULL`);
      await m.query(`UPDATE payment_config_state SET generation = generation + 1`);
      await this.audit(m, user, 'reprise_globale', { reason: reason.trim() });
      await this.notifications?.notify(m, user, { action: 'reprise_globale', entity: 'payment_routing', entityId: null, aggregatorCode: null, version: null, reason: reason.trim() });
      return true;
    });
    if (changed) this.notifications?.changed('reprise_globale');
    this.registry.invalidate();
    return this.get(user);
  }

  /**
   * Replaces the whole table (optimistic concurrency by generation). Refuses a method outside the packs of the country, an unknown
   * aggregator, a table without an active route, and, for the FIRST table in the database, a (country, method) the providers file served
   * and the table no longer covers (unless listed in `accept_uncovered`).
   */
  async replace(user: AuthUser, input: ReplaceRoutingInput) {
    this.admin(user);
    const reason = input.reason.trim();
    const seen = new Set<string>();
    for (const r of input.routes) {
      const key = `${r.country ?? '*'}|${r.method}|${r.aggregator}`;
      if (seen.has(key)) throw Errors.validation({ routes: `route en double : ${r.country ?? '*'}:${r.method} -> ${r.aggregator}` });
      seen.add(key);
    }
    if (!input.routes.some((r) => r.enabled !== false)) throw Errors.business('PAY-ROUTE-EMPTY', 'La table doit contenir au moins une route active.');
    const known = await this.knownMethods();
    for (const r of input.routes) {
      const country = r.country ?? null;
      const ok = country === null ? [...known.values()].some((set) => set.has(r.method)) : (known.get(country)?.has(r.method) ?? false);
      if (!ok) throw Errors.business('PAY-ROUTE-METHOD', `Moyen inconnu des packs pays publiés : ${country ?? '*'}:${r.method}`, { method: r.method, country });
    }
    const aggs: Array<{ id: string; code: string; state: string }> = await this.ds.query(`SELECT id, code, state FROM payment_aggregators WHERE deleted_at IS NULL`);
    const byCode = new Map(aggs.map((a) => [a.code, a]));
    for (const r of input.routes) {
      const a = byCode.get(r.aggregator);
      if (!a || a.state === 'archive') throw Errors.business('PAY-ROUTE-AGGREGATOR', `Agrégateur inconnu : ${r.aggregator}`, { aggregator: r.aggregator });
    }
    await this.registry.current();
    // A file route masked by a database aggregator of the same code serves nothing: it is not coverage to keep (contract, PUT summary).
    const snap = this.registry.last();
    const fileMethods = Object.entries(snap?.fileRouting ?? {}).filter(([, connector]) => !snap?.knownCodes.has(connector)).map(([method]) => method);
    const out = await this.ds.transaction(async (m) => {
      const [state]: Array<{ generation: string }> = await m.query(`SELECT generation FROM payment_config_state FOR UPDATE`);
      if (Number(state.generation) !== input.expected_generation) {
        throw Errors.conflict('La table de routage a été modifiée entre-temps. Rechargez-la.', { rule: 'PAY-ROUTE-STALE', generation: Number(state.generation) });
      }
      const [{ n }]: Array<{ n: string }> = await m.query(`SELECT count(*)::text AS n FROM payment_routes WHERE deleted_at IS NULL AND enabled`);
      if (Number(n) === 0 && fileMethods.length) {
        const accepted = new Set(input.accept_uncovered ?? []);
        const uncovered: string[] = [];
        for (const [country, methods] of known) {
          for (const method of fileMethods) {
            if (!methods.has(method)) continue;
            const covered = input.routes.some((r) => r.enabled !== false && r.method === method && (r.country ?? null) === null) || input.routes.some((r) => r.enabled !== false && r.method === method && r.country === country);
            if (!covered && !accepted.has(`${country}:${method}`)) uncovered.push(`${country}:${method}`);
          }
        }
        if (uncovered.length) throw Errors.business('PAY-ROUTE-COVERAGE', `Moyens couverts par le fichier et plus par la table : ${uncovered.join(', ')}`, { uncovered });
      }
      const before = await this.view(m);
      // m-3: the same table (and no setting changed) is a no-op: nothing written, the generation stays, nobody notified, nothing counted.
      if (sameTable(before.routes, input.routes) && sameSettings(before.settings, input.settings)) return { view: before, changed: false };
      await m.query(`UPDATE payment_routes SET deleted_at = now(), updated_by = $1 WHERE deleted_at IS NULL`, [user.id]);
      for (const r of input.routes) {
        await m.query(
          `INSERT INTO payment_routes (id, country, method, aggregator_id, priority, weight, enabled, created_by, updated_by) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $7)`,
          [r.country ?? null, r.method, byCode.get(r.aggregator)!.id, r.priority, r.weight ?? 100, r.enabled ?? true, user.id],
        );
      }
      if (input.settings) {
        const s = input.settings;
        await m.query(
          `UPDATE payment_routing_settings SET breaker_window_s = COALESCE($1, breaker_window_s), breaker_min_calls = COALESCE($2, breaker_min_calls),
             breaker_failure_ratio_pct = COALESCE($3, breaker_failure_ratio_pct), breaker_open_s = COALESCE($4, breaker_open_s),
             initiate_budget_s = COALESCE($5, initiate_budget_s), updated_by = $6`,
          [s.breaker_window_s ?? null, s.breaker_min_calls ?? null, s.breaker_failure_ratio_pct ?? null, s.breaker_open_s ?? null, s.initiate_budget_s ?? null, user.id],
        );
      }
      await m.query(`UPDATE payment_config_state SET generation = generation + 1`);
      const after = await this.view(m);
      await this.audit(m, user, 'routage_remplace', { reason, avant: before.routes, apres: after.routes, parametres: input.settings ?? null });
      await this.notifications?.notify(m, user, { action: 'routage_remplace', entity: 'payment_routing', entityId: null, aggregatorCode: null, version: null, reason });
      return { view: after, changed: true };
    });
    if (out.changed) {
      this.notifications?.changed('routage_remplace');
      this.registry.invalidate();
    }
    return out.view;
  }

  /** Countries of the published packs and the payment methods each declares. */
  private async knownMethods(): Promise<Map<string, Set<string>>> {
    return new Map((await this.countryMethods()).map((c) => [c.country, new Set(c.methods.map((m) => m.code))]));
  }

  /** Newest published version of each country pack: its payment methods with the pack's label (the code knows no country nor method). */
  private async countryMethods(): Promise<CountryMethodsView[]> {
    const packs = await this.params.publishedPacks();
    const out = new Map<string, CountryMethodsView>();
    for (const p of packs) {
      if (p.doc.level !== 'pays' || typeof p.doc.country !== 'string') continue;
      // Packs come oldest first: the newest published version of a country is the one that counts.
      const methods: Array<{ code: string; label: string }> = [];
      for (const o of p.doc.objects ?? []) if (o.kind === 'payment_method') methods.push({ code: o.code, label: typeof o.label === 'string' ? o.label : o.code });
      out.set(p.doc.country, { country: p.doc.country, pack_version: String(p.doc.version ?? ''), methods });
    }
    return [...out.values()].sort((x, y) => x.country.localeCompare(y.country));
  }

  /** Journal of the routing (`audit_log`, entity payment_routing, no entity id): newest first. */
  async journal(user: AuthUser, limit: number, offset: number) {
    if (!hasPlatformRole(user, 'ops')) throw Errors.forbidden();
    const rows: Array<{ at: Date; action: string; actor_id: string | null; actor_role: string | null; diff: Record<string, unknown> | null }> = await this.ds.query(
      `SELECT at, action, actor_id, actor_role, diff FROM audit_log WHERE entity = $1 AND entity_id IS NULL ORDER BY at DESC, id DESC LIMIT $2 OFFSET $3`,
      [ROUTING_AUDIT_ENTITY, limit + 1, offset],
    );
    return {
      data: rows.slice(0, limit).map((r) => ({ at: r.at.toISOString(), action: r.action, actor_id: r.actor_id, actor_role: r.actor_role, reason: typeof r.diff?.reason === 'string' ? r.diff.reason : null, diff: r.diff })),
      hasMore: rows.length > limit,
    };
  }
}

type RouteKey = { country?: string | null; method: string; aggregator: string; priority: number; weight?: number; enabled?: boolean };
const routeKey = (r: RouteKey): string => [r.country ?? '*', r.method, r.aggregator, r.priority, r.weight ?? 100, r.enabled ?? true].join('|');

/** Same routes, whatever their order (defaults as written by `replace`: weight 100, enabled). */
export function sameTable(current: readonly RouteKey[], next: readonly RouteKey[]): boolean {
  if (current.length !== next.length) return false;
  const a = current.map(routeKey).sort();
  const b = next.map(routeKey).sort();
  return a.every((k, i) => k === b[i]);
}

/** No setting given, or every given setting equal to the current one; null or absent keeps the current value (COALESCE of `replace`). */
export function sameSettings(current: object, next: object | undefined): boolean {
  const now = current as Readonly<Record<string, unknown>>;
  return !next || Object.entries(next).every(([k, v]) => v === undefined || v === null || now[k] === v);
}
