import { generateTasks, ParcoursDoc, taskLogId } from '../../params/engine/parcours';
import { CloseDto, dtoErrors, TasksQuery } from './parcours.dto';
import { zetaAnchored, zetaDogPath, zetaOverlay, zetaPath } from '../../testing/parcours-fixtures';
import {
  adjustmentPayload,
  baselineErrors,
  budgetPreview,
  catalogueEntry,
  currentValue,
  docLabel,
  langOf,
  envelopeOf,
  envelopeText,
  flattenEntries,
  hasPendingMark,
  iso,
  journalEntry,
  judgingOverlay,
  logDateOf,
  mandatoryDiseases,
  occurrenceView,
  orderJournal,
  publicAttestation,
  reportView,
  requalification,
  resolvedDoc,
  sameEntry,
  selectCatalogue,
  snapshotOf,
  subjectTypeOf,
  upgradeOffer,
  utcOffsetMinutes,
  VersionRow,
  weekOf,
} from './parcours-rules';

const HASH = 'a'.repeat(64);
const ATT = { validator_display: null, quality: 'veterinaire', validated_at: '2026-12-01T10:00:00.000Z', content_hash: HASH, proof_ref: 'ORDRE-123' };

function row(over: Partial<VersionRow> & { content: Record<string, unknown> }): VersionRow {
  const c = over.content;
  return {
    id: over.id ?? `v-${String(c.code)}-${String(c.level)}`,
    parcours_id: over.parcours_id ?? `p-${String(c.code)}-${String(c.level)}`,
    code: String(c.code),
    level: (c.level as 'global' | 'org') ?? 'global',
    organisation_id: over.organisation_id ?? null,
    speculation: 'zeta',
    subject_type: 'batch',
    mode: over.mode ?? 'nouveau',
    title: over.title ?? 'Lot zeta',
    derived_from: over.derived_from ?? null,
    version: String(c.version),
    status: over.status ?? 'publie',
    suspended: over.suspended ?? false,
    content: c,
    content_hash: HASH,
    signature: null,
    attestation: over.attestation === undefined ? ATT : over.attestation,
    upgrade: over.upgrade ?? 'nouveaux_lots',
  };
}

const semver = (a: string, b: string): number => {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};

describe('time helpers (ENGINES.md §9.4, Q-PARC-19)', () => {
  it('offset of a zone at an instant: Douala +60, UTC 0', () => {
    expect(utcOffsetMinutes('Africa/Douala', new Date('2026-12-10T12:00:00Z'))).toBe(60);
    expect(utcOffsetMinutes('UTC', new Date('2026-12-10T12:00:00Z'))).toBe(0);
  });

  it('log_date: done_date for fait, business date of at otherwise; unreadable -> null', () => {
    expect(logDateOf({ state: 'fait', done_date: '2026-12-01', at: '2026-12-02T23:30:00Z' }, 60)).toBe('2026-12-01');
    expect(logDateOf({ state: 'annule', at: '2026-12-02T23:30:00Z' }, 60)).toBe('2026-12-03');
    expect(logDateOf({ state: 'fait', done_date: '2026-02-30', at: '2026-12-02T10:00:00Z' }, 60)).toBeNull();
    expect(logDateOf({ state: 'reporte', at: 'hier' }, 60)).toBeNull();
  });

  it('iso: Date, string, null, unreadable', () => {
    expect(iso(new Date('2026-12-01T00:00:00Z'))).toBe('2026-12-01T00:00:00.000Z');
    expect(iso('2026-12-01T00:00:00Z')).toBe('2026-12-01T00:00:00.000Z');
    expect(iso(null)).toBeNull();
    expect(iso(undefined)).toBeNull();
    expect(iso('x')).toBeNull();
  });

  it('week of a date: its Monday', () => {
    expect(weekOf('2026-12-10')).toBe('2026-12-07');
    expect(weekOf('2026-12-07')).toBe('2026-12-07');
    expect(weekOf('2026-12-13')).toBe('2026-12-07');
    expect(weekOf('1970-01-01')).toBe('1969-12-29');
  });
});

