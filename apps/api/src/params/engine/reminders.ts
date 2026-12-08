import { addDays, daysBetween, isDateString } from '../../common/dates';

/** Reminder engine (ENGINES.md §2, dossier 12 §6.2, 01 EF-VAC). Pure and deterministic. */

export interface ProtocolStep {
  code: string;
  disease: string;
  offset_days: number;
  route?: string;
  certificate?: boolean;
  [k: string]: unknown;
}

export interface Protocol {
  kind?: string;
  code: string;
  species?: string;
  production_type?: string;
  reference: string;
  mandatory?: boolean;
  steps: ProtocolStep[];
  recurring?: { disease: string; every_days: number; after_step?: string; route?: string; certificate?: boolean };
}

export interface EngineSubject {
  type?: string;
  start_date?: string | null;
  birth_date?: string | null;
  created_at?: string | null;
  [k: string]: unknown;
}

export interface EngineEvent {
  protocol_step?: string | null;
  disease?: string | null;
  event_date: string;
  next_due?: string | null;
}

export type ReminderTiming = 'en_retard' | 'aujourdhui' | 'a_venir';

export interface ComputedReminder {
  step: string;
  disease: string;
  due_date: string;
  status: ReminderTiming;
  priority: 'haute' | 'normale';
  kind: 'protocole' | 'recurrent' | 'manuel';
  protocol?: string;
  route?: string;
}

export interface DiseaseInfo {
  code: string;
  notifiable?: boolean;
}

/** Bound of `offset_days` (absolute) and of `every_days` (rule 8, ENGINES.md §2). */
export const MAX_ENGINE_DAYS = 36500;

