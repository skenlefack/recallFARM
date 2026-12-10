// Oracle de reference du moteur « parcours » (packages/params/ENGINES.md §9, D-17, ADR-023). Ecrit par l'architecte pour
// prouver la coherence des vecteurs packages/params/vectors/parcours.json AVANT le code. Ce n'est PAS le produit : les
// implementations sont apps/api/src/params/engine/parcours.ts et apps/mobile/lib/core/params/parcours_engine.dart, qui
// rejouent les memes vecteurs (RG-PAR-02). Aucune dependance, aucune E/S, aucun Date.parse.

const SNAKE = /^[a-z0-9_]{1,50}$/;
const PERSO = /^f_[a-z0-9_]{1,48}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const INSTANT = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;
const MAX_SAFE = 9007199254740991;
const STATUSES = ['a_venir', 'en_cours', 'reportee', 'realisee_dans_les_delais', 'realisee_hors_delais', 'non_realisee', 'annulee', 'sans_objet'];
const REASONS = ['lot_vendu', 'lot_cloture', 'sujet_mort', 'produit_indisponible', 'materiel_indisponible', 'avis_veterinaire', 'meteo', 'deja_fait_ailleurs', 'erreur_de_saisie', 'autre'];
const MAX_OCCURRENCES = 10000;
// Departage de deux evenements de meme date d'effet et meme rang (adj forge) : date de demarrage, puis jalon, puis fenetre.
const KIND_ORDER = { s: 0, m: 1, w: 2 };

// ---- Identifiant deterministe d'une ligne parcours_task_logs (x-task-log du contrat, B4) : UUID v5 RFC 4122 --------------
import { createHash } from 'node:crypto';
export const TASK_LOG_NAMESPACE = '6f1d3c2a-8b4e-5a7f-9c0d-1e2f3a4b5c6d';
export function uuidV5(namespace, name) {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const h = createHash('sha1').update(Buffer.concat([ns, Buffer.from(name, 'utf8')])).digest();
  h[6] = (h[6] & 0x0f) | 0x50; h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}
export const taskLogId = (enrollmentId, logDate) => uuidV5(TASK_LOG_NAMESPACE, `${enrollmentId.toLowerCase()}/${logDate}`);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);
const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isStr = (v) => typeof v === 'string';
const dec = (v, n) => isNum(v) && Math.abs(v * 10 ** n - Math.round(v * 10 ** n)) < 1e-6;
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v));

// ---- Dates metier (grammaire stricte YYYY-MM-DD, EXPRESSIONS.md) ---------------------------------------------------
export function dayNumber(s) {
  if (!isStr(s)) return null;
  const m = DATE.exec(s);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1) return null;
  const dim = [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  if (d > dim) return null;
  return Math.round(Date.UTC(y, mo - 1, d) / 86400000) + (y < 100 ? 0 : 0);
}
export function dateOf(n) {
  const t = new Date(n * 86400000);
  const p = (x, l = 2) => String(x).padStart(l, '0');
  return `${p(t.getUTCFullYear(), 4)}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`;
}
const instantKey = (s) => {
  if (!isStr(s)) return null;
  const m = INSTANT.exec(s);
  if (!m || dayNumber(m[1]) === null || Number(m[2]) > 23 || Number(m[3]) > 59 || Number(m[4]) > 59) return null;
  return `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${(m[5] ?? '').padEnd(3, '0')}Z`;
};
// Arrondi demi vers le haut d'un rationnel n/d, n >= 0 entier exact, d > 0 entier.
const roundDiv = (n, d) => { const q = Math.floor(n / d); const r = n - q * d; return 2 * r >= d ? q + 1 : q; };
const roundDivSigned = (n, d) => (n < 0 ? -roundDiv(-n, d) : roundDiv(n, d));
const mul = (a, b) => (a !== 0 && b > Math.floor(MAX_SAFE / a) ? null : a * b);

