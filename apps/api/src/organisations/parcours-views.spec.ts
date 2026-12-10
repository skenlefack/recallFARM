import { readFileSync } from 'fs';
import { resolve } from 'path';
import { aggregateOut, farmDetail, journalEntry } from './parcours-adjustments-view';
import { OrgParcError } from './parcours-errors';
import { executionRowOut, statsOut, type ExecutionRowSnapshot } from './parcours-execution-view';
import { cellOut, cellsOut, indicatorOut, roundRate, type SnapshotRow } from './parcours-impact-view';
import { kpiLabel, lookup, paramLabel, parcoursLabel, preferredLang } from './parcours-labels';
import { ceilingsOf, dtoOfPolicy, messagingIssues, partialOfDto, policyOfDto, rejectionIssues, usageOf, type MessagingDto } from './parcours-messaging-policy';
import { periodBounds } from './parcours-org.service';

const DOC = {
  code: 'p1',
  title_key: 'titre',
  i18n: { fr: { titre: 'Parcours un', k_m: 'Mortalite du parcours', pj: 'Age de vente' }, en: { titre: 'Path one' } },
  kpis: [{ code: 'k_m', kpi: 'mortalite_cumulee' }, { code: 'k_x', kpi: 'autre' }],
  params: [{ code: 'age', label_key: 'pj' }, { code: 'nolabel' }],
};
const ctx = (lang = 'fr') => ({ doc: DOC, packI18n: { fr: { autre: 'Autre indicateur' } }, lang });

describe('labels (x-labels)', () => {
  it('Accept-Language: first entry, two letters, fr by default', () => {
    expect(preferredLang('en-GB,fr;q=0.8')).toBe('en');
    expect(preferredLang(['fr-CM'])).toBe('fr');
    expect(preferredLang(undefined)).toBe('fr');
    expect(preferredLang('*')).toBe('fr');
  });
  it('lookup falls back to fr, ignores empty and inherited keys, cuts at 200', () => {
    expect(lookup(DOC.i18n, 'en', 'titre')).toBe('Path one');
    expect(lookup(DOC.i18n, 'en', 'pj')).toBe('Age de vente');
    expect(lookup({ fr: { a: '  ' } }, 'fr', 'a')).toBeNull();
    expect(lookup(DOC.i18n, 'fr', 'toString')).toBeNull();
    expect(lookup(null, 'fr', 'a')).toBeNull();
    expect(lookup({ fr: { a: 'x'.repeat(300) } }, 'fr', 'a')).toHaveLength(200);
  });
  it('parcours, kpi and param labels, else the code', () => {
    expect(parcoursLabel(DOC, 'p1', 'en')).toBe('Path one');
    expect(parcoursLabel(null, 'p1', 'fr')).toBe('p1');
    expect(kpiLabel(DOC, null, 'mortalite_cumulee', 'fr')).toBe('Mortalite du parcours');
    expect(kpiLabel(DOC, { fr: { autre: 'Autre indicateur' } }, 'autre', 'fr')).toBe('Autre indicateur');
    expect(kpiLabel(null, null, 'zz', 'fr')).toBe('zz');
    expect(paramLabel([DOC], 'age', 'fr')).toBe('Age de vente');
    expect(paramLabel([DOC], 'nolabel', 'fr')).toBe('nolabel');
  });
});

const row = (o: Partial<SnapshotRow> = {}): SnapshotRow => ({
  period: '2026-Q4',
  speculation: 'spec_a',
  parcours: 'p1',
  observance_class: 'forte',
  masked: false,
  contributors: 6,
  indicators: [{ kpi: 'mortalite_cumulee', kind: 'nombre', direction: 'max', contributors: 6, before: 8, now: 4, target: 5, evolution: 'amelioration', gap: 'atteint' }],
  on_time_bp: 8000,
  on_time_contributors: 6,
  ...o,
});

