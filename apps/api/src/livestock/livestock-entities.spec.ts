/**
 * LivestockService : sans espece resolue pour l'entite, 422 sur fields.species, sans repli code en dur
 * (R-SPEC-3, ENGINES.md 4.3). Dependances simulees : aucun nom d'espece dans ce test.
 */
import { columnSpecies, LivestockService } from './livestock.service';

const farm = { id: 'f1', speculations: ['s_inconnue'] };

function service(): LivestockService {
  const repo = { findOne: async () => null, create: (x: unknown) => x, save: async (x: unknown) => x };
  const ds = { manager: { getRepository: () => repo, query: async () => [] }, getRepository: () => repo };
  const access = { farm: async () => farm, assertMayRestore: async () => undefined };
  const params = { resolveFarm: async () => ({ objects: {}, param_version: 'p@1' }), entityOf: async () => null };
  return new LivestockService(ds as never, access as never, params as never, {} as never, { atomic: (f: () => unknown) => f(), recordWrite: async () => undefined, recordOnFarm: async () => undefined } as never);
}

describe('LivestockService without a resolved species (R-SPEC-3)', () => {
  const user = { id: 'u1' } as never;

  it('dog: 422 fields.species when no filiere defines the dog entity', async () => {
    await expect(service().upsertDog(user, 'f1', { id: 'd1', name: 'N', sex: 'M' })).rejects.toMatchObject({ response: { error: { fields: { species: expect.any(String) } } } });
    // species joins the other errors instead of hiding them
    await expect(service().upsertDog(user, 'f1', { id: 'd1', sex: 'X' })).rejects.toMatchObject({ response: { error: { fields: { species: expect.any(String), name: expect.any(String), sex: expect.any(String) } } } });
  });

  it('batch: 422 fields.species when neither the column nor the farm entity gives a species', async () => {
    await expect(service().upsertBatch(user, 'f1', { id: 'b1', name: 'N', start_date: '2026-01-01', initial_count: 3 })).rejects.toMatchObject({ response: { error: { fields: { species: expect.any(String) } } } });
  });
});

describe('columnSpecies (normalise, ENGINES.md 1; same results as the mobile)', () => {
  it.each([
    ['', null],
    [' ', null],
    [' \t\r\n ', null],
    [' \tESP_Col\n', 'esp_col'],
    [' ESP ', ' esp '],
    ['  ', '  '],
  ])('%j -> %j', (input, out) => expect(columnSpecies(input)).toBe(out));

  it('non-string -> absent', () => expect(columnSpecies(undefined)).toBeNull());
});

describe('rabies validity is judged on the farm country today (a1, Q-PAR-SPEC-04)', () => {
  const zones: Record<string, string> = { XA: 'Pacific/Kiritimati', XB: 'Pacific/Pago_Pago' };

  function svc(country: string): LivestockService {
    const farmRow = { id: 'f1', country };
    const repo = { find: async () => [farmRow], findOne: async () => null };
    const events = [{ subject_id: 'd1', disease: 'mal_t', event_date: '2026-06-14' }];
    const ds = { manager: { getRepository: () => repo, query: async () => events }, getRepository: () => repo };
    const params = {
      resolveFarm: async () => ({ objects: {}, param_version: 'p@1' }),
      entityOf: async () => ({ species: 'esp_t', validity_rule: { disease: 'mal_t', default_every_days: 1 } }),
      protocols: () => [],
      countryTimezone: async (c: string) => zones[c],
    };
    return new LivestockService(ds as never, {} as never, params as never, {} as never, {} as never);
  }

  beforeAll(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-06-15T12:00:00Z'));
  });
  afterAll(() => jest.useRealTimers());

  it('same act, same rule: expired where it is already the 16th (UTC+14), valid where it is still the 15th (UTC-11)', async () => {
    const dog = [{ id: 'd1', farm_id: 'f1' }] as never;
    expect((await svc('XA').rabies(dog)).get('d1')).toMatchObject({ status: 'expire', valid_until: '2026-06-15' });
    expect((await svc('XB').rabies(dog)).get('d1')).toMatchObject({ status: 'a_jour', valid_until: '2026-06-15' });
  });
});
