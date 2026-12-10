/**
 * Validation studio des parcours (ENGINES.md §9.14, MP-PARC-03) : bornes n (accepte) et n + 1 (refuse), un cas par regle.
 * Piles et parcours synthetiques aux codes neutres (espece_a, maladie_m...) : aucune espece ni maladie reelle ici, la regle
 * lit tout de la pile (D-17 P-12, revue v2 point 6). SEC-PARC-17, 19, 20, 22, 24, 26, 36, 41 ; D-17 P-12, P-13.
 */
import { readFileSync } from 'fs';
import { PackDoc } from '../../params/engine/types';
import { unsupportedKeywords } from './json-schema';
import { looksLikeEmail, looksLikePhone, parcoursLimitIssues, parcoursMarkers, removedMarkers, parcoursSchemaPath, PARCOURS_LIMITS, ParcoursStack, validateParcours, ParcoursValidationInput } from './parcours-validation';
import { canonicalJson } from '../../common/keys.service';

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- documents mutated by the tests

const core: PackDoc = {
  pack: 'global.core',
  version: '1.0.0',
  level: 'global',
  objects: [
    { kind: 'species_profile', code: 'espece_a' },
    { kind: 'species_profile', code: 'espece_b' },
    { kind: 'disease', code: 'maladie_m', species: ['espece_a'] },
    { kind: 'disease', code: 'maladie_n', species: ['espece_a'] },
    { kind: 'disease', code: 'maladie_b', species: ['espece_b'] },
    { kind: 'stock_item', code: 'intrant_x' },
    { kind: 'stock_item', code: 'antibio_y' },
    { kind: 'kpi', code: 'kpi_k', expr: '1' },
    { kind: 'checklist', code: 'liste_c' },
    { kind: 'currency', code: 'AAA' },
    { kind: 'currency', code: 'BBB' },
  ],
};
const filiere: PackDoc = { pack: 'filiere.a', version: '1.0.0', level: 'filiere', speculations: ['spec_a', 'alias_a'], objects: [{ kind: 'production_type', code: 'prod_a', species: 'espece_a' }] };
const protoObl = {
  kind: 'vaccination_protocol',
  code: 'proto_obl',
  species: 'espece_a',
  reference: 'birth_date',
  mandatory: true,
  steps: [
    { code: 'm1', disease: 'maladie_m', offset_days: 10 },
    { code: 'm2', disease: 'maladie_m', offset_days: 20 },
  ],
  recurring: { disease: 'maladie_m', every_days: 30, after_step: 'm2' },
};
const pays = (objects: Obj[] = [protoObl, { kind: 'stock_item', code: 'antibio_y', critical_antimicrobial: true }]): PackDoc => ({
  pack: 'pays.ZZ',
  version: '1.0.0',
  level: 'pays',
  currency: 'AAA',
  objects: objects as PackDoc['objects'],
});
const stacks = (p: PackDoc = pays()): ParcoursStack[] => [{ name: 'pays.ZZ', packs: [core, filiere, p] }];

const labels = ['p.titre', 'p.ph1', 'p.ph2', 'p.t1', 'p.s1', 'p.s2', 'p.prix'];
function base(): Obj {
  return {
    kind: 'parcours',
    code: 'parcours_a',
    version: '1.0.0',
    level: 'global',
    speculation: 'spec_a',
    production_type: 'prod_a',
    subject: { type: 'batch', species: 'espece_a' },
    title_key: 'p.titre',
    duration_days: 40,
    difficulte: 'moyen',
    phases: [
      { code: 'ph1', from_day: 0, to_day: 19, label_key: 'p.ph1', sources: ['src_a'] },
      { code: 'ph2', from_day: 20, to_day: 39, label_key: 'p.ph2', sources: ['src_a'] },
    ],
    tasks: [{ code: 't1', phase: 'ph1', day: 5, category: 'suivi', label_key: 'p.t1', sources: ['src_a'] }],
    health_steps: [
      { code: 's1', disease: 'maladie_m', offset_days: 10, label_key: 'p.s1', sources: ['src_a'] },
      { code: 's2', disease: 'maladie_m', offset_days: 20, label_key: 'p.s2', sources: ['src_a'] },
    ],
    params: [{ code: 'prix', type: 'money', by_currency: { AAA: { default: 100, min: 50, max: 200 } }, adjustable: true, label_key: 'p.prix', sources: ['src_a'] }],
    sources: [{ code: 'src_a', kind: 'fao', title: 'Guide technique', publisher: 'FAO', year: 2020, url: 'https://example.org/guide' }],
    override: { phases: { policy: 'verrouillee' }, tasks: { policy: 'ajout_seulement' }, health_steps: { policy: 'ajout_seulement' }, biosecurity: { policy: 'ajout_seulement' }, params: { policy: 'ajout_seulement' } },
    i18n: { fr: Object.fromEntries(labels.map((k) => [k, `Libelle ${k}`])), en: Object.fromEntries(labels.map((k) => [k, `Label ${k}`])) },
  };
}