// ---- §9.2 Erreurs de structure ---------------------------------------------------------------------------------------
function analyse(doc) {
  const errors = [];
  const e = (path, code) => errors.push({ path, code });
  const info = { phases: new Map(), phaseCodes: new Set(), params: new Map(), kpis: new Set(), codes: new Set(), duration: null };
  if (!isObj(doc)) return { errors: [{ path: '', code: 'not_object' }], info };
  const duration = isInt(doc.duration_days) && doc.duration_days >= 1 && doc.duration_days <= 3650 ? doc.duration_days : null;
  if (duration === null) e('duration_days', 'duration_invalid');
  info.duration = duration;
  const lead = doc.lead_days === undefined || doc.lead_days === null ? 0 : doc.lead_days;
  const first = isInt(lead) && lead >= 0 && lead <= 90 ? -lead : 0;
  if (first === 0 && lead !== 0) e('lead_days', 'lead_days_invalid');
  const last = duration === null ? 3649 : duration - 1;
  const list = (name, max) => { const v = doc[name]; if (v === undefined || v === null) return []; if (!Array.isArray(v) || v.length > max) { e(name, `${name}_invalid`); return null; } return v; };

  // phases
  if (!Array.isArray(doc.phases) || doc.phases.length === 0 || doc.phases.length > 60) e('phases', 'phases_invalid');
  else {
    let prevTo = first - 1; let prevOk = true;
    doc.phases.forEach((p, i) => {
      const at = `phases[${i}]`;
      if (!isObj(p)) { e(at, 'phase_invalid'); prevOk = false; return; }
      let codeOk = SNAKE.test(p.code ?? '') && isStr(p.code);
      if (!codeOk) e(`${at}.code`, 'phase_code_invalid');
      else if (info.phaseCodes.has(p.code)) { e(`${at}.code`, 'phase_duplicate'); codeOk = false; } else info.phaseCodes.add(p.code);
      const bounds = isInt(p.from_day) && isInt(p.to_day) && p.from_day >= first && p.from_day <= p.to_day && p.to_day <= 3649;
      if (!bounds) { e(at, 'phase_bounds'); prevOk = false; return; }
      if (prevOk && p.from_day !== prevTo + 1) e(`${at}.from_day`, 'phase_gap');
      if (codeOk) info.phases.set(p.code, { from: p.from_day, to: p.to_day, index: i });
      prevTo = p.to_day; prevOk = true;
    });
    const lp = doc.phases[doc.phases.length - 1];
    if (duration !== null && isObj(lp) && isInt(lp.to_day) && lp.to_day !== duration - 1) e('phases', 'phase_end');
  }

  // params (pre-pass: validity needed by tasks and budget, reported in their order below)
  const paramErrors = [];
  const params = doc.params === undefined || doc.params === null ? [] : Array.isArray(doc.params) && doc.params.length <= 50 ? doc.params : null;
  if (params) {
    const seen = new Set();
    params.forEach((p, i) => {
      const at = `params[${i}]`; const pe = (path, code) => paramErrors.push({ path, code });
      if (!isObj(p)) return pe(at, 'param_invalid');
      if (!isStr(p.code) || !SNAKE.test(p.code)) return pe(`${at}.code`, 'param_code_invalid');
      if (seen.has(p.code)) return pe(`${at}.code`, 'param_duplicate');
      seen.add(p.code);
      const n0 = paramErrors.length;
      if (!['integer', 'decimal', 'money', 'choice'].includes(p.type)) pe(`${at}.type`, 'param_type_invalid');
      else if (p.type === 'integer') { if (!(isInt(p.default) && isInt(p.min) && isInt(p.max) && p.min <= p.default && p.default <= p.max)) pe(at, 'param_bounds'); }
      else if (p.type === 'decimal') { if (!(dec(p.default, 3) && dec(p.min, 3) && dec(p.max, 3) && p.min <= p.default && p.default <= p.max)) pe(at, 'param_bounds'); }
      else if (p.type === 'choice') { if (!(Array.isArray(p.values) && p.values.length > 0 && p.values.every((x) => isStr(x) && SNAKE.test(x)) && new Set(p.values).size === p.values.length && p.values.includes(p.default))) pe(at, 'param_values'); }
      else {
        const bc = p.by_currency;
        const ok = isObj(bc) && Object.keys(bc).length > 0 && Object.entries(bc).every(([c, m]) => /^[A-Z]{3}$/.test(c) && isObj(m) && isInt(m.default) && m.default >= 0
          && (m.min === undefined || (isInt(m.min) && m.min >= 0 && m.min <= m.default)) && (m.max === undefined || (isInt(m.max) && m.max >= m.default)));
        if (!ok) pe(at, 'param_money');
      }
      if (typeof p.adjustable !== 'boolean') pe(`${at}.adjustable`, 'param_adjustable_invalid');
      else if (p.adjustable && p.sanitary === true) pe(`${at}.adjustable`, 'param_sanitary_adjustable');
      if (paramErrors.length === n0) info.params.set(p.code, p);
    });
  }

  // tasks
  const tasks = list('tasks', 1000);
  if (tasks) tasks.forEach((t, i) => {
    const at = `tasks[${i}]`;
    if (!isObj(t)) return e(at, 'task_invalid');
    if (!isStr(t.code) || !SNAKE.test(t.code)) return e(`${at}.code`, 'task_code_invalid');
    if (t.code.startsWith('f_')) return e(`${at}.code`, 'task_code_reserved');
    if (info.codes.has(t.code)) return e(`${at}.code`, 'task_duplicate');
    info.codes.add(t.code);
    let phase = null;
    if (t.phase !== undefined && t.phase !== null) {
      if (!isStr(t.phase) || !info.phaseCodes.has(t.phase)) e(`${at}.phase`, 'task_phase_unknown');
      else phase = info.phases.get(t.phase) ?? null;
    }
    const has = (k) => t[k] !== undefined && t[k] !== null;
    const kinds = ['day', 'day_param', 'every_days'].filter(has);
    if (kinds.length !== 1 || (!has('every_days') && (has('from_day') || has('to_day'))) || (has('day_param_offset') && !has('day_param'))) e(at, 'task_schedule');
    else if (has('day')) {
      if (!isInt(t.day) || t.day < first || t.day > last) e(`${at}.day`, 'task_day_invalid');
      else if (phase && (t.day < phase.from || t.day > phase.to)) e(`${at}.day`, 'task_day_outside_phase');
    } else if (has('day_param')) {
      // MP03 : jour = valeur du parametre + day_param_offset (entier, defaut 0) ; toute valeur admise du parametre doit
      // donner un jour du parcours (et de la phase).
      const p = info.params.get(t.day_param);
      const off = has('day_param_offset') ? t.day_param_offset : 0;
      if (!p || p.type !== 'integer' || !isInt(off) || p.min + off < first || p.max + off > last) e(`${at}.day_param`, 'task_day_param_invalid');
      else if (phase && (p.min + off < phase.from || p.max + off > phase.to)) e(`${at}.day_param`, 'task_day_outside_phase');
    } else {
      if (!isInt(t.every_days) || t.every_days < 1 || t.every_days > 365) e(`${at}.every_days`, 'task_every_invalid');
      const from = has('from_day') ? t.from_day : phase ? phase.from : first;
      const to = has('to_day') ? t.to_day : phase ? phase.to : last;
      if (!isInt(from) || !isInt(to) || from < first || from > to || to > last || (phase && (from < phase.from || to > phase.to))) e(at, 'task_range_invalid');
    }
    if (has('window') && !(isObj(t.window) && isInt(t.window.before_days) && isInt(t.window.after_days) && t.window.before_days >= 0 && t.window.before_days <= 365 && t.window.after_days >= 0 && t.window.after_days <= 365)) e(`${at}.window`, 'task_window_invalid');
    if (has('late_limit_days') && !(isInt(t.late_limit_days) && t.late_limit_days >= 0 && t.late_limit_days <= 365)) e(`${at}.late_limit_days`, 'task_late_limit_invalid');
    if (has('window_adjust')) {
      const wa = t.window_adjust;
      if (t.critical === true || t.sanitary === true) e(`${at}.window_adjust`, 'task_window_adjust_forbidden');
      else if (!(isObj(wa) && isInt(wa.before_max) && isInt(wa.after_max) && wa.before_max >= 0 && wa.after_max >= 0 && wa.before_max <= 365 && wa.after_max <= 365
        && (t.window?.before_days ?? 0) <= wa.before_max && (t.window?.after_days ?? 0) <= wa.after_max)) e(`${at}.window_adjust`, 'task_window_adjust_invalid');
    }
  });

  // health_steps
  const steps = list('health_steps', 200);
  if (steps) steps.forEach((s, i) => {
    const at = `health_steps[${i}]`;
    if (!isObj(s)) return e(at, 'step_invalid');
    if (!isStr(s.code) || !SNAKE.test(s.code)) return e(`${at}.code`, 'step_code_invalid');
    if (info.codes.has(s.code)) return e(`${at}.code`, 'step_duplicate');
    info.codes.add(s.code);
    if (!isStr(s.disease) || !SNAKE.test(s.disease)) e(`${at}.disease`, 'step_disease_invalid');
    const sHas = (k) => s[k] !== undefined && s[k] !== null;
    if (sHas('day_param')) {
      const sp = info.params.get(s.day_param); const soff = sHas('day_param_offset') ? s.day_param_offset : 0;
      if (sHas('offset_days') || !sp || sp.type !== 'integer' || !isInt(soff) || sp.min + soff < first || sp.max + soff > last) e(`${at}.day_param`, 'step_day_param_invalid');
    } else if (sHas('day_param_offset') || !isInt(s.offset_days) || s.offset_days < first || s.offset_days > last) e(`${at}.offset_days`, 'step_offset_invalid');
    if (s.window !== undefined && s.window !== null && !(isObj(s.window) && isInt(s.window.before_days) && isInt(s.window.after_days) && s.window.before_days >= 0 && s.window.after_days >= 0 && s.window.before_days <= 365 && s.window.after_days <= 365)) e(`${at}.window`, 'step_window_invalid');
  });

  if (params === null) e('params', 'params_invalid'); else errors.push(...paramErrors);

  // kpis
  const kpis = list('kpis', 50);
  if (kpis) {
    const seen = new Set();
    kpis.forEach((k, i) => {
      const at = `kpis[${i}]`;
      if (!isObj(k)) return e(at, 'kpi_invalid');
      if (!isStr(k.code) || !SNAKE.test(k.code)) return e(`${at}.code`, 'kpi_code_invalid');
      if (seen.has(k.code)) return e(`${at}.code`, 'kpi_duplicate');
      seen.add(k.code);
      const n0 = errors.length;
      if (!isStr(k.kpi) || !SNAKE.test(k.kpi)) e(`${at}.kpi`, 'kpi_ref_invalid');
      if (k.direction !== 'max' && k.direction !== 'min') e(`${at}.direction`, 'kpi_direction_invalid');
      const hasT = k.target !== undefined && k.target !== null; const hasC = k.curve !== undefined && k.curve !== null;
      if (!hasT && !hasC) e(at, 'kpi_target_invalid');
      if (hasT && !isNum(k.target)) e(`${at}.target`, 'kpi_target_invalid');
      if (hasC) {
        const c = k.curve;
        const ok = Array.isArray(c) && c.length >= 2 && c.length <= 400 && c.every((p, j) => isObj(p) && isInt(p.day) && p.day >= first && p.day <= last && isNum(p.value) && (j === 0 || p.day > c[j - 1].day));
        if (!ok) e(`${at}.curve`, 'kpi_curve_invalid');
      }
      if (k.tolerance_pct !== undefined && k.tolerance_pct !== null && !(isNum(k.tolerance_pct) && k.tolerance_pct >= 0 && k.tolerance_pct <= 100)) e(`${at}.tolerance_pct`, 'kpi_tolerance_invalid');
      if (errors.length === n0) info.kpis.add(k.code);
    });
  }

  // alerts
  const alerts = list('alerts', 50);
  if (alerts) {
    const seen = new Set();
    alerts.forEach((a, i) => {
      const at = `alerts[${i}]`;
      if (!isObj(a)) return e(at, 'alert_invalid');
      if (!isStr(a.code) || !SNAKE.test(a.code)) return e(`${at}.code`, 'alert_code_invalid');
      if (seen.has(a.code)) return e(`${at}.code`, 'alert_duplicate');
      seen.add(a.code);
      if (!info.kpis.has(a.kpi)) e(`${at}.kpi`, 'alert_kpi_unknown');
      if (!['>', '>=', '<', '<='].includes(a.op)) e(`${at}.op`, 'alert_op_invalid');
      const hc = a.threshold_curve !== undefined && a.threshold_curve !== null;
      if (hc === isNum(a.threshold) || (a.threshold !== undefined && a.threshold !== null && !isNum(a.threshold))) e(`${at}.threshold`, 'alert_threshold_invalid');
      else if (hc && !(Array.isArray(a.threshold_curve) && a.threshold_curve.length >= 2 && a.threshold_curve.every((p, j, c) => isObj(p) && isInt(p.day) && isNum(p.value) && (j === 0 || p.day > c[j - 1].day)))) e(`${at}.threshold_curve`, 'alert_threshold_invalid');
      if (!['info', 'attention', 'critique'].includes(a.severity)) e(`${at}.severity`, 'alert_severity_invalid');
      if (a.phases !== undefined && a.phases !== null && !(Array.isArray(a.phases) && a.phases.length > 0 && a.phases.every((p) => info.phaseCodes.has(p)))) e(`${at}.phases`, 'alert_phase_unknown');
    });
  }

  // budget
  const lossOk = doc.budget_loss_param === undefined || doc.budget_loss_param === null
    ? null : info.params.get(doc.budget_loss_param)?.type === 'decimal';
  if (lossOk === false) e('budget_loss_param', 'budget_loss_param_invalid');
  const lines = list('budget_lines', 100);
  if (lines) {
    const seen = new Set();
    lines.forEach((l, i) => {
      const at = `budget_lines[${i}]`;
      if (!isObj(l)) return e(at, 'line_invalid');
      if (!isStr(l.code) || !SNAKE.test(l.code)) return e(`${at}.code`, 'line_code_invalid');
      if (seen.has(l.code)) return e(`${at}.code`, 'line_duplicate');
      seen.add(l.code);
      if (l.kind !== 'cout' && l.kind !== 'recette') e(`${at}.kind`, 'line_kind_invalid');
      if (!['sujet_initial', 'sujet_final', 'lot'].includes(l.basis)) e(`${at}.basis`, 'line_basis_invalid');
      else if (l.basis === 'sujet_final' && lossOk !== true) e(`${at}.basis`, 'line_loss_missing');
      const hq = l.quantity !== undefined && l.quantity !== null; const hp = l.quantity_param !== undefined && l.quantity_param !== null;
      const qp = hp ? info.params.get(l.quantity_param) : null;
      if (hq === hp || (hq && !(dec(l.quantity, 3) && l.quantity >= 0 && l.quantity <= 1e6)) || (hp && !(qp && (qp.type === 'integer' || qp.type === 'decimal') && qp.min >= 0))) e(`${at}.quantity`, 'line_quantity_invalid');
      if (info.params.get(l.price_param)?.type !== 'money') e(`${at}.price_param`, 'line_price_invalid');
    });
  }

  const ms = list('milestones', 20);
  const msCodes = new Set();
  if (ms) ms.forEach((m, i) => {
    const at = `milestones[${i}]`;
    if (!isObj(m) || !isStr(m.code) || !SNAKE.test(m.code) || msCodes.has(m.code)) return e(at, 'milestone_invalid');
    msCodes.add(m.code);
    if (!isInt(m.day) || m.day < first || m.day > last || (i > 0 && isObj(ms[i - 1]) && isInt(ms[i - 1].day) && m.day <= ms[i - 1].day)) e(`${at}.day`, 'milestone_day_invalid');
    if (!isInt(m.max_shift_days) || m.max_shift_days < 0 || m.max_shift_days > 365) e(`${at}.max_shift_days`, 'milestone_shift_invalid');
  });
  const an = doc.anchor;
  if (an !== undefined && an !== null && !(isObj(an) && (an.type === 'debut' || (an.type === 'cible' && isInt(an.target_day) && an.target_day >= first && an.target_day <= last)))) e('anchor', 'anchor_invalid');
  const sda = doc.start_date_adjust;
  if (sda !== undefined && sda !== null && !(isObj(sda) && isInt(sda.max_days_before) && isInt(sda.max_days_after) && sda.max_days_before >= 0 && sda.max_days_before <= 30 && sda.max_days_after >= 0 && sda.max_days_after <= 90)) e('start_date_adjust', 'start_adjust_invalid');
  return { errors, info };
}
export const parcoursErrors = (doc) => analyse(doc).errors;
const valid = (doc) => analyse(doc).errors.length === 0;

