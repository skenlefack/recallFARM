/**
 * Messages and quotas of a Structure (C10, D-17 P-12, SEC-PARC-37, 42): the OrgMessagingDto is a view of the `task_tracking_policy`
 * pack object. Writing it never publishes anything: the object goes into the DRAFT of the organisation pack and is published by the
 * pack studio (four eyes when review_required). The checks are those of the studio (taskTrackingPolicyIssues) plus the P-12 ceilings.
 */
import { taskTrackingPolicyIssues, TRACKING_QUOTAS } from '../studio/parcours/tracking-policy-validation';
import type { Money } from './parcours-impact-view';

export interface MessagingDto {
  reminders: {
    before_open_days: number;
    at_close: boolean;
    after_close_days: number;
    escalation?: { after_close_days: number; to: string[]; critical_only: boolean } | null;
  };
  limits: { external_per_farm_day: number; max_relances_per_task: number; quiet_hours: { from: string; to: string } };
  monthly_budget?: Money | null;
}

export interface Ceilings {
  external_per_farm_day: number;
  max_relances_per_task: number;
  quiet_hours_default: { from: string; to: string };
}

export interface Issue {
  path: string;
  code: string;
  message: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const int = (v: unknown, d: number): number => (Number.isInteger(v) ? (v as number) : d);
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const quiet = (v: unknown): { from: string; to: string } | null =>
  isObj(v) && typeof v.from === 'string' && typeof v.to === 'string' && HHMM.test(v.from) && HHMM.test(v.to) ? { from: v.from, to: v.to } : null;

/** P-12 ceilings, lowered by the upper policy (global + country) when it is stricter. */
export function ceilingsOf(upper: unknown): Ceilings {
  const l = isObj(upper) && isObj(upper.limits) ? upper.limits : {};
  return {
    external_per_farm_day: Math.min(TRACKING_QUOTAS.external_per_farm_day, int(l.external_per_farm_day, TRACKING_QUOTAS.external_per_farm_day)),
    max_relances_per_task: Math.min(TRACKING_QUOTAS.max_relances_per_task, int(l.max_relances_per_task, TRACKING_QUOTAS.max_relances_per_task)),
    quiet_hours_default: quiet(l.quiet_hours) ?? { ...TRACKING_QUOTAS.quiet_hours },
  };
}

/**
 * The DTO of a resolved policy. Without any policy in the stack (no pack defines one), no reminder rule applies: zeros and the P-12
 * quiet hours, never an invented reminder (Q-PARC-BB01-04).
 */
export function dtoOfPolicy(policy: unknown, budget: Money | null): MessagingDto {
  const p = isObj(policy) ? policy : {};
  const r = isObj(p.reminders) ? p.reminders : {};
  const l = isObj(p.limits) ? p.limits : {};
  const e = isObj(r.escalation) ? r.escalation : null;
  return {
    reminders: {
      before_open_days: int(r.before_open_days, 0),
      at_close: r.at_close === true,
      after_close_days: int(r.after_close_days, 0),
      escalation:
        e && Array.isArray(e.to) && e.to.length
          ? { after_close_days: int(e.after_close_days, 0), to: (e.to as unknown[]).filter((x): x is string => typeof x === 'string'), critical_only: e.critical_only === true }
          : null,
    },
    limits: {
      external_per_farm_day: int(l.external_per_farm_day, 0),
      max_relances_per_task: int(l.max_relances_per_task, 0),
      quiet_hours: quiet(l.quiet_hours) ?? { ...TRACKING_QUOTAS.quiet_hours },
    },
    monthly_budget: budget,
  };
}

/**
 * The complete `org` object written in the draft: the upper policy (or the one already in the draft) with the fields of the DTO. The
 * `override` of the upper level is not copied (it governs the levels below the one that declared it). An escalation absent from the DTO
 * is kept; `null` removes it (and is then refused as `rappel_affaibli` if the upper level has one).
 */
export function policyOfDto(dto: MessagingDto, base: unknown): Obj {
  const b: Obj = isObj(base) ? (JSON.parse(JSON.stringify(base)) as Obj) : {};
  delete b.override;
  const reminders: Obj = { ...(isObj(b.reminders) ? b.reminders : {}) };
  reminders.before_open_days = dto.reminders.before_open_days;
  reminders.at_close = dto.reminders.at_close;
  reminders.after_close_days = dto.reminders.after_close_days;
  if (dto.reminders.escalation === null) delete reminders.escalation;
  else if (dto.reminders.escalation !== undefined) reminders.escalation = { ...dto.reminders.escalation, to: [...dto.reminders.escalation.to] };
  const limits: Obj = { ...(isObj(b.limits) ? b.limits : {}) };
  limits.external_per_farm_day = dto.limits.external_per_farm_day;
  limits.max_relances_per_task = dto.limits.max_relances_per_task;
  limits.quiet_hours = { ...dto.limits.quiet_hours };
  return { ...b, kind: 'task_tracking_policy', reminders, limits };
}

/** JSON with sorted keys: jsonb reorders the keys of stored packs ({"to", "from"}), equality must not depend on that order. */
const canonical = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v ?? null);
const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

/**
 * The object WRITTEN in the org pack: only the fields that differ from the upper policy (kind and code kept). The resolution merges it
 * key by key over the upper levels, and refuses any restatement of a locked key even with the same value (`recalc`,
 * `reminders.critical_reminders`...): a complete copy would be refused. The studio checks the RESOLVED policy (MP-PARC-06).
 */
