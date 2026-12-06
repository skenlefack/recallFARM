/**
 * Jeton d'un lien e-mail, porte par le FRAGMENT d'URL (`#t=...`) : il n'est jamais envoye au serveur web ni dans un Referer.
 * Lu une fois, il est efface de la barre d'adresse (history.replaceState) et garde seulement en memoire du module.
 */
export const LINK_TOKEN = /^[A-Za-z0-9_-]{43}$/;

let kept: string | null = null;

/** Lit `#t=` (jamais la query), efface le fragment, rend le jeton s'il a la forme attendue. Idempotent (StrictMode). */
export function takeFragmentToken(): string | null {
  const raw = window.location.hash;
  if (raw) {
    const t = new URLSearchParams(raw.replace(/^#/, '')).get('t');
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    kept = t && LINK_TOKEN.test(t) ? t : null;
  }
  return kept;
}

export function forgetFragmentToken(): void {
  kept = null;
}

export const RESET_PATH = '/compte/nouveau-mot-de-passe';

/**
 * A appeler dans main.tsx AVANT createRoot : sur la page de reinitialisation, capte et efface le fragment pour que le routeur
 * (et tout code charge ensuite) ne voie jamais `#t=`. Le jeton reste en memoire du module (lecture unique par la page).
 */
export function captureLinkTokenAtBoot(): void {
  if (window.location.pathname === RESET_PATH) takeFragmentToken();
}
