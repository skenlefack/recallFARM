import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { dbOf, TxContext } from '../common/tx-context';
import { SEND_BUDGET_MS } from '../connectors/send-policy';
import { OutboundMessage } from '../database/entities';
import { MetricsService } from '../metrics/metrics.service';
import { isEmailAddress, maskEmail } from '../common/text';
import { SITE_ACCOUNT_SQL } from '../common/site-account';
import { EMAIL_PROVIDER, EmailProvider, SendOptions, SendResult, SMS_PROVIDER, SmsProvider, WHATSAPP_PROVIDER, WhatsAppProvider } from './providers';

/** Statuses a delivery report writes; `rebondi` (definitive bounce) is reported for e-mails only (connector validation). */
export type DeliveryStatus = 'delivre' | 'echoue' | 'envoye' | 'rebondi';

/** A journaled message, with whether its failure is temporary (from the provider; not a column). */
export type SentMessage = OutboundMessage & { retryable?: boolean };

/** Run-level send options (the journal id is set by the service). */
export type RunOptions = Omit<SendOptions, 'message_id'>;

/** `rf_sms_sent_total{status}` and `rf_email_sent_total{status}`: sent, accepted pending (202), failed, unknown outcome (e.g. 409 on a replayed key). */
const SMS_METRIC_STATUSES = ['sent', 'pending', 'failed', 'unknown'] as const;

/** Adapter of one send: SMS and WhatsApp take (number, text), the e-mail takes the message built from the input. */
interface ChannelSender {
  readonly name: string;
  send(input: OutboundInput, opts: SendOptions): Promise<SendResult>;
}

/** A row "en_file" older than this (send budget + 5 s) is a crashed send: it may be resent with its own id. */
export const RESEND_AFTER_MS = SEND_BUDGET_MS + 5000;

/** Time kept between canStart and the provider's guard for the journal writes. */
const CAN_START_MARGIN_MS = 2000;

/** Status returned (never stored) when nothing was sent because the caller's deadline was too close. */
export const DEFERRED_STATUS = 'reporte';

/**
 * Marker written in `recipient_phone` (NOT NULL) when no number may be journaled: number of a site account never proven (`phone_unproven`),
 * e-mail of a sign-up request whose number was typed but never proven (SIG-L28, loi 2024/017 minimisation).
 */
export const NO_RECIPIENT_PHONE = '-';

export interface OutboundInput {
  channel: 'sms' | 'whatsapp' | 'push' | 'email';
  /** Phone of the recipient account (journal column recipient_phone, also for an e-mail: the address itself is never stored). */
  phone: string;
  /** channel "email": destination address (never stored nor logged in clear) and subject. */
  email?: string;
  subject?: string;
  text: string;
  template_code: string;
  lang?: string;
  user_id?: string | null;
  reminder_id?: string | null;
  alert_event_id?: string | null;
  organisation_id?: string | null;
  plan_offset?: number | null;
  /** Never store the body (OTP codes with a real provider). */
  sensitive?: boolean;
}

/** Sends through the channel adapters and journals every message in outbound_messages (RG-NOT-02). */
@Injectable()
export class MessagingService {
  private readonly logger = new Logger('Messaging');

  private get db() {
    return dbOf(this.ds);
  }

  constructor(
    private readonly ds: DataSource,
    @Inject(SMS_PROVIDER) private readonly sms: SmsProvider,
    @Inject(WHATSAPP_PROVIDER) private readonly whatsapp: WhatsAppProvider,
    private readonly metrics: MetricsService,
    /** Optional so that a context without the e-mail channel still builds; an e-mail is then journaled failed (not_configured). */
    @Optional() @Inject(EMAIL_PROVIDER) private readonly email?: EmailProvider,
  ) {
    // The series of the active SMS and e-mail providers start at 0 (see MetricsService).
    for (const status of SMS_METRIC_STATUSES) this.metrics.smsSent.inc({ provider: this.sms.name, status }, 0);
    if (this.email) for (const status of SMS_METRIC_STATUSES) this.metrics.emailSent.inc({ provider: this.email.name, status }, 0);
  }

  /**
   * True when the message is an SMS or WhatsApp for a SITE account (Q-MDP-01bis, PO 2026-12-08): number typed at the web sign-up and never proven,
   * address proven (`isSiteAccount`). An account invited or imported by a cooperative (no proof at all, often without a smartphone) is NOT filtered:
   * its reminders (rabies included) and the answers to its inbound SMS leave. The login code itself (`otp_sms`) always leaves. No account: not filtered.
   */
  private async toUnprovenNumber(input: OutboundInput): Promise<boolean> {
    if (!input.user_id || input.template_code === 'otp_sms') return false;
    const rows: Array<{ site: boolean }> = await this.db.query(`SELECT ${SITE_ACCOUNT_SQL('u')} AS site FROM users u WHERE u.id = $1`, [input.user_id]);
    return rows.length > 0 && rows[0].site;
  }

