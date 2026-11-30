/**
 * Environnement d'execution : les fonctions de DEVELOPPEMENT (echo OTP, /v1/dev/*, secrets de dev) ne s'activent que pour une
 * liste blanche explicite. Toute autre valeur de NODE_ENV (`prod`, `staging`, `Production`, une faute de frappe...) est traitee
 * comme la production : fail-closed, NODE_ENV absent compris. Le developpement local le declare : scripts npm (scripts/dev-env.cjs) ou
 * `NODE_ENV=development` dans l'environnement ; le conteneur et docker-compose posent NODE_ENV=production.
 */
export const DEV_ENVIRONMENTS: readonly string[] = ['development', 'test'];

export function isProductionEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  // NODE_ENV absent = PRODUCTION (securite par defaut) : le developpement local le declare (scripts npm : scripts/dev-env.cjs).
  if (env.NODE_ENV === undefined) return true;
  return !DEV_ENVIRONMENTS.includes(env.NODE_ENV.trim().toLowerCase());
}
