// Ecrit packages/params/vectors/parcours.json. Les attentes sont ecrites A LA MAIN (jamais calculees ici) ; le test
// tests/contract/parcours/vectors.contract.test.mjs les rejoue sur l'oracle.
import { writeFileSync } from 'node:fs';
const out = process.argv[2];
const S = ['src'];
const mini = {
  kind: 'parcours', code: 'mini', version: '1.0.0', level: 'global', speculation: 'spec_a', subject: { type: 'batch', species: 'esp_a' },
  title_key: 't', duration_days: 10, start_date_adjust: { max_days_before: 2, max_days_after: 3 },
  milestones: [{ code: 'm1', day: 5, max_shift_days: 3, label_key: 'm1' }],
  phases: [{ code: 'a', from_day: 0, to_day: 3, label_key: 'a', sources: S }, { code: 'b', from_day: 4, to_day: 9, label_key: 'b', sources: S }],
  tasks: [
    { code: 't_daily', phase: 'a', every_days: 1, category: 'hygiene', label_key: 'x', sources: S },
    { code: 't_j5', phase: 'b', day: 5, window: { before_days: 1, after_days: 2 }, window_adjust: { before_max: 2, after_max: 3 }, category: 'pesee', reminder: { enabled: true }, label_key: 'x', sources: S },
    { code: 't_crit', day: 3, window: { before_days: 0, after_days: 1 }, critical: true, category: 'biosecurite', label_key: 'x', sources: S },
    { code: 't_rec', every_days: 3, from_day: 2, to_day: 9, window: { before_days: 0, after_days: 1 }, late_limit_days: 2, category: 'alimentation', label_key: 'x', sources: S },
    { code: 't_param', day_param: 'p_day', category: 'economie', label_key: 'x', sources: S },
  ],
  health_steps: [{ code: 's1', disease: 'd1', offset_days: 4, window: { before_days: 0, after_days: 1 }, label_key: 'x', sources: S }],
  params: [
    { code: 'p_day', type: 'integer', default: 7, min: 6, max: 9, adjustable: true, label_key: 'x', sources: S },
    { code: 'p_dec', type: 'decimal', default: 2.5, min: 1, max: 5, adjustable: true, label_key: 'x', sources: S },
    { code: 'p_ch', type: 'choice', default: 'a', values: ['a', 'b'], adjustable: true, label_key: 'x', sources: S },
    { code: 'p_money', type: 'money', by_currency: { XAF: { default: 100, min: 50, max: 200 } }, adjustable: true, label_key: 'x', sources: S },
    { code: 'p_fixed', type: 'integer', default: 1, min: 0, max: 2, adjustable: false, label_key: 'x', sources: S },
    { code: 'p_loss', type: 'decimal', default: 10, min: 0, max: 50, adjustable: true, label_key: 'x', sources: S },
  ],
  kpis: [
    { code: 'k1', kpi: 'kx', direction: 'max', target: 5, tolerance_pct: 10, sources: S },
    { code: 'k2', kpi: 'ky', direction: 'min', curve: [{ day: 0, value: 10 }, { day: 4, value: 20 }, { day: 8, value: 40 }], tolerance_pct: 0, provisional: true, sources: S },
  ],
  alerts: [
    { code: 'a1', kpi: 'k1', op: '>', threshold: 6, severity: 'attention', phases: ['b'], sources: S },
    { code: 'a2', kpi: 'k2', op: '<', threshold_curve: [{ day: 0, value: 8 }, { day: 8, value: 32 }], severity: 'info', blocks: ['ventes'], sources: S },
  ],
  budget_lines: [
    { code: 'l1', kind: 'cout', basis: 'sujet_initial', quantity: 1.5, price_param: 'p_money', label_key: 'x', sources: S },
    { code: 'l2', kind: 'recette', basis: 'sujet_final', quantity_param: 'p_dec', price_param: 'p_money', label_key: 'x', sources: S },
  ],
  budget_loss_param: 'p_loss',
  sources: [{ code: 'src', kind: 'autre', title: 'source de test', publisher: 'test', year: 2026 }],
  override: {
    phases: { policy: 'verrouillee' }, tasks: { policy: 'ajout_seulement' }, 'tasks.critical': { policy: 'verrouillee' },
    'tasks.day': { policy: 'bornee', min_delta: -2, max_delta: 2 }, health_steps: { policy: 'ajout_seulement' },
    'health_steps.disease': { policy: 'verrouillee' }, params: { policy: 'ajout_seulement' }, 'params.min': { policy: 'verrouillee' }, 'params.max': { policy: 'verrouillee' },
  },
};
const policy = {
  kind: 'task_tracking_policy', code: 'suivi_test', optional_statuses: [], grave_delay_days: 2,
  reminders: { before_open_days: 1, at_close: true, after_close_days: 1, critical_reminders: true, escalation: { after_close_days: 2, to: ['organisation'], critical_only: true } },
  limits: { max_personal_tasks: 20, max_relances_per_task: 2, external_per_farm_day: 2, quiet_hours: { from: '20:00', to: '07:00' } },
  recalc: 'preserver_realisees', reasons: ['lot_vendu', 'meteo', 'autre'],
};
const E = { start_date: '2026-03-01', start_day: 0 };
const at = (h) => `2026-03-0${h}T08:00:00.000Z`;
const fait = (key, done, atv, snap) => ({ key, state: 'fait', done_date: done, at: atv, ...(snap ? { window_snapshot: snap } : {}) });