// ---- §9.3 Resolution global + surcharge org (sous-ensemble de ENGINES.md §1 utile aux vecteurs) -----------------------
const RESERVED = new Set(['kind', 'code', 'version', 'level', 'base', 'override', 'param_locks', 'i18n', 'derived_from']);
function checkValue(pol, nv, ov, hasOld) {
  if (pol === undefined || pol === null) return null;
  if (!isObj(pol)) return 'verrouillee';
  if (pol.policy === 'libre') return null;
  if (pol.policy === 'verrouillee') return 'verrouillee';
  if (pol.policy === 'ajout_seulement') return 'ajout_seulement';
  if (pol.policy !== 'bornee') return 'verrouillee';
  if (Array.isArray(pol.values)) return pol.values.some((x) => canon(x) === canon(nv)) ? null : 'bornee';
  if (!isNum(nv)) return 'bornee';
  if (pol.min_delta !== undefined || pol.max_delta !== undefined) {
    if (!hasOld || !isNum(ov)) return 'bornee';
    const d = nv - ov;
    return (pol.min_delta === undefined || d >= pol.min_delta) && (pol.max_delta === undefined || d <= pol.max_delta) ? null : 'bornee';
  }
  return (pol.min === undefined || nv >= pol.min) && (pol.max === undefined || nv <= pol.max) ? null : 'bornee';
}
const satisfies = (v, range) => {
  const m = /^([\^~=]?)(\d+)\.(\d+)\.(\d+)$/.exec(range ?? ''); const n = /^(\d+)\.(\d+)\.(\d+)$/.exec(v ?? '');
  if (!m || !n) return false;
  const [a, b, c] = [Number(m[2]), Number(m[3]), Number(m[4])]; const [x, y, z] = [Number(n[1]), Number(n[2]), Number(n[3])];
  const ge = x !== a ? x > a : y !== b ? y > b : z >= c;
  if (m[1] === '^') return a > 0 ? x === a && ge : b > 0 ? x === 0 && y === b && ge : x === 0 && y === 0 && z === c;
  if (m[1] === '~') return x === a && y === b && ge;
  return x === a && y === b && z === c;
};
const WINDOW_GUARDED = (t) => t.critical === true || t.sanitary === true;

export function resolveParcours(globalDoc, overlay) {
  const out = clone(globalDoc);
  const rejected = [];
  const stamp = (d) => `${d.level}:${d.code}@${d.version}`;
  if (overlay === null || overlay === undefined) return { doc: out, stamp: stamp(globalDoc), rejected, base_incompatible: false };
  if (!isObj(overlay.base) || overlay.base.code !== globalDoc.code || !satisfies(globalDoc.version, overlay.base.version_range)) {
    return { doc: out, stamp: stamp(globalDoc), rejected, base_incompatible: true };
  }
  const ov = isObj(globalDoc.override) ? globalDoc.override : {};
  const pol = (k) => (own(ov, k) ? ov[k] : undefined);
  for (const prop of Object.keys(overlay)) {
    if (RESERVED.has(prop)) continue;
    const nv = overlay[prop]; const old = out[prop]; const p = pol(prop);
    if (p !== undefined && p !== null && !(isObj(p) && p.policy === 'libre')) {
      if (isObj(p) && p.policy === 'ajout_seulement' && Array.isArray(nv) && Array.isArray(old ?? []) && [...nv, ...(old ?? [])].every((x) => isObj(x) && isStr(x.code))) {
        const list = old ?? [];
        for (const el of nv) {
          const i = list.findIndex((x) => x.code === el.code);
          if (i < 0) { list.push(clone(el)); continue; }
          for (const f of Object.keys(el)) {
            if (f === 'code') continue;
            const fp = own(ov, `${prop}.${f}`) ? ov[`${prop}.${f}`] : pol(f);
            const r = checkValue(fp, el[f], list[i][f], own(list[i], f));
            if (r) rejected.push({ property: `${prop}.${el.code}.${f}`, reason: r }); else list[i][f] = clone(el[f]);
          }
        }
        out[prop] = list;
        continue;
      }
      const r = checkValue(p, nv, old, own(out, prop));
      if (r) rejected.push({ property: prop, reason: r }); else out[prop] = clone(nv);
      continue;
    }
    const pointed = Object.keys(ov).filter((k) => k.startsWith(`${prop}.`) && ov[k] !== null && !(isObj(ov[k]) && ov[k].policy === 'libre'));
    if (pointed.length && !(isObj(nv) && isObj(old))) { rejected.push({ property: prop, reason: 'verrouillee' }); continue; }
    out[prop] = clone(nv);
  }
  if (isObj(overlay.i18n)) {
    out.i18n = isObj(out.i18n) ? out.i18n : {};
    for (const [lang, keys] of Object.entries(overlay.i18n)) out.i18n[lang] = { ...(out.i18n[lang] ?? {}), ...keys };
  }
  // Resserrement seulement (SEC-PARC-36, 26 ; revue v2 B1), quelles que soient les politiques declarees, sur les valeurs
  // EFFECTIVES : une etape sanitaire est critique sauf `critical: false` ; une tache ou un element de biosecurite l'est
  // seulement avec `critical: true`. Un element protege retire par la surcharge est restaure.
  const restore = (o, g, f) => { if (own(g, f)) o[f] = clone(g[f]); else delete o[f]; };
  const effCritical = (list, x) => (list === 'health_steps' ? x.critical !== false : x.critical === true);
  for (const list of ['tasks', 'health_steps', 'biosecurity']) {
    for (const g of Array.isArray(globalDoc[list]) ? globalDoc[list] : []) {
      const isStep = list === 'health_steps';
      const guarded = isStep || effCritical(list, g) || g.sanitary === true;
      let r = (Array.isArray(out[list]) ? out[list] : []).find((x) => isObj(x) && x.code === g.code);
      if (!r) {
        if (!guarded) continue;
        if (!Array.isArray(out[list])) out[list] = [];
        out[list].push(clone(g)); rejected.push({ property: `${list}.${g.code}`, reason: 'desserrement' });
        continue;
      }
      if (effCritical(list, g) && !effCritical(list, r)) { restore(r, g, 'critical'); rejected.push({ property: `${list}.${g.code}.critical`, reason: 'desserrement' }); }
      if (g.sanitary === true && r.sanitary !== true) { r.sanitary = true; rejected.push({ property: `${list}.${g.code}.sanitary`, reason: 'desserrement' }); }
      if (list !== 'biosecurity' && guarded) {
        const gw = g.window ?? { before_days: 0, after_days: 0 }; const rw = isObj(r.window) ? r.window : { before_days: 0, after_days: 0 };
        if (!(rw.before_days <= gw.before_days && rw.after_days <= gw.after_days)) { restore(r, g, 'window'); rejected.push({ property: `${list}.${g.code}.window`, reason: 'desserrement' }); }
        if (isInt(g.late_limit_days) && !(isInt(r.late_limit_days) && r.late_limit_days <= g.late_limit_days)) { r.late_limit_days = g.late_limit_days; rejected.push({ property: `${list}.${g.code}.late_limit_days`, reason: 'desserrement' }); }
        // Revue du moteur S6 : aucun desserrement temporel d'un element protege. La maladie ne change jamais ; la periode ne
        // s'allonge jamais ; le jour, le decalage et la plage ne bougent que sous une politique `bornee` explicite du global
        // (deja appliquee par §1), jamais sous `libre` ou sans politique.
        if (own(g, 'disease') && r.disease !== g.disease) { restore(r, g, 'disease'); rejected.push({ property: `${list}.${g.code}.disease`, reason: 'desserrement' }); }
        if (isInt(g.every_days) && !(isInt(r.every_days) && r.every_days <= g.every_days)) { restore(r, g, 'every_days'); rejected.push({ property: `${list}.${g.code}.every_days`, reason: 'desserrement' }); }
        for (const f of ['day', 'day_param', 'day_param_offset', 'offset_days', 'from_day', 'to_day']) {
          if (canon(r[f]) === canon(g[f])) continue;
          const pf = own(ov, `${list}.${f}`) ? ov[`${list}.${f}`] : pol(f);
          if (isObj(pf) && pf.policy === 'bornee') continue;
          restore(r, g, f); rejected.push({ property: `${list}.${g.code}.${f}`, reason: 'desserrement' });
        }
      }
    }
  }
  // Parametres : jamais sanitaire -> non sanitaire, fige -> ajustable, bornes elargies, liste de choix elargie ; un
  // parametre sanitaire ou fige retire est restaure (B1).
  for (const g of Array.isArray(globalDoc.params) ? globalDoc.params : []) {
    let r = (Array.isArray(out.params) ? out.params : []).find((x) => isObj(x) && x.code === g.code);
    if (!r) {
      if (g.sanitary === true || g.adjustable === false) { if (!Array.isArray(out.params)) out.params = []; out.params.push(clone(g)); rejected.push({ property: `params.${g.code}`, reason: 'desserrement' }); }
      continue;
    }
    if (g.sanitary === true && r.sanitary !== true) { r.sanitary = true; rejected.push({ property: `params.${g.code}.sanitary`, reason: 'desserrement' }); }
    if (g.adjustable === false && r.adjustable !== false) { r.adjustable = false; rejected.push({ property: `params.${g.code}.adjustable`, reason: 'desserrement' }); }
    if (r.type !== g.type) { Object.keys(r).forEach((k) => { if (k !== 'code') delete r[k]; }); Object.assign(r, clone(g)); rejected.push({ property: `params.${g.code}.type`, reason: 'desserrement' }); continue; }
    if (isNum(g.min) && !(isNum(r.min) && r.min >= g.min)) { r.min = g.min; rejected.push({ property: `params.${g.code}.min`, reason: 'desserrement' }); }
    if (isNum(g.max) && !(isNum(r.max) && r.max <= g.max)) { r.max = g.max; rejected.push({ property: `params.${g.code}.max`, reason: 'desserrement' }); }
    if (Array.isArray(g.values) && !(Array.isArray(r.values) && r.values.every((v) => g.values.includes(v)))) { r.values = clone(g.values); rejected.push({ property: `params.${g.code}.values`, reason: 'desserrement' }); }
    if (isNum(r.default) && isNum(r.min) && r.default < r.min) r.default = r.min;
    if (isNum(r.default) && isNum(r.max) && r.default > r.max) r.default = r.max;
    if (Array.isArray(r.values) && !r.values.includes(r.default)) r.default = g.default;
  }
  // Verrous de la Structure pour ses membres (SEC-PARC-41) : seulement s'ils resserrent.
  for (const lock of Array.isArray(overlay.param_locks) ? overlay.param_locks : []) {
    const p = (out.params ?? []).find((x) => x.code === lock?.code);
    const prop = `param_locks.${lock?.code}`;
    if (!p) { rejected.push({ property: prop, reason: 'inconnu' }); continue; }
    const next = clone(p);
    let reason = null;
    if (own(lock, 'min')) { if (!isNum(lock.min) || p.type === 'money' || p.type === 'choice' || lock.min < p.min || lock.min > p.max) reason = 'desserrement'; else next.min = lock.min; }
    if (!reason && own(lock, 'max')) { if (!isNum(lock.max) || p.type === 'money' || p.type === 'choice' || lock.max > p.max || lock.max < next.min) reason = 'desserrement'; else next.max = lock.max; }
    if (!reason && own(lock, 'value')) {
      const v = lock.value;
      const ok = p.type === 'choice' ? p.values.includes(v) : p.type === 'integer' ? isInt(v) && v >= next.min && v <= next.max : p.type === 'decimal' ? dec(v, 3) && v >= next.min && v <= next.max : false;
      if (!ok) reason = 'desserrement'; else { next.default = v; next.adjustable = false; }
    }
    if (!reason && own(lock, 'adjustable')) { if (lock.adjustable !== false) reason = 'desserrement'; else next.adjustable = false; }
    if (reason) { rejected.push({ property: prop, reason }); continue; }
    if (isNum(next.default) && isNum(next.min) && next.default < next.min) next.default = next.min;
    if (isNum(next.default) && isNum(next.max) && next.default > next.max) next.default = next.max;
    next.locked_by_org = true;
    Object.assign(p, next);
  }
  return { doc: out, stamp: `${stamp(globalDoc)}+org:${overlay.code}@${overlay.version}`, rejected, base_incompatible: false };
}

