/**
 * Publication checks of the filiere metadata (ENGINES.md §4.5, ADR-011, Q-PAR-SPEC-01, R-SPEC-2), studio diff of the
 * first-level metadata, recomputation scope on effective entities. Fictitious codes: the code knows no species.
 */
import { protocolsToRecompute } from '../params/engine/recompute-scope';
import { PackDoc, ParamObject } from '../params/engine/types';
import { FiliereContext, filiereMetadataIssues } from './filiere-metadata';
import { diffPacks } from './pack-validation';

const fil = (code: string, extra: Partial<PackDoc> = {}, objects: ParamObject[] = []): PackDoc => ({ pack: code, version: '1.1.0', level: 'filiere', objects, ...extra });
const ctx = (over: Partial<FiliereContext> = {}): FiliereContext => ({
  isNew: true,
  served: null,
  others: [],
  speciesProfiles: ['esp_a', 'esp_b'],
  diseases: ['mal_a'],
  farmsByAlias: {},
  subjectsByType: {},
  ...over,
});
const paths = (issues: Array<{ path: string }>) => issues.map((i) => i.path);

describe('filiereMetadataIssues — fields', () => {
  it('a complete new version passes; entities {} is allowed', () => {
    const doc = fil('filiere.a', { speculations: ['a', 'a_bis'], entities: { dog: { species: 'esp_a', validity_rule: { disease: 'mal_a', default_every_days: 365 } } } });
    expect(filiereMetadataIssues(doc, ctx())).toEqual({ errors: [], warnings: [], forcible: [], forcedCounts: {} });
    expect(filiereMetadataIssues(fil('filiere.a', { speculations: ['a'], entities: {} }), ctx()).errors).toEqual([]);
  });

  it('a new version without speculations or entities is refused; an old one (rollback target) is not', () => {
    expect(paths(filiereMetadataIssues(fil('filiere.a'), ctx()).errors)).toEqual(['speculations', 'entities']);
    expect(filiereMetadataIssues(fil('filiere.a'), ctx({ isNew: false })).errors).toEqual([]);
  });

  it('invalid list and invalid entities shapes', () => {
    for (const speculations of [[], ['A'], ['a', 'a'], 'a', Array.from({ length: 51 }, (_, i) => `k${i}`)]) {
      expect(paths(filiereMetadataIssues(fil('filiere.a', { speculations, entities: {} }), ctx()).errors)).toEqual(['speculations']);
    }
    const entities = {
      chat: { species: 'esp_a' },
      dog: 'x',
      batch: { species: 'Esp', couleur: 1, validity_rule: 3 },
      animal: { species: 'esp_a', validity_rule: { disease: 'Mal', default_every_days: 0, extra: true } },
    };
    expect(paths(filiereMetadataIssues(fil('filiere.a', { speculations: ['a'], entities }), ctx()).errors)).toEqual([
      'entities.animal.validity_rule.extra',
      'entities.animal.validity_rule.disease',
      'entities.animal.validity_rule.default_every_days',
      'entities.batch.couleur',
      'entities.batch.species',
      'entities.batch.validity_rule',
      'entities.chat',
      'entities.dog',
    ]);
    expect(paths(filiereMetadataIssues(fil('filiere.a', { speculations: ['a'], entities: ['dog'] }), ctx()).errors)).toEqual(['entities']);
  });

  it('speculations or entities on another level: error; nothing else checked', () => {
    const doc = { pack: 'pays.XA', version: '1.0.0', level: 'pays', speculations: ['x'], entities: {}, objects: [] } as PackDoc;
    expect(paths(filiereMetadataIssues(doc, ctx()).errors)).toEqual(['speculations', 'entities']);
    expect(filiereMetadataIssues({ ...doc, speculations: undefined, entities: undefined }, ctx()).errors).toEqual([]);
  });

  it('species and disease absent from the stack', () => {
    const doc = fil('filiere.a', { speculations: ['a'], entities: { dog: { species: 'esp_z', validity_rule: { disease: 'mal_z', default_every_days: 10 } } } });
    expect(filiereMetadataIssues(doc, ctx()).errors.map((e) => e.message)).toEqual([
      'espece esp_z absente de la pile (species_profile)',
      'maladie mal_z absente de la pile (disease)',
    ]);
  });
});