const run = (doc: unknown, more: Partial<ParcoursValidationInput> = {}) => validateParcours({ doc, purpose: 'brouillon', stacks: stacks(), ...more });
const codes = (doc: unknown, more: Partial<ParcoursValidationInput> = {}) => run(doc, more).errors.map((e) => e.code);
const warns = (doc: unknown, more: Partial<ParcoursValidationInput> = {}) => run(doc, more).warnings.map((e) => e.code);
const withDoc = (f: (d: Obj) => void): Obj => {
  const d = base();
  f(d);
  return d;
};

describe('validateParcours : document nominal', () => {
  it('aucune erreur ; avertissement deja_couverte (protocole national), aucune marque', () => {
    const r = run(base());
    expect(r.errors).toEqual([]);
    expect([...new Set(r.warnings.map((w) => w.code))]).toEqual(['deja_couverte']);
    expect(r.markers).toEqual([]);
    expect(r.resolved).not.toBeNull();
  });

  it('document non objet -> not_object', () => {
    for (const d of [null, 3, 'x', []]) expect(codes(d)).toEqual(['not_object']);
  });

  it('le schema n emploie que des mots-cles connus du validateur', () => {
    expect(unsupportedKeywords(JSON.parse(readFileSync(parcoursSchemaPath(), 'utf8')))).toEqual([]);
  });
});

