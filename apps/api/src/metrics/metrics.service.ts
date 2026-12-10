import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { OPEN_PAYMENT_STATUSES } from '../billing/billing.constants';
import { config } from '../config';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';

/** Channels reported even when empty, so that the series exist (a missing series hides an alert). */
const CHANNELS = ['sms', 'whatsapp', 'push', 'email', 'voice', 'ussd'];
/** Upper bound of the SQL run at each scrape (a heavy query must never slow the API down). */
const COLLECT_TIMEOUT_MS = 2000;

/**
 * Prometheus registry of the API (ADR-010). One registry per instance (never the global one: several Nest applications
 * coexist in tests). No label carries a phone number, an identifier or a farm: only bounded vocabularies.
 */
@Injectable()
export class MetricsService {
  private readonly logger = new Logger('Metrics');
  readonly registry = new Registry();

  readonly httpDuration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'Duree des requetes HTTP (route = modele de route, jamais l URL)',
    labelNames: ['method', 'route', 'status_code'] as const,
    buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [this.registry],
  });
  readonly syncPushChanges = new Counter({
    name: 'rf_sync_push_changes_total',
    help: 'Changements recus par POST /v1/sync/push, par resultat',
    labelNames: ['result'] as const,
    registers: [this.registry],
  });
  readonly smsSent = new Counter({
    name: 'rf_sms_sent_total',
    help: 'SMS remis a un fournisseur, par fournisseur et statut',
    labelNames: ['provider', 'status'] as const,
    registers: [this.registry],
  });
  /** E-mails handed to the e-mail adapter (codes de connexion), per adapter and status (sent, pending, failed, unknown). */
  readonly emailSent = new Counter({
    name: 'rf_email_sent_total',
    help: 'E-mails remis a un fournisseur, par fournisseur et statut',
    labelNames: ['provider', 'status'] as const,
    registers: [this.registry],
  });
  /**
   * Notifications (SMS of reminders or alert escalations) not started because the pass deadline was near.
   * outcome = next_pass (the next pass of the same day sends them) | lost (quiet hours or a new day start before it).
   */
  readonly notificationsDeferred = new Counter({
    name: 'rf_notifications_deferred_total',
    help: 'Notifications reportees faute de temps dans le passage planifie, par source et issue',
    labelNames: ['source', 'outcome'] as const,
    registers: [this.registry],
  });
  readonly remindersRecomputed = new Counter({
    name: 'rf_reminders_recomputed_total',
    help: 'Sujets dont les rappels ont ete recalcules, par declencheur',
    labelNames: ['trigger'] as const,
    registers: [this.registry],
  });
  /** DI-PARC-02: Structures whose nightly snapshots failed (their rows are removed, never left stale); an alert fires on any increase. */
  readonly parcoursImpactFailures = new Counter({
    name: 'rf_parcours_impact_failures_total',
    help: 'Structures dont les instantanes de l apport ont echoue (lignes retirees)',
    registers: [this.registry],
  });
  readonly remindersRecomputeFailures = new Counter({
    name: 'rf_reminders_recompute_failures_total',
    help: 'Recalculs de rappels en echec',
    registers: [this.registry],
  });

  /**
   * Essai (BB-01, revue mineure 1) : echecs de startTrial / recordProof rattrapes par otp/verify et email/verify (le compte est cree sans essai, f-d).
   * kind = pepper (poivre absent ou invalide), unavailable (base indisponible), unexpected (toute autre erreur : a investiguer, alerte).
   */
  readonly trialFailures = new Counter({
    name: 'rf_trial_failures_total',
    help: "Echecs de l'essai rattrapes (compte cree sans essai), par operation et par nature",
    labelNames: ['op', 'kind'] as const,
    registers: [this.registry],
  });

  /** Payment registry (ADR-017 D5): a rebuild that failed keeps the previous registry; an unavailable aggregator refuses new payments. */
  readonly paymentRegistryReloadFailures = new Counter({
    name: 'rf_payment_registry_reload_failures_total',
    help: 'Rechargements du registre des paiements en echec (registre precedent conserve)',
    registers: [this.registry],
  });
  readonly paymentAggregatorsUnavailable = new Gauge({
    name: 'rf_payment_aggregators_unavailable',
    help: 'Agregateurs de la base indisponibles (cle maitresse absente, integrite invalide, secret indechiffrable)',
    registers: [this.registry],
  });
  readonly paymentWithoutRoute = new Gauge({
    name: 'rf_payment_without_route',
    help: '1 : mode connecteur sans aucune route (ni routing.payment du fichier, ni table de routage) : le checkout repond 422 PAY-SUSPENDED',
    registers: [this.registry],
  });
  readonly paymentRefusals = new Counter({
    name: 'rf_payment_refusals_total',
    help: 'Nouveaux paiements refuses avant tout appel a un agregateur, par regle (PAY-SUSPENDED, PAY-LIMIT) et cause (arret, suspendu, disjoncteur, plafond, montant)',
    labelNames: ['rule', 'cause'] as const,
    registers: [this.registry],
  });

  /** R7 (ADR-017 D8): a payment page outside `redirect_hosts` after an accepted outcome. The payment stays pending; someone must look (alert PaymentRedirectRefused). */
  readonly paymentRedirectRefused = new Counter({
    name: 'rf_payment_redirect_refused_total',
    help: 'Pages de paiement refusees (hors https ou redirect_hosts, regle R7, alerte PAY-REDIRECT-HOST), par connecteur',
    labelNames: ['connector'] as const,
    registers: [this.registry],
  });

  /** Q-PAY-28: a change of the routing or of an aggregator by an administrator (after the commit). Neither author nor code as a label. */
  readonly paymentAdminChanges = new Counter({
    name: 'rf_payment_admin_changes_total',
    help: 'Changements du routage ou d un agregateur par un administrateur, par action (alerte PaymentAdminChange)',
    labelNames: ['action'] as const,
    registers: [this.registry],
  });

  /** SEC-01 C01 (BE-07): POST /auth/otp/request refused or turned into a decoy by an abuse guard. reason is a closed vocabulary (never a number or an IP). */
  readonly otpRefusals = new Counter({
    name: 'rf_otp_request_refusals_total',
    help: 'Demandes de code OTP refusees ou transformees en code leurre, par motif (ip_1h, ip_24h, prefix_1h, prefix_24h, new_number_budget, email_1h, email_24h)',
    labelNames: ['reason'] as const,
    registers: [this.registry],
  });
  /** Login codes per channel: `sent` (a real code left for delivery) or `decoy` (same answer, nothing sent). Never a number nor an address. */
  readonly otpCodes = new Counter({
    name: 'rf_otp_codes_total',
    help: 'Demandes de code de connexion par canal (sms, email) et issue (sent = code envoye, decoy = code leurre, rien envoye)',
    labelNames: ['channel', 'outcome'] as const,
    registers: [this.registry],
  });
  /** SIG-L20: budget consumed by the SMS sent to numbers WITHOUT an account (compare with rf_otp_new_number_budget_cap; alert at 80 %). */
  readonly otpNewNumberSms = new Counter({
    name: 'rf_otp_new_number_sms_total',
    help: 'SMS d OTP comptes dans le budget journalier des numeros sans compte (SIG-L20)',
    registers: [this.registry],
  });

  /** Collections that failed (bounded SQL error or timeout), per gauge: a silent series must be visible (alert on it). */
  readonly collectFailures = new Counter({
    name: 'rf_metrics_collect_failures_total',
    help: 'Collectes de jauges en echec (SQL en erreur ou delai depasse), par jauge',
    labelNames: ['gauge'] as const,
    registers: [this.registry],
  });

  constructor(private readonly ds: DataSource) {
    collectDefaultMetrics({ register: this.registry });
    // Known series start at 0: a counter that first appears at 1 makes increase() blind to an isolated event.
    for (const gauge of ['outbound_queue', 'payments_pending', 'sync_cursor', 'sync_cursor_hold', 'reminder_recompute'] as const) this.collectFailures.inc({ gauge }, 0);
    for (const result of ['applied', 'conflict', 'rejected', 'replayed']) this.syncPushChanges.inc({ result }, 0);
    this.remindersRecomputed.inc({ trigger: 'pack_publish' }, 0);
    for (const source of ['rappels', 'escalade']) for (const outcome of ['next_pass', 'lost']) this.notificationsDeferred.inc({ source, outcome }, 0);
    for (const action of ['routage_remplace', 'arret_global', 'reprise_globale', 'suspension', 'reprise', 'activation']) this.paymentAdminChanges.inc({ action }, 0);
    // The breaker alert (increase over refusals by cause) must see the very first refusal.
    this.paymentRefusals.inc({ rule: 'PAY-SUSPENDED', cause: 'disjoncteur' }, 0);
    for (const reason of ['ip_1h', 'ip_24h', 'prefix_1h', 'prefix_24h', 'new_number_budget', 'email_1h', 'email_24h']) this.otpRefusals.inc({ reason }, 0);
    for (const channel of ['sms', 'email']) for (const outcome of ['sent', 'decoy']) this.otpCodes.inc({ channel, outcome }, 0);
    this.otpNewNumberSms.inc(0);
    new Gauge({
      name: 'rf_otp_new_number_budget_cap',
      help: 'Plafond journalier configure des SMS d OTP vers des numeros sans compte (OTP_NEW_NUMBER_SMS_DAILY_CAP)',
      registers: [this.registry],
      collect() {
        this.set(config().otpNewNumberSmsDailyCap);
      },
    });
    // Gauges computed at collection time: read-only, bounded SQL, never fatal for the scrape.
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    new Gauge({
      name: 'rf_outbound_queue_depth',
      help: 'Messages sortants en attente d envoi, par canal',
      labelNames: ['channel'] as const,
      registers: [this.registry],
      async collect() {
        this.reset();
        const rows = await self.outbound();
        if (!rows) return;
        for (const c of CHANNELS) this.set({ channel: c }, rows.get(c)?.depth ?? 0);
        for (const [c, v] of rows) if (!CHANNELS.includes(c)) this.set({ channel: c }, v.depth);
      },
    });
    new Gauge({
      name: 'rf_outbound_oldest_pending_seconds',
      help: 'Age du plus ancien message sortant en attente, par canal (0 si aucun)',
      labelNames: ['channel'] as const,
      registers: [this.registry],
      async collect() {
        this.reset();
        const rows = await self.outbound();
        if (!rows) return;
        for (const c of CHANNELS) this.set({ channel: c }, rows.get(c)?.oldest ?? 0);
        for (const [c, v] of rows) if (!CHANNELS.includes(c)) this.set({ channel: c }, v.oldest);
      },
    });
    new Gauge({
      name: 'rf_sync_cursor_lag',
      help: 'Versions de synchro distribuees au-dessus du curseur de pull : une transaction d ecriture ouverte retient le curseur de tous les appareils (NaN = inconnu)',
      registers: [this.registry],
      async collect() {
        this.set((await self.syncCursorLag()) ?? Number.NaN);
      },
    });
    new Gauge({
      name: 'rf_sync_cursor_hold_age_seconds',
      help: 'Age de la transaction qui retient le curseur de pull (plus petite cle de version verrouillee), 0 si aucune (NaN = inconnu)',
      registers: [this.registry],
      async collect() {
        this.set((await self.syncCursorHoldAge()) ?? Number.NaN);
      },
    });
    new Gauge({
      name: 'rf_payments_pending_webhook_oldest_seconds',
      help: 'Age du plus ancien paiement ouvert, en attente de confirmation (0 si aucun)',
      registers: [this.registry],
      async collect() {
        // Unlabelled series cannot be omitted: NaN = unknown (no alert fires on it, never a false 0).
        this.set((await self.oldestOpenPayment()) ?? Number.NaN);
      },
    });
    new Gauge({
      name: 'rf_reminder_recompute_pending',
      help: 'Sujets en recalcul de rappels en attente (state=pending : repris automatiquement ; state=abandoned : abandonnes, a traiter a la main)',
      labelNames: ['state'] as const,
      registers: [this.registry],
      async collect() {
        this.reset();
        const r = await self.recomputePending();
        if (!r) return;
        this.set({ state: 'pending' }, r.pending);
        this.set({ state: 'abandoned' }, r.abandoned);
      },
    });
    new Gauge({
      name: 'rf_reminder_recompute_oldest_pending_seconds',
      help: 'Age du plus ancien recalcul de rappels en attente par sujet, abandonnes compris (0 si aucun ; NaN = inconnu)',
      registers: [this.registry],
      async collect() {
        this.set((await self.recomputePending())?.oldest ?? Number.NaN);
      },
    });
  }

  /** SQL of the recompute-pending gauges (one small technical table: bounded, read-only). */
  private async recomputePending(): Promise<{ pending: number; abandoned: number; oldest: number } | null> {
    const rows = await this.bounded<Array<{ pending: string; abandoned: string; oldest: string }>>(
      'reminder_recompute',
      `SELECT count(*) FILTER (WHERE abandoned_at IS NULL)::text AS pending, count(*) FILTER (WHERE abandoned_at IS NOT NULL)::text AS abandoned,
              COALESCE(EXTRACT(EPOCH FROM (now() - min(since))), 0)::text AS oldest FROM reminder_recompute_pending`,
    );
    return rows && { pending: Number(rows[0]?.pending ?? 0), abandoned: Number(rows[0]?.abandoned ?? 0), oldest: Math.max(0, Number(rows[0]?.oldest ?? 0)) };
  }

  /** SQL of rf_sync_cursor_lag: versions handed out but not yet below the pull cursor (a write transaction in flight holds it back). */
  private async syncCursorLag(): Promise<number | null> {
    const rows = await this.bounded<Array<{ lag: string }>>('sync_cursor', `SELECT (CASE WHEN is_called THEN last_value ELSE greatest(last_value - 1, 0) END - rf_sync_safe_cursor())::text AS lag FROM sync_version_seq`);
    return rows && Math.max(0, Number(rows[0]?.lag ?? 0));
  }

  /**
   * Age of the transaction that holds the lowest shared version lock of this database (the one holding the pull cursor back); 0 when none.
   * Alert on this age, not on the lag in versions: under continuous traffic the lag is positive without any transaction being stuck.
   */
  private async syncCursorHoldAge(): Promise<number | null> {
    // Fonction SECURITY DEFINER (migration 017) : le role applicatif n'a pas pg_read_all_stats, il ne recoit qu'un nombre de secondes.
    const rows = await this.bounded<Array<{ age: string | null }>>('sync_cursor_hold', `SELECT rf_sync_cursor_hold_age()::text AS age`);
    return rows && Math.max(0, Number(rows[0]?.age ?? 0));
  }

  /** The SQL shared by the two outbound gauges: one run per collection (the gauges are collected together). */
  private outboundInFlight: Promise<Map<string, { depth: number; oldest: number }> | null> | null = null;

  private outbound(): Promise<Map<string, { depth: number; oldest: number }> | null> {
    if (this.outboundInFlight) return this.outboundInFlight;
    // Served by the partial index outbound_pending_idx (channel, queued_at) WHERE status = 'en_file': no time window,
    // an old orphan stays visible until it is settled.
    const run = this.bounded<Array<{ channel: string; depth: string; oldest: string }>>(
      'outbound_queue',
      `SELECT channel, count(*)::text AS depth, EXTRACT(EPOCH FROM (now() - min(queued_at)))::text AS oldest
         FROM outbound_messages WHERE status = 'en_file' GROUP BY channel`,
    )
      .then((rows) => rows && new Map(rows.map((r) => [r.channel, { depth: Number(r.depth), oldest: Math.max(0, Number(r.oldest)) }])))
      .finally(() => {
        this.outboundInFlight = null;
      });
    this.outboundInFlight = run;
    return run;
  }

  private async oldestOpenPayment(): Promise<number | null> {
    // Statuses come from the code constant (never from a request); the literal list lets the planner use payments_open_age_idx.
    const list = OPEN_PAYMENT_STATUSES.map((st) => `'${st}'`).join(', ');
    const rows = await this.bounded<Array<{ age: string }>>(
      'payments_pending',
      `SELECT EXTRACT(EPOCH FROM (now() - created_at))::text AS age FROM payments WHERE status IN (${list}) ORDER BY created_at LIMIT 1`,
    );
    return rows && Math.max(0, Number(rows[0]?.age ?? 0));
  }

  /** Read-only query with its own statement_timeout; on failure null: the series is left absent (never a false 0), counted, logged. */
  private async bounded<T extends unknown[]>(gauge: 'outbound_queue' | 'payments_pending' | 'sync_cursor' | 'sync_cursor_hold' | 'reminder_recompute', sql: string): Promise<T | null> {
    try {
      return await this.ds.transaction(async (m) => {
        await m.query(`SET LOCAL statement_timeout = ${COLLECT_TIMEOUT_MS}`);
        return (await m.query(sql)) as T;
      });
    } catch (e) {
      this.collectFailures.inc({ gauge });
      this.logger.warn(`collecte de metrique impossible (${gauge}) : ${(e as Error).message}`);
      return null;
    }
  }

  contentType(): string {
    return 'text/plain; version=0.0.4; charset=utf-8';
  }

  render(): Promise<string> {
    return this.registry.metrics();
  }
}
