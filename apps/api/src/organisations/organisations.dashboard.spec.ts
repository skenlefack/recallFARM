/**
 * Tableau de bord d'organisation : filtre et couverture viennent des packs servis (ENGINES.md §4.1, ADR-011,
 * Q-PAR-SPEC-01, R-SPEC-5) ; k-anonymat inchange (RG-SUR-02). Codes fictifs : le code ne connait aucune espece.
 */
import { DataSource } from 'typeorm';
import { EntitlementsService } from '../billing/entitlements.service';
import { AccessService } from '../common/access.service';
import { AuthUser } from '../common/auth';
import { ParamsService } from '../params/params.service';
import { K_ANONYMITY_MIN, OrganisationsService } from './organisations.service';

type Row = Record<string, unknown>;

function setup(opts: { diseaseSpecies?: unknown; aliases?: string[]; forSpecies?: string[] | null; defaultDisease?: string | null; zones?: Row[] }) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const ds = {
    getRepository: () => ({ findOne: async () => ({ id: 'org', name: 'Org', country: 'XA', settings: {} }) }),
    query: async (sql: string, params: unknown[]): Promise<Row[]> => {
      calls.push({ sql, params });
      if (sql.includes('GROUP BY 1 ORDER BY 1')) return opts.zones ?? [];
      if (sql.includes('count(DISTINCT f.owner_id)')) return [{ total: 0, active: 0, no_phone: 0 }];
      if (sql.includes('AS overdue')) return [{ overdue: 0, j3: 0 }];
      if (sql.includes('avg(b.mortality_total')) return [{ avg: null, over: 0 }];
      return [];
    },
  } as unknown as DataSource;
  const params = {
    resolveBase: async () => ({}),
    baseStack: async () => [],
    get: () => undefined,
    label: (_r: unknown, c: string) => c,
    diseases: () => ({ mal_a: { code: 'mal_a', species: opts.diseaseSpecies ?? ['esp_a'] }, mal_z: { code: 'mal_z', species: ['esp_a'] } }),
    aliasesOf: jest.fn(async () => opts.aliases ?? []),
    coverageSpeculations: jest.fn(async () => (opts.forSpecies === undefined ? null : opts.forSpecies)),
    defaultDisease: jest.fn(async () => (opts.defaultDisease === undefined ? 'mal_a' : opts.defaultDisease)),
  };
  const access = { assertOrgManager: async () => undefined, assertOrgSurveillance: async () => ({ scope: null }) } as unknown as AccessService;
  const ent = { forOrganisation: async () => ({ quotas: {}, plan: 'x', status: 'actif' }) } as unknown as EntitlementsService;
  const svc = new OrganisationsService(ds, access, params as unknown as ParamsService, ent, {} as never);
  const covCall = () => calls.find((c) => c.sql.includes('GROUP BY 1 ORDER BY 1'))!;
  const farmCall = () => calls.find((c) => c.sql.includes('count(DISTINCT f.owner_id)'))!;
  return { svc, params, covCall, farmCall };
}
const user = { id: 'u' } as unknown as AuthUser;

