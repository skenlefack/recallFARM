import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ParamDoc, ParcoursDocument } from '../../api/parcours';
import type { Me } from '../../api/types';
import {
  budgetCurrencies,
  budgetPreview,
  canEditVersion,
  countToValidate,
  duplicatePhase,
  duplicateTask,
  isEditor,
  labelOf,
  lockViolations,
  moveItem,
  phaseProblems,
  parcoursRoles,
  safeSourceHost,
  sectionCounts,
  uniqueCode,
  withLabel,
} from './model';
import { citations } from './sections/Sources';
import { paramProblems } from './sections/ParamsBudget';
import { stats, toCsv } from './Simulation';
import { markersOf } from './Review';
import { checkDocument, diffDocuments } from '../../mocks/parcours';

const money = (d: number, min?: number, max?: number): ParamDoc['by_currency'] => ({ AAA: { default: d, min, max } });

function doc(): ParcoursDocument {
  return {
    kind: 'parcours',
    code: 'demo',
    version: '1.0.0',
    level: 'global',
    duration_days: 45,
    budget_loss_param: 'pertes',
    phases: [
      { code: 'debut', from_day: 0, to_day: 9, label_key: 'p.debut', sources: ['s1'], a_valider: true },
      { code: 'fin', from_day: 10, to_day: 44, label_key: 'p.fin', sources: ['s1'] },
    ],
    tasks: [
      { code: 'a', phase: 'debut', day: 1, category: 'x', label_key: 't.a', sources: ['s1'], a_valider: true },
      { code: 'b', phase: 'debut', day: 2, category: 'x', label_key: 't.b', sources: ['s1'] },
      { code: 'c', phase: 'fin', day: 20, category: 'x', label_key: 't.c', sources: ['s1'] },
    ],
    feeding: [{ code: 'r1', phase: 'debut', stock_item: 'stock', sources: ['s1'] }],
    params: [
      { code: 'pertes', type: 'decimal', default: 5, min: 0, max: 20, adjustable: true, label_key: 'x', sources: ['s1'] },
      { code: 'aliment_kg', type: 'decimal', default: 4.25, min: 3, max: 6, adjustable: false, label_key: 'x', sources: ['s1'] },
      { code: 'prix_pc', type: 'money', by_currency: money(500, 200, 1500), adjustable: true, label_key: 'x', sources: ['s1'] },
      { code: 'prix_kg', type: 'money', by_currency: money(425), adjustable: true, label_key: 'x', sources: ['s1'] },
      { code: 'prix_vente', type: 'money', by_currency: money(3000), adjustable: true, label_key: 'x', sources: ['s1'] },
    ],
    budget_lines: [
      { code: 'poussins', kind: 'cout', basis: 'sujet_initial', quantity: 1, price_param: 'prix_pc', label_key: 'b', sources: ['s1'] },
      { code: 'aliment', kind: 'cout', basis: 'sujet_initial', quantity_param: 'aliment_kg', price_param: 'prix_kg', label_key: 'b', sources: ['s1'] },
      { code: 'vente', kind: 'recette', basis: 'sujet_final', quantity: 1, price_param: 'prix_vente', label_key: 'b', sources: ['s1'] },
    ],
    sources: [{ code: 's1', kind: 'fao', title: 'Guide', publisher: 'FAO', year: 2020 }],
    i18n: { fr: { 'p.debut': 'Début', 't.a': 'Tâche A' }, en: { 't.a': 'Task A' } },
  };
}

