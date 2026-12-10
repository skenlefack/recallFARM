/**
 * Contrat Parcours (WEB-PARC-01) : le client type, les listes fermees et les textes de la console sont alignes sur
 * docs/contracts/parcours.openapi.json et packages/params/schemas/parcours.schema.json.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PARCOURS_ACTIONS, PARCOURS_STATUSES, parcoursApi, type ParcoursDocument } from './parcours';
import { setTransport } from './client';
import { PARC_EN, PARC_FR } from '../studio/parcours/i18n';

type Json = Record<string, unknown>;
const root = resolve(process.cwd(), '..', '..');
const openapi = JSON.parse(readFileSync(resolve(root, 'docs/contracts/parcours.openapi.json'), 'utf8')) as {
  info: { version: string };
  paths: Record<string, Record<string, Json>>;
  components: { schemas: Record<string, Json> };
  'x-transitions': { from: string; action: string; to: string }[];
};
const schema = JSON.parse(readFileSync(resolve(root, 'packages/params/schemas/parcours.schema.json'), 'utf8')) as { properties: Record<string, Json>; $defs: Record<string, Json> };
const defProps = (name: string) => Object.keys((schema.$defs[name].properties ?? {}) as Json).sort();

afterEach(() => setTransport(null));

describe('listes fermees du contrat', () => {
  it('statuts et actions = machine x-transitions', () => {
    const t = openapi['x-transitions'];
    const statuses = new Set<string>();
    t.forEach((x) => [x.from, x.to].forEach((s) => statuses.add(s)));
    expect([...PARCOURS_STATUSES].sort()).toEqual([...statuses].sort());
    expect([...PARCOURS_ACTIONS].sort()).toEqual([...new Set(t.map((x) => x.action))].sort());
    expect(((openapi.components.schemas.TransitionDto.properties as Json).action as Json).enum).toEqual(PARCOURS_ACTIONS);
  });

  it('enumerations du document : mesure, lien, gravite, operateurs, base de budget, nature de source, difficulte', () => {
    const e = (def: string, prop: string) => (((schema.$defs[def].properties as Json)[prop] as Json).enum as string[]).slice();
    expect(e('measure', 'type')).toEqual(['aucune', 'nombre', 'decimal', 'booleen', 'texte', 'photo']);
    expect(e('measure', 'link')).toEqual(['aucun', 'daily_log', 'health_event', 'weighing', 'stock_movement']);
    expect(e('alert', 'severity')).toEqual(['info', 'attention', 'critique']);
    expect(e('alert', 'op')).toEqual(['>', '>=', '<', '<=']);
    expect(e('budgetLine', 'basis')).toEqual(['sujet_initial', 'sujet_final', 'lot']);
    expect(e('source', 'kind')).toEqual(['fao', 'minepia', 'omsa', 'institut', 'fabricant', 'structure', 'autre']);
    expect((schema.properties.difficulte as Json).enum).toEqual(['facile', 'moyen', 'exigeant']);
    expect((schema.properties.upgrade as Json).enum).toEqual(['nouveaux_lots', 'proposee', 'imposee_sanitaire']);
  });
});

describe('types du document = schema parcours', () => {
  it('cles de premier niveau', () => {
    const typed = {
      kind: 1, code: 1, version: 1, level: 1, speculation: 1, production_type: 1, subject: 1, title_key: 1, summary_key: 1, duration_days: 1, difficulte: 1, lead_days: 1, anchor: 1,
      milestones: 1, child_parcours: 1, upgrade: 1, a_valider: 1, start_date_adjust: 1, allow_personal_tasks: 1, base: 1, derived_from: 1, param_locks: 1, phases: 1, tasks: 1,
      health_steps: 1, feeding: 1, biosecurity: 1, kpis: 1, alerts: 1, params: 1, budget_lines: 1, budget_loss_param: 1, sources: 1, override: 1, i18n: 1,
    };
    // milestones et child_parcours ne sont pas editees par la console (hors perimetre) : le type les ignore explicitement
    const known: Record<Exclude<keyof ParcoursDocument, never> | 'milestones' | 'child_parcours', number> = typed;
    expect(Object.keys(known).sort()).toEqual(Object.keys(schema.properties).sort());
  });

  it('elements de liste : tache, phase, etape sanitaire, parametre, ligne de budget, source', () => {
    expect(defProps('task')).toEqual(['a_valider', 'category', 'code', 'critical', 'day', 'day_param', 'day_param_offset', 'every_days', 'field_sources', 'from_day', 'label_key', 'late_limit_days', 'measure', 'phase', 'provenance', 'reminder', 'sanitary', 'sources', 'to_day', 'window', 'window_adjust']);
    expect(defProps('phase')).toEqual(['a_valider', 'code', 'field_sources', 'from_day', 'goal_key', 'label_key', 'provenance', 'sources', 'to_day']);
    expect(defProps('param')).toContain('by_currency');
    expect(defProps('money')).toEqual(['default', 'max', 'min']);
    expect(defProps('budgetLine')).toContain('quantity_param');
    expect(defProps('source')).toEqual(['code', 'kind', 'note', 'publisher', 'title', 'url', 'year']);
  });

  it('difficulte, marge indicative aux prix moyens du pays et validateur sans accord (D-17 P-13)', () => {
    const cat = openapi.components.schemas.CatalogueEntry.properties as Json;
    expect(Object.keys(cat)).toContain('difficulte');
    const prev = ((cat.budget_preview as Json).oneOf as Json[])[0];
    expect(prev.required).toEqual(['margin_per_subject', 'price_basis']);
    const att = (openapi.components.schemas.Attestation.properties as Json).validator_display as Json;
    expect(JSON.stringify(att.oneOf)).toContain('null');
  });

  it('les montants du contrat sont des entiers d unite mineure avec devise (Money)', () => {
    const m = openapi.components.schemas.Money;
    expect(m.required).toEqual(['amount_minor', 'currency']);
    expect(((m.properties as Json).amount_minor as Json).type).toBe('integer');
    expect(((schema.$defs.money.properties as Json).default as Json).type).toBe('integer');
  });
});

describe('pas, marques et pagination (revue)', () => {
  it('param.step : entier >= 1 (integer en unites, money en unite mineure, decimal en milliemes)', () => {
    const step = (schema.$defs.param.properties as Json).step as Json;
    expect(step.type).toBe('integer');
    expect(step.minimum).toBe(1);
    expect(String(step.description)).toMatch(/milliemes/);
    expect(String(step.description)).toMatch(/unite mineure/);
  });

  it('marques : MarkerRef {list, code}, `markers` est un compte, `marked` la liste, acknowledged_markers = tous | MarkerRef[]', () => {
    const S = openapi.components.schemas;
    const ref = S.MarkerRef.properties as Json;
    expect(Object.keys(ref).sort()).toEqual(['code', 'list']);
    const lists = ((ref.list as Json).oneOf as Json[])[0].enum as string[];
    expect(lists).toContain('milestones');
    expect(((S.ParcoursVersionView.properties as Json).markers as Json).type).toBe('integer');
    expect(Object.keys(S.ParcoursVersionView.properties as Json)).toContain('marked');
    expect(JSON.stringify((S.TransitionDto.properties as Json).acknowledged_markers)).toContain('MarkerRef');
  });

  it('les listes du contrat sont paginees (data + next_cursor)', () => {
    const op = openapi.paths['/v1/studio/parcours'].get as Json;
    expect(((op.parameters as Json[]).map((p) => p.name) as string[])).toContain('cursor');
    const h = openapi.paths['/v1/studio/parcours-versions/{versionId}/history'].get as Json;
    expect(JSON.stringify(h.responses)).toContain('next_cursor');
  });
});

describe('appels du client = chemins du contrat', () => {
  it('chaque appel de parcoursApi correspond a une operation du contrat', async () => {
    const seen: string[] = [];
    setTransport(async (method, url) => {
      seen.push(`${method} ${new URL(url, 'http://x').pathname}`);
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const id = '11111111-1111-4111-8111-111111111111';
    const doc = { kind: 'parcours', code: 'a', version: '0.1.0', level: 'global' } as ParcoursDocument;
    await Promise.all([
      parcoursApi.list(),
      parcoursApi.create({ id, level: 'global', mode: 'nouveau', code: 'a', title: 'abc' }),
      parcoursApi.get(id),
      parcoursApi.newVersion(id, { id }),
      parcoursApi.diff(id, '1.0.0', '1.1.0'),
      parcoursApi.version(id),
      parcoursApi.patch(id, { content: doc, expected_content_hash: 'a'.repeat(64) }),
      parcoursApi.remove(id),
      parcoursApi.validate(id),
      parcoursApi.transition(id, { action: 'soumettre', content_hash: 'a'.repeat(64) }),
      parcoursApi.history(id),
      parcoursApi.simulate(id, { start_date: '2026-01-01', today: '2026-01-02', count: 1, currency: 'EUR' }),
    ]);
    const ops = new Set(Object.entries(openapi.paths).flatMap(([p, v]) => Object.keys(v).map((m) => `${m.toUpperCase()} ${p.replace(/\{[^}]+\}/g, '[^/]+')}`)));
    for (const s of seen) {
      const [m, p] = s.split(' ');
      expect([...ops].some((o) => o.split(' ')[0] === m && new RegExp(`^${o.split(' ')[1]}$`).test(p)), s).toBe(true);
    }
    expect(seen).toHaveLength(12);
  });
});

describe('textes de la console (i18n)', () => {
  it('chaque cle francaise a son anglais, et reciproquement', () => {
    expect(Object.keys(PARC_EN).sort()).toEqual(Object.keys(PARC_FR).sort());
    for (const [k, v] of Object.entries(PARC_EN)) expect(v.trim(), k).not.toBe('');
    for (const k of Object.keys(PARC_FR)) {
      const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      expect(vars(PARC_EN[k]), k).toEqual(vars(PARC_FR[k]));
    }
  });

  it('toute cle parc.* utilisee dans le code existe (les cles composees sont verifiees par prefixe)', () => {
    const dir = resolve(root, 'apps/web/src/studio/parcours');
    const files: string[] = [];
    const walk = (d: string) =>
      readdirSync(d).forEach((n) => {
        const p = join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(n) && !/\.test\./.test(n) && n !== 'i18n.ts') files.push(p);
      });
    walk(dir);
    const missing: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/t\(\s*(['"`])(parc\.[a-zA-Z0-9_.${}-]+)\1/g)) {
        const key = m[2];
        if (key.includes('${')) {
          const prefix = key.slice(0, key.indexOf('${'));
          if (!Object.keys(PARC_FR).some((k) => k.startsWith(prefix))) missing.push(`${f}: ${key}`);
        } else if (!(key in PARC_FR)) missing.push(`${f}: ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('aucun « FCFA » ni code de devise dans les textes', () => {
    for (const v of [...Object.values(PARC_FR), ...Object.values(PARC_EN)]) expect(v).not.toMatch(/\bFCFA|F CFA|XAF|XOF\b/);
  });
});

describe('exemple de reference', () => {
  it('l exemple poulet_chair_45j ne porte que des cles connues du schema', () => {
    const ex = JSON.parse(readFileSync(resolve(root, 'packages/params/examples/parcours.poulet_chair_45j.json'), 'utf8')) as Json;
    for (const k of Object.keys(ex)) expect(Object.keys(schema.properties), k).toContain(k);
  });
});
