// Corpus croise RG-PAR-02 du moteur parcours (revue des moteurs (c)) : entrees pseudo-aleatoires DETERMINISTES (graine
// fixe, generateur mulberry32 ecrit ici, identique sur toute plateforme) et sorties de l'oracle de l'architecte. Le fichier
// produit, packages/params/vectors/parcours-corpus.json, est rejoue tel quel par le moteur TS (parcours.spec.ts) et par le
// moteur Dart (parcours_test.dart) : les deux comparent leur sortie a `result`, sans lancer node. Regle de lecture :
//   - `docs[i]` : documents partages ; dans `args`, un objet { "$doc": i } vaut une copie de docs[i] ;
//   - `fn` : nom de la fonction ENGINES.md §9 ; `args` : ses arguments dans l'ordre ; `result` : sortie attendue
//     (egalite profonde JSON ; businessDate rendu en date YYYY-MM-DD ou null).
// Usage : node tests/contract/parcours/tools/make-corpus.mjs <sortie> [graine] [nombre]
import { writeFileSync, readFileSync } from 'node:fs';
import * as O from '../lib/parcours-oracle.mjs';

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const ABSENT = Symbol('absent');
const POOL = [null, ABSENT, 0, 1, -1, 2, 3, 4, 5, 7, 9, 10, 12, 30, 31, 50, 90, 91, 365, 366, 3649, 3650, 2.5, 0.001, 0.0005,
  -2.5, 1e6, 'a', 'b', 'x', 'f_x', 'a1', 'BAD', 'm1', 't_j5', 't_crit', 's1', 'p_day', 'k1', 'XAF', '', true, false,
  [], {}, ['a'], ['b', 'a'], { before_days: 1, after_days: 1 }, { before_days: 40, after_days: 0 }, { policy: 'libre' },
  { policy: 'verrouillee' }, { policy: 'bornee', min: 0, max: 5 }, { policy: 'bornee', values: [1, 'a'] }, { policy: 'ajout_seulement' },
  '2026-03-04', '2026-02-30', '2028-02-29', '2026-03-01T08:00:00Z', '2026-03-02T09:00:00.5Z'];

