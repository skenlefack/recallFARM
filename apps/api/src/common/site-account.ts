/**
 * Compte du site (Q-BEMDP07-04, Q-MDP-01bis tranchee par le PO le 2026-12-08) : adresse prouvee par un lien, numero JAMAIS prouve. Son numero a
 * ete saisi a l'inscription du site, peut-etre par un tiers : un code SMS ne le connecte pas, et aucun SMS ni WhatsApp ne lui part (hors code de
 * connexion). Un compte invite ou importe par une cooperative (ni numero ni adresse prouves) N'EST PAS un compte du site : il recoit ses rappels.
 *
 * Limite connue (m-1, requests.md) : le predicat derive de l'etat de preuve, pas d'un marqueur d'origine. Un compte importe qui prouve plus tard une
 * adresse (BE-MDP-08, POST /v1/me/email) sans avoir jamais verifie son numero deviendrait « du site » : un marqueur d'origine stable est demande.
 */
export function isSiteAccount(u: { phone_verified_at?: Date | null; email_verified_at?: Date | null } | null | undefined): boolean {
  return !!u && !u.phone_verified_at && !!u.email_verified_at;
}

/** Le meme predicat en SQL, sur une ligne `users` (alias libre) : a garder identique a `isSiteAccount`. */
export const SITE_ACCOUNT_SQL = (alias = 'users'): string => `(${alias}.phone_verified_at IS NULL AND ${alias}.email_verified_at IS NOT NULL)`;