function isText(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isDayCount(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

/** One invalid element of a protocol (rule 8): `step` = step code, or null for the recurrence. */
export interface ProtocolIssue {
  protocol: string;
  step: string | null;
  field: string;
  reason: 'invalide';
}

/**
 * Invalid elements of [protocol] (rule 8, ENGINES.md §2), pure: steps in order (`offset_days`, `code`, `disease`),
 * then the recurrence (`recurring.every_days`, `recurring.disease`, `recurring.after_step`). Twin of
 * ReminderEngine.protocolIssues (reminder_engine.dart). An element listed here produces no reminder.
 */
export function protocolIssues(protocol: unknown): ProtocolIssue[] {
  const p = isRecord(protocol) ? protocol : {};
  const code = typeof p.code === 'string' ? p.code : '';
  const out: ProtocolIssue[] = [];
  const add = (step: string | null, field: string) => out.push({ protocol: code, step, field, reason: 'invalide' });
  for (const raw of Array.isArray(p.steps) ? p.steps : []) {
    const s = isRecord(raw) ? raw : {};
    const step = typeof s.code === 'string' ? s.code : null;
    if (!isDayCount(s.offset_days, -MAX_ENGINE_DAYS, MAX_ENGINE_DAYS)) add(step, 'offset_days');
    if (!isText(s.code)) add(step, 'code');
    if (!isText(s.disease)) add(step, 'disease');
  }
  const rec = p.recurring;
  if (rec !== undefined && rec !== null) {
    const r = isRecord(rec) ? rec : {};
    if (!isDayCount(r.every_days, 1, MAX_ENGINE_DAYS)) add(null, 'recurring.every_days');
    if (!isText(r.disease)) add(null, 'recurring.disease');
    if (r.after_step !== undefined && typeof r.after_step !== 'string') add(null, 'recurring.after_step');
  }
  return out;
}

/** Steps due more than this many days before the subject was registered are ignored (rule 7). */
export const IGNORE_PAST_DAYS = 30;

export function timing(dueDate: string, today: string): ReminderTiming {
  if (today > dueDate) return 'en_retard';
  if (today === dueDate) return 'aujourdhui';
  return 'a_venir';
}

function priorityOf(disease: string, protocol: Protocol | null, diseases: Record<string, DiseaseInfo>): 'haute' | 'normale' {
  if (diseases[disease]?.notifiable) return 'haute';
  if (protocol?.mandatory) return 'haute';
  return 'normale';
}

export function computeProtocolReminders(
  protocol: Protocol,
  subject: EngineSubject,
  events: EngineEvent[],
  today: string,
  diseases: Record<string, DiseaseInfo>,
): ComputedReminder[] {
  // Rule 8: a reference date that is not a valid `YYYY-MM-DD` -> no reminder of the protocol; an act whose
  // event_date is not one is ignored; an invalid step or recurrence is ignored, never preventing the others.
  const refDate = subject[protocol.reference];
  if (!isDateString(refDate)) return [];
  events = events.filter((e) => isDateString(e.event_date));
  const createdAt = (subject.created_at ?? refDate).slice(0, 10);
  const done = new Set(events.filter((e) => e.protocol_step).map((e) => e.protocol_step as string));
  const out: ComputedReminder[] = [];
  const issues = protocolIssues(protocol);
  const invalid = new Set(issues.map((i) => i.step));
  const steps: unknown[] = Array.isArray(protocol.steps) ? protocol.steps : [];
  const recurringOk = !issues.some((i) => i.step === null && i.field.startsWith('recurring.'));

  for (const raw of steps) {
    const step = raw as ProtocolStep;
    if (!isRecord(raw) || !isText(step.code) || invalid.has(step.code)) continue;
    if (done.has(step.code)) continue;
    const due = addDays(refDate, step.offset_days);
    if (daysBetween(due, createdAt) > IGNORE_PAST_DAYS) continue; // registered "en cours de vie"
    out.push({
      step: step.code,
      disease: step.disease,
      due_date: due,
      status: timing(due, today),
      priority: priorityOf(step.disease, protocol, diseases),
      kind: 'protocole',
      protocol: protocol.code,
      route: step.route,
    });
  }

  const rec = protocol.recurring;
  if (rec && recurringOk) {
    let last: string | null = null;
    if (rec.after_step) {
      const afterDates = events.filter((e) => e.protocol_step === rec.after_step).map((e) => e.event_date.slice(0, 10));
      if (afterDates.length > 0) {
        last = afterDates.sort().at(-1)!;
        const later = events
          .filter((e) => e.disease === rec.disease && e.event_date.slice(0, 10) > last!)
          .map((e) => e.event_date.slice(0, 10))
          .sort();
        if (later.length) last = later.at(-1)!;
      }
    } else {
      const dates = events.filter((e) => e.disease === rec.disease).map((e) => e.event_date.slice(0, 10)).sort();
      if (dates.length) last = dates.at(-1)!;
    }
    if (last) {
      const due = addDays(last, rec.every_days);
      out.push({
        step: `${rec.disease}_recurrent`,
        disease: rec.disease,
        due_date: due,
        status: timing(due, today),
        priority: priorityOf(rec.disease, protocol, diseases),
        kind: 'recurrent',
        protocol: protocol.code,
        route: rec.route,
      });
    }
  }
  return sortReminders(out);
}

/** Rule 4: an act outside any protocol with `next_due` creates a manual reminder (until a later act of the same disease). */
export function computeManualReminders(
  events: EngineEvent[],
  today: string,
  diseases: Record<string, DiseaseInfo>,
): ComputedReminder[] {
  const out: ComputedReminder[] = [];
  // Rule 8: an act whose event_date, or a next_due, is not a valid `YYYY-MM-DD` is ignored.
  events = events.filter((e) => isDateString(e.event_date));
  for (const e of events) {
    if (e.protocol_step || !isDateString(e.next_due) || !e.disease) continue;
    const superseded = events.some((o) => o !== e && o.disease === e.disease && o.event_date.slice(0, 10) > e.event_date.slice(0, 10));
    if (superseded) continue;
    const due = e.next_due.slice(0, 10);
    out.push({
      step: `${e.disease}_manuel_${e.event_date.slice(0, 10)}`,
      disease: e.disease,
      due_date: due,
      status: timing(due, today),
      priority: priorityOf(e.disease, null, diseases),
      kind: 'manuel',
    });
  }
  return sortReminders(out);
}

export function sortReminders(list: ComputedReminder[]): ComputedReminder[] {
  return list
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (a.r.due_date < b.r.due_date ? -1 : a.r.due_date > b.r.due_date ? 1 : a.i - b.i))
    .map((x) => x.r);
}

export interface ReminderPlan {
  offsets_days: number[];
  channels: Record<string, string[]>;
  /** External channels in order of priority (rule 6.d, D-14); absent = every allowed channel leaves together. */
  channel_priority?: string[];
  quiet_hours?: { start: string; end: string };
  max_sms_per_day?: number;
  max_email_per_day?: number;
}

/** Contact of the recipient (rule 6.c): `email_verified` = the address is usable (verified, no recent bounce). */
export interface ReminderContact {
  email_verified?: boolean;
}

export interface PlannedNotification {
  offset: number;
  send_date: string;
  /** What leaves first: `app` always at the head, then the allowed channels (rule 6.e). */
  channels: string[];
  /** Fallback channels in order, tried by the scheduler only after a failure or bounce; present only when not empty. */
  fallback?: string[];
}

/** Channels read by rule 6.b; any other value is ignored. */
const KNOWN_CHANNELS = ['app', 'email', 'sms', 'whatsapp'];
/** Channels that may appear in `channel_priority` (rule 6.d). */
const EXTERNAL_CHANNELS = ['email', 'sms', 'whatsapp'];

/** Keeps the first copy of each value, in order. */
function uniq<T>(xs: T[]): T[] {
  return xs.filter((x, i) => xs.indexOf(x) === i);
}

/**
 * Rule 6 revised (ENGINES.md §2, D-14): notification plan of an open reminder. Pure; twin of
 * ReminderEngine.notificationPlan (reminder_engine.dart), vectors `reminders.json` groups `notification_plan` and
 * `delivery_plan`. `email` needs `contact.email_verified === true` (no entitlement), `sms` needs `rappels_sms`,
 * `whatsapp` needs `rappels_whatsapp` (`*` grants both, never the e-mail). Without `channel_priority` every allowed
 * channel leaves together; with it, `channels` carries the first allowed channel of the priority and `fallback` the rest.
 */
export function notificationPlan(
  plan: ReminderPlan,
  dueDate: string,
  entitlements: string[],
  contact?: ReminderContact | null,
): PlannedNotification[] {
  const all = entitlements.includes('*');
  const allowed = (c: string): boolean =>
    c === 'app' ||
    (c === 'email' && contact?.email_verified === true) ||
    (c === 'sms' && (all || entitlements.includes('rappels_sms'))) ||
    (c === 'whatsapp' && (all || entitlements.includes('rappels_whatsapp')));
  const rawOffsets: unknown[] = Array.isArray(plan.offsets_days) ? plan.offsets_days : [];
  const offsets = uniq(rawOffsets.filter((o): o is number => typeof o === 'number' && Number.isInteger(o))).sort((a, b) => a - b);
  const rawPrio: unknown = plan.channel_priority;
  const priority = Array.isArray(rawPrio)
    ? uniq(rawPrio.filter((c): c is string => typeof c === 'string' && EXTERNAL_CHANNELS.includes(c)))
    : [];
  const byOffset: unknown = plan.channels;
  return offsets.map((offset) => {
    const raw: unknown = isRecord(byOffset) ? byOffset[String(offset)] : undefined;
    const declared = uniq((Array.isArray(raw) ? raw : ['app']).filter((c): c is string => typeof c === 'string' && KNOWN_CHANNELS.includes(c)));
    const ok = declared.filter(allowed).filter((c) => c !== 'app');
    const out: PlannedNotification = { offset, send_date: addDays(dueDate, offset), channels: ['app'] };
    if (priority.length === 0) {
      out.channels.push(...ok);
      return out;
    }
    const chain = ok.filter((c) => priority.includes(c)).sort((a, b) => priority.indexOf(a) - priority.indexOf(b));
    out.channels.push(...ok.filter((c) => !priority.includes(c)), ...chain.slice(0, 1));
    if (chain.length > 1) out.fallback = chain.slice(1);
    return out;
  });
}
