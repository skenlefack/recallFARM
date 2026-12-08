/**
 * Lien de demonstration (`dev_link`) : affiche seulement hors production (build dev ou mock) ET si l'adresse est de la meme
 * origine que la page. Rend l'adresse relative a afficher, ou null.
 */
export function devLinkHref(link: string | undefined, env: { dev: boolean; mock: boolean } = { dev: import.meta.env.DEV, mock: import.meta.env.VITE_MOCK === '1' }, origin: string = window.location.origin): string | null {
  if (!link || !(env.dev || env.mock)) return null;
  try {
    const u = new URL(link, origin);
    return u.origin === origin ? u.pathname + u.search + u.hash : null;
  } catch {
    return null;
  }
}
