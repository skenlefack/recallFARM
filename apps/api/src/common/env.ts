/**
 * Environnement d'execution : les fonctions de DEVELOPPEMENT (echo OTP, /v1/dev/*, secrets de dev) ne s'activent que pour une
 * liste blanche explicite. Toute autre valeur de NODE_ENV (`prod`, `staging`, `Production`, une faute de frappe...) est traitee
 * comme la production : fail-closed. NODE_ENV absent = developpement (scripts locaux) ; le conteneur et docker-compose posent
 * toujours NODE_ENV=production.
 */
export const DEV_ENVIRONMENTS: readonly string[] = ['development', 'test'];

export function isProductionEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV === undefined) return false;
  return !DEV_ENVIRONMENTS.includes(env.NODE_ENV.trim().toLowerCase());
}
