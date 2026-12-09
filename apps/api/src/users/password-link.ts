/**
 * Operations command `accounts:password-link` (D-13, ADR-020 « O »): gives a platform account (the two administrators) a single-use link to
 * choose its password, without any e-mail or SMS (Postmark only reaches @recallfarm.com until approved; the SMS sender is blocked).
 *
 * Dry run by default: account found, masks, roles, whether a password is already set; nothing written, no token created. `execute`
 * (with `--operator`, recorded in the audit line) does ONE transaction: `users ... FOR UPDATE`, the open reset links revoked, a link
 * `delivery = operator` created (hashed SHA-256; 5 to 60 min, default 30), one `audit_log` line (operator, duration, token id; never the
 * token). The link is returned ONCE to the caller, which prints it on the standard output of the operator's terminal and nowhere else.
 * The operator never sees the password (the administrator chooses it on the page of the link, POST /v1/auth/password/reset).
 * A link of this command does NOT prove the e-mail address (`proves_email: false`). Reserved to accounts with a platform role (Q-MDP-03).
 */
import { E164, isEmailAddress, maskEmail, maskPhone, normalisePhone } from '../common/text';
import { LINK_PAGES, LINK_TTL_S, newLinkToken } from './link-tokens';
import { OPERATOR, SqlClient } from './set-email';

export type PasswordLinkRefusal = 'usage' | 'invalid_phone' | 'invalid_email' | 'no_account' | 'account_inactive' | 'not_platform_account';

export class PasswordLinkError extends Error {
  constructor(
    readonly code: PasswordLinkRefusal,
    message: string,
  ) {
    super(message);
  }
}

export interface PasswordLinkInput {
  /** Exactly one of `phone` and `email`. */
  phone?: string;
  email?: string;
  /** Minutes of validity: 5 to 60 (default 30). */
  ttlMin: number;
  execute: boolean;
  /**
   * `--attest-phone` (with --execute): the operator attests the number of this platform account, identified by the product owner, and
   * `users.phone_verified_at` is set to now() if still null, in the same transaction. Without it a password does not open a session for
   * an account whose number was never proven by a code (otp_verified = false), see POST /auth/login.
   */
  attestPhone?: boolean;
  /** Who runs the command (name or initials, no address): required with execute, recorded in the audit line. */
  operator?: string;
}

export interface PasswordLinkOutcome {
  /** dry_run: nothing written; issued: link created (returned once). */
  status: 'dry_run' | 'issued';
  user_id: string;
  phone_masked: string;
  email_masked: string | null;
  roles: string[];
  has_password: boolean;
  /** users.phone_verified_at is set: POST /auth/login opens a session once the password is chosen. */
  phone_verified: boolean;
  /** Issued only: this run set phone_verified_at (--attest-phone). */
  phone_attested?: boolean;
  ttl_min: number;
  /** Open reset links that `execute` would revoke (dry run) or revoked (issued). */
  open_links: number;
  /** Issued only: the link (page of the public app + `#t=<token>`), shown once; never stored, never logged. */
  link?: string;
  expires_at?: Date;
  token_id?: string;
}

const TTL_MIN = LINK_TTL_S.password_reset_operator_min / 60;
const TTL_MAX = LINK_TTL_S.password_reset_operator_max / 60;
const TTL_DEFAULT = LINK_TTL_S.password_reset_operator_default / 60;

/** `https://host[/path]` (or `http://` outside production), without a trailing slash; a refusal (usage) otherwise. */
export function linkBaseOf(raw: string | undefined, production: boolean): string {
  const base = (raw ?? '').trim().replace(/\/+$/, '');
  if (!base) throw new PasswordLinkError('usage', 'PUBLIC_APP_URL requis (adresse publique de la page du lien)');
  if (!/^https?:\/\/[^\s/]+\S*$/.test(base) || (production && !base.startsWith('https://')))
    throw new PasswordLinkError('usage', `PUBLIC_APP_URL invalide (${production ? 'https obligatoire en production' : 'http ou https attendu'})`);
  return base;
}

