/**
 * Operations command `accounts:set-email` (decision PO 2026-12-06: login codes by e-mail while the SMS sender is blocked): gives
 * the account of a phone number an e-mail address, so that POST /auth/otp/request {channel: "email"} can reach it.
 * Dry run by default: the address is shown IN CLEAR to the operator, to check its spelling before writing (revue C-3). `execute`
 * (with `--operator`, recorded in the audit line) writes users.email (lower case), clears users.email_verified_at (C25) and one audit_log line in the same transaction;
 * its output and the trail show only the mask (s***@g***.com). Uniqueness is checked without regard to case, on every row
 * (soft-deleted accounts included, as the UNIQUE constraint of users.email).
 */
import { E164, isEmailAddress, maskEmail, maskPhone, normalisePhone } from '../common/text';

/** The part of a pg client the command needs (pg.Client, pg.PoolClient). */
export interface SqlClient {
  query<R = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: R[]; rowCount: number | null }>;
}

export interface SetEmailInput {
  phone: string;
  email: string;
  execute: boolean;
  /** Who runs the command (name or initials, no address): required with execute, recorded in the audit line. */
  operator?: string;
}

/** Operator label: letters (accents included), digits, space, dot, dash, underscore; 2 to 64 characters; never an address. */
export const OPERATOR = /^[\p{L}\p{N} ._-]{2,64}$/u;

export type SetEmailRefusal = 'usage' | 'invalid_phone' | 'invalid_email' | 'no_account' | 'email_taken';

export class SetEmailError extends Error {
  constructor(
    readonly code: SetEmailRefusal,
    message: string,
  ) {
    super(message);
  }
}

export interface SetEmailOutcome {
  /** dry_run: nothing written; updated: written with its audit line; unchanged: the account already had this address. */
  status: 'dry_run' | 'updated' | 'unchanged';
  user_id: string;
  phone_masked: string;
  email_masked: string;
  /** Mask of the address replaced, null when the account had none. */
  previous_masked: string | null;
  /** Dry run only: the normalised address in clear, for the operator to check its spelling. Never set once written. */
  email_to_check?: string;
}

/** Normalised phone (E.164) and address (trimmed, lower case) or a refusal. */
export function parseSetEmailInput(input: SetEmailInput): { phone: string; email: string } {
  if (input.execute && !(typeof input.operator === 'string' && OPERATOR.test(input.operator.trim())))
    throw new SetEmailError('usage', '--operator requis avec --execute (nom ou initiales, 2 a 64 caracteres, sans adresse)');
  const phone = normalisePhone(input.phone ?? '');
  if (!E164.test(phone)) throw new SetEmailError('invalid_phone', 'numero invalide : format E.164 attendu (ex. +2376XXXXXXXX)');
  const email = (input.email ?? '').trim().toLowerCase();
  if (!isEmailAddress(email)) throw new SetEmailError('invalid_email', 'adresse e-mail invalide (adresse simple attendue, ex. prenom@domaine.tld)');
  return { phone, email };
}

const UNIQUE_VIOLATION = '23505';

