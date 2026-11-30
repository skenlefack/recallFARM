/**
 * Redirection apres connexion (`?next=`) : chemin interne de l'application seulement (securite, M7).
 * Refuse tout ce qui peut mener hors du site : `//hote`, `/\hote`, `https://x`, `javascript:`, caracteres de controle.
 */
export const NEXT_ALLOWED_PREFIXES = ['/admin'] as const;
export const NEXT_HOME = '/admin';

// caracteres de controle (U+0000 a U+001F, U+007F) et espaces
const hasForbidden = (v: string) => /\s/.test(v) || [...v].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f);

export function safeNext(raw: string | null | undefined): string {
  if (!raw) return NEXT_HOME;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return NEXT_HOME;
  }
  // le chemin est controle brut et decode ; la requete (`?q=a%20b`) peut contenir des caracteres encodes
  for (const v of [raw, decoded.split(/[?#]/)[0]]) {
    if (!v.startsWith('/') || v.startsWith('//')) return NEXT_HOME;
    if (v.includes('\\') || hasForbidden(v)) return NEXT_HOME;
  }
  const path = raw.split(/[?#]/)[0];
  const ok = NEXT_ALLOWED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
  return ok ? raw : NEXT_HOME;
}
