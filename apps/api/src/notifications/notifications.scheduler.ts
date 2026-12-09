import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { EntitlementsService, Entitlements } from '../billing/entitlements.service';
import { dateIn, daysBetween, timeIn, zoneStartUtc } from '../common/dates';
import { KvService } from '../common/kv.service';
import { renderTemplate } from '../common/text';
import { config } from '../config';
import { notificationPlan } from '../params/engine/reminders';
import { Resolved } from '../params/engine/types';
import { ParamsService } from '../params/params.service';
import { DEFERRED_STATUS, MessagingService } from './messaging.service';

interface DueRow {
  id: string;
  farm_id: string;
  due_date: string;
  status: string;
  priority: string;
  disease: string | null;
  subject_ref: string | null;
  short_code: string | null;
  owner_id: string;
  organisation_id: string | null;
  phone: string;
  locale: string;
  country: string;
  speculations: string[];
  /** Latest `messages_sms` consent of the farm owner: granted and not revoked (false or null: no SMS, no e-mail). */
  sms_consent: boolean | null;
  /** Latest `messages_whatsapp` consent of the farm owner (WhatsApp needs it AS WELL as messages_sms, EM-07). */
  whatsapp_consent: boolean | null;
}

export interface SchedulerReport {
  skipped?: 'quiet_hours' | 'locked' | 'disabled';
  considered: number;
  sent: number;
  capped: number;
  push: number;
  /** Reminders left for the next pass because the lock deadline was near. */
  deferred?: number;
}

/** Lock of one pass, and the margin kept before its expiry (no SMS may still be in flight then). */
const LOCK_TTL_MS = 55_000;
const LOCK_MARGIN_MS = 5_000;

/** True when HH:MM `t` is inside a quiet window that may wrap midnight. */
export function inQuietHours(t: string, q?: { start: string; end: string }): boolean {
  if (!q) return false;
  return q.start <= q.end ? t >= q.start && t < q.end : t >= q.start || t < q.end;
}

/**
 * SQL (boolean) of the latest consent of the farm owner (alias `f`) for `scope`, account wide (no farm nor organisation filter):
 * the latest record by created_at, a refusal first on a tie, then id (same order as sharedWith, access.service.ts), counts only when
 * granted and not revoked. No record = no consent. Read by the selection query of each pass (index consents_user_idx), so a
 * withdrawal acts at the next pass (rappels-email.spec.json scheduler.consent_filter, E-21, Q-D14-04).
 */
export function REMINDER_CONSENT_SQL(scope: string): string {
  if (!/^[a-z_]+$/.test(scope)) throw new Error(`invalid consent scope: ${scope}`);
  return `(SELECT c.granted AND c.revoked_at IS NULL FROM consents c
            WHERE c.user_id = f.owner_id AND c.scope = '${scope}'
            ORDER BY c.created_at DESC, c.granted ASC, c.id DESC LIMIT 1)`;
}

/**
 * Consent filter of the scheduler (after the engine, scheduler.consent_filter): `app` always stays; every external channel needs the
 * `messages_sms` consent (sms, email); `whatsapp` needs `messages_whatsapp` as well. Any other channel is dropped.
 */
export function externalChannelsAllowed(channels: string[], consent: { sms_consent: boolean | null; whatsapp_consent: boolean | null }): string[] {
  const sms = consent.sms_consent === true;
  return channels.filter(
    (ch) => ch === 'app' || ((ch === 'sms' || ch === 'email') && sms) || (ch === 'whatsapp' && sms && consent.whatsapp_consent === true),
  );
}

export function whenLabel(due: string, today: string, lang = 'fr'): string {
  const d = daysBetween(today, due);
  if (lang === 'en') {
    if (d === 0) return 'today';
    if (d === 1) return 'tomorrow';
    return d > 0 ? `in ${d} days` : `overdue by ${-d} days`;
  }
  if (d === 0) return "aujourd'hui";
  if (d === 1) return 'demain';
  return d > 0 ? `dans ${d} jours` : `en retard de ${-d} jours`;
}

/**
 * Every minute (Redis lock when available): applies the country reminder plan (J-7, J-1, J, J+3),
 * quiet hours, the per-user SMS daily cap (RG-NOT-02) and the plan's monthly SMS quota. External channels only with the farm
 * owner's consent (messages_sms; WhatsApp also messages_whatsapp), read in the selection query of each pass (E-21).
 */
