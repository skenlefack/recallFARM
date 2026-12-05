import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { assertEgressStartupSafe } from '../../common/security/egress-guard';
import { SecretBoxError } from '../../common/security/secret-box';
import { config } from '../../config';
import { CONNECTOR_REGISTRY, ConnectorRegistry } from '../../connectors/connector-registry';
import type { PayerFieldSpec } from '../../connectors/aggregator-validation';
import type { AggregatorHttp } from '../../connectors/aggregator/aggregator-http';
import type { AggregatorDescriptor } from '../../connectors/aggregator/descriptor.types';
import { createAggregatorClient } from '../../connectors/aggregator/source';
import { EgressFetch } from '../../common/security/egress-guard';
import { MetricsService } from '../../metrics/metrics.service';
import { OPEN_PAYMENT_STATUSES } from '../billing.constants';
import {
  PaymentAggregator, PaymentAggregatorSecret, PaymentAggregatorVersion, PaymentRoute, PaymentRoutingSettings,
} from '../../database/entities';
import {
  DESCRIPTOR_VALIDATOR, DescriptorValidatorPort, IntegrityPort, KeyringUnavailableError, PAYMENT_INTEGRITY, PAYMENT_TEMPLATES, TemplateSourcePort, versionIntegrityPayload,
} from './aggregator.types';
import { PaymentSecretVault } from './aggregator.vault';
import { Limits, RouteRow } from './payment-routing.logic';

/**
 * Registry of the payment connectors that the execution uses: providers file UNION database (ADR-017 D1, D5; task B-02).
 *
 * - A **generation** (`payment_config_state.generation`) is incremented by every write that changes what is executed; each instance rereads
 *   it at most every 2 s (`CACHE_MS`) before an initiation, a callback or a status query. A different generation rebuilds the registry.
 *   Halting, suspending, a new route or an activation therefore reach every instance within 2 s.
 * - A rebuild that fails keeps the previous registry (and counts a failure): a faulty write never takes the payments down.
 * - The active version of each aggregator is verified (HMAC under `integrity_kid`) and its secrets are decrypted. Key missing, HMAC wrong,
 *   secret undecryptable: the aggregator is **unavailable** (new payments refused with PAY-SUSPENDED, alert, banner); file connectors are
 *   not touched. A database aggregator of the same code as a file connector wins, with an error log.
 * - Retired versions that an open payment refers to (`payments.connector_version`) stay loaded: status and refund use the version of the
 *   payment, and a callback is verified by the active version and then by them. Any other version is loaded on demand.
 */
export const CACHE_MS = 2000;

/** The four values of the contract (`AggregatorSummaryView.unavailable.reason`): no other value is ever emitted. */
export type UnavailableReason = 'cle_maitresse_absente' | 'integrite_invalide' | 'secret_indechiffrable' | 'descripteur_invalide' | 'rechargement_echoue';

export interface LoadedConnector {
  code: string;
  /** Version of the descriptor; null for a connector of the providers file. */
  version: number | null;
  source: 'fichier' | 'admin';
  mode: string | null;
  /** Execution client of a database aggregator (built with `createAggregatorClient`); null for a connector of the providers file. */
  agg: AggregatorHttp | null;
  /** `payment.initiate.timeout_ms` of the descriptor or spec, undefined when none. */
  timeoutMs: number | undefined;
  /** Methods the descriptor describes (`payment.methods`); for a file connector, the methods the file routes to it. */
  methods: string[];
  /** Limits of X12 by method (method variant over mode over payment), already merged. */
  limits: (method: string) => Limits;
  /** X4: minimal interval between two status requests of one payment, seconds (0 = none). */
  minIntervalS: number;
  /** Fields of a callback kept in `raw.events[].body` (webhook.keep_fields); empty = nothing kept. */
  keepFields: string[];
  /** Hosts a redirect_url may point to (R7). */
  redirectHosts: string[];
  /** Payer data this method asks for at the checkout (X7/X8). */
  methodVariant: (method: string) => MethodVariant;
}

export interface MethodVariant {
  redirect: boolean;
  payer_fields: PayerFieldSpec[];
}

export interface AggregatorRuntime {
  code: string;
  state: 'brouillon' | 'actif' | 'suspendu' | 'archive';
  activeVersion: number | null;
  suspended: boolean;
  unavailable: { reason: UnavailableReason; since: Date } | null;
}

