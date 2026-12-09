import { Injectable, Logger } from '@nestjs/common';
import { Counter } from 'prom-client';
import { DataSource, EntityManager } from 'typeorm';
import { KvService } from '../../common/kv.service';
import { isEmailAddress, maskEmail, renderTemplate } from '../../common/text';
import { dbOf, TxContext } from '../../common/tx-context';
import { Subscription } from '../../database/entities';
import { MetricsService } from '../../metrics/metrics.service';
import { MessagingService, OutboundInput } from '../../notifications/messaging.service';
import { entitlementState } from '../../params/engine/entitlements';
import { ParamsService, PlanInfo, TrialInfo } from '../../params/params.service';
import { EntitlementsService, grantOf, localDate } from '../entitlements.service';
import { EMAIL_ELIGIBLE_SQL } from '../purge-notice/purge-notice.rules';
import { AccountNoticeTemplate, dueTrialOffsets, formatLastDay, READ_ONLY_NOTICE, readOnlyNoticeSince, TRIAL_NOTICE } from './account-notices.rules';

/** Advisory lock space of billing (ADR-013 R2, space 1), key per account: the check and the journal row of a notice are written under it. */
export const ADVISORY_SPACE_BILLING = 1;
/** contact.recent_bounce of docs/contracts/rappels-email.spec.json: a definitive bounce in the last 30 days (and after the proof) stops the e-mails. */
export const RECENT_BOUNCE_DAYS = 30;
/** Accounts examined per pass for the read-only notice (bounded work under the pass lock; the next pass goes on). */
export const READ_ONLY_BATCH = 500;
/** Keyset cursor of the read-only candidates between passes (MAJ-4), forgotten after a week without a pass. */
export const READ_ONLY_CURSOR_KEY = 'account-notices:read-only:cursor';
const READ_ONLY_CURSOR_TTL_MS = 7 * 86_400_000;
/** How long a `would_send` is remembered (enforcement off), so that the counter counts a notice once, not once per pass. */
const WOULD_SEND_TTL_MS = 40 * 86_400_000;

/** What happened to one due notice (label `outcome` of rf_account_notices_total, a bounded vocabulary). */
export type NoticeOutcome = 'sent' | 'would_send' | 'already_sent' | 'no_address' | 'no_template';

export interface NoticePassResult {
  enforcement: 'on' | 'off';
  trial_notice: Partial<Record<NoticeOutcome, number>>;
  read_only_notice: Partial<Record<NoticeOutcome, number>>;
}

/** The pieces of the country packs a pass needs, read once per country and pass. */
interface CountryCatalog {
  tz: string;
  trial: TrialInfo | null;
  plans: PlanInfo[];
  offered: PlanInfo[];
  resolved: Awaited<ReturnType<ParamsService['resolveBase']>>;
}

/** One due notice: the account, the template, its offset (trial) and the lower bound of the idempotence window. */
interface DueNotice {
  user_id: string;
  template: AccountNoticeTemplate;
  offset: number | null;
  since: Date;
  vars: Record<string, string>;
}

/**
 * Account notices by e-mail (BB-04 a, contract x-account-notices of the fragment inscription-essai 0.5.0, D-11, ADR-018):
 *  - `trial_notice` on the local days `trial.last_day - d` for each d of `trial.notices_days_before_end`, from 08:00 local time;
 *  - `read_only_notice` once per read-only period (`read_only_since`), after a trial or a subscription.
 * Channel e-mail only (the app channel is the banner of EntitlementsView, no SMS); to a VERIFIED address that is valid and has no recent bounce;
 * no filter on the reminders consent (information on the account, T-01). Idempotent: one `outbound_messages` row at most per (account, template,
 * offset) in the window, checked and written in one transaction under the advisory lock of the account (ADR-013), so two concurrent passes send once.
 * TRIAL_ENFORCEMENT=off (Q-V3-01): NOTHING is sent, the pass counts what it would have sent (`rf_account_notices_total{outcome="would_send"}`).
 */