@Injectable()
export class NotificationsScheduler {
  private readonly logger = new Logger('NotificationsScheduler');

  constructor(
    private readonly ds: DataSource,
    private readonly kv: KvService,
    private readonly params: ParamsService,
    private readonly entitlements: EntitlementsService,
    private readonly messaging: MessagingService,
  ) {}

  /** Renders the SMS text for a single reminder row. */
  private renderReminderText(resolved: Resolved, row: DueRow, today: string, lang: string): string {
    return renderTemplate(
      this.params.template(resolved, 'rappel_sms', 'sms', lang) ?? 'RecallFarm: {{disease}} {{subject}} {{when}}. OK {{code}}',
      {
        disease: this.params.label(resolved, row.disease, lang),
        subject: row.subject_ref ?? '',
        when: whenLabel(row.due_date, today, lang),
        code: row.short_code ?? '',
      },
    );
  }

  @Cron(CronExpression.EVERY_MINUTE, { name: 'notifications' })
  async tick(): Promise<void> {
    if (!config().schedulerEnabled) return;
    try {
      const r = await this.kv.withLock('scheduler:notifications', LOCK_TTL_MS, () => this.runOnce(new Date(), Date.now() + LOCK_TTL_MS - LOCK_MARGIN_MS));
      if (r && r.sent + r.capped + r.push + (r.deferred ?? 0) > 0) this.logger.log(`notifications: ${JSON.stringify(r)}`);
    } catch (e) {
      this.logger.error(`scheduler failed: ${(e as Error).message}`);
    }
  }

