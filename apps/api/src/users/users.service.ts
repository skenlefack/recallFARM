import { Injectable } from '@nestjs/common';
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { EntitlementsService } from '../billing/entitlements.service';
import { AuditService } from '../audit/audit.service';
import { AccessService } from '../common/access.service';
import { AuthUser } from '../common/auth';
import { Errors } from '../common/errors';
import { decodeKeyset, encodeKeyset } from '../common/pagination';
import { config } from '../config';
import { ParamsService } from '../params/params.service';
import { toCsv } from '../common/text';
import { addDays, dateIn } from '../common/dates';
import { activeDuringNoticeSql, PURGE_CRITERIA } from '../database/purge';
import { AccountRequest, Consent, User } from '../database/entities';

/** Tables of the farms owned by the user, exported as they are stored (dossier 03). */
export const EXPORT_DATA_TABLES = ['farms', 'batches', 'dogs', 'animals', 'daily_logs', 'health_events', 'reminders', 'tasks', 'stock_movements', 'products_sales', 'expenses'] as const;
/** Every part of the export, one CSV file each (EF-CON-03). */
export const EXPORT_CSV_TABLES = ['user', 'consents', ...EXPORT_DATA_TABLES] as const;

/** Canaux d'un consentement stocke (EF-CON-01) : `web` = inscription du site (BE-04, D-13), ecrit par le serveur seulement. */
export const CONSENT_CHANNELS = ['app', 'ussd', 'agent', 'web'] as const;
/**
 * Canaux qu'un client peut declarer a POST /v1/me/consents (BE-04bis, inscription-essai 0.5.0) : `web` n'est ecrit que par
 * POST /v1/auth/email/verify ; un client ne peut pas se declarer « site » (422 fields.channel).
 */
export const CLIENT_CONSENT_CHANNELS = ['app', 'ussd', 'agent'] as const;

export const CONSENT_SCOPES = [
  'cgu_confidentialite', 'surveillance_agregats', 'partage_organisation', 'partage_veterinaire', 'partage_prestataire', 'messages_whatsapp', 'messages_sms',
];

/** PurgeNoticeView (inscription-essai 0.5.0) : passe de purge et date metier « pas avant le ». */
export interface PurgeNotice {
  run_id: string;
  delete_not_before: string;
}

/** Item ouvert le plus recent du compte, lu par `UsersService.purgeNotice` (une lecture). */
export interface OpenPurgeItem {
  run_id: string;
  notice_sent_at: Date | null;
  /** X-ACTIVE-DURING-NOTICE depuis notice_sent_at (activeDuringNoticeSql de DI-02). */
  active: boolean;
}

/**
 * BE-14 (x-purge-notice-source) : vue du preavis, ou null (aucun item ouvert, ou compte actif pendant le preavis). `delete_not_before` = jour local
 * (fuseau du pays du compte) de (notice_sent_at, ou maintenant s'il est nul) + notice.days_before jours (purge-decouverte, PURGE_CRITERIA). Pure.
 */
export function purgeNoticeView(item: OpenPurgeItem | undefined, tz: string, now: Date, daysBefore = PURGE_CRITERIA.noticeDaysBefore): PurgeNotice | null {
  if (!item || item.active) return null;
  return { run_id: item.run_id, delete_not_before: addDays(dateIn(item.notice_sent_at ?? now, tz), daysBefore) };
}

/**
 * Une lecture par cle (account_purge_items_user_idx), jointe a la passe par cle primaire : item ouvert (a_traiter, reporte) d'une passe en cours
 * (preavis, attente, execution), le plus recent ; l'activite pendant le preavis est evaluee par la MEME fonction que DI-02 (jamais une copie).
 */
export const OPEN_PURGE_ITEM_SQL = `SELECT i.run_id, i.notice_sent_at, ${activeDuringNoticeSql('u', 'i.notice_sent_at')} AS active
   FROM account_purge_items i
   JOIN account_purge_runs r ON r.id = i.run_id
   JOIN users u ON u.id = i.user_id
  WHERE i.user_id = $1 AND r.status IN ('preavis', 'attente', 'execution') AND i.status IN ('a_traiter', 'reporte')
  ORDER BY r.created_at DESC, r.id DESC
  LIMIT 1`;

@Injectable()
export class UsersService {
  constructor(
    private readonly ds: DataSource,
    private readonly access: AccessService,
    private readonly entitlements: EntitlementsService,
    private readonly params: ParamsService,
    private readonly audit: AuditService,
  ) {}