// ---- §9.4 Ajustements de la ferme (journal rejoue) ---------------------------------------------------------------------
function paramValue(p, v, currency) {
  if (p.type === 'integer') { if (!isInt(v)) return 'type'; return v >= p.min && v <= p.max ? null : 'hors_bornes'; }
  if (p.type === 'decimal') { if (!dec(v, 3)) return 'type'; return v >= p.min && v <= p.max ? null : 'hors_bornes'; }
  if (p.type === 'choice') { if (!isStr(v)) return 'type'; return p.values.includes(v) ? null : 'hors_bornes'; }
  if (!isObj(v) || !isInt(v.amount_minor) || !isStr(v.currency)) return 'type';
  const m = p.by_currency?.[currency];
  if (v.currency !== currency || !m) return 'devise';
  return v.amount_minor >= (m.min ?? 0) && (m.max === undefined || v.amount_minor <= m.max) ? null : 'hors_bornes';
}
const defaultValue = (p, currency) => (p.type === 'money' ? (p.by_currency?.[currency] ? { amount_minor: p.by_currency[currency].default, currency } : null) : p.default);

// Date metier d'un instant UTC pour un decalage fixe du pays (minutes ; Africa/Douala = 60). Le Dart n'a pas de base IANA
// (Q-PAR-SPEC-04) : l'appelant fournit le decalage du pays a la date consideree.
export function businessDate(at, offsetMinutes = 0) {
  const k = instantKey(at); if (k === null || !isInt(offsetMinutes)) return null;
  const d = dayNumber(k.slice(0, 10));
  const minutes = Number(k.slice(11, 13)) * 60 + Number(k.slice(14, 16)) + offsetMinutes;
  return d + Math.floor(minutes / 1440);
}
// Premiere realisation d'un lot (P-12, revue v2 point 7) : plus petit `at` des entrees `fait` dont l'id, l'horodatage et
// la date de realisation sont lisibles (toutes les lignes du lot, orphelines comprises) ; null sinon. Calculable hors ligne.
export function firstRealisationAt(entries) {
  let best = null;
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!isObj(e) || e.state !== 'fait' || !isStr(e.id) || e.id.length === 0 || dayNumber(e.done_date) === null) continue;
    // Contre-relecture du moteur Dart (2) : min(at, received_at) ; received_at est pose par le serveur (non forgeable) : une
    // realisation datee dans le futur par le client ne retarde pas le figement de la date de demarrage.
    const at = instantKey(e.at); if (at === null) continue;
    const rc = instantKey(e.received_at);
    const k = rc !== null && rc < at ? rc : at;
    if (best === null || k < best) best = k;
  }
  return best;
}
export function applyFarmAdjustments(doc, ctx, journal) {
  if (!valid(doc)) return { ok: false, error: 'invalid_parcours' };
  if (!isStr(ctx?.currency) || !/^[A-Z]{3}$/.test(ctx.currency)) return { ok: false, error: 'invalid_currency' };
  const origin = dayNumber(ctx.start_date);
  if (origin === null) return { ok: false, error: 'invalid_date' };
  const currency = ctx.currency; const maxPerso = isInt(ctx.max_personal_tasks) ? ctx.max_personal_tasks : 20;
  const offset = isInt(ctx.utc_offset_minutes) ? ctx.utc_offset_minutes : 0;
  const startDay = isInt(ctx.start_day) ? ctx.start_day : 0;
  const firstDone = instantKey(ctx.first_realisation_at);
  const maxBack = isInt(ctx.max_backdate_days) ? ctx.max_backdate_days : 7;
  // A6 : instant d'effet d'une entree = max(at, received_at) (reception serveur de l'entree, sinon ctx.received_at pour
  // l'entree jugee a la reception ; absent hors ligne). Un at anterieur de plus de max_backdate_days (dates metier) a la
  // reception est refuse `antidate`.
  const effective = (x) => {
    const at = instantKey(x.at); if (at === null) return null;
    const rc = instantKey(x.received_at ?? ctx.received_at);
    if (rc === null) return { at, eff: at, back: false };
    return { at, eff: rc > at ? rc : at, back: businessDate(rc, offset) - businessDate(at, offset) > maxBack };
  };

  const params = new Map((doc.params ?? []).map((p) => [p.code, p]));
  const tasks = new Map((doc.tasks ?? []).map((t) => [t.code, t]));
  const steps = new Set((doc.health_steps ?? []).map((s) => s.code));
  const last = doc.duration_days - 1;
  const defaults = {}; for (const p of doc.params ?? []) defaults[p.code] = defaultValue(p, currency);
  const values = clone(defaults);
  let start = origin; const events = {}; const milestones = {}; const personal = []; const off = new Set();
  const removedPersonal = new Map(); const removedEvents = {}; const startEvents = []; const milestoneEvents = [];
  const accepted = []; const rejected = [];
  const entries = Array.isArray(journal) ? journal : [];
  const inverse = new Map(); // id d'entree acceptee -> entree inverse (revert)
  const reverted = new Set();
  const latestWindow = (code) => { const ev = events[code]; return ev && ev.length ? ev[ev.length - 1].window : undefined; };
  const windowOf = (code, base) => latestWindow(code) ?? base;

  // Applique une entree (normale ou inverse) ; rend la raison du refus ou null. `at` = date metier de l'action.
  const apply = (x) => {
    switch (x.type) {
      case 'param': {
        const p = params.get(x.code);
        if (!p) return 'inconnu';
        if (p.adjustable !== true) return p.locked_by_org ? 'verrouille_structure' : 'non_ajustable';
        const r = paramValue(p, x.value, currency); if (r) return r;
        const before = clone(values[p.code]);
        values[p.code] = clone(x.value);
        return { inverse: { type: 'param', code: p.code, value: before, _restore: true } };
      }
      case 'start_date': {
        const sda = doc.start_date_adjust;
        if (!isObj(sda)) return 'non_ajustable';
        const d = dayNumber(x.date); const ef = effective(x);
        if (d === null || ef === null) return 'type';
        if (ef.back) return 'antidate';
        // D-17 P-14 : figee par la premiere realisation seulement (plus par la fermeture d'une fenetre) ; le deplacement est
        // un evenement date qui ne s'applique qu'aux occurrences encore ouvertes a sa date d'effet (§9.6 regle 3).
        if (firstDone !== null && ef.eff >= firstDone) return 'fige';
        if (d - origin < -sda.max_days_before || d - origin > sda.max_days_after) return 'hors_bornes';
        for (const m of doc.milestones ?? []) {
          const md = dayNumber(milestones[m.code]);
          if (md !== null && Math.abs(md - (d - startDay + m.day)) > m.max_shift_days) return 'jalon';
        }
        const before = start; start = d;
        startEvents.push({ date: dateOf(businessDate(ef.eff, offset)), day0: dateOf(d - startDay), seq: x._seq ?? 0 });
        return { inverse: { type: 'start_date', date: dateOf(before) } };
      }
      case 'task_window': {
        const t = tasks.get(x.task); const pt = personal.find((y) => y.code === x.task);
        if (!t && !pt) return steps.has(x.task) ? 'non_ajustable' : 'inconnu';
        if (t && (WINDOW_GUARDED(t) || !isObj(t.window_adjust))) return 'non_ajustable';
        const ef = effective(x);
        if (!isInt(x.before_days) || !isInt(x.after_days) || ef === null) return 'type';
        if (ef.back) return 'antidate';
        const atD = businessDate(ef.eff, offset);
        const maxB = t ? t.window_adjust.before_max : 30; const maxA = t ? t.window_adjust.after_max : 30;
        if (x.before_days < 0 || x.after_days < 0 || x.before_days > maxB || x.after_days > maxA) return 'hors_bornes';
        const base = t ? t.window : pt.window;
        const before = windowOf(x.task, base) ?? { before_days: 0, after_days: 0 };
        (events[x.task] ??= []).push({ date: atD, window: { before_days: x.before_days, after_days: x.after_days }, seq: x._seq ?? 0 });
        return { inverse: { type: 'task_window', task: x.task, before_days: before.before_days, after_days: before.after_days } };
      }
      case 'task_add': {
        if (doc.allow_personal_tasks === false) return 'non_ajustable';
        const t = x.task;
        if (!isObj(t) || !isStr(t.code) || !PERSO.test(t.code) || !isStr(t.label) || t.label.length < 1 || t.label.length > 280) return 'type';
        if (personal.some((y) => y.code === t.code)) return 'doublon';
        if (personal.length >= maxPerso) return 'limite';
        const hd = isInt(t.day); const he = isInt(t.every_days);
        if (hd === he || (t.day !== undefined && !hd) || (t.every_days !== undefined && !he)) return 'type';
        if (hd && (t.day < 0 || t.day > last)) return 'hors_bornes';
        if (he) {
          const from = t.from_day ?? 0; const to = t.to_day ?? last;
          if (!isInt(from) || !isInt(to)) return 'type';
          if (t.every_days < 1 || t.every_days > 365 || from < 0 || from > to || to > last) return 'hors_bornes';
        }
        if (t.window !== undefined && !(isObj(t.window) && isInt(t.window.before_days) && isInt(t.window.after_days))) return 'type';
        if (t.window && (t.window.before_days < 0 || t.window.after_days < 0 || t.window.before_days > 30 || t.window.after_days > 30)) return 'hors_bornes';
        const added = { code: t.code, label: t.label, ...(hd ? { day: t.day } : { every_days: t.every_days, from_day: t.from_day ?? 0, to_day: t.to_day ?? last }), window: clone(t.window ?? { before_days: 0, after_days: 0 }), category: isStr(t.category) && SNAKE.test(t.category) ? t.category : 'autre' };
        personal.push(added);
        return { inverse: { type: 'task_remove', code: t.code } };
      }
      case 'task_remove': {
        const k = personal.findIndex((y) => y.code === x.code);
        if (k < 0) return tasks.has(x.code) || steps.has(x.code) ? 'non_ajustable' : 'inconnu';
        const [removed] = personal.splice(k, 1); const ev = events[x.code]; delete events[x.code]; const wasOff = off.delete(x.code);
        removedPersonal.set(removed.code, removed); if (ev) removedEvents[removed.code] = ev;
        return { inverse: { type: '_restore_personal', task: removed, events: ev, off: wasOff, index: k } };
      }
      case '_restore_personal': {
        if (personal.some((y) => y.code === x.task.code)) return 'doublon';
        if (personal.length >= maxPerso) return 'limite';
        removedPersonal.delete(x.task.code); delete removedEvents[x.task.code];
        personal.splice(Math.min(x.index, personal.length), 0, x.task);
        if (x.events) events[x.task.code] = x.events;
        if (x.off) off.add(x.task.code);
        return { inverse: { type: 'task_remove', code: x.task.code } };
      }
      case 'reminder_off': case 'reminder_on': {
        const t = tasks.get(x.task); const pt = personal.find((y) => y.code === x.task);
        if (!t && !pt) return steps.has(x.task) ? 'non_ajustable' : 'inconnu';
        if (x.type === 'reminder_off' && t && (t.critical === true || t.reminder?.enabled !== true || t.reminder?.farm_can_disable === false)) return 'non_ajustable';
        const was = off.has(x.task);
        if (x.type === 'reminder_off') off.add(x.task); else off.delete(x.task);
        return { inverse: { type: was ? 'reminder_off' : 'reminder_on', task: x.task } };
      }
      case 'milestone': case '_milestone_clear': {
        // Revue du moteur J1 : un jalon est un evenement date (instant d'effet max(at, received_at), antidatage controle)
        // applique seulement aux occurrences encore ouvertes a sa date d'effet ; sa date ne peut pas etre future.
        const m = (doc.milestones ?? []).find((y) => y.code === x.code);
        if (!m) return 'inconnu';
        const ef = effective(x); if (ef === null) return 'type';
        if (ef.back) return 'antidate';
        const effD = businessDate(ef.eff, offset);
        const before = milestones[m.code];
        if (x.type === '_milestone_clear') { delete milestones[m.code]; }
        else {
          const d = dayNumber(x.date); if (d === null) return 'type';
          if (d > effD) return 'date_future';
          if (Math.abs(d - (start - startDay + m.day)) > m.max_shift_days) return 'hors_bornes';
          milestones[m.code] = x.date;
        }
        milestoneEvents.push({ date: dateOf(effD), code: m.code, value: x.type === '_milestone_clear' ? null : x.date, seq: x._seq ?? 0 });
        return { inverse: before === undefined ? { type: '_milestone_clear', code: m.code } : { type: 'milestone', code: m.code, date: before } };
      }
      default: return 'type_inconnu';
    }
  };

  entries.forEach((x, i) => {
    const id = isObj(x) && isStr(x.id) ? x.id : `#${i}`;
    const reject = (reason) => rejected.push({ id, reason });
    if (!isObj(x)) return reject('type_inconnu');
    if (!isStr(x.id) || x.id.length === 0) return reject('id_invalide');
    if (x.type === 'revert') {
      // Un retour arriere est l'inverse de sa cible, applique a SA position avec SON horodatage et les memes refus
      // (B2 : une date de demarrage figee ne se rouvre pas par un retour arriere).
      const inv = inverse.get(x.target);
      if (!isStr(x.target) || !inv || reverted.has(x.target)) return reject('revert_invalide');
      const r = apply({ ...inv, at: x.at, received_at: x.received_at, _seq: i });
      if (typeof r === 'string') return reject(r);
      reverted.add(x.target); accepted.push(id); return;
    }
    if (isStr(x.type) && x.type.startsWith('_')) return reject('type_inconnu');
    const r = apply({ ...x, _seq: i });
    if (typeof r === 'string') return reject(r);
    inverse.set(x.id, r.inverse); accepted.push(id);
  });

  const windows = {}; for (const [code, ev] of Object.entries(events)) if (ev.length) windows[code] = clone(ev[ev.length - 1].window);
  const baseWindow = (code) => (tasks.get(code)?.window ?? personal.find((y) => y.code === code)?.window ?? { before_days: 0, after_days: 0 });
  // A1 : ordre ecrit = ordre des taches du parcours, puis ordre des taches personnelles (jamais l'ordre des cles d'un objet).
  const isAdj = (c) => (events[c] && events[c].length && canon(windows[c]) !== canon(baseWindow(c))) || off.has(c);
  const adjustedTasks = [...(doc.tasks ?? []).map((t) => t.code), ...personal.map((t) => t.code)].filter(isAdj);
  return {
    ok: true, values, start_date: dateOf(start), start_origin: dateOf(origin), start_events: startEvents, milestone_events: milestoneEvents, windows, window_events: events, milestones, personal_tasks: personal, reminders_off: [...off],
    accepted, rejected,
    adjusted: { params: (doc.params ?? []).map((p) => p.code).filter((c) => canon(values[c]) !== canon(defaults[c])), tasks: adjustedTasks, start_date: start !== origin },
  };
}