describe('SEC-PARC-20 : limites aux bornes n et n + 1', () => {
  it(`texte de ${PARCOURS_LIMITS.text_chars} caracteres accepte, ${PARCOURS_LIMITS.text_chars + 1} refuse`, () => {
    const at = (n: number) => withDoc((d) => (d.i18n.fr['p.titre'] = 'a'.repeat(n)));
    expect(codes(at(2000))).toEqual([]);
    // Fatal : rien d'autre n'est lu (ni motif du schema, ni recherche de donnees personnelles).
    expect(run(at(2001)).errors.map((e) => [e.path, e.code])).toEqual([['i18n.fr.p.titre', 'texte_trop_long']]);
    const key = withDoc((d) => (d.override['k'.repeat(2001)] = { policy: 'libre' }));
    expect(run(key).errors.map((e) => [e.path, e.code])).toEqual([['override', 'texte_trop_long']]);
  });

  it('ReDoS (revue B1) : texte de 250 000 caracteres termine par @ refuse en moins de 500 ms (seuil large : le texte est refuse avant toute expression reguliere)', () => {
    for (const where of ['i18n', 'source'] as const) {
      const d = withDoc((x) => (where === 'i18n' ? (x.i18n.fr['p.t1'] = `${'a'.repeat(250_000)}@`) : (x.sources[0].note = `${'a'.repeat(250_000)}@`)));
      const t0 = process.hrtime.bigint();
      const r = run(d);
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      expect(r.errors.map((e) => e.code)).toEqual(['texte_trop_long']);
      expect(ms).toBeLessThan(500);
    }
  });

  it('recherche de donnees personnelles lineaire : 10 fois plus de texte, au plus ~10 fois plus de temps (pas quadratique)', () => {
    // Mesure directe des deux fonctions (sans le reste de la validation), meilleure de 5 executions, textes hostiles.
    const hostile = (n: number) => [`${'a'.repeat(n - 1)}@`, 'a@'.repeat(n / 2), '1 '.repeat(n / 2), 'a.'.repeat(n / 2), `${'a@b.'.repeat(n / 4)}`];
    const best = (n: number) => {
      const texts = hostile(n);
      let min = Number.POSITIVE_INFINITY;
      for (let k = 0; k < 5; k++) {
        const t0 = process.hrtime.bigint();
        for (let r = 0; r < 20; r++) for (const t of texts) looksLikeEmail(t) || looksLikePhone(t);
        min = Math.min(min, Number(process.hrtime.bigint() - t0));
      }
      return min;
    };
    best(2000); // chauffe
    const ratio = best(20_000) / best(2000);
    // Lineaire : ~10 ; quadratique : ~100. Seuil large contre le bruit de la machine.
    expect(ratio).toBeLessThan(30);
    expect([looksLikeEmail('ecrire a eleveur@exemple.cm.'), looksLikePhone('appeler le 6 90 00 00 01'), looksLikeEmail('a@b'), looksLikePhone('2001/006')]).toEqual([true, true, false, false]);
  });

  const nest = (depth: number): Obj => {
    // root (1) > override (2) > x (3) > ... : depth containers in all.
    let v: Obj = { policy: 'libre' };
    for (let i = 3; i < depth; i++) v = { k: v };
    return v;
  };
  it('profondeur 8 acceptee, 9 refusee (fatale : rien d autre n est lu)', () => {
    const at = (n: number) => withDoc((d) => (d.override.x = nest(n)));
    expect(parcoursLimitIssues(at(8)).fatal).toEqual([]);
    const r = run(at(9));
    expect(r.errors.map((e) => e.code)).toEqual(['profondeur']);
    expect(r.resolved).toBeNull();
  });

  it('contenu canonique de 256 Kio accepte, 256 Kio + 1 octet refuse', () => {
    // Bourrage en textes de 2 000 caracteres au plus (un texte plus long serait refuse avant la taille).
    const padded = (bytes: number) => {
      const d = base();
      d.override.pad = [] as string[];
      const size = () => Buffer.byteLength(canonicalJson(d), 'utf8');
      while (size() < bytes) {
        const room = bytes - size() - (d.override.pad.length ? 3 : 2);
        if (room < 1) {
          d.override.pad[d.override.pad.length - 1] = d.override.pad[d.override.pad.length - 1].slice(0, -2);
          continue;
        }
        d.override.pad.push('a'.repeat(Math.min(PARCOURS_LIMITS.text_chars, room)));
      }
      expect(size()).toBe(bytes);
      return d;
    };
    expect(parcoursLimitIssues(padded(PARCOURS_LIMITS.canonical_bytes)).fatal).toEqual([]);
    expect(run(padded(PARCOURS_LIMITS.canonical_bytes + 1)).errors.map((e) => [e.path, e.code])).toEqual([['', 'taille']]);
  });

  it('nombre non fini refuse (fatal)', () => {
    expect(codes(withDoc((d) => (d.duration_days = Number.POSITIVE_INFINITY)))).toEqual(['nombre_invalide']);
  });

  const many = (n: number, make: (i: number) => Obj) => Array.from({ length: n }, (_, i) => make(i));
  it.each([
    ['tasks', 1000, (d: Obj, n: number) => (d.tasks = many(n, (i) => ({ code: `t_${i}`, phase: 'ph1', day: 5, category: 'suivi', label_key: 'p.t1', sources: ['src_a'] })))],
    ['health_steps', 200, (d: Obj, n: number) => (d.health_steps = many(n, (i) => ({ code: `s_${i}`, disease: 'maladie_n', offset_days: 5, label_key: 'p.s1', sources: ['src_a'] })))],
    ['params', 50, (d: Obj, n: number) => (d.params = many(n, (i) => ({ code: `p_${i}`, type: 'integer', default: 1, min: 0, max: 2, adjustable: true, label_key: 'p.prix', sources: ['src_a'] })))],
    ['phases', 60, (d: Obj, n: number) => {
      d.duration_days = n;
      d.tasks = [];
      d.phases = many(n, (i) => ({ code: `ph_${i}`, from_day: i, to_day: i, label_key: 'p.ph1', sources: ['src_a'] }));
    }],
    ['sources', 500, (d: Obj, n: number) => (d.sources = many(n, (i) => ({ code: i === 0 ? 'src_a' : `src_${i}`, kind: 'autre', title: 'Titre', publisher: 'Editeur', year: 2020 })))],
  ])('%s : %i accepte, un de plus refuse', (_name, n, fill) => {
    const at = (k: number) => withDoc((d) => fill(d, k));
    expect(codes(at(n as number))).toEqual([]);
    const pair = { tasks: 'tasks_invalid', health_steps: 'health_steps_invalid', params: 'params_invalid', phases: 'phases_invalid' }[_name as string];
    expect(run(at((n as number) + 1)).errors.map((e) => [e.path, e.code])).toEqual(pair ? [[_name, 'schema'], [_name, pair]] : [[_name, 'schema']]);
  });

  it('duree 3 650 jours acceptee, 3 651 refusee', () => {
    const at = (n: number) => withDoc((d) => (d.phases[1].to_day = n - 1) && (d.duration_days = n));
    expect(codes(at(3650))).toEqual([]);
    expect(run(at(3651)).errors.map((e) => [e.path, e.code])).toEqual([['duration_days', 'schema'], ['phases[1].to_day', 'schema'], ['duration_days', 'duration_invalid'], ['phases[1]', 'phase_bounds']]);
  });

  it('date de demarrage (D-17 P-12) : 30 / 90 acceptes, 31 et 91 refuses', () => {
    const at = (b: number, a: number) => withDoc((d) => (d.start_date_adjust = { max_days_before: b, max_days_after: a }));
    expect(codes(at(30, 90))).toEqual([]);
    expect(run(at(31, 90)).errors.map((e) => [e.path, e.code])).toEqual([['start_date_adjust.max_days_before', 'schema'], ['start_date_adjust', 'start_adjust_invalid']]);
    expect(run(at(30, 91)).errors.map((e) => [e.path, e.code])).toEqual([['start_date_adjust.max_days_after', 'schema'], ['start_date_adjust', 'start_adjust_invalid']]);
  });

  it('montant flottant refuse (unite mineure entiere)', () => {
    expect(run(withDoc((d) => (d.params[0].by_currency.AAA.default = 100.5))).errors.map((e) => [e.path, e.code])).toEqual([['params[0].by_currency.AAA.default', 'schema'], ['params[0]', 'param_money']]);
  });
});

