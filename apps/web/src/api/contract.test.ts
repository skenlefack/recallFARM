/**
 * Tests de contrat (R-SPEC-10) : les types web utilises pour le forcage et les filieres sont alignes sur apps/api/openapi.json,
 * et aucune espece ni maladie n'est ecrite dans le code (garde-fou).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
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
  it('ForceRequestView : les cles du type web sont exactement celles de openapi.json', () => {
    // `satisfies Record<keyof ForceRequestView, ...>` : une cle ajoutee ou retiree au type ne compile plus sans cette liste
    const typed = { reason: 'string', subjects: 'object', requested_by: 'string|null', at: 'date-time' } satisfies Record<keyof ForceRequestView, string>;
    const s = schema('ForceRequestView');
    expect(keys(s.properties!)).toEqual(keys(typed));
    expect([...s.required!].sort()).toEqual(keys(typed));
    expect(s.properties!.requested_by.type).toEqual(['string', 'null']);
    expect(s.properties!.subjects.additionalProperties).toEqual({ type: 'integer' });
    expect(s.properties!.at.format).toBe('date-time');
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

  it('validation : le type web suit ce que renvoie studio.service.ts (openapi ne decrit pas encore la reponse de /validate)', () => {
    const typed = { valid: 1, errors: 1, warnings: 1, forcible: 1, forced_counts: 1 } satisfies Record<keyof ValidationResult, 1>;
    const post = doc.paths['/v1/studio/versions/{id}/validate'].post as { responses: Record<string, { content?: Record<string, { schema: Schema }> }> };
    const documented = post.responses['200'].content?.['application/json']?.schema;
    if (documented) {
      expect(keys(documented.properties!)).toEqual(keys(typed));
    } else {
      // pas de schema : la source du serveur fait foi (demande de contrat Studio_validate ouverte dans requests.md)
      const service = readFileSync(resolve(root, 'apps/api/src/studio/studio.service.ts'), 'utf8');
      const block = service.slice(service.indexOf('async validate('));
      const ret = block.slice(block.indexOf('return {'), block.indexOf('};', block.indexOf('return {')));
      for (const k of keys(typed)) expect(ret).toContain(k === 'valid' ? 'valid:' : k);
    }
  });
});

describe('aucune espece ni maladie dans le code (Q-PAR-SPEC-01)', () => {
  // Garde-fou, pas une preuve : il ne trouve que les mots de cette liste. Il lit TOUS les fichiers source (hors tests et hors
  // mocks) et ne retire que les commentaires entiers, jamais les chaines. Les fichiers listes ci-dessous sont les seuls a en
  // contenir : textes de presentation du site public, valeurs d'exemple, et le perimetre de Q-PAR-SPEC-02 (types de production
  // par defaut). Un nouveau fichier source qui nomme une espece ou une maladie fait echouer ce test.
  const WORDS = /\b(volaille|chien|chiens|porcin|porcins|bovin|lapin|petits_ruminants|newcastle|rage|ponte|chair|poulet|canin|pondeuses?)\b/i;
  // Exceptions par ligne : un fragment (ou une expression) que la ligne doit contenir, jamais un fichier entier.
  const LEGACY: Record<string, (string | RegExp)[]> = {
    'src/admin/pages/Exports.tsx': ['TEMPLATE_CSV'], // gabarit CSV d'import (exemple)
    'src/admin/pages/FarmDetail.tsx': ['Rage à jour', 'Rage expirée', 'Rage inconnue', 'Aucun animal enregistré', "production_type === 'ponte'"], // Q-PAR-SPEC-02
    'src/admin/pages/V2Pages.tsx': ['RecallFarm programme les rappels', 'Carte de la rage'], // texte de presentation de la V2
    'src/lib/format.ts': [/^\s+(volaille|chien|porcin|petits_ruminants|bovin|lapin): '/], // SPECULATION_LABEL : Q-PAR-SPEC-02 (Farms.tsx, FarmDetail.tsx)
    'src/lib/i18n-studio.ts': ["'entity.type.dog'"], // libelle du type d'entite `dog` du modele de donnees
    'src/pages/public/Home.tsx': ['NEWCASTLE', 'RAGE', '<span>ponte</span>', "'Volaille', 'Porcins'", 'Chiens : élevage', 'Newcastle', 'Professionnels canins', 'carte de la rage'], // site public
    'src/pages/public/Verify.tsx': ['const SPECIES: Record'], // site public
    'src/studio/Workspace.tsx': ["production_type: 'ponte'", "useState('ponte')", "['ponte', 'chair']"], // Q-PAR-SPEC-02
  };
  const strip = (s: string) =>
    s
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .filter((l) => !l.trim().startsWith('//'))
      .join('\n');
  const files = (dir: string, out: string[] = []): string[] => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) {
        if (name !== 'mocks' && name !== 'test') files(p, out);
      } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(p);
    }
    return out;
  };
  const src = resolve(root, 'apps/web/src');
  const allowed = (rel: string, line: string) => (LEGACY[rel] ?? []).some((x) => (typeof x === 'string' ? line.includes(x) : x.test(line)));
  const offending = files(src).flatMap((f) => {
    const rel = `src/${relative(src, f).split(sep).join('/')}`;
    return strip(readFileSync(f, 'utf8'))
      .split('\n')
      .filter((l) => WORDS.test(l) && !allowed(rel, l))
      .map((l) => `${rel}: ${l.trim().slice(0, 100)}`);
  });

  it('aucune ligne hors exceptions ne nomme une espece ou une maladie', () => {
    expect(offending).toEqual([]);
  });

  it('chaque exception sert encore (elle est retiree avec la ligne qu\'elle couvre)', () => {
    for (const [rel, list] of Object.entries(LEGACY)) {
      const lines = strip(readFileSync(resolve(root, 'apps/web', rel), 'utf8')).split('\n').filter((l) => WORDS.test(l));
      for (const x of list) expect(lines.some((l) => (typeof x === 'string' ? l.includes(x) : x.test(l))), `${rel} : ${String(x)}`).toBe(true);
    }
  });

  it('le detecteur reconnait un mot meme dans une chaine apres un commentaire de fin de ligne', () => {
    expect(WORDS.test(strip("const x = 1; // ok\nconst y = 'newcastle';"))).toBe(true);
    expect(WORDS.test(strip('// newcastle\n/* rage */\nconst z = 1;'))).toBe(false);
  });

  it('le serveur simule lit ses filieres des packs : plus de liste fermee ni de maladie par defaut', () => {
    const server = readFileSync(resolve(src, 'mocks/server.ts'), 'utf8');
    expect(server).not.toMatch(/petits_ruminants|'lapin'|'bovin'/);
    const dbSource = readFileSync(resolve(src, 'mocks/db.ts'), 'utf8');
    const from = dbSource.indexOf('export function dashboard');
    expect(from).toBeGreaterThan(0);
    const rest = dbSource.slice(from + 10);
    const next = rest.search(/\nexport /);
    expect(rest.slice(0, next > 0 ? next : undefined)).not.toMatch(WORDS);
  });

  it('Speculation est un texte, la liste fermee a disparu', () => {
    expect(readFileSync(resolve(src, 'api/types.ts'), 'utf8')).toMatch(/export type Speculation = string;/);
  });
});
