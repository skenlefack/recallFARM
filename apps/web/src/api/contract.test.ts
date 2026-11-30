/**
 * Tests de contrat (R-SPEC-10) : les types web utilises pour le forcage et les filieres sont alignes sur apps/api/openapi.json,
 * et aucune espece ni maladie n'est ecrite dans le code neuf.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FORCE_REASON_MAX, FORCE_REASON_MIN } from '../studio/Force';
import type { ForceRequestView, ResolvedParams, ValidationResult } from './types';

type Schema = { properties?: Record<string, Record<string, unknown>>; required?: string[]; [k: string]: unknown };
type Doc = { components: { schemas: Record<string, Schema> }; paths: Record<string, Record<string, Record<string, unknown>>> };

const root = resolve(process.cwd(), '..', '..');
const doc = JSON.parse(readFileSync(resolve(root, 'apps/api/openapi.json'), 'utf8')) as Doc;
const schema = (name: string): Schema => doc.components.schemas[name];
const keys = (o: object) => Object.keys(o).sort();

describe('contrat openapi.json', () => {
  it('ForceRequestView : meme forme que le type web', () => {
    const sample: ForceRequestView = { reason: 'Entite dog deplacee', subjects: { dog: 41 }, requested_by: null, at: '2026-11-29T10:00:00Z' };
    const s = schema('ForceRequestView');
    expect(keys(s.properties!)).toEqual(keys(sample));
    expect([...s.required!].sort()).toEqual(keys(sample));
    expect(s.properties!.requested_by.type).toEqual(['string', 'null']);
    expect(s.properties!.subjects.additionalProperties).toEqual({ type: 'integer' });
  });

  it('force_entities : motif de 10 a 1000 caracteres, en publication et en retour arriere', () => {
    const f = schema('ForceEntitiesDto');
    expect(f.required).toEqual(['reason']);
    expect(f.properties!.reason.minLength).toBe(FORCE_REASON_MIN);
    expect(f.properties!.reason.maxLength).toBe(FORCE_REASON_MAX);
    for (const dto of ['PublishDto', 'RollbackDto']) expect(JSON.stringify(schema(dto).properties!.force_entities)).toContain('ForceEntitiesDto');
  });

  it('GET /studio/versions/{id} porte force_request ; les 422 de publication et de retour arriere aussi, avec forcible', () => {
    const get = doc.paths['/v1/studio/versions/{id}'].get as { responses: Record<string, { content: Record<string, { schema: Schema }> }> };
    const ok = get.responses['200'].content['application/json'].schema;
    expect(ok.required).toContain('force_request');
    expect(JSON.stringify(ok.properties!.force_request)).toContain('ForceRequestView');
    for (const path of ['/v1/studio/versions/{id}/publish', '/v1/studio/packs/{code}/rollback']) {
      const post = doc.paths[path].post as { responses: Record<string, { content: Record<string, { schema: Schema }> }> };
      const details = (post.responses['422'].content['application/json'].schema.properties!.error as unknown as Schema).properties!.details as unknown as Schema;
      expect(JSON.stringify(details.properties!.force_request)).toContain('ForceRequestView');
      expect(details.properties!.forcible.type).toBe('array');
      expect(details.properties!.rule.enum).toContain('RG-PAR-04');
    }
  });

  it('GET /params/resolved : entities (espece, pack, source, validity_rule) comme ResolvedParams', () => {
    const get = doc.paths['/v1/params/resolved'].get as { responses: Record<string, { content: Record<string, { schema: Schema }> }> };
    const entities = get.responses['200'].content['application/json'].schema.properties!.entities as unknown as { additionalProperties: Schema };
    const sample: ResolvedParams['entities'][string] = { species: 's', pack: 'p@1.0.0', source: 'declaree', validity_rule: { disease: 'd', default_every_days: 1 } };
    expect(keys(entities.additionalProperties.properties!)).toEqual(keys(sample));
    expect(entities.additionalProperties.properties!.source.enum).toEqual(['declaree', 'implicite']);
    expect(keys(sample.validity_rule!)).toEqual(keys((entities.additionalProperties.properties!.validity_rule as unknown as Schema).properties!));
  });

  it('tableau de bord : disease facultatif (defaut cote serveur), speculation = alias', () => {
    const get = doc.paths['/v1/organisations/{id}/dashboard'].get as { parameters: { name: string; required: boolean; description?: string }[] };
    const disease = get.parameters.find((p) => p.name === 'disease')!;
    expect(disease.required).toBe(false);
    expect(disease.description).toMatch(/Absent/);
    expect(get.parameters.find((p) => p.name === 'speculation')!.required).toBe(false);
  });

  it('PATCH /studio/versions/{id} : contenu complet ; POST versions : numero facultatif', () => {
    expect(schema('PatchVersionDto').required).toEqual(['content']);
    expect(schema('CreateDraftDto').required).toBeUndefined();
    expect(schema('CreateDraftDto').properties!.version).toBeDefined();
  });

  it('validation : avertissements et forcible sont du type ValidationResult', () => {
    const v: ValidationResult = { errors: [], warnings: [{ path: 'timezone', message: 'm' }], forcible: [{ path: 'entities.dog', message: 'm' }], forced_counts: { dog: 1 } };
    expect(keys(v)).toEqual(['errors', 'forced_counts', 'forcible', 'warnings']);
  });
});

describe('aucune espece ni maladie dans le code neuf (Q-PAR-SPEC-01)', () => {
  const WORDS = /\b(volaille|chien|porcin|bovin|lapin|petits_ruminants|newcastle|rage|ponte|chair|poulet|canin)\b/i;
  const QUOTED = /['"`](volaille|chien|porcin|bovin|lapin|petits_ruminants|newcastle|rage)['"`]/;
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
  const read = (rel: string) => strip(readFileSync(resolve(root, 'apps/web', rel), 'utf8'));

  it.each(['src/studio/Force.tsx', 'src/studio/MetadataEditor.tsx', 'src/studio/NewDraftDialog.tsx', 'src/lib/filieres.ts', 'src/mocks/filieres.ts'])('%s', (f) => {
    expect(existsSync(resolve(root, 'apps/web', f))).toBe(true);
    expect(read(f).match(WORDS)).toBeNull();
  });

  it.each(['src/admin/pages/Dashboard.tsx', 'src/admin/pages/V2Pages.tsx', 'src/api/types.ts', 'src/api/endpoints.ts'])('%s : pas de code d\'espece ou de maladie entre guillemets', (f) => {
    expect(read(f).match(QUOTED)).toBeNull();
  });

  it('Speculation est un texte, la liste fermee a disparu', () => {
    expect(read('src/api/types.ts')).toMatch(/export type Speculation = string;/);
    expect(read('src/mocks/server.ts')).not.toMatch(/petits_ruminants/);
  });
});