@Injectable()
export class AccountNoticesService {
  private readonly logger = new Logger('AccountNotices');
  readonly counter: Counter<'template' | 'outcome'>;
  /** Accounts examined per pass for the read-only notice (READ_ONLY_BATCH; smaller in the tests). */
  readOnlyBatch = READ_ONLY_BATCH;

  private get db(): EntityManager {
    return dbOf(this.ds);
  }

  constructor(
    private readonly ds: DataSource,
    private readonly params: ParamsService,
    private readonly entitlements: EntitlementsService,
    private readonly messaging: MessagingService,
    private readonly metrics: MetricsService,
    /** Remembers a `would_send` (enforcement off) so that it is counted once. */
    private readonly kv: KvService,
  ) {
    const name = 'rf_account_notices_total';
    this.counter =
      (metrics.registry.getSingleMetric(name) as Counter<'template' | 'outcome'> | undefined) ??
      new Counter({ name, help: 'Avis de compte (fin d essai, lecture seule) par gabarit et issue ; would_send = aurait ete envoye (TRIAL_ENFORCEMENT=off)', labelNames: ['template', 'outcome'] as const, registers: [metrics.registry] });
    for (const template of [TRIAL_NOTICE, READ_ONLY_NOTICE]) for (const outcome of ['sent', 'would_send']) this.counter.inc({ template, outcome }, 0);
  }

  /** One pass (the scheduler runs it under its lock): the trial notices due now, then the read-only notices. */
  async run(now = new Date()): Promise<NoticePassResult> {
    const countries = new Map<string, Promise<CountryCatalog>>();
    const catalog = (country: string) => {
      let c = countries.get(country);
      if (!c) countries.set(country, (c = this.catalog(country)));
      return c;
    };
    const result: NoticePassResult = { enforcement: this.entitlements.enforced ? 'on' : 'off', trial_notice: {}, read_only_notice: {} };
    for (const due of await this.dueTrialNotices(now, catalog)) this.tally(result, due.template, await this.deliver(due, now, catalog));
    for (const due of await this.dueReadOnlyNotices(now, catalog)) this.tally(result, due.template, await this.deliver(due, now, catalog));
    return result;
  }

  private tally(result: NoticePassResult, template: AccountNoticeTemplate, outcome: NoticeOutcome): void {
    const bucket = result[template];
    bucket[outcome] = (bucket[outcome] ?? 0) + 1;
    this.counter.inc({ template, outcome });
  }

  private async catalog(country: string): Promise<CountryCatalog> {
    const resolved = await this.params.resolveBase(country);
    return { tz: await this.params.countryTimezone(country), trial: this.params.trial(resolved), plans: this.params.plans(resolved), offered: this.params.offeredPlans(resolved), resolved };
  }

  /** Running trials (status essai, trial code, not over) of accounts neither deleted, suspended nor closed, with the offsets due now. */
  private async dueTrialNotices(now: Date, catalog: (country: string) => Promise<CountryCatalog>): Promise<DueNotice[]> {
    const rows: Array<{ user_id: string; country: string; started_at: Date | string; expires_at: Date | string }> = await this.db.query(
      `SELECT u.id AS user_id, u.country, s.started_at, s.expires_at
         FROM subscriptions s JOIN users u ON u.id = s.account_id
        WHERE s.account_type = 'user' AND s.status = 'essai' AND s.trial_code IS NOT NULL AND s.started_at IS NOT NULL AND s.expires_at > $1
          AND u.deleted_at IS NULL AND u.account_status NOT IN ('suspendu', 'cloture')
        ORDER BY u.id`,
      [now],
    );
    const out: DueNotice[] = [];
    for (const r of rows) {
      const cat = await catalog(r.country);
      if (!cat.trial) continue;
      const expires = new Date(r.expires_at);
      const lastDay = localDate(expires.getTime() - 1, cat.tz);
      for (const d of dueTrialOffsets({ expires_at: expires, tz: cat.tz, offsets: cat.trial.notices_days_before_end, now })) {
        out.push({ user_id: r.user_id, template: TRIAL_NOTICE, offset: d, since: new Date(r.started_at), vars: { last_day: formatLastDay(lastDay) } });
      }
    }
    return out;
  }

