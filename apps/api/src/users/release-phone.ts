/**
 * Operations command `accounts:release-phone` (BE-16, D-15 Q-SEC05-01, auth-mot-de-passe `x-operations['accounts:release-phone']`, ADR-022):
 * the support frees a phone number held by a SITE account whose number was never proven (`account_origin = 'site' AND phone_verified_at IS NULL`),
 * once the person who claims the number has proven to own it (runbook OPS-06, proof kept in the ticket). The real holder can then sign up or
 * log in by code (POST /v1/auth/otp/verify creates the account and asks the trial if eligible).
 *
 * Dry run by default: account found (id, number and address masked), origin, proofs, creation date, codes that would be deleted; nothing written.
 * `execute` (with `--operator` AND `--ticket`, both recorded in the audit line) does ONE transaction: `users ... FOR UPDATE`, the predicate of a
 * site account re-checked, `users.phone = 'libere:' || id` (out of E.164, unique, like `supprime:` of the deletion), the `otp_codes` of the number
 * deleted, one `audit_log` line `{ field: phone, action: phone_released, source, operator, ticket }` WITHOUT the number. No session nor link is
 * revoked (the account keeps its login by address), no data of the account is erased, its trial fingerprint is not touched. After the COMMIT the
 * caller ALWAYS resets the code counters of the number (resetOtpCounters: the holder does not inherit a 429 or a lock) and, for a PROVEN address
 * only, sends the e-mail `auth_phone_released` to the account (notifyPhoneReleased).
 *
 * Any other account is refused with its reason (hors_site, numero prouve, compte inconnu) and nothing is written. A second run on the same number
 * finds no account (the number is no longer held): refusal `no_account`, nothing written (idempotent).
 */
import { Logger } from '@nestjs/common';
import { config } from '../config';
import { SITE_ACCOUNT_SQL } from '../common/site-account';
import { E164, isEmailAddress, maskEmail, maskPhone, normalisePhone, renderTemplate } from '../common/text';
import type { MessagingService } from '../notifications/messaging.service';
import { NO_RECIPIENT_PHONE } from '../notifications/messaging.service';
import { AUTH_EMAILS, MailLang } from './auth-emails';
import { OPERATOR, SqlClient } from './set-email';

export const RELEASE_PHONE_SOURCE = 'accounts:release-phone';
/** Pseudonym prefix of a released number (`libere:<user id>`): never E.164, so never matched by a login, a code or a message. */
export const RELEASED_PHONE_PREFIX = 'libere:';
export const PHONE_RELEASED_EMAIL = 'auth_phone_released';

export const RELEASE_PHONE_USAGE = 'usage : accounts:release-phone --phone <+E.164> [--execute --operator <nom> --ticket <reference du support>]';

