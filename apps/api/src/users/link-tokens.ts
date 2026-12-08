/**
 * D-13, ADR-020 « J » : jetons de lien a usage unique (reinitialisation du mot de passe ; confirmation d'adresse en phase 2).
 * 32 octets aleatoires en base64url (43 caracteres), STOCKES haches (SHA-256 hex, recherche par hache). Le jeton vit dans le FRAGMENT
 * d'URL (`#t=`), jamais envoye au serveur web ni dans un Referer, jamais journalise.
 */
import { createHash, randomBytes } from 'crypto';
import { config } from '../config';

export const LINK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** Durees (secondes) du contrat `x-link-tokens.ttl_s`. */
export const LINK_TTL_S = Object.freeze({
  email_verify: 86_400,
  password_reset_email: 3_600,
  password_reset_operator_default: 1_800,
  password_reset_operator_min: 300,
  password_reset_operator_max: 3_600,
});

export type LinkPurpose = 'email_verify' | 'password_reset';

export function newLinkToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashLinkToken(token) };
}

export const hashLinkToken = (token: string): string => createHash('sha256').update(token).digest('hex');

/** Pages publiques des liens (contrat `x-link-tokens.pages`). */
export const LINK_PAGES: Readonly<Record<LinkPurpose, string>> = {
  email_verify: '/compte/confirmer',
  password_reset: '/compte/nouveau-mot-de-passe',
};

/**
 * `PUBLIC_APP_URL` sans barre finale ; null en production si ce n'est pas une adresse https (un lien en clair donnerait le jeton au reseau) :
 * l'appelant n'envoie alors aucun lien.
 */
export function publicAppBase(): string | null {
  const base = config().publicAppUrl.trim().replace(/\/+$/, '');
  if (config().production && !/^https:\/\/[^\s/]+/.test(base)) return null;
  return /^https?:\/\/[^\s/]+/.test(base) ? base : null;
}

/** `{PUBLIC_APP_URL}/compte/nouveau-mot-de-passe#t=<jeton>` (ou null, voir publicAppBase). */
export function linkUrl(purpose: LinkPurpose, token: string): string | null {
  const base = publicAppBase();
  return base ? `${base}${LINK_PAGES[purpose]}#t=${token}` : null;
}
