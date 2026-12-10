import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { existsSync, readdirSync, rmSync, statSync } from 'fs';
import { join, resolve, sep } from 'path';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { READ_ONLY_NOTICE, TRIAL_NOTICE } from '../billing/notices/account-notices.rules';
import { config } from '../config';

/** Rows touched by an UPDATE or DELETE run through `query` (node-postgres returns [rows, count] with TypeORM). */
const affected = (result: unknown): number => (typeof result === 'number' ? result : ((result as [unknown, number])?.[1] ?? 0));

/**
 * Durees de conservation de P1.4 (BE-12). Registre des traitements, pas une regle d'espece ou de pays : decisions ecrites, a changer avec elles.
 *  - e-mails journalises dans outbound_messages (canal email) : 90 jours (Q-ESSAI-22 transpose a outbound_messages depuis D-14, Q-V3-02) ;
 *  - avis de preavis de purge par e-mail (gabarit purge_notice_email) : 12 mois (Q-ESSAI-22, Q-V3-02) ;
 *  - empreintes d'essai (trial_grants) d'un compte supprime : 24 mois apres la suppression (Q-ESSAI-10).
 */
export const EMAIL_LOG_RETENTION_DAYS = 90;
export const PURGE_NOTICE_EMAIL_TEMPLATE = 'purge_notice_email';
export const PURGE_NOTICE_EMAIL_RETENTION_MONTHS = 12;
export const TRIAL_GRANT_RETENTION_MONTHS = 24;

/**
 * Avis de compte dont l'idempotence lit `recipient_user_id` (account-notices.service.ts : un `read_only_notice` par fin de droits, un `trial_notice`
 * par (compte, plan_offset)) : a 90 jours, leur numero et leur corps sont effaces mais le LIEN AU COMPTE EST GARDE, sinon l'avis repartirait a la
 * passe suivante (revue globale MAJ-3). Le lien seul n'est pas un contenu : il dit qu'un avis de compte a ete envoye a ce compte, ce que l'audit dit aussi.
 */
export const ACCOUNT_NOTICE_TEMPLATES: readonly string[] = [TRIAL_NOTICE, READ_ONLY_NOTICE];

/**
 * Anonymisation d'un e-mail journalise : numero eventuel '***', corps NULL, lien au compte NULL (la ligne, son statut et son cout restent).
 * Le filtre reprend EXACTEMENT le predicat de l'index partiel outbound_email_retention_idx (migration 033, revue A-02) :
 * `channel = 'email' AND recipient_user_id IS NOT NULL` ; une ligne traitee sort de l'index (recipient_user_id NULL), sauf un avis de compte
 * (lien garde : il reste dans l'index, quelques lignes par compte).
 */
const EMAIL_ANON_SET = `recipient_phone = CASE WHEN recipient_phone IS NULL THEN NULL ELSE '***' END, body = NULL, recipient_user_id = NULL`;
/** E-mails ordinaires de plus de $1 jours (tout gabarit sauf ceux de $2 : avis de preavis et avis de compte). */
export const EMAIL_LOG_ANON_SQL = `UPDATE outbound_messages SET ${EMAIL_ANON_SET}
  WHERE channel = 'email' AND recipient_user_id IS NOT NULL AND queued_at < now() - make_interval(days => $1) AND template_code <> ALL($2::text[])`;
/**
 * Avis de compte ($2) de plus de $1 jours : numero et corps effaces, lien au compte garde ; une ligne deja traitee n'est plus touchee (la passe
 * suivante ne relit que ce qui reste a effacer).
 */
export const ACCOUNT_NOTICE_ANON_SQL = `UPDATE outbound_messages SET recipient_phone = CASE WHEN recipient_phone IS NULL THEN NULL ELSE '***' END, body = NULL
  WHERE channel = 'email' AND recipient_user_id IS NOT NULL AND queued_at < now() - make_interval(days => $1) AND template_code = ANY($2::text[])
    AND (body IS NOT NULL OR recipient_phone <> '***')`;
/** Avis de preavis de purge (gabarit $2) de plus de $1 mois. */
export const PURGE_NOTICE_ANON_SQL = `UPDATE outbound_messages SET ${EMAIL_ANON_SET}
  WHERE channel = 'email' AND recipient_user_id IS NOT NULL AND queued_at < now() - make_interval(months => $1) AND template_code = $2`;