/** Support ticket reference: letters, digits and `. _ # / -`, 2 to 64 characters, starting with a letter or a digit (no space, no address). */
export const TICKET = /^[A-Za-z0-9][A-Za-z0-9._#/-]{1,63}$/;

export type ReleasePhoneRefusal = 'usage' | 'invalid_phone' | 'no_account' | 'hors_site' | 'phone_proven';

export class ReleasePhoneError extends Error {
  constructor(
    readonly code: ReleasePhoneRefusal,
    message: string,
  ) {
    super(message);
  }
}

export interface ReleasePhoneInput {
  phone: string;
  execute: boolean;
  /** Who runs the command (name or initials, no address, no number): required with execute, recorded in the audit line. */
  operator?: string;
  /** Reference of the support ticket that keeps the proof of possession: required with execute, recorded in the audit line. */
  ticket?: string;
}

export interface ReleasePhoneOutcome {
  /** dry_run: nothing written; released: number replaced by the pseudonym, codes deleted, audit line written. */
  status: 'dry_run' | 'released';
  user_id: string;
  phone_masked: string;
  email_masked: string | null;
  /** Always 'site' (any other origin is refused). */
  origin: string;
  /** Always false (a proven number is refused). */
  phone_verified: boolean;
  email_verified: boolean;
  account_status: string;
  /** The account asked its deletion (deleted_at set) but is not anonymised yet: released all the same (contract: « actif ou supprime »). */
  deleted: boolean;
  created_at: Date;
  /** One-time codes of the number that execute deletes (dry run) or deleted (released). */
  otp_codes: number;
  /** Released only: the pseudonym now in users.phone. */
  released_as?: string;
}

/** What the e-mail after the COMMIT needs. Never printed (the address is in clear). */
export interface PhoneReleasedNotice {
  user_id: string;
  email: string;
  lang: MailLang;
  ticket: string;
}

export interface ReleasePhoneResult {
  outcome: ReleasePhoneOutcome;
  /** Released account with a valid AND proven address: the e-mail to send after the COMMIT; null otherwise (dry run, see `skipped`). */
  notice: PhoneReleasedNotice | null;
  /** Released only, when no e-mail is due: why (no valid address, or an address never proven: it may belong to anybody). */
  skipped: 'sans_adresse' | 'adresse_non_prouvee' | null;
  /** Released only: the number freed, for the reset of its code counters after the COMMIT. Never printed. */
  released_phone: string | null;
}

/**
 * Redis counters of the code routes keyed by the number (auth.service.ts: requestOtp, assertNotBlocked, registerFailure). The real holder must not
 * inherit the refusals (429) or the lock earned on the number while the site account held it. Checked against auth.service.ts by the spec.
 */
export const OTP_PHONE_COUNTER_PREFIXES = ['otp:req:', 'otp:reqday:', 'otp:verday:', 'otp:fail:', 'otp:lvl:', 'otp:lock:'] as const;
export const otpCounterKeys = (phone: string): string[] => OTP_PHONE_COUNTER_PREFIXES.map((p) => `${p}${phone}`);

/** The national digits of the number (the last 8), which must never be copied into the operator label or the ticket (audit without the number). */
const carriesNumber = (text: string, phone: string): boolean => text.replace(/\D/g, '').includes(phone.replace(/\D/g, '').slice(-8));

/** Normalised number (E.164) and checked operator and ticket, or a refusal. */
export function parseReleasePhoneInput(input: ReleasePhoneInput): { phone: string; operator: string | null; ticket: string | null } {
  const operator = typeof input.operator === 'string' ? input.operator.trim() : '';
  const ticket = typeof input.ticket === 'string' ? input.ticket.trim() : '';
  if (input.execute && !OPERATOR.test(operator)) throw new ReleasePhoneError('usage', '--operator requis avec --execute (nom ou initiales, 2 a 64 caracteres, sans adresse)');
  if (input.execute && !TICKET.test(ticket)) throw new ReleasePhoneError('usage', '--ticket requis avec --execute (reference du support, 2 a 64 caracteres : lettres, chiffres, . _ # / -)');
  const phone = normalisePhone(input.phone ?? '');
  if (!E164.test(phone)) throw new ReleasePhoneError('invalid_phone', 'numero invalide : format E.164 attendu (ex. +2376XXXXXXXX)');
  if (input.execute && (carriesNumber(operator, phone) || carriesNumber(ticket, phone)))
    throw new ReleasePhoneError('usage', '--operator et --ticket ne doivent pas contenir le numero (la ligne d audit est ecrite sans le numero)');
  return { phone, operator: input.execute ? operator : null, ticket: input.execute ? ticket : null };
}

interface UserRow {
  id: string;
  email: string | null;
  locale: string;
  origin: string;
  phone_verified: boolean;
  email_verified: boolean;
  account_status: string;
  deleted: boolean;
  created_at: Date;
}

export async function releasePhone(db: SqlClient, input: ReleasePhoneInput): Promise<ReleasePhoneResult> {
  const target = parseReleasePhoneInput(input);
  const masked = maskPhone(target.phone);
  await db.query('BEGIN');
  try {
    // users.phone is UNIQUE: at most one row, deleted accounts included (an anonymised account holds `supprime:<id>`, never a number).
    const found = await db.query<UserRow>(
      `SELECT id, email, locale, account_origin AS origin, (phone_verified_at IS NOT NULL) AS phone_verified, (email_verified_at IS NOT NULL) AS email_verified,
              account_status, (deleted_at IS NOT NULL) AS deleted, created_at
         FROM users WHERE phone = $1 FOR UPDATE`,
      [target.phone],
    );
    const user = found.rows[0];
    if (!user) throw new ReleasePhoneError('no_account', `compte inconnu : aucun compte ne porte le numero ${masked} (deja libere, ou jamais inscrit) ; rien ecrit`);
    if (user.origin !== 'site')
      throw new ReleasePhoneError('hors_site', `hors_site : le compte ${user.id} (${masked}) n a pas ete cree par l inscription du site ; seul un compte du site a numero non prouve se libere ; rien ecrit`);
    if (user.phone_verified)
      throw new ReleasePhoneError('phone_proven', `numero prouve : le compte ${user.id} (${masked}) a prouve ce numero par un code ; le litige passe par une verification hors outil ; rien ecrit`);
    const codes = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM otp_codes WHERE phone = $1`, [target.phone]);
    const outcome: ReleasePhoneOutcome = {
      status: 'dry_run',
      user_id: user.id,
      phone_masked: masked,
      email_masked: user.email ? maskEmail(user.email) : null,
      origin: user.origin,
      phone_verified: user.phone_verified,
      email_verified: user.email_verified,
      account_status: user.account_status,
      deleted: user.deleted,
      created_at: user.created_at,
      otp_codes: codes.rows[0].n,
    };
    if (!input.execute) {
      await db.query('ROLLBACK');
      return { outcome, notice: null, skipped: null, released_phone: null };
    }
    // The predicate of a site account is re-checked by the UPDATE itself (one definition, SITE_ACCOUNT_SQL): the row is locked, so 0 rows here
    // would mean the lock did not hold; never write the audit line without the change.
    const updated = await db.query<{ phone: string }>(
      `UPDATE users SET phone = '${RELEASED_PHONE_PREFIX}' || id::text, updated_at = now() WHERE id = $1 AND phone = $2 AND ${SITE_ACCOUNT_SQL('users')} RETURNING phone`,
      [user.id, target.phone],
    );
    if (updated.rows.length !== 1) throw new Error('accounts:release-phone : le compte a change pendant la transaction, rien ecrit');
    const deleted = await db.query(`DELETE FROM otp_codes WHERE phone = $1`, [target.phone]);
    // Never the number (nor its mask) in the trail: the command, who ran it, which ticket keeps the proof.
    await db.query(
      `INSERT INTO audit_log (entity, entity_id, action, actor_id, actor_role, on_behalf_of_farm_id, diff) VALUES ('users', $1, 'update', NULL, 'exploitation', NULL, $2)`,
      [user.id, JSON.stringify({ field: 'phone', action: 'phone_released', source: RELEASE_PHONE_SOURCE, operator: target.operator, ticket: target.ticket })],
    );
    await db.query('COMMIT');
    const lang: MailLang = user.locale === 'en' ? 'en' : 'fr';
    // Only to a PROVEN address (MINEUR-1 of the review): an address never proven may be anybody's.
    const valid = isEmailAddress(user.email);
    const notice = valid && user.email_verified ? { user_id: user.id, email: user.email as string, lang, ticket: target.ticket as string } : null;
    return {
      outcome: { ...outcome, status: 'released', otp_codes: deleted.rowCount ?? 0, released_as: updated.rows[0].phone },
      notice,
      skipped: notice ? null : valid ? 'adresse_non_prouvee' : 'sans_adresse',
      released_phone: target.phone,
    };
  } catch (e) {
    // A failed ROLLBACK is reported, never in place of the original error (the connection is closed by the caller anyway).
    await db.query('ROLLBACK').catch((r: Error) => process.stderr.write(`accounts:release-phone : ROLLBACK en echec (${r.name}), erreur d'origine ci-dessous\n`));
    throw e;
  }
}

/** Outcome of the e-mail after the COMMIT, for the operator: sent (or journaled as failed by MessagingService), or why nothing left. */
export type NoticeOutcome = 'envoye' | 'echoue' | 'ignore' | 'sans_adresse' | 'adresse_non_prouvee' | 'canal_non_branche';

/** Outcome of the reset of the code counters after the COMMIT. */
export type CountersOutcome = 'remis_a_zero' | 'memoire_locale' | 'echec';

/**
 * After the COMMIT, ALWAYS (with or without e-mail): the code counters of the freed number are deleted (OTP_PHONE_COUNTER_PREFIXES). Without Redis
 * the counters live in the memory of the API process, out of reach of this command: `memoire_locale`. Never throws: the release is done.
 */
export async function resetOtpCounters(kv: { backend: 'redis' | 'memory'; del(key: string): Promise<void> }, phone: string, logger: Pick<Logger, 'error'> = new Logger('ReleasePhone')): Promise<CountersOutcome> {
  if (kv.backend !== 'redis') return 'memoire_locale';
  try {
    for (const key of otpCounterKeys(phone)) await kv.del(key);
    return 'remis_a_zero';
  } catch (e) {
    // Never the number (it is in the keys): the error name only.
    logger.error(`compteurs de code non remis a zero : ${(e as Error).name}`);
    return 'echec';
  }
}

/**
 * After the COMMIT: e-mail `auth_phone_released` (x-emails) to the address of the released account, through MessagingService (journal
 * outbound_messages, address never stored). The journal never gets the released number: recipient_phone is `-`. In production without the e-mail
 * connector (no real e-mail before the written approval of the product owner, D-11 point 14), nothing leaves. Never throws: the release is done.
 */
export async function notifyPhoneReleased(
  messaging: Pick<MessagingService, 'send'>,
  notice: PhoneReleasedNotice | null,
  logger: Pick<Logger, 'error'> = new Logger('ReleasePhone'),
  cfg: { production: boolean; emailProvider: string } = config(),
): Promise<NoticeOutcome> {
  if (!notice) return 'sans_adresse';
  if (cfg.production && cfg.emailProvider !== 'connector') return 'canal_non_branche';
  const mail = AUTH_EMAILS[PHONE_RELEASED_EMAIL][notice.lang];
  try {
    const sent = await messaging.send({
      channel: 'email',
      phone: NO_RECIPIENT_PHONE,
      email: notice.email,
      subject: mail.subject,
      text: renderTemplate(mail.text, { ticket: notice.ticket }),
      template_code: PHONE_RELEASED_EMAIL,
      lang: notice.lang,
      user_id: notice.user_id,
    });
    // envoye, or accepted / queued by the provider (outcome followed by the delivery reports): transmitted.
    return sent.status === 'echoue' ? 'echoue' : sent.status === 'ignore' ? 'ignore' : 'envoye';
  } catch (e) {
    logger.error(`e-mail ${PHONE_RELEASED_EMAIL} a ${maskEmail(notice.email)} en echec (compte ${notice.user_id}) : ${(e as Error).name}`);
    return 'echoue';
  }
}

/** Command-line options: --phone <E.164> [--execute --operator <name> --ticket <reference>]. Unknown or repeated options are refused. */
export function parseReleasePhoneArgs(argv: string[]): ReleasePhoneInput {
  const out: Partial<ReleasePhoneInput> = { execute: false };
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (seen.has(a)) throw new ReleasePhoneError('usage', `option ${a} repetee`);
    seen.add(a);
    if (a === '--execute') out.execute = true;
    else if (a === '--phone' || a === '--operator' || a === '--ticket') {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new ReleasePhoneError('usage', `valeur manquante apres ${a}`);
      if (a === '--phone') out.phone = v;
      else if (a === '--operator') out.operator = v;
      else out.ticket = v;
    } else throw new ReleasePhoneError('usage', `option inconnue : ${a.startsWith('--') ? a : '(valeur sans option)'}`);
  }
  if (out.phone === undefined) throw new ReleasePhoneError('usage', '--phone requis');
  if (out.execute && !out.operator) throw new ReleasePhoneError('usage', '--operator requis avec --execute');
  if (out.execute && !out.ticket) throw new ReleasePhoneError('usage', '--ticket requis avec --execute');
  return { phone: out.phone, execute: out.execute as boolean, ...(out.operator !== undefined ? { operator: out.operator } : {}), ...(out.ticket !== undefined ? { ticket: out.ticket } : {}) };
}