describe('impact cell (SEC-PARC-31, F6, revue DI-PARC-02)', () => {
  it('published cell: owners, label, indicators with their contributors, rate with 5 contributors', () => {
    const c = cellOut(row(), ctx())!;
    // counts published by multiples of 5, rounded down (x-impact.org_counts)
    expect(c).toMatchObject({ masked: false, contributors: 5, observance_class: 'forte', parcours_label: 'Parcours un', on_time_bp: 8000, on_time_contributors: 5 });
    expect(c.indicators![0]).toMatchObject({ kpi: 'mortalite_cumulee', label: 'Mortalite du parcours', contributors: 5, now: 4, gap: 'atteint' });
    expect(cellOut(row({ contributors: 12, on_time_contributors: 19 }), ctx())).toMatchObject({ contributors: 10, on_time_contributors: 15 });
    expect(c).not.toHaveProperty('farms');
  });
  it('masked cell: dimensions and class only, no label nor value', () => {
    const c = cellOut(row({ masked: true, contributors: null, indicators: null, on_time_bp: null, on_time_contributors: null }), ctx())!;
    expect(c).toEqual({ period: '2026-Q4', speculation: 'spec_a', parcours: 'p1', parcours_label: null, observance_class: 'forte', masked: true, contributors: null, indicators: null, on_time_bp: null, on_time_contributors: null });
  });
  it('a faulty row under 5 owners is masked anyway (second line of defence); the old column farms is read too', () => {
    expect(cellOut(row({ contributors: 4 }), ctx())).toMatchObject({ masked: true, contributors: null, indicators: null, parcours_label: null });
    expect(cellOut(row({ indicators: null }), ctx())).toMatchObject({ masked: true });
    const legacy = { ...row(), farms: 7 } as SnapshotRow;
    delete legacy.contributors;
    expect(cellOut(legacy, ctx())).toMatchObject({ masked: false, contributors: 5 });
  });
  it('a row without class is not a cell; the 3 classes are always rendered, missing ones masked', () => {
    expect(cellOut(row({ observance_class: null }), ctx())).toBeNull();
    const cells = cellsOut([row({ observance_class: null }), row({ observance_class: 'moyenne' })], () => ctx());
    expect(cells.map((c) => [c.observance_class, c.masked])).toEqual([['faible', true], ['moyenne', false], ['forte', true]]);
    expect(cellsOut([], () => ctx())).toEqual([]);
    // rollups of the speculation are never served (x-impact.org_rollups), even with classes
    expect(cellsOut([row({ parcours: null, observance_class: null }), row({ parcours: null, observance_class: 'forte' })], () => ctx())).toEqual([]);
  });
  it('rates by steps of 500 bp, ties upwards; none without 5 contributors; speculation cell has no parcours label', () => {
    expect([roundRate(7778), roundRate(3750), roundRate(3749), roundRate(10000), roundRate(0)]).toEqual([8000, 4000, 3500, 10000, 0]);
    expect(cellOut(row({ on_time_bp: 8123 }), ctx())!.on_time_bp).toBe(8000);
    expect(cellOut(row({ on_time_contributors: 4 }), ctx())).toMatchObject({ on_time_bp: null, on_time_contributors: null });
    expect(cellOut(row({ on_time_bp: 12000 }), ctx())!.on_time_bp).toBeNull();
    expect(cellOut(row({ parcours: null }), ctx())!.parcours_label).toBeNull();
  });
  it('indicator under 5 contributors: values, label and gap removed, evolution inconnu', () => {
    const i = indicatorOut({ kpi: 'k', kind: 'nombre', direction: 'min', contributors: 4, before: 1, now: 2, target: 3, evolution: 'stable', gap: 'atteint' }, ctx())!;
    expect(i).toEqual({ kpi: 'k', contributors: null, kind: 'nombre', direction: 'min', label: null, before: null, now: null, target: null, evolution: 'inconnu' });
    expect(indicatorOut({ kpi: 'k', contributors: null }, ctx())).toMatchObject({ contributors: null, now: null });
  });
  it('amounts are Money only; anything else is null; invalid entries dropped', () => {
    const i = indicatorOut({ kpi: 'marge', kind: 'montant', direction: 'max', contributors: 5, before: 12.5, now: { amount_minor: 7000, currency: 'XAF' }, target: { amount_minor: 1.5, currency: 'XAF' }, evolution: '??', provisional: true }, ctx())!;
    expect(i).toMatchObject({ before: null, now: { amount_minor: 7000, currency: 'XAF' }, target: null, evolution: 'inconnu', provisional: true });
    expect('gap' in i).toBe(false);
    expect(indicatorOut({ kpi: 'Bad Code' }, ctx())).toBeNull();
    expect(indicatorOut('x', ctx())).toBeNull();
    expect(indicatorOut({ kpi: 'k', kind: 'nombre', contributors: 5, now: Number.NaN }, ctx())!.now).toBeNull();
  });
});