const V = {
  version: 2,
  note: "Moteur parcours (ENGINES.md §9, D-17 P-1 a P-12, ADR-023). Version 2 (revue des contrats v2) : chaque entree de realisation porte un `id` ; groupe `task_log_id`. Lu par apps/api/src/params/engine/parcours.spec.ts (TS) et apps/mobile/test/engines/parcours_test.dart (Dart) ; rejoue en CI sur l'oracle tests/contract/parcours/lib/parcours-oracle.mjs. Document d'un cas : `doc` = nom de fixture, `patch` = proprietes de premier niveau remplacees (null = retiree). `expected` : egalite profonde sur chaque cle presente ; `occurrences` compare la longueur et chaque objet attendu sur ses seules cles ; `by_key` compare les occurrences nommees sur leurs seules cles.",
  fixtures: { mini, policy },
  structure: [
    { name: 'mini valide', doc: 'mini', expected: [] },
    { name: 'pas un objet', doc: null, raw: [1], expected: [{ path: '', code: 'not_object' }] },
    { name: 'trou entre phases', doc: 'mini', patch: { phases: [{ code: 'a', from_day: 0, to_day: 3 }, { code: 'b', from_day: 5, to_day: 9 }] }, expected: [{ path: 'phases[1].from_day', code: 'phase_gap' }] },
    { name: 'derniere phase avant la fin de duree', doc: 'mini', patch: { duration_days: 12 }, expected: [{ path: 'phases', code: 'phase_end' }] },
    { name: 'tache a la fois ponctuelle et recurrente', doc: 'mini', patch: { tasks: [{ code: 'x', day: 1, every_days: 2, category: 'c' }] }, expected: [{ path: 'tasks[0]', code: 'task_schedule' }] },
    { name: 'jour hors de la phase de la tache', doc: 'mini', patch: { tasks: [{ code: 'x', phase: 'a', day: 5, category: 'c' }] }, expected: [{ path: 'tasks[0].day', code: 'task_day_outside_phase' }] },
    { name: 'code f_ reserve aux taches de la ferme', doc: 'mini', patch: { tasks: [{ code: 'f_x', day: 1, category: 'c' }] }, expected: [{ path: 'tasks[0].code', code: 'task_code_reserved' }] },
    { name: 'fenetre ajustable sur une tache critique (SEC-PARC-36)', doc: 'mini', patch: { tasks: [{ code: 'x', day: 1, critical: true, window_adjust: { before_max: 1, after_max: 1 }, category: 'c' }] }, expected: [{ path: 'tasks[0].window_adjust', code: 'task_window_adjust_forbidden' }] },
    { name: 'etape sanitaire au code deja pris par une tache', doc: 'mini', patch: { tasks: [{ code: 'dup', day: 1, category: 'c' }], health_steps: [{ code: 'dup', disease: 'd', offset_days: 1 }] }, expected: [{ path: 'health_steps[0].code', code: 'step_duplicate' }] },
    { name: 'parametre sanitaire ajustable (SEC-PARC-26)', doc: 'mini', patch: { tasks: [], budget_lines: [], budget_loss_param: null, params: [{ code: 'p', type: 'integer', default: 1, min: 0, max: 2, adjustable: true, sanitary: true }] }, expected: [{ path: 'params[0].adjustable', code: 'param_sanitary_adjustable' }] },
    { name: 'montant par defaut sous le minimum', doc: 'mini', patch: { tasks: [], budget_lines: [], budget_loss_param: null, params: [{ code: 'p', type: 'money', by_currency: { XAF: { default: 10, min: 50 } }, adjustable: true }] }, expected: [{ path: 'params[0]', code: 'param_money' }] },
    { name: 'alerte sur un indicateur inconnu', doc: 'mini', patch: { alerts: [{ code: 'a', kpi: 'zz', op: '>', threshold: 1, severity: 'info' }] }, expected: [{ path: 'alerts[0].kpi', code: 'alert_kpi_unknown' }] },
    { name: 'base sujet_final sans parametre de pertes', doc: 'mini', patch: { budget_loss_param: null }, expected: [{ path: 'budget_lines[1].basis', code: 'line_loss_missing' }] },
    { name: 'lead_days : la premiere phase doit commencer a -lead_days', doc: 'mini', patch: { lead_days: 3 }, expected: [{ path: 'phases[0].from_day', code: 'phase_gap' }] },
    { name: 'date de demarrage : au plus 30 jours avant (D-17 P-12)', doc: 'mini', patch: { start_date_adjust: { max_days_before: 31, max_days_after: 3 } }, expected: [{ path: 'start_date_adjust', code: 'start_adjust_invalid' }] },
    { name: 'MP03 day_param_offset : jour du parametre + ecart hors du parcours pour une valeur admise', doc: 'mini', patch: { tasks: [{ code: 'x', day_param: 'p_day', day_param_offset: -8, category: 'c' }] }, expected: [{ path: 'tasks[0].day_param', code: 'task_day_param_invalid' }] },
    { name: 'MP03 day_param_offset sans day_param : task_schedule', doc: 'mini', patch: { tasks: [{ code: 'x', day: 2, day_param_offset: 1, category: 'c' }] }, expected: [{ path: 'tasks[0]', code: 'task_schedule' }] },
    { name: 'MP03 etape avec offset_days ET day_param', doc: 'mini', patch: { health_steps: [{ code: 's2', disease: 'd2', offset_days: 3, day_param: 'p_day' }] }, expected: [{ path: 'health_steps[0].day_param', code: 'step_day_param_invalid' }] },
    { name: 'jalons dans un ordre non croissant', doc: 'mini', patch: { milestones: [{ code: 'm1', day: 5, max_shift_days: 3 }, { code: 'm2', day: 5, max_shift_days: 1 }] }, expected: [{ path: 'milestones[1].day', code: 'milestone_day_invalid' }] },
  ],
  phase: [
    { name: 'jour 0', doc: 'mini', enrollment: E, date: '2026-03-01', expected: { ok: true, day: 0, day0_date: '2026-03-01', status: 'en_cours', phase: 'a', phase_index: 0, day_in_phase: 0, days_left_in_phase: 3 } },
    { name: 'premier jour de la phase b', doc: 'mini', enrollment: E, date: '2026-03-05', expected: { ok: true, day: 4, status: 'en_cours', phase: 'b', phase_index: 1, day_in_phase: 0, days_left_in_phase: 5 } },
    { name: 'veille du demarrage', doc: 'mini', enrollment: E, date: '2026-02-28', expected: { ok: true, day: -1, status: 'avant', phase: null, day_in_phase: null } },
    { name: 'lendemain du dernier jour', doc: 'mini', enrollment: E, date: '2026-03-11', expected: { ok: true, day: 10, status: 'termine', phase: null } },
    { name: 'entree en cours de parcours (start_day 4)', doc: 'mini', enrollment: { start_date: '2026-03-10', start_day: 4 }, date: '2026-03-10', expected: { ok: true, day: 4, day0_date: '2026-03-06', status: 'en_cours', phase: 'b' } },
    { name: 'avant la date d entree meme si le jour est positif', doc: 'mini', enrollment: { start_date: '2026-03-10', start_day: 4 }, date: '2026-03-09', expected: { ok: true, day: 3, status: 'avant', phase: null } },
    { name: 'date impossible', doc: 'mini', enrollment: E, date: '2026-02-30', expected: { ok: false, error: 'invalid_date' } },
    { name: 'start_day hors duree', doc: 'mini', enrollment: { start_date: '2026-03-01', start_day: 10 }, date: '2026-03-01', expected: { ok: false, error: 'invalid_start_day' } },
    { name: 'annee bissextile', doc: 'mini', enrollment: { start_date: '2028-02-28', start_day: 0 }, date: '2028-03-01', expected: { ok: true, day: 2, phase: 'a' } },
  ],
  adjustments: [
    { name: 'journal vide : valeurs par defaut', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [], expected: { ok: true, values: { p_day: 7, p_dec: 2.5, p_ch: 'a', p_money: { amount_minor: 100, currency: 'XAF' }, p_fixed: 1, p_loss: 10 }, start_date: '2026-03-01', windows: {}, milestones: {}, personal_tasks: [], reminders_off: [], accepted: [], rejected: [], adjusted: { params: [], tasks: [], start_date: false } } },
    { name: 'parametre dans les bornes (max)', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'param', code: 'p_day', value: 9 }], expected: { accepted: ['a1'], rejected: [], adjusted: { params: ['p_day'], tasks: [], start_date: false } }, values: { p_day: 9 } },
    { name: 'max + 1 refuse en TS et en Dart (SEC-PARC-27, 28)', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'param', code: 'p_day', value: 10 }], expected: { accepted: [], rejected: [{ id: 'a1', reason: 'hors_bornes' }] }, values: { p_day: 7 } },
    { name: 'min - 1 refuse', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'param', code: 'p_day', value: 5 }], expected: { rejected: [{ id: 'a1', reason: 'hors_bornes' }] }, values: { p_day: 7 } },
    { name: 'parametre fige', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'param', code: 'p_fixed', value: 2 }], expected: { rejected: [{ id: 'a1', reason: 'non_ajustable' }] } },
    { name: 'parametre inconnu', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'param', code: 'zz', value: 1 }], expected: { rejected: [{ id: 'a1', reason: 'inconnu' }] } },
    { name: 'types : entier decimal, 4 decimales, texte', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'param', code: 'p_day', value: 7.5 }, { id: 'a2', type: 'param', code: 'p_dec', value: 2.0005 }, { id: 'a3', type: 'param', code: 'p_dec', value: '3' }, { id: 'a4', type: 'param', code: 'p_dec', value: 4.125 }], expected: { accepted: ['a4'], rejected: [{ id: 'a1', reason: 'type' }, { id: 'a2', reason: 'type' }, { id: 'a3', reason: 'type' }] }, values: { p_day: 7, p_dec: 4.125 } },
    { name: 'montants : autre devise, hors bornes, accepte', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'param', code: 'p_money', value: { amount_minor: 150, currency: 'XOF' } }, { id: 'a2', type: 'param', code: 'p_money', value: { amount_minor: 250, currency: 'XAF' } }, { id: 'a3', type: 'param', code: 'p_money', value: { amount_minor: 150, currency: 'XAF' } }, { id: 'a4', type: 'param', code: 'p_money', value: 150 }], expected: { accepted: ['a3'], rejected: [{ id: 'a1', reason: 'devise' }, { id: 'a2', reason: 'hors_bornes' }, { id: 'a4', reason: 'type' }] }, values: { p_money: { amount_minor: 150, currency: 'XAF' } } },
    { name: 'choix hors liste puis dans la liste', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'param', code: 'p_ch', value: 'c' }, { id: 'a2', type: 'param', code: 'p_ch', value: 'b' }], expected: { accepted: ['a2'], rejected: [{ id: 'a1', reason: 'hors_bornes' }] }, values: { p_ch: 'b' } },
    { name: 'devise de la ferme absente du parcours : prix nul', doc: 'mini', ctx: { currency: 'XOF', start_date: '2026-03-01' }, journal: [], values: { p_money: null } },
    { name: 'le dernier accepte l emporte, un refus ne change rien', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'param', code: 'p_day', value: 8 }, { id: 'a2', type: 'param', code: 'p_day', value: 12 }], expected: { accepted: ['a1'], rejected: [{ id: 'a2', reason: 'hors_bornes' }] }, values: { p_day: 8 } },
    { name: 'retour arriere d un ajustement (reversible, P-11.3)', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'param', code: 'p_day', value: 8 }, { id: 'a2', type: 'revert', target: 'a1' }, { id: 'a3', type: 'param', code: 'p_dec', value: 3 }], expected: { accepted: ['a1', 'a2', 'a3'], rejected: [], adjusted: { params: ['p_dec'], tasks: [], start_date: false } }, values: { p_day: 7, p_dec: 3 } },
    { name: 'retours arriere invalides : d un retour, inconnu, posterieur', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'param', code: 'p_day', value: 8 }, { id: 'a2', type: 'revert', target: 'a1' }, { id: 'a3', type: 'revert', target: 'a2' }, { id: 'a4', type: 'revert', target: 'zz' }, { id: 'a5', type: 'revert', target: 'a6' }, { id: 'a6', type: 'param', code: 'p_day', value: 9 }], expected: { accepted: ['a1', 'a2', 'a6'], rejected: [{ id: 'a3', reason: 'revert_invalide' }, { id: 'a4', reason: 'revert_invalide' }, { id: 'a5', reason: 'revert_invalide' }] }, values: { p_day: 9 } },
    { name: 'date de demarrage : +3 accepte, +4 refuse, -2 accepte', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'start_date', date: '2026-03-04', at: at(1) }, { id: 'a2', type: 'start_date', date: '2026-03-05', at: at(1) }, { id: 'a3', type: 'start_date', date: '2026-02-27', at: at(1) }], expected: { accepted: ['a1', 'a3'], rejected: [{ id: 'a2', reason: 'hors_bornes' }], start_date: '2026-02-27', adjusted: { params: [], tasks: [], start_date: true } } },
    { name: 'date de demarrage figee des la premiere realisation (D-17 P-12, SEC-PARC-39)', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01', first_realisation_at: '2026-03-01T09:00:00Z' }, journal: [{ id: 'a1', type: 'start_date', date: '2026-03-02', at: '2026-03-01T08:59:59.999Z' }, { id: 'a2', type: 'start_date', date: '2026-03-03', at: '2026-03-01T09:00:00.000Z' }], expected: { accepted: ['a1'], rejected: [{ id: 'a2', reason: 'fige' }], start_date: '2026-03-02' } },
    { name: 'date de demarrage non ouverte par le parcours', doc: 'mini', patch: { start_date_adjust: null }, ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'start_date', date: '2026-03-02', at: at(1) }], expected: { rejected: [{ id: 'a1', reason: 'non_ajustable' }], start_date: '2026-03-01' } },
    { name: 'fenetre : dans les bornes, hors bornes, tache critique, soin, sans window_adjust', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'task_window', task: 't_j5', before_days: 2, after_days: 3, at: at(1) }, { id: 'a2', type: 'task_window', task: 't_j5', before_days: 3, after_days: 0, at: at(1) }, { id: 'a3', type: 'task_window', task: 't_crit', before_days: 0, after_days: 2, at: at(1) }, { id: 'a4', type: 'task_window', task: 's1', before_days: 0, after_days: 2, at: at(1) }, { id: 'a5', type: 'task_window', task: 't_daily', before_days: 0, after_days: 1, at: at(1) }], expected: { accepted: ['a1'], rejected: [{ id: 'a2', reason: 'hors_bornes' }, { id: 'a3', reason: 'non_ajustable' }, { id: 'a4', reason: 'non_ajustable' }, { id: 'a5', reason: 'non_ajustable' }], windows: { t_j5: { before_days: 2, after_days: 3 } } } },
    { name: 'taches personnelles : ajout, code invalide, doublon, plafond, jour hors duree', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01', max_personal_tasks: 2 }, journal: [{ id: 'a1', type: 'task_add', task: { code: 'f_arroser', label: 'Arroser le jardin', day: 2 } }, { id: 'a2', type: 'task_add', task: { code: 'arroser', label: 'x', day: 2 } }, { id: 'a3', type: 'task_add', task: { code: 'f_arroser', label: 'x', day: 3 } }, { id: 'a4', type: 'task_add', task: { code: 'f_b', label: 'x', day: 10 } }, { id: 'a5', type: 'task_add', task: { code: 'f_c', label: 'x', every_days: 2 } }, { id: 'a6', type: 'task_add', task: { code: 'f_d', label: 'x', day: 1 } }], expected: { accepted: ['a1', 'a5'], rejected: [{ id: 'a2', reason: 'type' }, { id: 'a3', reason: 'doublon' }, { id: 'a4', reason: 'hors_bornes' }, { id: 'a6', reason: 'limite' }], personal_tasks: [{ code: 'f_arroser', label: 'Arroser le jardin', day: 2, window: { before_days: 0, after_days: 0 }, category: 'autre' }, { code: 'f_c', label: 'x', every_days: 2, from_day: 0, to_day: 9, window: { before_days: 0, after_days: 0 }, category: 'autre' }] } },
    { name: 'rappels : couper un rappel ouvert, refus sur critique et sans rappel, retrait d une tache du parcours', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'reminder_off', task: 't_j5' }, { id: 'a2', type: 'reminder_off', task: 't_crit' }, { id: 'a3', type: 'reminder_off', task: 't_daily' }, { id: 'a4', type: 'task_remove', code: 't_j5' }], expected: { accepted: ['a1'], rejected: [{ id: 'a2', reason: 'non_ajustable' }, { id: 'a3', reason: 'non_ajustable' }, { id: 'a4', reason: 'non_ajustable' }], reminders_off: ['t_j5'] } },
    { name: 'parametre verrouille par la Structure (SEC-PARC-41)', doc: 'mini', patch: { params: [{ code: 'p_day', type: 'integer', default: 8, min: 6, max: 9, adjustable: false, locked_by_org: true }, { code: 'p_dec', type: 'decimal', default: 2.5, min: 1, max: 5, adjustable: true }, { code: 'p_money', type: 'money', by_currency: { XAF: { default: 100 } }, adjustable: true }, { code: 'p_loss', type: 'decimal', default: 10, min: 0, max: 50, adjustable: true }] }, ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'param', code: 'p_day', value: 7 }], expected: { rejected: [{ id: 'a1', reason: 'verrouille_structure' }] }, values: { p_day: 8 } },
    { name: 'jalon : decalage dans la borne, hors borne, inconnu', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'milestone', code: 'm1', date: '2026-03-08', at: '2026-03-08T08:00:00Z' }, { id: 'a2', type: 'milestone', code: 'm1', date: '2026-03-10', at: '2026-03-10T08:00:00Z' }, { id: 'a3', type: 'milestone', code: 'zz', date: '2026-03-08', at: '2026-03-08T08:00:00Z' }], expected: { accepted: ['a1'], rejected: [{ id: 'a2', reason: 'hors_bornes' }, { id: 'a3', reason: 'inconnu' }], milestones: { m1: '2026-03-08' } } },
    { name: 'entree sans identifiant, type inconnu', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ type: 'param', code: 'p_day', value: 8 }, { id: 'a2', type: 'zz' }], expected: { accepted: [], rejected: [{ id: '#0', reason: 'id_invalide' }, { id: 'a2', reason: 'type_inconnu' }] } },
    // Revue du moteur TS (B1, A1, A5, A6)
    { name: 'moteur B1 sous P-14 : elargissement d une fenetre close puis decalage : tous deux acceptes (la generation ne rouvre rien)', doc: 'mini', patch: { tasks: [{ code: 't', day: 2, window: { before_days: 0, after_days: 0 }, window_adjust: { before_max: 0, after_max: 5 }, category: 'c' }], health_steps: [], start_date_adjust: { max_days_before: 5, max_days_after: 10 } }, ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'w', type: 'task_window', task: 't', before_days: 0, after_days: 5, at: '2026-03-05T08:00:00Z' }, { id: 's', type: 'start_date', date: '2026-03-04', at: '2026-03-05T08:00:00Z' }], expected: { accepted: ['w', 's'], rejected: [], start_date: '2026-03-04' } },
    { name: 'moteur B1 variante sous P-14 : tache personnelle close retiree, decalage accepte, retour arriere du retrait', doc: 'mini', patch: { tasks: [], health_steps: [], start_date_adjust: { max_days_before: 5, max_days_after: 10 } }, ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a', type: 'task_add', task: { code: 'f_x', label: 'X', day: 1 } }, { id: 'r', type: 'task_remove', code: 'f_x' }, { id: 's', type: 'start_date', date: '2026-03-04', at: '2026-03-05T08:00:00Z' }, { id: 'v', type: 'revert', target: 'r', at: '2026-03-05T09:00:00Z' }], expected: { accepted: ['a', 'r', 's', 'v'], rejected: [], start_date: '2026-03-04' }, personal_codes: ['f_x'] },
    { name: 'moteur A1 : ordre de adjusted.tasks = ordre du parcours (code numerique 12 apres t_j5)', doc: 'mini', patch: { tasks: [mini.tasks[1], { code: '12', phase: 'b', day: 6, window: { before_days: 0, after_days: 0 }, window_adjust: { before_max: 0, after_max: 2 }, category: 'c' }], health_steps: [] }, ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'task_window', task: '12', before_days: 0, after_days: 2, at: at(1) }, { id: 'a2', type: 'task_window', task: 't_j5', before_days: 2, after_days: 3, at: at(1) }], expected: { accepted: ['a1', 'a2'], adjusted: { params: [], tasks: ['t_j5', '12'], start_date: false } } },
    { name: 'moteur A5 : retour d une tache personnelle retiree au-dela du plafond : limite', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01', max_personal_tasks: 3 }, journal: [{ id: 'a1', type: 'task_add', task: { code: 'f_a', label: 'A', day: 1 } }, { id: 'a2', type: 'task_add', task: { code: 'f_b', label: 'B', day: 1 } }, { id: 'a3', type: 'task_add', task: { code: 'f_c', label: 'C', day: 1 } }, { id: 'a4', type: 'task_remove', code: 'f_a' }, { id: 'a5', type: 'task_add', task: { code: 'f_d', label: 'D', day: 1 } }, { id: 'a6', type: 'revert', target: 'a4' }], expected: { accepted: ['a1', 'a2', 'a3', 'a4', 'a5'], rejected: [{ id: 'a6', reason: 'limite' }] }, personal_codes: ['f_b', 'f_c', 'f_d'] },
    { name: 'moteur A6 : ajustement antidate de plus de 7 jours avant sa reception refuse', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'task_window', task: 't_j5', before_days: 2, after_days: 3, at: '2026-02-25T08:00:00Z', received_at: '2026-03-05T08:00:00Z' }], expected: { rejected: [{ id: 'a1', reason: 'antidate' }], windows: {} } },
    { name: 'moteur A6 : date de demarrage antidatee avant la premiere realisation, recue apres : figee', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01', first_realisation_at: '2026-03-01T09:00:00Z' }, journal: [{ id: 'a1', type: 'start_date', date: '2026-03-02', at: '2026-03-01T08:00:00Z', received_at: '2026-03-01T10:00:00Z' }], expected: { rejected: [{ id: 'a1', reason: 'fige' }], start_date: '2026-03-01' } },
    { name: 'moteur B1 (scenario Dart) sous P-14 : jour 5, fenetre {0,1}, elargie a 20 le 9 mars apres fermeture puis decalage : acceptes', doc: 'mini', patch: { tasks: [{ code: 't', day: 5, window: { before_days: 0, after_days: 1 }, window_adjust: { before_max: 0, after_max: 20 }, category: 'c' }], health_steps: [], start_date_adjust: { max_days_before: 5, max_days_after: 10 } }, ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'w', type: 'task_window', task: 't', before_days: 0, after_days: 20, at: '2026-03-09T08:00:00Z' }, { id: 's', type: 'start_date', date: '2026-03-06', at: '2026-03-09T08:00:00Z' }], expected: { accepted: ['w', 's'], rejected: [], start_date: '2026-03-06' } },
    { name: 'moteur B1 jalons compris sous P-14 : jalon saisi puis decalage dans sa borne : acceptes', doc: 'mini', patch: { tasks: [{ code: 't', day: 5, window: { before_days: 0, after_days: 1 }, category: 'c' }], health_steps: [], start_date_adjust: { max_days_before: 5, max_days_after: 10 } }, ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'm', type: 'milestone', code: 'm1', date: '2026-03-04', at: '2026-03-04T08:00:00Z' }, { id: 's', type: 'start_date', date: '2026-03-02', at: '2026-03-06T08:00:00Z' }], expected: { accepted: ['m', 's'], rejected: [], start_date: '2026-03-02' } },
    { name: 'J1 : jalon date dans le futur de sa saisie refuse (date_future)', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'm', type: 'milestone', code: 'm1', date: '2026-03-09', at: '2026-03-08T08:00:00Z' }], expected: { rejected: [{ id: 'm', reason: 'date_future' }], milestones: {} } },
    { name: 'J1 : jalon sans horodatage refuse (type)', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'm', type: 'milestone', code: 'm1', date: '2026-03-06' }], expected: { rejected: [{ id: 'm', reason: 'type' }] } },
    { name: 'A2 : retour arriere d une date de demarrage antidate de plus de 7 jours avant sa propre reception : antidate', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 's', type: 'start_date', date: '2026-03-03', at: '2026-03-01T08:00:00Z' }, { id: 'r', type: 'revert', target: 's', at: '2026-03-01T09:00:00Z', received_at: '2026-03-12T08:00:00Z' }], expected: { accepted: ['s'], rejected: [{ id: 'r', reason: 'antidate' }], start_date: '2026-03-03' } },
    // Revue v2
    { name: 'B2 : retour arriere d une date de demarrage apres la premiere realisation refuse (fige)', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01', first_realisation_at: '2026-03-01T09:00:00Z' }, journal: [{ id: 'a1', type: 'start_date', date: '2026-03-03', at: '2026-03-01T08:00:00Z' }, { id: 'a2', type: 'revert', target: 'a1', at: '2026-03-01T10:00:00Z' }], expected: { accepted: ['a1'], rejected: [{ id: 'a2', reason: 'fige' }], start_date: '2026-03-03' } },
    { name: 'B2 : le meme retour arriere avant toute realisation est accepte', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'start_date', date: '2026-03-03', at: '2026-03-01T08:00:00Z' }, { id: 'a2', type: 'revert', target: 'a1', at: '2026-03-01T10:00:00Z' }], expected: { accepted: ['a1', 'a2'], rejected: [], start_date: '2026-03-01', adjusted: { params: [], tasks: [], start_date: false } } },
    { name: 'P-14 (remplace B3 « figee a la fermeture ») : date deplacee apres la fermeture d une fenetre, sans realisation : acceptee (evenement date)', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'start_date', date: '2026-03-04', at: '2026-03-04T08:00:00Z' }], expected: { accepted: ['a1'], rejected: [], start_date: '2026-03-04', start_origin: '2026-03-01', start_events: [{ date: '2026-03-04', day0: '2026-03-04', seq: 0 }] } },
    { name: 'B3 : fenetre sans horodatage refusee (type)', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'task_window', task: 't_j5', before_days: 1, after_days: 3 }], expected: { rejected: [{ id: 'a1', reason: 'type' }], windows: {} } },
    { name: 'point 8 : date illisible apres la premiere realisation : type avant fige', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01', first_realisation_at: '2026-03-01T09:00:00Z' }, journal: [{ id: 'a1', type: 'start_date', date: '2026-02-30', at: '2026-03-01T10:00:00Z' }], expected: { rejected: [{ id: 'a1', reason: 'type' }] } },
    { name: 'point 9 : retour arriere sans identifiant refuse (id_invalide)', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'param', code: 'p_day', value: 8 }, { type: 'revert', target: 'a1' }], expected: { accepted: ['a1'], rejected: [{ id: '#1', reason: 'id_invalide' }] }, values: { p_day: 8 } },
    { name: 'point 12 : deplacer le demarrage ne fait pas sortir un jalon saisi de sa borne', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'milestone', code: 'm1', date: '2026-03-09', at: '2026-03-09T08:00:00Z' }, { id: 'a2', type: 'start_date', date: '2026-02-27', at: at(1) }, { id: 'a3', type: 'start_date', date: '2026-03-02', at: at(1) }], expected: { accepted: ['a1', 'a3'], rejected: [{ id: 'a2', reason: 'jalon' }], start_date: '2026-03-02' } },
    { name: 'retour arriere d une tache personnelle retiree : elle revient a sa place', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01' }, journal: [{ id: 'a1', type: 'task_add', task: { code: 'f_a', label: 'A', day: 1 } }, { id: 'a2', type: 'task_add', task: { code: 'f_b', label: 'B', day: 2 } }, { id: 'a3', type: 'task_remove', code: 'f_a' }, { id: 'a4', type: 'revert', target: 'a3' }], expected: { accepted: ['a1', 'a2', 'a3', 'a4'], rejected: [] }, personal_codes: ['f_a', 'f_b'] },
  ],
};