export function buildCorpus(fixtures, seed = 20261210, count = 600) {
  const rnd = mulberry32(seed);
  const int = (n) => Math.floor(rnd() * n);
  const pick = (l) => l[int(l.length)];
  const value = (allowAbsent) => { const x = pick(POOL); return x === ABSENT ? (allowAbsent ? ABSENT : null) : clone(x); };
  const mutate = (root) => {
    if (root && typeof root === 'object' && !Array.isArray(root) && int(5) === 0) {
      const lists = Object.keys(root).filter((k) => Array.isArray(root[k]) && root[k].length);
      if (lists.length) { const l = root[pick(lists)]; l.push(clone(pick(l))); return; }
    }
    let node = root;
    for (let depth = 0; depth < 4; depth++) {
      const keys = Array.isArray(node) ? node.map((_, i) => i) : Object.keys(node);
      if (!keys.length) return;
      const k = pick(keys); const child = node[k];
      if (child && typeof child === 'object' && int(3) > 0 && (Array.isArray(child) ? child.length : Object.keys(child).length)) { node = child; continue; }
      const nv = value(true);
      if (Array.isArray(node)) node[k] = nv === ABSENT ? null : nv; else if (nv === ABSENT) delete node[k]; else node[k] = nv;
      return;
    }
  };
  const mini = () => clone(fixtures.mini);
  const docs = [];
  const seen = new Map();
  const docRef = (d) => { const k = JSON.stringify(d); if (!seen.has(k)) { docs.push(d); seen.set(k, docs.length - 1); } return { $doc: seen.get(k) }; };
  const date = () => pick(['2026-02-27', '2026-03-01', '2026-03-03', '2026-03-04', '2026-03-06', '2026-03-09', '2026-03-12', '2026-02-30']);
  const instant = () => pick(['2026-03-01T07:00:00Z', '2026-03-01T09:00:00Z', '2026-03-03T08:00:00Z', '2026-03-05T08:00:00Z', '2026-03-08T23:30:00Z', '2026-03-10T08:00:00.5Z', 'BAD']);
  const docVariant = () => { const d = mini(); const n = int(4); for (let i = 0; i < n; i++) mutate(d); return d; };
  // P-14 : la moitie des deplacements de date tombe dans les bornes du parcours (start_date_adjust de mini : -2 / +3), pour
  // que le corpus couvre start_events, start_frozen et les fenetres fermees par une avance.
  const nearDate = (origin) => { const o = O.dayNumber(origin); return o === null ? date() : O.dateOf(o + int(6) - 2); };
  const journal = (origin = '2026-03-01') => {
    const out = []; const n = int(6);
    for (let i = 0; i < n; i++) {
      const id = `j${i}`; const kind = int(9);
      const e = kind === 0 ? { id, type: 'param', code: pick(['p_day', 'p_dec', 'p_ch', 'p_money', 'p_fixed', 'zz']), value: pick([6, 8, 9, 10, 2.5, 4.125, 'b', 'c', { amount_minor: 150, currency: 'XAF' }, { amount_minor: 150, currency: 'XOF' }]) }
        : kind === 1 ? { id, type: 'start_date', date: int(2) ? nearDate(origin) : date(), at: instant() }
        : kind === 2 ? { id, type: 'task_window', task: pick(['t_j5', 't_crit', 's1', 'f_a']), before_days: int(4), after_days: int(5), at: instant() }
        : kind === 3 ? { id, type: 'task_add', task: { code: pick(['f_a', 'f_b', 'bad']), label: 'L', ...(int(2) ? { day: int(12) - 1 } : { every_days: int(5) }) } }
        : kind === 4 ? { id, type: 'task_remove', code: pick(['f_a', 'f_b', 't_j5']) }
        : kind === 5 ? { id, type: pick(['reminder_off', 'reminder_on']), task: pick(['t_j5', 't_crit', 'f_a']) }
        : kind === 6 ? { id, type: 'milestone', code: pick(['m1', 'zz']), date: date() }
        : kind === 7 ? { id, type: 'revert', target: `j${int(Math.max(1, i))}`, at: instant() }
        : { id: int(2) ? id : undefined, type: pick(['zz', 'param']) };
      if (int(6) === 0) e.received_at = instant();
      out.push(JSON.parse(JSON.stringify(e)));
    }
    // P-14 : une fois sur deux, un deplacement de date dans les bornes, horodate apres quelques fermetures de fenetre.
    if (int(2) === 0) out.splice(int(out.length + 1), 0, { id: `js${out.length}`, type: 'start_date', date: nearDate(origin), at: pick(['2026-03-03T08:00:00Z', '2026-03-04T08:00:00Z', '2026-03-05T08:00:00Z']) });
    return out;
  };
  const entries = () => {
    const out = []; const n = int(5);
    const keys = ['t_daily#0', 't_daily#2', 't_j5#0', 't_crit#0', 't_rec#1', 's1#0', 't_param#0', 'zz#0', 'f_a#0'];
    for (let i = 0; i < n; i++) {
      const st = pick(['fait', 'fait', 'annule', 'reporte', 'retire', 'x']);
      out.push(JSON.parse(JSON.stringify({ id: int(8) ? `e${i}` : undefined, key: pick(keys), state: st, at: instant(), done_date: st === 'fait' ? date() : undefined, reason: int(4) ? pick(['meteo', 'erreur_de_saisie', 'flemme']) : undefined, new_date: st === 'reporte' ? date() : undefined })));
    }
    return out;
  };
  const cases = [];
  const fns = ['parcoursErrors', 'phaseOn', 'applyFarmAdjustments', 'generateTasks', 'taskReminders', 'executionReport', 'budget', 'resolveParcours', 'kpiGaps', 'alertsOn', 'healthProtocol', 'startFromTarget', 'degreeDaysEnd', 'withdrawalUntil', 'businessDate', 'firstRealisationAt', 'previewStartDate'];
  let guard = 0;
  while (cases.length < count && guard++ < count * 5) {
    const fn = fns[cases.length % fns.length];
    const doc = int(3) ? mini() : docVariant();
    const enr = { start_date: pick(['2026-03-01', '2026-03-05', '2026-02-30']), start_day: pick([0, 0, 0, 4, -1, 10]), ...(int(5) === 0 ? { closed_on: date() } : {}) };
    const ctxG = { today: date(), ...(int(3) === 0 ? { optional_statuses: ['reportee'] } : {}), ...(int(4) === 0 ? { utc_offset_minutes: 60 } : {}), ...(int(6) === 0 ? { mandatory_diseases: ['d1'] } : {}) };
    const ctxA = { currency: pick(['XAF', 'XAF', 'XOF', 'xx']), start_date: enr.start_date, start_day: enr.start_day, ...(int(3) === 0 ? { first_realisation_at: instant() } : {}), ...(int(4) === 0 ? { received_at: instant() } : {}) };
    let args;
    switch (fn) {
      case 'parcoursErrors': args = [docRef(docVariant())]; break;
      case 'phaseOn': args = [docRef(doc), enr, date()]; break;
      case 'applyFarmAdjustments': args = [docRef(doc), ctxA, journal(ctxA.start_date)]; break;
      case 'generateTasks': { const adj = O.applyFarmAdjustments(doc, ctxA, journal(ctxA.start_date)); args = [docRef(doc), adj.ok ? { ...enr, start_date: adj.start_date } : enr, adj.ok ? adj : null, entries(), ctxG]; break; }
      case 'previewStartDate': {
        const ctxP = int(4) === 0 ? ctxA : { ...ctxA, currency: 'XAF', first_realisation_at: undefined };
        const j = journal(ctxP.start_date); const sid = j.find((e) => e.type === 'start_date')?.id;
        const atP = pick(['2026-03-03T08:00:00Z', '2026-03-04T08:00:00Z', '2026-03-05T08:00:00Z', '2026-03-06T08:00:00Z']);
        const o = O.dayNumber(ctxP.start_date);
        args = [docRef(doc), JSON.parse(JSON.stringify(ctxP)), j, sid && int(3) === 0 ? { revert: sid, at: atP } : { date: o === null ? date() : O.dateOf(o - 2 + int(4)), at: atP }];
        break;
      }
      case 'taskReminders': case 'executionReport': {
        const adj = O.applyFarmAdjustments(mini(), { ...ctxA, currency: 'XAF', start_date: '2026-03-01', start_day: 0 }, journal());
        const g = O.generateTasks(mini(), { start_date: '2026-03-01', start_day: 0 }, adj.ok ? adj : null, entries(), ctxG);
        const pol = clone(fixtures.policy); if (int(3) === 0) mutate(pol);
        args = fn === 'taskReminders' ? [g.ok ? g.occurrences : [], pol, ctxG.today, int(4) === 0 ? date() : null] : [g.ok ? g.occurrences : [], pol];
        break;
      }
      case 'budget': { const adj = O.applyFarmAdjustments(doc, { currency: 'XAF', start_date: '2026-03-01' }, journal()); args = [docRef(doc), adj.ok ? adj.values : {}, pick([0, 1, 5, 100, 10000000]), pick(['XAF', 'XOF'])]; break; }
      case 'resolveParcours': { const ov = { kind: 'parcours', code: 'mini', version: '0.1.0', level: 'org', base: { code: 'mini', version_range: pick(['^1.0.0', '^2.0.0', '~1.0.0']) } }; const src = mini(); const n = 1 + int(3); for (let i = 0; i < n; i++) { const prop = pick(['tasks', 'health_steps', 'params', 'phases', 'alerts']); ov[prop] = clone(src[prop]); mutate(ov); } if (int(3) === 0) ov.param_locks = [{ code: pick(['p_day', 'p_dec', 'p_ch', 'zz']), ...(int(2) ? { max: int(12) } : { adjustable: pick([false, true]) }) }]; args = [docRef(int(2) ? mini() : (() => { const g = mini(); g.override = null; return g; })()), ov]; break; }
      case 'kpiGaps': args = [docRef(doc), int(12) - 1, { k1: pick([null, 4, 5.5, 6]), k2: pick([null, 14, 16, 'x']) }, int(2) === 0]; break;
      case 'alertsOn': args = [docRef(doc), pick(['a', 'b', null]), { k1: pick([5, 7, null]), k2: pick([1, 30, null]) }, int(12)]; break;
      case 'healthProtocol': args = [docRef(doc), pick([null, ['d1'], ['x']])]; break;
      case 'startFromTarget': { const d = mini(); if (int(2)) d.anchor = { type: 'cible', target_day: int(10) }; args = [docRef(d), date()]; break; }
      case 'degreeDaysEnd': args = [date(), pick([0, 25, 50, 50.5]), pick([{}, { '2026-03-02': 25, '2026-03-03': 24.5 }, { '2026-03-02': 60 }]), pick([20, 0, 25])]; break;
      case 'withdrawalUntil': args = [date(), pick([null, 0, 7, 12, -1]), pick([null, 5, 10, 4000])]; break;
      case 'businessDate': args = [instant(), pick([0, 60, -60, 1.5])]; break;
      case 'firstRealisationAt': args = [entries()]; break;
      default: continue;
    }
    cases.push({ fn, args });
  }
  // Cas fixe (revue du moteur TS) : adj forge a rangs egaux (seq 1 partout, meme date d'effet) : le departage par type
  // (date de demarrage, jalon, fenetre) decide.
  const forged = { ok: true, values: {}, start_origin: '2026-03-01', start_events: [{ date: '2026-03-04', day0: '2026-03-03', seq: 1 }],
    milestone_events: [{ date: '2026-03-04', code: 'm1', value: '2026-03-07', seq: 1 }], window_events: { t_j5: [{ date: O.dayNumber('2026-03-04'), window: { before_days: 0, after_days: 5 }, seq: 1 }] },
    milestones: {}, personal_tasks: [], reminders_off: [], adjusted: { params: [], tasks: ['t_j5'], start_date: true } };
  cases.push({ fn: 'generateTasks', args: [docRef(mini()), { start_date: '2026-03-03', start_day: 0 }, forged, [], { today: '2026-03-04' }] });
  return { docs, cases };
}

