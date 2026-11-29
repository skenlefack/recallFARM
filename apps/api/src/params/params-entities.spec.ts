/**
 * ParamsService : index des alias, entites et repli, manifeste d'une ferme avec les filieres de repli (ENGINES.md §4.1-§4.3,
 * Q-PAR-SPEC-01, R-SPEC-1). Packs fictifs : le code ne connait aucune espece ni aucun pays.
 */
import { DataSource } from 'typeorm';
import { KeysService } from '../common/keys.service';
import { ParamsService } from './params.service';

type Row = { id: string; content: Record<string, unknown>; level: string; scope_ref: string | null; rollout: unknown; sync_version: number };

const row = (code: string, level: string, extra: Record<string, unknown> = {}, version = '1.0.0', rollout: unknown = null): Row => ({
  id: `${code}@${version}`,
  content: { pack: code, version, level, objects: [], ...extra },
  level,
  scope_ref: level === 'pays' ? code.split('.')[1] : null,
  rollout,
  sync_version: 1,
});

const ROWS: Row[] = [
  row('global.core', 'global', {
    objects: [
      { kind: 'species_profile', code: 'esp_a' },
      { kind: 'species_profile', code: 'esp_b' },
      { kind: 'disease', code: 'mal_a', species: ['esp_a'], notifiable: true },
      { kind: 'disease', code: 'mal_b', species: ['esp_b'], notifiable: true },
    ],
  }),
  row('filiere.alpha', 'filiere', { speculations: ['alpha', 'alpha_bis'], entities: { batch: { species: 'esp_a' } } }),
  row('filiere.beta', 'filiere', { speculations: ['beta'], entities: { dog: { species: 'esp_b', validity_rule: { disease: 'mal_b', default_every_days: 365 } } } }),
  row('filiere.beta', 'filiere', { speculations: ['beta', 'beta_pilote'], entities: { dog: { species: 'esp_b' } } }, '1.1.0', { farm_ids: ['farm-pilot'] }),
  row('pays.XA', 'pays', { country: 'XA' }),
];

function service(rows: Row[] = ROWS): ParamsService {
  const query = async (sql: string) => (/FROM farm_settings|farm_settings/.test(sql) ? [] : rows);
  const repo = { findOne: async () => null };
  const ds = { query, manager: { query, getRepository: () => repo }, getRepository: () => repo } as unknown as DataSource;
  return new ParamsService(ds, {} as KeysService);
}

describe('ParamsService entities (Q-PAR-SPEC-01)', () => {
  it('manifest of a farm without the dog filiere: its stack plus the filiere that provides the fallback dog', async () => {
    const m = await service().manifest({ id: 'f1', country: 'XA', speculations: ['alpha'] });
    expect(m.map((e) => `${e.pack}@${e.version}`)).toEqual(['global.core@1.0.0', 'filiere.alpha@1.0.0', 'pays.XA@1.0.0', 'filiere.beta@1.0.0']);
  });

  it('manifest of a farm whose stack provides the dog: its stack only; rollout version for a pilot farm', async () => {
    expect((await service().manifest({ id: 'f1', country: 'XA', speculations: ['beta'] })).map((e) => e.pack)).toEqual(['global.core', 'filiere.beta', 'pays.XA']);
    const pilot = await service().manifest({ id: 'farm-pilot', country: 'XA', speculations: ['alpha'] });
    expect(pilot.map((e) => `${e.pack}@${e.version}`)).toEqual(['global.core@1.0.0', 'filiere.alpha@1.0.0', 'pays.XA@1.0.0', 'filiere.beta@1.1.0']);
  });

  it('manifest without any dog provider: the stack only', async () => {
    const rows = ROWS.filter((r) => !r.id.startsWith('filiere.beta'));
    expect((await service(rows).manifest({ id: 'f1', country: 'XA', speculations: ['alpha'] })).map((e) => e.pack)).toEqual(['global.core', 'filiere.alpha', 'pays.XA']);
  });

  it('entityOf: fallback dog with its param_version, batch from the farm, alias index per farm (rollouts included)', async () => {
    const s = service();
    const farm = { id: 'f1', country: 'XA', speculations: ['alpha'] };
    const dog = await s.entityOf('dog', farm);
    expect(dog).toMatchObject({ species: 'esp_b', pack: 'filiere.beta@1.0.0', from: 'base' });
    const r = await s.resolve(farm);
    expect(s.subjectParamVersion(r, dog)).toBe('global.core@1.0.0+filiere.alpha@1.0.0+pays.XA@1.0.0+filiere.beta@1.0.0');
    expect(await s.entityOf('batch', farm, r)).toMatchObject({ species: 'esp_a', from: 'ferme' });
    expect(await s.entityOf('batch', { country: 'XA', speculations: ['esp_b'] })).toEqual({ species: 'esp_b', from: 'speculation' });
    expect((await s.speculationIndex({ id: 'farm-pilot' })).aliases.beta_pilote).toBe('filiere.beta');
    expect((await s.speculationIndex()).aliases.beta_pilote).toBeUndefined();
  });

  it('server helpers: aliases, speculations covering species, default disease of a dashboard', async () => {
    const s = service();
    expect(await s.aliasesOf('ALPHA_BIS')).toEqual(['alpha', 'alpha_bis']);
    expect(await s.aliasesOf('inconnue')).toEqual(['inconnue']);
    expect(await s.speculationsForSpecies(['esp_b'])).toEqual(['beta']);
    expect(await s.defaultDisease(null, 'XA')).toBe('mal_a');
    expect(await s.defaultDisease('beta', 'XA')).toBe('mal_b');
    expect(await s.defaultDisease('inconnue', 'XA')).toBeNull();
  });
});