// ---- generation -------------------------------------------------------------------------------------------------------
const G = (name, o) => ({ name, doc: 'mini', enrollment: E, journal: [], entries: [], ctx: { today: '2026-03-04' }, ...o });
V.generation = [
  G('ouverture du lot : 11 occurrences, cles stables, ordre par echeance (today J3)', { expected: { ok: true, day0_date: '2026-03-01', ignored_entries: [], orphans: [], occurrences: [
    { key: 't_daily#0', due_date: '2026-03-01', window_start: '2026-03-01', window_end: '2026-03-01', phase: 'a', status: 'non_realisee', kind: 'tache', reminder: 'aucun', critical: false },
    { key: 't_daily#1', due_date: '2026-03-02', status: 'non_realisee' },
    { key: 't_daily#2', due_date: '2026-03-03', status: 'non_realisee' },
    { key: 't_rec#0', due_date: '2026-03-03', window_end: '2026-03-04', status: 'en_cours' },
    { key: 't_daily#3', due_date: '2026-03-04', status: 'en_cours' },
    { key: 't_crit#0', due_date: '2026-03-04', window_end: '2026-03-05', status: 'en_cours', critical: true, reminder: 'app' },
    { key: 's1#0', due_date: '2026-03-05', window_end: '2026-03-06', status: 'a_venir', kind: 'soin', critical: true, category: 'sante', reminder: 'protocole', phase: 'b' },
    { key: 't_j5#0', due_date: '2026-03-06', window_start: '2026-03-05', window_end: '2026-03-08', status: 'a_venir', reminder: 'app' },
    { key: 't_rec#1', due_date: '2026-03-06', status: 'a_venir' },
    { key: 't_param#0', due_date: '2026-03-08', day: 7, status: 'a_venir' },
    { key: 't_rec#2', due_date: '2026-03-09', status: 'a_venir' },
  ] } }),
  G('fenetre a cheval sur un changement de phase : phase du jour d echeance', { expected: { by_key: { 't_crit#0': { day: 3, phase: 'a', window_start: '2026-03-04', window_end: '2026-03-05' } } } }),
  G('realisee le dernier jour de la fenetre : dans les delais', { entries: [fait('t_rec#0', '2026-03-04', at(4))], expected: { by_key: { 't_rec#0': { status: 'realisee_dans_les_delais', ecart_jours: 0, done_date: '2026-03-04' } } } }),
  G('realisee 2 jours apres la fenetre (limite 2) : hors delais', { ctx: { today: '2026-03-06' }, entries: [fait('t_rec#0', '2026-03-06', at(6))], expected: { by_key: { 't_rec#0': { status: 'realisee_hors_delais', ecart_jours: 2 } } } }),
  G('realisee 3 jours apres la fenetre (limite 2) : non realisee, trop tard', { ctx: { today: '2026-03-07' }, entries: [fait('t_rec#0', '2026-03-07', at(7))], expected: { by_key: { 't_rec#0': { status: 'non_realisee', ecart_jours: 3, trop_tard: true } } } }),
  G('realisee avant l ouverture de la fenetre : hors delais, ecart negatif', { entries: [fait('t_j5#0', '2026-03-04', at(4))], expected: { by_key: { 't_j5#0': { status: 'realisee_hors_delais', ecart_jours: -1 } } } }),
  G('fuseau Africa/Douala : la date metier saisie fait foi, pas la date UTC', { ctx: { today: '2026-03-04', utc_offset_minutes: 60 }, entries: [fait('t_crit#0', '2026-03-04', '2026-03-03T23:30:00Z')], expected: { by_key: { 't_crit#0': { status: 'realisee_dans_les_delais', done_date: '2026-03-04' } } } }),
  G('meme saisie sans decalage du pays (UTC) : date de realisation posterieure a la saisie, ignoree', { entries: [fait('t_crit#0', '2026-03-04', '2026-03-03T23:30:00Z')], expected: { ignored_entries: [{ index: 0, reason: 'date_future' }], by_key: { 't_crit#0': { status: 'en_cours' } } } }),
  G('point 11 : antidatage au-dela de 7 jours ignore, 7 jours accepte', { ctx: { today: '2026-03-10' }, entries: [fait('t_daily#0', '2026-03-01', '2026-03-09T08:00:00Z'), fait('t_daily#1', '2026-03-02', '2026-03-09T08:00:00Z')], expected: { ignored_entries: [{ index: 0, reason: 'antidate' }], by_key: { 't_daily#0': { status: 'non_realisee' }, 't_daily#1': { status: 'realisee_dans_les_delais' } } } }),
  G('point 10 : report avant la date de saisie ou apres la fin du parcours ignore', { ctx: { today: '2026-03-06', optional_statuses: ['reportee'] }, entries: [{ key: 't_j5#0', state: 'reporte', reason: 'meteo', new_date: '2026-03-05', at: at(6) }, { key: 't_rec#2', state: 'reporte', reason: 'meteo', new_date: '2026-03-11', at: at(6) }, { key: 't_rec#1', state: 'reporte', reason: 'meteo', new_date: '2026-03-10', at: at(6) }], expected: { ignored_entries: [{ index: 0, reason: 'report_hors_bornes' }, { index: 1, reason: 'report_hors_bornes' }], by_key: { 't_rec#1': { status: 'reportee', due_date: '2026-03-10' } } } }),
  G('lot clos le 6 mars : fenetres non closes a la cloture sans objet', { enrollment: { ...E, closed_on: '2026-03-06' }, ctx: { today: '2026-03-10' }, expected: { by_key: {
    't_daily#3': { status: 'non_realisee' }, 't_rec#0': { status: 'non_realisee' }, 't_crit#0': { status: 'non_realisee' },
    's1#0': { status: 'sans_objet', reason: 'lot_cloture' }, 't_j5#0': { status: 'sans_objet', reason: 'lot_cloture' }, 't_rec#1': { status: 'sans_objet' }, 't_param#0': { status: 'sans_objet' }, 't_rec#2': { status: 'sans_objet' } } } }),
  G('parametre ajuste apres realisation : echeance recalculee, statut fige par la fenetre capturee', { ctx: { today: '2026-03-08' }, journal: [{ id: 'a1', type: 'param', code: 'p_day', value: 9 }], entries: [fait('t_param#0', '2026-03-08', at(8), { start: '2026-03-08', end: '2026-03-08', due: '2026-03-08' })], expected: { by_key: { 't_param#0': { due_date: '2026-03-10', day: 9, ajuste: true, status: 'realisee_dans_les_delais' } } } }),
  G('date de demarrage deplacee avant toute realisation : echeances recalculees, memes cles', { journal: [{ id: 'a1', type: 'start_date', date: '2026-03-03', at: at(1) }], expected: { day0_date: '2026-03-03', by_key: { 't_daily#0': { due_date: '2026-03-03' }, 't_rec#2': { due_date: '2026-03-11' } } } }),
  G('entrees ignorees : future, critique annulee, sans motif, report inactif, horodatage, orpheline', { entries: [
    fait('t_daily#3', '2026-03-05', at(4)),
    { key: 't_crit#0', state: 'annule', reason: 'meteo', at: at(4) },
    { key: 't_j5#0', state: 'annule', at: at(4) },
    { key: 't_j5#0', state: 'reporte', reason: 'meteo', new_date: '2026-03-09', at: at(4) },
    fait('t_daily#0', '2026-03-01', '2026-03-01 08:00'),
    fait('zz#0', '2026-03-01', at(1)),
  ], expected: { ignored_entries: [{ index: 0, reason: 'date_future' }, { index: 1, reason: 'critique' }, { index: 2, reason: 'motif_requis' }, { index: 3, reason: 'statut_inactif' }, { index: 4, reason: 'horodatage_invalide' }], orphans: ['zz#0'], by_key: { 't_crit#0': { status: 'en_cours' }, 't_daily#0': { status: 'non_realisee' } } } }),
  G('report active par la politique : nouvelle fenetre, statut reportee', { ctx: { today: '2026-03-06', optional_statuses: ['reportee'] }, entries: [{ key: 't_j5#0', state: 'reporte', reason: 'meteo', new_date: '2026-03-10', at: at(6) }], expected: { by_key: { 't_j5#0': { status: 'reportee', reportee: true, due_date: '2026-03-10', window_start: '2026-03-09', window_end: '2026-03-12', reason: 'meteo' } } } }),
  G('report d une tache critique hors de sa fenetre refuse (SEC-PARC-38)', { ctx: { today: '2026-03-04', optional_statuses: ['reportee'] }, entries: [{ key: 't_crit#0', state: 'reporte', reason: 'meteo', new_date: '2026-03-07', at: at(4) }], expected: { ignored_entries: [{ index: 0, reason: 'critique' }], by_key: { 't_crit#0': { status: 'en_cours' } } } }),
  G('annulation avec motif', { entries: [{ key: 't_j5#0', state: 'annule', reason: 'lot_vendu', at: at(4) }], expected: { by_key: { 't_j5#0': { status: 'annulee', reason: 'lot_vendu' } } } }),
  G('la saisie la plus recente (at) l emporte, quel que soit l ordre de la liste', { ctx: { today: '2026-03-06' }, entries: [fait('t_j5#0', '2026-03-06', '2026-03-06T10:00:00Z'), { key: 't_j5#0', state: 'annule', reason: 'meteo', at: '2026-03-06T09:00:00Z' }], expected: { by_key: { 't_j5#0': { status: 'realisee_dans_les_delais' } } } }),
  G('tache personnelle recurrente : occurrences perso, ajustees', { journal: [{ id: 'a1', type: 'task_add', task: { code: 'f_eau', label: 'Changer l eau', every_days: 4 } }], expected: { by_key: { 'f_eau#0': { kind: 'perso', due_date: '2026-03-01', ajuste: true, reminder: 'app', category: 'autre' }, 'f_eau#2': { due_date: '2026-03-09', day: 8 } }, count: 14 } }),
  G('jalon saisi le 8 mars, 2 jours apres la date prevue : echeances ouvertes a partir du jour 5 decalees (t_rec#1, close le 7, ne bouge pas : J1)', { journal: [{ id: 'a1', type: 'milestone', code: 'm1', date: '2026-03-08', at: '2026-03-08T08:00:00Z' }], expected: { by_key: { 's1#0': { due_date: '2026-03-05' }, 't_j5#0': { due_date: '2026-03-08' }, 't_rec#1': { due_date: '2026-03-06' }, 't_param#0': { due_date: '2026-03-10' }, 't_rec#2': { due_date: '2026-03-11' } } } }),
  G('version suspendue : soins a venir sans objet (SEC-PARC-15)', { ctx: { today: '2026-03-01', suspended: true }, expected: { by_key: { 's1#0': { status: 'sans_objet', reason: 'version_suspendue' }, 't_j5#0': { status: 'a_venir' } } } }),
  G('cycles qui se chevauchent : un second lot ouvert le 5 mars a les memes cles', { enrollment: { start_date: '2026-03-05', start_day: 0 }, ctx: { today: '2026-03-05' }, expected: { day0_date: '2026-03-05', count: 11, by_key: { 't_daily#0': { due_date: '2026-03-05', status: 'en_cours' }, 't_rec#2': { due_date: '2026-03-13' } } } }),
  G('entree au jour 4 : occurrences anterieures non generees, cles inchangees', { enrollment: { start_date: '2026-03-05', start_day: 4 }, ctx: { today: '2026-03-05' }, expected: { day0_date: '2026-03-01', count: 5, by_key: { 's1#0': { due_date: '2026-03-05' }, 't_rec#1': { due_date: '2026-03-06' } } } }),
  G('preparation avant le jour 0 (lead_days)', { patch: { lead_days: 2, phases: [{ code: 'prep', from_day: -2, to_day: -1 }, { code: 'a', from_day: 0, to_day: 3 }, { code: 'b', from_day: 4, to_day: 9 }], tasks: [{ code: 't_prep', phase: 'prep', day: -2, category: 'biosecurite' }], health_steps: [], budget_lines: [], alerts: [] }, enrollment: { start_date: '2026-02-27', start_day: -2 }, ctx: { today: '2026-02-27' }, expected: { day0_date: '2026-03-01', count: 1, by_key: { 't_prep#0': { due_date: '2026-02-27', phase: 'prep', status: 'en_cours', day: -2 } } } }),
  G('B3 : fenetre elargie apres sa fermeture : ne rouvre pas l occurrence, la realisation reste hors delais', { ctx: { today: '2026-03-10' }, journal: [{ id: 'w', type: 'task_window', task: 't_j5', before_days: 1, after_days: 3, at: '2026-03-10T08:00:00Z' }], entries: [fait('t_j5#0', '2026-03-09', '2026-03-10T08:05:00Z')], expected: { by_key: { 't_j5#0': { window_end: '2026-03-08', status: 'realisee_hors_delais', ecart_jours: 1 } } } }),
  G('B3 : fenetre elargie avant sa fermeture : appliquee', { ctx: { today: '2026-03-09' }, journal: [{ id: 'w', type: 'task_window', task: 't_j5', before_days: 1, after_days: 3, at: '2026-03-07T08:00:00Z' }], entries: [fait('t_j5#0', '2026-03-09', '2026-03-09T08:00:00Z')], expected: { by_key: { 't_j5#0': { window_end: '2026-03-09', status: 'realisee_dans_les_delais', ajuste: true } } } }),
  G('B5 : 60 occurrences (> 32), 6 taches quotidiennes a echeances egales : ordre complet = echeance puis ordre de declaration', { patch: { tasks: ['z6', 'z5', 'y4', 'b3', 'a2', 'a1'].map((code) => ({ code, every_days: 1, from_day: 0, to_day: 9, category: 'hygiene' })), health_steps: [] }, expected: { count: 60, order: Array.from({ length: 10 }, (_, d) => ['z6', 'z5', 'y4', 'b3', 'a2', 'a1'].map((c) => `${c}#${d}`)).flat() } }),
  G('point 2 : late_limit_days d une etape sanitaire applique (faite 3 jours apres, limite 1)', { ctx: { today: '2026-03-09' }, patch: { health_steps: [{ ...mini.health_steps[0], late_limit_days: 1 }] }, entries: [fait('s1#0', '2026-03-09', '2026-03-09T08:00:00Z')], expected: { by_key: { 's1#0': { status: 'non_realisee', ecart_jours: 3, trop_tard: true } } } }),
  G('B3 Douala : changement a 23 h 30 UTC le 8 = 9 mars a Douala, fenetre deja close', { ctx: { today: '2026-03-09', utc_offset_minutes: 60 }, journal: [{ id: 'w', type: 'task_window', task: 't_j5', before_days: 1, after_days: 3, at: '2026-03-08T23:30:00Z' }], expected: { by_key: { 't_j5#0': { window_end: '2026-03-08', status: 'non_realisee' } } } }),
  G('B3 meme instant en UTC (decalage 0) : 8 mars, fenetre encore ouverte, appliquee', { ctx: { today: '2026-03-09', utc_offset_minutes: 0 }, journal: [{ id: 'w', type: 'task_window', task: 't_j5', before_days: 1, after_days: 3, at: '2026-03-08T23:30:00Z' }], expected: { by_key: { 't_j5#0': { window_end: '2026-03-09', status: 'en_cours' } } } }),
  G('point 7 : premiere realisation calculee des entrees ; date de demarrage deplacee ensuite : figee', { ctx: { today: '2026-03-01' }, journal: [{ id: 's', type: 'start_date', date: '2026-03-02', at: '2026-03-01T08:00:00Z' }], entries: [fait('t_daily#0', '2026-03-01', '2026-03-01T07:00:00Z')], expected: { day0_date: '2026-03-01', by_key: { 't_daily#0': { status: 'realisee_dans_les_delais' } } } }),
  G('point 6 : etape d une maladie a protocole mandatory du pays : critique d office, annulation ignoree', { ctx: { today: '2026-03-05', mandatory_diseases: ['d1'] }, patch: { health_steps: [{ ...mini.health_steps[0], critical: false }] }, entries: [{ key: 's1#0', state: 'annule', reason: 'meteo', at: at(5) }], expected: { ignored_entries: [{ index: 0, reason: 'critique' }], by_key: { 's1#0': { critical: true, status: 'en_cours' } } } }),
  G('point 6 : meme etape sans protocole mandatory : non critique, annulation acceptee', { ctx: { today: '2026-03-05' }, patch: { health_steps: [{ ...mini.health_steps[0], critical: false }] }, entries: [{ key: 's1#0', state: 'annule', reason: 'meteo', at: at(5) }], expected: { by_key: { 's1#0': { critical: false, status: 'annulee' } } } }),
  G('P-13 : fenetre passee, dans la limite de retard : rattrapable (« En retard ») ; sans limite : rattrapable jusqu a la fin du parcours', { ctx: { today: '2026-03-06' }, expected: { by_key: { 't_rec#0': { status: 'non_realisee', rattrapable: true }, 't_daily#0': { status: 'non_realisee', rattrapable: true } } } }),
  G('P-13 : au-dela de la limite de retard : non rattrapable (« Pas faite »)', { ctx: { today: '2026-03-07' }, expected: { by_key: { 't_rec#0': { status: 'non_realisee', rattrapable: false } } } }),
  G('P-13 : apres la fin du parcours, une tache sans limite n est plus rattrapable', { ctx: { today: '2026-03-11' }, expected: { by_key: { 't_daily#0': { status: 'non_realisee', rattrapable: false } } } }),
  G('B4 : une saisie invalide posterieure (annulation d une critique) n efface pas la realisation', { entries: [fait('t_crit#0', '2026-03-04', '2026-03-04T08:00:00Z'), { key: 't_crit#0', state: 'annule', reason: 'meteo', at: '2026-03-04T09:00:00Z' }], expected: { ignored_entries: [{ index: 1, reason: 'critique' }], by_key: { 't_crit#0': { status: 'realisee_dans_les_delais', done_date: '2026-03-04' } } } }),
  G('B4 : meme at sur deux telephones, le plus grand id l emporte (ordre des lignes 1)', { ctx: { today: '2026-03-06' }, entries: [{ id: 'b', key: 't_j5#0', state: 'annule', reason: 'meteo', at: '2026-03-06T08:00:00Z' }, { id: 'a', ...fait('t_j5#0', '2026-03-06', '2026-03-06T08:00:00Z') }], expected: { by_key: { 't_j5#0': { status: 'annulee' } } } }),
  G('B4 : meme cas, lignes dans l autre ordre (ordre des lignes 2)', { ctx: { today: '2026-03-06' }, entries: [{ id: 'a', ...fait('t_j5#0', '2026-03-06', '2026-03-06T08:00:00Z') }, { id: 'b', key: 't_j5#0', state: 'annule', reason: 'meteo', at: '2026-03-06T08:00:00Z' }], expected: { by_key: { 't_j5#0': { status: 'annulee' } } } }),
  G('B4 : entree sans id ignoree', { entries: [{ __noid: true, ...fait('t_crit#0', '2026-03-04', '2026-03-04T08:00:00Z') }], expected: { ignored_entries: [{ index: 0, reason: 'id_invalide' }], by_key: { 't_crit#0': { status: 'en_cours' } } } }),
  G('point 1 : tache recurrente sans phase ni from_day avec lead_days 2 : premier jour -2 (un defaut a 0 echoue)', { patch: { lead_days: 2, phases: [{ code: 'prep', from_day: -2, to_day: -1 }, { code: 'a', from_day: 0, to_day: 3 }, { code: 'b', from_day: 4, to_day: 9 }], tasks: [{ code: 't', every_days: 5, category: 'hygiene' }], health_steps: [], budget_lines: [], alerts: [] }, enrollment: { start_date: '2026-02-27', start_day: -2 }, ctx: { today: '2026-02-27' }, expected: { day0_date: '2026-03-01', count: 3, order: ['t#0', 't#1', 't#2'], by_key: { 't#0': { day: -2, due_date: '2026-02-27', phase: 'prep' }, 't#1': { day: 3, due_date: '2026-03-04', phase: 'a' }, 't#2': { day: 8, due_date: '2026-03-09', phase: 'b' } } } }),
  G('point 6 : realisation erronee d une tache critique retiree (motif) : redevient en cours, ce n est pas une annulation', { entries: [fait('t_crit#0', '2026-03-04', '2026-03-04T08:00:00Z'), { key: 't_crit#0', state: 'retire', reason: 'erreur_de_saisie', at: '2026-03-04T09:00:00Z' }], expected: { ignored_entries: [], by_key: { 't_crit#0': { status: 'en_cours', critical: true, realisation_retiree: true } } } }),
  G('point 6 : retrait sans motif ignore ; une realisation posterieure au retrait compte', { entries: [fait('t_crit#0', '2026-03-04', '2026-03-04T08:00:00Z'), { key: 't_crit#0', state: 'retire', at: '2026-03-04T08:30:00Z' }, { key: 't_crit#0', state: 'retire', reason: 'erreur_de_saisie', at: '2026-03-04T09:00:00Z' }, fait('t_crit#0', '2026-03-04', '2026-03-04T10:00:00Z')], expected: { ignored_entries: [{ index: 1, reason: 'motif_requis' }], by_key: { 't_crit#0': { status: 'realisee_dans_les_delais', realisation_retiree: true } } } }),
  G('moteur A6 : fenetre antidatee de 3 jours, recue apres la fermeture : date d effet = reception, l occurrence close n est pas rouverte', { patch: { tasks: [{ code: 't', day: 2, window: { before_days: 0, after_days: 0 }, window_adjust: { before_max: 0, after_max: 5 }, category: 'c' }], health_steps: [] }, ctx: { today: '2026-03-05' }, journal: [{ id: 'w', type: 'task_window', task: 't', before_days: 0, after_days: 5, at: '2026-03-02T08:00:00Z', received_at: '2026-03-05T08:00:00Z' }], expected: { by_key: { 't#0': { window_end: '2026-03-03', status: 'non_realisee' } } } }),
  G('moteur A6 : la meme fenetre recue le jour meme (2 mars) s applique', { patch: { tasks: [{ code: 't', day: 2, window: { before_days: 0, after_days: 0 }, window_adjust: { before_max: 0, after_max: 5 }, category: 'c' }], health_steps: [] }, ctx: { today: '2026-03-05' }, journal: [{ id: 'w', type: 'task_window', task: 't', before_days: 0, after_days: 5, at: '2026-03-02T08:00:00Z', received_at: '2026-03-02T08:05:00Z' }], expected: { by_key: { 't#0': { window_end: '2026-03-08', status: 'en_cours' } } } }),
  G('moteurs (a) adj forge : day_param non entier -> defaut du parametre', { adj_patch: { values: { p_day: 7.5 } }, expected: { by_key: { 't_param#0': { day: 7, due_date: '2026-03-08' } } } }),
  G('moteurs (a) adj forge : day_param hors [min, max] -> defaut du parametre', { adj_patch: { values: { p_day: 20 } }, expected: { by_key: { 't_param#0': { day: 7, due_date: '2026-03-08' } } } }),
  G('moteurs (a) adj forge : tache personnelle a periode 0 ou 400 -> aucune occurrence (jamais de boucle infinie)', { adj_patch: { personal_tasks: [{ code: 'f_z', label: 'Z', every_days: 0, from_day: 0, to_day: 9, window: { before_days: 0, after_days: 0 }, category: 'autre' }, { code: 'f_y', label: 'Y', every_days: 400, from_day: 0, to_day: 9, window: { before_days: 0, after_days: 0 }, category: 'autre' }] }, expected: { count: 11 } }),
  G('moteurs (a) adj forge : fenetre invalide d une tache personnelle -> fenetre {0,0} ; code hors f_ ignore', { adj_patch: { personal_tasks: [{ code: 'f_w', label: 'W', day: 2, window: { before_days: -1, after_days: 'x' }, category: 'autre' }, { code: 'zz', label: 'Z', day: 2, category: 'autre' }] }, expected: { count: 12, by_key: { 'f_w#0': { window_start: '2026-03-03', window_end: '2026-03-03' } } } }),
  G('P-14 : decalage de +3 le 4 mars avant toute realisation : occurrences closes gardees, ouvertes deplacees', { journal: [{ id: 's', type: 'start_date', date: '2026-03-04', at: '2026-03-04T08:00:00Z' }], expected: { day0_date: '2026-03-04', by_key: { 't_daily#0': { due_date: '2026-03-01', status: 'non_realisee', start_frozen: true }, 't_daily#2': { due_date: '2026-03-03', status: 'non_realisee', start_frozen: true }, 't_rec#0': { due_date: '2026-03-06', status: 'a_venir' }, 't_daily#3': { due_date: '2026-03-07', status: 'a_venir' }, 's1#0': { due_date: '2026-03-08', status: 'a_venir' } } } }),
  G('P-14 : avancer de 2 jours le 4 mars ferme d un coup des fenetres ouvertes (non_realisee)', { journal: [{ id: 's', type: 'start_date', date: '2026-02-27', at: '2026-03-04T08:00:00Z' }], expected: { day0_date: '2026-02-27', by_key: { 't_daily#0': { due_date: '2026-03-01', start_frozen: true }, 't_rec#0': { due_date: '2026-03-01', status: 'non_realisee' }, 't_daily#3': { due_date: '2026-03-02', status: 'non_realisee' }, 't_crit#0': { due_date: '2026-03-02', status: 'non_realisee' }, 's1#0': { due_date: '2026-03-03', status: 'en_cours' } } } }),
  G('P-14 : retour arriere de la date le 4 mars, soumis aux memes regles : les occurrences closes sous la date deplacee la gardent', { journal: [{ id: 's', type: 'start_date', date: '2026-03-03', at: '2026-03-01T08:00:00Z' }, { id: 'r', type: 'revert', target: 's', at: '2026-03-04T08:00:00Z' }], expected: { day0_date: '2026-03-01', by_key: { 't_daily#0': { due_date: '2026-03-03', status: 'non_realisee', start_frozen: true }, 't_daily#1': { due_date: '2026-03-02', status: 'non_realisee' }, 't_crit#0': { due_date: '2026-03-04', status: 'en_cours' } } } }),
  G('P-14 : decalage refuse apres une realisation (fige), echeances inchangees', { journal: [{ id: 's', type: 'start_date', date: '2026-03-03', at: '2026-03-02T08:00:00Z' }], entries: [fait('t_daily#0', '2026-03-01', '2026-03-01T09:00:00Z')], expected: { day0_date: '2026-03-01', by_key: { 't_daily#2': { due_date: '2026-03-03' } } } }),
  G('B1 sous P-14 (generation) : fenetre close elargie puis decalage : l occurrence close garde echeance et fenetre', { patch: { tasks: [{ code: 't', day: 2, window: { before_days: 0, after_days: 0 }, window_adjust: { before_max: 0, after_max: 5 }, category: 'c' }], health_steps: [], start_date_adjust: { max_days_before: 5, max_days_after: 10 } }, ctx: { today: '2026-03-05' }, journal: [{ id: 'w', type: 'task_window', task: 't', before_days: 0, after_days: 5, at: '2026-03-05T08:00:00Z' }, { id: 's', type: 'start_date', date: '2026-03-04', at: '2026-03-05T08:00:00Z' }], expected: { day0_date: '2026-03-04', by_key: { 't#0': { due_date: '2026-03-03', window_end: '2026-03-03', status: 'non_realisee', start_frozen: true } } } }),
  G('MP03 : tache critique et etape qui suivent le parametre de vente (jour 7 par defaut) avec un ecart', { patch: { tasks: [...mini.tasks, { code: 't_att', day_param: 'p_day', day_param_offset: -3, critical: true, category: 'c' }], health_steps: [...mini.health_steps, { code: 's2', disease: 'd2', day_param: 'p_day', day_param_offset: -2 }] }, expected: { by_key: { 't_att#0': { day: 4, due_date: '2026-03-05', critical: true }, 's2#0': { day: 5, due_date: '2026-03-06', kind: 'soin' } } } }),
  G('MP03 : parametre de vente ajuste a 9 : tache et etape suivent (jour 6 et 7)', { patch: { tasks: [...mini.tasks, { code: 't_att', day_param: 'p_day', day_param_offset: -3, critical: true, category: 'c' }], health_steps: [...mini.health_steps, { code: 's2', disease: 'd2', day_param: 'p_day', day_param_offset: -2 }] }, journal: [{ id: 'a1', type: 'param', code: 'p_day', value: 9 }], expected: { by_key: { 't_att#0': { day: 6, due_date: '2026-03-07' }, 's2#0': { day: 7, due_date: '2026-03-08' } } } }),
  G('J1 : jalon saisi apres la fermeture d une occurrence : non_realisee inchangee (ni rouverte ni deplacee)', { patch: { tasks: [{ code: 'u', day: 8, category: 'c' }], health_steps: [] }, ctx: { today: '2026-03-11' }, journal: [{ id: 'm', type: 'milestone', code: 'm1', date: '2026-03-09', at: '2026-03-11T08:00:00Z' }], expected: { by_key: { 'u#0': { due_date: '2026-03-09', status: 'non_realisee' } } } }),
  G('A1 : jalon puis deplacement de date ; l occurrence figee garde le decalage calcule avec SON jour 0', { ctx: { today: '2026-03-06' }, journal: [{ id: 'm', type: 'milestone', code: 'm1', date: '2026-03-04', at: '2026-03-04T08:00:00Z' }, { id: 's', type: 'start_date', date: '2026-03-02', at: '2026-03-06T08:00:00Z' }], expected: { day0_date: '2026-03-02', by_key: { 't_rec#1': { due_date: '2026-03-04', start_frozen: true, status: 'non_realisee' }, 't_j5#0': { due_date: '2026-03-04', status: 'en_cours' } } } }),
  G('A3 : deplacement vers la meme date : aucune occurrence marquee start_frozen', { ctx: { today: '2026-03-04' }, journal: [{ id: 's', type: 'start_date', date: '2026-03-01', at: '2026-03-04T08:00:00Z' }], expected: { by_key: { 't_daily#0': { due_date: '2026-03-01', status: 'non_realisee', _absent: ['start_frozen'] } } } }),
  G('date du jour illisible', { ctx: { today: '2026-3-4' }, expected: { ok: false, error: 'invalid_date' } }),
];