describe('adjustments (SEC-PARC-43)', () => {
  it('aggregate rows are re-masked; median needs 5 contributors; shares by steps of 500 bp', () => {
    expect(aggregateOut({ param: 'age', masked: false, share_contributors: 4, contributors: 4, median: 40, share_adjusted_bp: 1000 }, [DOC], 'fr')).toEqual({
      param: 'age', param_label: null, masked: true, share_contributors: null, contributors: null, median: null, share_adjusted_bp: null,
    });
    expect(aggregateOut({ param: 'age', masked: false, share_contributors: 8, contributors: 3, median: 40, share_adjusted_bp: 3750 }, [DOC], 'fr')).toEqual({
      // counts coarsened to a multiple of 5, null under 5 (review F1)
      param: 'age', param_label: 'Age de vente', masked: false, share_contributors: 5, contributors: null, median: null, share_adjusted_bp: 4000,
    });
    expect(aggregateOut({ param: 'm', masked: false, share_contributors: 8, contributors: 6, median: { amount_minor: 500, currency: 'XAF' }, share_adjusted_bp: null }, [], 'fr')).toMatchObject({ median: { amount_minor: 500, currency: 'XAF' }, share_adjusted_bp: null });
    expect(aggregateOut({ param: 'm', masked: false, share_contributors: 8, contributors: 6, median: 'x', share_adjusted_bp: 20000 }, [], 'fr')).toMatchObject({ median: null, share_adjusted_bp: null });
    expect(aggregateOut({ param: 'm', masked: false, share_contributors: 8, contributors: 6, median: 2.5 }, [], 'fr')!.median).toBe(2.5);
    expect(aggregateOut({ param: 'BAD' }, [], 'fr')).toBeNull();
    expect(aggregateOut(null, [], 'fr')).toBeNull();
  });

  it('farm detail replays the journal with the engine: codes and counts only, never the free texts', () => {
    const mini = JSON.parse(readFileSync(resolve(__dirname, '../../../../packages/params/vectors/parcours.json'), 'utf8')).fixtures.mini;
    const at = (h: number) => `2026-10-0${h}T08:00:00.000Z`;
    const journal = [
      journalEntry({ id: '00000000-0000-4000-8000-000000000001', type: 'param', at: at(1), received_at: null, payload: { code: 'p_day', value: 8 } }),
      journalEntry({ id: '00000000-0000-4000-8000-000000000002', type: 'param', at: at(2), received_at: null, payload: { code: 'p_dec', value: 3 } }),
      journalEntry({ id: '00000000-0000-4000-8000-000000000003', type: 'revert', at: at(3), received_at: null, payload: { target: '00000000-0000-4000-8000-000000000002' } }),
      journalEntry({ id: '00000000-0000-4000-8000-000000000004', type: 'task_add', at: at(4), received_at: at(4), payload: { task: { code: 'f_secret', label: 'Texte prive de la ferme', day: 2 } } }),
      journalEntry({ id: '00000000-0000-4000-8000-000000000005', type: 'reminder_off', at: at(5), received_at: null, payload: { task: 't_j5' } }),
      journalEntry({ id: '00000000-0000-4000-8000-000000000006', type: 'param', at: at(6), received_at: null, payload: 'not an object' }),
    ];
    expect(journal[0]).toEqual({ code: 'p_day', value: 8, id: '00000000-0000-4000-8000-000000000001', type: 'param', at: at(1) });
    const d = farmDetail([{ doc: mini, currency: 'XAF', start_date: '2026-10-01', start_day: 0, utc_offset_minutes: 60, journal }]);
    expect(d).toEqual({ adjusted_params: ['p_day'], reminders_off: 1, personal_tasks: 1 });
    expect(JSON.stringify(d)).not.toContain('Texte prive');
    expect(farmDetail([{ doc: mini, currency: 'bad', start_date: '2026-10-01', start_day: 0, utc_offset_minutes: 0, journal }])).toEqual({ adjusted_params: [], reminders_off: 0, personal_tasks: 0 });
  });

  it('period bounds of quarters and semesters', () => {
    expect(periodBounds('2026-Q4')).toEqual({ start: '2026-10-01', end: '2026-12-31' });
    expect(periodBounds('2026-S1')).toEqual({ start: '2026-01-01', end: '2026-06-30' });
    expect(periodBounds('2026-S2')).toEqual({ start: '2026-07-01', end: '2026-12-31' });
  });
});