describe('SEC-PARC-19 : cles interdites, expressions, URL', () => {
  it.each(['__proto__', 'constructor', 'prototype'])('cle %s refusee a toute profondeur', (k) => {
    const d = JSON.parse(JSON.stringify(base()).replace('"i18n":{', `"i18n":{"${k}":{"x":"y"},`));
    expect(codes(d)).toEqual(['cle_interdite']);
    const deep = JSON.parse(`{"a":{"${k}":1}}`);
    expect(codes(withDoc((x) => (x.override.z = deep)))).toEqual(['cle_interdite']);
  });

  it('expression (when) refusee : objets fermes, aucune expression dans un parcours', () => {
    const r = run(withDoc((d) => (d.tasks[0].when = 'process.exit()')));
    expect(r.errors).toEqual([expect.objectContaining({ path: 'tasks[0]', code: 'schema', message: 'champ non prevu : when' })]);
  });

  it.each(['javascript:alert(1)', 'http://example.org/x'])('URL de source %s refusee, https acceptee', (url) => {
    expect(codes(withDoc((d) => (d.sources[0].url = url)))).toEqual(['schema']);
  });
});

describe('politiques et moteur', () => {
  it.each(['phases', 'tasks', 'health_steps', 'biosecurity', 'params'])('parcours global sans politique sur %s -> politique_manquante', (k) => {
    const r = run(withDoc((d) => delete d.override[k]));
    expect(r.errors).toEqual([expect.objectContaining({ path: `override.${k}`, code: 'politique_manquante' })]);
  });

  it('copie org (complete) : politiques non exigees ; politique inconnue refusee', () => {
    expect(codes(withDoc((d) => (d.level = 'org') && (d.override = {})))).toEqual([]);
    expect(codes(withDoc((d) => (d.override.tasks = { policy: 'ouverte' })))).toEqual(['politique_inconnue']);
    expect(codes(withDoc((d) => (d.override.tasks = 'libre')))).toEqual(['politique_inconnue']);
  });

  it('erreurs de structure du moteur (§9.2) reprises avec leur code', () => {
    const r = run(withDoc((d) => (d.phases[1].from_day = 21)));
    expect(r.errors).toEqual([expect.objectContaining({ code: 'phase_gap', message: 'les phases doivent se suivre sans trou ni chevauchement' })]);
    expect(run(withDoc((d) => (d.tasks[0].day = 25))).errors.map((e) => e.message)).toEqual(['le jour de la tache sort de sa phase']);
  });

  it('SEC-PARC-26 : parametre sanitaire ajustable refuse (schema et moteur)', () => {
    const d = withDoc((x) => x.params.push({ code: 'dose', type: 'integer', default: 1, min: 1, max: 2, adjustable: true, sanitary: true, label_key: 'p.prix', sources: ['src_a'], field_sources: { default: ['src_a'], min: ['src_a'], max: ['src_a'] } }));
    expect(codes(d)).toEqual(expect.arrayContaining(['schema', 'param_sanitary_adjustable']));
  });

  it('D-17 P-13 : difficulte absente -> avertissement ; valeur hors liste -> erreur', () => {
    expect(warns(withDoc((d) => delete d.difficulte))).toContain('difficulte_absente');
    expect(warns(base())).not.toContain('difficulte_absente');
    expect(codes(withDoc((d) => (d.difficulte = 'difficile')))).toEqual(['schema']);
  });
});

describe('sources (P-5, SEC-PARC-22, 36)', () => {
  it('source citee inconnue, source d une valeur absente, valeur citee inconnue', () => {
    expect(codes(withDoc((d) => (d.tasks[0].sources = ['src_z'])))).toEqual(['source_inconnue']);
    expect(codes(withDoc((d) => (d.tasks[0].field_sources = { window: ['src_a'] })))).toEqual(['source_champ_inconnu']);
    expect(codes(withDoc((d) => (d.tasks[0].field_sources = { day: ['src_q'] })))).toEqual(['source_inconnue']);
    expect(codes(withDoc((d) => (d.tasks[0].field_sources = { day: ['src_a'] })))).toEqual([]);
  });

  it('valeur sanitaire (fenetre, delai d attente, limite de retard) sans source propre -> erreur', () => {
    const step = (f: Obj) => withDoc((d) => Object.assign(d.health_steps[0], f));
    expect(run(step({ window: { before_days: 0, after_days: 2 } })).errors).toEqual([expect.objectContaining({ path: 'health_steps[0].window', code: 'valeur_sanitaire_non_sourcee' })]);
    expect(codes(step({ withdrawal_meat_days: 7 }))).toEqual(['valeur_sanitaire_non_sourcee']);
    expect(codes(step({ late_limit_days: 3 }))).toEqual(['valeur_sanitaire_non_sourcee']);
    expect(codes(step({ window: { before_days: 0, after_days: 2 }, field_sources: { window: ['src_a'] } }))).toEqual([]);
    // « estimation » non validee : la marque a_valider la couvre (SEC-PARC-36).
    expect(codes(step({ withdrawal_meat_days: 7, a_valider: true }))).toEqual([]);
  });

  it('tache sanitaire et parametre sanitaire : memes regles ; tache non sanitaire libre', () => {
    expect(codes(withDoc((d) => Object.assign(d.tasks[0], { sanitary: true, window: { before_days: 1, after_days: 1 } })))).toEqual(['valeur_sanitaire_non_sourcee']);
    expect(codes(withDoc((d) => Object.assign(d.tasks[0], { window: { before_days: 1, after_days: 1 } })))).toEqual([]);
    const p = { code: 'dose', type: 'integer', default: 1, min: 1, max: 2, adjustable: false, sanitary: true, label_key: 'p.prix', sources: ['src_a'] };
    expect(codes(withDoc((d) => d.params.push(p)))).toEqual(['valeur_sanitaire_non_sourcee', 'valeur_sanitaire_non_sourcee', 'valeur_sanitaire_non_sourcee']);
    expect(codes(withDoc((d) => d.params.push({ ...p, field_sources: { default: ['src_a'], min: ['src_a'], max: ['src_a'] } })))).toEqual([]);
  });
});