// ---- rappels de taches ------------------------------------------------------------------------------------------------
V.reminders = [
  { name: 'ouverture, fermeture, relance, escalade d une critique', generation: { ctx: { today: '2026-03-03' } }, policy: 'policy', today: '2026-03-03', expected: { ok: true, reminders: [
    { key: 't_crit#0', moment: 'ouverture', send_date: '2026-03-03', channel_class: 'app', critical: true },
    { key: 't_j5#0', moment: 'ouverture', send_date: '2026-03-04', channel_class: 'app', critical: false },
    { key: 't_crit#0', moment: 'fermeture', send_date: '2026-03-05', channel_class: 'app', critical: true },
    { key: 't_crit#0', moment: 'retard', send_date: '2026-03-06', channel_class: 'app', critical: true },
    { key: 't_crit#0', moment: 'escalade', send_date: '2026-03-07', channel_class: 'externe', critical: true },
    { key: 't_j5#0', moment: 'fermeture', send_date: '2026-03-08', channel_class: 'app', critical: false },
    { key: 't_j5#0', moment: 'retard', send_date: '2026-03-09', channel_class: 'app', critical: false },
  ] } },
  { name: 'une seule relance permise : pas d escalade', generation: { ctx: { today: '2026-03-03' } }, policy: 'policy', policy_patch: { limits: { max_personal_tasks: 20, max_relances_per_task: 1, external_per_farm_day: 2, quiet_hours: { from: '20:00', to: '07:00' } } }, today: '2026-03-03', expected: { ok: true, reminders: [
    { key: 't_crit#0', moment: 'ouverture', send_date: '2026-03-03' }, { key: 't_j5#0', moment: 'ouverture', send_date: '2026-03-04' },
    { key: 't_crit#0', moment: 'fermeture', send_date: '2026-03-05' }, { key: 't_crit#0', moment: 'retard', send_date: '2026-03-06' },
    { key: 't_j5#0', moment: 'fermeture', send_date: '2026-03-08' }, { key: 't_j5#0', moment: 'retard', send_date: '2026-03-09' },
  ] } },
  { name: 'tache faite : plus de rappel ; rappel coupe par la ferme : aucun', generation: { ctx: { today: '2026-03-03' }, journal: [{ id: 'a1', type: 'reminder_off', task: 't_j5' }], entries: [fait('t_crit#0', '2026-03-03', at(3))] }, policy: 'policy', today: '2026-03-03', expected: { ok: true, reminders: [] } },
  { name: 'moteurs (b) : before_open_days et escalation.after_close_days absents -> ni ouverture ni escalade (jamais NaN ni 0 implicite)', generation: { ctx: { today: '2026-03-03' } }, policy: 'policy', policy_patch: { reminders: { at_close: true, after_close_days: 1, critical_reminders: true, escalation: { to: ['organisation'], critical_only: true } } }, today: '2026-03-03', expected: { ok: true, reminders: [
    { key: 't_crit#0', moment: 'fermeture', send_date: '2026-03-05' }, { key: 't_crit#0', moment: 'retard', send_date: '2026-03-06' },
    { key: 't_j5#0', moment: 'fermeture', send_date: '2026-03-08' }, { key: 't_j5#0', moment: 'retard', send_date: '2026-03-09' },
  ] } },
  { name: 'moteurs (b) : max_relances_per_task absent -> aucune relance ni escalade', generation: { ctx: { today: '2026-03-03' } }, policy: 'policy', policy_patch: { limits: { max_personal_tasks: 20, external_per_farm_day: 2, quiet_hours: { from: '20:00', to: '07:00' } } }, today: '2026-03-03', expected: { ok: true, reminders: [
    { key: 't_crit#0', moment: 'ouverture', send_date: '2026-03-03' }, { key: 't_j5#0', moment: 'ouverture', send_date: '2026-03-04' },
    { key: 't_crit#0', moment: 'fermeture', send_date: '2026-03-05' }, { key: 't_j5#0', moment: 'fermeture', send_date: '2026-03-08' },
  ] } },
  { name: 'point 3 : faite trop tard (non_realisee, trop_tard) : plus aucune relance', generation: { ctx: { today: '2026-03-09' }, patch: { tasks: mini.tasks.map((t) => (t.code === 't_j5' ? { ...t, late_limit_days: 0 } : t)) }, entries: [fait('t_j5#0', '2026-03-09', at(9))] }, policy: 'policy', today: '2026-03-09', expected: { ok: true, reminders: [] } },
  { name: 'point 4 : lot clos le 6 mars : aucun envoi apres la cloture, ni relance le jour meme (contre-relecture point 5)', generation: { enrollment: { start_date: '2026-03-01', start_day: 0, closed_on: '2026-03-06' }, ctx: { today: '2026-03-06' } }, closed_on: '2026-03-06', policy: 'policy', today: '2026-03-06', expected: { ok: true, reminders: [] } },
  { name: 'contre-relecture point 5 : lot clos le 7 mars, relance du 6 envoyee, escalade du 7 non', generation: { enrollment: { start_date: '2026-03-01', start_day: 0, closed_on: '2026-03-07' }, ctx: { today: '2026-03-06' } }, closed_on: '2026-03-07', policy: 'policy', today: '2026-03-06', expected: { ok: true, reminders: [
    { key: 't_crit#0', moment: 'retard', send_date: '2026-03-06', channel_class: 'app' },
  ] } },
  { name: 'point 5 : tache personnelle : jamais d escalade externe (P-12), meme sans critical_only', generation: { ctx: { today: '2026-03-03' }, journal: [{ id: 'a1', type: 'task_add', task: { code: 'f_x', label: 'Verifier la cloture', day: 3 } }] }, policy: 'policy', policy_patch: { reminders: { before_open_days: 1, at_close: true, after_close_days: 1, critical_reminders: true, escalation: { after_close_days: 2, to: ['organisation'], critical_only: false } } }, today: '2026-03-03', expected: { ok: true, reminders: [
    { key: 't_crit#0', moment: 'ouverture', send_date: '2026-03-03' }, { key: 'f_x#0', moment: 'ouverture', send_date: '2026-03-03', channel_class: 'app' },
    { key: 't_j5#0', moment: 'ouverture', send_date: '2026-03-04' },
    { key: 't_crit#0', moment: 'fermeture', send_date: '2026-03-05' }, { key: 'f_x#0', moment: 'retard', send_date: '2026-03-05', channel_class: 'app' },
    { key: 't_crit#0', moment: 'retard', send_date: '2026-03-06' }, { key: 't_crit#0', moment: 'escalade', send_date: '2026-03-07', channel_class: 'externe' },
    { key: 't_j5#0', moment: 'fermeture', send_date: '2026-03-08' }, { key: 't_j5#0', moment: 'retard', send_date: '2026-03-09' },
    { key: 't_j5#0', moment: 'escalade', send_date: '2026-03-10', channel_class: 'externe' },
  ] } },
];