  /** The e-mail adapter behind the common shape (destination and subject read from the input), or null when none is configured. */
  private emailSender(): ChannelSender | null {
    const email = this.email;
    if (!email) return null;
    return {
      name: email.name,
      // The template code chooses the provider stream (reminders apart from authentication e-mails, IN-EM-01).
      send: (input, opts) => email.send({ to: input.email ?? '', subject: input.subject ?? '', text: input.text, template_code: input.template_code }, opts),
    };
  }

  /** An SMS or WhatsApp adapter behind the common shape. */
  private phoneSender(p: SmsProvider | WhatsAppProvider): ChannelSender {
    return { name: p.name, send: (input, opts) => p.send(input.phone, input.text, opts) };
  }

  /**
   * True when `deadline` leaves room for a first attempt of the channel provider (callers bound by a lock), plus a
   * margin for the journal writes between this check and the provider's own guard (revue P1.3 m-1).
   */
  canStart(channel: 'sms' | 'whatsapp', deadline: number, now: number = Date.now()): boolean {
    const provider = channel === 'whatsapp' ? this.whatsapp : this.sms;
    return now + (provider.attemptMs ?? 0) + CAN_START_MARGIN_MS <= deadline;
  }

  /** Counts notifications not started for lack of time in a pass (`rf_notifications_deferred_total`). */
  countDeferred(source: 'rappels' | 'escalade', outcome: 'next_pass' | 'lost', n: number): void {
    if (n > 0) this.metrics.notificationsDeferred.inc({ source, outcome }, n);
  }

  get smsProviderName(): string {
    return this.sms.name;
  }

  async record(input: OutboundInput, status: string, extra: Partial<OutboundMessage> = {}): Promise<OutboundMessage> {
    const repo = this.db.getRepository(OutboundMessage);
    return repo.save(
      repo.create({
        reminder_id: input.reminder_id ?? null,
        alert_event_id: input.alert_event_id ?? null,
        organisation_id: input.organisation_id ?? null,
        recipient_user_id: input.user_id ?? null,
        recipient_phone: input.phone,
        channel: input.channel,
        template_code: input.template_code,
        lang: input.lang ?? 'fr',
        body: input.sensitive && !this.storesBody(input.channel) ? null : input.text,
        plan_offset: input.plan_offset ?? null,
        status,
        ...extra,
      }),
    );
  }

  /** Whether the adapter of `channel` may keep message bodies (simulators only); a sensitive body is otherwise never stored. */
  private storesBody(channel: OutboundInput['channel']): boolean {
    if (channel === 'email') return !!this.email?.storesBody;
    return this.sms.storesBody;
  }

  async send(input: OutboundInput, opts: RunOptions = {}): Promise<SentMessage> {
    if (input.channel === 'push') {
      // Push is delivered through the app inbox / sync in the MVP; journaled as sent.
      return this.record(input, 'envoye', { sent_at: new Date(), provider_ref: 'app' });
    }
    if (input.channel === 'email') return this.sendEmail(input, opts);
    // Q-MDP-01 / Q-MDP-01bis (PO 2026-12-08) : jamais de SMS ni de WhatsApp vers le numero non prouve d'un compte du SITE, hors code de connexion ;
    // les comptes invites ou importes (sans preuve, souvent sans smartphone) recoivent leurs messages.
    if (await this.toUnprovenNumber(input)) {
      this.logger.log(`message ${input.template_code} (${input.channel}) non envoye : numero non prouve d un compte du site`);
      return this.record({ ...input, phone: NO_RECIPIENT_PHONE, text: '' }, 'ignore', { error_code: 'phone_unproven' });
    }
    return this.sendWith(input.channel === 'whatsapp' ? this.whatsapp : this.sms, input, opts);
  }

  /**
   * One e-mail, journaled like an SMS (row "en_file" first, our id as idempotency key, outcome stored). Without an e-mail adapter,
   * or without a valid destination, nothing leaves: the row is closed "echoue" (not_configured, invalid_recipient). The address
   * appears in the logs only masked (s***@g***.com).
   */
  private async sendEmail(input: OutboundInput, opts: RunOptions): Promise<SentMessage> {
    const sender = this.emailSender();
    if (!sender) {
      this.logger.error(`e-mail vers ${maskEmail(input.email ?? '')} non envoye : aucun canal e-mail configure`);
      return this.record(input, 'echoue', { provider: null, error_code: 'not_configured' });
    }
    if (!isEmailAddress(input.email)) return this.record(input, 'echoue', { provider: sender.name, error_code: 'invalid_recipient' });
    return this.deliverThrough(sender, input, opts);
  }

