/**
 * D-13, ADR-020 « P » : politique des mots de passe (appliquee a l'inscription, a la reinitialisation et au changement, jamais a la
 * connexion). Fonctions pures, sans acces a la base ni a l'horloge.
 *
 * Longueur 8 a 128 points de code apres NFKC (512 octets UTF-8 au plus), aucune regle de composition, aucune expiration, rien n'est tronque ni
 * nettoye. Refus : liste des mots de passe courants (comparaison NFKC puis minuscules, egalite stricte), numero (avec ou sans « + »), adresse
 * e-mail ou sa partie locale (4 caracteres ou plus). Aucun pays ni aucune langue en dur.
 */
import { AppError } from '../common/errors';
import { COMMON_PASSWORDS } from './common-passwords';
import { normalisePassword } from './password-hash';

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
export const PASSWORD_MAX_BYTES = 512;
export const LOCAL_PART_MIN = 4;

export type PasswordRefusal = 'too_short' | 'too_long' | 'too_common' | 'contains_identifier';

export interface PasswordContext {
  /** Numero E.164 du compte (ou de l'inscription). */
  phone?: string | null;
  /** Adresse e-mail du compte (ou de l'inscription). */
  email?: string | null;
}

const COMMON = new Set(COMMON_PASSWORDS.map((p) => normalisePassword(p).toLowerCase()));

const codePoints = (s: string): number => [...s].length;

/** Premiere raison de refus (celle que rend le serveur dans `details.reason`), ou null si le mot de passe est admis. */
export function passwordRefusal(password: string, ctx: PasswordContext = {}): PasswordRefusal | null {
  const pw = normalisePassword(password);
  const n = codePoints(pw);
  if (n < PASSWORD_MIN) return 'too_short';
  if (n > PASSWORD_MAX || Buffer.byteLength(pw, 'utf8') > PASSWORD_MAX_BYTES) return 'too_long';
  const lower = pw.toLowerCase();
  if (COMMON.has(lower)) return 'too_common';
  const ids: string[] = [];
  if (ctx.phone) ids.push(ctx.phone.toLowerCase(), ctx.phone.replace(/^\+/, ''));
  if (ctx.email) {
    const email = normalisePassword(ctx.email).trim().toLowerCase();
    ids.push(email);
    const local = email.split('@')[0];
    if (codePoints(local) >= LOCAL_PART_MIN) ids.push(local);
  }
  return ids.includes(lower) ? 'contains_identifier' : null;
}

export const PASSWORD_REFUSAL_MESSAGES: Readonly<Record<PasswordRefusal, string>> = {
  too_short: `Au moins ${PASSWORD_MIN} caractères.`,
  too_long: `${PASSWORD_MAX} caractères au plus.`,
  too_common: 'Ce mot de passe est trop courant. Choisissez-en un autre.',
  contains_identifier: 'Ne reprenez pas votre numéro ou votre adresse e-mail.',
};

/** 422 VALIDATION_ERROR `fields.<field>`, `details.rule = AUTH-PASSWORD-POLICY`, `details.reason` ; rien si le mot de passe est admis. */
export function assertPasswordPolicy(field: string, password: string, ctx: PasswordContext = {}): void {
  const reason = passwordRefusal(password, ctx);
  if (!reason) return;
  const message = PASSWORD_REFUSAL_MESSAGES[reason];
  throw new AppError('VALIDATION_ERROR', message, { fields: { [field]: message }, details: { rule: 'AUTH-PASSWORD-POLICY', reason } });
}
