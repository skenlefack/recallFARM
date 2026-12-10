/**
 * FICTITIOUS path documents for the tests of the farm side (BE-PARC-01): speculation `zeta`, species `esp_z`, disease `mal_z`,
 * like the other e2e packs. The code knows no species, country nor disease; these fixtures are data, never read by the API.
 */
export const ZETA_CURRENCY = 'XAF';

/** A 30-day batch path: two phases, a one-off critical task, an adjustable task, a daily task, a health step, params and budget. */
export function zetaPath(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'parcours',
    code: 'zeta_lot_30j',
    version: '1.0.0',
    level: 'global',
    speculation: 'zeta',
    subject: { type: 'batch', species: 'esp_z' },
    title_key: 'parcours.zeta_lot_30j',
    summary_key: 'parcours.zeta_lot_30j.resume',
    difficulte: 'facile',
    duration_days: 30,
    start_date_adjust: { max_days_before: 5, max_days_after: 10 },
    allow_personal_tasks: true,
    phases: [
      { code: 'debut', from_day: 0, to_day: 9 },
      { code: 'fin', from_day: 10, to_day: 29 },
    ],
    tasks: [
      { code: 'controle', phase: 'debut', day: 2, window: { before_days: 0, after_days: 1 }, critical: true, category: 'controle', reminder: { enabled: true, channel_class: 'app' } },
      {
        code: 'pesee',
        phase: 'fin',
        day: 20,
        window: { before_days: 1, after_days: 1 },
        window_adjust: { before_max: 3, after_max: 3 },
        category: 'pesee',
        reminder: { enabled: true, channel_class: 'app', farm_can_disable: true },
      },
      { code: 'eau', every_days: 7, from_day: 0, to_day: 27, window: { before_days: 0, after_days: 2 }, category: 'hygiene' },
    ],
    health_steps: [{ code: 'vacc_z', disease: 'mal_z', offset_days: 5, window: { before_days: 1, after_days: 1 }, late_limit_days: 2 }],
    params: [
      { code: 'poids_cible', type: 'decimal', default: 2, min: 1.5, max: 3, adjustable: true },
      { code: 'pertes_pct', type: 'decimal', default: 5, min: 0, max: 20, adjustable: false },
      { code: 'prix_sujet', type: 'money', by_currency: { XAF: { default: 500, min: 100, max: 2000 } }, adjustable: true },
      { code: 'prix_vente', type: 'money', by_currency: { XAF: { default: 2000, min: 500, max: 9000 } }, adjustable: true },
    ],
    kpis: [{ code: 'mort', kpi: 'mortalite_cumulee', direction: 'max', target: 5, tolerance_pct: 20 }],
    // A milestone dated by the farm (event dated at its effective date, engine review J1): from day 15, due dates follow it.
    milestones: [{ code: 'm_fin', day: 15, max_shift_days: 10, label_key: 'jalon.m_fin' }],
    budget_loss_param: 'pertes_pct',
    budget_lines: [
      { code: 'achat', kind: 'cout', basis: 'sujet_initial', quantity: 1, price_param: 'prix_sujet' },
      { code: 'vente', kind: 'recette', basis: 'sujet_final', quantity: 1, price_param: 'prix_vente' },
    ],
    i18n: { fr: { 'parcours.zeta_lot_30j': 'Lot zeta 30 j', 'parcours.zeta_lot_30j.resume': 'Un lot court.' } },
    ...over,
  };
}

/** Structure overlay of `zeta_lot_30j`: locks the target weight (SEC-PARC-41). */
export function zetaOverlay(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'parcours',
    code: 'zeta_lot_30j',
    version: '1.0.0',
    level: 'org',
    base: { code: 'zeta_lot_30j', version_range: '^1.0.0' },
    param_locks: [{ code: 'poids_cible', adjustable: false }],
    ...over,
  };
}

/** An anchored path (target date): day 0 = target - 10. */
export function zetaAnchored(): Record<string, unknown> {
  return zetaPath({ code: 'zeta_cible', anchor: { type: 'cible', target_day: 10 }, start_date_adjust: undefined });
}

/** A dog path (subject type `dog`). */
export function zetaDogPath(): Record<string, unknown> {
  return zetaPath({ code: 'zeta_chien', subject: { type: 'dog', species: 'esp_z' }, budget_lines: undefined, budget_loss_param: undefined });
}