const GLOBAL = {
  kind: 'task_tracking_policy', code: 'suivi_taches', optional_statuses: ['reportee'], grave_delay_days: 3,
  reminders: { before_open_days: 1, at_close: true, after_close_days: 2, critical_reminders: true, escalation: { after_close_days: 3, to: ['organisation', 'veterinaire'], critical_only: true } },
  limits: { max_personal_tasks: 20, max_relances_per_task: 3, external_per_farm_day: 2, quiet_hours: { from: '20:00', to: '07:00' } },
  recalc: 'preserver_realisees', reasons: ['autre'], override: { recalc: { policy: 'verrouillee' } },
};
const dto = (o: Partial<MessagingDto['limits']> = {}, r: Partial<MessagingDto['reminders']> = {}): MessagingDto => ({
  reminders: { before_open_days: 1, at_close: true, after_close_days: 2, ...r },
  limits: { external_per_farm_day: 2, max_relances_per_task: 3, quiet_hours: { from: '20:00', to: '07:00' }, ...o },
});

describe('messaging policy (D-17 P-12, SEC-PARC-37, 42)', () => {
  it('ceilings: P-12, lowered by a stricter upper policy', () => {
    expect(ceilingsOf(GLOBAL)).toEqual({ external_per_farm_day: 2, max_relances_per_task: 3, quiet_hours_default: { from: '20:00', to: '07:00' } });
    expect(ceilingsOf({ limits: { external_per_farm_day: 1, max_relances_per_task: 9, quiet_hours: { from: '21:00', to: '06:00' } } })).toEqual({ external_per_farm_day: 1, max_relances_per_task: 3, quiet_hours_default: { from: '21:00', to: '06:00' } });
    expect(ceilingsOf(null)).toEqual({ external_per_farm_day: 2, max_relances_per_task: 3, quiet_hours_default: { from: '20:00', to: '07:00' } });
  });

  it('dto of a policy; without policy: zeros and P-12 quiet hours, never an invented reminder', () => {
    expect(dtoOfPolicy(GLOBAL, null)).toEqual({ ...dto(), reminders: { ...dto().reminders, escalation: { after_close_days: 3, to: ['organisation', 'veterinaire'], critical_only: true } }, monthly_budget: null });
    expect(dtoOfPolicy(null, { amount_minor: 5, currency: 'XAF' })).toEqual({
      reminders: { before_open_days: 0, at_close: false, after_close_days: 0, escalation: null },
      limits: { external_per_farm_day: 0, max_relances_per_task: 0, quiet_hours: { from: '20:00', to: '07:00' } },
      monthly_budget: { amount_minor: 5, currency: 'XAF' },
    });
  });

  it('policyOfDto keeps the upper fields, drops override, keeps or removes the escalation', () => {
    const p = policyOfDto(dto({}, { before_open_days: 3 }), GLOBAL);
    expect(p).not.toHaveProperty('override');
    expect(p).toMatchObject({ kind: 'task_tracking_policy', grave_delay_days: 3, reminders: { before_open_days: 3, critical_reminders: true, escalation: GLOBAL.reminders.escalation } });
    expect(policyOfDto(dto({}, { escalation: null }), GLOBAL).reminders).not.toHaveProperty('escalation');
    const e = { after_close_days: 1, to: ['organisation'], critical_only: false };
    expect((policyOfDto(dto({}, { escalation: e }), GLOBAL).reminders as Record<string, unknown>).escalation).toEqual(e);
    expect(policyOfDto(dto(), null)).toMatchObject({ kind: 'task_tracking_policy', limits: { external_per_farm_day: 2 } });
  });

  it('partialOfDto: only the differences with the upper policy, never a locked key', () => {
    expect(partialOfDto(dto(), GLOBAL)).toEqual({ kind: 'task_tracking_policy', code: 'suivi_taches' });
    const e = { after_close_days: 1, to: ['organisation'], critical_only: false };
    expect(partialOfDto(dto({ external_per_farm_day: 1, quiet_hours: { from: '21:00', to: '06:00' } }, { at_close: false, escalation: e }), GLOBAL)).toEqual({
      kind: 'task_tracking_policy', code: 'suivi_taches', reminders: { at_close: false, escalation: e }, limits: { external_per_farm_day: 1, quiet_hours: { from: '21:00', to: '06:00' } },
    });
    expect(partialOfDto(dto({}, { escalation: { ...GLOBAL.reminders.escalation } }), GLOBAL)).not.toHaveProperty('reminders');
    // jsonb stores {"to", "from"}: still the same value, not restated
    const stored = { ...GLOBAL, limits: { ...GLOBAL.limits, quiet_hours: { to: '07:00', from: '20:00' } } };
    expect(partialOfDto(dto(), stored)).toEqual({ kind: 'task_tracking_policy', code: 'suivi_taches' });
    expect(partialOfDto(dto(), null)).toMatchObject({ kind: 'task_tracking_policy', reminders: { before_open_days: 1 } });
  });

  it('issues: ceilings (P-12), weakened reminders and missing upper policy', () => {
    expect(messagingIssues(dto(), policyOfDto(dto(), GLOBAL), GLOBAL, ceilingsOf(GLOBAL))).toEqual([]);
    const over = dto({ external_per_farm_day: 50, max_relances_per_task: 9 });
    const codes = messagingIssues(over, policyOfDto(over, GLOBAL), GLOBAL, ceilingsOf(GLOBAL)).map((i) => `${i.path}:${i.code}`);
    expect(codes).toEqual(expect.arrayContaining(['limits.external_per_farm_day:plafond', 'limits.max_relances_per_task:plafond']));
    expect(codes.filter((c) => c.startsWith('limits.external_per_farm_day'))).toHaveLength(2); // ceiling + quota above the upper level
    const weak = dto({ max_relances_per_task: 1 }, { at_close: false, escalation: null });
    expect(messagingIssues(weak, policyOfDto(weak, GLOBAL), GLOBAL, ceilingsOf(GLOBAL)).map((i) => i.code)).toEqual(['rappel_affaibli', 'rappel_affaibli', 'rappel_affaibli']);
    const quiet = dto({ quiet_hours: { from: '19:00', to: '08:00' } });
    expect(messagingIssues(quiet, policyOfDto(quiet, GLOBAL), GLOBAL, ceilingsOf(GLOBAL))[0]).toMatchObject({ path: 'limits.quiet_hours', code: 'rappel_affaibli' });
    expect(messagingIssues(dto(), policyOfDto(dto(), null), null, ceilingsOf(null)).map((i) => i.code)).toContain('politique_superieure_absente');
  });

  it('resolution refusals of the policy become issues', () => {
    expect(
      rejectionIssues(
        [
          { kind: 'task_tracking_policy', code: 'suivi_taches', property: 'limits.quiet_hours', reason: 'bornee' },
          { kind: 'kpi', code: 'suivi_taches', property: 'x', reason: 'bornee' },
        ],
        'suivi_taches',
      ),
    ).toEqual([{ path: 'limits.quiet_hours', code: 'refuse_par_politique', message: 'valeur refusee par la politique du niveau superieur (bornee)' }]);
  });

  it('usage: by channel in the currency of the Structure, refused sends, budget used', () => {
    const u = usageOf(
      [
        { channel: 'sms', status: 'envoye', currency: 'XAF', messages: 10, cost_minor: 250 },
        { channel: 'sms', status: 'delivre', currency: 'XAF', messages: 2, cost_minor: 50 },
        { channel: 'voice', status: 'envoye', currency: 'XAF', messages: 1, cost_minor: 100 },
        { channel: 'whatsapp', status: 'envoye', currency: 'EUR', messages: 1, cost_minor: 999 },
        { channel: 'sms', status: 'echoue', currency: 'XAF', messages: 4, cost_minor: 0 },
        { channel: 'sms', status: 'ignore', currency: null, messages: 3, cost_minor: null },
        { channel: 'push', status: 'envoye', currency: null, messages: 7, cost_minor: null },
      ],
      '2026-12',
      'XAF',
      { amount_minor: 1000, currency: 'XAF' },
    );
    expect(u.by_channel).toEqual([
      { channel: 'sms', messages: 12, cost: { amount_minor: 300, currency: 'XAF' } },
      { channel: 'whatsapp', messages: 1, cost: { amount_minor: 0, currency: 'XAF' } },
      { channel: 'voix', messages: 1, cost: { amount_minor: 100, currency: 'XAF' } },
      { channel: 'email', messages: 0, cost: { amount_minor: 0, currency: 'XAF' } },
    ]);
    expect(u).toMatchObject({ month: '2026-12', total_cost: { amount_minor: 400, currency: 'XAF' }, budget_used_bp: 4000, refused: 3 });
    expect(usageOf([], '2026-12', 'XAF', null)).toMatchObject({ budget: null, budget_used_bp: null, refused: 0 });
    expect(usageOf([], '2026-12', 'XAF', { amount_minor: 0, currency: 'XAF' }).budget_used_bp).toBeNull();
  });
});