  /**
   * Sends again a message left "en_file" by a crash during its send, with THE SAME journal id as `message_id`, hence
   * the same provider idempotency key. The row is first claimed atomically, on the database clock: only a row still
   * "en_file" and queued more than RESEND_AFTER_MS ago is taken, and its queued_at is renewed, so two passes or two
   * instances never resend it together. Returns null when the row was not claimed (recent, already handled, missing).
   */
  async resend(id: string, input: OutboundInput, opts: RunOptions = {}): Promise<SentMessage | null> {
    const res: unknown = await this.db.query(
      `UPDATE outbound_messages SET queued_at = now()
        WHERE id = $1 AND status = 'en_file' AND queued_at < now() - make_interval(secs => $2)
        RETURNING id`,
      [id, RESEND_AFTER_MS / 1000],
    );
    // pg through TypeORM answers [rows, count] for an UPDATE ... RETURNING.
    const claimed = Array.isArray(res) && Array.isArray(res[0]) ? res[0] : res;
    if (!Array.isArray(claimed) || claimed.length === 0) return null;
    const row = await this.db.getRepository(OutboundMessage).findOne({ where: { id } });
    if (!row) return null;
    if (input.channel === 'push') {
      Object.assign(row, { status: 'envoye', sent_at: new Date(), provider_ref: row.provider_ref ?? 'app' });
      return this.db.getRepository(OutboundMessage).save(row);
    }
    if (input.channel === 'email') {
      const sender = this.emailSender();
      return sender ? this.deliverThrough(sender, input, opts, row) : null;
    }
    return this.sendWith(input.channel === 'whatsapp' ? this.whatsapp : this.sms, input, opts, row);
  }

  /**
   * Journals the message first ("en_file"), then sends it with the journal id as idempotency key
   * (`{{message_id}}`, m6), then stores the outcome. A delivery report can quote either reference.
   * `opts` (deadline, throttled connectors) comes from a scheduler run bound by its lock. `existing`: a row already
   * journaled ("en_file") sent again with its own id. The result carries `retryable` (not stored).
   */
  async sendWith(provider: SmsProvider | WhatsAppProvider, input: OutboundInput, opts: RunOptions = {}, existing?: OutboundMessage): Promise<SentMessage> {
    return this.deliverThrough(this.phoneSender(provider), input, opts, existing);
  }

  private async deliverThrough(provider: ChannelSender, input: OutboundInput, opts: RunOptions = {}, existing?: OutboundMessage): Promise<SentMessage> {
    const row: SentMessage = existing ?? (await this.record(input, 'en_file', { provider: provider.name }));
    const deliver = async (): Promise<SentMessage> => {
      const res = await provider.send(input, { ...opts, message_id: row.id });
      // The provider's guard sent nothing (deadline too close): drop the journal row so that the reminder or alert
      // is not seen as handled and leaves again in the next pass (revue P1.3 m-1).
      if (res.error_code === 'deadline') {
        try {
          await this.db.getRepository(OutboundMessage).delete(row.id);
          return Object.assign(row, { status: DEFERRED_STATUS, retryable: true });
        } catch (e) {
          // The row could not be dropped: it must not stay "en_file" (seen as in flight), it is closed as failed.
          this.logger.error(`message ${row.id} non envoye (echeance) et ligne non supprimee : ${(e as Error).message}`);
          Object.assign(row, { status: 'echoue', error_code: 'deadline' });
          return Object.assign(await this.db.getRepository(OutboundMessage).save(row), { retryable: true });
        }
      }
      const sent = res.status === 'envoye';
      const metric = res.status === 'inconnu' ? 'unknown' : !sent ? 'failed' : res.pending ? 'pending' : 'sent';
      if (input.channel === 'sms') this.metrics.smsSent.inc({ provider: provider.name, status: metric });
      if (input.channel === 'email') this.metrics.emailSent.inc({ provider: provider.name, status: metric });
      // A pending send can still fail at the provider without telling us (no status query yet): leave a trace (M1).
      if (res.pending) this.logger.warn(`${provider.name}: message ${row.id} accepte en attente (ref ${res.provider_ref ?? '-'}), issue finale non suivie`);
      if (res.status === 'inconnu') this.logger.warn(`${provider.name}: message ${row.id} d'issue inconnue (${res.error_code ?? '-'}), non relance`);
      Object.assign(row, {
        status: res.status,
        provider_ref: res.provider_ref ?? null,
        error_code: res.error_code ?? null,
        sent_at: sent ? new Date() : null,
        cost_minor: sent && res.cost_minor !== undefined && res.currency ? res.cost_minor : null,
        currency: sent && res.cost_minor !== undefined && res.currency ? res.currency : null,
      });
      const saved: SentMessage = await this.db.getRepository(OutboundMessage).save(row);
      return res.retryable === undefined ? saved : Object.assign(saved, { retryable: res.retryable });
    };
    // Inside a sync change the row stays "en_file" in the transaction and the provider is called after the COMMIT (never on a
    // rollback, never while the change holds its locks): a resent change cannot send the same alert twice (M1).
    if (TxContext.defer(async () => void (await deliver()))) return row;
    return deliver();
  }