// ---- rapport d'execution ---------------------------------------------------------------------------------------------------
V.report = [
  { name: 'rapport du lot au 7 mars', generation: { ctx: { today: '2026-03-07' }, entries: [fait('t_daily#0', '2026-03-01', at(1)), fait('t_daily#1', '2026-03-03', at(3)), fait('t_rec#0', '2026-03-06', at(6)), { key: 't_j5#0', state: 'annule', reason: 'meteo', at: at(6) }] }, policy: 'policy', expected: {
    ok: true, total: 11,
    by_status: { a_venir: 2, en_cours: 1, reportee: 0, realisee_dans_les_delais: 1, realisee_hors_delais: 2, non_realisee: 4, annulee: 1, sans_objet: 0 },
    on_time_bp: 1429, late_mean_tenths: 15, critical_missed: 2, grave: 5, adjusted: 0,
    by_phase: {
      a: { total: 6, on_time_bp: 1667, late_mean_tenths: 15, critical_missed: 1, grave: 4, adjusted: 0, by_status: { a_venir: 0, en_cours: 0, reportee: 0, realisee_dans_les_delais: 1, realisee_hors_delais: 2, non_realisee: 3, annulee: 0, sans_objet: 0 } },
      b: { total: 5, on_time_bp: 0, late_mean_tenths: null, critical_missed: 1, grave: 1, adjusted: 0, by_status: { a_venir: 2, en_cours: 1, reportee: 0, realisee_dans_les_delais: 0, realisee_hors_delais: 0, non_realisee: 1, annulee: 1, sans_objet: 0 } },
    },
  } },
  { name: 'moteurs (b) : grave_delay_days absent -> retards graves non comptes (null)', generation: { ctx: { today: '2026-03-07' }, entries: [fait('t_rec#0', '2026-03-06', at(6))] }, policy: 'policy', policy_patch: { grave_delay_days: null }, expected: { ok: true, grave: null, critical_missed: 2, late_mean_tenths: 20 } },
  { name: 'aucune tache close : taux nul (null), pas de division par zero', generation: { ctx: { today: '2026-02-20' } }, policy: 'policy', expected: { ok: true, total: 11, on_time_bp: null, late_mean_tenths: null, critical_missed: 0, grave: 0 } },
];

