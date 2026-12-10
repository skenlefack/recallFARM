/**
 * Parcours de demonstration du depot (packages/params/parcours/*.json, MP-PARC-07, D-17 P-5, P-9) : brouillons convertis de
 * docs/parcours/contenu/volaille.md et canin.md. Chacun :
 *  - passe la validation studio sans erreur dans la pile servie (global.core + filiere de sa speculation + pays.CM), hors
 *    marques `a_valider` ; en validation ou publication, SEULES les marques bloquent ;
 *  - garde la marque `a_valider` sur le document et sur chaque element (aucune mention « a valider » retiree) ;
 *  - ne porte aucune provenance (posee par le serveur a l import, SEC-PARC-23) ;
 *  - renseigne `difficulte` (D-17 P-13) et des bornes de demarrage dans les maxima -30 / +90 (D-17 P-12) ;
 *  - genere ses taches avec le moteur (§9.6) ;
 *  - donne le budget des contenus a 0,5 % pres (tests dores : bande ou portee de reference des contenus).
 * Les parcours sont parcourus par repertoire : aucun nom d'espece ni de parcours dans les regles (seulement dans les attendus
 * dores, qui citent les documents de contenu).
 */
import { readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import { defaultPacksDir, loadPacksFromDir } from '../../params/engine/packs-loader';
import { applyFarmAdjustments, budget, generateTasks } from '../../params/engine/parcours';
import { PackDoc } from '../../params/engine/types';
import { parcoursMarkers, validateParcours } from './parcours-validation';

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- JSON documents read from the repository

const dir = resolve(defaultPacksDir(), '../parcours');
const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
const docs: Array<[string, Obj]> = files.map((f) => [f, JSON.parse(readFileSync(join(dir, f), 'utf8'))]);
const packs = loadPacksFromDir();
const known = new Set(docs.map(([, d]) => d.code as string));
let mutated = 0;

/** Served stacks of a path: global packs, the filiere pack(s) declaring its speculation, each country pack. */
function stacksOf(doc: Obj) {
  const global = packs.filter((p) => p.level === 'global');
  const filiere = packs.filter((p) => p.level === 'filiere' && Array.isArray(p.speculations) && (p.speculations as string[]).includes(doc.speculation));
  return packs.filter((p) => p.level === 'pays').map((p: PackDoc) => ({ name: p.pack, packs: [...global, ...filiere, p] }));
}

describe('parcours de demonstration du depot (MP-PARC-07)', () => {
  it('quatre brouillons presents', () => {
    expect(files.length).toBe(4);
    expect(docs.every(([f, d]) => f === `${d.code}.json`)).toBe(true);
  });

  it.each(docs)('%s : validation studio sans erreur hors marques a_valider', (_f, doc) => {
    const stacks = stacksOf(doc);
    expect(stacks.length).toBeGreaterThan(0);
    const draft = validateParcours({ doc, purpose: 'brouillon', stacks, knownParcours: known });
    expect(draft.errors).toEqual([]);
    for (const purpose of ['validation', 'publication'] as const) {
      const r = validateParcours({ doc, purpose, stacks, knownParcours: known });
      expect(r.errors.length).toBeGreaterThan(0);
      expect(r.errors.filter((e) => e.code !== 'a_valider')).toEqual([]);
    }
    // Avertissements admis : maladie deja couverte par un protocole national, libelles anglais a completer.
    expect([...new Set(draft.warnings.map((w) => w.code))].filter((c) => !['deja_couverte', 'libelle_anglais_manquant'].includes(c))).toEqual([]);
  });

  it.each(docs)('%s : brouillon, toutes les marques a_valider gardees, aucune provenance', (_f, doc) => {
    expect(doc.version).toBe('0.1.0');
    expect(doc.level).toBe('global');
    const markers = parcoursMarkers(doc);
    expect(markers).toContain('');
    for (const name of ['phases', 'tasks', 'health_steps', 'feeding', 'biosecurity', 'kpis', 'alerts', 'params', 'budget_lines', 'milestones']) {
      for (const [i, el] of ((doc[name] as Obj[] | undefined) ?? []).entries()) expect([name, i, el.a_valider]).toEqual([name, i, true]);
    }
    expect(JSON.stringify(doc)).not.toContain('"provenance"');
  });

  it.each(docs)('%s : difficulte renseignee, bornes de demarrage dans les maxima de D-17 P-12', (_f, doc) => {
    expect(['facile', 'moyen', 'exigeant']).toContain(doc.difficulte);
    expect(doc.start_date_adjust.max_days_before).toBeLessThanOrEqual(30);
    expect(doc.start_date_adjust.max_days_after).toBeLessThanOrEqual(90);
  });

  it.each(docs)('%s : une etape d une maladie a protocole obligatoire de la pile ne peut pas devenir non critique', (_f, doc) => {
    const stacks = stacksOf(doc);
    const mandatory = new Set<string>();
    for (const s of stacks) {
      for (const o of s.packs.flatMap((p) => p.objects)) {
        if (o.kind === 'vaccination_protocol' && o.mandatory === true && o.species === doc.subject.species) {
          for (const st of (o.steps as Obj[]) ?? []) mandatory.add(st.disease);
          if ((o.recurring as Obj | undefined)?.disease) mandatory.add((o.recurring as Obj).disease);
        }
      }
    }
    const steps = ((doc.health_steps as Obj[]) ?? []).map((st, i) => [st, i] as const).filter(([st]) => mandatory.has(st.disease));
    for (const [, i] of steps) {
      const d = JSON.parse(JSON.stringify(doc));
      d.health_steps[i].critical = false;
      expect(validateParcours({ doc: d, purpose: 'brouillon', stacks }).errors.map((e) => e.code)).toContain('obligatoire_non_critique');
    }
    mutated += steps.length;
  });

  it('le controle precedent n est pas vide : au moins une etape obligatoire mutee', () => {
    expect(mutated).toBeGreaterThan(0);
  });

  it.each(docs)('%s : le moteur genere toutes les taches (defauts, sans ajustement)', (_f, doc) => {
    const adj = applyFarmAdjustments(doc, { currency: 'XAF', start_date: '2027-01-04' }, []);
    expect('ok' in adj && adj.ok === false).toBe(false);
    const g = generateTasks(doc, { start_date: '2027-01-04', start_day: -(doc.lead_days ?? 0) }, adj as never, [], { today: '2027-01-04', optional_statuses: [] });
    expect(g.ok).toBe(true);
    const n = (g as { occurrences: unknown[] }).occurrences.length;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(10000);
  });
});

/**
 * Tests dores (tolerance 0,5 %) : budgets previsionnels des documents de contenu, avec les valeurs par defaut du parcours.
 * volaille.md § 4.8 (1 000 poussins) et § 5.8 (1 000 poussins, 78 semaines) ; canin.md § 4.8 (une portee).
 */
const GOLDEN: Record<string, { count: number; cost: number; revenue: number; margin: number }> = {
  volaille_chair_45j: { count: 1000, cost: 2_619_250, revenue: 2_865_000, margin: 245_750 },
  volaille_pondeuse_78s: { count: 1000, cost: 19_410_000, revenue: 20_712_000, margin: 1_302_000 },
  chien_reproduction_portee: { count: 1, cost: 552_000, revenue: 750_000, margin: 198_000 },
};

describe('budgets dores des contenus (tolerance 0,5 %)', () => {
  const near = (got: number | null, want: number) => {
    expect(got).not.toBeNull();
    expect(Math.abs((got as number) - want)).toBeLessThanOrEqual(Math.abs(want) * 0.005);
  };
  it.each(Object.entries(GOLDEN))('%s', (code, want) => {
    const doc = docs.find(([, d]) => d.code === code)?.[1];
    expect(doc).toBeDefined();
    const adj = applyFarmAdjustments(doc, { currency: 'XAF', start_date: '2027-01-04' }, []) as { values: Record<string, unknown> };
    const b = budget(doc, adj.values, want.count, 'XAF') as { cost_minor: number | null; revenue_minor: number | null; margin_minor: number | null; missing: string[] };
    expect(b.missing).toEqual([]);
    near(b.cost_minor, want.cost);
    near(b.revenue_minor, want.revenue);
    near(b.margin_minor, want.margin);
  });
});

/** Fidelite aux contenus (revue C3) : ecarts sources par `conversion_mp07`, points releves par la revue. */
describe('fidelite des parcours aux contenus (revue C3)', () => {
  const doc = (code: string): Obj => docs.find(([, d]) => d.code === code)![1];
  const el = (d: Obj, list: string, code: string): Obj => (d[list] as Obj[]).find((x) => x.code === code)!;
  const param = (d: Obj, code: string): Obj => el(d, 'params', code);

  it.each(docs)('%s : source conversion_mp07 declaree et citee', (_f, d) => {
    expect((d.sources as Obj[]).some((s) => s.code === 'conversion_mp07')).toBe(true);
    expect(JSON.stringify({ ...d, sources: [] })).toContain('"conversion_mp07"');
  });

  it('poulet de chair : controle du delai d attente a age_vente_j - 3 (-2/+0), jeune a age_vente_j - 1 (sans tolerance), lavage -7/+3', () => {
    const d = doc('volaille_chair_45j');
    const ctrl = el(d, 'tasks', 'controle_delai_attente');
    expect([ctrl.day_param, ctrl.day_param_offset, ctrl.window, ctrl.field_sources?.day_param]).toEqual(['age_vente_j', -3, { before_days: 2, after_days: 0 }, undefined]);
    const fast = el(d, 'tasks', 'jeune_avant_vente');
    expect([fast.day_param, fast.day_param_offset, fast.window]).toEqual(['age_vente_j', -1, undefined]);
    // Q-PARC-MP07-03 levee : le controle suit la vente ajustee (vente a 35 -> controle a 32, avant la vente).
    for (const age of [35, 45]) {
      const adj = applyFarmAdjustments(d, { currency: 'XAF', start_date: '2027-01-04' }, [{ id: 'a1', type: 'param', code: 'age_vente_j', value: age, at: '2027-01-04T08:00:00Z' }]) as { values: Record<string, unknown>; accepted: string[] };
      expect(adj.accepted).toEqual(['a1']);
      const g = generateTasks(d, { start_date: '2027-01-04', start_day: -21 }, adj as never, [], { today: '2027-01-04', optional_statuses: [] }) as { occurrences: Array<{ code: string; day: number }> };
      const dayOf = (c: string) => g.occurrences.find((o) => o.code === c)!.day;
      expect([dayOf('controle_delai_attente'), dayOf('jeune_avant_vente'), dayOf('vente')]).toEqual([age - 3, age - 1, age]);
    }
    expect(el(d, 'tasks', 'lavage_desinfection').window).toEqual({ before_days: 7, after_days: 3 });
    // Pertes prevues : hypothese du contenu (estimation), bornes de conversion.
    expect([param(d, 'mortalite_cible_pct').sources, param(d, 'mortalite_cible_pct').field_sources]).toEqual([['estimation_redacteur'], { min: ['conversion_mp07'], max: ['conversion_mp07'] }]);
    // Marek : non critique (option du couvoir), choix source.
    expect([el(d, 'health_steps', 'marek_j0').critical, el(d, 'health_steps', 'marek_j0').field_sources.critical]).toEqual([false, ['conversion_mp07']]);
  });

  it('bornes de prix absentes des contenus : citees conversion_mp07', () => {
    for (const [code, p] of [['volaille_chair_45j', 'prix_soins_sujet'], ['volaille_pondeuse_78s', 'amortissement_cycle'], ['chien_reproduction_portee', 'prix_puce']]) {
      expect(param(doc(code), p).field_sources).toEqual({ by_currency: ['conversion_mp07'] });
    }
  });

  it('reproduction canine : fenbendazole quotidien de S0 + 40 a M0 + 2 (tache recurrente sanitaire)', () => {
    const d = doc('chien_reproduction_portee');
    const t = el(d, 'tasks', 'vermifuge_gestation');
    expect([t.every_days, t.from_day, t.to_day, t.sanitary]).toEqual([1, 52, 77, true]);
    expect((d.health_steps as Obj[]).some((s) => s.code === 'vermifuge_gestation')).toBe(false);
  });
});
