/**
 * Identifiant de connexion : adresse e-mail OU numero au format international (E.164).
 * Aucun pays n'est suppose : un numero sans « + » ni « 00 » est refuse (le serveur ne le devine pas non plus).
 */
export type ParsedIdentifier = { kind: 'email' | 'phone'; value: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const E164 = /^\+[1-9]\d{7,14}$/;

export function parseIdentifier(raw: string): ParsedIdentifier | null {
  const s = raw.trim();
  if (!s) return null;
  if (s.includes('@')) {
    const v = s.replace(/\s/g, '').toLowerCase();
    return v.length <= 254 && EMAIL.test(v) ? { kind: 'email', value: v } : null;
  }
  const d = s.replace(/[\s.()-]/g, '');
  const intl = d.startsWith('00') ? '+' + d.slice(2) : d;
  return E164.test(intl) ? { kind: 'phone', value: intl } : null;
}