// ---- §9.5 Phase du jour ---------------------------------------------------------------------------------------------
function enrollment(doc, enr) {
  if (!valid(doc)) return { error: 'invalid_parcours' };
  const s = dayNumber(enr?.start_date);
  if (s === null) return { error: 'invalid_date' };
  const sd = enr.start_day === undefined || enr.start_day === null ? 0 : enr.start_day;
  if (!isInt(sd) || sd < -(doc.lead_days ?? 0) || sd > doc.duration_days - 1) return { error: 'invalid_start_day' };
  return { s, sd, day0: s - sd };
}
const phaseAt = (doc, d) => (doc.phases.find((p) => p.from_day <= d && d <= p.to_day) ?? null);

export function phaseOn(doc, enr, date) {
  const b = enrollment(doc, enr); if (b.error) return { ok: false, error: b.error };
  const t = dayNumber(date); if (t === null) return { ok: false, error: 'invalid_date' };
  const day = t - b.day0;
  const status = t < b.s ? 'avant' : day >= doc.duration_days ? 'termine' : 'en_cours';
  const p = status === 'en_cours' ? phaseAt(doc, day) : null;
  return { ok: true, day, day0_date: dateOf(b.day0), status, phase: p ? p.code : null, phase_index: p ? doc.phases.indexOf(p) : null,
    day_in_phase: p ? day - p.from_day : null, days_left_in_phase: p ? p.to_day - day : null };
}