  /**
   * Accounts whose OWN subscription row has ended (trial: its end; paid: its grace, else its end; or suspended, closed), not yet notified since that end,
   * with a verified address; for each, the state of ALL its rights (own and organisations', annexe A, as EntitlementsService builds it) decides.
   * The state is computed as under TRIAL_ENFORCEMENT=on (retired plans give no right) so that `would_send` counts what `on` would send.
   */
  private async dueReadOnlyNotices(now: Date, catalog: (country: string) => Promise<CountryCatalog>): Promise<DueNotice[]> {
    // Keyset cursor kept between passes (MAJ-4): an account examined without a notice (organisation rights, enforcement off) does not hold the batch
    // at every pass; the batch walks the candidates in id order and starts again from the beginning after the last one.
    const cursor = await this.kv.get(READ_ONLY_CURSOR_KEY);
    const rows: Array<{ user_id: string; country: string }> = await this.db.query(
      `SELECT u.id AS user_id, u.country
         FROM subscriptions s JOIN users u ON u.id = s.account_id
        WHERE s.account_type = 'user' AND u.deleted_at IS NULL AND u.account_status NOT IN ('suspendu', 'cloture')
          AND u.email_verified_at IS NOT NULL AND ${EMAIL_ELIGIBLE_SQL('u', 'NULL', '$1', '$5')}
          AND ($4::uuid IS NULL OR u.id > $4::uuid)
          AND (s.status IN ('suspendu', 'cloture')
               OR (s.status = 'essai' AND s.expires_at <= $1)
               OR (s.status <> 'essai' AND COALESCE(s.grace_until, s.expires_at) <= $1))
          AND NOT EXISTS (SELECT 1 FROM outbound_messages o
                           WHERE o.recipient_user_id = u.id AND o.channel = 'email' AND o.template_code = $2
                             AND o.queued_at >= COALESCE(CASE WHEN s.status = 'essai' THEN s.expires_at ELSE COALESCE(s.grace_until, s.expires_at) END, s.updated_at))
        ORDER BY u.id LIMIT $3`,
      [now, READ_ONLY_NOTICE, this.readOnlyBatch, cursor, RECENT_BOUNCE_DAYS],
    );
    if (rows.length === this.readOnlyBatch) {
      await this.kv.set(READ_ONLY_CURSOR_KEY, rows[rows.length - 1].user_id, READ_ONLY_CURSOR_TTL_MS);
      this.logger.warn(`avis de lecture seule : ${this.readOnlyBatch} comptes examines, la suite a la prochaine passe`);
    } else if (cursor) await this.kv.del(READ_ONLY_CURSOR_KEY);
    const out: DueNotice[] = [];
    for (const r of rows) {
      const since = readOnlyNoticeSince(await this.stateOf(r.user_id, await catalog(r.country), now));
      if (since) out.push({ user_id: r.user_id, template: READ_ONLY_NOTICE, offset: null, since, vars: {} });
    }
    return out;
  }

  /** State of the rights of an account (its own row and its organisations' rows, annexe A), as under enforcement. */
  private async stateOf(userId: string, cat: CountryCatalog, now: Date) {
    const subs: Subscription[] = (
      await this.db.query(
        `SELECT s.* FROM subscriptions s
          WHERE (s.account_type = 'user' AND s.account_id = $1)
             OR (s.account_type = 'organisation' AND s.account_id IN (SELECT organisation_id FROM memberships WHERE user_id = $1 AND status = 'actif' AND deleted_at IS NULL))`,
        [userId],
      )
    ).map((r: Record<string, unknown>) => ({ ...r, expires_at: toDate(r.expires_at), grace_until: toDate(r.grace_until), started_at: toDate(r.started_at) }) as Subscription);
    const grants = subs.map((s) => grantOf(s, cat, true)).filter((g) => g !== null);
    return entitlementState({ now, grants });
  }

