// Oracle de la politique de mot de passe d'ADR-020 « P » (ecrit par l'architecte a partir de la regle ; il documente l'attendu,
// il ne prouve pas le produit : BE-MDP-02 rejoue les memes cas contre le vrai code). Aucune dependance.

/** Normalisation unique avant toute regle et avant le hachage (ADR-020 H et P). */
export const normalise = (pw) => pw.normalize('NFKC');

/** Nombre de caracteres compte en points de code (comme maxLength de JSON Schema). */
export const codePoints = (s) => [...s].length;

/**
 * Raisons de refus, dans l'ordre d'ADR-020 (premiere raison seulement : c'est celle que le serveur rend dans details.reason).
 * @param {string} password mot de passe tel que saisi
 * @param {{ min: number, max: number, maxBytes: number, denylist: Set<string>, phone?: string|null, email?: string|null }} ctx
 * @returns {null | 'too_short' | 'too_long' | 'too_common' | 'contains_identifier'}
 */
export function refusal(password, ctx) {
  const pw = normalise(password);
  const n = codePoints(pw);
  if (n < ctx.min) return 'too_short';
  if (n > ctx.max || Buffer.byteLength(pw, 'utf8') > ctx.maxBytes) return 'too_long';
  const lower = pw.toLowerCase();
  if (ctx.denylist.has(lower)) return 'too_common';
  const ids = [];
  if (ctx.phone) ids.push(ctx.phone.toLowerCase(), ctx.phone.replace(/^\+/, ''));
  if (ctx.email) {
    const email = ctx.email.trim().toLowerCase();
    ids.push(email);
    const local = email.split('@')[0];
    if (codePoints(local) >= 4) ids.push(local);
  }
  if (ids.some((id) => id && lower === id)) return 'contains_identifier';
  return null;
}