// ---- §9.6 Taches generees et statuts d'execution ----------------------------------------------------------------------
export function generateTasks(doc, enr, adj, entries, ctx) {
  const b = enrollment(doc, enr); if (b.error) return { ok: false, error: b.error };
  const today = dayNumber(ctx?.today); if (today === null) return { ok: false, error: 'invalid_date' };
  const closed = enr.closed_on === undefined || enr.closed_on === null ? null : dayNumber(enr.closed_on);
  if (enr.closed_on !== undefined && enr.closed_on !== null && closed === null) return { ok: false, error: 'invalid_date' };
  // Revue des moteurs (a) : `adj` lu defensivement (forme forgee = valeur neutre), jamais d'exception.
  const a0 = isObj(adj) ? adj : {};
  const arr = (v) => (Array.isArray(v) ? v : []);
  const a = { values: isObj(a0.values) ? a0.values : {}, window_events: isObj(a0.window_events) ? a0.window_events : {}, milestones: isObj(a0.milestones) ? a0.milestones : {},
    personal_tasks: arr(a0.personal_tasks), reminders_off: arr(a0.reminders_off).filter(isStr),
    adjusted: { params: arr(a0.adjusted?.params).filter(isStr), tasks: arr(a0.adjusted?.tasks).filter(isStr), start_date: a0.adjusted?.start_date === true } };
  const startEvs = arr(a0.start_events).filter((e) => isObj(e) && dayNumber(e.date) !== null && dayNumber(e.day0) !== null).map((e) => ({ date: dayNumber(e.date), day0: dayNumber(e.day0), seq: e.seq }));
  const originDay0 = startEvs.length && dayNumber(a0.start_origin) !== null ? dayNumber(a0.start_origin) - (isInt(enr?.start_day) ? enr.start_day : 0) : null;
  const okW = (w) => isObj(w) && isInt(w.before_days) && isInt(w.after_days) && w.before_days >= 0 && w.after_days >= 0 && w.before_days <= 365 && w.after_days <= 365;
  const optional = Array.isArray(ctx.optional_statuses) ? ctx.optional_statuses : [];
  const offset = isInt(ctx.utc_offset_minutes) ? ctx.utc_offset_minutes : 0;
  const maxBack = isInt(ctx.max_backdate_days) ? ctx.max_backdate_days : 7;
  // Point 6 (D-17 P-12) : une etape dont la maladie releve d'un protocole `mandatory` du pays applicable au sujet est
  // critique d'office, quel que soit le parcours (codes fournis par l'appelant depuis la pile resolue).
  const mandatory = new Set(Array.isArray(ctx.mandatory_diseases) ? ctx.mandatory_diseases.filter(isStr) : []);
  const last = doc.duration_days - 1;
  const occ = [];
  const push = (src, kind, days, win, extra) => {
    days.forEach((d, n) => {
      if (d < b.sd || d > last) return;
      // B3 et D-17 P-14 : evenements de fenetre (de cette source) et de date de demarrage, dans l'ordre (date d'effet, puis
      // rang dans le journal) ; chacun ne s'applique que si l'occurrence n'est pas close a sa date ; a la premiere
      // occurrence close, plus rien ne s'applique (aucune requalification).
      let d0 = originDay0 ?? b.day0;
      let w = okW(win) ? win : { before_days: 0, after_days: 0 };
      const evs = [
        ...arr(a.window_events[src.code]).filter((ev) => isObj(ev) && isInt(ev.date) && okW(ev.window)).map((ev) => ({ k: 'w', date: ev.date, seq: isInt(ev.seq) ? ev.seq : 0, window: ev.window })),
        ...(originDay0 === null ? [] : startEvs.map((ev) => ({ k: 's', date: ev.date, seq: isInt(ev.seq) ? ev.seq : 0, day0: ev.day0 }))),
        ...msEvs.map((ev) => ({ k: 'm', date: ev.date, seq: isInt(ev.seq) ? ev.seq : 0, code: ev.code, value: ev.value })),
      ].sort((x, y) => x.date - y.date || x.seq - y.seq || KIND_ORDER[x.k] - KIND_ORDER[y.k]);
      let frozen = false; const msNow = {};
      for (let i = 0; i < evs.length; i++) {
        const ev = evs[i];
        if (d0 + d + shift(d, d0, msNow) + w.after_days < ev.date) { frozen = evs.slice(i).some((e) => e.k === 's' && e.day0 !== d0); break; }
        if (ev.k === 'w') w = ev.window; else if (ev.k === 's') d0 = ev.day0; else if (ev.value === null) delete msNow[ev.code]; else msNow[ev.code] = ev.value;
      }
      const due = d0 + d + shift(d, d0, msNow);
      occ.push({ key: `${src.code}#${n}`, code: src.code, n, kind, day: d, due, ws: due - w.before_days, we: due + w.after_days, w, phase: phaseAt(doc, d)?.code ?? null, ...(frozen ? { start_frozen: true } : {}), ...extra });
    });
    if (occ.length > MAX_OCCURRENCES) throw new Error('too_many');
  };
  // Jalons (§9.6) : a partir du jour prevu d'un jalon saisi, les echeances suivent sa date reelle.
  // Jalons : uniquement par evenements dates (milestone_events, revue du moteur J1) ; une table de jalons sans evenements
  // (adj forge ou ancien) est ignoree. Le decalage se calcule avec le jour 0 et les jalons connus de l'occurrence.
  const msEvs = arr(a0.milestone_events).filter((e) => isObj(e) && dayNumber(e.date) !== null && isStr(e.code) && (e.value === null || dayNumber(e.value) !== null))
    .map((e) => ({ date: dayNumber(e.date), code: e.code, value: e.value === null ? null : dayNumber(e.value), seq: e.seq }));
  const shift = (d, d0, msNow) => { let k = 0; for (const m of doc.milestones ?? []) if (m.day <= d && isInt(msNow?.[m.code])) k = msNow[m.code] - (d0 + m.day); return k; };
  // Revue des moteurs (a) : generation DEFENSIVE face a un `adj` forge (base locale modifiee, SEC-PARC-28) : une periode
  // hors 1..365 ou des bornes non entieres ne generent rien (jamais de boucle infinie).
  const range = (from, to, every) => { const r = []; if (!isInt(from) || !isInt(to) || !isInt(every) || every < 1 || every > 365) return r; for (let d = from; d <= to; d += every) r.push(d); return r; };
  // Valeur d'un parametre de jour : entier dans [min, max] du parametre, sinon le defaut du parcours.
  const stepDay = (s) => (s.day_param ? dayParam(s.day_param) + (isInt(s.day_param_offset) ? s.day_param_offset : 0) : s.offset_days);
  const dayParam = (code) => { const p = doc.params.find((x) => x.code === code); const v = a.values?.[code]; return isInt(v) && v >= p.min && v <= p.max ? v : p.default; };
  const reminderOf = (t, critical) => {
    if (a.reminders_off.includes(t.code) && !critical) return 'aucun';
    if (t.reminder?.enabled === true) return t.reminder.channel_class === 'externe' ? 'externe' : 'app';
    return critical ? 'app' : 'aucun';
  };
  try {
    for (const t of doc.tasks ?? []) {
      const ph = t.phase ? doc.phases.find((p) => p.code === t.phase) : null;
      const days = isInt(t.day) ? [t.day] : t.day_param ? [dayParam(t.day_param) + (isInt(t.day_param_offset) ? t.day_param_offset : 0)]
        : range(t.from_day ?? (ph ? ph.from_day : -(doc.lead_days ?? 0)), t.to_day ?? (ph ? ph.to_day : last), t.every_days);
      const critical = t.critical === true;
      push(t, 'tache', days, t.window, { late_limit: isInt(t.late_limit_days) ? t.late_limit_days : null, critical, category: t.category, reminder: reminderOf(t, critical),
        ajuste: a.adjusted.tasks.includes(t.code) || a.reminders_off.includes(t.code) || (t.day_param !== undefined && a.adjusted.params.includes(t.day_param)) });
    }
    for (const s of doc.health_steps ?? []) push(s, 'soin', [stepDay(s)], s.window, { late_limit: isInt(s.late_limit_days) ? s.late_limit_days : null, critical: s.critical !== false || mandatory.has(s.disease), category: 'sante', reminder: 'protocole', ajuste: false });
    for (const t of Array.isArray(a.personal_tasks) ? a.personal_tasks : []) {
      if (!isObj(t) || !isStr(t.code) || !PERSO.test(t.code)) continue; // tache personnelle forgee : ignoree
      const days = isInt(t.day) ? [t.day] : range(t.from_day, t.to_day, t.every_days);
      push(t, 'perso', days, t.window, { critical: false, category: t.category, reminder: a.reminders_off.includes(t.code) ? 'aucun' : 'app', ajuste: true });
    }
  } catch { return { ok: false, error: 'too_many_occurrences' }; }
  // B5 : departage EXPLICITE (echeance, puis rang de generation) : jamais un tri suppose stable (List.sort du Dart ne
  // l'est pas au-dela de 32 elements).
  occ.forEach((o, i) => { o.g = i; });
  occ.sort((x, y) => x.due - y.due || x.g - y.g);

  const byKey = new Map(occ.map((o) => [o.key, o]));
  const ignored = []; const orphans = []; const latest = new Map(); const valids = new Map(); const retired = new Map();
  (Array.isArray(entries) ? entries : []).forEach((en, i) => {
    const ig = (reason) => ignored.push({ index: i, reason });
    if (!isObj(en) || !isStr(en.key)) return ig('cle_invalide');
    if (!isStr(en.id) || en.id.length === 0) return ig('id_invalide');
    const at = instantKey(en.at); if (at === null) return ig('horodatage_invalide');
    const o = byKey.get(en.key);
    if (!o) { if (!orphans.includes(en.key)) orphans.push(en.key); return; }
    if (en.state === 'fait') {
      const d = dayNumber(en.done_date); if (d === null) return ig('date_invalide');
      if (d > today) return ig('date_future');
      // Point 11 : date de realisation au plus max_backdate_days avant la date metier de la saisie, jamais apres.
      const da = businessDate(en.at, offset);
      if (d > da) return ig('date_future');
      if (da - d > maxBack) return ig('antidate');
      if (d < b.s) return ig('avant_demarrage');
    } else if (en.state === 'retire') {
      // Contre-relecture v2 point 6 : retrait d'une realisation erronee (motif obligatoire), permis sur une critique ; ne
      // vaut PAS annulation : l'occurrence redevient « non faite » et son statut est recalcule.
      if (!REASONS.includes(en.reason)) return ig('motif_requis');
      const r0 = retired.get(en.key);
      if (r0 === undefined || at > r0) retired.set(en.key, at);
      return;
    } else if (en.state === 'annule' || en.state === 'reporte') {
      if (!REASONS.includes(en.reason)) return ig('motif_requis');
      if (en.state === 'annule' && o.critical) return ig('critique');
      if (en.state === 'reporte') {
        if (!optional.includes('reportee')) return ig('statut_inactif');
        const nd = dayNumber(en.new_date); if (nd === null) return ig('date_invalide');
        // Point 10 : report borne a [date metier de la saisie, dernier jour du parcours].
        if (nd < businessDate(en.at, offset) || nd > b.day0 + doc.duration_days - 1) return ig('report_hors_bornes');
        if (o.critical && (nd < o.ws || nd > o.we)) return ig('critique');
      }
    } else return ig('etat_invalide');
    if (!valids.has(en.key)) valids.set(en.key, []);
    valids.get(en.key).push({ at, en });
  });
  // B4 : seule une entree VALIDE compte ; a egalite de at, le plus grand id (ordre des unites de code) : independant de
  // l'ordre des lignes. Point 6 : une realisation `fait` anterieure au dernier `retire` de la cle ne compte plus.
  const voided = new Set();
  for (const [key, list] of valids) {
    const rt = retired.get(key);
    let best = null;
    for (const v of list) {
      if (rt !== undefined && v.en.state === 'fait' && v.at < rt) { voided.add(key); continue; }
      if (!best || v.at > best.at || (v.at === best.at && v.en.id > best.en.id)) best = v;
    }
    if (best) latest.set(key, best);
  }

  const out = occ.map((o) => {
    const r = { key: o.key, code: o.code, n: o.n, kind: o.kind, day: o.day, due_date: dateOf(o.due), window_start: dateOf(o.ws), window_end: dateOf(o.we),
      phase: o.phase, critical: o.critical, category: o.category, reminder: o.reminder, ajuste: o.ajuste, ...(o.start_frozen ? { start_frozen: true } : {}) };
    const en = latest.get(o.key)?.en;
    if (voided.has(o.key)) r.realisation_retiree = true;
    if (en?.state === 'fait') {
      const snap = isObj(en.window_snapshot) && dayNumber(en.window_snapshot.start) !== null && dayNumber(en.window_snapshot.end) !== null ? en.window_snapshot : null;
      const ws = snap ? dayNumber(snap.start) : o.ws; const we = snap ? dayNumber(snap.end) : o.we; const d = dayNumber(en.done_date);
      r.done_date = en.done_date;
      r.ecart_jours = d < ws ? d - ws : d > we ? d - we : 0;
      r.status = r.ecart_jours === 0 ? 'realisee_dans_les_delais' : 'realisee_hors_delais';
      if (o.late_limit !== null && o.late_limit !== undefined && r.ecart_jours > o.late_limit) { r.status = 'non_realisee'; r.trop_tard = true; }
      return r;
    }
    if (en?.state === 'annule') { r.status = 'annulee'; r.reason = en.reason; return r; }
    let ws = o.ws; let we = o.we;
    if (en?.state === 'reporte') {
      const nd = dayNumber(en.new_date); ws = nd - o.w.before_days; we = nd + o.w.after_days;
      r.reportee = true; r.due_date = en.new_date; r.window_start = dateOf(ws); r.window_end = dateOf(we); r.reason = en.reason;
    }
    if (closed !== null && we >= closed) { r.status = 'sans_objet'; r.reason = 'lot_cloture'; return r; }
    if (ctx.suspended === true && o.kind === 'soin' && ws > today) { r.status = 'sans_objet'; r.reason = 'version_suspendue'; return r; }
    r.status = today < ws ? (r.reportee ? 'reportee' : 'a_venir') : today <= we ? 'en_cours' : 'non_realisee';
    // D-17 P-13 : une occurrence non faite dont la fenetre est passee reste « rattrapable » (libelle ferme « En retard »)
    // tant que today <= fin de fenetre + late_limit_days (sans limite : jusqu'a la fin du parcours) ; au-dela, « Pas faite ».
    if (r.status === 'non_realisee') r.rattrapable = o.late_limit !== null && o.late_limit !== undefined ? today - we <= o.late_limit : today <= b.day0 + doc.duration_days - 1;
    return r;
  });
  return { ok: true, day0_date: dateOf(b.day0), occurrences: out, ignored_entries: ignored, orphans };
}

