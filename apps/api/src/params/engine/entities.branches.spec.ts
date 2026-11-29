/**
 * Branches of the speculation / entity rules not reached by vectors/speculations.json (ENGINES.md §4, Q-PAR-SPEC-01).
 * Synthetic packs: the engine knows no species and no country.
 */
import { compareCode, computeEntities, defaultDisease, entityOf, isSnake, normalise, speculationIndex, subjectParamVersion } from './entities';
import { PackDoc, ParamObject } from './types';

const pack = (code: string, objects: ParamObject[] | undefined, extra: Partial<PackDoc> = {}): PackDoc =>
  ({ pack: code, version: '1.0.0', level: 'filiere', ...(objects ? { objects } : {}), ...extra }) as PackDoc;

describe('text rules', () => {
  it('code-unit order, equal codes compare 0', () => {
    expect(compareCode('a', 'a')).toBe(0);
    expect(compareCode('B', 'a')).toBe(-1);
    expect(compareCode('a', 'B')).toBe(1);
  });

  it('snake: 1 to 50 characters of a-z 0-9 _', () => {
    expect(isSnake('')).toBe(false);
    expect(isSnake('a'.repeat(51))).toBe(false);
    expect(isSnake('a'.repeat(50))).toBe(true);
    expect(isSnake(12)).toBe(false);
  });

  it('normalise: only the four spaces at both ends, only A-Z', () => {
    expect(normalise(' \t\r\n')).toBe('');
    expect(normalise('ÉA b')).toBe('Éa b');
  });
});

describe('implicit aliases', () => {
  it('pack without objects or without a dot in its code; duplicate species and suffix already present are kept once', () => {
    const index = speculationIndex([
      pack('filiere.gamma', [{ kind: 'form', code: 'a', species: 'gamma' }, { kind: 'form', code: 'b', species: 'gamma' }]),
      pack('nodot', undefined),
    ]);
    expect(index.effective).toEqual({ 'filiere.gamma': ['gamma'], nodot: ['nodot'] });
  });

  it('an alias claimed by three packs: one conflict listing the winner then both losers', () => {
    const index = speculationIndex([pack('filiere.a', [], { speculations: ['x'] }), pack('filiere.b', [], { speculations: ['x'] }), pack('filiere.c', [], { speculations: ['x'] })]);
    expect(index.conflicts).toEqual([{ alias: 'x', packs: ['filiere.a', 'filiere.b', 'filiere.c'] }]);
    expect(index.effective).toEqual({ 'filiere.a': ['x'], 'filiere.b': [], 'filiere.c': [] });
  });
});

describe('entities and entityOf', () => {
  it('malformed objects (not a list, null entries) are skipped, never thrown', () => {
    const bad = { pack: 'filiere.m', version: '1.0.0', level: 'filiere', objects: { a: 1 } } as unknown as PackDoc;
    expect(speculationIndex([bad]).effective).toEqual({ 'filiere.m': ['m'] });
    const nulls = pack('filiere.n', [null as unknown as ParamObject, { kind: 'form', code: 'f', applies_to: 'dog', species: 'esp' }]);
    expect(computeEntities([nulls], null).entities.dog?.species).toBe('esp');
  });

  it('implicit entities of a pack without objects: none', () => {
    expect(computeEntities([pack('filiere.n', undefined)], null)).toEqual({ entities: {}, ignored: [], entities_invalid: [] });
  });

  it('unknown entity type: null; type with a species column and no speculations: null', () => {
    const resolved = { objects: { 'species_profile:esp': { kind: 'species_profile', code: 'esp' } } };
    expect(entityOf('chat', { speculations: ['esp'] }, resolved, [])).toBeNull();
    expect(entityOf('constructor', {}, { ...resolved, entities: {} }, [])).toBeNull();
    expect(entityOf('batch', { speculations: null }, resolved, [])).toBeNull();
    expect(entityOf('batch', {}, resolved, [])).toBeNull();
  });

  it('subject param_version: unchanged for a farm entity, no entity, or a fallback pack already in the stack; empty farm version', () => {
    const base = { species: 'e', pack: 'filiere.b@1.0.0', source: 'declaree' as const, from: 'base' as const };
    expect(subjectParamVersion('g@1+filiere.b@1.0.0', base)).toBe('g@1+filiere.b@1.0.0');
    expect(subjectParamVersion('', base)).toBe('filiere.b@1.0.0');
    expect(subjectParamVersion('g@1', null)).toBe('g@1');
    expect(subjectParamVersion('g@1', { ...base, from: 'ferme' })).toBe('g@1');
    expect(subjectParamVersion('g@1', { species: 'e', from: 'base' })).toBe('g@1');
  });
});

describe('defaultDisease', () => {
  it('a disease whose species is a single text is read as a one-element list', () => {
    const available = [pack('filiere.f', [], { speculations: ['f'], entities: { dog: { species: 'esp' } } })];
    const resolved = { objects: { 'disease:d': { kind: 'disease', code: 'd', species: 'esp', notifiable: true } } };
    expect(defaultDisease('f', resolved, available)).toBe('d');
    expect(defaultDisease(null, resolved, available)).toBe('d');
  });
});