const STATS = {
  on_time_bp: 8000, on_time_contributors: 10, late_mean_tenths: 15, late_contributors: 10, share_contributors: 20,
  critical_missed_bp: 500, grave_bp: 0, adjusted_bp: 1000, by_status_bp: { realisee_dans_les_delais: 8000, non_realisee: 2000, total: 40 },
};
const xrow = (o: Partial<ExecutionRowSnapshot> = {}): ExecutionRowSnapshot => ({ period: '2026-Q4', speculation: 'spec_a', parcours: 'p1', masked: false, contributors: 20, stats: STATS, ...o });

describe('execution rows (Execution_org, served as stored, x-impact.org_no_sums)', () => {
  it('published row: stats as stored, label, unknown keys and absolute counts dropped', () => {
    const r = executionRowOut(xrow(), DOC, 'en');
    expect(r).toMatchObject({ masked: false, contributors: 20, parcours_label: 'Path one' });
    expect(r.stats).toEqual({ ...STATS, by_status_bp: { realisee_dans_les_delais: 8000, non_realisee: 2000 } });
    expect(executionRowOut(xrow({ parcours: null }), DOC, 'fr').parcours_label).toBeNull();
    const legacy = { ...xrow(), farms: 6 } as ExecutionRowSnapshot;
    delete legacy.contributors;
    expect(executionRowOut(legacy, null, 'fr')).toMatchObject({ masked: false, contributors: 5, parcours_label: 'p1' });
  });
  it('masked, under 5 owners or unreadable stats: dimensions only', () => {
    const masked = { period: '2026-Q4', speculation: 'spec_a', parcours: 'p1', parcours_label: null, masked: true, contributors: null, stats: null };
    expect(executionRowOut(xrow({ masked: true }), DOC, 'fr')).toEqual(masked);
    expect(executionRowOut(xrow({ contributors: 4 }), DOC, 'fr')).toEqual(masked);
    expect(executionRowOut(xrow({ stats: 'x' }), DOC, 'fr')).toEqual(masked);
  });
  it('each value needs its own base of 5 owners and the 500 bp grid, else null', () => {
    expect(statsOut({ ...STATS, on_time_contributors: 4, late_contributors: null, share_contributors: 3 })).toEqual({
      on_time_bp: null, on_time_contributors: null, late_mean_tenths: null, late_contributors: null, share_contributors: null,
      critical_missed_bp: null, grave_bp: null, adjusted_bp: null, by_status_bp: {},
    });
    expect(statsOut({ ...STATS, on_time_bp: 8123, critical_missed_bp: 20000, adjusted_bp: -500, late_mean_tenths: 1.5, by_status_bp: { en_cours: 333 } })).toMatchObject({
      on_time_bp: null, critical_missed_bp: null, adjusted_bp: null, late_mean_tenths: null, by_status_bp: {},
    });
    expect(statsOut({ ...STATS, grave_bp: 500, grave_contributors: 20 })).toMatchObject({ grave_bp: 500, grave_contributors: 20 });
    expect(statsOut({ ...STATS, grave_bp: 500, grave_contributors: 4 })).toMatchObject({ grave_bp: null, grave_contributors: null });
    expect(statsOut({ ...STATS, critical_missed_bp: null, grave_bp: null })).toMatchObject({ critical_missed_bp: null, grave_bp: null });
    // shares of owners in default only from 20 owners of their base (x-impact.org_sensitive_min), whatever is stored
    expect(statsOut({ ...STATS, share_contributors: 15 })).toMatchObject({ share_contributors: 15, critical_missed_bp: null, grave_bp: null, adjusted_bp: 1000 });
    expect(statsOut({ ...STATS, grave_bp: 500, grave_contributors: 15 })).toMatchObject({ grave_bp: null, grave_contributors: 15 });
    expect(statsOut({ ...STATS, by_status_bp: 'x' })!.by_status_bp).toEqual({});
    expect(statsOut(null)).toBeNull();
  });
  it('owner counts coarsened to a multiple of 5 even when the snapshot is exact (review M3)', () => {
    expect(statsOut({ ...STATS, on_time_contributors: 12, late_contributors: 9, share_contributors: 23, grave_contributors: 21 })).toMatchObject({
      on_time_contributors: 10, late_contributors: 5, share_contributors: 20, grave_contributors: 20, critical_missed_bp: 500, grave_bp: 0,
    });
    // 19 owners: coarsened to 15, under the 20 of the shares in default
    expect(statsOut({ ...STATS, share_contributors: 19 })).toMatchObject({ share_contributors: 15, critical_missed_bp: null, grave_bp: null });
    expect(executionRowOut(xrow({ contributors: 13 }), null, 'fr').contributors).toBe(10);
  });
});

describe('errors', () => {
  it('PARC codes carry their contract status and code', () => {
    const e = new OrgParcError('PARC-QUOTA-PLAFOND', 'm', { issues: [] });
    expect(e.getStatus()).toBe(422);
    expect(e.getResponse()).toEqual({ error: { code: 'PARC-QUOTA-PLAFOND', message: 'm', details: { issues: [] } } });
    expect(new OrgParcError('PARC-ROLE', 'r').getStatus()).toBe(403);
  });
});