  /**
   * Applies a delivery report (DLR) to the message sent by `provider` on `channel` whose provider
   * reference, or our own id (message_id), is `ref`. Statuses never go back (m5):
   * en_file < envoye < echoue | delivre < rebondi. "rebondi" (definitive bounce of an e-mail: dead address, complaint) is final and
   * may follow "delivre" (a bounce or a complaint can arrive after the receiving server accepted the message); "delivre" is final
   * otherwise. A failure or a bounce keeps its code (`errorCode`, else the stored one, else non_delivre / rebond). Returns the rows updated.
   */
  async applyDeliveryReport(provider: string, channel: 'sms' | 'whatsapp' | 'email', ref: string, status: DeliveryStatus, errorCode?: string): Promise<number> {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref);
    const res: [unknown[], number] = await this.db.query(
      `UPDATE outbound_messages
          SET status = $4,
              delivered_at = CASE WHEN $4 = 'delivre' THEN now() ELSE delivered_at END,
              error_code = CASE WHEN $4 = 'echoue' THEN COALESCE($5, error_code, 'non_delivre')
                                WHEN $4 = 'rebondi' THEN COALESCE($5, error_code, 'rebond')
                                ELSE error_code END
        WHERE provider = $1 AND channel = $2
          AND (provider_ref = $3 ${isUuid ? 'OR id = $3::uuid' : ''})
          AND status <> 'rebondi'
          AND NOT (status = 'delivre' AND $4 <> 'rebondi')
          AND NOT ($4 = 'envoye' AND status = 'echoue')
          AND NOT ($4 = status)`,
      [provider, channel, ref, status, errorCode ?? null],
    );
    return res[1] ?? 0;
  }

  /** True when `provider` journaled a message on `channel` whose provider reference, or our id, is `ref` (unmatched delivery reports). */
  async hasJournaledMessage(provider: string, channel: 'sms' | 'whatsapp' | 'email', ref: string): Promise<boolean> {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref);
    const rows: unknown[] = await this.db.query(
      `SELECT 1 FROM outbound_messages WHERE provider = $1 AND channel = $2 AND (provider_ref = $3 ${isUuid ? 'OR id = $3::uuid' : ''}) LIMIT 1`,
      [provider, channel, ref],
    );
    return rows.length > 0;
  }

  async smsSentToday(phone: string, sinceIso: string): Promise<{ total: number; high: number }> {
    const rows: Array<{ total: number; high: number }> = await this.db.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE r.priority IN ('haute','critique'))::int AS high
         FROM outbound_messages o LEFT JOIN reminders r ON r.id = o.reminder_id
        WHERE o.recipient_phone = $1 AND o.channel IN ('sms','whatsapp') AND o.status IN ('envoye','delivre','inconnu')
          AND o.template_code <> 'otp_sms' AND o.queued_at >= $2`,
      [phone, sinceIso],
    );
    return rows[0] ?? { total: 0, high: 0 };
  }

  async usage(accountType: string, accountId: string, period: string, metric = 'sms'): Promise<number> {
    const rows: Array<{ value: number }> = await this.db.query(
      `SELECT value FROM usage_counters WHERE account_type = $1 AND account_id = $2 AND period = $3 AND metric = $4`,
      [accountType, accountId, period, metric],
    );
    return rows[0]?.value ?? 0;
  }

  async incrementUsage(accountType: string, accountId: string, period: string, metric = 'sms', by = 1): Promise<void> {
    await this.db.query(
      `INSERT INTO usage_counters (account_type, account_id, period, metric, value) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (account_type, account_id, period, metric) DO UPDATE SET value = usage_counters.value + EXCLUDED.value`,
      [accountType, accountId, period, metric, by],
    );
  }
}
