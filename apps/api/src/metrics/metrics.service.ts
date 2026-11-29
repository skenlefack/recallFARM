import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';

/** Channels reported even when empty, so that the series exist (a missing series hides an alert). */
const CHANNELS = ['sms', 'whatsapp', 'push', 'voice', 'ussd'];
/** Upper bound of the SQL run at each scrape (a heavy query must never slow the API down). */
const COLLECT_TIMEOUT_MS = 2000;
/** Messages still waiting after this age are not scanned: the oldest one of the window is already far over the alert. */
const WINDOW_DAYS = 14;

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
  readonly remindersRecomputed = new Counter({
    name: 'rf_reminders_recomputed_total',
    help: 'Sujets dont les rappels ont ete recalcules, par declencheur',
    labelNames: ['trigger'] as const,
    registers: [this.registry],
  });
  readonly remindersRecomputeFailures = new Counter({
    name: 'rf_reminders_recompute_failures_total',
    help: 'Recalculs de rappels en echec',
    registers: [this.registry],
  });

  constructor(private readonly ds: DataSource) {
    collectDefaultMetrics({ register: this.registry });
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
      name: 'rf_payments_pending_webhook_oldest_seconds',
      help: 'Age du plus ancien paiement ouvert, en attente de confirmation (0 si aucun)',
      registers: [this.registry],
      async collect() {
        // Unlabelled series cannot be omitted: NaN = unknown (no alert fires on it, never a false 0).
        this.set((await self.oldestOpenPayment()) ?? Number.NaN);
      },
    });
  }

  /** Depth and age per channel of the messages still queued (bounded SQL, null when it could not run). */
  private async outbound(): Promise<Map<string, { depth: number; oldest: number }> | null> {
    const rows = await this.bounded<Array<{ channel: string; depth: string; oldest: string }>>(
      `SELECT channel, count(*)::text AS depth, COALESCE(EXTRACT(EPOCH FROM (now() - min(queued_at))), 0)::text AS oldest
         FROM outbound_messages
        WHERE status = 'en_file' AND queued_at > now() - make_interval(days => ${WINDOW_DAYS})
        GROUP BY channel`,
    );
    return rows && new Map(rows.map((r) => [r.channel, { depth: Number(r.depth), oldest: Math.max(0, Number(r.oldest)) }]));
  }

  private async oldestOpenPayment(): Promise<number | null> {
    const rows = await this.bounded<Array<{ oldest: string }>>(
      `SELECT COALESCE(EXTRACT(EPOCH FROM (now() - min(created_at))), 0)::text AS oldest
         FROM payments WHERE status IN ('initie', 'en_attente', 'a_verifier') AND created_at > now() - make_interval(days => ${WINDOW_DAYS})`,
    );
    return rows && Math.max(0, Number(rows[0]?.oldest ?? 0));
  }

  /** Read-only query with its own statement_timeout; on failure null: the series is left absent (never a false 0), logged, the scrape goes on. */
  private async bounded<T extends unknown[]>(sql: string): Promise<T | null> {
    try {
      return await this.ds.transaction(async (m) => {
        await m.query(`SET LOCAL statement_timeout = ${COLLECT_TIMEOUT_MS}`);
        return (await m.query(sql)) as T;
      });
    } catch (e) {
      this.logger.warn(`collecte de metrique impossible : ${(e as Error).message}`);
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