// ---- §9.6 bis Bascule de version : correspondance des cles (revue v2 point 16) -----------------------------------------
// Les realisations saisies AVANT la bascule (at < switched_at) portent des cles de l'ancienne version. Une cle ancienne
// est rattachee a l'occurrence de la nouvelle version de MEME CODE et de MEME JOUR du parcours ; sinon elle est orpheline
// (gardee, jamais supprimee, jamais rattachee a une autre occurrence). Les entrees posterieures sont gardees telles quelles.
export function remapEntries(oldDoc, newDoc, enr, adjOld, adjNew, entries, switchedAt) {
  const sw = instantKey(switchedAt); if (sw === null) return { ok: false, error: 'invalid_date' };
  const ctx = { today: '9999-12-31' };
  const go = generateTasks(oldDoc, enr, adjOld, [], ctx); if (!go.ok) return go;
  const gn = generateTasks(newDoc, enr, adjNew, [], ctx); if (!gn.ok) return gn;
  const oldDay = new Map(go.occurrences.map((o) => [o.key, `${o.code}@${o.day}`]));
  const newKey = new Map(gn.occurrences.map((o) => [`${o.code}@${o.day}`, o.key]));
  const out = []; const orphans = [];
  for (const e of Array.isArray(entries) ? entries : []) {
    const at = isObj(e) ? instantKey(e.at) : null;
    if (!isObj(e) || at === null || at >= sw) { out.push(e); continue; }
    const k = newKey.get(oldDay.get(e.key));
    if (k === undefined) { if (!orphans.includes(e.key)) orphans.push(e.key); continue; }
    out.push(k === e.key ? e : { ...e, key: k, previous_key: e.key });
  }
  // Les entrees orphelines ne sont PAS dans `entries` (elles ne doivent compter pour aucune occurrence) ; elles sont rendues
  // a part, intactes, dans `orphan_entries` (jamais supprimees).
  const orphanEntries = (Array.isArray(entries) ? entries : []).filter((e) => isObj(e) && instantKey(e.at) !== null && instantKey(e.at) < sw && newKey.get(oldDay.get(e.key)) === undefined);
  return { ok: true, entries: out, orphans, orphan_entries: orphanEntries };
}

// ---- §9.7 Protocole sanitaire pour le moteur de rappels (§2) ----------------------------------------------------------
export function healthProtocol(doc, diseases, closedSteps, values) {
  if (!valid(doc)) return { ok: false, error: 'invalid_parcours' };
  const known = Array.isArray(diseases) ? new Set(diseases) : null;
  const steps = []; const ignored = [];
  for (const s of doc.health_steps ?? []) {
    if (known && !known.has(s.disease)) { ignored.push({ step: s.code, reason: 'maladie_inconnue' }); continue; }
    // D-17 P-14 : etape dont l'occurrence etait close avant un deplacement de la date (start_frozen) : le moteur de rappels
    // ne la recalcule pas avec la nouvelle date de reference.
    if (Array.isArray(closedSteps) && closedSteps.includes(s.code)) { ignored.push({ step: s.code, reason: 'close' }); continue; }
    // MP03 : etape suivant un parametre : jour = valeur ajustee (entier dans [min, max], sinon defaut) + day_param_offset.
    let od = s.offset_days;
    if (s.day_param) { const pp = doc.params.find((x) => x.code === s.day_param); const v = isObj(values) ? values[s.day_param] : undefined; od = (isInt(v) && v >= pp.min && v <= pp.max ? v : pp.default) + (isInt(s.day_param_offset) ? s.day_param_offset : 0); }
    const st = { code: s.code, disease: s.disease, offset_days: od };
    for (const k of ['route', 'withdrawal_meat_days', 'withdrawal_eggs_days', 'withdrawal_milk_days']) if (s[k] !== undefined) st[k] = s[k];
    steps.push(st);
  }
  const protocol = { kind: 'vaccination_protocol', code: `parcours.${doc.code}`, species: doc.subject.species, reference: 'start_date', mandatory: false, steps };
  if (doc.production_type !== undefined) protocol.production_type = doc.production_type;
  return { ok: true, protocol, ignored };
}

// ---- §9.8 Rappels de taches ---------------------------------------------------------------------------------------------
const MOMENTS = ['ouverture', 'fermeture', 'retard', 'escalade'];
export function taskReminders(occurrences, policy, today, closedOn) {
  const t = dayNumber(today); if (t === null) return { ok: false, error: 'invalid_date' };
  // Point 4 : lot clos -> aucun envoi apres la date de cloture (closedOn, date metier ; absent ou null = lot ouvert).
  const closed = closedOn === undefined || closedOn === null ? null : dayNumber(closedOn);
  if (closedOn !== undefined && closedOn !== null && closed === null) return { ok: false, error: 'invalid_date' };
  // Revue des moteurs (b) : cle absente ou invalide de la politique -> moment ignore (jamais NaN ni 0 implicite) ;
  // max_relances_per_task absent -> aucune relance.
  const r = isObj(policy?.reminders) ? policy.reminders : {};
  const nat = (v) => isInt(v) && v >= 0 && v <= 30;
  const maxRel = isInt(policy?.limits?.max_relances_per_task) && policy.limits.max_relances_per_task >= 0 ? policy.limits.max_relances_per_task : 0;
  const out = [];
  occurrences.forEach((o, idx) => {
    if (!['app', 'externe'].includes(o.reminder) || !['a_venir', 'en_cours', 'reportee', 'non_realisee'].includes(o.status)) return;
    if (o.trop_tard === true) return; // point 3 : deja faite (trop tard), plus rien a rappeler
    const ws = dayNumber(o.window_start); const we = dayNumber(o.window_end);
    const cand = [];
    if (nat(r.before_open_days)) cand.push(['ouverture', ws - r.before_open_days, o.reminder]);
    if (r.at_close === true && we > ws) cand.push(['fermeture', we, o.reminder]);
    let rel = 0;
    if (nat(r.after_close_days) && r.after_close_days > 0 && rel < maxRel) { cand.push(['retard', we + r.after_close_days, o.reminder]); rel++; }
    const esc = r.escalation;
    if (isObj(esc) && nat(esc.after_close_days) && o.kind !== 'perso' && (o.critical || esc.critical_only !== true) && rel < maxRel) { cand.push(['escalade', we + esc.after_close_days, 'externe']); rel++; }
    const seen = new Set();
    for (const [moment, d, cls] of cand) {
      // Lot clos : aucun envoi apres closed_on ; ni relance ni escalade le jour meme (contre-relecture v2 point 5).
      if (d < t || d > t + 7 || seen.has(d) || (closed !== null && (d > closed || (d === closed && (moment === 'retard' || moment === 'escalade'))))) continue;
      seen.add(d);
      out.push({ key: o.key, moment, send_date: dateOf(d), channel_class: cls, critical: o.critical, _i: idx, _m: MOMENTS.indexOf(moment) });
    }
  });
  out.sort((x, y) => (x.send_date < y.send_date ? -1 : x.send_date > y.send_date ? 1 : x._i - y._i || x._m - y._m));
  return { ok: true, reminders: out.map(({ _i, _m, ...x }) => x) };
}

