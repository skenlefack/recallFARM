import { Injectable, Logger } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { dateIn, deploymentZone, zoneStartUtc } from '../../common/dates';
import { renderTemplate } from '../../common/text';
import { dbOf, TxContext } from '../../common/tx-context';
import { config } from '../../config';
import { MessagingService } from '../../notifications/messaging.service';
import { ParamsService } from '../../params/params.service';
import { publicAppBase } from '../../users/link-tokens';
import { RECENT_BOUNCE_DAYS } from '../notices/account-notices.service';
import {
  EMAIL_ELIGIBLE_SQL, emailEligible, loginLink, noticeDate, PURGE_NOTICE_EMAIL, PURGE_NOTICE_SMS, PurgeNoticeRecipient, SMS_ELIGIBLE_SQL, smsEligible, smsSegments,
} from './purge-notice.rules';

/** Statuses of an external message that make the notice DELIVERED (notice.delivery B1): never `inconnu`, `echoue` nor `rebondi`. */
export const DELIVERED_STATUSES: readonly string[] = ['envoye', 'delivre'];

/** Options of one sending pass, given by the purge command (DI-02) from purge-decouverte.criteria.json and the operating budgets (OPS-01). */
export interface PurgeNoticePass {
  run_id: string;
  /** notice.days_before of the criteria (date written in the notice). */
  days_before: number;
  /** PURGE_NOTICE_SMS_DAILY_CAP, in segments, counted from the local midnight of the deployment. */
  sms_daily_cap: number;
  /** PURGE_NOTICE_EMAIL_DAILY_CAP, in messages. */
  email_daily_cap: number;
  /** Items examined by this call (the waves of the command); default 3000 (notice.waves.max_accounts_per_day). */
  limit?: number;
  now?: Date;
}

export interface PurgeNoticeChannelReport {
  sent: number;
  not_eligible: number;
  budget_reached: number;
  no_template: number;
}
export interface PurgeNoticeReport {
  run_id: string;
  items: number;
  sms: PurgeNoticeChannelReport;
  email: PurgeNoticeChannelReport;
  /** Items of the pass with the message in the application only (no eligible address, no proven number, or deleted since), counted at each pass. */
  app_only: number;
  /** Items whose notice_sent_at is set after the recomputation (a channel delivered). */
  delivered: number;
}

type Channel = 'sms' | 'email';
const DEFAULT_LIMIT = 3000;
const empty = (): PurgeNoticeChannelReport => ({ sent: 0, not_eligible: 0, budget_reached: 0, no_template: 0 });

/**
 * Per item of the pass ($1, or only the account $2): the oldest timestamp of a DELIVERED channel (see recomputeNoticeSentAt). Kept apart from the UPDATE:
 * it only READS users.email_verified_at (the address was verified at the send, purge 1.4.0); the writers rule (email-proof-writers.spec.ts) reads a SET.
 */
const DELIVERED_AT_SQL = `SELECT i2.id, LEAST(
    CASE WHEN EXISTS (SELECT 1 FROM outbound_messages o WHERE o.recipient_user_id = i2.user_id AND o.channel = 'sms' AND o.template_code = $3
                        AND o.status = ANY($5::text[]) AND o.queued_at >= r.created_at) THEN i2.notice_sms_at END,
    CASE WHEN EXISTS (SELECT 1 FROM outbound_messages o WHERE o.recipient_user_id = i2.user_id AND o.channel = 'email' AND o.template_code = $4
                        AND o.status = ANY($5::text[]) AND o.queued_at >= r.created_at
                        AND u.email_verified_at IS NOT NULL AND u.email_verified_at <= o.queued_at) THEN i2.notice_email_at END,
    i2.notice_app_at) AS at
  FROM account_purge_items i2 JOIN account_purge_runs r ON r.id = i2.run_id JOIN users u ON u.id = i2.user_id
  WHERE i2.run_id = $1 AND ($2::uuid IS NULL OR i2.user_id = $2::uuid)`;

/**
 * `notice_sent_at` of the items of [runId] (all, or the one of [userId]) recomputed from the statuses of the moment (notice.delivery, recompute): the oldest
 * timestamp `notice_<canal>_at` of a channel DELIVERED: SMS or e-mail whose journal row (template purge_notice_sms / purge_notice_email, of the account,
 * since the creation of the pass) is `envoye` or `delivre` (purge 1.4.0: the e-mail only when the address was VERIFIED at the send, email_verified_at <= queued_at); the application when the display was acknowledged (`notice_app_at`). None delivered: NULL
 * (never erased). Exported for DI-02, which re-reads it under lock in the erasure transaction. Returns the number of items with a date.
 */