const NOTICE_TEXT: Record<NoticeOutcome, string> = {
  envoye: 'e-mail « numero retire » transmis pour le compte (journal outbound_messages, modele auth_phone_released)',
  echoue: 'e-mail « numero retire » en echec (voir outbound_messages, modele auth_phone_released) : prevenir le compte par le ticket',
  ignore: 'e-mail « numero retire » non envoye (ignore par la messagerie)',
  sans_adresse: 'aucun e-mail : le compte n a pas d adresse valide',
  adresse_non_prouvee: 'aucun e-mail : l adresse du compte n a jamais ete prouvee (prevenir le compte par le ticket si besoin)',
  canal_non_branche: 'aucun e-mail : connecteur e-mail non branche en production (aucun envoi reel avant le feu vert du PO)',
};

const COUNTERS_TEXT: Record<CountersOutcome, string> = {
  remis_a_zero: 'compteurs de code remis a zero',
  memoire_locale:
    'compteurs de code NON remis a zero : pas de Redis (REDIS_URL absente), ils sont dans la memoire de l API ; a faire : redemarrer l API ou attendre 24 h',
  echec:
    'compteurs de code NON remis a zero (Redis injoignable) ; a faire : supprimer les cles otp:req:, otp:reqday:, otp:verday:, otp:fail:, otp:lvl:, otp:lock: suivies du numero (redis-cli DEL), ou attendre 24 h',
};