describe('filiereMetadataIssues — against what is served', () => {
  const served = fil('filiere.a', { version: '1.0.0', speculations: ['a', 'vieux'], entities: { dog: { species: 'esp_a' } } } as Partial<PackDoc>);

  it('alias already effective in another served pack (explicit or implicit), with its index in the list', () => {
    const others = [fil('filiere.b', { speculations: ['b', 'commun'] }), fil('filiere.c', {}, [{ kind: 'form', code: 'f', species: 'implicite' }])];
    const doc = fil('filiere.a', { speculations: ['a', 'commun', 'implicite'], entities: {} });
    expect(filiereMetadataIssues(doc, ctx({ others })).errors).toEqual([
      { path: 'speculations[1]', message: 'alias commun deja declare par filiere.b' },
      { path: 'speculations[2]', message: 'alias implicite deja declare par filiere.c' },
    ]);
    // A list read implicitly (rollback target without speculations): path of the field.
    const old = fil('filiere.a', {}, [{ kind: 'form', code: 'f', species: 'commun' }]);
    expect(filiereMetadataIssues(old, ctx({ isNew: false, others })).errors).toEqual([{ path: 'speculations', message: 'alias commun deja declare par filiere.b' }]);
  });

  it('effective alias removed: error while farms use it, warning otherwise', () => {
    const doc = fil('filiere.a', { speculations: ['a'], entities: { dog: { species: 'esp_a' } } });
    expect(filiereMetadataIssues(doc, ctx({ served, farmsByAlias: { vieux: 3 } })).errors).toEqual([{ path: 'speculations', message: "alias vieux retire alors que 3 ferme(s) l'utilisent" }]);
    const r = filiereMetadataIssues(doc, ctx({ served }));
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([{ path: 'speculations', message: 'alias vieux retire (aucune ferme ne l\'utilise)' }]);
  });

  it('entity type removed or changed species while subjects use it: forcible error with its count; unused: nothing', () => {
    const removed = fil('filiere.a', { speculations: ['a', 'vieux'], entities: {} });
    const r = filiereMetadataIssues(removed, ctx({ served, subjectsByType: { dog: 4 } }));
    expect(paths(r.errors)).toEqual(['entities.dog']);
    expect(r.forcible).toEqual(r.errors);
    expect(r.forcible[0]).toBe(r.errors[0]);
    expect(r.forcedCounts).toEqual({ dog: 4 });
    const changed = fil('filiere.a', { speculations: ['a', 'vieux'], entities: { dog: { species: 'esp_b' } } });
    expect(filiereMetadataIssues(changed, ctx({ served, subjectsByType: { dog: 1 } })).errors[0].message).toContain("passe de l'espece esp_a a esp_b");
    expect(filiereMetadataIssues(removed, ctx({ served })).errors).toEqual([]);
    // An implicit entity of the served version counts the same.
    const implicitServed = fil('filiere.a', { version: '1.0.0' }, [{ kind: 'form', code: 'f', applies_to: 'dog', species: 'esp_a' }]);
    expect(paths(filiereMetadataIssues(removed, ctx({ served: implicitServed, subjectsByType: { dog: 2 } })).errors)).toEqual(['entities.dog']);
  });

  it('warning: entity also provided by another served filiere with another species', () => {
    const doc = fil('filiere.a', { speculations: ['a'], entities: { dog: { species: 'esp_a' } } });
    const others = [fil('filiere.b', { speculations: ['b'], entities: { dog: { species: 'esp_b' } } }), fil('filiere.c', { speculations: ['c'], entities: { dog: { species: 'esp_a' } } })];
    expect(filiereMetadataIssues(doc, ctx({ others })).warnings).toEqual([
      { path: 'entities.dog', message: "entite dog deja fournie par filiere.b avec une autre espece (la premiere de la pile de chaque ferme l'emporte)" },
    ]);
  });
});

describe('diffPacks — first-level metadata', () => {
  it('shows speculations, entities, timezone and phone changes', () => {
    const base = { pack: 'p', version: '1.0.0', level: 'filiere', objects: [], speculations: ['a'], phone: { calling_code: '1' }, timezone: 'X/Y' } as PackDoc;
    const next = { ...base, speculations: ['a', 'b'], entities: { dog: { species: 'e' } }, phone: undefined, timezone: 'X/Y' } as PackDoc;
    expect(diffPacks(base, next)).toEqual([
      { op: '~', path: 'speculations', from: ['a'], to: ['a', 'b'] },
      { op: '+', path: 'entities', to: { dog: { species: 'e' } } },
      { op: '-', path: 'phone', from: { calling_code: '1' } },
    ]);
    expect(diffPacks(null, { ...base, phone: undefined, timezone: undefined })).toEqual([{ op: '+', path: 'speculations', to: ['a'] }]);
  });
});

describe('protocolsToRecompute — effective entities (ENGINES.md §4.5)', () => {
  const proto = (code: string, species: string): ParamObject => ({ kind: 'vaccination_protocol', code, species });
  const pays = { pack: 'pays.XA', version: '1.0.0', level: 'pays', objects: [proto('p_a', 'esp_a'), proto('p_b', 'esp_b'), proto('p_c', 'esp_c')] } as PackDoc;
  const other = fil('filiere.o', { speculations: ['o'], entities: { dog: { species: 'esp_c' } } });

  it('implicit 1.0.0 -> declared 1.1.0 with the same species: nothing; alias or validity_rule change alone: nothing', () => {
    const v100 = fil('filiere.a', { version: '1.0.0' }, [{ kind: 'form', code: 'f', applies_to: 'dog', species: 'esp_a' }]);
    const v110 = fil('filiere.a', { speculations: ['a', 'nouveau'], entities: { dog: { species: 'esp_a', validity_rule: { disease: 'm', default_every_days: 9 } } } }, v100.objects);
    expect(protocolsToRecompute(v100, v110, [v100, v110, pays, other])).toEqual([]);
  });

  it('dog changing species: protocols of the old, new and fallback species; removed: old and fallback', () => {
    const before = fil('filiere.a', { version: '1.0.0', speculations: ['a'], entities: { dog: { species: 'esp_a' } } });
    const changed = fil('filiere.a', { speculations: ['a'], entities: { dog: { species: 'esp_b' } } });
    expect(protocolsToRecompute(before, changed, [before, changed, pays, other])).toEqual(['p_a', 'p_b', 'p_c']);
    const removed = fil('filiere.a', { speculations: ['a'], entities: {} });
    expect(protocolsToRecompute(before, removed, [before, removed, pays])).toEqual(['p_a']);
    expect(protocolsToRecompute(null, removed)).toEqual([]);
  });
});
