/** Aide a la saisie (ADR-020, P) : le serveur decide. 8 a 128 caracteres, aucune regle de composition. */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

export type PasswordProblem = 'too_short' | 'too_long';

export function checkPasswordLength(pw: string): PasswordProblem | null {
  const n = [...pw.normalize('NFKC')].length;
  if (n < PASSWORD_MIN) return 'too_short';
  if (n > PASSWORD_MAX) return 'too_long';
  return null;
}