  /**
   * One due notice. The address is read (verified, valid, no recent bounce), the journal is checked for this notice since [since], the template is
   * resolved. Enforcement off: nothing is written nor sent, `would_send` is counted once per notice (remembered in the KV store). On: all of it in ONE
   * transaction under the advisory lock of the account, then the message is journaled; the provider is called after the COMMIT (TxContext.defer).
   */
  private async deliver(due: DueNotice, now: Date, catalog: (country: string) => Promise<CountryCatalog>): Promise<NoticeOutcome> {
    if (!this.entitlements.enforced) {
      const c = await this.prepare(due, now, catalog);
      if ('outcome' in c) return c.outcome;
      const key = `account-notice:would:${due.template}:${due.user_id}:${due.offset ?? '-'}:${due.since.getTime()}`;
      return (await this.kv.setNx(key, '1', WOULD_SEND_TTL_MS)) ? 'would_send' : 'already_sent';
    }
    const { result, after } = await TxContext.transaction(this.ds, async () => {
      await this.db.query(`SELECT pg_advisory_xact_lock($1, hashtext($2))`, [ADVISORY_SPACE_BILLING, `account-notice:${due.user_id}`]);
      const c = await this.prepare(due, now, catalog);
      if ('outcome' in c) return c.outcome;
      await this.messaging.send(c.message);
      return 'sent' as const;
    });
    await after();
    return result;
  }

  /** The message of a due notice, or why there is none (no usable address, already journaled, no template). Reads through the current transaction. */
  private async prepare(due: DueNotice, now: Date, catalog: (country: string) => Promise<CountryCatalog>): Promise<{ outcome: NoticeOutcome } | { message: OutboundInput }> {
    const account: Array<{ phone: string; email: string | null; locale: string | null; country: string; bounced: boolean }> = await this.db.query(
      `SELECT u.phone, u.email, u.locale, u.country,
              EXISTS (SELECT 1 FROM outbound_messages o
                       WHERE o.recipient_user_id = u.id AND o.channel = 'email' AND o.status = 'rebondi'
                         AND o.queued_at > GREATEST($2::timestamptz - make_interval(days => $3), u.email_verified_at)) AS bounced
         FROM users u
        WHERE u.id = $1 AND u.deleted_at IS NULL AND u.account_status NOT IN ('suspendu', 'cloture') AND u.email_verified_at IS NOT NULL`,
      [due.user_id, now, RECENT_BOUNCE_DAYS],
    );
    const a = account[0];
    if (!a || !isEmailAddress(a.email) || a.bounced) return { outcome: 'no_address' };
    const sent: unknown[] = await this.db.query(
      `SELECT 1 FROM outbound_messages
        WHERE recipient_user_id = $1 AND channel = 'email' AND queued_at >= $2 AND template_code = $3 AND plan_offset IS NOT DISTINCT FROM $4 LIMIT 1`,
      [due.user_id, due.since, due.template, due.offset],
    );
    if (sent.length) return { outcome: 'already_sent' };
    const lang = a.locale ?? 'fr';
    const mail = this.params.emailTemplate((await catalog(a.country)).resolved, due.template, lang);
    if (!mail) {
      this.logger.error(`avis ${due.template} non envoye a ${maskEmail(a.email)} : aucun gabarit e-mail dans les packs (${a.country}, ${lang})`);
      return { outcome: 'no_template' };
    }
    return {
      message: {
        channel: 'email', phone: a.phone, email: a.email, subject: mail.subject, text: renderTemplate(mail.text, due.vars),
        template_code: due.template, lang, user_id: due.user_id, plan_offset: due.offset,
      },
    };
  }
}

const toDate = (v: unknown): Date | null => (v ? new Date(v as string | Date) : null);