describe('dashboard filter and coverage from the served packs (R-SPEC-5)', () => {
  it('speculation filter = aliasesOf(speculation) of the pack, passed to every farm query', async () => {
    const t = setup({ aliases: ['alpha', 'alpha_bis', 'commun'], forSpecies: ['alpha', 'alpha_bis', 'commun'] });
    await t.svc.dashboard(user, 'org', undefined, 'ALPHA_BIS', 'mal_a');
    expect(t.params.aliasesOf).toHaveBeenCalledWith('ALPHA_BIS');
    expect(t.farmCall().params[1]).toEqual(['alpha', 'alpha_bis', 'commun']);
  });

  it('no speculation: no filter (null) and aliasesOf is not called', async () => {
    const t = setup({ forSpecies: [] });
    await t.svc.dashboard(user, 'org', undefined, undefined, 'mal_a');
    expect(t.params.aliasesOf).not.toHaveBeenCalled();
    expect(t.farmCall().params[1]).toBeNull();
  });

  it('coverage = coverageSpeculations(disease species), whatever the filter (no fallback, RG-SUR-02)', async () => {
    const t = setup({ aliases: ['beta'], forSpecies: ['esp_g', 'gamma'], diseaseSpecies: ['esp_g'] });
    await t.svc.dashboard(user, 'org', undefined, 'beta', 'mal_a');
    expect(t.params.coverageSpeculations).toHaveBeenCalledWith(['esp_g']);
    expect(t.covCall().params[1]).toEqual(['esp_g', 'gamma']);
    expect(t.covCall().params[2]).toBe('mal_a');
  });

  it('coverage population is identical with no filter and with any filter', async () => {
    const seen: unknown[] = [];
    for (const spec of [undefined, 'alpha', 'beta']) {
      const t = setup({ aliases: spec ? [spec] : [], forSpecies: ['alpha', 'beta', 'esp_a'] });
      await t.svc.dashboard(user, 'org', undefined, spec, 'mal_a');
      seen.push(t.covCall().params[1]);
    }
    expect(seen).toEqual([['alpha', 'beta', 'esp_a'], ['alpha', 'beta', 'esp_a'], ['alpha', 'beta', 'esp_a']]);
  });

  it('a disease whose species is a plain string is read too', async () => {
    const t = setup({ diseaseSpecies: 'esp_g', forSpecies: ['gamma'] });
    await t.svc.dashboard(user, 'org', undefined, undefined, 'mal_a');
    expect(t.params.coverageSpeculations).toHaveBeenCalledWith(['esp_g']);
  });

  it('disease without species: null = every farm of the organisation, never the filter', async () => {
    const t = setup({ aliases: ['alpha'], forSpecies: null, diseaseSpecies: [] });
    await t.svc.dashboard(user, 'org', undefined, 'alpha', 'mal_a');
    expect(t.params.coverageSpeculations).toHaveBeenCalledWith([]);
    expect(t.covCall().params[1]).toBeNull();
    expect(t.farmCall().params[1]).toEqual(['alpha']);
  });

  it('absent disease: defaultDisease(speculation, country, organisation) ; given disease wins', async () => {
    const t = setup({ defaultDisease: 'mal_a', forSpecies: ['alpha'] });
    const d = await t.svc.dashboard(user, 'org', undefined, 'alpha');
    expect(t.params.defaultDisease).toHaveBeenCalledWith('alpha', 'XA', 'org');
    expect(d.coverage.disease).toBe('mal_a');
    const g = setup({ forSpecies: ['alpha'] });
    const d2 = await g.svc.dashboard(user, 'org', undefined, 'alpha', 'mal_z');
    expect(g.params.defaultDisease).not.toHaveBeenCalled();
    expect(d2.coverage.disease).toBe('mal_z');
  });

  it('no default disease: 422 fields.disease, nothing queried', async () => {
    const t = setup({ defaultDisease: null });
    await expect(t.svc.dashboard(user, 'org', undefined, 'alpha')).rejects.toMatchObject({ code: 'VALIDATION_ERROR', extra: { fields: { disease: expect.any(String) } } });
  });

  it('disease outside the resolved packs (unknown, constructor, __proto__): 422 fields.disease', async () => {
    for (const d of ['mal_inconnue', 'constructor', 'toString', '__proto__']) {
      const t = setup({ forSpecies: ['alpha'] });
      await expect(t.svc.dashboard(user, 'org', undefined, 'alpha', d)).rejects.toMatchObject({ extra: { fields: { disease: expect.any(String) } } });
    }
  });

  it('farm speculations are compared normalised on the SQL side (ASCII fold, 4 blanks trimmed)', async () => {
    const t = setup({ aliases: ['alpha'], forSpecies: ['alpha'] });
    await t.svc.dashboard(user, 'org', undefined, 'alpha', 'mal_a');
    expect(t.farmCall().sql).toContain('translate(btrim(sp');
    expect(t.covCall().sql).toContain('translate(btrim(sp');
  });

  it('RG-SUR-02: cells under K farms are masked, without rate nor farms; K = 5', async () => {
    expect(K_ANONYMITY_MIN).toBe(5);
    const zones = [
      { zone: 'A', farms: 4, vaccinated: 4 },
      { zone: 'B', farms: 5, vaccinated: 3 },
      { zone: 'C', farms: 12, vaccinated: 12 },
    ];
    const t = setup({ zones, forSpecies: ['alpha'] });
    const d = await t.svc.dashboard(user, 'org', undefined, undefined, 'mal_a');
    expect(d.coverage.k_min).toBe(5);
    const [a, b, c] = d.coverage.cells as Array<Row>;
    expect(a).toMatchObject({ zone: 'A', rate: null, masked: true });
    expect('farms' in a).toBe(false);
    expect(b).toMatchObject({ rate: 60, masked: false, farms: 5 });
    expect(c).toMatchObject({ rate: 100, masked: false, farms: 12 });
  });
});