  /** GET /me payload (MVP-SCOPE §4). */
  async me(userId: string) {
    const u = await this.ds.getRepository(User).findOne({ where: { id: userId } });
    if (!u) throw Errors.unauthenticated();
    const memberships: Array<{ organisation_id: string; organisation_name: string; role: string }> = await this.ds.query(
      `SELECT m.organisation_id, o.name AS organisation_name, m.role FROM memberships m JOIN organisations o ON o.id = m.organisation_id
        WHERE m.user_id = $1 AND m.status = 'actif' AND m.deleted_at IS NULL ORDER BY o.name`,
      [userId],
    );
    // password_hash is never selected by the entity (select: false): only whether one exists is read, never the string (D-13).
    const [{ has_password }]: Array<{ has_password: boolean }> = await this.ds.query(`SELECT (password_hash IS NOT NULL) AS has_password FROM users WHERE id = $1`, [userId]);
    const authUser: AuthUser = { id: u.id, phone: u.phone, platform_roles: u.platform_roles };
    const ids = await this.access.farmIds(authUser);
    const farms: Array<{ id: string; name: string }> = ids.length
      ? await this.ds.query(`SELECT id, name FROM farms WHERE id = ANY($1) ORDER BY created_at`, [ids])
      : [];
    return {
      id: u.id,
      phone: u.phone,
      name: u.full_name,
      language: u.locale,
      country: u.country,
      default_currency: u.default_currency,
      platform_roles: u.platform_roles,
      has_password,
      phone_verified: u.phone_verified_at !== null,
      email_verified: u.email_verified_at !== null,
      memberships,
      farms,
      entitlements: await this.entitlements.forUser(u.id),
      purge_notice: await this.purgeNotice(u.id, u.country),
    };
  }

  /** BE-14 : preavis de purge en cours du compte (PurgeNoticeView) ou null ; independant de TRIAL_ENFORCEMENT. */
  async purgeNotice(userId: string, country: string): Promise<PurgeNotice | null> {
    const rows: OpenPurgeItem[] = await this.ds.query(OPEN_PURGE_ITEM_SQL, [userId]);
    if (!rows[0] || rows[0].active) return null;
    return purgeNoticeView(rows[0], await this.params.countryTimezone(country), new Date());
  }

  async patch(user: AuthUser, body: { name?: string; language?: string; default_currency?: string; country?: string; analytics_opt_out?: boolean }) {
    const repo = this.ds.getRepository(User);
    const u = (await repo.findOne({ where: { id: user.id } }))!;
    if (body.country !== undefined && body.country !== u.country) {
      // Only a country the platform is set up for: its served country pack (same version choice as the
      // resolution, never a rollout-only version), which decides catalogue and currency.
      const general = (await this.params.publishedPacks()).some((p) => p.level === 'pays' && (p.doc.country ?? p.scopeRef) === body.country && !p.rollout);
      const pack = general ? await this.params.countryPack(body.country) : null;
      const currency = typeof pack?.currency === 'string' ? pack.currency : null;
      if (!pack || !currency) throw Errors.validation({ country: `pays non pris en charge (${body.country})` });
      if (body.default_currency !== undefined && body.default_currency !== currency) {
        throw Errors.validation({ default_currency: `la devise du pays ${body.country} est ${currency}` });
      }
      // A running paid subscription was priced in the former country's catalogue and currency.
      const paid: Array<{ id: string }> = await this.ds.query(
        `SELECT id FROM subscriptions WHERE account_type = 'user' AND account_id = $1 AND status IN ('actif', 'grace') AND plan <> 'decouverte'
            AND (expires_at IS NULL OR expires_at > now() OR grace_until > now())`,
        [u.id],
      );
      if (paid.length) throw Errors.business('ACCOUNT-COUNTRY', "Vous pourrez changer de pays à l'échéance de votre abonnement.", { subscription_id: paid[0].id });
      u.country = body.country;
      u.default_currency = currency;
    }
    if (body.name !== undefined) u.full_name = body.name;
    if (body.language !== undefined) u.locale = body.language;
    if (body.default_currency !== undefined) u.default_currency = body.default_currency;
    // EF-ANA-01 (BE-13): opting out of (or back into) usage measurement is traced, the field only (never its value nor other data).
    const optOutChanged = body.analytics_opt_out !== undefined && body.analytics_opt_out !== u.analytics_opt_out;
    if (body.analytics_opt_out !== undefined) u.analytics_opt_out = body.analytics_opt_out;
    await this.ds.transaction(async (m) => {
      await m.getRepository(User).save(u);
      if (optOutChanged) {
        await this.audit.record({ entity: 'users', entity_id: u.id, action: 'update', actor: user, actor_role: 'utilisateur', diff: { field: 'analytics_opt_out' } }, m);
      }
    });
    return this.me(user.id);
  }