/** The text the operator reads: never the number in clear, never the address in clear. */
export function describeReleasePhone(o: ReleasePhoneOutcome, notice?: NoticeOutcome, counters?: CountersOutcome): string {
  const who = `compte ${o.user_id} (${o.phone_masked}${o.email_masked ? `, ${o.email_masked}` : ', sans adresse'}), origine ${o.origin}, numero ${o.phone_verified ? 'prouve' : 'non prouve'}, adresse ${o.email_verified ? 'prouvee' : 'non prouvee'}, statut ${o.account_status}${o.deleted ? ' (suppression demandee)' : ''}, cree le ${o.created_at.toISOString()}`;
  if (o.status === 'dry_run')
    return `accounts:release-phone : SIMULATION, rien ecrit. ${who}. Le numero serait remplace par ${RELEASED_PHONE_PREFIX}${o.user_id}${o.otp_codes ? ` et ${o.otp_codes} code(s) de connexion supprime(s)` : ''} ; aucune session ni donnee du compte touchee. Relancer avec --execute --operator <vous> --ticket <reference> apres la preuve de possession du numero (DEPLOIEMENT.md).`;
  return `accounts:release-phone : numero LIBERE. ${who}. Numero remplace par ${o.released_as}, ${o.otp_codes} code(s) de connexion supprime(s), ligne d'audit ecrite (sans le numero). ${counters ? `${COUNTERS_TEXT[counters]}. ` : ''}${notice ? `${NOTICE_TEXT[notice]}. ` : ''}Le titulaire peut maintenant s'inscrire ou se connecter par code.`;
}