/** Normalised target (phone E.164 or lower-case address) and checked options, or a refusal. */
export function parsePasswordLinkInput(input: PasswordLinkInput): { kind: 'phone' | 'email'; value: string; operator: string | null } {
  if (input.execute && !(typeof input.operator === 'string' && OPERATOR.test(input.operator.trim())))
    throw new PasswordLinkError('usage', '--operator requis avec --execute (nom ou initiales, 2 a 64 caracteres, sans adresse)');
  if (!Number.isInteger(input.ttlMin) || input.ttlMin < TTL_MIN || input.ttlMin > TTL_MAX) throw new PasswordLinkError('usage', `--ttl-min : entier de ${TTL_MIN} a ${TTL_MAX}`);
  if ((input.phone === undefined) === (input.email === undefined)) throw new PasswordLinkError('usage', 'un seul identifiant : --phone ou --email');
  if (input.attestPhone && !input.execute) throw new PasswordLinkError('usage', '--attest-phone exige --execute --operator <nom>');
  const operator = input.operator ? input.operator.trim() : null;
  if (input.phone !== undefined) {
    const phone = normalisePhone(input.phone);
    if (!E164.test(phone)) throw new PasswordLinkError('invalid_phone', 'numero invalide : format E.164 attendu (ex. +2376XXXXXXXX)');
    return { kind: 'phone', value: phone, operator };
  }
  const email = (input.email as string).trim().toLowerCase();
  if (!isEmailAddress(email)) throw new PasswordLinkError('invalid_email', 'adresse e-mail invalide (adresse simple attendue, ex. prenom@domaine.tld)');
  return { kind: 'email', value: email, operator };
}

interface UserRow {
  id: string;
  phone: string;
  email: string | null;
  account_status: string;
  platform_roles: string[];
  has_password: boolean;
  phone_verified: boolean;
}

export async function issuePasswordLink(db: SqlClient, input: PasswordLinkInput, baseUrl: string): Promise<PasswordLinkOutcome> {
  const target = parsePasswordLinkInput(input);
  await db.query('BEGIN');
  try {
    const found = await db.query<UserRow>(
      `SELECT id, phone, email, account_status, platform_roles, (password_hash IS NOT NULL) AS has_password, (phone_verified_at IS NOT NULL) AS phone_verified FROM users
        WHERE ${target.kind === 'phone' ? 'phone = $1' : 'lower(email) = $1'} AND deleted_at IS NULL FOR UPDATE`,
      [target.value],
    );
    const label = target.kind === 'phone' ? maskPhone(target.value) : maskEmail(target.value);
    if (found.rows.length > 1) throw new PasswordLinkError('no_account', `plusieurs comptes pour ${label} : donnez le numero (--phone)`);
    const user = found.rows[0];
    if (!user) throw new PasswordLinkError('no_account', `aucun compte actif pour ${label}`);
    if (['cloture', 'suspendu'].includes(user.account_status)) throw new PasswordLinkError('account_inactive', `compte ${user.account_status} : aucun lien`);
    if (!user.platform_roles?.length) throw new PasswordLinkError('not_platform_account', 'reservee aux comptes ayant un role de plateforme (Q-MDP-03)');
    // MINEUR-5 (revue BE-16) : a pseudonym (`libere:<id>`, `supprime:<id>`) is no number; attesting it would mark as proven a number nobody holds.
    if (input.attestPhone && !E164.test(user.phone))
      throw new PasswordLinkError('invalid_phone', 'numero du compte hors format E.164 (libere ou supprime) : --attest-phone impossible ; rien ecrit');
    const open = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM auth_link_tokens WHERE user_id = $1 AND purpose = 'password_reset' AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now()`,
      [user.id],
    );
    const base = {
      user_id: user.id,
      phone_masked: maskPhone(user.phone),
      email_masked: user.email ? maskEmail(user.email) : null,
      roles: user.platform_roles,
      has_password: user.has_password,
      phone_verified: user.phone_verified,
      ttl_min: input.ttlMin,
      open_links: open.rows[0].n,
    };
    if (!input.execute) {
      await db.query('ROLLBACK');
      return { status: 'dry_run', ...base };
    }
    await db.query(`UPDATE auth_link_tokens SET revoked_at = now(), updated_at = now() WHERE user_id = $1 AND purpose = 'password_reset' AND consumed_at IS NULL AND revoked_at IS NULL`, [user.id]);
    // The number is attested in the same transaction as the link: an account never proven by a code could otherwise not sign in (403 AUTH-EMAIL-UNVERIFIED).
    const attested = !!input.attestPhone && !user.phone_verified;
    if (attested) await db.query(`UPDATE users SET phone_verified_at = now(), updated_at = now() WHERE id = $1 AND phone_verified_at IS NULL`, [user.id]);
    const { token, hash } = newLinkToken();
    const made = await db.query<{ id: string; expires_at: Date }>(
      `INSERT INTO auth_link_tokens (purpose, user_id, token_hash, delivery, operator, expires_at)
       VALUES ('password_reset', $1, $2, 'operator', $3, now() + make_interval(mins => $4)) RETURNING id, expires_at`,
      [user.id, hash, target.operator, input.ttlMin],
    );
    const row = made.rows[0];
    // Never the token, the number or the address in the trail: the command, who ran it, how long, and which token row.
    await db.query(
      `INSERT INTO audit_log (entity, entity_id, action, actor_id, actor_role, on_behalf_of_farm_id, diff) VALUES ('users', $1, 'update', NULL, 'exploitation', NULL, $2)`,
      [user.id, JSON.stringify({ field: 'password', action: 'reset_link_issued', source: 'accounts:password-link', operator: target.operator, ttl_min: input.ttlMin, token_id: row.id, ...(input.attestPhone ? { attested_phone: attested } : {}) })],
    );
    await db.query('COMMIT');
    return { status: 'issued', ...base, phone_verified: user.phone_verified || attested, phone_attested: attested, link: `${baseUrl}${LINK_PAGES.password_reset}#t=${token}`, expires_at: row.expires_at, token_id: row.id };
  } catch (e) {
    // A failed ROLLBACK is reported, never in place of the original error (the connection is closed by the caller anyway).
    await db.query('ROLLBACK').catch((r: Error) => process.stderr.write(`accounts:password-link : ROLLBACK en echec (${r.name}), erreur d'origine ci-dessous\n`));
    throw e;
  }
}