// ---- budget -------------------------------------------------------------------------------------------------------------------
V.budget = [
  { name: '100 sujets, pertes 10 %', doc: 'mini', currency: 'XAF', journal: [], count: 100, expected: { ok: true, currency: 'XAF', count: 100, final_count: 90, missing: [], cost_minor: 15000, revenue_minor: 22500, margin_minor: 7500, margin_per_subject_minor: 75, lines: [{ code: 'l1', kind: 'cout', quantity_milli: 1500, base_count: 100, amount_minor: 15000 }, { code: 'l2', kind: 'recette', quantity_milli: 2500, base_count: 90, amount_minor: 22500 }] } },
  { name: 'pertes de 0,5 sujet arrondies au demi superieur', doc: 'mini', currency: 'XAF', journal: [], count: 5, expected: { final_count: 4, cost_minor: 750, revenue_minor: 1000, margin_minor: 250, margin_per_subject_minor: 50 } },
  { name: 'montant 66,6 arrondi a 67 ; marge negative par sujet -33,5 arrondie a -34', doc: 'mini', patch: { budget_lines: [{ code: 'l1', kind: 'cout', basis: 'sujet_initial', quantity: 0.333, price_param: 'p_money' }] }, currency: 'XAF', journal: [], count: 2, expected: { lines: [{ code: 'l1', kind: 'cout', quantity_milli: 333, base_count: 2, amount_minor: 67 }], cost_minor: 67, revenue_minor: 0, margin_minor: -67, margin_per_subject_minor: -34 } },
  { name: 'prix ajuste par la ferme', doc: 'mini', currency: 'XAF', journal: [{ id: 'a1', type: 'param', code: 'p_money', value: { amount_minor: 150, currency: 'XAF' } }], count: 100, expected: { cost_minor: 22500, revenue_minor: 33750, margin_minor: 11250 } },
  { name: 'devise sans prix : lignes manquantes, totaux nuls', doc: 'mini', currency: 'XOF', journal: [], count: 100, expected: { ok: true, missing: ['l1', 'l2'], cost_minor: null, revenue_minor: null, margin_minor: null, margin_per_subject_minor: null } },
  { name: 'depassement controle avant multiplication', doc: 'mini', patch: { budget_lines: [{ code: 'l1', kind: 'cout', basis: 'sujet_initial', quantity: 1000000, price_param: 'p_money' }] }, currency: 'XAF', journal: [], count: 10000000, expected: { ok: false, error: 'overflow', line: 'l1' } },
  { name: 'moteur A2 : quantity null et quantity_param : null vaut absent, le parametre est lu', doc: 'mini', patch: { budget_lines: [mini.budget_lines[0], { ...mini.budget_lines[1], quantity: null }] }, currency: 'XAF', journal: [], count: 100, expected: { ok: true, cost_minor: 15000, revenue_minor: 22500, margin_minor: 7500 } },
  { name: 'effectif nul', doc: 'mini', currency: 'XAF', journal: [], count: 0, expected: { ok: false, error: 'invalid_count' } },
];