export async function recomputeNoticeSentAt(m: EntityManager, runId: string, userId?: string): Promise<number> {
  await m.query(
    `UPDATE account_purge_items i SET notice_sent_at = d.at, updated_at = now() FROM (${DELIVERED_AT_SQL}) d WHERE i.id = d.id AND i.notice_sent_at IS DISTINCT FROM d.at`,
    [runId, userId ?? null, PURGE_NOTICE_SMS, PURGE_NOTICE_EMAIL, DELIVERED_STATUSES],
  );
  const dated: Array<{ n: string }> = await m.query(
    `SELECT count(*) AS n FROM account_purge_items WHERE run_id = $1 AND ($2::uuid IS NULL OR user_id = $2::uuid) AND notice_sent_at IS NOT NULL`,
    [runId, userId ?? null],
  );
  return Number(dated[0]?.n ?? 0);
}

/**
 * BB-04 (b): sends the purge notice of a pass in phase `preavis` (purge-decouverte.criteria.json 1.4.0, D-11 point 10, Q-D14-02): SMS AND e-mail at the
 * same time, without fallback (a failure of one triggers nothing more), plus the message in the application (GET /v1/me purge_notice, acknowledged by
 * POST /v1/me/purge-notice/seen). Account information (T-01): no filter of the reminders consent. SMS to a PROVEN number only; e-mail by the address rule
 * of the PO. At most one send per (account, pass, channel): the item is locked (FOR UPDATE), only the eligible channels WITHOUT their timestamp are sent,
 * and the timestamp is written in the transaction that journals the message (the provider is called after the COMMIT). A resumed pass sends only the
 * missing channels. NOT triggered in wave 3: the purge command (DI-02, vague 4) calls it; no route, no scheduler.
 */
@Injectable()
export class PurgeNoticeSender {
  private readonly logger = new Logger('PurgeNotice');

  private get db(): EntityManager {
    return dbOf(this.ds);
  }

  constructor(
    private readonly ds: DataSource,
    private readonly params: ParamsService,
    private readonly messaging: MessagingService,
  ) {}

  async sendRun(pass: PurgeNoticePass): Promise<PurgeNoticeReport> {
    const now = pass.now ?? new Date();
    const run: Array<{ status: string }> = await this.db.query(`SELECT status FROM account_purge_runs WHERE id = $1`, [pass.run_id]);
    if (run[0]?.status !== 'preavis') throw new Error(`preavis de purge : la passe ${pass.run_id} n'est pas en phase preavis (${run[0]?.status ?? 'inconnue'}) : rien n'est envoye`);
    const link = loginLink(publicAppBase());
    if (!link) throw new Error('preavis de purge : PUBLIC_APP_URL absente ou non https : aucun lien de connexion, rien n est envoye');
    const used = await this.usedToday(now);
    const budget = { sms: pass.sms_daily_cap - used.sms, email: pass.email_daily_cap - used.email };
    // Only items with a channel still to send: eligible (same rules as sendItem), not timestamped, and with budget left (MAJ-4: no starvation).
    const items: Array<{ id: string }> = await this.db.query(
      `SELECT i.id FROM account_purge_items i JOIN users u ON u.id = i.user_id AND u.deleted_at IS NULL
        WHERE i.run_id = $1 AND i.status = 'a_traiter'
          AND (($3 AND i.notice_sms_at IS NULL AND ${SMS_ELIGIBLE_SQL('u')})
               OR ($4 AND i.notice_email_at IS NULL AND ${EMAIL_ELIGIBLE_SQL('u', '$5', '$6', '$7')}))
        ORDER BY i.created_at, i.id LIMIT $2`,
      [pass.run_id, pass.limit ?? DEFAULT_LIMIT, budget.sms > 0, budget.email > 0, config().signupCutoverAt, now, RECENT_BOUNCE_DAYS],
    );
    // Items with no eligible external channel at all: the message in the application only (dry-run report); never selected above.
    const appOnly: Array<{ n: string }> = await this.db.query(
      `SELECT count(*) AS n FROM account_purge_items i JOIN users u ON u.id = i.user_id
        WHERE i.run_id = $1 AND i.status = 'a_traiter' AND (u.deleted_at IS NOT NULL OR NOT (${SMS_ELIGIBLE_SQL('u')} OR ${EMAIL_ELIGIBLE_SQL('u', '$2', '$3', '$4')}))`,
      [pass.run_id, config().signupCutoverAt, now, RECENT_BOUNCE_DAYS],
    );
    const report: PurgeNoticeReport = { run_id: pass.run_id, items: items.length, sms: empty(), email: empty(), app_only: Number(appOnly[0]?.n ?? 0), delivered: 0 };
    for (const item of items) {
      const { result, after } = await TxContext.transaction(this.ds, () => this.sendItem(item.id, pass, link, budget, now));
      await after();
      for (const c of ['sms', 'email'] as const) if (result[c]) report[c][result[c]!] += 1;
    }
    report.delivered = await recomputeNoticeSentAt(this.db, pass.run_id);
    this.logger.log(`preavis de purge ${pass.run_id} : ${JSON.stringify(report)}`);
    return report;
  }

