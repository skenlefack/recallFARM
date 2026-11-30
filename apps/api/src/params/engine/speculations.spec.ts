/**
 * packages/params/vectors/speculations.json (version 3), every group read by the TypeScript engine (ENGINES.md §4-§5,
 * ADR-011, Q-PAR-SPEC-01, RG-PAR-02). The Dart twin (apps/mobile/test/engines/speculations_test.dart) reads the same
 * file (every group but server_only; pinning is Dart only): any divergence of the two engines fails one of them.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { aliasesOf, coverageSpeculations, defaultDisease, entityOf, filierePackFor, speculationIndex, speculationsForSpecies, subjectParamVersion } from './entities';
import { defaultVectorsDir, loadPacksFromDir, loadVectors } from './packs-loader';
import { objectsOfKind, resolvePacks, selectBaseStack, selectPacks } from './resolution';
import { PackDoc } from './types';
import { entityValidity } from './validity';

const v = loadVectors('speculations');
const ref = (r: string): PackDoc => {
  const p = v.packs[r];
  if (!p) throw new Error(`pack ${r} absent du vecteur`);
  return p as PackDoc;
};
const refs = (list: string[]) => list.map(ref);
const label = (p: PackDoc) => `${p.pack}@${p.version}`;
const indexKeys = (i: ReturnType<typeof speculationIndex>) => ({ aliases: { ...i.aliases }, canonical: { ...i.canonical }, conflicts: i.conflicts, invalid_lists: i.invalid_lists });

it('every group of the vector is read by this file (TS: all but pinning)', () => {
  expect(v.version).toBe(3);
  expect(Object.keys(v).sort()).toEqual(['entities', 'entity_of', 'index', 'note', 'packs', 'pinning', 'repo', 'repo_legacy', 'select', 'server_only', 'validity', 'version'].sort());
});

describe('index', () => {
  for (const c of v.index) it(c.name, () => expect(indexKeys(speculationIndex(refs(c.available)))).toEqual(c.expect));
});

describe('select', () => {
  for (const c of v.select) it(c.name, () => expect(selectPacks(refs(c.available), c.farm).map(label)).toEqual(c.expect.stack));
});

describe('entities', () => {
  for (const c of v.entities)
    it(c.name, () => {
      const r = resolvePacks(refs(c.stack));
      expect({ entities: r.entities, ignored: r.entities_ignored, entities_invalid: r.entities_invalid }).toEqual(c.expect);
    });
});

describe('entity_of', () => {
  for (const c of v.entity_of)
    it(c.name, () => {
      const available = refs(c.available);
      const r = resolvePacks(selectPacks(available, c.farm));
      const e = entityOf(c.type, c.farm, r, available);
      expect(e).toEqual(c.expect);
      expect(subjectParamVersion(r.param_version, e)).toBe(c.param_version);
    });
});

describe('validity', () => {
  for (const c of v.validity) it(c.name, () => expect(entityValidity(c.entity, c.protocols, c.events, c.today)).toEqual(c.expect));
});

describe('server_only', () => {
  for (const c of v.server_only)
    it(c.name, () => {
      const available = refs(c.available);
      const index = speculationIndex(available);
      for (const [s, exp] of Object.entries(c.expect.aliases_of ?? {})) expect([s, aliasesOf(s, index)]).toEqual([s, exp]);
      for (const [s, exp] of Object.entries(c.expect.speculations_for_species ?? {})) expect([s, speculationsForSpecies(s.split('+'), available)]).toEqual([s, exp]);
      for (const [s, exp] of Object.entries(c.expect.coverage_speculations ?? {})) expect([s, coverageSpeculations(s === '' ? [] : s.split('+'), available)]).toEqual([s, exp]);
      if (c.expect.default_disease) {
        const base = resolvePacks(selectBaseStack(available, c.country));
        for (const [s, exp] of Object.entries(c.expect.default_disease)) expect([s, defaultDisease(s, base, available)]).toEqual([s, exp]);
      }
    });
});

function repoCase(c: any, packs: PackDoc[]) {
  const index = speculationIndex(packs);
  for (const [s, pack] of Object.entries(c.expect.aliases ?? {})) expect([s, filierePackFor(s, index)]).toEqual([s, pack]);
  for (const s of c.expect.absent_packs ?? []) expect([s, filierePackFor(s, index)]).toEqual([s, null]);
  if (c.expect.canonical) expect({ ...index.canonical }).toEqual(c.expect.canonical);
  if (c.expect.conflicts) expect(index.conflicts).toEqual(c.expect.conflicts);
  if (!c.farm) return null;
  const stack = selectPacks(packs, c.farm);
  expect(stack.map((p) => p.pack)).toEqual(c.expect.stack_codes);
  const r = resolvePacks(stack);
  expect(Object.keys(r.entities).sort()).toEqual(Object.keys(c.expect.entities).sort());
  for (const [type, exp] of Object.entries(c.expect.entities)) expect(r.entities[type]).toMatchObject(exp as object);
  if (c.expect.dog_validity_every_days !== undefined) {
    expect(entityValidity(r.entities.dog, objectsOfKind(r, 'vaccination_protocol'), [], '2026-11-29')?.every_days).toBe(c.expect.dog_validity_every_days);
  }
  return r;
}

describe('repo (packages/params/packs)', () => {
  for (const c of v.repo)
    it(c.name, () => {
      repoCase(c, loadPacksFromDir());
    });
});

describe('repo_legacy (vectors/legacy : versions publiees 1.0.0)', () => {
  for (const c of v.repo_legacy)
    it(c.name, () => {
      const legacy = Object.entries(c.replace as Record<string, string>).map(([, file]) => JSON.parse(readFileSync(join(defaultVectorsDir(), file), 'utf8')) as PackDoc);
      const packs = [...loadPacksFromDir().filter((p) => !(p.pack in c.replace)), ...legacy];
      expect(legacy.map(label).sort()).toEqual(Object.keys(c.replace).map((k) => `${k}@1.0.0`).sort());
      const r = repoCase(c, packs)!;
      if (c.expect.same_entity_species_as_repo) {
        const repoFarm = v.repo.find((x: any) => x.farm);
        const now = resolvePacks(selectPacks(loadPacksFromDir(), repoFarm.farm));
        for (const type of Object.keys(now.entities)) expect([type, r.entities[type]?.species]).toEqual([type, now.entities[type].species]);
      }
    });
});
