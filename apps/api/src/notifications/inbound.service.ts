import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { AccessService } from '../common/access.service';
import { AuthUser } from '../common/auth';
import { todayIn } from '../common/dates';
import { E164, maskPhone, normalisePhone } from '../common/text';
import { config } from '../config';
import { User } from '../database/entities';
import { ORDINARY_WRITE, ReadOnlyPolicy } from '../billing/read-only/read-only.policy';
import type { FarmRights } from '../billing/entitlements.service';
import { HealthEventsService } from '../health/health-events.service';
import { JournalService } from '../journal/journal.service';
import { ParamsService } from '../params/params.service';
import { UssdScreen } from '../connectors/ussd';
import { MessagingService } from './messaging.service';

/** Action of `entitlement_policy.read_only_allowed_actions` that confirms a reminder (D-11 point 6): the only write an inbound channel may make in read-only. */
const REMINDER_DONE = 'rappel_fait';
/** Pack i18n key of the short text that closes an inbound write refused in read-only (BE-05). */
export const READ_ONLY_INBOUND_KEY = 'lecture_seule_canal';
/** French text used while the stack of the sender does not carry READ_ONLY_INBOUND_KEY (request to moteurs-parametrage, BE-05). */
export const READ_ONLY_INBOUND_DEFAULT = 'Lecture seule : payez pour continuer à saisir.';

type FarmCols = { farm_id: string; owner_id: string; organisation_id: string | null; country: string };
type Resolved = Awaited<ReturnType<ParamsService['resolveBase']>>;
/** Outcome of a confirmation by code: the reminder confirmed, not found (unknown or already closed), or refused by the read-only rule. */
type Confirmation = { id: string; disease: string; subject_ref: string } | 'introuvable' | 'lecture_seule';

/**
 * Inbound channel logic shared by the generic endpoints (/inbound/*) and the declarative
 * connectors (/connectors/:name/*): SMS confirmation "OK <code>" and the pilot USSD menu (02 E80, EF-NOT-05).
 */
@Injectable()
export class InboundService {
  private readonly logger = new Logger('Inbound');

  constructor(
    private readonly ds: DataSource,
    private readonly health: HealthEventsService,
    private readonly journal: JournalService,
    private readonly params: ParamsService,
    private readonly messaging: MessagingService,
    private readonly access: AccessService,
    private readonly readOnly: ReadOnlyPolicy,
  ) {}

  /**
   * Read-only rule of the inbound channels (ADR-018 M-2, D-11 point 6, contract x-read-only-policy.service_level): no HTTP user, so no global guard; the
   * rights are those of the FARM written to. Same decision as `ReadOnlyPolicy.assertWritable`, without an exception: the channel answers a short text.
   */
  private async writable(cols: FarmCols, action: string, where: string): Promise<boolean> {
    const farm: FarmRights & { id: string } = { id: cols.farm_id, owner_id: cols.owner_id, organisation_id: cols.organisation_id, country: cols.country };
    const d = await this.readOnly.decide({ farm }, action);
    if (!d.allowed) this.logger.log(`${where}: ${action} refuse (lecture seule, ferme ${farm.id}, portee ${d.scope}, motif ${d.reason})`);
    return d.allowed;
  }

  /** Short read-only text from the pack i18n of the sender, else the French default. */
  private readOnlyText(resolved: Resolved): string {
    const t = this.params.label(resolved, READ_ONLY_INBOUND_KEY);
    return t === READ_ONLY_INBOUND_KEY ? READ_ONLY_INBOUND_DEFAULT : t;
  }

  /**
   * Number of a generic inbound entry (/v1/inbound/sms, /v1/inbound/ussd) in E.164: a national number is completed
   * with the phone block of the DEFAULT_COUNTRY pack when there is one (ENGINES.md §3); otherwise null (logged):
   * the caller answers 200 without handling anything (no 4xx: an aggregator would retry forever, contre-revue v7
   * m-b), and nothing is ever sent to a number that is not E.164 (revue v6 m3).
   */
  async inboundPhone(raw: string, field: string): Promise<string | null> {
    const country = config().defaultCountry || null;
    const phone = normalisePhone(raw, await this.params.countryPhone(country));
    if (E164.test(phone)) return phone;
    this.logger.warn(`entree ${field} ignoree : numero non E.164 (${maskPhone(phone)}), pays par defaut ${country ?? 'aucun'}`);
    return null;
  }