// ---- §9.9 Rapport d'execution -------------------------------------------------------------------------------------------
function metrics(list, grave) {
  const by = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  let lateSum = 0; let lateN = 0; let crit = 0; let g = 0; let adj = 0;
  for (const o of list) {
    by[o.status]++;
    if (o.status === 'realisee_hors_delais' && o.ecart_jours > 0) { lateSum += o.ecart_jours; lateN++; if (grave !== null && o.ecart_jours >= grave) g++; }
    if (o.status === 'non_realisee') { g++; if (o.critical) crit++; }
    if (o.ajuste) adj++;
  }
  const den = by.realisee_dans_les_delais + by.realisee_hors_delais + by.non_realisee;
  return { total: list.length, by_status: by, on_time_bp: den ? roundDiv(10000 * by.realisee_dans_les_delais, den) : null,
    late_mean_tenths: lateN ? roundDiv(10 * lateSum, lateN) : null, critical_missed: crit, grave: grave === null ? null : g, adjusted: adj };
}
export function executionReport(occurrences, policy) {
  // Revue des moteurs (b) : grave_delay_days absent ou invalide -> aucun comptage des retards graves (`grave: null`).
  const grave = isInt(policy?.grave_delay_days) && policy.grave_delay_days >= 1 ? policy.grave_delay_days : null;
  const group = (f) => {
    const m = new Map();
    for (const o of occurrences) { const k = f(o) ?? '_'; if (!m.has(k)) m.set(k, []); m.get(k).push(o); }
    return Object.fromEntries([...m.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((k) => [k, metrics(m.get(k), grave)]));
  };
  return { ok: true, ...metrics(occurrences, grave), by_phase: group((o) => o.phase), by_category: group((o) => o.category) };
}

// ---- §9.10 Budget en unite mineure ---------------------------------------------------------------------------------------
export function budget(doc, values, count, currency) {
  if (!valid(doc)) return { ok: false, error: 'invalid_parcours' };
  if (!isInt(count) || count < 1 || count > 10000000) return { ok: false, error: 'invalid_count' };
  let final = count;
  if (doc.budget_loss_param) {
    const v = values?.[doc.budget_loss_param];
    if (!dec(v, 2) || v < 0 || v > 100) return { ok: false, error: 'invalid_loss' };
    final = count - roundDiv(count * Math.round(v * 100), 10000);
  }
  const lines = []; const missing = []; let cost = 0; let revenue = 0;
  for (const l of doc.budget_lines ?? []) {
    const q = l.quantity !== undefined && l.quantity !== null ? l.quantity : values?.[l.quantity_param]; // A2 : null vaut absent
    if (!dec(q, 3) || q < 0) return { ok: false, error: 'invalid_quantity', line: l.code };
    const qm = Math.round(q * 1000);
    const base = l.basis === 'sujet_initial' ? count : l.basis === 'sujet_final' ? final : 1;
    const price = values?.[l.price_param];
    if (!isObj(price) || price.currency !== currency || !isInt(price.amount_minor)) { lines.push({ code: l.code, kind: l.kind, quantity_milli: qm, base_count: base, amount_minor: null }); missing.push(l.code); continue; }
    const a1 = mul(qm, base); const a2 = a1 === null ? null : mul(a1, price.amount_minor);
    if (a2 === null) return { ok: false, error: 'overflow', line: l.code };
    const amount = roundDiv(a2, 1000);
    if (l.kind === 'cout') cost += amount; else revenue += amount;
    if (cost > MAX_SAFE || revenue > MAX_SAFE) return { ok: false, error: 'overflow', line: l.code };
    lines.push({ code: l.code, kind: l.kind, quantity_milli: qm, base_count: base, amount_minor: amount });
  }
  const done = missing.length === 0;
  const margin = done ? revenue - cost : null;
  return { ok: true, currency, count, final_count: final, lines, missing, cost_minor: done ? cost : null, revenue_minor: done ? revenue : null,
    margin_minor: margin, margin_per_subject_minor: done ? roundDivSigned(margin, count) : null };
}

// ---- §9.11 Cibles, ecarts, evolution, alertes ----------------------------------------------------------------------------
export function targetOn(k, day) {
  if (Array.isArray(k.curve) && k.curve.length >= 2) {
    const c = k.curve;
    if (day <= c[0].day) return c[0].value;
    if (day >= c[c.length - 1].day) return c[c.length - 1].value;
    for (let i = 0; i < c.length - 1; i++) {
      if (day === c[i].day) return c[i].value;
      if (day < c[i + 1].day) return c[i].value + ((c[i + 1].value - c[i].value) * (day - c[i].day)) / (c[i + 1].day - c[i].day);
    }
  }
  return isNum(k.target) ? k.target : null;
}
export function compare(direction, tol, target, actual) {
  if (!isNum(target) || !isNum(actual)) return { status: 'inconnu', delta: null };
  const m = (Math.abs(target) * (tol ?? 0)) / 100; const delta = actual - target;
  if (direction === 'max') return { status: actual <= target ? 'atteint' : actual <= target + m ? 'proche' : 'ecart', delta };
  return { status: actual >= target ? 'atteint' : actual >= target - m ? 'proche' : 'ecart', delta };
}
export function evolution(direction, tol, before, now) {
  if (!isNum(before) || !isNum(now)) return { status: 'inconnu', delta: null };
  const m = (Math.abs(before) * (tol ?? 0)) / 100; const delta = now - before;
  const better = direction === 'max' ? now < before - m : now > before + m;
  const worse = direction === 'max' ? now > before + m : now < before - m;
  return { status: better ? 'amelioration' : worse ? 'degradation' : 'stable', delta };
}
export function kpiGaps(doc, day, actuals, closed) {
  if (!valid(doc)) return { ok: false, error: 'invalid_parcours' };
  return { ok: true, gaps: (doc.kpis ?? []).map((k) => {
    const target = targetOn(k, day); const actual = isNum(actuals?.[k.code]) ? actuals[k.code] : null;
    return { code: k.code, kpi: k.kpi, target, actual, ...compare(k.direction, k.tolerance_pct, target, actual), provisional: k.provisional === true && closed !== true };
  }) };
}
export function alertsOn(doc, phase, values, day) {
  if (!valid(doc)) return { ok: false, error: 'invalid_parcours' };
  const thr = (a) => (a.threshold_curve ? targetOn({ curve: a.threshold_curve }, day) : a.threshold);
  const ops = { '>': (a, b) => a > b, '>=': (a, b) => a >= b, '<': (a, b) => a < b, '<=': (a, b) => a <= b };
  return { ok: true, alerts: (doc.alerts ?? []).filter((a) => (a.phases ? phase !== null && a.phases.includes(phase) : true) && isNum(values?.[a.kpi]) && ops[a.op](values[a.kpi], thr(a)))
    .map((a) => ({ code: a.code, kpi: a.kpi, value: values[a.kpi], threshold: thr(a), severity: a.severity, ...(a.propose ? { propose: a.propose } : {}), ...(a.blocks ? { blocks: a.blocks } : {}) })) };
}

// ---- §9.12 Delai en degres-jours (pisciculture) ----------------------------------------------------------------------------
// Premiere date D > start telle que la somme des temperatures journalieres (dixiemes de degre) de start+1 a D atteigne
// required_dd. Temperature d'un jour absente ou illisible : reference_c. Au plus 3650 jours.
export function degreeDaysEnd(start, required_dd, temps, reference_c) {
  const s = dayNumber(start); if (s === null) return { ok: false, error: 'invalid_date' };
  if (!dec(required_dd, 1) || required_dd <= 0) return { ok: false, error: 'invalid_required' };
  if (!dec(reference_c, 1) || reference_c <= 0) return { ok: false, error: 'invalid_reference' };
  const need = Math.round(required_dd * 10); const ref = Math.round(reference_c * 10);
  let sum = 0; let estimated = 0;
  for (let d = s + 1; d <= s + 3650; d++) {
    const v = isObj(temps) ? temps[dateOf(d)] : undefined;
    const t = dec(v, 1) && v > 0 && v < 50 ? Math.round(v * 10) : null;
    if (t === null) estimated++;
    sum += t ?? ref;
    if (sum >= need) return { ok: true, end_date: dateOf(d), days: d - s, estimated_days: estimated };
  }
  return { ok: false, error: 'too_long' };
}

// ---- §9.13 Depart a rebours et delai d'attente --------------------------------------------------------------------------
// Parcours ancre sur une date cible (ex. vente a une fete) : date du jour 0 = date cible - target_day.
export function startFromTarget(doc, targetDate) {
  if (!valid(doc)) return { ok: false, error: 'invalid_parcours' };
  if (!isObj(doc.anchor) || doc.anchor.type !== 'cible') return { ok: false, error: 'not_anchored' };
  const t = dayNumber(targetDate); if (t === null) return { ok: false, error: 'invalid_date' };
  return { ok: true, start_date: dateOf(t - doc.anchor.target_day), start_day: 0 };
}
// Fin du delai d'attente = date de l'acte + max(notice du produit, plancher du parcours) ; aucun des deux : null.
export function withdrawalUntil(actDate, productDays, floorDays) {
  const d = dayNumber(actDate); if (d === null) return { ok: false, error: 'invalid_date' };
  const ok = (v) => v === null || v === undefined || (isInt(v) && v >= 0 && v <= 3650);
  if (!ok(productDays) || !ok(floorDays)) return { ok: false, error: 'invalid_days' };
  const ds = [productDays, floorDays].filter(isInt);
  return { ok: true, until: ds.length ? dateOf(d + Math.max(...ds)) : null };
}

// ---- §9.4 bis Apercu d'un deplacement de la date de demarrage (D-17 P-14) ---------------------------------------------------
// Rend, AVANT validation, les occurrences encore ouvertes a la date d'effet qui seraient closes (non_realisee) apres le
// deplacement (avancer la date peut fermer d'un coup des fenetres), ou le refus que le journal donnerait.
export function previewStartDate(doc, ctx, journal, candidate) {
  const j = Array.isArray(journal) ? journal : [];
  const a1 = applyFarmAdjustments(doc, ctx, j); if (!a1.ok) return a1;
  // Candidat : { date, at, received_at? } (deplacement) ou { revert: <id d'une entree start_date>, at, received_at? } (retour
  // arriere d'un deplacement, qui peut aussi fermer des fenetres : contre-relecture du moteur Dart (3)).
  const c = isObj(candidate) ? candidate : {};
  const entry = isStr(c.revert) ? { id: '__apercu', type: 'revert', target: c.revert, at: c.at, received_at: c.received_at } : { ...c, id: '__apercu', type: 'start_date' };
  const a2 = applyFarmAdjustments(doc, ctx, [...j, entry]);
  const rej = a2.rejected.find((r) => r.id === '__apercu');
  if (rej) return { ok: true, accepted: false, reason: rej.reason, closing: [] };
  const off = isInt(ctx.utc_offset_minutes) ? ctx.utc_offset_minutes : 0;
  const k1 = instantKey(entry.at); const k2 = instantKey(entry.received_at ?? ctx.received_at);
  const today = dateOf(businessDate(k2 !== null && k2 > k1 ? k2 : k1, off));
  const sd = isInt(ctx.start_day) ? ctx.start_day : 0;
  const g1 = generateTasks(doc, { start_date: a1.start_date, start_day: sd }, a1, [], { today });
  const g2 = generateTasks(doc, { start_date: a2.start_date, start_day: sd }, a2, [], { today });
  if (!g1.ok) return g1; if (!g2.ok) return g2;
  const before = new Map(g1.occurrences.map((o) => [o.key, o]));
  const closing = g2.occurrences.filter((o) => o.status === 'non_realisee' && before.get(o.key) && before.get(o.key).status !== 'non_realisee')
    .map((o) => ({ key: o.key, due_date_before: before.get(o.key).due_date, due_date_after: o.due_date, critical: o.critical }));
  return { ok: true, accepted: true, closing };
}

// ---- §9.4 ter Ordre canonique du journal (Q-PARC-MS01-02) ---------------------------------------------------------------
// Le moteur rejoue le journal dans l ordre recu ; serveur et mobile le lui passent dans CET ordre : instant at normalise a la
// milliseconde, puis id (ordre des unites de code) ; une entree dont at est illisible vient apres, dans son ordre d origine.
// Tri stable ecrit explicitement (jamais un tri suppose stable).
export function canonicalJournal(entries) {
  const list = (Array.isArray(entries) ? entries : []).map((e, i) => ({ e, i, at: isObj(e) ? instantKey(e.at) : null, id: isObj(e) && isStr(e.id) ? e.id : '' }));
  list.sort((x, y) => {
    if ((x.at === null) !== (y.at === null)) return x.at === null ? 1 : -1;
    if (x.at !== null && x.at !== y.at) return x.at < y.at ? -1 : 1;
    if (x.at !== null && x.id !== y.id) return x.id < y.id ? -1 : 1;
    return x.i - y.i;
  });
  return list.map((x) => x.e);
}