export function partialOfDto(dto: MessagingDto, upper: unknown): Obj {
  const u = isObj(upper) ? upper : {};
  const ur = isObj(u.reminders) ? u.reminders : {};
  const ul = isObj(u.limits) ? u.limits : {};
  const reminders: Obj = {};
  for (const k of ['before_open_days', 'at_close', 'after_close_days'] as const) if (!same(dto.reminders[k], ur[k])) reminders[k] = dto.reminders[k];
  const e = dto.reminders.escalation;
  if (e && !same({ after_close_days: e.after_close_days, to: e.to, critical_only: e.critical_only }, ur.escalation)) reminders.escalation = { after_close_days: e.after_close_days, to: [...e.to], critical_only: e.critical_only };
  const limits: Obj = {};
  for (const k of ['external_per_farm_day', 'max_relances_per_task', 'quiet_hours'] as const) if (!same(dto.limits[k], ul[k])) limits[k] = JSON.parse(JSON.stringify(dto.limits[k]));
  return { kind: 'task_tracking_policy', code: u.code, ...(Object.keys(reminders).length ? { reminders } : {}), ...(Object.keys(limits).length ? { limits } : {}) };
}

/** P-12 ceilings, then every studio rule of an `org` policy against the upper one (SEC-PARC-37). Empty: accepted. */
export function messagingIssues(dto: MessagingDto, candidate: Obj, upper: unknown, ceilings: Ceilings): Issue[] {
  const out: Issue[] = [];
  if (dto.limits.external_per_farm_day > ceilings.external_per_farm_day) {
    out.push({ path: 'limits.external_per_farm_day', code: 'plafond', message: `au plus ${ceilings.external_per_farm_day} message(s) externe(s) par ferme et par jour (D-17 P-12)` });
  }
  if (dto.limits.max_relances_per_task > ceilings.max_relances_per_task) {
    out.push({ path: 'limits.max_relances_per_task', code: 'plafond', message: `au plus ${ceilings.max_relances_per_task} relance(s) par tache (D-17 P-12)` });
  }
  const seen = new Set(out.map((i) => i.path));
  for (const i of taskTrackingPolicyIssues(candidate, 'org', upper)) {
    if (seen.has(i.path) && i.code === 'politique_suivi_invalide') continue; // the ceiling message already says it
    out.push({ path: i.path, code: i.code, message: i.message.slice(0, 2000) });
  }
  return out;
}

/** Resolution refusals of the policy object (override policies of the upper levels): each one is an issue of the DTO. */
export function rejectionIssues(rejected: ReadonlyArray<{ kind: string; code: string; property: string; reason: string }>, code: string): Issue[] {
  return rejected
    .filter((r) => r.kind === 'task_tracking_policy' && r.code === code)
    .map((r) => ({ path: r.property, code: 'refuse_par_politique', message: `valeur refusee par la politique du niveau superieur (${r.reason})` }));
}

// ---- Usage of the month ------------------------------------------------------------------------------------------------

export const USAGE_CHANNELS = ['sms', 'whatsapp', 'voix', 'email'] as const;
type UsageChannel = (typeof USAGE_CHANNELS)[number];
/** Stored channel name -> contract channel. */
const CHANNEL_OF: Record<string, UsageChannel> = { sms: 'sms', whatsapp: 'whatsapp', voice: 'voix', voix: 'voix', email: 'email' };
/** Statuses of a message that was (or will be) sent, hence paid. */
export const SENT_STATUSES = ['en_file', 'envoye', 'delivre'];
/** Status of a send refused before the provider (quota, budget, quiet hours, consent: IN-PARC-01, requests.md). */
export const REFUSED_STATUS = 'ignore';

export interface UsageRow {
  channel: string;
  status: string;
  currency: string | null;
  messages: number;
  cost_minor: number | null;
}

export interface Usage {
  month: string;
  by_channel: Array<{ channel: UsageChannel; messages: number; cost: Money }>;
  total_cost: Money;
  budget: Money | null;
  budget_used_bp: number | null;
  refused: number;
}

/** Messages and cost of the month by channel, in the currency of the Structure (a cost in another currency is never converted: left out). */
export function usageOf(rows: readonly UsageRow[], month: string, currency: string, budget: Money | null): Usage {
  const by = new Map<UsageChannel, { messages: number; cost: number }>(USAGE_CHANNELS.map((c) => [c, { messages: 0, cost: 0 }]));
  let refused = 0;
  for (const r of rows) {
    if (r.status === REFUSED_STATUS) {
      refused += r.messages;
      continue;
    }
    const ch = CHANNEL_OF[r.channel];
    if (!ch || !SENT_STATUSES.includes(r.status)) continue;
    const cell = by.get(ch)!;
    cell.messages += r.messages;
    if (r.currency === currency && Number.isInteger(r.cost_minor)) cell.cost += r.cost_minor as number;
  }
  const by_channel = USAGE_CHANNELS.map((channel) => ({ channel, messages: by.get(channel)!.messages, cost: { amount_minor: by.get(channel)!.cost, currency } }));
  const total = by_channel.reduce((a, c) => a + c.cost.amount_minor, 0);
  const used = budget && budget.currency === currency && budget.amount_minor > 0 ? Math.round((10000 * total) / budget.amount_minor) : null;
  return { month, by_channel, total_cost: { amount_minor: total, currency }, budget, budget_used_bp: used, refused };
}
