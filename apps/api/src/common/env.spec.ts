/** Liste blanche d'environnements de developpement (revue securite m-b) : toute autre valeur de NODE_ENV = production. */
import { isProductionEnv } from './env';

describe('isProductionEnv', () => {
  it('development et test (casse et espaces ignores) sont les seuls environnements de developpement', () => {
    for (const v of ['development', 'test', 'Development', ' TEST ']) expect(isProductionEnv({ NODE_ENV: v })).toBe(false);
  });

  it('NODE_ENV absent = production (securite par defaut : le developpement local doit le declarer)', () => {
    expect(isProductionEnv({})).toBe(true);
    expect(isProductionEnv({ PATH: '/bin' })).toBe(true);
  });

  it('prod, staging, production, valeurs inconnues ou vides = production (fail-closed)', () => {
    for (const v of ['production', 'prod', 'staging', 'Production', 'recette', 'dev', 'local', '', ' ', 'prodution']) {
      expect(isProductionEnv({ NODE_ENV: v })).toBe(true);
    }
  });
});