  /**
   * One pass. `deadline` (epoch ms, default: start + lock TTL - margin): no SMS is started that could end
   * after it; the remaining groups are not journaled and wait for the next pass (revue P1.3 B1).
   */
  async runOnce(now = new Date(), deadline: number = Date.now() + LOCK_TTL_MS - LOCK_MARGIN_MS): Promise<SchedulerReport> {
    // Connectors that answered 429/5xx in this pass: no immediate retry for the following messages.
    const throttled = new Set<string>();
    const tz = config().tz;
    const today = dateIn(now, tz);
    const localTime = timeIn(now, tz);
    const report: SchedulerReport = { considered: 0, sent: 0, capped: 0, push: 0 };
    const rows: DueRow[] = await this.ds.query(
      `SELECT r.id, r.farm_id, r.due_date, r.status, r.priority, r.disease, r.subject_ref, r.short_code,
              f.owner_id, f.organisation_id, f.country, f.speculations, u.phone, u.locale,
              COALESCE(${REMINDER_CONSENT_SQL('messages_sms')}, false) AS sms_consent,
              COALESCE(${REMINDER_CONSENT_SQL('messages_whatsapp')}, false) AS whatsapp_consent
         FROM reminders r JOIN farms f ON f.id = r.farm_id JOIN users u ON u.id = f.owner_id
        WHERE r.status IN ('a_venir','envoye') AND r.deleted_at IS NULL AND f.deleted_at IS NULL
          AND r.due_date BETWEEN ($1::date - 3) AND ($1::date + 7)
          AND (r.snoozed_until IS NULL OR r.snoozed_until <= $1::date)
        ORDER BY r.priority DESC, r.due_date LIMIT 5000`,
      [today],
    );
    const resolvedCache = new Map<string, Resolved>();
    const entCache = new Map<string, Entitlements>();
    // Start of the business day in the deployment zone, not the local time of the process (ENGINES.md §6).
    const startOfDay = zoneStartUtc(today, tz).toISOString();
    const period = today.slice(0, 7);

    // ---- Phase 1: collect eligible reminders and group SMS by (phone + due_date) ----
    interface Eligible {
      row: DueRow;
      entry: { offset: number; channels: string[]; send_date: string };
      resolved: Resolved;
      ent: Entitlements;
      plan: ReturnType<ParamsService['reminderPlan']>;
      lang: string;
      doneCh: Set<string>;
    }
    const eligible: Eligible[] = [];

    for (const row of rows) {
      report.considered++;
      const farmLike = { id: row.farm_id, country: row.country, speculations: row.speculations, organisation_id: row.organisation_id };
      const stackKey = `${row.country}|${row.speculations.join(',')}|${row.organisation_id ?? ''}`;
      let resolved = resolvedCache.get(stackKey);
      if (!resolved) {
        resolved = await this.params.resolve(farmLike);
        resolvedCache.set(stackKey, resolved);
      }
      const plan = this.params.reminderPlan(resolved);
      if (!plan) continue;
      if (inQuietHours(localTime, plan.quiet_hours)) {
        report.skipped = 'quiet_hours';
        return report;
      }
      const entKey = `${row.owner_id}|${row.organisation_id ?? ''}|${row.country}`;
      let ent = entCache.get(entKey);
      if (!ent) {
        ent = await this.entitlements.forFarm({ owner_id: row.owner_id, organisation_id: row.organisation_id, country: row.country });
        entCache.set(entKey, ent);
      }
      const planned = notificationPlan(plan, row.due_date, ent.features).find((p) => p.send_date === today);
      if (!planned) continue;
      // E-21: without the owner's consent, the app notification only (no SMS, no journal row, no cap nor quota).
      const entry = {
        ...planned,
        channels: externalChannelsAllowed(planned.channels, row),
        ...(planned.fallback ? { fallback: externalChannelsAllowed(planned.fallback, row) } : {}),
      };
      const already: Array<{ channel: string }> = await this.ds.query(
        `SELECT channel FROM outbound_messages WHERE reminder_id = $1 AND plan_offset = $2`,
        [row.id, entry.offset],
      );
      const doneCh = new Set(already.map((a) => a.channel));
      const lang = row.locale === 'en' ? 'en' : 'fr';
      eligible.push({ row, entry, resolved, ent, plan, lang, doneCh });
    }

    // ---- Phase 2: push notifications (one per reminder, no grouping) ----
    for (const e of eligible) {
      for (const ch of e.entry.channels) {
        if (ch !== 'app') continue;
        if (e.doneCh.has('push')) continue;
        const text = this.renderReminderText(e.resolved, e.row, today, e.lang);
        await this.messaging.send({ phone: e.row.phone, text, user_id: e.row.owner_id, reminder_id: e.row.id, organisation_id: e.row.organisation_id, plan_offset: e.entry.offset, lang: e.lang, channel: 'push', template_code: 'rappel_push' });
        report.push++;
      }
    }

    // ---- Phase 3: group SMS by (phone + due_date) — RG-NOT-02 same-day grouping ----
    const smsGroups = new Map<string, Eligible[]>();
    for (const e of eligible) {
      const hasSms = e.entry.channels.some((ch) => ch === 'sms' || ch === 'whatsapp');
      if (!hasSms) continue;
      const groupKey = `${e.row.phone}|${e.row.due_date}`;
      let group = smsGroups.get(groupKey);
      if (!group) { group = []; smsGroups.set(groupKey, group); }
      group.push(e);
    }

    const deferred = new Set<Eligible>();
    for (const [, group] of smsGroups) {
      const first = group[0];
      const channel: 'sms' | 'whatsapp' = first.entry.channels.includes('whatsapp') ? 'whatsapp' : 'sms';
      // Skip items already journaled for this plan step on an SMS-like channel: after a WhatsApp consent withdrawal (or a plan
      // change) the same step must not leave a second time by SMS (E-21).
      const unsent = group.filter((e) => !e.doneCh.has('sms') && !e.doneCh.has('whatsapp'));
      if (!unsent.length) continue;
      const lead = unsent[0];
      // Too close to the end of the lock: nothing journaled, the next pass sends it (same reminder, one message).
      if (deferred.size || !this.messaging.canStart(channel, deadline)) {
        unsent.forEach((e) => deferred.add(e));
        continue;
      }

      // RG-NOT-02 daily cap
      const sentToday = await this.messaging.smsSentToday(first.row.phone, startOfDay);
      const cap = (first.plan as any).max_sms_per_day ?? 3;
      const anyHigh = unsent.some((e) => e.row.priority === 'haute' || e.row.priority === 'critique');
      const capped = anyHigh ? sentToday.high >= 1 && sentToday.total >= cap : sentToday.total >= cap;
      const account = first.ent.source.account_type === 'organisation' ? { t: 'organisation', id: first.ent.source.account_id! } : { t: 'user', id: first.row.owner_id };
      const used = await this.messaging.usage(account.t, account.id, period);
      const quota = first.ent.quotas.sms_per_month ?? 0;

      if (capped || used >= quota) {
        for (const e of unsent) {
          await this.messaging.record({ phone: e.row.phone, text: '', channel, template_code: 'rappel_sms', user_id: e.row.owner_id, reminder_id: e.row.id, organisation_id: e.row.organisation_id, plan_offset: e.entry.offset, lang: e.lang }, 'plafonne', { error_code: capped ? 'daily_cap' : 'monthly_quota' });
          report.capped++;
        }
        continue;
      }

      // Build grouped SMS text: one line per reminder in the group
      const lines = unsent.map((e) => this.renderReminderText(e.resolved, e.row, today, e.lang));
      const text = lines.length === 1 ? lines[0] : lines.join('\n');

      // Send one grouped SMS, journaled against the first reminder
      const msg = await this.messaging.send(
        // Journaled against the first reminder NOT yet sent (group[0] may already have its row from an earlier pass).
        { phone: lead.row.phone, text, channel, template_code: 'rappel_sms', user_id: lead.row.owner_id, reminder_id: lead.row.id, organisation_id: lead.row.organisation_id, plan_offset: lead.entry.offset, lang: lead.lang },
        { deadline, throttled },
      );
      // The provider's guard sent nothing (deadline): no journal row is left, the whole group waits for the next pass.
      if (msg.status === DEFERRED_STATUS) {
        unsent.forEach((e) => deferred.add(e));
        continue;
      }
      const sent = msg.status === 'envoye';
      // An unknown outcome may have been billed: it counts in the monthly quota like a sent SMS (m-3).
      if (sent || msg.status === 'inconnu') await this.messaging.incrementUsage(account.t, account.id, period);
      if (sent) report.sent++;
      // The group is ONE SMS: its other reminders share its outcome when the SMS may have left (sent, unknown, timeout)
      // or when the failure is definitive, so that the next pass never sends them in a second SMS (m-2). After a
      // temporary failure they stay without journal row and leave in the next pass (contre-revue MB-2).
      const share = sent || msg.status === 'inconnu' || msg.error_code === 'timeout' || msg.retryable === false;
      if (!share) continue;
      for (const e of unsent.slice(1)) {
        await this.messaging.record(
          { phone: e.row.phone, text, channel, template_code: 'rappel_sms', user_id: e.row.owner_id, reminder_id: e.row.id, organisation_id: e.row.organisation_id, plan_offset: e.entry.offset, lang: e.lang },
          msg.status,
          { sent_at: sent ? new Date() : null, provider_ref: msg.provider_ref ?? 'grouped', error_code: msg.error_code ?? null, provider: msg.provider },
        );
      }
    }

    // ---- Phase 4: mark reminders as sent ----
    if (deferred.size) {
      report.deferred = deferred.size;
      this.reportDeferred([...deferred], now, today, tz);
    }
    for (const e of eligible) {
      if (deferred.has(e)) continue;
      if (e.row.status === 'a_venir') {
        await this.ds.query(`UPDATE reminders SET status = 'envoye', sent_at = now() WHERE id = $1 AND status = 'a_venir'`, [e.row.id]);
      }
    }
    return report;
  }

  /**
   * Deferred reminders leave in the next pass (one minute later) only if it is still the same day and outside the
   * quiet hours of their plan: the plan entry is picked by `send_date = today`. Otherwise they are lost for this
   * plan step: counted `lost` and logged as an error (m-4). Carrying them over a day change would need a persistent
   * "deferred" mark per reminder and plan step (not done: see docs/plan/requests.md).
   */
  private reportDeferred(items: Array<{ row: DueRow; plan: { quiet_hours?: { start: string; end: string } } | undefined }>, now: Date, today: string, tz: string): void {
    const next = new Date(now.getTime() + 60_000);
    const sameDay = dateIn(next, tz) === today;
    const lost = items.filter((e) => !sameDay || inQuietHours(timeIn(next, tz), e.plan?.quiet_hours));
    this.messaging.countDeferred('rappels', 'next_pass', items.length - lost.length);
    this.messaging.countDeferred('rappels', 'lost', lost.length);
    if (lost.length)
      this.logger.error(`notifications: ${lost.length} rappel(s) reporte(s) faute de temps ne partiront pas aujourd'hui (${sameDay ? 'heures calmes' : 'changement de jour'}) : ${lost.map((e) => e.row.id).join(', ')}`);
  }
}