  async consents(user: AuthUser) {
    return this.ds.getRepository(Consent).find({ where: { user_id: user.id }, order: { created_at: 'DESC', id: 'DESC' } });
  }

  /**
   * GET /me/consents: same order (created_at DESC, id DESC), in pages of `limit` by keyset (revue contrats v6 m1): a consent
   * recorded between two pages never repeats a line. The cursor keeps the microseconds of created_at.
   */
  async consentsPage(user: AuthUser, q: { limit?: number; cursor?: string }) {
    const limit = Math.min(q.limit ?? 50, 500);
    const after = q.cursor ? decodeKeyset(q.cursor) : null;
    const rows: Array<Consent & { _k: string }> = await this.ds.query(
      `SELECT c.*, to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS _k
         FROM consents c
        WHERE c.user_id = $1 AND ($2::timestamptz IS NULL OR (c.created_at, c.id) < ($2::timestamptz, $3::uuid))
        ORDER BY c.created_at DESC, c.id DESC LIMIT $4`,
      [user.id, after?.at ?? null, after?.id ?? null, limit + 1],
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      data: page.map(({ _k, ...c }) => c),
      next_cursor: rows.length > limit && last ? encodeKeyset(last._k, last.id) : null,
    };
  }

  async addConsent(user: AuthUser, body: { id?: string; scope: string; granted: boolean; text_version: string; organisation_id?: string; farm_id?: string; channel?: string }) {
    // BE-04bis : guard behind the DTO, before any read (web is written by email/verify only).
    if (body.channel !== undefined && !(CLIENT_CONSENT_CHANNELS as readonly string[]).includes(body.channel)) {
      throw Errors.validation({ channel: `channel must be one of the following values: ${CLIENT_CONSENT_CHANNELS.join(', ')}` });
    }
    const repo = this.ds.getRepository(Consent);
    // The consent only refers to an organisation the user belongs to and to a farm the user owns (revue securite v5 m6).
    if (body.organisation_id) {
      const known = await this.ds.query(`SELECT 1 FROM organisations WHERE id = $1`, [body.organisation_id]);
      if (!known.length) throw Errors.validation({ organisation_id: 'organisation inconnue' });
    }
    // A withdrawal (granted: false) is always accepted, even after the organisation removed the member (EF-CON-02); a grant needs an active membership.
    if (body.organisation_id && body.granted) {
      const m = await this.ds.query(`SELECT 1 FROM memberships WHERE user_id = $1 AND organisation_id = $2 AND status = 'actif' AND deleted_at IS NULL`, [user.id, body.organisation_id]);
      if (!m.length) throw Errors.forbidden("Vous n'êtes pas membre de cette organisation");
    }
    if (body.farm_id) {
      const f = await this.ds.query(`SELECT 1 FROM farms WHERE id = $1 AND owner_id = $2`, [body.farm_id, user.id]);
      if (!f.length) throw Errors.forbidden("Cette exploitation n'est pas la vôtre");
    }
    const now = new Date();
    const row = repo.create({
        ...(body.id ? { id: body.id } : {}),
        user_id: user.id,
        scope: body.scope,
        granted: body.granted,
        text_version: body.text_version,
        organisation_id: body.organisation_id ?? null,
        farm_id: body.farm_id ?? null,
        channel: body.channel ?? 'app',
        granted_at: now,
        revoked_at: body.granted ? null : now,
      });
    if (!body.id) return repo.save(row);
    // Idempotent POST with a client id (revue contrats v6 M1, EF-CON-01): never an UPDATE. A replay returns the stored line
    // unchanged (its dates are the proof of the consent); an id of another account is a 409 that reveals nothing of it.
    await repo.createQueryBuilder().insert().into(Consent).values(row).orIgnore().execute();
    const stored = await repo.findOne({ where: { id: body.id } });
    if (!stored || stored.user_id !== user.id) throw Errors.conflict('Identifiant de consentement déjà utilisé : en générer un autre');
    // Same id, another content (e.g. a withdrawal): never answered as recorded (contre-revue n1), like a payment replay.
    const same =
      stored.scope === row.scope &&
      stored.granted === row.granted &&
      stored.text_version === row.text_version &&
      stored.channel === row.channel &&
      stored.organisation_id === row.organisation_id &&
      stored.farm_id === row.farm_id;
    if (!same) throw Errors.conflict('Identifiant de consentement déjà utilisé pour un autre contenu : en générer un autre', { existing_id: stored.id });
    return stored;
  }