describe('SEC-PARC-23, 24 : marques a_valider', () => {
  const marked = () => withDoc((d) => (d.a_valider = true) && (d.tasks[0].a_valider = true) && (d.health_steps[1].a_valider = true));
  const known = new Set<string>();
  it('listees avec liste et code ; bloquantes seulement pour la validation et la publication', () => {
    expect(parcoursMarkers(marked())).toEqual(['', 'tasks[0]', 'health_steps[1]']);
    expect(parcoursMarkers(null)).toEqual([]);
    expect(run(marked()).marked).toEqual([
      { path: '', list: null, code: null },
      { path: 'tasks[0]', list: 'tasks', code: 't1' },
      { path: 'health_steps[1]', list: 'health_steps', code: 's2' },
    ]);
    expect(codes(marked())).toEqual([]);
    expect(validateParcours({ doc: marked(), purpose: 'soumission', stacks: stacks() }).errors).toEqual([]);
    for (const purpose of ['validation', 'publication'] as const) {
      const r = validateParcours({ doc: marked(), purpose, stacks: stacks(), knownParcours: known });
      expect(r.errors.map((e) => [e.path, e.code])).toEqual([['', 'a_valider'], ['tasks[0]', 'a_valider'], ['health_steps[1]', 'a_valider']]);
    }
    expect(validateParcours({ doc: base(), purpose: 'publication', stacks: stacks(), knownParcours: known }).errors).toEqual([]);
  });

  it('validation et publication exigent la liste des parcours connus ; toute validation exige une pile', () => {
    for (const purpose of ['validation', 'publication'] as const) {
      expect(validateParcours({ doc: base(), purpose, stacks: stacks() }).errors.map((e) => [e.path, e.code])).toEqual([['', 'parcours_connus_absents']]);
    }
    expect(validateParcours({ doc: base(), purpose: 'brouillon', stacks: [] }).errors.map((e) => [e.path, e.code])).toEqual([['', 'pile_absente']]);
  });

  it('removedMarkers : marque levee comparee par code, jamais par index', () => {
    const prev = marked();
    // Rien de leve : identique, ou reordonne.
    expect(removedMarkers(prev, marked())).toEqual([]);
    const reordered = marked();
    reordered.health_steps.reverse();
    expect(removedMarkers(prev, reordered)).toEqual([]);
    // Marque levee sur un element garde : signalee par liste et code, meme apres reordonnancement.
    const lifted = marked();
    lifted.health_steps.reverse();
    delete lifted.health_steps[0].a_valider;
    expect(removedMarkers(prev, lifted)).toEqual([{ path: 'health_steps[1]', list: 'health_steps', code: 's2' }]);
    // Marque du document levee ; element supprime : pas une marque levee (c est une edition).
    const docLifted = marked();
    docLifted.a_valider = false;
    docLifted.tasks = [];
    expect(removedMarkers(prev, docLifted)).toEqual([{ path: '', list: null, code: null }]);
    // Valeurs illisibles : aucune exception ; element marque sans code compare par rang.
    expect(removedMarkers(null, prev)).toEqual([]);
    expect(removedMarkers(prev, null).map((m) => m.path)).toEqual(['']);
    const nocode = withDoc((d) => (d.tasks = [{ a_valider: true }]));
    expect(removedMarkers(nocode, withDoc((d) => (d.tasks = [{}])))).toEqual([{ path: 'tasks[0]', list: 'tasks', code: null }]);
  });
});