  /** Inbound numbers reaching the service are E.164 (inboundPhone, connectors): no calling code is assumed here. */
  private async userByPhone(raw: string): Promise<(AuthUser & { country: string | null }) | null> {
    const u = await this.ds.getRepository(User).findOne({ where: { phone: normalisePhone(raw) } });
    return u ? { id: u.id, phone: u.phone, platform_roles: u.platform_roles, country: u.country || null } : null;
  }

  /** Stack of the sender: the country of the account (else DEFAULT_COUNTRY), never a coded country. */
  private async senderParams(user: { country: string | null }) {
    return this.params.resolveBase(await this.params.contextCountry({ explicit: user.country }));
  }

  private async openReminders(user: AuthUser, onlyDue: boolean) {
    const ids = await this.access.farmIds(user);
    if (!ids.length) return [];
    return this.ds.query(
      `SELECT id, short_code, disease, subject_ref, due_date::text AS due_date FROM reminders
        WHERE farm_id = ANY($1) AND status IN ('a_venir','envoye') AND deleted_at IS NULL ${onlyDue ? `AND due_date <= $2::date` : `AND $2::text IS NOT NULL`}
        ORDER BY due_date LIMIT 5`,
      [ids, todayIn()],
    ) as Promise<Array<{ id: string; short_code: string; disease: string; subject_ref: string; due_date: string }>>;
  }

  private async confirmByCode(user: AuthUser, code: string, via: string): Promise<Confirmation> {
    const ids = await this.access.farmIds(user);
    const rows: Array<{ id: string; disease: string; subject_ref: string } & FarmCols> = ids.length
      ? await this.ds.query(
          `SELECT r.id, r.disease, r.subject_ref, f.id AS farm_id, f.owner_id, f.organisation_id, f.country
             FROM reminders r JOIN farms f ON f.id = r.farm_id
            WHERE r.farm_id = ANY($1) AND r.short_code = $2 AND r.status IN ('a_venir','envoye') AND r.deleted_at IS NULL LIMIT 1`,
          [ids, code],
        )
      : [];
    if (!rows.length) return 'introuvable';
    if (!(await this.writable(rows[0], REMINDER_DONE, `${via} compte ${user.id}`))) return 'lecture_seule';
    await this.health.confirmReminder(user, rows[0].id, {}, via);
    return { id: rows[0].id, disease: rows[0].disease, subject_ref: rows[0].subject_ref };
  }

  /** Handles an inbound SMS and replies by SMS. */
  async handleSms(from: string, text: string) {
    const user = await this.userByPhone(from);
    const m = /^\s*(OK|FAIT|DONE)\s+([A-Z0-9]{3,8})\s*$/i.exec(text);
    let reply: string;
    let reminderId: string | null = null;
    if (!user) reply = 'RecallFarm: numéro inconnu. Téléchargez l’application ou contactez votre coopérative.';
    else if (!m) reply = 'RecallFarm: message non compris. Répondez OK suivi du code reçu (ex. OK 4821).';
    else {
      const r = await this.confirmByCode(user, m[2].toUpperCase(), 'sms');
      if (r === 'introuvable') reply = `RecallFarm: code ${m[2]} introuvable ou déjà confirmé.`;
      else if (r === 'lecture_seule') reply = `RecallFarm: ${this.readOnlyText(await this.senderParams(user))}`;
      else {
        reminderId = r.id;
        const resolved = await this.senderParams(user);
        reply = `RecallFarm: merci, ${this.params.label(resolved, r.disease)} pour ${r.subject_ref} confirmé.`;
      }
    }
    const to = normalisePhone(from);
    if (!E164.test(to)) {
      // Defence in depth: callers normalise first; never reply to a number that is not E.164.
      this.logger.warn(`reponse SMS non envoyee : numero non E.164 (${maskPhone(to)})`);
      return { handled: !!reminderId, reminder_id: reminderId, reply };
    }
    await this.messaging.send({ channel: 'sms', phone: to, text: reply, template_code: 'reponse_sms', user_id: user?.id ?? null, reminder_id: reminderId });
    return { handled: !!reminderId, reminder_id: reminderId, reply };
  }