/** Empreintes d'essai des comptes supprimes depuis plus de $1 mois (index partiel users_deleted_at_idx de 033, puis trial_grants_user_idx). */
export const TRIAL_GRANTS_PURGE_SQL = `DELETE FROM trial_grants
  WHERE user_id IN (SELECT id FROM users WHERE deleted_at IS NOT NULL AND deleted_at < now() - make_interval(months => $1))`;

/** Ce qu'il faut pour lancer des requetes : EntityManager (transaction) ou DataSource. */
interface Queryable {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/**
 * Suppression des demandes d'inscription echues (SIG-L28), dans la transaction `em` de l'appelant : purge horaire (toutes) et rejeu d'une demande
 * echue par POST /v1/auth/register (`onlyId`, signup.service.ts replay ; revue globale : une seule fonction). Dans l'ordre : e-mails d'inscription sans
 * compte qui porteraient encore le numero saisi (anonymises), jetons email_verify (ils portent l'adresse en clair), puis les demandes.
 */
export async function deleteExpiredSignupRequests(em: Queryable, onlyId?: string): Promise<{ count: number; anonymized: number }> {
  const expired = `SELECT %s FROM signup_requests WHERE expires_at <= now() AND ($1::uuid IS NULL OR id = $1::uuid)`;
  const param = [onlyId ?? null];
  // Le numero saisi (jamais prouve) ne survit pas a la demande (revue globale P1.4-v2) : les e-mails d'inscription sont journalises sans lui
  // (marqueur, SignupService.deliver) ; une ligne qui le porterait encore (ecrite avant ce correctif) est anonymisee ici, avant la suppression
  // des demandes qui donnent ces numeros (index outbound_recipient_idx). Seuls les e-mails d'inscription sans compte sont touches.
  const anonymized = affected(
    await em.query(
      `UPDATE outbound_messages SET recipient_phone = '***'
        WHERE recipient_phone IN (${expired.replace('%s', 'phone')})
          AND recipient_user_id IS NULL AND channel = 'email' AND template_code IN ('auth_email_verify', 'auth_account_exists')`,
      param,
    ),
  );
  await em.query(`DELETE FROM auth_link_tokens WHERE purpose = 'email_verify' AND signup_request_id IN (${expired.replace('%s', 'id')})`, param);
  const count = affected(await em.query(`DELETE FROM signup_requests WHERE expires_at <= now() AND ($1::uuid IS NULL OR id = $1::uuid)`, param));
  return { count, anonymized };
}

/** An account deletion request (`account_requests`, type suppression) to execute. */
export interface DeletionRequest {
  id: string;
  user_id: string;
}

/**
 * One account deletion, in ONE transaction with its audit line (EF-CON-04, loi 2024/017 right to erasure): the account is
 * anonymised (no phone, no name), its tokens, OTP codes, analytics events and export files are deleted, the messages sent to it
 * are anonymised at once, its farms are closed and stripped of what identifies a person. Kept, on purpose: consents (proof),
 * payments (accounting duty, 10 years, registry T-04), sync receipts and the audit trail (ids only).
 * Returns the export files and directories to remove after the COMMIT.
 * Module function (BE-06): reusable by any batch (nightly deletions, purge of free accounts in wave 4) through
 * `RetentionService.executeDeletions`; the caller owns the transaction.
 */
export async function executeDeletion(em: EntityManager, req: DeletionRequest, audit: Pick<AuditService, 'record'>): Promise<string[]> {
  const rows: Array<{ id: string; phone: string }> = await em.query(`SELECT id, phone FROM users WHERE id = $1 FOR UPDATE`, [req.user_id]);
  const u = rows[0];
  if (!u) {
    await em.query(`UPDATE account_requests SET status = 'executee', completed_at = now() WHERE id = $1`, [req.id]);
    return [];
  }
  const phone = u.phone;

  // Farms and everything attached to them: closed, then stripped of the free text and the places that identify a person.
  const farms: Array<{ id: string }> = await em.query(`SELECT id FROM farms WHERE owner_id = $1`, [u.id]);
  const farmIds = farms.map((f) => f.id);
  if (farmIds.length) {
    for (const table of ['batches', 'dogs', 'animals', 'daily_logs', 'health_events', 'reminders', 'tasks', 'stock_movements', 'products_sales', 'expenses']) {
      await em.query(`UPDATE ${table} SET deleted_at = now() WHERE farm_id = ANY($1) AND deleted_at IS NULL`, [farmIds]);
    }
    await em.query(`UPDATE health_events SET performed_by = NULL, notes = NULL WHERE farm_id = ANY($1)`, [farmIds]);
    await em.query(`UPDATE daily_logs SET notes = NULL WHERE farm_id = ANY($1)`, [farmIds]);
    await em.query(`UPDATE tasks SET notes = NULL WHERE farm_id = ANY($1)`, [farmIds]);
    await em.query(`UPDATE stock_movements SET supplier = NULL, notes = NULL WHERE farm_id = ANY($1)`, [farmIds]);
    await em.query(`UPDATE products_sales SET client_name = NULL WHERE farm_id = ANY($1)`, [farmIds]);
    await em.query(`UPDATE expenses SET supplier = NULL WHERE farm_id = ANY($1)`, [farmIds]);
    await em.query(`UPDATE farm_settings SET oncall_default = '{}'::jsonb WHERE farm_id = ANY($1)`, [farmIds]);
    const hasLocation: Array<{ n: number }> = await em.query(
      `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'farms' AND column_name = 'location'`,
    );
    await em.query(
      `UPDATE farms SET name = 'Exploitation supprimee', manager_name = NULL, locality = NULL, gps_lat = NULL, gps_lng = NULL${hasLocation[0].n ? ', location = NULL' : ''}, deleted_at = COALESCE(deleted_at, now())
        WHERE id = ANY($1)`,
      [farmIds],
    );
  }

  // Export files of the account: its data portability requests and its CSV exports.
  const paths: string[] = [];
  const requests: Array<{ id: string }> = await em.query(`SELECT id FROM account_requests WHERE user_id = $1 AND type = 'export'`, [u.id]);
  for (const r of requests) paths.push(join(config().exportsDir, 'account', r.id));
  const jobs: Array<{ file_uri: string }> = await em.query(`SELECT file_uri FROM export_jobs WHERE requested_by = $1 AND file_uri IS NOT NULL`, [u.id]);
  for (const j of jobs) paths.push(j.file_uri.replace(/^file:\/\//, ''));
  await em.query(`UPDATE account_requests SET export_uri = NULL WHERE user_id = $1`, [u.id]);
  await em.query(`UPDATE export_jobs SET file_uri = NULL WHERE requested_by = $1`, [u.id]);

  // Personal traces: tokens, one-time codes, analytics events, leads of the same number; messages anonymised at once.
  await em.query(`DELETE FROM refresh_tokens WHERE user_id = $1`, [u.id]);
  await em.query(`DELETE FROM auth_link_tokens WHERE user_id = $1`, [u.id]);
  await em.query(`DELETE FROM otp_codes WHERE phone = $1`, [phone]);
  await em.query(`DELETE FROM analytics_events WHERE user_id = $1`, [u.id]);
  await em.query(`DELETE FROM leads WHERE phone = $1`, [phone]);
  await em.query(`UPDATE outbound_messages SET recipient_phone = CASE WHEN recipient_phone IS NULL THEN NULL ELSE '***' END, body = NULL WHERE recipient_user_id = $1 OR recipient_phone = $2`, [u.id, phone]);
  await em.query(`UPDATE memberships SET status = 'retire', deleted_at = COALESCE(deleted_at, now()) WHERE user_id = $1`, [u.id]);
  await em.query(`UPDATE consents SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [u.id]);

  // Other places that kept the number or the name. The pseudonym is the one of the account (`users.phone`), so that the cancellation of an
  // import (which finds its accounts by phone) still works and the ids of what the import created stay.
  const pseudonym = `supprime:${u.id}`;
  await em.query(
    `UPDATE import_jobs SET rows = (
       SELECT COALESCE(jsonb_agg(CASE WHEN e->>'phone' = $1 THEN (e - 'name' - 'farm_name' - 'locality' - 'region') || jsonb_build_object('phone', $2::text) ELSE e END), '[]'::jsonb)
         FROM jsonb_array_elements(rows) e)
     WHERE rows @> jsonb_build_array(jsonb_build_object('phone', $1::text))`,
    [phone, pseudonym],
  );
  if (farmIds.length) {
    await em.query(
      `UPDATE alert_events SET escalation = (SELECT COALESCE(jsonb_agg(e - 'name' - 'phone'), '[]'::jsonb) FROM jsonb_array_elements(escalation) e) WHERE farm_id = ANY($1)`,
      [farmIds],
    );
  }
  // Payments stay 10 years (accounting duty, T-04) without the number of the payer.
  await em.query(`UPDATE payments SET phone = $2 WHERE phone = $1 OR (payer_type = 'user' AND payer_id = $3)`, [phone, pseudonym, u.id]);

  // The account itself: nothing that identifies the person remains (the phone is unique, so it is replaced by a token).
  await em.query(
    `UPDATE users SET phone = 'supprime:' || id::text, full_name = NULL, email = NULL, otp_verified = false, password_hash = NULL, password_changed_at = NULL, phone_verified_at = NULL, platform_roles = '{}',
            has_smartphone = false, account_status = 'cloture', deleted_at = now(), last_active_at = NULL WHERE id = $1`,
    [u.id],
  );
  // Journeys (ADR-023): enrollments and baselines deleted logically, the free text of the append-only journals erased. Done AFTER the account is
  // closed: the database only allows it for a terminal farm (farm deleted AND owner closed), never for a restorable one.
  if (farmIds.length) {
    await em.query(`SELECT rf_erase_parcours_farm(f) FROM unnest($1::uuid[]) f`, [farmIds]);
    // The frozen periods of the Structure snapshots (DI-PARC-02) remember farm ids: the periods the farms contributed to are withdrawn (masked for
    // good) and the ids are erased with them.
    await em.query(`UPDATE parcours_impact_freezes SET withdrawn = true, farm_ids = '{}' WHERE farm_ids && $1::uuid[]`, [farmIds]);
  }
  await em.query(`UPDATE account_requests SET status = 'executee', completed_at = now() WHERE id = $1`, [req.id]);
  await audit.record(
    { entity: 'users', entity_id: u.id, action: 'delete', actor: null, actor_role: 'systeme', diff: { request_id: req.id, farms: farmIds.length, step: 'anonymised' } },
    em,
  );
  return paths;
}

/**
 * Nightly job (03:00): account deletions whose 30-day withdrawal period is over (EF-CON-04), purge of exports, anonymisation of
 * old delivery logs, purge of leads, analytics events and audit lines past their retention (dossier 08 GOV-07, registry in
 * data-registry.ts, loi 2024/017).
 */
@Injectable()
export class RetentionService {
  private readonly logger = new Logger(RetentionService.name);

  constructor(
    private readonly ds: DataSource,
    private readonly audit: AuditService,
  ) {}

  @Cron('0 3 * * *')
  async run() {
    await this.purgeExpiredDeletions();
    await this.purgeExports();
    await this.anonymizeOldLogs();
    await this.anonymizeEmailLogs();
    await this.purgeTrialGrants();
    await this.purgeOtpCodes();
    await this.purgeLinkTokens();
    await this.purgeSignupRequests();
    await this.purgeLeads();
    await this.purgeAnalyticsEvents();
    await this.purgeAuditLog();
    // membership_scope_history is purged by the OWNER (migrate service, mode purge-scope-history), never by the API (revue v8 MAJ-1).
  }

  /**
   * Demandes d'inscription du site (SIG-L28) : numero, adresse, nom, choix de consentement et haché du mot de passe ne vivent pas plus de
   * 24 h (`expires_at`). Passe chaque heure : une demande echue est lue par rien (le lien expire avec elle), la purge borne la conservation.
   */
  @Cron('7 * * * *')
  async purgeSignupRequests(): Promise<number> {
    const { count, anonymized } = await this.ds.transaction((em) => deleteExpiredSignupRequests(em));
    this.logger.log(`purgeSignupRequests: ${count} demande(s) d'inscription supprimee(s), ${anonymized} e-mail(s) d'inscription anonymise(s)`);
    return count;
  }

  /**
   * OTP codes (real and decoy) live minutes (OTP_TTL) and the per-number limit is kept in the KV store, not
   * here: a code expired for more than a day is no longer read by anything. Deleting them keeps phone numbers
   * no longer than needed and bounds the table (decoy codes included).
   */
  async purgeOtpCodes(): Promise<number> {
    const count = affected(await this.ds.query(`DELETE FROM otp_codes WHERE expires_at < now() - interval '1 day'`));
    this.logger.log(`purgeOtpCodes: ${count} code(s) supprime(s)`);
    return count;
  }

  /**
   * Single-use link tokens (ADR-020 J, `auth_link_tokens`): a row expired for more than 7 days is read by nothing (a consumed, revoked or
   * expired token is refused the same way). Only the SHA-256 of the token is stored; the purge bounds the table and the operator names.
   */
  async purgeLinkTokens(): Promise<number> {
    const count = affected(await this.ds.query(`DELETE FROM auth_link_tokens WHERE expires_at < now() - interval '7 days'`));
    this.logger.log(`purgeLinkTokens: ${count} jeton(s) de lien supprime(s)`);
    return count;
  }

  /** Process account deletion requests whose 30-day withdrawal period has elapsed. */
  async purgeExpiredDeletions(): Promise<number> {
    const requests: Array<{ id: string; user_id: string }> = await this.ds.query(
      `SELECT id, user_id FROM account_requests WHERE type = 'suppression' AND status = 'recue' AND scheduled_for < now()`,
    );
    await this.executeDeletions(requests);
    this.logger.log(`purgeExpiredDeletions: ${requests.length} account(s) purged`);
    return requests.length;
  }

  /**
   * BE-06: executes a batch of deletion requests, each in ITS OWN transaction (one account, one commit, one audit line), in the given order.
   * The export files of an account are removed once its transaction is committed (a rollback must not lose them; a missing file is not an
   * error). A failure stops the batch and is thrown (the accounts already committed stay deleted), as the nightly job always did.
   * Returns the number of requests executed.
   */
  async executeDeletions(requests: readonly DeletionRequest[]): Promise<number> {
    for (const req of requests) {
      const paths = await this.ds.transaction((em) => executeDeletion(em, req, this.audit));
      for (const path of paths) this.removePath(path);
    }
    return requests.length;
  }

  /** Deletes a file or a directory under EXPORTS_DIR only; a path that is already gone is the expected case, anything else is logged. */
  private removePath(path: string): void {
    const root = resolve(config().exportsDir) + sep;
    const target = resolve(path);
    if (!target.startsWith(root)) {
      this.logger.error(`suppression refusee hors de EXPORTS_DIR : ${target}`);
      return;
    }
    try {
      rmSync(target, { recursive: true, force: true });
    } catch (e) {
      this.logger.error(`suppression de ${target} impossible : ${(e as Error).message}`);
    }
  }

  /**
   * Export files older than EXPORT_RETENTION_DAYS (7 by default) are deleted from EXPORTS_DIR/csv/* and EXPORTS_DIR/account/*,
   * and their links are cleared (`export_jobs.file_uri`, `account_requests.export_uri`). The link is of limited duration (03 section 8).
   */
  async purgeExports(now = new Date()): Promise<number> {
    const limit = now.getTime() - config().exportRetentionDays * 86400_000;
    let files = 0;
    for (const sub of ['csv', 'account']) {
      const dir = join(config().exportsDir, sub);
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).mtimeMs < limit) {
          this.removePath(path);
          files++;
        }
      }
    }
    const cut = new Date(limit);
    const jobs = affected(await this.ds.query(`UPDATE export_jobs SET file_uri = NULL WHERE file_uri IS NOT NULL AND created_at < $1`, [cut]));
    const reqs = affected(await this.ds.query(`UPDATE account_requests SET export_uri = NULL WHERE export_uri IS NOT NULL AND requested_at < $1`, [cut]));
    this.logger.log(`purgeExports: ${files} fichier(s) ou dossier(s) supprime(s), ${jobs + reqs} lien(s) efface(s)`);
    return files;
  }

  /**
   * Delivery logs: the dossier keeps them 24 months (GOV-07). After that the number and the text are erased
   * (the line, its cost and its status stay for billing statistics).
   */
  async anonymizeOldLogs(): Promise<number> {
    const count = affected(
      await this.ds.query(`UPDATE outbound_messages SET recipient_phone = CASE WHEN recipient_phone IS NULL THEN NULL ELSE '***' END, body = NULL WHERE queued_at < now() - interval '24 months' AND (recipient_phone <> '***' OR body IS NOT NULL)`),
    );
    this.logger.log(`anonymizeOldLogs: ${count} message(s) anonymized`);
    return count;
  }

  /**
   * BE-12 (Q-ESSAI-22, Q-V3-02) : e-mails journalises (outbound_messages, canal email) rattaches a un compte : a 90 jours, la ligne perd son lien au
   * compte, le numero eventuel et le corps ; les avis de preavis de purge (purge_notice_email) sont gardes 12 mois. Les autres canaux : 24 mois
   * (anonymizeOldLogs). Deux requetes sur l'index partiel outbound_email_retention_idx (033).
   */
  async anonymizeEmailLogs(): Promise<number> {
    const emails = affected(await this.ds.query(EMAIL_LOG_ANON_SQL, [EMAIL_LOG_RETENTION_DAYS, [PURGE_NOTICE_EMAIL_TEMPLATE, ...ACCOUNT_NOTICE_TEMPLATES]]));
    const accountNotices = affected(await this.ds.query(ACCOUNT_NOTICE_ANON_SQL, [EMAIL_LOG_RETENTION_DAYS, ACCOUNT_NOTICE_TEMPLATES]));
    const notices = affected(await this.ds.query(PURGE_NOTICE_ANON_SQL, [PURGE_NOTICE_EMAIL_RETENTION_MONTHS, PURGE_NOTICE_EMAIL_TEMPLATE]));
    this.logger.log(`anonymizeEmailLogs: ${emails} e-mail(s), ${accountNotices} avis de compte (lien garde) et ${notices} avis de preavis anonymise(s)`);
    return emails + accountNotices + notices;
  }

  /**
   * BE-12 (Q-ESSAI-10) : les empreintes d'essai (trial_grants) d'un compte supprime empechent un deuxieme essai pendant 24 mois apres la suppression,
   * puis sont supprimees. Les empreintes des comptes actifs ne sont jamais touchees.
   */
  async purgeTrialGrants(): Promise<number> {
    const count = affected(await this.ds.query(TRIAL_GRANTS_PURGE_SQL, [TRIAL_GRANT_RETENTION_MONTHS]));
    this.logger.log(`purgeTrialGrants: ${count} empreinte(s) d'essai supprimee(s)`);
    return count;
  }

  /** Prospects (POST /leads): PROVISIONAL duration, not fixed by the dossier (Q-RET-01). */
  async purgeLeads(): Promise<number> {
    const count = affected(await this.ds.query(`DELETE FROM leads WHERE created_at < now() - make_interval(months => $1)`, [config().leadsRetentionMonths]));
    this.logger.log(`purgeLeads: ${count} prospect(s) supprime(s)`);
    return count;
  }

  /** Analytics events: 24 months (registry T-07); the daily aggregates in analytics_daily carry no person. */
  async purgeAnalyticsEvents(): Promise<number> {
    const count = affected(await this.ds.query(`DELETE FROM analytics_events WHERE received_at < now() - make_interval(months => $1)`, [config().analyticsRetentionMonths]));
    this.logger.log(`purgeAnalyticsEvents: ${count} evenement(s) supprime(s)`);
    return count;
  }

  /** Audit trail: 5 years (GOV-07). The only DELETE the append-only trigger lets through (rows older than 5 years). */
  async purgeAuditLog(): Promise<number> {
    // Through the SECURITY DEFINER function of migration 015: the application role has no DELETE on audit_log.
    const rows: Array<{ n: number }> = await this.ds.query(`SELECT rf_purge_audit_log() AS n`);
    const count = Number(rows[0]?.n ?? 0);
    this.logger.log(`purgeAuditLog: ${count} ligne(s) supprimee(s)`);
    return count;
  }
}