describe('documents served to farms (SEC-PARC-06, 18, 24, 41)', () => {
  it('a pending mark anywhere, or a document nested too deep, is never served', () => {
    expect(hasPendingMark(zetaPath())).toBe(false);
    expect(hasPendingMark(zetaPath({ tasks: [{ code: 'x', a_valider: true }] }))).toBe(true);
    let deep: Record<string, unknown> = {};
    for (let i = 0; i < 20; i++) deep = { x: deep };
    expect(hasPendingMark(deep)).toBe(true);
  });

  it('judging overlay: locks of the current Structure overlay; leaving lifts them; joining applies them', () => {
    const pinned = zetaOverlay({ param_locks: [] });
    const current = zetaOverlay({ version: '1.1.0' });
    expect(judgingOverlay(pinned, current, true)).toMatchObject({ version: '1.0.0', param_locks: current.param_locks });
    expect(judgingOverlay(pinned, { ...current, param_locks: undefined }, true)).toMatchObject({ param_locks: [] });
    expect(judgingOverlay(pinned, current, false)).not.toHaveProperty('param_locks');
    expect(judgingOverlay(null, current, false)).toBeNull();
    expect(judgingOverlay(null, current, true)).toMatchObject({ level: 'org', param_locks: current.param_locks, base: current.base });
    expect(judgingOverlay(null, zetaOverlay({ param_locks: [] }), true)).toBeNull();
    expect(judgingOverlay(pinned, null, true)).toBe(pinned);
  });

  it('resolved document: invalid base or invalid result -> null', () => {
    expect(resolvedDoc({ kind: 'parcours' }, null)).toBeNull();
    expect(resolvedDoc(zetaPath(), zetaOverlay({ phases: [] }))).toBeNull();
    expect(resolvedDoc(zetaPath(), zetaOverlay())?.stamp).toBe('global:zeta_lot_30j@1.0.0+org:zeta_lot_30j@1.0.0');
  });

  it('catalogue: global, overlay of the active Structure, own Structure path; suspended, marked, other Structure, other speculation excluded', () => {
    const g = row({ content: zetaPath() });
    const overlay = row({ content: zetaOverlay(), organisation_id: 'orgA', mode: 'surcharge' });
    const otherOrg = row({ id: 'vB', content: zetaPath({ code: 'zeta_b', level: 'org' }), organisation_id: 'orgB', mode: 'copie' });
    const own = row({ id: 'vA', content: zetaPath({ code: 'zeta_a', level: 'org' }), organisation_id: 'orgA', mode: 'copie' });
    const suspended = row({ id: 'vS', content: zetaPath({ code: 'zeta_s' }), suspended: true });
    const marked = row({ id: 'vM', content: zetaPath({ code: 'zeta_m', a_valider: true }) });
    const otherSpec = row({ id: 'vO', content: zetaPath({ code: 'omega_x', speculation: 'omega' }) });
    const draft = row({ id: 'vD', content: zetaPath({ code: 'zeta_d' }), status: 'brouillon' });
    const all = [g, overlay, otherOrg, own, suspended, marked, otherSpec, draft];
    const member = selectCatalogue(all, { speculations: ['zeta'], activeOrg: 'orgA' });
    expect(member.map((c) => [c.code, c.level, c.org_version_id])).toEqual([
      ['zeta_a', 'org', null],
      ['zeta_lot_30j', 'org', overlay.id],
    ]);
    const outsider = selectCatalogue(all, { speculations: ['zeta'], activeOrg: null });
    expect(outsider.map((c) => c.code)).toEqual(['zeta_lot_30j']);
    expect(outsider[0]).toMatchObject({ version_id: g.id, org_version_id: null, level: 'global', stamp: 'global:zeta_lot_30j@1.0.0' });
    expect(selectCatalogue(all, { speculations: ['zeta'], activeOrg: 'orgB' }).map((c) => c.code)).toEqual(['zeta_b', 'zeta_lot_30j']);
    expect(selectCatalogue(all, { speculations: ['zeta'], activeOrg: null }, { subject_type: 'dog' })).toEqual([]);
    expect(selectCatalogue(all, { speculations: ['zeta', 'omega'], activeOrg: null }, { speculation: 'omega' }).map((c) => c.code)).toEqual(['omega_x']);
  });

  it('catalogue: an overlay without its global, with an incompatible base or invalid, is not served; the global stays', () => {
    const g = row({ content: zetaPath() });
    const orphan = row({ content: zetaOverlay({ code: 'zeta_seul', base: { code: 'zeta_seul', version_range: '^1.0.0' } }), organisation_id: 'orgA', mode: 'surcharge' });
    const incompatible = row({ id: 'vI', content: zetaOverlay({ base: { code: 'zeta_lot_30j', version_range: '^2.0.0' } }), organisation_id: 'orgA', mode: 'surcharge' });
    const brokenCopy = row({ id: 'vX', content: { kind: 'parcours', code: 'zeta_x', version: '1.0.0', level: 'org' }, organisation_id: 'orgA', mode: 'copie' });
    const brokenGlobal = row({ id: 'vY', content: { kind: 'parcours', code: 'zeta_y', version: '1.0.0', level: 'global' } });
    const r = selectCatalogue([g, orphan, incompatible, brokenCopy, brokenGlobal], { speculations: ['zeta'], activeOrg: 'orgA' });
    expect(r.map((c) => [c.code, c.org_version_id])).toEqual([['zeta_lot_30j', null]]);
    // A surcharge published against another global version (base_stamp) is not served with the current one.
    const stale = { ...row({ id: 'vS2', content: zetaOverlay(), organisation_id: 'orgA', mode: 'surcharge' }), base_stamp: 'global:zeta_lot_30j@0.9.0' };
    expect(selectCatalogue([g, stale], { speculations: ['zeta'], activeOrg: 'orgA' }).map((c) => c.org_version_id)).toEqual([null]);
    const fresh = { ...stale, base_stamp: 'global:zeta_lot_30j@1.0.0' };
    expect(selectCatalogue([g, fresh], { speculations: ['zeta'], activeOrg: 'orgA' }).map((c) => c.org_version_id)).toEqual(['vS2']);
    const noSpec = row({ id: 'vN', content: zetaPath({ code: 'zeta_n', speculation: undefined }) });
    expect(selectCatalogue([noSpec], { speculations: ['zeta'], activeOrg: null })).toEqual([]);
  });

  it('subject type of a document', () => {
    expect(subjectTypeOf(zetaDogPath() as unknown as ParcoursDoc)).toBe('dog');
    expect(subjectTypeOf(zetaPath({ subject: { type: 'plante' } }) as unknown as ParcoursDoc)).toBeNull();
    expect(subjectTypeOf(zetaPath({ subject: undefined }) as unknown as ParcoursDoc)).toBeNull();
  });

  it('public attestation: never the proof number; the name only when given', () => {
    expect(publicAttestation(ATT)).toEqual({ validator_display: null, quality: 'veterinaire', validated_at: '2026-12-01T10:00:00.000Z', content_hash: HASH });
    expect(publicAttestation({ ...ATT, validator_display: 'Dr A' })).toMatchObject({ validator_display: 'Dr A' });
    expect(publicAttestation(null)).toBeNull();
  });

  it('envelope: global, overlay with its base, own org path; canonical text is stable', () => {
    const g = row({ content: zetaPath() });
    const o = row({ id: 'vO', content: zetaOverlay(), organisation_id: 'orgA', mode: 'surcharge', derived_from: null });
    const eg = envelopeOf(g, null);
    expect(eg).toMatchObject({ kind: 'parcours_signe', code: 'zeta_lot_30j', version: '1.0.0', level: 'global', scope_ref: null, stamp: 'global:zeta_lot_30j@1.0.0', base: null });
    expect((eg.attestation as Record<string, unknown>).proof_ref).toBeUndefined();
    const eo = envelopeOf(o, g);
    expect(eo).toMatchObject({ level: 'org', scope_ref: 'orgA', stamp: 'global:zeta_lot_30j@1.0.0+org:zeta_lot_30j@1.0.0', base: g.content });
    const broken = envelopeOf(o, row({ content: { kind: 'parcours', code: 'zeta_lot_30j', version: '1.0.0', level: 'global' } }));
    expect(broken.stamp).toBe('org:zeta_lot_30j@1.0.0');
    expect(envelopeText({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
  });
});

describe('catalogue entry and indicative margin (D-17 P-13)', () => {
  const doc = zetaPath() as unknown as ParcoursDoc;

  it('default prices of the path: price_basis prix_par_defaut', () => {
    // 1000 subjects, 5 % losses: 950 sold x 2000 - 1000 x 500 = 1 400 000 -> 1 400 per subject.
    expect(budgetPreview(doc, 'XAF', null, null)).toEqual({ margin_per_subject: { amount_minor: 1400, currency: 'XAF' }, price_basis: 'prix_par_defaut' });
  });

  it('average prices of the country in its currency: price_basis prix_moyens_pays; another currency or param ignored', () => {
    const prices = { code: 'zeta_lot_30j', prices: { prix_vente: 3000, inconnu: 1, poids_cible: 9 } };
    expect(budgetPreview(doc, 'XAF', prices, 'XAF')).toEqual({ margin_per_subject: { amount_minor: 2350, currency: 'XAF' }, price_basis: 'prix_moyens_pays' });
    expect(budgetPreview(doc, 'XAF', prices, 'EUR')?.price_basis).toBe('prix_par_defaut');
  });

  it('no budget, a price missing in the farm currency, or an invalid document: null', () => {
    expect(budgetPreview(zetaDogPath() as unknown as ParcoursDoc, 'XAF', null, null)).toBeNull();
    expect(budgetPreview(doc, 'EUR', null, null)).toBeNull();
    expect(budgetPreview({ kind: 'parcours' } as unknown as ParcoursDoc, 'XAF', null, null)).toBeNull();
  });

  it('entry: title, summary, difficulty, anchor, attestation without proof, margin', () => {
    const g = row({ content: zetaPath() });
    const [item] = selectCatalogue([g], { speculations: ['zeta'], activeOrg: null });
    const e = catalogueEntry(item, { currency: 'XAF', countryPrices: null, countryCurrency: 'XAF' });
    expect(e).toMatchObject({
      ref: { code: 'zeta_lot_30j', version_id: g.id, org_version_id: null },
      title: 'Lot zeta 30 j',
      summary: 'Un lot court.',
      difficulte: 'facile',
      subject_type: 'batch',
      duration_days: 30,
      level: 'global',
      anchor: 'debut',
      production_type: null,
      content_hash: HASH,
      budget_preview: { price_basis: 'prix_par_defaut' },
    });
    const [anch] = selectCatalogue([row({ content: zetaAnchored() })], { speculations: ['zeta'], activeOrg: null });
    expect(catalogueEntry(anch, { currency: 'XAF', countryPrices: null, countryCurrency: null })).toMatchObject({ anchor: 'cible' });
    const [bare] = selectCatalogue([row({ content: zetaPath({ i18n: undefined, difficulte: undefined, production_type: 'chair', summary_key: undefined }) })], { speculations: ['zeta'], activeOrg: null });
    expect(catalogueEntry(bare, { currency: 'XAF', countryPrices: null, countryCurrency: null })).toMatchObject({ title: 'Lot zeta', summary: null, difficulte: null, production_type: 'chair' });
  });
});

describe('task entries (B4, SEC-PARC-38, 39)', () => {
  it('same entry: window_snapshot is server owned; any other field differs', () => {
    const a = { id: 'e1', key: 'k#0', state: 'fait', at: '2026-12-01T10:00:00Z', done_date: '2026-12-01', window_snapshot: { start: 'x', end: 'y', due: 'z' } };
    expect(sameEntry(a, { ...a, window_snapshot: undefined })).toBe(true);
    expect(sameEntry(a, { ...a, done_date: '2026-11-30' })).toBe(false);
  });

  it('flat entries in (log_date, id) order whatever the rows; non objects skipped', () => {
    const rows = [
      { log_date: '2026-12-02', entries: { b: { id: 'b' }, a: { id: 'a' } } },
      { log_date: '2026-12-01', entries: { z: { id: 'z' }, x: 'cassee' as unknown as Record<string, unknown> } },
      { log_date: '2026-12-03', entries: undefined as unknown as Record<string, unknown> },
    ];
    expect(flattenEntries(rows).map((e) => e.id)).toEqual(['z', 'a', 'b']);
    expect(flattenEntries([{ log_date: '2026-12-01', entries: { b: { id: 'b' }, a: { id: 'a' } } }, { log_date: '2026-12-01', entries: { a2: { id: 'a2' } } }]).map((e) => e.id)).toEqual(['a', 'a2', 'b']);
  });

  it('never requalify a closed task: only a withdrawal; a missed task may still be done late', () => {
    for (const s of ['realisee_dans_les_delais', 'realisee_hors_delais', 'annulee', 'sans_objet']) {
      expect(requalification(s, 'fait')).toBe('tache_close');
      expect(requalification(s, 'retire')).toBeNull();
    }
    expect(requalification('non_realisee', 'fait')).toBeNull();
    expect(requalification('non_realisee', 'annule')).toBe('tache_close');
    expect(requalification('non_realisee', 'reporte')).toBe('tache_close');
    expect(requalification('en_cours', 'annule')).toBeNull();
  });

  it('snapshot and occurrence view of the engine output', () => {
    const doc = zetaPath();
    const g = generateTasks(doc, { start_date: '2026-12-01' }, null, [], { today: '2026-12-01' });
    if (!g.ok) throw new Error('generation');
    const o = g.occurrences.find((x) => x.key === 'controle#0')!;
    expect(snapshotOf(o)).toEqual({ start: '2026-12-03', end: '2026-12-04', due: '2026-12-03' });
    const v = occurrenceView({ ...o, category: undefined });
    expect(v).not.toHaveProperty('category');
    expect(v).toMatchObject({ key: 'controle#0', critical: true });
    expect(taskLogId('ABCDEF00-0000-4000-8000-000000000000', '2026-12-01')).toBe(taskLogId('abcdef00-0000-4000-8000-000000000000', '2026-12-01'));
  });
});

describe('reports (ENGINES.md §9.9)', () => {
  it('report view: no ok flag, weekly trend of the on-time rate', () => {
    const doc = zetaPath();
    const entries = [{ id: 'e1', key: 'controle#0', state: 'fait', at: '2026-12-03T09:00:00Z', done_date: '2026-12-03' }];
    const g = generateTasks(doc, { start_date: '2026-12-01' }, null, entries, { today: '2026-12-10' });
    if (!g.ok) throw new Error('generation');
    const r = reportView(g.occurrences, 7);
    expect(r).not.toHaveProperty('ok');
    expect(r.total).toBe(g.occurrences.length);
    const trend = r.trend as Array<{ week: string; on_time_bp: number | null }>;
    // Week of 30 Nov: controle#0 on time, eau#0 and vacc_z#0 missed -> 1/3.
    expect(trend[0]).toEqual({ week: '2026-11-30', on_time_bp: 3333 });
    expect(trend.map((t) => t.week)).toEqual([...trend.map((t) => t.week)].sort());
  });
});

describe('adjustments (ENGINES.md §9.4, SEC-PARC-29)', () => {
  it('payload keeps the fields of the type only', () => {
    expect(adjustmentPayload({ id: 'x', type: 'param', at: 'a', device_id: 'd', code: 'c', value: 1, extra: 2 })).toEqual({ code: 'c', value: 1 });
  });

  it('journal entry and replay order (instant, then id)', () => {
    expect(journalEntry({ id: 'a', type: 'param', at: new Date('2026-12-01T00:00:00Z'), payload: { code: 'c' } })).toEqual({ code: 'c', id: 'a', type: 'param', at: '2026-12-01T00:00:00.000Z' });
    // The reception instant is replayed with the entry (effect instant = max(at, received_at), main 3df98c6c).
    expect(journalEntry({ id: 'a', type: 'param', at: '2026-12-01T00:00:00Z', received_at: new Date('2026-12-03T08:00:00Z'), payload: {} })).toEqual({
      id: 'a',
      type: 'param',
      at: '2026-12-01T00:00:00.000Z',
      received_at: '2026-12-03T08:00:00.000Z',
    });
    const j = orderJournal([
      { id: 'b', at: '2026-12-02T00:00:00.000Z' },
      { id: 'a', at: '2026-12-02T00:00:00.000Z' },
      { id: 'c', at: '2026-12-01T00:00:00.000Z' },
      { id: 'd', at: null },
      { id: 'e', at: '2026-12-01T00:00:00Z' },
    ]);
    // canonicalJournal: instant at the millisecond (`...00Z` = `...00.000Z`), then id; unreadable instants last.
    expect(j.map((x) => x.id)).toEqual(['c', 'e', 'a', 'b', 'd']);
    expect(orderJournal([{ id: 'a', at: null }, { id: 'a', at: null }]).length).toBe(2);
  });

  it('current value of a refused entry by type', () => {
    const doc = zetaPath() as unknown as ParcoursDoc;
    const state = { values: { poids_cible: 2 }, start_date: '2026-12-01', windows: { pesee: { before_days: 2, after_days: 2 } }, reminders_off: ['pesee'] };
    expect(currentValue(state, { type: 'param', code: 'poids_cible' }, doc)).toBe(2);
    expect(currentValue(state, { type: 'param', code: 'inconnu' }, doc)).toBeNull();
    expect(currentValue(state, { type: 'param' }, doc)).toBeNull();
    expect(currentValue(state, { type: 'start_date' }, doc)).toBe('2026-12-01');
    expect(currentValue(state, { type: 'task_window', task: 'pesee' }, doc)).toEqual({ before_days: 2, after_days: 2 });
    expect(currentValue(state, { type: 'task_window', task: 'controle' }, doc)).toEqual({ before_days: 0, after_days: 1 });
    expect(currentValue(state, { type: 'task_window', task: 'inconnue' }, doc)).toBeNull();
    expect(currentValue(state, { type: 'task_window' }, doc)).toBeNull();
    expect(currentValue(state, { type: 'reminder_off', task: 'pesee' }, doc)).toBe(false);
    expect(currentValue(state, { type: 'reminder_on', task: 'controle' }, doc)).toBe(true);
    expect(currentValue(state, { type: 'reminder_on' }, doc)).toBeNull();
    expect(currentValue(state, { type: 'milestone' }, doc)).toBeNull();
    expect(currentValue(null, { type: 'param' }, doc)).toBeNull();
  });
});

describe('upgrade offer (ADR-023 point 11)', () => {
  const v1 = row({ id: 'v1', content: zetaPath(), parcours_id: 'p' });
  it('later published version of the same path with proposee or imposee_sanitaire; the highest wins', () => {
    const v2 = row({ id: 'v2', content: zetaPath({ version: '1.1.0' }), parcours_id: 'p', upgrade: 'proposee', status: 'archive' });
    const v3 = row({ id: 'v3', content: zetaPath({ version: '1.2.0' }), parcours_id: 'p', upgrade: 'imposee_sanitaire' });
    const v4 = row({ id: 'v4', content: zetaPath({ version: '1.3.0' }), parcours_id: 'p', upgrade: 'nouveaux_lots' });
    const other = row({ id: 'o', content: zetaPath({ version: '9.0.0' }), parcours_id: 'q', upgrade: 'proposee' });
    expect(upgradeOffer(v1, [v1, v2, v3, v4, other], semver)).toEqual({ version_id: 'v3', stamp: 'global:zeta_lot_30j@1.2.0', mode: 'imposee_sanitaire' });
    const v5 = row({ id: 'v5', content: zetaPath({ version: '1.4.0' }), parcours_id: 'p', upgrade: 'proposee' });
    expect(upgradeOffer(v1, [v3, v5], semver)?.version_id).toBe('v5');
    expect(upgradeOffer(v1, [v1, v4], semver)).toBeNull();
    expect(upgradeOffer(v3, [row({ id: 'v0', content: zetaPath({ version: '0.9.0' }), parcours_id: 'p', upgrade: 'proposee' })], semver)).toBeNull();
  });
});

describe('baseline (SEC-PARC-30, x-baseline)', () => {
  const fields = [
    { code: 'morts_100', type: 'integer', min: 0, max: 100, kpi: 'mortalite_cumulee' },
    { code: 'poids_kg', type: 'decimal', min: 0.5, max: 6 },
    { code: 'gain', type: 'money' },
    { code: 'note', type: 'text' },
  ];
  it('accepts the fields of the form within their bounds, Money in the farm currency; absent = « Je ne sais pas »', () => {
    expect(baselineErrors(fields, { morts_100: 8, poids_kg: 2.1, gain: { amount_minor: 500, currency: 'XAF' } }, 'XAF')).toEqual({});
    expect(baselineErrors(fields, {}, 'XAF')).toEqual({});
  });
  it('refuses unknown or free-text fields, wrong types, bounds and currency', () => {
    expect(
      baselineErrors(
        fields,
        { autre: 1, note: 2, morts_100: 101, poids_kg: 'x', gain: { amount_minor: 1, currency: 'EUR' } },
        'XAF',
      ),
    ).toEqual({
      'attributes.autre': 'champ non prevu par le formulaire',
      'attributes.note': 'champ non numerique refuse',
      'attributes.morts_100': 'maximum 100',
      'attributes.poids_kg': 'nombre attendu',
      'attributes.gain': 'devise attendue : XAF',
    });
    expect(baselineErrors(fields, { morts_100: 1.5, poids_kg: 0.1, gain: 3 }, 'XAF')).toEqual({
      'attributes.morts_100': 'entier attendu',
      'attributes.poids_kg': 'minimum 0.5',
      'attributes.gain': 'montant attendu',
    });
  });
});

describe('mandatory diseases (P-12)', () => {
  it('diseases of mandatory protocols only (steps and recurring), sorted, unique', () => {
    expect(
      mandatoryDiseases([
        { mandatory: true, steps: [{ disease: 'mal_b' }, { disease: 'mal_a' }, 'x'], recurring: { disease: 'mal_b' } },
        { mandatory: false, steps: [{ disease: 'mal_c' }] },
        { mandatory: true },
      ]),
    ).toEqual(['mal_a', 'mal_b']);
  });
});

describe('DTO dates (no 500 on an impossible date)', () => {
  it('month 13, 30 February and a non string are 422 messages, never an exception', () => {
    expect(dtoErrors(TasksQuery, { from: '2026-13-01' })).toEqual({ from: 'date attendue (AAAA-MM-JJ)' });
    expect(dtoErrors(TasksQuery, { to: '2026-02-30' })).toEqual({ to: 'date attendue (AAAA-MM-JJ)' });
    expect(dtoErrors(CloseDto, { closed_on: 20261201, reason: 'meteo' })).toHaveProperty('closed_on');
    expect(dtoErrors(TasksQuery, 'x')).toEqual({ '': 'objet attendu' });
    expect(dtoErrors(TasksQuery, { from: '2026-12-01', extra: 1 }, ['extra'])).toEqual({});
  });
});

describe('resolved labels (contract x-labels)', () => {
  const doc = zetaPath({ i18n: { fr: { t: 'Titre', mort: 'Mortalite' }, en: { t: 'Title' } } }) as unknown as ParcoursDoc;
  it('language asked, French fallback, null without key or i18n', () => {
    expect(docLabel(doc, 't', 'en')).toBe('Title');
    expect(docLabel(doc, 'mort', 'en')).toBe('Mortalite');
    expect(docLabel(doc, 'absente', 'en')).toBeNull();
    expect(docLabel(doc, undefined)).toBeNull();
    expect(docLabel(zetaPath({ i18n: undefined }) as unknown as ParcoursDoc, 't')).toBeNull();
    expect(docLabel(zetaPath({ i18n: { fr: 'x' } }) as unknown as ParcoursDoc, 't')).toBeNull();
  });
  it('Accept-Language: first tag, French by default', () => {
    expect(langOf('en-GB,en;q=0.9')).toBe('en');
    expect(langOf('FR')).toBe('fr');
    expect(langOf(undefined)).toBe('fr');
    expect(langOf('*')).toBe('fr');
  });
});
