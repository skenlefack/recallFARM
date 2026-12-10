// Differential test of the parcours engine (MP-PARC-01, RG-PAR-02, review A7): the TypeScript engine
// (src/params/engine/parcours.ts) and the architect's oracle (tests/contract/parcours/lib/parcours-oracle.mjs) must give the
// same result on documents, journals and realisations mutated at random from the `mini` fixture of
// packages/params/vectors/parcours.json. Deterministic (fixed seeds), no I/O besides reading the files.
// The oracle is a test reference only: it is never imported by the product.
//
// Run from apps/api:  node --test test/parcours/differential.test.mjs   (PARCOURS_DIFF_N=<cases per seed>, default 2000)
//
// Known and accepted difference: `healthProtocol` on a document without `subject` (the oracle throws, the engine gives an
// undefined species; docs/plan/questions.md Q-PARC-MP01-02). That case is checked on the engine side only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const api = resolve(here, '../..');
const repo = resolve(api, '../..');
const require = createRequire(resolve(api, 'package.json'));
require('ts-node').register({ transpileOnly: true, project: resolve(api, 'tsconfig.json') });
const P = require(resolve(api, 'src/params/engine/parcours.ts'));
const V = require(resolve(repo, 'packages/params/vectors/parcours.json'));
const O = await import(pathToFileURL(resolve(repo, 'tests/contract/parcours/lib/parcours-oracle.mjs')).href);

const N = Number(process.env.PARCOURS_DIFF_N || 2000);
const SEEDS = [1, 7, 4242];

const clone = (x) => JSON.parse(JSON.stringify(x));
/** Canonical form: sorted keys, undefined dropped (key order is not part of the contract). */
const cn = (v) =>
  Array.isArray(v) ? v.map(cn) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => [k, cn(v[k])])) : v;
const same = (a, b) => JSON.stringify(cn(a)) === JSON.stringify(cn(b));
const run = (f) => {
  try {
    return f();
  } catch (e) {
    return `THROW ${e.message}`;
  }
};