export async function setAccountEmail(db: SqlClient, input: SetEmailInput): Promise<SetEmailOutcome> {
  const { phone, email } = parseSetEmailInput(input);
  await db.query('BEGIN');
  try {
    const found = await db.query<{ id: string; email: string | null }>(`SELECT id, email FROM users WHERE phone = $1 AND deleted_at IS NULL FOR UPDATE`, [phone]);
    const user = found.rows[0];
    if (!user) throw new SetEmailError('no_account', `aucun compte actif pour ${maskPhone(phone)}`);
    const base = { user_id: user.id, phone_masked: maskPhone(phone), email_masked: maskEmail(email), previous_masked: user.email ? maskEmail(user.email) : null };
    const taken = await db.query<{ id: string }>(`SELECT id FROM users WHERE lower(email) = $1 AND id <> $2 LIMIT 1`, [email, user.id]);
    if (taken.rows.length) throw new SetEmailError('email_taken', `adresse ${maskEmail(email)} deja utilisee par un autre compte`);
    if (user.email && user.email.toLowerCase() === email) {
      await db.query('ROLLBACK');
      return { status: 'unchanged', ...base };
    }
    if (!input.execute) {
      await db.query('ROLLBACK');
      return { status: 'dry_run', ...base, email_to_check: email };
    }
    // C25 (ADR-022) : the proof belonged to the previous address. The new one is not proven until its owner clicks a link (reset by e-mail, or a
    // future confirmation) : email_verified_at goes back to NULL in the same statement.
    await db.query(`UPDATE users SET email = $1, email_verified_at = NULL, updated_at = now() WHERE id = $2`, [email, user.id]);
    // A reset link e-mailed to the previous address must not work for the new owner of the account (ADR-020 J): open e-mailed links are revoked.
    // A link of the operations command (delivery = operator) is not tied to an address and stays.
    await db.query(`UPDATE auth_link_tokens SET revoked_at = now(), updated_at = now() WHERE user_id = $1 AND purpose = 'password_reset' AND delivery = 'email' AND consumed_at IS NULL AND revoked_at IS NULL`, [user.id]);
    // Never the address nor the number in the trail (AuditEntry rule): which field, whether one was replaced, and the command.
    await db.query(
      `INSERT INTO audit_log (entity, entity_id, action, actor_id, actor_role, on_behalf_of_farm_id, diff) VALUES ('users', $1, 'update', NULL, 'exploitation', NULL, $2)`,
      [user.id, JSON.stringify({ field: 'email', replaced: !!user.email, proof_cleared: true, source: 'accounts:set-email', operator: (input.operator as string).trim() })],
    );
    await db.query('COMMIT');
    return { status: 'updated', ...base };
  } catch (e) {
    // A failed ROLLBACK is reported, never in place of the original error (the connection is closed by the caller anyway).
    await db.query('ROLLBACK').catch((r: Error) => process.stderr.write(`accounts:set-email : ROLLBACK en echec (${r.name}), erreur d'origine ci-dessous\n`));
    // Two operators at once: the UNIQUE constraint answers for the second one.
    if ((e as { code?: string }).code === UNIQUE_VIOLATION) throw new SetEmailError('email_taken', `adresse ${maskEmail(email)} deja utilisee par un autre compte`);
    throw e;
  }
}

/** Command-line options: --phone <E.164> --email <address> [--execute --operator <name>]. Unknown or repeated options are refused. */
export function parseSetEmailArgs(argv: string[]): SetEmailInput {
  const out: Partial<SetEmailInput> = { execute: false };
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (seen.has(a)) throw new SetEmailError('usage', `option ${a} repetee`);
    seen.add(a);
    if (a === '--execute') out.execute = true;
    else if (a === '--phone' || a === '--email' || a === '--operator') {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new SetEmailError('usage', `valeur manquante apres ${a}`);
      if (a === '--phone') out.phone = v;
      else if (a === '--email') out.email = v;
      else out.operator = v;
    } else throw new SetEmailError('usage', `option inconnue : ${a.startsWith('--') ? a : '(valeur sans option)'}`);
  }
  if (!out.phone) throw new SetEmailError('usage', '--phone requis');
  if (!out.email) throw new SetEmailError('usage', '--email requis');
  if (out.execute && !out.operator) throw new SetEmailError('usage', '--operator requis avec --execute');
  return out as SetEmailInput;
}

/** One line for the operator: masks only, except the dry run which shows the address to check. */
export function describeOutcome(o: SetEmailOutcome): string {
  const prev = o.previous_masked ? ` (remplace ${o.previous_masked})` : '';
  if (o.status === 'unchanged') return `accounts:set-email : compte ${o.user_id} (${o.phone_masked}) a deja l'adresse ${o.email_masked}, rien a faire`;
  if (o.status === 'dry_run')
    return `accounts:set-email : SIMULATION, rien ecrit. Compte ${o.user_id} (${o.phone_masked}) recevrait l'adresse ${o.email_to_check ?? o.email_masked}${prev} : verifiez l'orthographe. Relancer avec --execute --operator <vous> pour ecrire.`;
  return `accounts:set-email : compte ${o.user_id} (${o.phone_masked}) -> ${o.email_masked}${prev}, ligne d'audit ecrite`;
}