  /**
   * One screen of the pilot USSD menu (02 E80, EF-NOT-05) for the inputs typed so far in the session.
   * Every path asks for at most 3 inputs: menu, then at most two more screens before the closing message.
   * Paging, session state and the response format are handled by UssdSessionService and the connector.
   */
  async ussdScreen(sessionId: string, phone: string, parts: string[]): Promise<UssdScreen> {
    const cont = (text: string): UssdScreen => ({ text, end: false });
    const end = (text: string): UssdScreen => ({ text, end: true });
    const user = await this.userByPhone(phone);
    if (!user) return end('Numéro inconnu de RecallFarm.');
    const resolved = await this.senderParams(user);
    const menu = Object.values(resolved.objects).find((o) => o.kind === 'ussd_menu') as { items?: string[] } | undefined;
    const items = menu?.items ?? ['rappels_du_jour', 'confirmer_rappel', 'declarer_mortalite'];
    if (!parts.length) {
      return cont(`RecallFarm\n${items.map((it, i) => `${i + 1}. ${this.params.label(resolved, it)}`).join('\n')}`);
    }
    const choice = items[Number(parts[0]) - 1];
    if (choice === 'rappels_du_jour') {
      const list = await this.openReminders(user, true);
      if (!list.length) return end('Aucun rappel pour aujourd’hui.');
      return end(list.map((r) => `${this.params.label(resolved, r.disease)} ${r.subject_ref} (code ${r.short_code})`).join('\n'));
    }
    if (choice === 'confirmer_rappel') {
      if (parts.length < 2) return cont('Entrez le code du rappel :');
      const r = await this.confirmByCode(user, parts[1].trim().toUpperCase(), 'ussd');
      if (r === 'introuvable') return end('Code introuvable ou déjà confirmé.');
      if (r === 'lecture_seule') return end(this.readOnlyText(resolved));
      return end(`Merci, rappel ${this.params.label(resolved, r.disease)} confirmé.`);
    }
    if (choice === 'declarer_mortalite') {
      const ids = await this.access.farmIds(user);
      const batches: Array<{ id: string; name: string } & FarmCols> = ids.length
        ? await this.ds.query(
            `SELECT b.id, b.name, f.id AS farm_id, f.owner_id, f.organisation_id, f.country
               FROM batches b JOIN farms f ON f.id = b.farm_id
              WHERE b.farm_id = ANY($1) AND b.deleted_at IS NULL AND b.status = 'en_cours' ORDER BY b.name LIMIT 8`,
            [ids],
          )
        : [];
      if (!batches.length) return end('Aucun lot en cours.');
      if (parts.length < 2) return cont(`Quel lot ?\n${batches.map((b, i) => `${i + 1}. ${b.name}`).join('\n')}`);
      const b = batches[Number(parts[1]) - 1];
      if (!b) return end('Choix invalide.');
      // Read-only: refused as soon as the batch is chosen (its farm decides), before asking the number; nothing is written (BE-05).
      if (!(await this.writable(b, ORDINARY_WRITE, `ussd ${sessionId}`))) return end(this.readOnlyText(resolved));
      if (parts.length < 3) return cont(`Nombre de morts aujourd’hui (${b.name}) :`);
      const n = Number(parts[2]);
      if (!/^\d{1,6}$/.test(parts[2].trim()) || !Number.isInteger(n)) return end('Nombre invalide.');
      const today = todayIn();
      const existing = await this.journal.findBySubjectDate('batch', b.id, today);
      try {
        const res = await this.journal.save(
          user,
          b.farm_id,
          { id: existing?.id ?? randomUUID(), subject_type: 'batch', subject_id: b.id, log_date: today, mortality: (existing?.mortality ?? 0) + n, ...(existing?.eggs !== undefined && existing?.eggs !== null ? { eggs: existing.eggs } : {}) },
          { mode: 'upsert', deviceId: `ussd:${sessionId}` },
        );
        return end(`${n} mort(s) enregistré(s) pour ${b.name}.${res.alerts.length ? ' Alerte transmise.' : ''}`);
      } catch (e) {
        // The farmer is told to use the app; the cause is kept in the logs (m11: no silent catch).
        this.logger.warn(`ussd ${sessionId}: mortalite non enregistree (${(e as Error).message})`);
        return end('Saisie impossible, complétez le journal dans l’application.');
      }
    }
    return end('Choix invalide.');
  }
}