/** Command-line options: (--phone <E.164> | --email <address>) [--ttl-min <5-60>] [--execute --operator <name>]. Unknown or repeated options are refused. */
export function parsePasswordLinkArgs(argv: string[]): PasswordLinkInput {
  const out: Partial<PasswordLinkInput> & { ttlRaw?: string } = { execute: false };
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (seen.has(a)) throw new PasswordLinkError('usage', `option ${a} repetee`);
    seen.add(a);
    if (a === '--execute') out.execute = true;
    else if (a === '--attest-phone') out.attestPhone = true;
    else if (a === '--phone' || a === '--email' || a === '--operator' || a === '--ttl-min') {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new PasswordLinkError('usage', `valeur manquante apres ${a}`);
      if (a === '--phone') out.phone = v;
      else if (a === '--email') out.email = v;
      else if (a === '--operator') out.operator = v;
      else out.ttlRaw = v;
    } else throw new PasswordLinkError('usage', `option inconnue : ${a.startsWith('--') ? a : '(valeur sans option)'}`);
  }
  if ((out.phone === undefined) === (out.email === undefined)) throw new PasswordLinkError('usage', 'un seul identifiant : --phone ou --email');
  if (out.execute && !out.operator) throw new PasswordLinkError('usage', '--operator requis avec --execute');
  if (out.attestPhone && !out.execute) throw new PasswordLinkError('usage', '--attest-phone exige --execute --operator <nom>');
  if (out.ttlRaw !== undefined && !/^\d{1,3}$/.test(out.ttlRaw)) throw new PasswordLinkError('usage', `--ttl-min : entier de ${TTL_MIN} a ${TTL_MAX}`);
  const { ttlRaw, ...rest } = out;
  return { ...rest, ttlMin: ttlRaw === undefined ? TTL_DEFAULT : Number(ttlRaw), execute: out.execute as boolean };
}

/** The text the operator reads. The link appears ONLY in an issued outcome, once, with its expiry. */
export function describePasswordLink(o: PasswordLinkOutcome): string {
  const login = o.phone_verified
    ? 'numero deja prouve : la connexion par mot de passe sera possible des que le mot de passe est choisi'
    : o.status === 'dry_run'
      ? 'ATTENTION : numero jamais prouve (phone_verified_at nul) : apres le mot de passe, la connexion repondra 403 AUTH-EMAIL-UNVERIFIED ; ajouter --attest-phone (a faire seulement pour un compte identifie par le PO)'
      : 'ATTENTION : numero non prouve : la connexion repondra 403 tant que --attest-phone n a pas ete passe';
  const who = `compte ${o.user_id} (${o.phone_masked}${o.email_masked ? `, ${o.email_masked}` : ', sans adresse'}), roles ${o.roles.join(',')}, mot de passe ${o.has_password ? 'deja pose' : 'pas encore pose'}${o.phone_attested ? ', numero ATTESTE par exploitant (phone_verified_at pose)' : ''}`;
  if (o.status === 'dry_run')
    return `accounts:password-link : SIMULATION, rien ecrit, aucun jeton cree. ${who}. ${login}. Un lien de ${o.ttl_min} min serait cree${o.open_links ? ` et ${o.open_links} lien(s) ouvert(s) revoque(s)` : ''}. Relancer avec --execute --operator <vous> pour le creer.`;
  return [
    `accounts:password-link : ${who}. ${o.phone_verified ? '' : `${login}. `}Lien a usage unique valable ${o.ttl_min} min (jusqu'a ${(o.expires_at as Date).toISOString()}), ligne d'audit ecrite${o.open_links ? `, ${o.open_links} lien(s) precedent(s) revoque(s)` : ''}.`,
    'Ce lien ne sera plus affiche : transmettez-le a l administrateur de vive voix ou par un canal prive, sans le copier dans un ticket ni une messagerie.',
    o.link as string,
  ].join('\n');
}