describe('references a la pile', () => {
  it.each([
    ['espece_inconnue', (d: Obj) => (d.subject.species = 'espece_z')],
    ['type_production_inconnu', (d: Obj) => (d.production_type = 'prod_z')],
    ['speculation_inconnue', (d: Obj) => (d.speculation = 'spec_z')],
    ['maladie_inconnue', (d: Obj) => (d.health_steps[0].disease = 'maladie_z')],
    ['intrant_inconnu', (d: Obj) => (d.health_steps[0].stock_item = 'intrant_z')],
    ['intrant_inconnu', (d: Obj) => (d.feeding = [{ code: 'r1', phase: 'ph1', stock_item: 'intrant_z', sources: ['src_a'] }])],
    ['indicateur_inconnu', (d: Obj) => (d.kpis = [{ code: 'k1', kpi: 'kpi_z', direction: 'max', target: 1, sources: ['src_a'] }])],
    ['checklist_inconnue', (d: Obj) => (d.biosecurity = [{ code: 'b1', checklist: 'liste_z', label_key: 'p.t1', sources: ['src_a'] }])],
    ['devise_inconnue', (d: Obj) => (d.params[0].by_currency.ZZZ = { default: 1, min: 0, max: 2 })],
  ])('%s', (code, f) => {
    expect(codes(withDoc(f))).toEqual([code]);
  });

  it('references connues acceptees (alias de speculation, intrant, indicateur, liste)', () => {
    const d = withDoc((x) => {
      x.speculation = 'alias_a';
      x.health_steps[0].stock_item = 'intrant_x';
      x.feeding = [{ code: 'r1', phase: 'ph1', stock_item: 'intrant_x', sources: ['src_a'] }];
      x.kpis = [{ code: 'k1', kpi: 'kpi_k', direction: 'max', target: 1, sources: ['src_a'] }];
      x.biosecurity = [{ code: 'b1', checklist: 'liste_c', label_key: 'p.t1', sources: ['src_a'] }];
    });
    expect(codes(d)).toEqual([]);
  });

  it('avertissements : maladie d une autre espece, devise du pays absente', () => {
    expect(warns(withDoc((d) => (d.health_steps[0].disease = 'maladie_b')))).toContain('maladie_autre_espece');
    expect(warns(withDoc((d) => (d.params[0].by_currency = { BBB: { default: 1, min: 0, max: 2 } })))).toContain('devise_pays_absente');
  });

  it('une pile irresolvable est une erreur, jamais une exception ; message avec le nom de la pile', () => {
    const broken = { ...core, objects: 5 } as unknown as PackDoc;
    expect(codes(base(), { stacks: [{ name: 'cassee', packs: [broken] }] })).toEqual(['pile_irresolvable']);
    expect(run(withDoc((d) => (d.production_type = 'prod_z'))).errors[0].message).toContain('pile pays.ZZ');
  });

  it('deux piles : une erreur commune n est rendue qu une fois par pile', () => {
    const two: ParcoursStack[] = [...stacks(), { name: 'pays.YY', packs: [core, filiere, pays()] }];
    const r = run(withDoc((d) => (d.production_type = 'prod_z')), { stacks: two });
    expect(r.errors.map((e) => e.message.slice(-14))).toEqual(['(pile pays.ZZ)', '(pile pays.YY)']);
  });
});

describe('SEC-PARC-22 : antimicrobien critique de la liste du pack pays', () => {
  it('programme dans une etape ou une ration -> erreur ; sans la liste du pays -> accepte', () => {
    const step = withDoc((d) => (d.health_steps[0].stock_item = 'antibio_y'));
    expect(codes(step)).toEqual(['antimicrobien_critique_preventif']);
    const feed = withDoc((d) => (d.feeding = [{ code: 'r1', phase: 'ph1', stock_item: 'antibio_y', sources: ['src_a'] }]));
    expect(codes(feed)).toEqual(['antimicrobien_critique_preventif']);
    expect(codes(step, { stacks: stacks(pays([protoObl])) })).toEqual([]);
  });
});

