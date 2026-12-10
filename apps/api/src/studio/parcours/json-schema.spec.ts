/**
 * Validateur JSON Schema du studio (sous-ensemble draft 2020-12) : refus des schemas qu'il ne sait pas appliquer fidelement,
 * et test croise avec le validateur des tests de contrat (tests/contract/payment-aggregators/lib/schema-validator.mjs) : memes
 * verdicts sur les schemas du depot et sur des documents mutes.
 */
import { execFileSync } from 'child_process';
import { readFileSync, readdirSync } from 'fs';
import { join, resolve } from 'path';
import { SchemaValidator, unsupportedKeywords } from './json-schema';

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- schemas and documents

const ROOT = resolve(__dirname, '../../../../..');
const read = (rel: string): Obj => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));

describe('SchemaValidator : schemas refuses au constructeur', () => {
  it.each([
    ['mot-cle inconnu', { type: 'object', unevaluatedItems: false }],
    ['items en tuple', { type: 'array', items: [{ type: 'string' }] }],
    ['sous-schema chaine', { not: 'x' }],
    ['properties non objet', { properties: [] }],
    ['allOf non liste', { allOf: {} }],
    ['motif invalide', { type: 'string', pattern: '(' }],
    ['$ref introuvable', { $ref: '#/$defs/absent' }],
    ['$ref externe', { $ref: 'autre.json#/x' }],
    ['cycle de $ref', { $defs: { a: { $ref: '#/$defs/b' }, b: { $ref: '#/$defs/a' } }, $ref: '#/$defs/a' }],
  ])('%s', (_n, schema) => {
    expect(() => new SchemaValidator(schema as Obj)).toThrow();
  });

  it('cycle par applicateur sans lecture de la valeur : erreur, jamais une boucle infinie', () => {
    // Detecte des le constructeur (essai a vide).
    expect(() => new SchemaValidator({ $defs: { a: { allOf: [{ $ref: '#/$defs/a' }] } }, $ref: '#/$defs/a' })).toThrow(/cyclique/);
    // Cycle qui n'apparait que pour certaines valeurs : erreur a l'execution, jamais une boucle infinie.
    const v = new SchemaValidator({ $defs: { a: { if: { type: 'integer' }, then: { allOf: [{ $ref: '#/$defs/a' }] } } }, $ref: '#/$defs/a' });
    expect(v.errors('x')).toEqual([]);
    expect(() => v.errors(1)).toThrow(/cyclique/);
  });

  it('recursion honnete (arbre) acceptee', () => {
    const v = new SchemaValidator({ $defs: { n: { type: 'object', properties: { c: { type: 'array', items: { $ref: '#/$defs/n' } } }, additionalProperties: false } }, $ref: '#/$defs/n' });
    expect(v.errors({ c: [{ c: [{ c: [] }] }] })).toEqual([]);
    expect(v.errors({ c: [{ x: 1 }] })).toEqual([{ path: 'c[0]', message: 'champ non prevu : x' }]);
  });

  it('booleens et unsupportedKeywords', () => {
    expect(new SchemaValidator({ properties: { a: false, b: true } }).errors({ a: 1, b: 2 })).toEqual([{ path: 'a', message: 'valeur interdite' }]);
    expect(unsupportedKeywords({ items: [1] })).toEqual(['/items (sous-schema ni objet ni booleen)']);
  });
});

describe('test croise avec le validateur des tests de contrat', () => {
  const schemas = [
    'packages/params/schemas/parcours.schema.json',
    'docs/contracts/schemas/pack-objet-suivi-taches.schema.json',
    'docs/contracts/schemas/pack-objet-prix-parcours.schema.json',
  ];
  const parcoursDir = join(ROOT, 'packages/params/parcours');
  const demo = readdirSync(parcoursDir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(parcoursDir, f), 'utf8')) as Obj);

  /** Documents mutes deterministes : une valeur remplacee a chaque fois (type faux, champ en trop, suppression). */
  function mutations(doc: Obj): unknown[] {
    const out: unknown[] = [doc];
    const keys = Object.keys(doc);
    keys.forEach((k, i) => {
      out.push({ ...doc, [k]: i % 2 ? 'x' : 12.5 });
      const { [k]: _gone, ...rest } = doc;
      out.push(rest);
    });
    out.push({ ...doc, intrus: true });
    if (Array.isArray(doc.tasks)) {
      doc.tasks.slice(0, 10).forEach((t: Obj, i: number) => {
        const tasks = doc.tasks.map((x: Obj) => ({ ...x }));
        tasks[i] = { ...t, day: 'J1', every_days: 3 };
        out.push({ ...doc, tasks });
      });
    }
    return out;
  }

  it('memes verdicts (valide ou non) sur chaque schema et chaque document mute', () => {
    const cases: Array<{ schema: string; docs: unknown[] }> = [
      { schema: schemas[0], docs: demo.flatMap(mutations) },
      { schema: schemas[1], docs: mutations({ kind: 'task_tracking_policy', code: 's', grave_delay_days: 7, reminders: { before_open_days: 1, at_close: true, after_close_days: 2, critical_reminders: true }, limits: { max_personal_tasks: 20, max_relances_per_task: 3, external_per_farm_day: 2, quiet_hours: { from: '20:00', to: '07:00' } }, recalc: 'preserver_realisees', reasons: ['autre'] }) },
      { schema: schemas[2], docs: mutations({ kind: 'parcours_prices', code: 'p', prices: { prix: 1 }, sources: ['Releve'] }) },
    ];
    const mine = cases.map((c) => {
      const v = new SchemaValidator(read(c.schema));
      return c.docs.map((d) => v.errors(d).length === 0);
    });
    const script = `
      import { readFileSync } from 'node:fs';
      import { makeValidator } from ${JSON.stringify(`file:///${join(ROOT, 'tests/contract/payment-aggregators/lib/schema-validator.mjs').replace(/\\/g, '/')}`)};
      const cases = JSON.parse(readFileSync(0, 'utf8'));
      const root = ${JSON.stringify(ROOT.replace(/\\/g, '/'))};
      const out = cases.map((c) => { const v = makeValidator(JSON.parse(readFileSync(root + '/' + c.schema, 'utf8'))); return c.docs.map((d) => v.errors(d).length === 0); });
      process.stdout.write(JSON.stringify(out));`;
    const theirs = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { input: JSON.stringify(cases), maxBuffer: 64 * 1024 * 1024 }).toString()) as boolean[][];
    expect(mine).toEqual(theirs);
    // Le test n'est pas vide : des documents valides et invalides dans chaque cas.
    for (const verdicts of mine) expect(new Set(verdicts)).toEqual(new Set([true, false]));
  }, 60_000);
});