// ---- cibles, ecarts, evolution, alertes ---------------------------------------------------------------------------------------
V.targets = [
  { name: 'courbe : interpolation, bornes, point exact ; cible constante', fn: 'targetOn', cases: [
    { kpi: 'k2', day: 2, expected: 15 }, { kpi: 'k2', day: 6, expected: 30 }, { kpi: 'k2', day: 4, expected: 20 },
    { kpi: 'k2', day: -1, expected: 10 }, { kpi: 'k2', day: 9, expected: 40 }, { kpi: 'k1', day: 3, expected: 5 }] },
  { name: 'plafond, tolerance 10 %', fn: 'compare', cases: [
    { direction: 'max', tol: 10, target: 5, actual: 5, expected: { status: 'atteint', delta: 0 } },
    { direction: 'max', tol: 10, target: 5, actual: 5.5, expected: { status: 'proche', delta: 0.5 } },
    { direction: 'max', tol: 10, target: 5, actual: 6, expected: { status: 'ecart', delta: 1 } },
    { direction: 'min', tol: 10, target: 20, actual: 18, expected: { status: 'proche', delta: -2 } },
    { direction: 'min', tol: 10, target: 20, actual: 17, expected: { status: 'ecart', delta: -3 } },
    { direction: 'min', tol: 10, target: 20, actual: null, expected: { status: 'inconnu', delta: null } }] },
  { name: 'avant / maintenant', fn: 'evolution', cases: [
    { direction: 'max', tol: 10, before: 10, now: 8, expected: { status: 'amelioration', delta: -2 } },
    { direction: 'max', tol: 10, before: 10, now: 10.5, expected: { status: 'stable', delta: 0.5 } },
    { direction: 'max', tol: 10, before: 10, now: 12, expected: { status: 'degradation', delta: 2 } },
    { direction: 'min', tol: 10, before: 10, now: 12, expected: { status: 'amelioration', delta: 2 } },
    { direction: 'min', tol: 10, before: null, now: 12, expected: { status: 'inconnu', delta: null } }] },
  { name: 'ecarts du lot au jour 2 ; valeur provisoire tant que le lot n est pas clos', fn: 'kpiGaps', cases: [
    { day: 2, actuals: { k1: 6, k2: 14 }, closed: false, expected: { ok: true, gaps: [{ code: 'k1', kpi: 'kx', target: 5, actual: 6, status: 'ecart', delta: 1, provisional: false }, { code: 'k2', kpi: 'ky', target: 15, actual: 14, status: 'ecart', delta: -1, provisional: true }] } },
    { day: 2, actuals: { k2: 16 }, closed: true, expected: { ok: true, gaps: [{ code: 'k1', kpi: 'kx', target: 5, actual: null, status: 'inconnu', delta: null, provisional: false }, { code: 'k2', kpi: 'ky', target: 15, actual: 16, status: 'atteint', delta: 1, provisional: false }] } }] },
];
V.alerts = [
  { name: 'phase b : seuil fixe franchi, seuil par age non franchi', phase: 'b', day: 6, values: { k1: 7, k2: 30 }, expected: { ok: true, alerts: [{ code: 'a1', kpi: 'k1', value: 7, threshold: 6, severity: 'attention' }] } },
  { name: 'phase a : seuil par age (20 au jour 4), blocage propose', phase: 'a', day: 4, values: { k1: 7, k2: 10 }, expected: { ok: true, alerts: [{ code: 'a2', kpi: 'k2', value: 10, threshold: 20, severity: 'info', blocks: ['ventes'] }] } },
  { name: 'hors parcours (phase nulle) : seules les alertes sans phase', phase: null, day: 12, values: { k1: 9, k2: 1 }, expected: { ok: true, alerts: [{ code: 'a2', kpi: 'k2', value: 1, threshold: 32, severity: 'info', blocks: ['ventes'] }] } },
];

// ---- resolution global + org -----------------------------------------------------------------------------------------------------
const ov = (o) => ({ kind: 'parcours', code: 'mini', version: '0.1.0', level: 'org', base: { code: 'mini', version_range: '^1.0.0' }, ...o });
V.resolution = [
  { name: 'sans surcharge', global: 'mini', overlay: null, expected: { stamp: 'global:mini@1.0.0', rejected: [], base_incompatible: false } },
  { name: 'base incompatible : le global reprend la main', global: 'mini', overlay: ov({ base: { code: 'mini', version_range: '^2.0.0' }, tasks: [{ code: 't_org', day: 6, category: 'c' }] }), expected: { stamp: 'global:mini@1.0.0', rejected: [], base_incompatible: true, task_codes: ['t_daily', 't_j5', 't_crit', 't_rec', 't_param'] } },
  { name: 'ajout d une tache de la Structure', global: 'mini', overlay: ov({ tasks: [{ code: 't_org', day: 6, category: 'c' }] }), expected: { stamp: 'global:mini@1.0.0+org:mini@0.1.0', rejected: [], task_codes: ['t_daily', 't_j5', 't_crit', 't_rec', 't_param', 't_org'] } },
  { name: 'jour deplace de 2 accepte ; criticite abaissee refusee', global: 'mini', overlay: ov({ tasks: [{ code: 't_j5', day: 7 }, { code: 't_crit', critical: false }] }), expected: { rejected: [{ property: 'tasks.t_crit.critical', reason: 'verrouillee' }], task: { t_j5: { day: 7 }, t_crit: { critical: true } } } },
  { name: 'jour deplace de 4 : borne', global: 'mini', overlay: ov({ tasks: [{ code: 't_j5', day: 9 }] }), expected: { rejected: [{ property: 'tasks.t_j5.day', reason: 'bornee' }], task: { t_j5: { day: 5 } } } },
  { name: 'phases verrouillees', global: 'mini', overlay: ov({ phases: [{ code: 'a', from_day: 0, to_day: 9 }] }), expected: { rejected: [{ property: 'phases', reason: 'verrouillee' }] } },
  { name: 'fenetre d un soin elargie sans politique : refusee quand meme (SEC-PARC-36)', global: 'mini', overlay: ov({ health_steps: [{ code: 's1', window: { before_days: 0, after_days: 3 } }] }), expected: { rejected: [{ property: 'health_steps.s1.window', reason: 'desserrement' }], step: { s1: { window: { before_days: 0, after_days: 1 } } } } },
  { name: 'verrous de la Structure : resserrent seulement (SEC-PARC-41)', global: 'mini', overlay: ov({ param_locks: [{ code: 'p_day', max: 8 }, { code: 'p_dec', min: 0.5 }, { code: 'p_ch', value: 'b' }, { code: 'zz', adjustable: false }, { code: 'p_fixed', adjustable: true }] }), expected: { rejected: [{ property: 'param_locks.p_dec', reason: 'desserrement' }, { property: 'param_locks.zz', reason: 'inconnu' }, { property: 'param_locks.p_fixed', reason: 'desserrement' }], param: { p_day: { max: 8, default: 7, adjustable: true, locked_by_org: true }, p_ch: { default: 'b', adjustable: false, locked_by_org: true }, p_dec: { min: 1 } } } },
  { name: 'valeur imposee hors des bornes du parent', global: 'mini', overlay: ov({ param_locks: [{ code: 'p_day', value: 10 }] }), expected: { rejected: [{ property: 'param_locks.p_day', reason: 'desserrement' }], param: { p_day: { default: 7, adjustable: true } } } },
  // Revue du moteur S6 : aucun desserrement temporel d un element protege conserve.
  { name: 'S6 sans politique : decalage d une etape sanitaire refuse', global: 'mini', global_patch: { override: null }, overlay: ov({ health_steps: [{ ...mini.health_steps[0], offset_days: 6 }] }), expected: { rejected: [{ property: 'health_steps.s1.offset_days', reason: 'desserrement' }], step: { s1: { offset_days: 4 } } } },
  { name: 'S6 : decalage d une etape sous politique bornee explicite du global : accepte dans la borne', global: 'mini', global_patch: { override: { ...mini.override, 'health_steps.offset_days': { policy: 'bornee', min_delta: -2, max_delta: 2 } } }, overlay: ov({ health_steps: [{ code: 's1', offset_days: 5 }] }), expected: { rejected: [], step: { s1: { offset_days: 5 } } } },
  { name: 'S6 sans politique : maladie d une etape changee refusee', global: 'mini', global_patch: { override: null }, overlay: ov({ health_steps: [{ ...mini.health_steps[0], disease: 'd2' }] }), expected: { rejected: [{ property: 'health_steps.s1.disease', reason: 'desserrement' }], step: { s1: { disease: 'd1' } } } },
  { name: 'S6 sans politique : periode d une tache critique allongee refusee, tache critique retiree restauree', global: 'mini', global_patch: { override: null, tasks: mini.tasks.map((t) => (t.code === 't_rec' ? { ...t, critical: true } : t)) }, overlay: ov({ tasks: [{ ...mini.tasks[3], critical: true, every_days: 6 }] }), expected: { rejected: [{ property: 'tasks.t_crit', reason: 'desserrement' }, { property: 'tasks.t_rec.every_days', reason: 'desserrement' }], task: { t_rec: { every_days: 3 } } } },
  // B1 (revue v2) : global SANS aucune politique : le resserrement ne depend pas des verrous declares.
  { name: 'B1 sans politique : etape sanitaire (critique par defaut) passee a critical false refusee', global: 'mini', global_patch: { override: null }, overlay: ov({ health_steps: [{ ...mini.health_steps[0], critical: false }] }), expected: { rejected: [{ property: 'health_steps.s1.critical', reason: 'desserrement' }], critical_effective: { 'health_steps.s1': true } } },
  { name: 'B1 sans politique : tache critique passee a critical false refusee, taches non critiques retirables', global: 'mini', global_patch: { override: null }, overlay: ov({ tasks: [{ ...mini.tasks[2], critical: false }] }), expected: { rejected: [{ property: 'tasks.t_crit.critical', reason: 'desserrement' }], task_codes: ['t_crit'], critical_effective: { 'tasks.t_crit': true } } },
  { name: 'B1 sans politique : parametre sanitaire rendu ajustable, borne elargie', global: 'mini', global_patch: { override: null, budget_lines: [], budget_loss_param: null, params: mini.params.map((p) => (p.code === 'p_fixed' ? { ...p, sanitary: true } : p)) }, overlay: ov({ params: [{ ...mini.params[0], min: 5 }, { ...mini.params[4], sanitary: false, adjustable: true }] }), expected: { rejected: [{ property: 'params.p_day.min', reason: 'desserrement' }, { property: 'params.p_fixed.sanitary', reason: 'desserrement' }, { property: 'params.p_fixed.adjustable', reason: 'desserrement' }], param: { p_day: { min: 6 }, p_fixed: { sanitary: true, adjustable: false } } } },
  { name: 'B1 sans politique : parametre fige retire de la liste restaure', global: 'mini', global_patch: { override: null, budget_lines: [], budget_loss_param: null }, overlay: ov({ params: [mini.params[0]] }), expected: { rejected: [{ property: 'params.p_fixed', reason: 'desserrement' }], param: { p_fixed: { adjustable: false, default: 1 } } } },
];