function corpus(seed, n, check) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const vals = [null, undefined, 0, 1, -1, 2, 3, 5, 9, 10, 1.5, 2.25, 'x', 'a', 'b', 'f_x', true, false, [], {}, [1], { before_days: 1, after_days: 2 }, '2026-03-02', '2026-03-01T08:00:00Z', 'externe', 'cible', 'debut', 'money', 'integer', 'decimal', 'choice', 'sujet_final', 'lot', 'cout', '>', 'max', 'min'];
  const mutate = (o) => {
    if (Array.isArray(o)) {
      if (o.length && rnd() < 0.7) {
        const i = Math.floor(rnd() * o.length);
        o[i] = mutate(o[i]);
      } else if (rnd() < 0.5) o.push(pick(vals));
      else o.splice(0, 1);
      return o;
    }
    if (o && typeof o === 'object') {
      const ks = Object.keys(o);
      if (ks.length && rnd() < 0.8) {
        const k = pick(ks);
        if (rnd() < 0.3) delete o[k];
        else o[k] = mutate(o[k]);
      } else o[pick(['x', 'phase', 'window', 'critical', 'sanitary', 'lead_days', 'day', 'every_days'])] = pick(vals);
      return o;
    }
    return rnd() < 0.5 ? pick(vals) : o;
  };
  const types = ['param', 'start_date', 'task_window', 'task_add', 'task_remove', 'reminder_off', 'reminder_on', 'milestone', 'revert', 'zz'];
  for (let i = 0; i < n; i++) {
    const d = clone(V.fixtures.mini);
    for (let j = Math.floor(rnd() * 3); j > 0; j--) mutate(d);
    check('parcoursErrors', d, run(() => P.parcoursErrors(d)), run(() => O.parcoursErrors(d)));
    const journal = Array.from({ length: Math.floor(rnd() * 6) }, () =>
      mutate({
        id: pick(['a', 'b', 'c', 'd']),
        type: pick(types),
        code: pick(['p_day', 'p_dec', 'p_ch', 'p_money', 'p_fixed', 'm1', 'f_x', 't_j5', 'zz']),
        task: pick(['t_j5', 't_crit', 's1', 'f_x', 't_daily', { code: 'f_x', label: 'L', day: pick([1, 2, 'x', 12]) }, { code: 'f_y', label: 'L', every_days: pick([1, 2, 0]) }]),
        value: pick([7, 8, 3.5, 'b', { amount_minor: 120, currency: 'XAF' }]),
        date: pick(['2026-03-02', '2026-02-27', '2026-03-06', 'x']),
        at: pick(['2026-03-01T08:00:00Z', '2026-03-04T23:30:00Z', 'x']),
        before_days: pick([0, 1, 2, 3]),
        after_days: pick([0, 1, 3, 4]),
        target: pick(['a', 'b', 'c']),
      }),
    );
    const ctx = { currency: 'XAF', start_date: '2026-03-01', start_day: pick([0, 1, undefined]), first_realisation_at: pick([undefined, '2026-03-01T09:00:00Z']), utc_offset_minutes: pick([undefined, 60]) };
    const ra = run(() => P.applyFarmAdjustments(d, ctx, journal));
    const rb = run(() => O.applyFarmAdjustments(d, ctx, journal));
    check('applyFarmAdjustments', { d, journal }, ra, rb);
    if (ra?.ok && rb?.ok) {
      const entries = Array.from({ length: Math.floor(rnd() * 5) }, () => ({
        id: pick(['e1', 'e2', 'e3', '']),
        key: pick(['t_j5#0', 't_crit#0', 't_rec#1', 's1#0', 'f_x#0', 'zz#0', 't_daily#2']),
        state: pick(['fait', 'annule', 'reporte', 'retire', 'x']),
        at: pick(['2026-03-02T00:00:00Z', '2026-03-03T00:00:00Z']),
        done_date: pick(['2026-03-02', '2026-03-05', '2026-03-08', 'x']),
        reason: pick(['meteo', 'zz', 'erreur_de_saisie']),
        new_date: pick(['2026-03-04', '2026-03-09']),
        window_snapshot: pick([undefined, { start: '2026-03-01', end: '2026-03-02' }]),
      }));
      const enr = { start_date: ra.start_date, start_day: ctx.start_day, closed_on: pick([undefined, '2026-03-07']) };
      const gctx = { today: pick(['2026-03-03', '2026-03-06', '2026-03-12']), optional_statuses: pick([[], ['reportee']]), suspended: pick([true, false]), utc_offset_minutes: pick([0, 60]), mandatory_diseases: pick([undefined, ['d1']]) };
      const ga = run(() => P.generateTasks(d, enr, ra, entries, gctx));
      const gb = run(() => O.generateTasks(d, enr, rb, entries, gctx));
      check('generateTasks', { d, entries }, ga, gb);
      if (ga?.ok && gb?.ok) {
        const pol = clone(V.fixtures.policy);
        check('taskReminders', {}, P.taskReminders(ga.occurrences, pol, gctx.today, enr.closed_on), O.taskReminders(gb.occurrences, pol, gctx.today, enr.closed_on));
        check('executionReport', {}, P.executionReport(ga.occurrences, pol), O.executionReport(gb.occurrences, pol));
      }
      for (const c of [100, 7]) check('budget', d, run(() => P.budget(d, ra.values, c, 'XAF')), run(() => O.budget(d, rb.values, c, 'XAF')));
      const ph = pick([null, 'a', 'b']);
      const vv = { k1: pick([4, 6, 7]), k2: pick([5, 30]) };
      const day = pick([0, 3, 5, 9]);
      check('alertsOn', d, run(() => P.alertsOn(d, ph, vv, day)), run(() => O.alertsOn(d, ph, vv, day)));
      check('kpiGaps', d, run(() => P.kpiGaps(d, day, vv, false)), run(() => O.kpiGaps(d, day, vv, false)));
      const hp = run(() => P.healthProtocol(d, ['d1']));
      const ho = run(() => O.healthProtocol(d, ['d1']));
      if (typeof ho === 'string' && d.subject === undefined) assert.equal(hp.ok && hp.protocol.species, undefined);
      else check('healthProtocol', d, hp, ho);
      check('phaseOn', d, run(() => P.phaseOn(d, enr, gctx.today)), run(() => O.phaseOn(d, enr, gctx.today)));
    }
    const ov = mutate(
      mutate({
        kind: 'parcours',
        code: 'o',
        version: '0.1.0',
        level: 'org',
        base: { code: 'mini', version_range: '^1.0.0' },
        tasks: [{ code: 't_crit', day: pick([2, 3, 4]), critical: pick([true, false]), window: { before_days: pick([0, 1]), after_days: pick([1, 2]) } }, { code: 'x2', day: 1 }],
        health_steps: [{ code: 's1', disease: pick(['d1', 'd2']), offset_days: 4, window: { before_days: 0, after_days: pick([1, 2]) } }],
        param_locks: [{ code: pick(['p_day', 'p_dec', 'p_ch', 'p_money', 'zz']), min: pick([undefined, 6, 7, 2]), max: pick([undefined, 8, 9, 10]), value: pick([undefined, 7, 'b', 2.5]) }],
      }),
    );
    const g = clone(V.fixtures.mini);
    if (rnd() < 0.5) delete g.override;
    if (rnd() < 0.3) {
      g.params[0].sanitary = true;
      g.params[0].adjustable = false;
    }
    if (rnd() < 0.3) ov.params = [{ code: pick(['p_day', 'p_ch', 'p_dec']), type: pick(['integer', 'choice']), min: pick([0, 7]), max: pick([9, 20]), values: pick([undefined, ['a', 'z']]), default: pick([1, 'a', 8]), adjustable: pick([true, false]) }];
    check('resolveParcours', ov, run(() => P.resolveParcours(clone(g), ov)), run(() => O.resolveParcours(clone(g), ov)));
  }
}

for (const seed of SEEDS) {
  test(`moteur TS = oracle sur ${N} documents mutes (graine ${seed})`, () => {
    const diffs = [];
    let compared = 0;
    corpus(seed, N, (fn, input, ts, oracle) => {
      compared++;
      if (!same(ts, oracle) && diffs.length < 3) diffs.push({ fn, input, ts, oracle });
    });
    assert.ok(compared > N * 3, `comparaisons : ${compared}`);
    assert.deepEqual(diffs, []);
  });
}

test('le test voit un ecart (garde contre un test vert par omission)', () => {
  const r = P.parcoursErrors({});
  assert.equal(same(r, O.parcoursErrors({})), true);
  assert.equal(same(r, []), false);
});
