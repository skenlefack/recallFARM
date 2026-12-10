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
  parcoursRoles,
  safeSourceHost,
  sectionCounts,
  uniqueCode,
  withLabel,
} from './model';
import { citations } from './sections/Sources';
import { phaseProblems } from './sections/Phases';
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
  });
});

describe('compteurs et marques', () => {
  it('compte les points a valider par section et au total', () => {
    const c = sectionCounts(doc());
    expect(c.phases).toEqual({ n: 2, toValidate: 1 });
    expect(c.taches).toEqual({ n: 3, toValidate: 1 });
    expect(c.normes).toEqual({ n: 0, toValidate: 0 });
    expect(countToValidate(doc())).toBe(2);
    expect(markersOf(doc()).map((m) => m.id)).toEqual(['phases[debut]', 'tasks[a]']);
    expect(markersOf({ ...doc(), a_valider: true })[0].id).toBe('version');
  });
});

describe('budget : entiers d unite mineure, jamais de flottant', () => {
  it('calcule charges, produits, marge et marge par sujet vendu avec la perte du parametre', () => {
    const b = budgetPreview(doc(), 'AAA', 1000);
    // poussins 1 000 x 500 ; aliment 1 000 x 4,25 x 425 = 1 806 250 ; 950 poulets vendus x 3 000
    expect(b.costs).toBe(500_000 + 1_806_250);
    expect(b.revenues).toBe(950 * 3000);
    expect(b.margin).toBe(b.revenues - b.costs);
    expect(Number.isInteger(b.margin)).toBe(true);
    expect(b.perSubject).toBe(Math.round(b.margin / 950));
    expect(b.missing).toEqual([]);
  });

  it('signale un prix manquant dans une devise et ne donne alors aucune marge par sujet', () => {
    const b = budgetPreview(doc(), 'BBB', 1000);
    expect(b.missing).toEqual(['poussins', 'aliment', 'vente']);
    expect(b.perSubject).toBeNull();
    expect(b.costs).toBe(0);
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
    expect(parcoursRoles(me(['param_author']))).toMatchObject({ author: true, publisher: false, expert: false });
    expect(parcoursRoles(me(['param_publisher']))).toMatchObject({ author: true, publisher: true });
    expect(parcoursRoles(me(['param_reviewer']))).toMatchObject({ expert: true, author: false });
    expect(parcoursRoles(me(['platform_admin']))).toMatchObject({ expert: false, author: false, platformAdmin: true });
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
  it('phases : detecte chevauchement et fin avant debut', () => {
    expect(phaseProblems(doc().phases ?? [])).toEqual([]);
    expect(phaseProblems([{ code: 'a', from_day: 0, to_day: 10, label_key: 'x', sources: ['s'] }, { code: 'b', from_day: 10, to_day: 20, label_key: 'x', sources: ['s'] }])).toEqual(['a / b']);
    expect(phaseProblems([{ code: 'a', from_day: 5, to_day: 1, label_key: 'x', sources: ['s'] }])).toHaveLength(1);
  });
  it('sources : compte les citations avant suppression', () => {
    expect(citations(doc() as unknown as Record<string, unknown>, 's1')).toBeGreaterThan(5);
    expect(citations(doc() as unknown as Record<string, unknown>, 'rien')).toBe(0);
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
    const csv = toCsv(occ as never, (o) => (o.code === 'a' ? '=HYPERLINK("x")' : o.code));
    expect(csv.split('\n')[1]).toContain(`"'=HYPERLINK(""x"")"`);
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
