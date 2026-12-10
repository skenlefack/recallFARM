/**
 * packages/params/vectors/parcours.json (version 2), every group: ENGINES.md §9, D-17 P-1 to P-12, RG-PAR-02, MP-PARC-01.
 * Same reading rules as the oracle runner (tests/contract/parcours/vectors.contract.test.mjs) and the Dart twin
 * (apps/mobile/test/engines/parcours_test.dart): a divergence fails one of them. Vectors are read, never rewritten.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { defaultVectorsDir, loadVectors } from './packs-loader';
import * as P from './parcours';

/** Vectors are untrusted JSON of a known shape (field `note` of the file). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const V = loadVectors('parcours');
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const docOf = (name: string, patch?: Record<string, unknown>): Json => {
  const d = clone(V.fixtures[name]);
  for (const [k, v] of Object.entries(patch ?? {})) {
    if (v === null) delete d[k];
    else d[k] = clone(v);
  }
  return d;
};
/** Deep equality on the expected keys only (first level), strict below. */
const subset = (actual: Json, expected: Record<string, unknown>, label: string): void => {
  for (const [k, v] of Object.entries(expected)) {
    try {
      expect(actual?.[k]).toEqual(v);
    } catch (err) {
      throw new Error(`${label} : ${k}\n${(err as Error).message}`);
    }
  }
};
const G_DEFAULT = { doc: 'mini', enrollment: { start_date: '2026-03-01', start_day: 0 }, journal: [], entries: [], ctx: { today: '2026-03-04' } };
function generate(spec: Json): Json {
  const c = { ...G_DEFAULT, ...spec };
  const doc = docOf(c.doc, c.patch);
  const adj: Json = P.applyFarmAdjustments(
    doc,
    { currency: 'XAF', start_date: c.enrollment.start_date, start_day: c.enrollment.start_day, first_realisation_at: P.firstRealisationAt(c.entries), utc_offset_minutes: c.ctx?.utc_offset_minutes },
    c.journal,
  );
  const enr = { ...c.enrollment, start_date: adj.ok ? adj.start_date : c.enrollment.start_date };
  // adj_patch: first-level properties of the adjusted state replaced (forged state, review (a)).
  const a2 = adj.ok && c.adj_patch ? { ...adj, ...c.adj_patch } : adj;
  return P.generateTasks(doc, enr, a2.ok ? a2 : null, c.entries, c.ctx);
}
const policyOf = (c: Json): Json => ({ ...clone(V.fixtures[c.policy]), ...(c.policy_patch ?? {}) });
/** Opt-in bench (like workflows.spec.ts): PARCOURS_BENCH=1 npx jest src/params/engine/parcours.spec.ts */
const bench = process.env.PARCOURS_BENCH === '1' ? it : it.skip;
const named =(g: string): [string, Json][] => (V[g] as Json[]).map((c) => [c.name, c]);