describe('listes : ordre, codes, duplication', () => {
  it('moveItem echange deux voisins et ignore les bornes', () => {
    expect(moveItem(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b']);
    expect(moveItem(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
    expect(moveItem(['a'], 5, 1)).toEqual(['a']);
  });

  it('uniqueCode produit base_2, base_3 sans doublon', () => {
    expect(uniqueCode(['x'], 'x')).toBe('x_2');
    expect(uniqueCode(['x', 'x_2'], 'x')).toBe('x_3');
    expect(uniqueCode(['x_2'], 'x_2')).toBe('x_3');
  });

  it('duplicateTask insere la copie apres l original avec un nouveau code et son libelle', () => {
    const d = duplicateTask(doc(), 0);
    expect(d.tasks?.map((x) => x.code)).toEqual(['a', 'a_2', 'b', 'c']);
    expect(labelOf(d, d.tasks?.[1].label_key)).toBe('Tâche A');
    expect(d.tasks?.[1].a_valider).toBe(true);
    expect(d.tasks?.[0].label_key).not.toBe(d.tasks?.[1].label_key);
  });

  it('duplicatePhase copie la phase, ses taches et ses rations ; sources et marques « a valider » recopiees', () => {
    const d = duplicatePhase(doc(), 'debut');
    expect(d.phases?.map((p) => p.code)).toEqual(['debut', 'debut_2', 'fin']);
    const copy = d.phases?.[1];
    expect(copy?.a_valider).toBe(true);
    expect(copy?.sources).toEqual(['s1']);
    const moved = d.tasks?.filter((t) => t.phase === 'debut_2') ?? [];
    expect(moved.map((t) => t.code)).toEqual(['a_2', 'b_2']);
    expect(moved[0].a_valider).toBe(true);
    expect(moved[0].label_key).not.toBe('t.a');
    expect(labelOf(d, moved[0].label_key)).toBe('Tâche A');
    expect(labelOf(d, moved[0].label_key, 'en')).toBe('Task A');
    // les originaux restent a leur place
    expect(d.tasks?.filter((t) => t.phase === 'debut')).toHaveLength(2);
    expect(d.feeding?.filter((f) => f.phase === 'debut_2')).toHaveLength(1);
    expect(duplicatePhase(doc(), 'inconnue')).toEqual(doc());
  });

  it('withLabel refuse les cles interdites (SEC-PARC-19)', () => {
    const d = doc();
    expect(withLabel(d, 'fr', '__proto__', 'x')).toBe(d);
    expect(withLabel(d, 'constructor', 'k', 'x')).toBe(d);
    expect(labelOf(withLabel(d, 'fr', 'k', 'ok'), 'k')).toBe('ok');
    expect(labelOf(d, undefined)).toBe('');
    expect(labelOf(d, 'inconnue')).toBe('inconnue');
    expect(labelOf(d, 'constructor')).toBe('constructor'); // propriete heritee ignoree
    expect(labelOf(d, 't.a', 'en')).toBe('Task A');
  });
});

describe('compteurs et marques', () => {
  it('compte les points a valider par section et au total', () => {
    const c = sectionCounts(doc());
    expect(c.phases).toEqual({ n: 2, toValidate: 1 });
    expect(c.taches).toEqual({ n: 3, toValidate: 1 });
    expect(c.normes).toEqual({ n: 0, toValidate: 0 });
    expect(countToValidate(doc())).toBe(2);
    expect(markersOf(doc()).map((m) => m.ref)).toEqual([{ list: 'phases', code: 'debut' }, { list: 'tasks', code: 'a' }]);
    expect(markersOf({ ...doc(), a_valider: true })[0].ref).toEqual({ list: null, code: null });
    // jalons : listes et marques comme les autres elements ; la liste du serveur (`marked`) fait foi quand elle est donnee
    const withMs = { ...doc(), milestones: [{ code: 'jv', day: 45, max_shift_days: 3, label_key: 'm', sources: ['s1'], a_valider: true }] };
    expect(markersOf(withMs).map((m) => m.ref)).toContainEqual({ list: 'milestones', code: 'jv' });
    expect(markersOf(withMs)[2].section).toBe('jalons');
    expect(countToValidate(withMs)).toBe(3);
    expect(markersOf(doc(), [{ list: 'tasks', code: 'b' }]).map((m) => m.key)).toEqual(['tasks:b']);
    // resume lisible : libelles de champs, jamais de nom de cle brute
    expect(markersOf(doc())[1].summary).toBe('jour 1');
  });
});

describe('budget : entiers d unite mineure, jamais de flottant', () => {
  it('calcule charges, produits, marge et marge par sujet vendu avec la perte du parametre', () => {
    const b = budgetPreview(doc(), 'AAA', 1000);
    // poussins 1 000 x 500 ; aliment 1 000 x 4,25 x 425 = 1 806 250 ; 950 poulets vendus x 3 000
    expect(b.costs).toBe(500_000 + 1_806_250);
    expect(b.revenues).toBe(950 * 3000);
    expect(b.margin).toBe(950 * 3000 - 500_000 - 1_806_250);
    expect(Number.isInteger(b.margin)).toBe(true);
    expect(b.perSubject).toBe(Math.round((b.margin as number) / 1000));
    expect(b.missing).toEqual([]);
  });

  it('signale un prix manquant dans une devise et ne donne alors aucune marge par sujet', () => {
    const b = budgetPreview(doc(), 'BBB', 1000);
    expect(b.missing).toEqual(['poussins', 'aliment', 'vente']);
    expect(b.perSubject).toBeNull();
    expect(b.costs).toBeNull();
    expect(b.margin).toBeNull();
  });

  it('liste les devises des parametres montant, sans devise par defaut', () => {
    expect(budgetCurrencies(doc())).toEqual(['AAA']);
    expect(budgetCurrencies({ ...doc(), params: [] })).toEqual([]);
  });

  it('controle miroir : defaut hors bornes', () => {
    expect(paramProblems({ code: 'p', type: 'integer', default: 16, min: 6, max: 14, adjustable: true, label_key: 'x', sources: ['s1'] })).toMatch(/16.*6.*14/);
    expect(paramProblems({ code: 'p', type: 'integer', default: 10, min: 6, max: 14, adjustable: true, label_key: 'x', sources: ['s1'] })).toBeNull();
    expect(paramProblems({ code: 'p', type: 'money', by_currency: money(1), adjustable: true, label_key: 'x', sources: ['s1'] })).toBeNull();
  });
});

describe('verrous de Structure : on ne peut que resserrer', () => {
  const base: ParamDoc[] = [
    { code: 'age', type: 'integer', default: 45, min: 35, max: 56, adjustable: true, label_key: 'x', sources: ['s1'] },
    { code: 'fixe', type: 'integer', default: 5, min: 1, max: 9, adjustable: false, label_key: 'x', sources: ['s1'] },
    { code: 'prix', type: 'money', by_currency: money(500, 200, 1500), adjustable: true, label_key: 'x', sources: ['s1'] },
  ];
  it('accepte un resserrement et un verrou fixe', () => {
    expect(lockViolations(base, [{ code: 'age', min: 38, max: 45 }, { code: 'prix', min: 450, max: 600 }, { code: 'age', adjustable: false, value: 42 }])).toEqual([]);
  });
  it('refuse d elargir, de croiser les bornes, de lever un figement et un parametre inconnu', () => {
    const v = lockViolations(base, [{ code: 'age', max: 60 }, { code: 'age', min: 30 }, { code: 'age', min: 50, max: 40 }, { code: 'fixe', min: 2 }, { code: 'prix', max: 2000 }, { code: 'zzz', min: 1 }]);
    expect(v).toEqual([
      { code: 'age', reason: 'hors_bornes' },
      { code: 'age', reason: 'hors_bornes' },
      { code: 'age', reason: 'hors_bornes' },
      { code: 'fixe', reason: 'non_ajustable' },
      { code: 'prix', reason: 'hors_bornes' },
      { code: 'zzz', reason: 'inconnu' },
    ]);
  });
});

describe('droits et securite', () => {
  const me = (roles: string[], orgAdmin = false) => ({ id: 'u', platform_roles: roles, memberships: orgAdmin ? [{ organisation_id: 'o', organisation_name: 'O', role: 'admin' }] : [] }) as unknown as Me;
  it('derive les roles de la console depuis /me', () => {
    expect(parcoursRoles(me(['param_author']))).toMatchObject({ author: true, publisher: false });
    expect(parcoursRoles(me(['param_publisher']))).toMatchObject({ author: true, publisher: true });
    // « expert » n'est pas un role de plateforme (attestation active, connue du serveur)
    expect(parcoursRoles(me(['param_reviewer']))).toEqual({ author: false, publisher: false, platformAdmin: false, orgAdmin: false });
    expect(parcoursRoles(me(['platform_admin']))).toMatchObject({ author: false, platformAdmin: true });
    expect(parcoursRoles(me([], true)).orgAdmin).toBe(true);
    expect(parcoursRoles(undefined).author).toBe(false);
  });
  it('edition : brouillon et role d ecriture seulement', () => {
    const v = (status: 'brouillon' | 'publie', level: 'global' | 'org') => ({ status, content: { ...doc(), level } });
    expect(canEditVersion(v('brouillon', 'global'), me(['param_author']))).toBe(true);
    expect(canEditVersion(v('brouillon', 'global'), me(['param_reviewer']))).toBe(false);
    expect(canEditVersion(v('publie', 'global'), me(['param_author']))).toBe(false);
    expect(canEditVersion(v('brouillon', 'org'), me([], true))).toBe(true);
    expect(canEditVersion(v('brouillon', 'org'), me(['param_author']))).toBe(false);
  });
  it('un editeur ne valide ni ne publie sa propre version', () => {
    expect(isEditor({ author_id: 'a', editors: ['b'] }, 'b')).toBe(true);
    expect(isEditor({ author_id: 'a', editors: ['b'] }, 'a')).toBe(true);
    expect(isEditor({ author_id: 'a', editors: ['b'] }, 'c')).toBe(false);
    expect(isEditor({ author_id: null, editors: [] }, undefined)).toBe(false);
  });
  it('seules les adresses https sont des liens', () => {
    expect(safeSourceHost('https://www.fao.org/x')).toBe('www.fao.org');
    expect(safeSourceHost('http://www.fao.org/x')).toBeNull();
    expect(safeSourceHost('javascript:alert(1)')).toBeNull();
    expect(safeSourceHost('data:text/html,<b>')).toBeNull();
    expect(safeSourceHost('pas une url')).toBeNull();
    expect(safeSourceHost(undefined)).toBeNull();
  });
});

describe('autres fonctions pures de la console', () => {
  it('phases : chevauchement, fin avant debut, trou et depart different de -lead_days', () => {
    expect(phaseProblems(doc().phases ?? [])).toEqual([]);
    expect(phaseProblems([{ code: 'a', from_day: 0, to_day: 10 }, { code: 'b', from_day: 10, to_day: 20 }])).toEqual([{ kind: 'overlap', a: 'a', b: 'b' }]);
    expect(phaseProblems([{ code: 'a', from_day: 5, to_day: 1 }])).toEqual([{ kind: 'reversed', code: 'a', from: 5, to: 1 }]);
    expect(phaseProblems([{ code: 'a', from_day: 0, to_day: 10 }, { code: 'b', from_day: 14, to_day: 20 }])).toEqual([{ kind: 'gap', a: 'a', b: 'b', from: 11, to: 13 }]);
    expect(phaseProblems([{ code: 'a', from_day: 0, to_day: 10 }], 21)).toEqual([{ kind: 'start', code: 'a', from: 0, expected: -21 }]);
    expect(phaseProblems([{ code: 'a', from_day: -21, to_day: 10 }], 21)).toEqual([]);
  });
  it('sources : compte les citations avant suppression', () => {
    expect(citations(doc() as unknown as Record<string, unknown>, 's1')).toBeGreaterThan(5);
    expect(citations(doc() as unknown as Record<string, unknown>, 'rien')).toBe(0);
    // sources par valeur et jalons comptent aussi
    const d = doc();
    d.tasks![0].field_sources = { day: ['s2'] };
    d.milestones = [{ code: 'jv', day: 1, max_shift_days: 0, label_key: 'm', sources: ['s2'] }];
    expect(citations(d as unknown as Record<string, unknown>, 's2')).toBe(2);
  });
  it('simulation : statistiques et CSV protege contre les formules', () => {
    const occ = [
      { key: 'a#1', code: 'a', kind: 'tache', day: 0, due_date: '2026-01-01', window_start: '2026-01-01', window_end: '2026-01-02', status: 'realisee_dans_les_delais', critical: true, ajuste: false },
      { key: 'b#1', code: 'b', kind: 'tache', day: 0, due_date: '2026-01-02', window_start: '2026-01-01', window_end: '2026-01-02', status: 'realisee_hors_delais', critical: false, ajuste: false, ecart_jours: 3 },
      { key: 'c#1', code: 'c', kind: 'soin', day: 0, due_date: '2026-01-03', window_start: '2026-01-01', window_end: '2026-01-02', status: 'non_realisee', critical: true, ajuste: false },
    ] as const;
    const s = stats(occ as never);
    expect(s).toMatchObject({ total: 3, onTime: 0.5, lateAvg: 3, missedCritical: 1 });
    expect(stats([])).toMatchObject({ onTime: null, lateAvg: 0 });
    const csv = toCsv(occ as never, (o) => (o.code === 'a' ? '=HYPERLINK("x")' : o.code === 'b' ? '\t@cmd' : o.code === 'c' ? '\r+1' : o.code));
    expect(csv.split('\n')[1]).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv.split('\n')[2]).toContain("\"'\t@cmd\"");
    expect(csv).toContain("\"'\r+1\"");
    // en-tetes et oui/non traduits (pas de cles brutes)
    expect(csv.split('\n')[0]).toContain('Échéance');
    expect(csv.split('\n')[1]).toMatch(/"oui"$/);
    expect(csv.split('\n')[1]).toContain('Dans les délais');
  });
  it('moteur simule : phases contigues, defaut dans les bornes, source connue', () => {
    expect(checkDocument(doc()).valid).toBe(true);
    const bad = doc();
    bad.params![0].default = 99;
    bad.phases![1].from_day = 5;
    bad.tasks![0].sources = ['inconnue'];
    expect(checkDocument(bad).errors.map((e) => e.code).sort()).toEqual(['param_default_out_of_range', 'phase_chevauchement', 'source_inconnue']);
  });
  it('diff : resume par liste et drapeau sanitaire', () => {
    const a = doc();
    const b = doc();
    b.tasks = [...(b.tasks ?? []).slice(1), { code: 'n', phase: 'fin', day: 3, category: 'x', label_key: 'k', sources: ['s1'], critical: true }];
    b.params![0].max = 25;
    const d = diffDocuments(a, b);
    expect(d.summary.tasks).toEqual({ added: ['n'], removed: ['a'], changed: [] });
    expect(d.summary.params?.changed).toEqual(['pertes']);
    expect(d.sanitary_changed).toBe(true);
    expect(diffDocuments(a, a).operations).toEqual([]);
  });
});

describe('budget : vecteurs communs (ENGINES.md §9.10, packages/params/vectors/parcours.json, groupe budget)', () => {
  type Vec = { name: string; doc: string; patch?: Partial<ParcoursDocument>; currency: string; journal: unknown[]; count: number; expected: Record<string, unknown> };
  const vectors = JSON.parse(readFileSync(resolve(process.cwd(), '..', '..', 'packages/params/vectors/parcours.json'), 'utf8')) as { fixtures: Record<string, ParcoursDocument>; budget: Vec[] };

  const ok = vectors.budget.filter((v) => v.journal.length === 0);
  it('couvre les vecteurs sans journal d ajustements de la ferme', () => {
    expect(ok.length).toBeGreaterThanOrEqual(6);
  });
  for (const v of ok) {
    it(v.name, () => {
      const d = { ...vectors.fixtures[v.doc], ...(v.patch ?? {}) } as ParcoursDocument;
      const b = budgetPreview(d, v.currency, v.count);
      const e = v.expected as { ok?: boolean; error?: string; final_count?: number; missing?: string[]; cost_minor?: number | null; revenue_minor?: number | null; margin_minor?: number | null; margin_per_subject_minor?: number | null; lines?: { code: string; amount_minor: number | null; quantity_milli: number; base_count: number }[] };
      if (e.ok === false) {
        expect(b.error, JSON.stringify(e)).toBeDefined();
        if (e.error) expect(b.error).toBe(e.error);
        return;
      }
      expect(b.error).toBeUndefined();
      if (e.final_count !== undefined) expect(b.finalCount).toBe(e.final_count);
      if (e.missing !== undefined) expect(b.missing).toEqual(e.missing);
      if (e.cost_minor !== undefined) expect(b.costs).toBe(e.cost_minor);
      if (e.revenue_minor !== undefined) expect(b.revenues).toBe(e.revenue_minor);
      if (e.margin_minor !== undefined) expect(b.margin).toBe(e.margin_minor);
      if (e.margin_per_subject_minor !== undefined) expect(b.perSubject).toBe(e.margin_per_subject_minor);
      for (const l of e.lines ?? []) {
        const got = b.lines.find((x) => x.code === l.code);
        expect(got?.amountMinor).toBe(l.amount_minor);
        expect(got?.quantityMilli).toBe(l.quantity_milli);
        expect(got?.baseCount).toBe(l.base_count);
      }
    });
  }
});