  /**
   * Data portability (EF-CON-03): the same data as JSON and as CSV (one file per table, formulas neutralised),
   * written under EXPORTS_DIR/account/<request id>/ (signed link = local file in the MVP).
   */
  async requestExport(user: AuthUser) {
    const repo = this.ds.getRepository(AccountRequest);
    const req = await repo.save(repo.create({ user_id: user.id, type: 'export', status: 'en_cours' }));
    const dump = await this.fullExport(user.id);
    const dir = join(config().exportsDir, 'account', req.id);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'export.json');
    writeFileSync(file, JSON.stringify(dump, null, 2));
    const csvUris: Record<string, string> = {};
    for (const table of EXPORT_CSV_TABLES) {
      const csvFile = join(dir, `${table}.csv`);
      writeFileSync(csvFile, await this.csvExport(user.id, table, dump));
      csvUris[table] = `file://${csvFile}`;
    }
    req.status = 'prete';
    req.export_uri = `file://${file}`;
    req.completed_at = new Date();
    await this.ds.transaction(async (m) => {
      await m.getRepository(AccountRequest).save(req);
      await this.audit.record({ entity: 'account_requests', entity_id: req.id, action: 'export', actor: user, actor_role: 'eleveur', diff: { type: 'export', files: EXPORT_CSV_TABLES.length + 1 } }, m);
    });
    return { request_id: req.id, status: req.status, export_uri: req.export_uri, csv_uris: csvUris };
  }

  async request(user: AuthUser, id: string) {
    const r = await this.ds.getRepository(AccountRequest).findOne({ where: { id, user_id: user.id } });
    if (!r) throw Errors.notFound('Demande');
    return r;
  }

  /** Account deletion with a 30-day withdrawal period (03 §8 account_requests). */
  async requestDeletion(user: AuthUser) {
    const repo = this.ds.getRepository(AccountRequest);
    const scheduled = new Date(Date.now() + 30 * 86400_000);
    const r = await repo.save(repo.create({ user_id: user.id, type: 'suppression', status: 'recue', scheduled_for: scheduled }));
    return { request_id: r.id, status: r.status, scheduled_for: scheduled.toISOString() };
  }

  async cancelRequest(user: AuthUser, id: string) {
    const r = await this.request(user, id);
    if (!['recue', 'en_cours'].includes(r.status)) throw Errors.business('RG-CON-01', 'Demande déjà traitée');
    r.status = 'annulee';
    await this.ds.getRepository(AccountRequest).save(r);
    return r;
  }

  /** Full data export for GET /me/export (RGPD portability). */
  async fullExport(userId: string): Promise<Record<string, unknown>> {
    const user = await this.me(userId);
    const consents = await this.consents({ id: userId, phone: '', platform_roles: [] });
    const farms: Array<{ id: string }> = await this.ds.query(`SELECT id FROM farms WHERE owner_id = $1`, [userId]);
    const farmIds = farms.map((f) => f.id);
    const dump: Record<string, unknown> = { generated_at: new Date().toISOString(), user, consents };
    for (const t of EXPORT_DATA_TABLES) {
      dump[t] = farmIds.length ? await this.ds.query(`SELECT * FROM ${t} WHERE ${t === 'farms' ? 'id' : 'farm_id'} = ANY($1)`, [farmIds]) : [];
    }
    return dump;
  }

  /**
   * One table of the export as CSV (EF-CON-03). Data tables keep their column order even when empty;
   * `user` is one line, `consents` one line per consent. Cells that a spreadsheet would run are neutralised.
   */
  async csvExport(userId: string, table: string, dump?: Record<string, unknown>): Promise<string> {
    if (!(EXPORT_CSV_TABLES as readonly string[]).includes(table)) throw Errors.validation({ table: `table inconnue (${EXPORT_CSV_TABLES.join(', ')})` });
    const data = dump ?? (await this.fullExport(userId));
    const value = data[table];
    const rows = (Array.isArray(value) ? value : [value]) as Array<Record<string, unknown>>;
    let headers: string[];
    if ((EXPORT_DATA_TABLES as readonly string[]).includes(table)) {
      const cols: Array<{ column_name: string }> = await this.ds.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 ORDER BY ordinal_position`,
        [table],
      );
      headers = cols.map((c) => c.column_name);
    } else headers = [...new Set(rows.flatMap((r) => Object.keys(r ?? {})))];
    return toCsv(headers, rows);
  }

  /** Cancel a pending deletion request (within the 30-day withdrawal period). */
  async cancelDeletion(user: AuthUser) {
    const repo = this.ds.getRepository(AccountRequest);
    const pending = await repo.findOne({
      where: { user_id: user.id, type: 'suppression', status: 'recue' },
      order: { requested_at: 'DESC' },
    });
    if (!pending) throw Errors.notFound('Demande de suppression');
    pending.status = 'annulee';
    await repo.save(pending);
    return { request_id: pending.id, status: 'annulee' };
  }
}