export function resolveArgs(docs, args) {
  return args.map((a) => (a && typeof a === 'object' && !Array.isArray(a) && Object.keys(a).length === 1 && Number.isInteger(a.$doc) ? clone(docs[a.$doc]) : clone(a)));
}

export function runCase(docs, c) {
  const args = resolveArgs(docs, c.args);
  const r = O[c.fn](...args);
  if (c.fn === 'businessDate') return r === null ? null : O.dateOf(r);
  return r === undefined ? null : JSON.parse(JSON.stringify(r));
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('make-corpus.mjs')) {
  const [out, seedArg, countArg] = process.argv.slice(2);
  if (out) {
    const fixtures = JSON.parse(readFileSync(new URL('../../../../packages/params/vectors/parcours.json', import.meta.url), 'utf8')).fixtures;
    const seed = Number(seedArg ?? 20261210); const count = Number(countArg ?? 600);
    const { docs, cases } = buildCorpus(fixtures, seed, count);
    const throws = [];
    const kept = [];
    for (const c of cases) {
      try { kept.push({ ...c, result: runCase(docs, c) }); } catch (e) { throws.push(`${c.fn}: ${e.message}`); }
    }
    const rr = mulberry32(seed); const prng_check = [rr(), rr(), rr()].map((x) => Math.floor(x * 1e9));
    writeFileSync(out, JSON.stringify({ version: 1, seed, random_count: count, count: kept.length, prng_check, generator: 'tests/contract/parcours/tools/make-corpus.mjs (mulberry32)', note: 'Corpus croise du moteur parcours : rejouer chaque cas (fn, args avec { $doc: i } = copie de docs[i]) et comparer a result (egalite profonde JSON). Regenerer par node tests/contract/parcours/tools/make-corpus.mjs packages/params/vectors/parcours-corpus.json ; toute modification passe au CHANGELOG des vecteurs.', docs, cases: kept }) + '\n');
    console.log(`${kept.length} cas ecrits ; exceptions de l oracle : ${throws.length}`);
    if (throws.length) { console.log([...new Set(throws)].slice(0, 20).join('\n')); process.exitCode = 1; }
  }
}