export interface RegistrySnapshot {
  generation: number;
  builtAt: number;
  /** Current connector of each code (file and database). */
  current: Map<string, LoadedConnector>;
  /** `${code}@${version}`: every loaded version of the database. */
  versions: Map<string, LoadedConnector>;
  aggregators: Map<string, AggregatorRuntime>;
  routes: RouteRow[];
  settings: Pick<PaymentRoutingSettings, 'breaker_window_s' | 'breaker_min_calls' | 'breaker_failure_ratio_pct' | 'breaker_open_s' | 'initiate_budget_s'>;
  halted: { at: Date; by: string | null; reason: string | null } | null;
  /** `routing.payment` of the providers file. */
  fileRouting: Record<string, string>;
  /** File connectors hidden by a database aggregator of the same code. */
  shadowed: string[];
  /** Codes that exist in the database, whatever their state (draft, active, suspended, archived, unavailable). */
  knownCodes: Set<string>;
}

const DEFAULT_SETTINGS: RegistrySnapshot['settings'] = { breaker_window_s: 300, breaker_min_calls: 5, breaker_failure_ratio_pct: 50, breaker_open_s: 120, initiate_budget_s: 25 };
const EMPTY_LIMITS: Limits = {};

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const strArray = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const limitsOf = (v: unknown): Limits => {
  if (!isObj(v)) return {};
  const out: Limits = {};
  if (typeof v.currency === 'string') out.currency = v.currency;
  for (const k of ['min_amount_minor', 'max_amount_minor', 'daily_payin_minor', 'daily_payout_minor'] as const) if (Number.isInteger(v[k])) out[k] = v[k] as number;
  if (typeof v.day_tz === 'string') out.day_tz = v.day_tz;
  return out;
};

type LoadOutcome = { connector: LoadedConnector } | { reason: UnavailableReason };