describe('D-17 P-12 : protocole mandatory du pays (aucune maladie nommee dans le code)', () => {
  it('etape d une maladie obligatoire declaree non critique -> erreur ; maladie non obligatoire -> libre', () => {
    expect(codes(withDoc((d) => (d.health_steps[0].critical = false)))).toEqual(['obligatoire_non_critique']);
    const other = withDoc((d) => d.health_steps.push({ code: 's9', disease: 'maladie_n', offset_days: 3, critical: false, label_key: 'p.s1', sources: ['src_a'] }));
    expect(codes(other)).toEqual([]);
  });

  it('intervalle du protocole : 10 jours accepte, 11 refuse', () => {
    expect(codes(withDoc((d) => (d.health_steps[1].offset_days = 20)))).toEqual([]);
    const r = run(withDoc((d) => (d.health_steps[1].offset_days = 21)));
    expect(r.errors).toEqual([expect.objectContaining({ path: 'health_steps[1].offset_days', code: 'obligatoire_espacee' })]);
  });

  it('recurrence du protocole (30 j) : 30 accepte, 31 refuse', () => {
    const at = (day: number) => withDoc((d) => d.health_steps.push({ code: 's3', disease: 'maladie_m', offset_days: day, label_key: 'p.s1', sources: ['src_a'] }));
    expect(codes(at(39))).toEqual(expect.not.arrayContaining(['obligatoire_espacee']));
    expect(codes(withDoc((d) => (d.duration_days = 60) && (d.phases[1].to_day = 59) && d.health_steps.push({ code: 's3', disease: 'maladie_m', offset_days: 50, label_key: 'p.s1', sources: ['src_a'] })))).toEqual([]);
    expect(codes(withDoc((d) => (d.duration_days = 60) && (d.phases[1].to_day = 59) && d.health_steps.push({ code: 's3', disease: 'maladie_m', offset_days: 51, label_key: 'p.s1', sources: ['src_a'] })))).toEqual(['obligatoire_espacee']);
  });

  it('protocole non applicable (autre type de production, non obligatoire) : aucune contrainte', () => {
    const spaced = withDoc((d) => (d.health_steps[1].offset_days = 35) && (d.health_steps[0].critical = false));
    expect(codes(spaced, { stacks: stacks(pays([{ ...protoObl, production_type: 'prod_z' }])) })).toEqual([]);
    expect(codes(spaced, { stacks: stacks(pays([{ ...protoObl, mandatory: false }])) })).toEqual([]);
    expect(codes(spaced, { stacks: stacks(pays([{ ...protoObl, species: 'espece_b' }])) })).toEqual([]);
  });

  it('contre la version servie : etape retiree, retardee, fenetre elargie, limite de retard relachee', () => {
    const served = withDoc((d) => Object.assign(d.health_steps[0], { window: { before_days: 0, after_days: 2 }, late_limit_days: 3, field_sources: { window: ['src_a'], late_limit_days: ['src_a'] } }));
    const next = (f: (d: Obj) => void) => {
      const d = JSON.parse(JSON.stringify(served));
      f(d);
      return codes(d, { served });
    };
    expect(next(() => undefined)).toEqual([]);
    expect(next((d) => d.health_steps.splice(0, 1))).toContain('obligatoire_retiree');
    expect(next((d) => (d.health_steps[0].offset_days = 11))).toEqual(['obligatoire_espacee']);
    // Avancer une etape est permis tant que l intervalle du protocole tient (9 -> 19 : 10 jours).
    expect(next((d) => (d.health_steps[0].offset_days = 9) && (d.health_steps[1].offset_days = 19))).toEqual([]);
    expect(next((d) => (d.health_steps[0].offset_days = 9))).toEqual(['obligatoire_espacee']);
    expect(next((d) => (d.health_steps[0].window.after_days = 3))).toEqual(['obligatoire_fenetre_elargie']);
    expect(next((d) => (d.health_steps[0].late_limit_days = 4))).toEqual(['obligatoire_fenetre_elargie']);
    expect(next((d) => delete d.health_steps[0].late_limit_days && delete d.health_steps[0].field_sources.late_limit_days)).toEqual(['obligatoire_fenetre_elargie']);
    // Une etape d une maladie non obligatoire peut etre retiree.
    const free = withDoc((d) => d.health_steps.push({ code: 's9', disease: 'maladie_n', offset_days: 3, label_key: 'p.s1', sources: ['src_a'] }));
    expect(codes(base(), { served: free })).toEqual([]);
  });
});

describe('surcharge org (§9.3, SEC-PARC-36, 41)', () => {
  const overlay = (f: (o: Obj) => void = () => undefined): Obj => {
    const o: Obj = { kind: 'parcours', code: 'parcours_a', version: '1.0.0', level: 'org', base: { code: 'parcours_a', version_range: '^1.0.0' } };
    f(o);
    return o;
  };
  it('surcharge sans effet acceptee ; resolu = global', () => {
    const r = run(overlay(), { global: base() });
    expect(r.errors).toEqual([]);
    expect(r.resolved?.code).toBe('parcours_a');
    expect(r.warnings.map((w) => w.code)).not.toContain('difficulte_absente');
  });

  it('etape sanitaire rendue non critique ou elargie -> surcharge_refusee (desserrement)', () => {
    const o = overlay((x) => (x.health_steps = [{ code: 's1', disease: 'maladie_m', offset_days: 10, critical: false, window: { before_days: 5, after_days: 5 }, label_key: 'p.s1', sources: ['src_a'], a_valider: true }]));
    const r = run(o, { global: base() });
    // B1 (resolution v2) : criticite abaissee et fenetre elargie restaurees par la resolution, chacune rejetee
    // (desserrement) ; le document resolu garde la criticite effective et la fenetre du global.
    expect(r.errors.map((e) => [e.path, e.code])).toEqual([
      ['health_steps.s1.critical', 'surcharge_refusee'],
      ['health_steps.s1.window', 'surcharge_refusee'],
    ]);
    const s1 = (r.resolved?.health_steps as Array<Record<string, unknown>>).find((s) => s.code === 's1')!;
    expect(s1.critical).not.toBe(false);
    expect(s1.window).toBeUndefined();
    expect(r.markers).toEqual(['health_steps[0]']);
  });

  it('verrou de Structure qui desserre ou vise un parametre inconnu -> erreur', () => {
    const g = withDoc((d) => d.params.push({ code: 'poids', type: 'integer', default: 10, min: 5, max: 20, adjustable: true, label_key: 'p.prix', sources: ['src_a'] }));
    expect(codes(overlay((o) => (o.param_locks = [{ code: 'poids', min: 6, max: 19 }])), { global: g })).toEqual([]);
    expect(codes(overlay((o) => (o.param_locks = [{ code: 'poids', min: 4 }])), { global: g })).toEqual(['surcharge_refusee']);
    expect(codes(overlay((o) => (o.param_locks = [{ code: 'inconnu_q', adjustable: false }])), { global: g })).toEqual(['surcharge_refusee']);
  });

  it('base absente ou invalide -> base_absente ; base plus servie -> avertissement', () => {
    expect(codes(overlay(), {})).toEqual(['base_absente']);
    expect(codes(overlay(), { global: withDoc((d) => (d.duration_days = 0)) })).toEqual(['base_absente']);
    expect(codes(overlay(), { global: JSON.parse('{"__proto__":{}}') })).toEqual(['base_absente']);
    const r = run(overlay((o) => (o.base.version_range = '^2.0.0')), { global: base() });
    expect(r.errors).toEqual([]);
    expect(r.warnings.map((w) => w.code)).toContain('base_non_servie');
  });
});

