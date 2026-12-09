/**
 * Compte du site (ADR-022, amendement SEC-05, auth-mot-de-passe 0.4.0 x-account-origin.site_account ; Q-MDP-01bis tranchee par le PO le 2026-12-08) :
 * compte cree par POST /v1/auth/email/verify (`users.account_origin = 'site'`, marqueur stable et immuable, migration 032) dont le numero n'est PAS
 * prouve. Ce numero a ete saisi a l'inscription du site, peut-etre par un tiers : un code SMS ne le connecte pas, et aucun SMS ni WhatsApp ne lui part
 * (hors code de connexion). Un compte invite ou importe (`hors_site`) n'est jamais un compte du site, meme s'il prouve plus tard une adresse (reset) :
 * il recoit ses rappels. L'etat de l'adresse (`email_verified_at`) n'entre pas dans le predicat. Une seule definition, en TS et en SQL.
 */
export function isSiteAccount(u: { account_origin?: string | null; phone_verified_at?: Date | null } | null | undefined): boolean {
  return !!u && u.account_origin === 'site' && !u.phone_verified_at;
}

/** Le meme predicat en SQL, sur une ligne `users` (alias libre) : a garder identique a `isSiteAccount`. */
export const SITE_ACCOUNT_SQL = (alias = 'users'): string => `(${alias}.account_origin = 'site' AND ${alias}.phone_verified_at IS NULL)`;