describe('parcours.json (shared vectors, TS)', () => {
  it('version 2, every group read by this file, unique names', () => {
    expect(V.version).toBe(2);
    const groups = [
      'structure',
      'phase',
      'adjustments',
      'generation',
      'reminders',
      'report',
      'budget',
      'targets',
      'alerts',
      'resolution',
      'degree_days',
      'withdrawal',
      'anchor',
      'health',
      'task_log_id',
      'business_date',
      'first_realisation',
      'remap',
      'start_preview',
      'journal_order',
    ];
    expect(Object.keys(V).sort()).toEqual([...groups, 'fixtures', 'note', 'version'].sort());
    for (const g of groups) {
      expect(V[g].length).toBeGreaterThan(0);
      const names = V[g].map((c: Json) => c.name);
      expect(new Set(names).size).toBe(names.length);
    }
  });

  describe('structure (parcoursErrors)', () => {
    it.each(named('structure'))('%s', (_n, c) => {
      expect(P.parcoursErrors(c.doc === null ? c.raw : docOf(c.doc, c.patch))).toEqual(c.expected);
    });
  });

  describe('phase (phaseOn)', () => {
    it.each(named('phase'))('%s', (n, c) => {
      subset(P.phaseOn(docOf(c.doc, c.patch), c.enrollment, c.date), c.expected, n);
    });
  });

  describe('adjustments (applyFarmAdjustments)', () => {
    it.each(named('adjustments'))('%s', (n, c) => {
      const r: Json = P.applyFarmAdjustments(docOf(c.doc, c.patch), c.ctx, c.journal);
      subset(r, c.expected ?? {}, n);
      if (c.values) subset(r.values, c.values, `${n} (values)`);
      if (c.personal_codes) expect(r.personal_tasks.map((t: Json) => t.code)).toEqual(c.personal_codes);
    });
  });

  describe('generation (generateTasks)', () => {
    it.each(named('generation'))('%s', (n, c) => {
      const r = generate(c);
      expect(generate(c)).toEqual(r); // idempotence
      const { occurrences, by_key: byKey, count, order, ...rest } = c.expected;
      if (order) expect(r.occurrences.map((o: Json) => o.key)).toEqual(order);
      subset(r, rest, n);
      if (occurrences) {
        expect(r.occurrences.length).toBe(occurrences.length);
        occurrences.forEach((o: Json, i: number) => subset(r.occurrences[i], o, `${n} [${i}]`));
      }
      if (count !== undefined) expect(r.occurrences.length).toBe(count);
      for (const [k, o] of Object.entries(byKey ?? {})) {
        const { _absent: absent, ...rest2 } = o as Json;
        const occ = r.occurrences.find((x: Json) => x.key === k);
        subset(occ, rest2, `${n} ${k}`);
        // _absent: fields that must NOT be on the occurrence (e.g. start_frozen).
        for (const f of absent ?? []) expect([k, f, Object.prototype.hasOwnProperty.call(occ, f)]).toEqual([k, f, false]);
      }
      if (r.ok) {
        const keys = r.occurrences.map((o: Json) => o.key);
        expect(new Set(keys).size).toBe(keys.length);
      }
    });
  });

  describe('reminders (taskReminders)', () => {
    it.each(named('reminders'))('%s', (n, c) => {
      const g = generate(c.generation);
      const r: Json = P.taskReminders(g.occurrences, policyOf(c), c.today, c.closed_on);
      expect(r.ok).toBe(true);
      expect(r.reminders.length).toBe(c.expected.reminders.length);
      c.expected.reminders.forEach((x: Json, i: number) => subset(r.reminders[i], x, `${n} [${i}]`));
    });
  });

  describe('report (executionReport)', () => {
    it.each(named('report'))('%s', (n, c) => {
      const g = generate(c.generation);
      const r: Json = P.executionReport(g.occurrences, policyOf(c));
      const { by_phase: byPhase, ...rest } = c.expected;
      subset(r, rest, n);
      for (const [p, m] of Object.entries(byPhase ?? {})) subset(r.by_phase[p], m as Json, `${n} phase ${p}`);
    });
  });

  describe('budget (minor units, integers only)', () => {
    it.each(named('budget'))('%s', (n, c) => {
      const doc = docOf(c.doc, c.patch);
      const adj: Json = P.applyFarmAdjustments(doc, { currency: c.currency, start_date: '2026-03-01' }, c.journal);
      const r: Json = P.budget(doc, adj.values, c.count, c.currency);
      subset(r, c.expected, n);
      for (const k of ['cost_minor', 'revenue_minor', 'margin_minor', 'margin_per_subject_minor']) if (r[k] !== null && r[k] !== undefined) expect(Number.isInteger(r[k])).toBe(true);
    });
  });

  describe('targets, gaps, evolution', () => {
    const mini = docOf('mini');
    it.each(named('targets'))('%s', (_n, g) => {
      for (const c of g.cases) {
        let r: unknown;
        if (g.fn === 'targetOn') r = P.targetOn(mini.kpis.find((k: Json) => k.code === c.kpi), c.day);
        else if (g.fn === 'compare') r = P.compare(c.direction, c.tol, c.target, c.actual);
        else if (g.fn === 'evolution') r = P.evolution(c.direction, c.tol, c.before, c.now);
        else r = P.kpiGaps(mini, c.day, c.actuals, c.closed);
        expect({ case: c, r }).toEqual({ case: c, r: c.expected });
      }
    });
  });

  describe('alerts (alertsOn)', () => {
    it.each(named('alerts'))('%s', (_n, c) => {
      expect(P.alertsOn(docOf('mini'), c.phase, c.values, c.day)).toEqual(c.expected);
    });
  });

  describe('resolution (global + org overlay)', () => {
    it.each(named('resolution'))('%s', (n, c) => {
      const r: Json = P.resolveParcours(docOf(c.global, c.global_patch), c.overlay);
      const { task_codes: codes, task, step, param, critical_effective: crit, ...rest } = c.expected;
      for (const [path, want] of Object.entries(crit ?? {})) {
        const [list, code] = path.split('.');
        const el = r.doc[list].find((x: Json) => x.code === code);
        expect([path, list === 'health_steps' ? el.critical !== false : el.critical === true]).toEqual([path, want]);
      }
      subset(r, rest, n);
      if (codes) expect(r.doc.tasks.map((t: Json) => t.code)).toEqual(codes);
      for (const [k, v] of Object.entries(task ?? {})) subset(r.doc.tasks.find((t: Json) => t.code === k), v as Json, `${n} ${k}`);
      for (const [k, v] of Object.entries(step ?? {})) subset(r.doc.health_steps.find((t: Json) => t.code === k), v as Json, `${n} ${k}`);
      for (const [k, v] of Object.entries(param ?? {})) subset(r.doc.params.find((t: Json) => t.code === k), v as Json, `${n} ${k}`);
      expect(P.parcoursErrors(r.doc)).toEqual([]);
    });
  });

  describe('degree days, withdrawal, anchor, health protocol', () => {
    it.each(named('degree_days'))('degree_days: %s', (_n, c) => {
      expect(P.degreeDaysEnd(c.start, c.required_dd, c.temps, c.reference_c)).toEqual(c.expected);
    });
    it.each(named('withdrawal'))('withdrawal: %s', (_n, c) => {
      expect(P.withdrawalUntil(c.act, c.product_days, c.floor_days)).toEqual(c.expected);
    });
    it.each(named('anchor'))('anchor: %s', (_n, c) => {
      expect(P.startFromTarget(docOf(c.doc, c.patch), c.target)).toEqual(c.expected);
    });
    it.each(named('health'))('health: %s', (n, c) => {
      const r: Json = P.healthProtocol(docOf(c.doc, c.patch), c.diseases, c.closed_steps, c.values);
      subset(r, { ok: c.expected.ok, ignored: c.expected.ignored }, n);
      subset(r.protocol, c.expected.protocol, `${n} protocole`);
    });
  });

  describe('task log ids (UUID v5, B4)', () => {
    it.each(named('task_log_id'))('%s', (_n, c) => {
      expect(c.namespace ? P.uuidV5(c.namespace, c.name_input) : P.taskLogId(c.enrollment_id, c.log_date)).toBe(c.expected);
    });
    it('the namespace is the one of the contract (x-task-log)', () => {
      const contract = JSON.parse(readFileSync(resolve(defaultVectorsDir(), '../../../docs/contracts/parcours.openapi.json'), 'utf8'));
      expect(contract['x-task-log'].namespace).toBe(P.TASK_LOG_NAMESPACE);
    });
  });

  describe('business date and first realisation', () => {
    it.each(named('business_date'))('business_date: %s', (_n, c) => {
      const d = P.businessDate(c.at, c.offset);
      expect(d === null ? null : P.parcoursDate(d)).toBe(c.expected);
    });
    it.each(named('first_realisation'))('first_realisation: %s', (_n, c) => {
      expect(P.firstRealisationAt(c.entries)).toBe(c.expected);
    });
  });

  it('B4: the latest valid entry decides, whatever the row order', () => {
    const a = generate(V.generation.find((c: Json) => c.name.includes('ordre des lignes 1')));
    const b = generate(V.generation.find((c: Json) => c.name.includes('ordre des lignes 2')));
    expect(a.occurrences).toEqual(b.occurrences);
  });

  describe('journal_order (canonicalJournal, Q-PARC-MS01-02)', () => {
    it.each(named('journal_order'))('%s', (n, c) => {
      const sorted: Json[] = P.canonicalJournal(c.entries);
      expect(sorted.map((e) => e.id)).toEqual(c.expected_ids);
      const notX = (ids: string[]): string[] => ids.filter((x) => !x.startsWith('x'));
      expect(notX(P.canonicalJournal<Json>([...c.entries].reverse()).map((e) => e.id))).toEqual(notX(c.expected_ids));
      if (c.values) subset((P.applyFarmAdjustments(docOf(c.doc), c.ctx, sorted) as Json).values, c.values, `${n} (values)`);
    });
  });

  describe('start_preview (D-17 P-14)', () => {
    it.each(named('start_preview'))('%s', (_n, c) => {
      expect(P.previewStartDate(docOf(c.doc, c.patch), c.ctx, c.journal, c.candidate)).toEqual(c.expected);
    });
  });

  describe('remap (version switch, point 16)', () => {
    it.each(named('remap'))('%s', (n, c) => {
      const oldDoc = docOf(c.old, c.old_patch);
      const newDoc = docOf(c.new, c.new_patch);
      const ctx = { currency: 'XAF', start_date: c.enrollment.start_date, start_day: c.enrollment.start_day };
      const r: Json = P.remapEntries(oldDoc, newDoc, c.enrollment, P.applyFarmAdjustments(oldDoc, ctx, []) as Json, P.applyFarmAdjustments(newDoc, ctx, []) as Json, c.entries, c.switched_at);
      expect(r.ok).toBe(c.expected.ok);
      expect(r.orphans).toEqual(c.expected.orphans);
      if (c.expected.orphan_entry_ids) expect(r.orphan_entries.map((e: Json) => e.id)).toEqual(c.expected.orphan_entry_ids);
      expect(r.entries.length).toBe(c.expected.entries.length);
      c.expected.entries.forEach((e: Json, i: number) => subset(r.entries[i], e, `${n} [${i}]`));
    });
  });

  bench('bench: lot de 365 jours a 20 taches quotidiennes, et 10 000 occurrences (chiffres imprimes, ENGINES 9.15)', () => {
    const lot = (days: number, tasks: number): Json => ({
      kind: 'parcours',
      code: 'bench',
      version: '1.0.0',
      level: 'global',
      subject: { type: 'batch', species: 'esp_a' },
      duration_days: days,
      phases: [
        { code: 'a', from_day: 0, to_day: Math.floor(days / 2) - 1 },
        { code: 'b', from_day: Math.floor(days / 2), to_day: days - 1 },
      ],
      tasks: Array.from({ length: tasks }, (_x, i) => ({ code: `t${i}`, every_days: 1, window: { before_days: 0, after_days: 1 }, category: 'c', reminder: { enabled: true } })),
    });
    const measure = (doc: Json, label: string): void => {
      const entries = [{ key: 't0#3', state: 'fait', done_date: '2026-01-04', at: '2026-01-04T08:00:00Z' }];
      const ctx = { today: '2026-06-01' };
      const enr = { start_date: '2026-01-01', start_day: 0 };
      let r: Json = P.generateTasks(doc, enr, null, entries, ctx); // warm-up
      const n = 20;
      const t0 = process.hrtime.bigint();
      for (let i = 0; i < n; i++) r = P.generateTasks(doc, enr, null, entries, ctx);
      const ms = Number(process.hrtime.bigint() - t0) / 1e6 / n;
      const t1 = process.hrtime.bigint();
      for (let i = 0; i < n; i++) P.executionReport(r.occurrences, { grave_delay_days: 2 });
      const rep = Number(process.hrtime.bigint() - t1) / 1e6 / n;
      // eslint-disable-next-line no-console
      console.log(`parcours TS: ${label} : ${r.occurrences.length} occurrences, generateTasks = ${ms.toFixed(2)} ms, executionReport = ${rep.toFixed(2)} ms`);
      expect(r.ok).toBe(true);
    };
    measure(lot(365, 20), '365 j x 20 taches');
    measure(lot(500, 20), '500 j x 20 taches (limite de 10 000)');
  });

  it('a wrong expectation is seen (guard against a test green by omission)', () => {
    const c = clone(V.adjustments.find((x: Json) => x.name.startsWith('max + 1')));
    c.expected.rejected = [];
    const r = P.applyFarmAdjustments(docOf(c.doc), c.ctx, c.journal);
    expect(() => subset(r, c.expected, c.name)).toThrow();
  });
});