describe('libelles, donnees personnelles, rappels externes', () => {
  it('libelle absent en francais -> erreur ; en anglais -> un avertissement', () => {
    expect(codes(withDoc((d) => delete d.i18n.fr['p.t1']))).toEqual(['libelle_manquant']);
    expect(warns(withDoc((d) => delete d.i18n.en['p.t1']))).toContain('libelle_anglais_manquant');
    // Libelle fourni par la pile : accepte.
    const p = { ...pays(), i18n: { fr: { 'p.t1': 'Tache' }, en: { 'p.t1': 'Task' } } };
    expect(codes(withDoc((d) => delete d.i18n.fr['p.t1'] && delete d.i18n.en['p.t1']), { stacks: stacks(p) })).toEqual([]);
  });

  it('SEC-PARC-17 : texte qui ressemble a un telephone ou a un e-mail -> avertissement (URL ignorees)', () => {
    expect(warns(withDoc((d) => (d.i18n.fr['p.t1'] = 'Appeler le 6 90 00 00 01')))).toContain('donnee_personnelle');
    expect(warns(withDoc((d) => (d.i18n.fr['p.t1'] = 'Ecrire a eleveur@exemple.cm')))).toContain('donnee_personnelle');
    expect(warns(withDoc((d) => (d.sources[0].url = 'https://example.org/12345678901')))).not.toContain('donnee_personnelle');
    expect(warns(base())).not.toContain('donnee_personnelle');
  });

  it('D-17 P-12 : rappel externe tous les 2 jours -> avertissement de quota ; tous les 3 jours -> rien', () => {
    const at = (every: number) => withDoc((d) => (d.tasks[0] = { code: 't1', phase: 'ph1', every_days: every, category: 'suivi', reminder: { enabled: true, channel_class: 'externe' }, label_key: 'p.t1', sources: ['src_a'] }));
    expect(warns(at(2))).toContain('rappels_externes_frequents');
    expect(warns(at(3))).not.toContain('rappels_externes_frequents');
  });
});

describe('parcours enfants (jalons, ADR-023 point 12)', () => {
  const withChild = (milestone: string) =>
    withDoc((d) => {
      d.milestones = [{ code: 'naissance', day: 30, max_shift_days: 5, label_key: 'p.t1' }];
      d.child_parcours = [{ parcours: 'parcours_jeune', milestone, subject_type: 'batch' }];
    });
  it('jalon connu et parcours connu acceptes ; jalon inconnu, parcours inconnu refuses', () => {
    expect(codes(withChild('naissance'))).toEqual([]);
    expect(codes(withChild('sevrage'))).toEqual(['jalon_inconnu']);
    expect(codes(withChild('naissance'), { knownParcours: new Set(['parcours_jeune']) })).toEqual([]);
    expect(codes(withChild('naissance'), { knownParcours: new Set(['autre']) })).toEqual(['parcours_enfant_inconnu']);
  });
});

describe('day_param_offset (jour relatif a un parametre, ENGINES §9.2) : bornes n et n + 1', () => {
  // Parametre jour_p 10..18 ; tache en phase ph1 (0..19) : [10 + o, 18 + o] doit tenir dans la phase.
  const at = (offset: number, phase = true) =>
    withDoc((d) => {
      d.params.push({ code: 'jour_p', type: 'integer', default: 12, min: 10, max: 18, adjustable: true, label_key: 'p.prix', sources: ['src_a'] });
      d.tasks[0] = { code: 't1', ...(phase ? { phase: 'ph1' } : {}), day_param: 'jour_p', day_param_offset: offset, category: 'suivi', label_key: 'p.t1', sources: ['src_a'] };
    });
  const pairs = (d: Obj) => run(d).errors.map((e) => [e.path, e.code]);
  it('phase ph1 (0..19) : -10 et +1 acceptes ; -11 sort du parcours, +2 sort de la phase', () => {
    expect(pairs(at(-10))).toEqual([]);
    expect(pairs(at(1))).toEqual([]);
    expect(pairs(at(-11))).toEqual([['tasks[0].day_param', 'task_day_param_invalid']]);
    expect(pairs(at(2))).toEqual([['tasks[0].day_param', 'task_day_outside_phase']]);
  });
  it('sans phase, dans le parcours (0..39) : +21 accepte, +22 refuse', () => {
    expect(pairs(at(21, false))).toEqual([]);
    expect(pairs(at(22, false))).toEqual([['tasks[0].day_param', 'task_day_param_invalid']]);
  });
  it('sans day_param : refuse (schema et moteur)', () => {
    const d = withDoc((x) => (x.tasks[0].day_param_offset = -1));
    expect(run(d).errors.map((e) => e.code)).toEqual(expect.arrayContaining(['schema', 'task_schedule']));
  });
});
