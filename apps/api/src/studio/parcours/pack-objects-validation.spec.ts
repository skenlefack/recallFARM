/**
 * Objets de pack du suivi des parcours : `task_tracking_policy` (D-17 P-12 quotas, SEC-PARC-37, 42) et `parcours_prices`
 * (D-17 P-13, contre-relecture v2 point 7). Bornes n / n + 1, regles de niveau, et parite avec les schemas de contrat
 * (docs/contracts/schemas/*.json, validateur draft 2020-12 du studio) : la regle ecrite a la main accepte et refuse les memes
 * documents que le contrat.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { SchemaValidator } from './json-schema';
import { taskTrackingPolicyIssues, TRACKING_QUOTAS } from './tracking-policy-validation';
import { parcoursPricesIssues, PricesContext } from './prices-validation';

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- documents mutated by the tests
const contract = (f: string) => new SchemaValidator(JSON.parse(readFileSync(resolve(__dirname, '../../../../../docs/contracts/schemas', f), 'utf8')));

const policy = (): Obj => ({
  kind: 'task_tracking_policy',
  code: 'suivi',
  optional_statuses: ['reportee'],
  grave_delay_days: 7,
  reminders: { before_open_days: 1, at_close: true, after_close_days: 2, critical_reminders: true, escalation: { after_close_days: 3, to: ['organisation'], critical_only: true }, reminder_plan: 'plan_a' },
  limits: { max_personal_tasks: 20, max_relances_per_task: 3, external_per_farm_day: 2, quiet_hours: { from: '20:00', to: '07:00' } },
  recalc: 'preserver_realisees',
  reasons: ['autre', 'meteo'],
});
const mutate = (f: (p: Obj) => void): Obj => {
  const p = policy();
  f(p);
  return p;
};
const pcodes = (p: unknown, level = 'global', upper: unknown = null) => taskTrackingPolicyIssues(p, level, upper).map((i) => i.code);

describe('task_tracking_policy : forme et quotas D-17 P-12', () => {
  it('politique nominale acceptee a chaque niveau permis ; filiere et ferme refusees', () => {
    for (const level of ['global', 'pays']) expect(taskTrackingPolicyIssues(policy(), level)).toEqual([]);
    expect(taskTrackingPolicyIssues(policy(), 'org', policy())).toEqual([]);
    // Niveau org sans politique superieure : erreur, jamais de saut silencieux des regles SEC-PARC-37.
    expect(taskTrackingPolicyIssues(policy(), 'org').map((i) => [i.path, i.code])).toEqual([['', 'politique_superieure_absente']]);
    for (const level of ['filiere', 'ferme']) expect(pcodes(policy(), level)).toEqual(['politique_suivi_invalide']);
  });

  it.each([
    ['external_per_farm_day', TRACKING_QUOTAS.external_per_farm_day],
    ['max_relances_per_task', TRACKING_QUOTAS.max_relances_per_task],
    ['max_personal_tasks', TRACKING_QUOTAS.max_personal_tasks],
  ])('%s : %i accepte, un de plus refuse', (k, n) => {
    expect(pcodes(mutate((p) => (p.limits[k] = n)))).toEqual([]);
    expect(pcodes(mutate((p) => (p.limits[k] = n + 1)))).toEqual(['politique_suivi_invalide']);
    expect(pcodes(mutate((p) => (p.limits[k] = -1)))).toEqual(['politique_suivi_invalide']);
  });

  it('heures calmes : plage non vide exigee', () => {
    expect(pcodes(mutate((p) => (p.limits.quiet_hours = { from: '07:00', to: '07:00' })))).toEqual(['quota_invalide']);
    expect(pcodes(mutate((p) => (p.limits.quiet_hours = { from: '24:00', to: '07:00' })))).toEqual(['politique_suivi_invalide']);
  });

  it('critical_reminders doit valoir true (SEC-PARC-37, 38)', () => {
    expect(pcodes(mutate((p) => (p.reminders.critical_reminders = false)))).toEqual(['politique_suivi_invalide']);
  });

  it('non objet ; champs manquants ou inconnus', () => {
    expect(pcodes(null)).toEqual(['politique_suivi_invalide']);
    expect(pcodes(mutate((p) => (p.extra = 1))).length).toBe(1);
    expect(pcodes(mutate((p) => delete p.reminders))).toEqual(['politique_suivi_invalide']);
    expect(pcodes(mutate((p) => delete p.limits))).toEqual(['politique_suivi_invalide']);
    expect(pcodes(mutate((p) => (p.limits.quiet_hours = 'nuit')))).toEqual(['politique_suivi_invalide']);
    expect(pcodes(mutate((p) => (p.reminders.escalation = true)))).toEqual(['politique_suivi_invalide']);
  });
});

describe('task_tracking_policy : niveau org contre le niveau superieur (SEC-PARC-37)', () => {
  const upper = policy();
  const org = (f: (p: Obj) => void) => pcodes(mutate(f), 'org', upper);
  it('identique ou plus frequent : accepte', () => {
    expect(org(() => undefined)).toEqual([]);
    expect(org((p) => (p.reminders.before_open_days = 3) && (p.reminders.after_close_days = 1))).toEqual([]);
    expect(org((p) => (p.limits.external_per_farm_day = 1))).toEqual([]);
  });
  it.each([
    ['rappel de fermeture retire', (p: Obj) => (p.reminders.at_close = false)],
    ['relance de retard retiree', (p: Obj) => (p.reminders.after_close_days = 0)],
    ['relance plus tardive', (p: Obj) => (p.reminders.after_close_days = 3)],
    ['ouverture plus tardive', (p: Obj) => (p.reminders.before_open_days = 0)],
    ['escalade retiree', (p: Obj) => delete p.reminders.escalation],
    ['moins de relances', (p: Obj) => (p.limits.max_relances_per_task = 2)],
    ['escalade plus tardive', (p: Obj) => (p.reminders.escalation.after_close_days = 4)],
    ['escalade reservee aux critiques', (p: Obj) => (p.reminders.escalation.critical_only = true)],
    ['destinataire d escalade retire', (p: Obj) => (p.reminders.escalation.to = ['veterinaire'])],
    ['quota externe a 0 (critiques sans rappel externe)', (p: Obj) => (p.limits.external_per_farm_day = 0)],
    ['heures calmes plus larges que 20 h - 7 h', (p: Obj) => (p.limits.quiet_hours = { from: '00:01', to: '23:59' })],
    ['heures calmes commencant plus tot', (p: Obj) => (p.limits.quiet_hours = { from: '19:59', to: '07:00' })],
    ['heures calmes finissant plus tard', (p: Obj) => (p.limits.quiet_hours = { from: '20:00', to: '07:01' })],
  ])('%s -> rappel_affaibli', (_n, f) => {
    const upperOpen = mutate((p) => (p.reminders.escalation.critical_only = false) && (p.reminders.escalation.to = ['organisation', 'veterinaire']));
    const f2 = (p: Obj) => {
      p.reminders.escalation.critical_only = false;
      p.reminders.escalation.to = ['organisation', 'veterinaire'];
      f(p);
    };
    expect(pcodes(mutate(f2), 'org', upperOpen)).toEqual(['rappel_affaibli']);
  });
  it('resserrer vers plus d information est accepte : escalade plus tot, plus de destinataires, heures calmes dans 20 h - 7 h, 1 SMS', () => {
    expect(org((p) => (p.reminders.escalation.after_close_days = 2) && (p.reminders.escalation.to = ['organisation', 'veterinaire']))).toEqual([]);
    expect(org((p) => (p.reminders.escalation.critical_only = false))).toEqual([]);
    expect(org((p) => (p.limits.quiet_hours = { from: '21:00', to: '06:00' }))).toEqual([]);
    expect(org((p) => (p.limits.quiet_hours = { from: '20:00', to: '07:00' }))).toEqual([]);
    expect(org((p) => (p.limits.external_per_farm_day = 1))).toEqual([]);
    expect(pcodes(mutate((p) => (p.limits.external_per_farm_day = 0)), 'org', mutate((p) => (p.limits.external_per_farm_day = 0)))).toEqual([]);
  });
  it('quota releve au-dessus du niveau superieur -> quota_invalide', () => {
    const lowUpper = mutate((p) => (p.limits.external_per_farm_day = 1) && (p.limits.max_personal_tasks = 10));
    expect(pcodes(policy(), 'org', lowUpper)).toEqual(['quota_invalide', 'quota_invalide']);
    expect(pcodes(policy(), 'pays', lowUpper)).toEqual([]);
  });
});

describe('task_tracking_policy : parite avec le schema de contrat', () => {
  const V = contract('pack-objet-suivi-taches.schema.json');
  const cases: Array<[string, Obj | null]> = [
    ['nominal', policy()],
    ['sans statut optionnel', mutate((p) => delete p.optional_statuses)],
    ['sans escalade', mutate((p) => delete p.reminders.escalation)],
    ['statut optionnel inconnu', mutate((p) => (p.optional_statuses = ['retardee']))],
    ['retard grave 0', mutate((p) => (p.grave_delay_days = 0))],
    ['retard grave 61', mutate((p) => (p.grave_delay_days = 61))],
    ['3 SMS', mutate((p) => (p.limits.external_per_farm_day = 3))],
    ['4 relances', mutate((p) => (p.limits.max_relances_per_task = 4))],
    ['201 taches personnelles', mutate((p) => (p.limits.max_personal_tasks = 201))],
    ['recalcul inconnu', mutate((p) => (p.recalc = 'tout'))],
    ['motif inconnu', mutate((p) => (p.reasons = ['caprice']))],
    ['motifs vides', mutate((p) => (p.reasons = []))],
    ['motifs en double', mutate((p) => (p.reasons = ['autre', 'autre']))],
    ['escalade vers inconnu', mutate((p) => (p.reminders.escalation.to = ['voisin']))],
    ['escalade sans critical_only', mutate((p) => delete p.reminders.escalation.critical_only)],
    ['critical_reminders false', mutate((p) => (p.reminders.critical_reminders = false))],
    ['heure invalide', mutate((p) => (p.limits.quiet_hours.from = '7h'))],
    ['00:00-00:00', mutate((p) => (p.limits.quiet_hours = { from: '00:00', to: '00:00' }))],
    ['champ en trop', mutate((p) => (p.limits.extra = 1))],
    ['code invalide', mutate((p) => (p.code = 'Suivi'))],
    ['plan invalide', mutate((p) => (p.reminders.reminder_plan = 'Plan A'))],
    ['override non objet', mutate((p) => (p.override = 1))],
    ['kind faux', mutate((p) => (p.kind = 'policy'))],
  ];
  it.each(cases)('%s : meme verdict que le contrat', (_n, p) => {
    expect(taskTrackingPolicyIssues(p, 'global').length === 0).toBe(V.errors(p).length === 0);
  });
  it('seule difference voulue : heures calmes vides (07:00-07:00) refusees par le studio seulement', () => {
    const p = mutate((x) => (x.limits.quiet_hours = { from: '07:00', to: '07:00' }));
    expect(V.errors(p)).toEqual([]);
    expect(pcodes(p)).toEqual(['quota_invalide']);
  });
});

describe('parcours_prices (prix moyens du pays)', () => {
  const parcours = new Map<string, unknown>([
    ['parcours_a', { params: [{ code: 'prix', type: 'money', by_currency: { AAA: { default: 100, min: 50, max: 200 } } }, { code: 'poids', type: 'integer', default: 1, min: 0, max: 2 }] }],
  ]);
  const ctx = (more: Partial<PricesContext> = {}): PricesContext => ({ level: 'pays', currency: 'AAA', parcours, ...more });
  const prices = (): Obj => ({ kind: 'parcours_prices', code: 'parcours_a', prices: { prix: 120 }, observed_on: '2026-11-30', sources: ['Releve des marches'] });
  const c = (o: unknown, more: Partial<PricesContext> = {}) => parcoursPricesIssues(o, ctx(more)).map((i) => i.code);

  it('nominal accepte ; bornes du parcours : min et max acceptes, min - 1 et max + 1 refuses', () => {
    expect(c(prices())).toEqual([]);
    for (const v of [50, 200]) expect(c({ ...prices(), prices: { prix: v } })).toEqual([]);
    for (const v of [49, 201]) expect(c({ ...prices(), prices: { prix: v } })).toEqual(['hors_bornes']);
  });
  it('pack pays seulement ; parcours inconnu ; parametre non money ; devise non prevue ; doublon', () => {
    expect(c(prices(), { level: 'org' })).toEqual(['niveau_interdit']);
    expect(c({ ...prices(), code: 'parcours_z' })).toEqual(['parcours_inconnu']);
    expect(c({ ...prices(), prices: { poids: 1 } })).toEqual(['parametre_inconnu']);
    expect(c({ ...prices(), prices: { autre: 1 } })).toEqual(['parametre_inconnu']);
    expect(c(prices(), { currency: 'BBB' })).toEqual(['devise_inconnue']);
    expect(c(prices(), { currency: undefined })).toEqual(['devise_inconnue']);
    expect(c(prices(), { siblings: ['parcours_a'] })).toEqual(['doublon']);
  });
  it('montant flottant ou negatif refuse ; forme', () => {
    expect(c({ ...prices(), prices: { prix: 120.5 } })).toEqual(['prix_parcours_invalide']);
    expect(c({ ...prices(), prices: { prix: -1 } })).toEqual(['prix_parcours_invalide', 'hors_bornes']);
    expect(c(null)).toEqual(['prix_parcours_invalide']);
    expect(c({ ...prices(), prices: {} })).toEqual(['prix_parcours_invalide']);
  });

  const V = contract('pack-objet-prix-parcours.schema.json');
  const cases: Array<[string, Obj]> = [
    ['nominal', prices()],
    ['sans date', (({ observed_on: _o, ...r }) => r)(prices())],
    ['date invalide', { ...prices(), observed_on: '30/11/2026' }],
    ['sans source', { ...prices(), sources: [] }],
    ['source courte', { ...prices(), sources: ['ab'] }],
    ['11 sources', { ...prices(), sources: Array.from({ length: 11 }, () => 'Source') }],
    ['prix flottant', { ...prices(), prices: { prix: 1.5 } }],
    ['cle invalide', { ...prices(), prices: { 'Prix-A': 1 } }],
    ['champ en trop', { ...prices(), extra: 1 }],
    ['kind faux', { ...prices(), kind: 'prices' }],
    ['override non objet', { ...prices(), override: [] }],
  ];
  it.each(cases)('%s : meme verdict de forme que le contrat', (_n, o) => {
    const shape = parcoursPricesIssues(o, ctx()).filter((i) => i.code === 'prix_parcours_invalide');
    expect(shape.length === 0).toBe(V.errors(o).length === 0);
  });
});