// ---- divers ---------------------------------------------------------------------------------------------------------------------
V.degree_days = [
  { name: 'deux jours a 25 C pour 50 degres-jours', start: '2026-03-01', required_dd: 50, temps: { '2026-03-02': 25, '2026-03-03': 25 }, reference_c: 20, expected: { ok: true, end_date: '2026-03-03', days: 2, estimated_days: 0 } },
  { name: 'sans releve : temperature de reference', start: '2026-03-01', required_dd: 50, temps: {}, reference_c: 20, expected: { ok: true, end_date: '2026-03-04', days: 3, estimated_days: 3 } },
  { name: 'dixiemes de degre exacts (24,5 + 24,5 < 50)', start: '2026-03-01', required_dd: 50, temps: { '2026-03-02': 24.5, '2026-03-03': 24.5 }, reference_c: 20, expected: { ok: true, end_date: '2026-03-04', days: 3, estimated_days: 1 } },
  { name: 'releve aberrant remplace par la reference', start: '2026-03-01', required_dd: 25, temps: { '2026-03-02': 60 }, reference_c: 25, expected: { ok: true, end_date: '2026-03-02', days: 1, estimated_days: 1 } },
  { name: 'besoin nul', start: '2026-03-01', required_dd: 0, temps: {}, reference_c: 20, expected: { ok: false, error: 'invalid_required' } },
];
V.withdrawal = [
  { name: 'notice 7, plancher 10 : 10', act: '2026-03-01', product_days: 7, floor_days: 10, expected: { ok: true, until: '2026-03-11' } },
  { name: 'notice inconnue, plancher 5', act: '2026-03-01', product_days: null, floor_days: 5, expected: { ok: true, until: '2026-03-06' } },
  { name: 'ni notice ni plancher', act: '2026-03-01', product_days: null, floor_days: null, expected: { ok: true, until: null } },
  { name: 'notice 12 plus longue que le plancher', act: '2026-03-01', product_days: 12, floor_days: 7, expected: { ok: true, until: '2026-03-13' } },
];
V.anchor = [
  { name: 'vente visee le 16 juin, jour cible 9 : jour 0 le 7 juin', doc: 'mini', patch: { anchor: { type: 'cible', target_day: 9 } }, target: '2026-06-16', expected: { ok: true, start_date: '2026-06-07', start_day: 0 } },
  { name: 'parcours sans ancre cible', doc: 'mini', target: '2026-06-16', expected: { ok: false, error: 'not_anchored' } },
];
V.health = [
  { name: 'etapes du parcours vers un protocole du moteur de rappels', doc: 'mini', diseases: null, expected: { ok: true, protocol: { kind: 'vaccination_protocol', code: 'parcours.mini', species: 'esp_a', reference: 'start_date', mandatory: false, steps: [{ code: 's1', disease: 'd1', offset_days: 4 }] }, ignored: [] } },
  { name: 'P-14 : etape close avant un deplacement de la date ignoree par le moteur de rappels', doc: 'mini', diseases: null, closed_steps: ['s1'], expected: { ok: true, protocol: { steps: [] }, ignored: [{ step: 's1', reason: 'close' }] } },
  { name: 'MP03 : etape suivant un parametre ajuste (9 - 2 = jour 7) dans le protocole du moteur de rappels', doc: 'mini', patch: { health_steps: [{ code: 's2', disease: 'd2', day_param: 'p_day', day_param_offset: -2 }] }, diseases: null, values: { p_day: 9 }, expected: { ok: true, protocol: { steps: [{ code: 's2', disease: 'd2', offset_days: 7 }] }, ignored: [] } },
  { name: 'maladie absente de la pile : etape ecartee', doc: 'mini', diseases: ['x'], expected: { ok: true, protocol: { steps: [] }, ignored: [{ step: 's1', reason: 'maladie_inconnue' }] } },
];
// B4 : chaque entree porte un id (UUID v4 du client en production ; ici un texte stable e1, e2... par cas), ajoute en
// fin de generation aux entrees qui n'en ont pas ; `__noid` force une entree sans id (cas de refus).
const withIds = (spec) => {
  if (spec && Array.isArray(spec.entries)) {
    spec.entries = spec.entries.map((e, i) => {
      if (!e || typeof e !== 'object' || Array.isArray(e)) return e;
      if (e.__noid) { const { __noid, ...x } = e; return x; }
      return e.id === undefined ? { id: `e${i + 1}`, ...e } : e;
    });
  }
  return spec;
};
V.generation.forEach(withIds);
V.reminders.forEach((c) => withIds(c.generation));
V.report.forEach((c) => withIds(c.generation));
V.remap = [
  { name: 'point 16 : bascule de version le 8 mars, t_daily passe a un jour sur deux : rattachement par code et jour du parcours', old: 'mini', new: 'mini', new_patch: { tasks: mini.tasks.map((t) => (t.code === 't_daily' ? { ...t, every_days: 2 } : t)) }, enrollment: E, switched_at: '2026-03-08T00:00:00Z',
    entries: [
      { id: 'e1', key: 't_daily#2', state: 'fait', done_date: '2026-03-03', at: '2026-03-03T08:00:00Z' },
      { id: 'e2', key: 't_daily#1', state: 'fait', done_date: '2026-03-02', at: '2026-03-02T08:00:00Z' },
      { id: 'e3', key: 't_j5#0', state: 'fait', done_date: '2026-03-06', at: '2026-03-06T08:00:00Z' },
      { id: 'e4', key: 't_daily#0', state: 'fait', done_date: '2026-03-01', at: '2026-03-09T08:00:00Z' },
    ],
    expected: { ok: true, orphans: ['t_daily#1'], orphan_entry_ids: ['e2'], entries: [{ id: 'e1', key: 't_daily#1', previous_key: 't_daily#2' }, { id: 'e3', key: 't_j5#0' }, { id: 'e4', key: 't_daily#0' }] } },
];
V.start_preview = [
  { name: 'P-14 apercu : avancer de 2 jours le 4 mars ferme 3 occurrences ouvertes', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01', start_day: 0 }, journal: [], candidate: { date: '2026-02-27', at: '2026-03-04T08:00:00Z' }, expected: { ok: true, accepted: true, closing: [{ key: 't_rec#0', due_date_before: '2026-03-03', due_date_after: '2026-03-01', critical: false }, { key: 't_daily#3', due_date_before: '2026-03-04', due_date_after: '2026-03-02', critical: false }, { key: 't_crit#0', due_date_before: '2026-03-04', due_date_after: '2026-03-02', critical: true }] } },
  { name: 'P-14 apercu : reculer de 3 jours ne ferme rien', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01', start_day: 0 }, journal: [], candidate: { date: '2026-03-04', at: '2026-03-04T08:00:00Z' }, expected: { ok: true, accepted: true, closing: [] } },
  { name: 'P-14 apercu : apres une realisation, refus fige annonce', doc: 'mini', ctx: { currency: 'XAF', start_date: '2026-03-01', start_day: 0, first_realisation_at: '2026-03-01T09:00:00Z' }, journal: [], candidate: { date: '2026-03-02', at: '2026-03-02T08:00:00Z' }, expected: { ok: true, accepted: false, reason: 'fige', closing: [] } },
];
V.business_date = [
  { name: 'Douala (+60) : 23 h 30 UTC le 3 = 4 mars', at: '2026-03-03T23:30:00Z', offset: 60, expected: '2026-03-04' },
  { name: 'UTC : meme instant = 3 mars', at: '2026-03-03T23:30:00Z', offset: 0, expected: '2026-03-03' },
  { name: 'decalage negatif : 00 h 30 UTC le 4 = 3 mars', at: '2026-03-04T00:30:00.000Z', offset: -60, expected: '2026-03-03' },
  { name: 'fin d annee', at: '2026-12-31T23:59:59.999Z', offset: 60, expected: '2027-01-01' },
  { name: 'horodatage avec decalage refuse (UTC seulement)', at: '2026-03-03T23:30:00+01:00', offset: 60, expected: null },
];
V.first_realisation = [
  { name: 'plus petit at des entrees fait lisibles ; annulations, entrees sans id ou sans date ignorees', entries: [
    { id: 'e1', key: 'a#0', state: 'fait', done_date: '2026-03-02', at: '2026-03-02T08:00:00Z' },
    { id: 'e2', key: 'a#1', state: 'annule', reason: 'meteo', at: '2026-03-01T08:00:00Z' },
    { key: 'a#2', state: 'fait', done_date: '2026-03-01', at: '2026-03-01T07:00:00Z' },
    { id: 'e4', key: 'a#3', state: 'fait', at: '2026-03-01T06:00:00Z' },
    { id: 'e5', key: 'zz#0', state: 'fait', done_date: '2026-03-01', at: '2026-03-01T09:00:00.5Z' },
  ], expected: '2026-03-01T09:00:00.500Z' },
  { name: 'realisation datee dans le futur par le client, recue plus tot : min(at, received_at)', entries: [{ id: 'e1', key: 'a#0', state: 'fait', done_date: '2026-03-02', at: '2026-03-08T08:00:00Z', received_at: '2026-03-02T08:00:00Z' }, { id: 'e2', key: 'a#1', state: 'fait', done_date: '2026-03-03', at: '2026-03-03T08:00:00Z' }], expected: '2026-03-02T08:00:00.000Z' },
  { name: 'aucune realisation', entries: [{ id: 'e1', key: 'a#0', state: 'reporte', reason: 'meteo', new_date: '2026-03-04', at: '2026-03-01T08:00:00Z' }], expected: null },
];
V.task_log_id = [
  { name: 'RFC 4122 annexe B : espace DNS, www.example.com (controle de l implementation v5)', namespace: '6ba7b810-9dad-11d1-80b4-00c04fd430c8', name_input: 'www.example.com', expected: '2ed6657d-e927-568b-95e1-2665a8aea6a2' },
  { name: 'ligne du 4 mars : inscription en majuscules mise en minuscules', enrollment_id: '3F1C1E2A-1B2C-4D3E-8F90-1234567890AB', log_date: '2026-03-04', expected: 'd84b6b9c-9e19-5319-9098-73dc37edbe97' },
  { name: 'ligne du 5 mars', enrollment_id: '3f1c1e2a-1b2c-4d3e-8f90-1234567890ab', log_date: '2026-03-05', expected: 'e0a95dba-e70d-5367-b669-f73a89495800' },
];
writeFileSync(out, JSON.stringify(V, null, 1) + '\n');
console.log('written');