@Injectable()
export class PaymentRegistry implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('PaymentRegistry');
  private snap: RegistrySnapshot | null = null;
  private checkedAt = 0;
  /** The registry must be rebuilt whatever the generation says (first build, builder replaced, previous rebuild failed). */
  private mustRebuild = true;
  private refreshing: Promise<RegistrySnapshot> | null = null;
  private readonly unavailableSince = new Map<string, { reason: UnavailableReason; since: Date }>();
  /** Versions loaded on demand (not part of the snapshot: kept while their generation lasts). */
  private onDemand = new Map<string, LoadedConnector>();
  private fetchOverride: EgressFetch | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly ds: DataSource,
    @Inject(CONNECTOR_REGISTRY) private readonly file: ConnectorRegistry,
    @Inject(PAYMENT_INTEGRITY) private readonly integrity: IntegrityPort,
    @Inject(PAYMENT_TEMPLATES) private readonly templates: TemplateSourcePort,
    private readonly vault: PaymentSecretVault,
    @Inject(DESCRIPTOR_VALIDATOR) private readonly validator: DescriptorValidatorPort,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  /** Refuses to start with TLS verification off or an invalid PAYMENT_ALLOWED_HOSTS (egress guard, ADR-017 D3). */
  onModuleInit(): void {
    if (config().openapiExport) return;
    assertEgressStartupSafe();
    // Only in connector mode: otherwise nothing routes through the registry (the simulator pays), its gauges mean nothing, and a rebuild
    // (5 queries) falling in the middle of a request is noise (it broke the exact SQL round-trip bounds of sync-roundtrips.e2e-spec.ts).
    if (config().paymentProvider !== 'connector') return;
    // An idle instance (no checkout, no callback) must still publish its gauges (rf_payment_without_route, unavailable aggregators): refresh
    // at the cache delay of the metrics scrape, unref'd so that it never keeps the process alive.
    this.timer = setInterval(() => void this.current().catch((e: Error) => this.log.error(`rafraichissement periodique : ${e.name}`)), 15_000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Replaces the fetch of the aggregator clients (tests only: a fake aggregator cannot be reached through the egress guard). */
  useFetch(f: EgressFetch): void {
    if (process.env.NODE_ENV !== 'test') throw new Error('useFetch : reserve aux tests (NODE_ENV=test)');
    this.fetchOverride = f;
    this.mustRebuild = true;
    this.invalidate();
  }

  /** True when the clients of this registry send through a replaced fetch (tests): a paid admin test must never reach a real host from a test. */
  fetchIsFaked(): boolean {
    return this.fetchOverride !== undefined;
  }

  /**
   * Execution client of ONE version for an admin test (I-07), whatever its state (a draft included): the same restricted resolver and egress
   * guard as the version in service, with the secrets the caller decrypted for the generations of this version.
   */
  clientForTest(a: PaymentAggregator, v: PaymentAggregatorVersion, secrets: Record<string, string>): AggregatorHttp {
    const template = a.template_code ? this.templates.template(a.template_code) : null;
    return createAggregatorClient({
      code: a.code, version: v.version, mode: v.mode, descriptor: v.descriptor as unknown as AggregatorDescriptor,
      template: { secret_paths: template?.secret_paths ?? [], fields: template?.fields ?? [] },
      secrets: (name) => secrets[name], params: v.params, envAllowlist: [], envSource: {},
      ...(this.fetchOverride ? { fetch: this.fetchOverride } : {}),
    });
  }

  /** The next call rereads the generation whatever the cache says (after a write of this instance: its own change is seen at once). */
  invalidate(): void {
    this.checkedAt = 0;
  }

  /** Rebuilds the registry now, whatever the generation says (a paid admin test of a version that no generation change announced). */
  async reload(): Promise<RegistrySnapshot> {
    this.mustRebuild = true;
    this.invalidate();
    return this.current();
  }

  /** The registry as of at most `CACHE_MS` ago. Never throws: a failed rebuild answers the previous registry. */
  async current(): Promise<RegistrySnapshot> {
    // The delay is respected even after a failure (a flood of callbacks must not trigger a rebuild each): `invalidate()` is the way to force it.
    if (this.snap && Date.now() - this.checkedAt < CACHE_MS) return this.snap;
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.refresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  /** What the last refresh built, without a read (for synchronous callers that have just awaited `current()`). */
  last(): RegistrySnapshot | null {
    return this.snap;
  }

  private async refresh(): Promise<RegistrySnapshot> {
    try {
      const rows: Array<{ generation: string }> = await this.ds.query(`SELECT generation FROM payment_config_state LIMIT 1`);
      const generation = Number(rows[0]?.generation ?? 0);
      if (this.snap && !this.mustRebuild && this.snap.generation === generation) {
        this.checkedAt = Date.now();
        return this.snap;
      }
      const next = await this.build(generation);
      this.snap = next;
      this.onDemand = new Map();
      this.mustRebuild = false;
      this.checkedAt = Date.now();
      this.publishMetrics(next);
      return next;
    } catch (e) {
      this.metrics?.paymentRegistryReloadFailures.inc();
      this.log.error(`rechargement du registre des paiements en echec (${(e as Error).name}) : registre precedent conserve`);
      this.checkedAt = Date.now();
      if (this.snap) {
        // Retried at the next delay, not at every call; the previous registry keeps serving.
        return this.snap;
      }
      // First build ever: nothing to fall back on, and the file must NOT stand in for the database: CLOSED by default (global halt, every
      // code the database holds is known). Retried at the next delay.
      this.snap = await this.closedSnapshot();
      this.mustRebuild = true;
      this.publishMetrics(this.snap);
      return this.snap;
    }
  }

  private publishMetrics(s: RegistrySnapshot): void {
    this.metrics?.paymentAggregatorsUnavailable.set([...s.aggregators.values()].filter((a) => a.unavailable).length);
    this.metrics?.paymentWithoutRoute.set(this.noRoute(s) ? 1 : 0);
    // Every code the registry knows (loaded, draft, suspended, archived; also on a closed snapshot) has its R7 series at 0 after each rebuild:
    // a counter that first appears at 1 leaves increase(), hence the critical alert PaymentRedirectRefused, blind to the first refusal (m-5).
    for (const code of new Set([...s.aggregators.keys(), ...s.knownCodes])) this.metrics?.paymentRedirectRefused.inc({ connector: code }, 0);
  }

  /** Connector mode and nothing routes payments: the file routes nothing and the table is empty. The checkout is closed (PAY-SUSPENDED). */
  noRoute(s: RegistrySnapshot = this.snap ?? this.emptyForCheck()): boolean {
    return config().paymentProvider === 'connector' && Object.keys(s.fileRouting).length === 0 && s.routes.length === 0;
  }

  private emptyForCheck(): RegistrySnapshot {
    return { fileRouting: {}, routes: [] } as unknown as RegistrySnapshot;
  }

  /* ------------------------------ lookups ------------------------------ */

  /**
   * The connector that serves a payment: the EXACT version it was initiated with (never another one, never the current one by default),
   * or the current one when no version is asked (file connector, legacy row). Versions retired and not in the snapshot are loaded on
   * demand. Null: no such connector (unavailable, removed).
   */
  async connectorFor(code: string, version: number | null): Promise<LoadedConnector | null> {
    const s = await this.current();
    if (version === null) return s.current.get(code) ?? null;
    // The EXACT version or nothing: a payment is never served by another version than the one that initiated it (D5).
    return s.versions.get(`${code}@${version}`) ?? this.onDemand.get(`${code}@${version}`) ?? (await this.loadVersion(s, code, version));
  }

  /** What is loaded right now, without a read: for synchronous questions asked right after an awaited operation. */
  peek(code: string, version: number | null): LoadedConnector | null {
    const s = this.snap;
    if (!s) return null;
    if (version === null) return s.current.get(code) ?? null;
    return s.versions.get(`${code}@${version}`) ?? this.onDemand.get(`${code}@${version}`) ?? null;
  }

  /** Codes of the connectors of the providers file that carry a payment section (whether or not a database code masks them). */
  fileConnectorCodes(): string[] {
    return Object.entries(this.file.config.connectors).filter(([, c]) => c.payment).map(([name]) => name);
  }

  /** True when `code` exists in the database, WHATEVER its state: the database wins over a file connector of the same name (D1). Synchronous, from the last registry. */
  knows(code: string): boolean {
    return this.snap?.knownCodes.has(code) ?? false;
  }

  /** Codes of the aggregators of the database that are loaded (reconciliation). */
  codes(): string[] {
    return this.snap ? [...this.snap.current.values()].filter((c) => c.source === 'admin').map((c) => c.code).sort() : [];
  }

  /** Connectors that may verify a callback sent to `code`: the current one, then retired versions open payments refer to (D5). */
  async verifiers(code: string): Promise<LoadedConnector[]> {
    await this.current();
    return this.verifiersSync(code);
  }

  /** Same, from the registry as last read (the caller has awaited `current()` or `refresh` of the source). */
  verifiersSync(code: string): LoadedConnector[] {
    const s = this.snap;
    if (!s) return [];
    const cur = s.current.get(code);
    const older = [...s.versions.values()].filter((c) => c.code === code && c !== cur);
    return cur ? [cur, ...older] : older;
  }

  /** Version of the loaded current client of `code` (null: none loaded, suspended without client, unavailable). */
  activeVersionSync(code: string): number | null {
    return this.snap?.current.get(code)?.version ?? null;
  }

  /** Reads one version on demand (a refund of an old payment). Same checks as a rebuild; an unusable version is not loaded. */
  private async loadVersion(s: RegistrySnapshot, code: string, version: number): Promise<LoadedConnector | null> {
    const a = await this.ds.getRepository(PaymentAggregator).findOne({ where: { code } });
    const v = a ? await this.ds.getRepository(PaymentAggregatorVersion).findOne({ where: { aggregator_id: a.id, version } }) : null;
    // `approuvee`: the paid test of an approved version (I-07 `paiement_plafonne`) is initiated with it before it is activated.
    if (!a || !v || (v.state !== 'active' && v.state !== 'retiree' && v.state !== 'approuvee')) return null;
    const out = await this.loadOne(a, v);
    if ('reason' in out) return null;
    this.onDemand.set(`${code}@${version}`, out.connector);
    return out.connector;
  }

  /* ------------------------------ rebuild ------------------------------ */

  /**
   * Registry when the FIRST build failed: nothing is loaded and nothing is open. Global halt (no new payment), and every code the database
   * holds is known (so the file never verifies a callback, answers a status or routes for a homonym). The codes come from a minimal query;
   * if even that fails, every payment connector of the file counts as known: the most closed of the two.
   */
  private async closedSnapshot(): Promise<RegistrySnapshot> {
    let known: Set<string>;
    try {
      const rows: Array<{ code: string }> = await this.ds.query(`SELECT code FROM payment_aggregators`);
      known = new Set(rows.map((r) => r.code));
    } catch (e) {
      this.log.error(`codes des agregateurs illisibles (${(e as Error).name}) : tous les connecteurs de paiement du fichier sont tenus pour connus`);
      known = new Set(Object.entries(this.file.config.connectors).filter(([, c]) => c.payment).map(([n]) => n));
    }
    const s: RegistrySnapshot = {
      generation: -1, builtAt: Date.now(), current: new Map(), versions: new Map(), aggregators: new Map(), routes: [], settings: DEFAULT_SETTINGS,
      halted: { at: new Date(), by: null, reason: 'registre des paiements non charge' },
      fileRouting: { ...(this.file.config.routing?.payment ?? {}) }, shadowed: [], knownCodes: known,
    };
    this.addFileConnectors(s);
    return s;
  }

  private addFileConnectors(s: RegistrySnapshot): void {
    const routing = this.file.config.routing?.payment ?? {};
    for (const [name, spec] of Object.entries(this.file.config.connectors)) {
      // A code that exists in the database (any state, archived included) is NEVER served by the file: unavailable means refused (D1).
      if (!spec.payment || s.current.has(name) || s.knownCodes.has(name)) continue;
      const found = this.file.get(name);
      if (!found) continue;
      const methods = Object.entries(routing).filter(([, c]) => c === name).map(([m]) => m);
      s.current.set(name, {
        code: name, version: null, source: 'fichier', mode: null, agg: null, timeoutMs: spec.payment.initiate.timeout_ms, methods, limits: () => EMPTY_LIMITS, minIntervalS: 0, keepFields: [],
        redirectHosts: [], methodVariant: () => ({ redirect: false, payer_fields: [] }),
      });
    }
  }

  private async build(generation: number): Promise<RegistrySnapshot> {
    const [aggsAll, routeRows, settingsRows] = await Promise.all([
      // Soft-deleted rows included: a deleted code is still a database code (the file never serves it, D1); only the live ones are loaded.
      this.ds.getRepository(PaymentAggregator).find({ withDeleted: true }),
      this.ds.getRepository(PaymentRoute).find({ where: {} }),
      this.ds.getRepository(PaymentRoutingSettings).find({ take: 1 }),
    ]);
    const st = settingsRows[0];
    const allAggs = aggsAll;
    const aggs = aggsAll.filter((a) => !a.deleted_at);
    const s: RegistrySnapshot = {
      generation, builtAt: Date.now(), current: new Map(), versions: new Map(), aggregators: new Map(),
      routes: [],
      settings: st
        ? { breaker_window_s: st.breaker_window_s, breaker_min_calls: st.breaker_min_calls, breaker_failure_ratio_pct: st.breaker_failure_ratio_pct, breaker_open_s: st.breaker_open_s, initiate_budget_s: st.initiate_budget_s }
        : DEFAULT_SETTINGS,
      halted: st?.halted_at ? { at: st.halted_at, by: st.halted_by, reason: st.halted_reason } : null,
      fileRouting: { ...(this.file.config.routing?.payment ?? {}) },
      shadowed: [],
      knownCodes: new Set(allAggs.map((a) => a.code)),
    };
    // Routes name the aggregator by id in the table: translated to codes here, once.
    const codeOf = new Map(aggs.map((a) => [a.id, a.code]));
    s.routes = routeRows
      .filter((r) => r.enabled && codeOf.has(r.aggregator_id))
      .map((r): RouteRow => ({ country: r.country, method: r.method, aggregator: codeOf.get(r.aggregator_id)!, priority: r.priority, weight: r.weight, enabled: true }));

    for (const a of aggs) {
      if (a.state === 'archive') continue;
      const runtime: AggregatorRuntime = { code: a.code, state: a.state, activeVersion: a.active_version, suspended: a.state === 'suspendu', unavailable: null };
      s.aggregators.set(a.code, runtime);
      if (a.active_version === null) continue;
      // One poisoned row must not freeze the registry (global halt, routes, the other aggregators): it makes THIS aggregator unavailable.
      let out: LoadOutcome;
      try {
        const v = await this.ds.getRepository(PaymentAggregatorVersion).findOne({ where: { aggregator_id: a.id, version: a.active_version } });
        out = v ? await this.loadOne(a, v) : { reason: 'rechargement_echoue' };
      } catch (e) {
        this.log.error(`agregateur ${a.code} : chargement en erreur (${(e as Error).name}), indisponible, les autres sont charges`);
        this.metrics?.paymentRegistryReloadFailures.inc();
        out = { reason: 'rechargement_echoue' };
      }
      if ('reason' in out) {
        runtime.unavailable = this.markUnavailable(a.code, out.reason);
        continue;
      }
      this.clearUnavailable(a.code);
      s.current.set(a.code, out.connector);
      s.versions.set(`${a.code}@${a.active_version}`, out.connector);
    }
    // Versions an open payment still refers to (retired after the payment began).
    const open: Array<{ connector: string; connector_version: number }> = await this.ds.query(
      `SELECT DISTINCT connector, connector_version FROM payments WHERE connector IS NOT NULL AND connector_version IS NOT NULL AND status = ANY($1)`,
      [[...OPEN_PAYMENT_STATUSES, 'remboursement_en_cours']],
    );
    for (const o of open) {
      const key = `${o.connector}@${o.connector_version}`;
      if (s.versions.has(key)) continue;
      const a = aggs.find((x) => x.code === o.connector);
      try {
        const v = a ? await this.ds.getRepository(PaymentAggregatorVersion).findOne({ where: { aggregator_id: a.id, version: o.connector_version } }) : null;
        if (!a || !v) continue;
        const out = await this.loadOne(a, v);
        if ('connector' in out) s.versions.set(key, out.connector);
      } catch (e) {
        this.log.error(`version ${key} d'un paiement ouvert : chargement en erreur (${(e as Error).name}), non chargee`);
      }
    }
    // File connectors: a database aggregator of the same code wins (log error), the others are kept untouched.
    for (const name of Object.keys(this.file.config.connectors)) {
      if (!this.file.config.connectors[name].payment) continue;
      if (aggs.some((a) => a.code === name && a.state !== 'archive')) {
        s.shadowed.push(name);
        this.log.error(`connecteur ${name} : le fichier des fournisseurs et la base ont le meme code, la base l'emporte`);
      }
    }
    this.addFileConnectors(s);
    return s;
  }

  private markUnavailable(code: string, reason: UnavailableReason): { reason: UnavailableReason; since: Date } {
    const known = this.unavailableSince.get(code);
    if (known && known.reason === reason) return known;
    const entry = { reason, since: new Date() };
    this.unavailableSince.set(code, entry);
    this.log.error(`agregateur ${code} indisponible : ${reason}`);
    return entry;
  }

  private clearUnavailable(code: string): void {
    if (this.unavailableSince.delete(code)) this.log.warn(`agregateur ${code} de nouveau disponible`);
  }

  /** Integrity, secrets, connector of one version of the database. `reason` when it cannot be used. */
  private async loadOne(a: PaymentAggregator, v: PaymentAggregatorVersion): Promise<LoadOutcome> {
    if (!v.integrity || !v.integrity_kid || v.mode === null) return { reason: 'integrite_invalide' };
    try {
      const ok = this.integrity.verify(versionIntegrityPayload(a.id, v.version, { descriptor: v.descriptor, mode: v.mode, params: v.params, secret_generations: v.secret_generations }), v.integrity, v.integrity_kid);
      if (!ok) return { reason: 'integrite_invalide' };
    } catch (e) {
      if (e instanceof KeyringUnavailableError || (e instanceof SecretBoxError && e.code !== 'PAYLOAD_INVALID' && e.code !== 'REF_INVALID')) return { reason: 'cle_maitresse_absente' };
      if (e instanceof SecretBoxError) return { reason: 'integrite_invalide' };
      throw e;
    }
    const rows = await this.ds.getRepository(PaymentAggregatorSecret).find({ where: { aggregator_id: a.id } });
    const secrets: Record<string, string> = {};
    for (const [name, generation] of Object.entries(v.secret_generations)) {
      const row = rows.find((r) => r.name === name && r.generation === generation);
      if (!row) return { reason: 'secret_indechiffrable' };
      try {
        secrets[name] = this.vault.open(a.id, row);
      } catch (e) {
        if (e instanceof SecretBoxError) return { reason: e.code === 'KEYRING_MISSING' || e.code === 'KID_UNKNOWN' ? 'cle_maitresse_absente' : 'secret_indechiffrable' };
        throw e;
      }
    }
    const template = a.template_code ? this.templates.template(a.template_code) : null;
    // Fail closed: EVERY active version is validated again at load (a row written around the lifecycle, a rule that became stricter).
    const issues = this.validator.validate(v.descriptor, {
      mode: v.mode, params: v.params, forbidEnv: true, secretValues: secrets, importedSecrets: Object.keys(secrets),
      ...(template ? { template: { fields: template.fields, secret_paths: template.secret_paths } } : {}),
    });
    if (issues.length) {
      this.log.error(`ALERTE agregateur ${a.code} v${v.version} : descripteur actif invalide (${issues.length} point(s), ex. ${issues[0].rule} a ${issues[0].path || 'racine'}) : indisponible`);
      // The validator refused the active version at load: its own reason (the alert line names the rule); `rechargement_echoue` stays for the other causes.
      return { reason: 'descripteur_invalide' };
    }
    try {
      // Execution client of the version (I-09): references resolved by the restricted resolver (R1, R9 at run time, no environment: the
      // allowlist is empty, Q-PAY-19), every request through the egress guard.
      const agg = createAggregatorClient({
        code: a.code, version: v.version, mode: v.mode, descriptor: v.descriptor as unknown as AggregatorDescriptor,
        template: { secret_paths: template?.secret_paths ?? [], fields: template?.fields ?? [] },
        secrets: (name) => secrets[name], params: v.params, envAllowlist: [], envSource: {},
        ...(this.fetchOverride ? { fetch: this.fetchOverride } : {}),
      });
      return { connector: this.describe(a.code, v, agg) };
    } catch (e) {
      // The message of a build error names a descriptor path, never a value (R9 refusals, unusable resolved values).
      this.log.error(`agregateur ${a.code} v${v.version} : construction impossible (${(e as Error).name})`);
      return { reason: 'rechargement_echoue' };
    }
  }

  private describe(code: string, v: PaymentAggregatorVersion, agg: AggregatorHttp): LoadedConnector {
    const d = v.descriptor;
    const payment = isObj(d.payment) ? d.payment : {};
    const methods = isObj(payment.methods) ? payment.methods : {};
    const modes = isObj(d.modes) ? d.modes : {};
    const modeLimits = v.mode && isObj(modes[v.mode]) ? limitsOf((modes[v.mode] as Record<string, unknown>).limits) : {};
    const base = { ...limitsOf(payment.limits), ...modeLimits };
    const status = isObj(payment.status) ? payment.status : {};
    const webhook = isObj(payment.webhook) ? payment.webhook : {};
    return {
      code, version: v.version, source: 'admin', mode: v.mode, agg, timeoutMs: isObj(payment.initiate) && Number.isInteger(payment.initiate.timeout_ms) ? (payment.initiate.timeout_ms as number) : undefined, methods: Object.keys(methods).sort(),
      limits: (method) => ({ ...base, ...limitsOf(isObj(methods[method]) ? (methods[method] as Record<string, unknown>).limits : undefined) }),
      minIntervalS: Number.isInteger(status.min_interval_s) ? (status.min_interval_s as number) : 0,
      keepFields: strArray(webhook.keep_fields),
      redirectHosts: strArray(d.redirect_hosts),
      methodVariant: (method) => {
        const mv = isObj(methods[method]) ? (methods[method] as Record<string, unknown>) : {};
        const fields = Array.isArray(mv.payer_fields) ? mv.payer_fields.filter(isObj) : [];
        return {
          redirect: mv.redirect === true,
          payer_fields: fields
            .filter((f) => (f.name === 'payer_name' || f.name === 'payer_email') && typeof f.format === 'string')
            .map((f) => ({
              name: f.name as 'payer_name' | 'payer_email',
              format: f.format as PayerFieldSpec['format'],
              ...(typeof f.normalize === 'string' ? { normalize: f.normalize as 'none' | 'ascii_alnum_space' | 'lower_trim' } : {}),
              ...(typeof f.min_length === 'number' ? { min_length: f.min_length } : {}),
              ...(typeof f.max_length === 'number' ? { max_length: f.max_length } : {}),
            })),
        };
      },
    };
  }
}