  /**
   * What the notice used today (local midnight of the deployment), in the units of the caps: SMS in SEGMENTS (F-1: the same unit as the decrement of the
   * pass; a body already erased counts one segment, the template fits in one, sms_length m4), e-mails in messages.
   */
  private async usedToday(now: Date): Promise<{ sms: number; email: number }> {
    const since = zoneStartUtc(dateIn(now, deploymentZone()), deploymentZone());
    const rows: Array<{ channel: string; body: string | null }> = await this.db.query(
      `SELECT channel, body, 1 AS used_today FROM outbound_messages WHERE template_code IN ($1, $2) AND queued_at >= $3`,
      [PURGE_NOTICE_SMS, PURGE_NOTICE_EMAIL, since],
    );
    let sms = 0;
    let email = 0;
    for (const r of rows) {
      if (r.channel === 'sms') sms += r.body ? smsSegments(r.body) : 1;
      else if (r.channel === 'email') email += 1;
    }
    return { sms, email };
  }

  /** One item, in its transaction: what each channel did (absent: already timestamped, nothing to do). */
  private async sendItem(itemId: string, pass: PurgeNoticePass, link: string, budget: Record<Channel, number>, now: Date): Promise<Partial<Record<Channel, keyof PurgeNoticeChannelReport>>> {
    const m = this.db;
    const locked: Array<{ user_id: string; notice_sms_at: Date | null; notice_email_at: Date | null }> = await m.query(
      `SELECT i.user_id, i.notice_sms_at, i.notice_email_at FROM account_purge_items i JOIN account_purge_runs r ON r.id = i.run_id
        WHERE i.id = $1 AND i.status = 'a_traiter' AND r.status = 'preavis' FOR UPDATE OF i`,
      [itemId],
    );
    const item = locked[0];
    if (!item) return {};
    const users: Array<PurgeNoticeRecipient & { phone: string; locale: string | null; country: string }> = await m.query(
      `SELECT u.phone, u.phone_verified_at, u.email, u.email_verified_at, u.created_at, u.locale, u.country,
              EXISTS (SELECT 1 FROM outbound_messages b WHERE b.recipient_user_id = u.id AND b.channel = 'email' AND b.status = 'rebondi'
                        AND b.queued_at > GREATEST($2::timestamptz - make_interval(days => $3), COALESCE(u.email_verified_at, '-infinity'::timestamptz))) AS bounced
         FROM users u WHERE u.id = $1 AND u.deleted_at IS NULL`,
      [item.user_id, now, RECENT_BOUNCE_DAYS],
    );
    const u = users[0];
    if (!u) return { sms: 'not_eligible', email: 'not_eligible' };
    const lang = u.locale ?? 'fr';
    const r = await this.params.resolveBase(u.country);
    const vars = { date: noticeDate(now, pass.days_before, await this.params.countryTimezone(u.country)), link };
    const out: Partial<Record<Channel, keyof PurgeNoticeChannelReport>> = {};
    if (!item.notice_sms_at) {
      const text = this.params.template(r, PURGE_NOTICE_SMS, 'sms', lang);
      const body = text ? renderTemplate(text, vars) : null;
      const segments = body ? smsSegments(body) : 0;
      if (!smsEligible(u)) out.sms = 'not_eligible';
      else if (!body) out.sms = this.noTemplate('sms', u.country, lang);
      else if (budget.sms < segments) out.sms = 'budget_reached';
      else {
        if (segments > 1) this.logger.warn(`preavis de purge : SMS de ${segments} segments (${u.country}, ${lang}) : le gabarit doit tenir en un segment (sms_length m4)`);
        await this.messaging.send({ channel: 'sms', phone: u.phone, text: body, template_code: PURGE_NOTICE_SMS, lang, user_id: item.user_id });
        await m.query(`UPDATE account_purge_items SET notice_sms_at = now(), updated_at = now() WHERE id = $1`, [itemId]);
        budget.sms -= segments;
        out.sms = 'sent';
      }
    }
    if (!item.notice_email_at) {
      const mail = this.params.emailTemplate(r, PURGE_NOTICE_EMAIL, lang);
      if (!emailEligible(u, config().signupCutoverAt)) out.email = 'not_eligible';
      else if (!mail) out.email = this.noTemplate('email', u.country, lang);
      else if (budget.email < 1) out.email = 'budget_reached';
      else {
        await this.messaging.send({
          channel: 'email', phone: u.phone, email: u.email!, subject: renderTemplate(mail.subject, vars), text: renderTemplate(mail.text, vars),
          template_code: PURGE_NOTICE_EMAIL, lang, user_id: item.user_id,
        });
        await m.query(`UPDATE account_purge_items SET notice_email_at = now(), updated_at = now() WHERE id = $1`, [itemId]);
        budget.email -= 1;
        out.email = 'sent';
      }
    }
    return out;
  }

  private noTemplate(channel: Channel, country: string, lang: string): 'no_template' {
    this.logger.error(`preavis de purge : aucun gabarit ${channel === 'sms' ? PURGE_NOTICE_SMS : PURGE_NOTICE_EMAIL} (${channel}) dans les packs (${country}, ${lang}) : canal non envoye`);
    return 'no_template';
  }
}
