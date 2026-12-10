/**
 * Studio checks of a `task_tracking_policy` pack object (D-17 P-10, P-11.2, P-12 ; ADR-023 point 9 ; SEC-PARC-37, 42).
 * Contract of the shape: docs/contracts/schemas/pack-objet-suivi-taches.schema.json (mirrored here by hand, the spec proves
 * that both accept and refuse the same documents). On top of the schema: non-empty quiet hours and, for an `org` object,
 * the rules the schema cannot say: an organisation never removes nor makes rarer a reminder (closing reminder, late relaunch,
 * escalation, number of relaunches) and never raises a quota of the upper levels.
 */
import type { ParcoursCheck } from './parcours-validation';

/** Levels of a task tracking policy (never filiere nor farm, ADR-023 point 9). */
export const TRACKING_POLICY_LEVELS: readonly string[] = ['global', 'pays', 'org'];
/** D-17 P-12 ceilings (also the maxima of the contract schema). */
export const TRACKING_QUOTAS = { external_per_farm_day: 2, max_relances_per_task: 3, max_personal_tasks: 200, quiet_hours: { from: '20:00', to: '07:00' } } as const;

const minutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
/** Minute [m] in the quiet range [from, to[ (wrapping over midnight when from > to). */
const inQuiet = (m: number, from: number, to: number): boolean => (from < to ? m >= from && m < to : m >= from || m < to);
/** Every quiet minute of [a] is a quiet minute of [b] (1 440 checks). */
function quietWithin(aFrom: string, aTo: string, bFrom: string, bTo: string): boolean {
  const [af, at2, bf, bt] = [aFrom, aTo, bFrom, bTo].map(minutes);
  for (let m = 0; m < 1440; m++) if (inQuiet(m, af, at2) && !inQuiet(m, bf, bt)) return false;
  return true;
}
const REASONS = ['lot_vendu', 'lot_cloture', 'sujet_mort', 'produit_indisponible', 'materiel_indisponible', 'avis_veterinaire', 'meteo', 'deja_fait_ailleurs', 'autre'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const SNAKE = /^[a-z0-9_]{1,50}$/;
const TOP_KEYS = ['kind', 'code', 'optional_statuses', 'grave_delay_days', 'reminders', 'limits', 'recalc', 'reasons', 'override'];
const REMINDER_KEYS = ['before_open_days', 'at_close', 'after_close_days', 'critical_reminders', 'escalation', 'reminder_plan'];
const LIMIT_KEYS = ['max_personal_tasks', 'max_relances_per_task', 'external_per_farm_day', 'quiet_hours'];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => Number.isInteger(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const own = (o: Obj, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const at = (path: string, k: string): string => (path ? `${path}.${k}` : k);
const distinctIn = (v: unknown, allowed: readonly string[], min: number): boolean =>
  Array.isArray(v) && v.length >= min && new Set(v).size === v.length && v.every((x) => allowed.includes(x as string));

/**
 * Errors of a `task_tracking_policy` object placed at [level]; [upper] = the policy resolved from the upper levels (for an
 * `org` object), or null.
 */
export function taskTrackingPolicyIssues(obj: unknown, level: string, upper: unknown = null): ParcoursCheck[] {
  const out: ParcoursCheck[] = [];
  const bad = (path: string, message: string, code = 'politique_suivi_invalide'): void => {
    out.push({ path, code, message });
  };
  if (!TRACKING_POLICY_LEVELS.includes(level)) bad('', `niveau ${level} interdit pour une politique de suivi (global, pays, org)`);
  if (!isObj(obj)) {
    bad('', 'objet attendu');
    return out;
  }
  const int = (o: Obj, k: string, min: number, max: number, path: string): void => {
    if (!own(o, k)) bad(at(path, k), 'champ obligatoire absent');
    else if (!isInt(o[k]) || (o[k] as number) < min || (o[k] as number) > max) bad(at(path, k), `entier de ${min} a ${max} attendu`);
  };
  const closed = (o: Obj, keys: string[], path: string): void => {
    for (const k of Object.keys(o)) if (!keys.includes(k)) bad(at(path, k), `champ non prevu : ${k}`);
  };
  closed(obj, TOP_KEYS, '');
  if (obj.kind !== 'task_tracking_policy') bad('kind', 'doit valoir task_tracking_policy');
  if (!(isStr(obj.code) && SNAKE.test(obj.code))) bad('code', 'code snake_case attendu');
  if (own(obj, 'optional_statuses') && !(distinctIn(obj.optional_statuses, ['reportee'], 0))) bad('optional_statuses', 'seul le statut optionnel reportee existe');
  int(obj, 'grave_delay_days', 1, 60, '');
  if (obj.recalc !== 'preserver_realisees') bad('recalc', 'doit valoir preserver_realisees');
  if (!distinctIn(obj.reasons, REASONS, 1)) bad('reasons', `liste non vide, sans doublon, de motifs connus (${REASONS.join(', ')})`);
  if (own(obj, 'override') && !isObj(obj.override)) bad('override', 'objet attendu');

  const rem = isObj(obj.reminders) ? obj.reminders : null;
  if (!rem) bad('reminders', 'objet attendu');
  else {
    closed(rem, REMINDER_KEYS, 'reminders');
    int(rem, 'before_open_days', 0, 30, 'reminders');
    int(rem, 'after_close_days', 0, 30, 'reminders');
    if (typeof rem.at_close !== 'boolean') bad('reminders.at_close', 'booleen attendu');
    if (rem.critical_reminders !== true) bad('reminders.critical_reminders', 'les taches critiques gardent toujours leurs rappels : doit valoir true (SEC-PARC-37, 38)');
    if (own(rem, 'reminder_plan') && !(isStr(rem.reminder_plan) && SNAKE.test(rem.reminder_plan))) bad('reminders.reminder_plan', 'code snake_case attendu');
    if (own(rem, 'escalation')) {
      const esc = isObj(rem.escalation) ? rem.escalation : null;
      if (!esc) bad('reminders.escalation', 'objet attendu');
      else {
        closed(esc, ['after_close_days', 'to', 'critical_only'], 'reminders.escalation');
        int(esc, 'after_close_days', 0, 30, 'reminders.escalation');
        if (typeof esc.critical_only !== 'boolean') bad('reminders.escalation.critical_only', 'booleen attendu');
        if (!distinctIn(esc.to, ['organisation', 'veterinaire'], 1)) bad('reminders.escalation.to', 'destinataires : organisation, veterinaire (membres consentants, SEC-PARC-42)');
      }
    }
  }

  const lim = isObj(obj.limits) ? obj.limits : null;
  if (!lim) bad('limits', 'objet attendu');
  else {
    closed(lim, LIMIT_KEYS, 'limits');
    int(lim, 'max_personal_tasks', 0, TRACKING_QUOTAS.max_personal_tasks, 'limits');
    int(lim, 'max_relances_per_task', 0, TRACKING_QUOTAS.max_relances_per_task, 'limits');
    int(lim, 'external_per_farm_day', 0, TRACKING_QUOTAS.external_per_farm_day, 'limits');
    const q = isObj(lim.quiet_hours) ? lim.quiet_hours : null;
    if (!q) bad('limits.quiet_hours', 'objet attendu');
    else {
      closed(q, ['from', 'to'], 'limits.quiet_hours');
      for (const k of ['from', 'to']) if (!(isStr(q[k]) && HHMM.test(q[k] as string))) bad(at('limits.quiet_hours', k), 'heure HH:MM attendue');
      if (isStr(q.from) && q.from === q.to) bad('limits.quiet_hours', 'heures calmes vides ou totales : le debut et la fin doivent differer (D-17 P-12)', 'quota_invalide');
    }
  }

  if (level === 'org' && !isObj(upper)) {
    bad('', 'politique du niveau superieur absente : une politique de Structure ne peut pas etre controlee seule (SEC-PARC-37)', 'politique_superieure_absente');
  }
  if (level === 'org' && isObj(upper) && rem && lim) {
    const ur = isObj(upper.reminders) ? upper.reminders : {};
    const ul = isObj(upper.limits) ? upper.limits : {};
    const rarer = (path: string, what: string): void => bad(path, `une Structure ne retire pas et n'espace pas un rappel : ${what} (SEC-PARC-37)`, 'rappel_affaibli');
    if (ur.at_close === true && rem.at_close === false) rarer('reminders.at_close', 'rappel de fermeture supprime');
    if (isInt(ur.after_close_days) && isInt(rem.after_close_days)) {
      if (ur.after_close_days > 0 && rem.after_close_days === 0) rarer('reminders.after_close_days', 'relance de retard supprimee');
      else if (rem.after_close_days > ur.after_close_days) rarer('reminders.after_close_days', 'relance de retard plus tardive');
    }
    if (isInt(ur.before_open_days) && isInt(rem.before_open_days) && rem.before_open_days < ur.before_open_days) rarer('reminders.before_open_days', 'rappel avant ouverture plus tardif');
    const ue = isObj(ur.escalation) ? ur.escalation : null;
    const oe = isObj(rem.escalation) ? rem.escalation : null;
    if (ue && !own(rem, 'escalation')) rarer('reminders.escalation', 'escalade supprimee');
    if (ue && oe) {
      if (isInt(ue.after_close_days) && isInt(oe.after_close_days) && oe.after_close_days > ue.after_close_days) rarer('reminders.escalation.after_close_days', 'escalade plus tardive');
      if (ue.critical_only === false && oe.critical_only === true) rarer('reminders.escalation.critical_only', 'escalade reservee aux taches critiques');
      const lost = (Array.isArray(ue.to) ? ue.to : []).filter((t) => !(Array.isArray(oe.to) && oe.to.includes(t)));
      if (lost.length) rarer('reminders.escalation.to', `destinataire retire : ${lost.join(', ')}`);
    }
    if (isInt(ul.max_relances_per_task) && isInt(lim.max_relances_per_task) && lim.max_relances_per_task < ul.max_relances_per_task) {
      rarer('limits.max_relances_per_task', 'moins de relances que le niveau superieur');
    }
    // Plus d'information pour les taches critiques, jamais moins (decision orchestrateur, Q-PARC-MP03-04) : un quota externe
    // abaisse a 0 supprimerait les rappels externes des taches critiques.
    if (isInt(ul.external_per_farm_day) && ul.external_per_farm_day > 0 && lim.external_per_farm_day === 0) {
      rarer('limits.external_per_farm_day', 'rappels externes des taches critiques supprimes');
    }
    for (const k of ['external_per_farm_day', 'max_personal_tasks']) {
      if (isInt(ul[k]) && isInt(lim[k]) && (lim[k] as number) > (ul[k] as number)) bad(at('limits', k), `quota superieur a celui du niveau superieur (${String(ul[k])})`, 'quota_invalide');
    }
    const q = isObj(lim.quiet_hours) ? lim.quiet_hours : null;
    if (q && isStr(q.from) && isStr(q.to) && HHMM.test(q.from) && HHMM.test(q.to) && !quietWithin(q.from, q.to, TRACKING_QUOTAS.quiet_hours.from, TRACKING_QUOTAS.quiet_hours.to)) {
      rarer('limits.quiet_hours', `heures calmes plus larges que ${TRACKING_QUOTAS.quiet_hours.from} - ${TRACKING_QUOTAS.quiet_hours.to} (D-17 P-12)`);
    }
  }
  return out;
}
