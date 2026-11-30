/**
 * LivestockService : sans espece resolue pour l'entite, 422 sur fields.species, sans repli code en dur
 * (R-SPEC-3, ENGINES.md 4.3). Dependances simulees : aucun nom d'espece dans ce test.
 */
import { columnSpecies, LivestockService } from './livestock.service';

const farm = { id: 'f1', speculations: ['s_inconnue'] };

function service(): LivestockService {
  const repo = { findOne: async () => null, create: (x: unknown) => x, save: async (x: unknown) => x };
  const ds = { manager: { getRepository: () => repo, query: async () => [] }, getRepository: () => repo };
  const access = { farm: async () => farm };
  const params = { resolveFarm: async () => ({ objects: {}, param_version: 'p@1' }), entityOf: async () => null };
  return new LivestockService(ds as never, access as never, params as never, {} as never);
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
