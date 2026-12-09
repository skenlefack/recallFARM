import type { WriteScopeTarget } from '../billing/entitlements.service';
import { ORDINARY_WRITE, ReadOnlyDecision, ReadOnlyPolicy } from '../billing/read-only';
import { AccessService } from '../common/access.service';
import { AuthUser } from '../common/auth';
import { AppError } from '../common/errors';
import { Farm } from '../database/entities';
import { todayOfFarm } from '../health/date-tolerance';
import { RemindersService } from '../health/reminders.service';
import { SubjectInfo, SubjectsService } from '../health/subjects.service';
import { ParamsService } from '../params/params.service';

/** Action of `entitlement_policy.read_only_allowed_actions` that a pushed act can carry (contract x-read-only-policy.allowed_actions). */
export const REMINDER_DONE = 'rappel_fait';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
/** Entities other changes refer to (`farm_id`, `subject_id`): when held, the changes that name them are held too. */
const HELD_PARENTS = ['farms', 'batches', 'dogs', 'animals'];
/** Entities whose farm is the farm of their subject (the services ignore any other farm_id). */
const BY_SUBJECT = ['health_events', 'daily_logs'];

/** A change of the push, as the gate sees it. */
export interface GateChange {
  entity: string;
  op: 'upsert' | 'delete';
  id: string;
  client_rev: number;
  data?: Record<string, unknown>;
}

/** Contract SyncHeldEntryView: a change aimed at a farm in read-only, neither applied nor rejected (kept by the device, resent after payment). */
export interface SyncHeldEntry {
  id: string;
  entity: string;
  error: unknown;
}

export type GateVerdict =
  /** Write as usual (rights live, enforcement off, replay window, or a target left to the service's own access control). */
  | { kind: 'pass' }
  | { kind: 'held'; entry: SyncHeldEntry }
  /**
   * Read-only, but the act closes an open step of the reminder engine: applied, and the open reminder row of that step (same [disease], same [protocol]
   * when the engine names one: a step code can exist in several protocols) is confirmed via `sync`.
   */
  | { kind: 'rappel_fait'; step: string; disease: string; protocol: string | null }
  /** Read-only, same act already recorded by POST /reminders/{id}/confirm: acknowledged as it stands, nothing written. */
  | { kind: 'no_effect'; existing: Record<string, unknown> };

/** What a change is aimed at, from the row it rewrites and from the change itself. */
export interface ChangeRefs {
  farmIds: string[];
  subject: { type: string; id: string } | null;
  organisationId: string | null;
  /** A new farm outside any organisation: the rights of the account (annexe C2). */
  account: boolean;
}

/**
 * Targets of a change (contract x-read-only-policy.rule: rights of the farm, else of the organisation, else of the account), limited to where the row is
 * really written: the farm of the existing row, the farm of the subject for an act or a daily log (the services take the subject's farm), the farm_id of
 * the change for the other rows (the services write there), the organisation of a new farm, else the account. Pure.
 */
export function changeRefs(entity: string, op: 'upsert' | 'delete', existing: Record<string, unknown> | null, data: Record<string, unknown> | undefined): ChangeRefs {
  const refs: ChangeRefs = { farmIds: [], subject: null, organisationId: null, account: false };
  const add = (id: unknown) => {
    if (isUuid(id) && !refs.farmIds.includes(id)) refs.farmIds.push(id);
  };
  if (entity === 'farms') {
    if (existing) add(existing.id);
    else if (op === 'upsert' && isUuid(data?.organisation_id)) refs.organisationId = data!.organisation_id as string;
    else if (op === 'upsert') refs.account = true;
    return refs;
  }
  if (existing) add(existing.farm_id);
  if (op === 'delete' || !data) return refs;
  if (BY_SUBJECT.includes(entity)) {
    if (typeof data.subject_type === 'string' && isUuid(data.subject_id)) refs.subject = { type: data.subject_type, id: data.subject_id };
  } else add(data.farm_id);
  return refs;
}

/** A step of the engine output (ENGINES.md §2). */
export interface EngineStep {
  step: string;
  disease: string;
  due_date: string;
  protocol?: string;
}

/**
 * The open reminder an act closes (contract open_reminder 0.5.4, D-15 Q-V3-19, aligned on POST /reminders/{id}/confirm): a step NOT DONE and NOT CANCELLED
 * computed by the reminder engine for the subject, whatever its date (upcoming, due or late), whether or not a `reminders` row exists, with the act's
 * `protocol_step`, and its disease and protocol when the act names them. [cancelled]: occurrences cancelled by the farmer (`reminders` rows `annule`,
 * same step and due date). Null otherwise (an ordinary act). Pure.
 */
export function openStep(
  computed: readonly EngineStep[],
  act: { protocol_step?: unknown; disease?: unknown; protocol_id?: unknown },
  cancelled: ReadonlyArray<Record<string, unknown>> = [],
): EngineStep | null {
  if (typeof act.protocol_step !== 'string' || !act.protocol_step) return null;
  return (
    computed.find(
      (c) =>
        c.step === act.protocol_step &&
        !cancelled.some((x) => x.step === c.step && x.due_date === c.due_date) &&
        (typeof act.disease !== 'string' || !act.disease || act.disease === c.disease) &&
        (typeof act.protocol_id !== 'string' || !act.protocol_id || act.protocol_id === c.protocol),
    ) ?? null
  );
}

/** Columns of `health_events` written from the act as sent (HealthEventsService.write); anything else in a change is server-owned or ignored. */
const ACT_COLUMNS = [
  'subject_type', 'subject_id', 'event_type', 'disease', 'product', 'product_batch_no', 'dose_route', 'event_date', 'next_due', 'withdrawal_meat_until',
  'withdrawal_milk_until', 'withdrawal_eggs_until', 'protocol_id', 'protocol_step', 'performed_by', 'campaign_id', 'active_substance_code', 'quantity_value',
  'quantity_unit', 'doses_count', 'notes',
] as const;
/** Derived by the service from the step when the act leaves them empty: an empty value sent is "derive it", not a change. */
const DERIVED_FROM_STEP = ['disease', 'protocol_id'];

const blank = (v: unknown): boolean => v === null || v === undefined;
const sameValue = (a: unknown, b: unknown): boolean => {
  if (blank(a) || blank(b)) return blank(a) && blank(b);
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
  return JSON.stringify(a) === JSON.stringify(b);
};

/**
 * True when writing the act [data] over the stored row [row] would change nothing (contract allowed_actions.rappel_fait, channel `synchro`: « meme id deja
 * cree par /confirm = sans effet ; tout autre changement : held »). A field absent from the change keeps the stored value (partial change); attributes are
 * merged key by key; a cost (object or flat `cost_minor`) is compared with the stored amount and currency; a stock consumption is always a change. Pure.
 */
export function actUnchanged(data: Record<string, unknown>, row: Record<string, unknown>): boolean {
  for (const k of ACT_COLUMNS) {
    if (!(k in data)) continue;
    if (DERIVED_FROM_STEP.includes(k) && blank(data[k])) continue;
    if (!sameValue(data[k], row[k])) return false;
  }
  if (data.consume_stock) return false;
  const cost = data.cost as { amount_minor?: unknown; currency?: unknown } | null | undefined;
  if ('cost' in data) {
    if (!sameValue(cost?.amount_minor, row.cost_minor) || (!blank(cost) && !sameValue(cost?.currency, row.currency))) return false;
  } else if ('cost_minor' in data) {
    if (!sameValue(data.cost_minor, row.cost_minor) || (!blank(data.cost_minor) && 'currency' in data && !sameValue(data.currency, row.currency))) return false;
  }
  if (data.attributes !== undefined && data.attributes !== null) {
    if (typeof data.attributes !== 'object') return false;
    const stored = (row.attributes ?? {}) as Record<string, unknown>;
    for (const [k, v] of Object.entries(data.attributes as Record<string, unknown>)) if (!sameValue(v, stored[k])) return false;
  }
  return true;
}

/**
 * Contract `sync_act_restrictions` (0.5.4): what makes a pushed act an ordinary write rather than a confirmation (same restrictions as /confirm): a stock
 * consumption, a stock movement, a cost (flat `cost_minor` or `cost` object, other than 0) or a currency. The field named, or null. Pure.
 */
export function syncActExcess(data: Record<string, unknown>): string | null {
  if (data.consume_stock) return 'consume_stock';
  if (!blank(data.stock_movement_id)) return 'stock_movement_id';
  if (!blank(data.cost_minor) && Number(data.cost_minor) !== 0) return 'cost_minor';
  const cost = data.cost;
  if (cost !== null && cost !== undefined) {
    const amount = typeof cost === 'object' ? (cost as { amount_minor?: unknown }).amount_minor : cost;
    if (typeof cost !== 'object' || (!blank(amount) && Number(amount) !== 0)) return 'cost';
  }
  if (!blank(data.currency)) return 'currency';
  return null;
}

/** SyncHeldEntryView of a refused change: the error object of ReadOnlyErrorView (403 PLAN_REQUIRED, details.rule SUB-READ-ONLY). */
export function heldEntry(ch: { id: string; entity: string }, d: ReadOnlyDecision): SyncHeldEntry {
  return { id: ch.id, entity: ch.entity, error: (ReadOnlyPolicy.error(d).getResponse() as { error: unknown }).error };
}

export interface GateDeps {
  policy: Pick<ReadOnlyPolicy, 'decide'>;
  access: Pick<AccessService, 'farm' | 'membership'>;
  subjects: Pick<SubjectsService, 'load'>;
  reminders: Pick<RemindersService, 'compute'>;
  params: Pick<ParamsService, 'countryTimezone'>;
  /** Row of a pushed entity (raw columns), null when absent. */
  row: (entity: string, id: string) => Promise<Record<string, unknown> | null>;
  /** Rows of a pushed entity by id, in one query (absent ids are simply missing). */
  rows: (entity: string, ids: string[]) => Promise<Array<Record<string, unknown>>>;
  query: (sql: string, params: unknown[]) => Promise<Array<Record<string, unknown>>>;
}

interface Target {
  key: string;
  target: WriteScopeTarget;
}
interface FarmTarget extends Target {
  farm: Farm;
}

/**
 * Read-only rule of POST /v1/sync/push, decided PER CHANGE (D-11 point 4, ADR-018, contract x-read-only-policy service_level and replay; task BE-03).
 * One instance per push, created only when TRIAL_ENFORCEMENT is on: one decision per distinct target (farm, organisation, account) and action for the
 * whole push, at the server time of the reception; the push is always a replay (window `sync_drain_hours` after `read_only_since`). A target the actor
 * cannot reach (unknown, out of scope, not a member) is never decided here: the service answers with its own access control (no oracle on a row).
 */
export class SyncWriteGate {
  private readonly decisions = new Map<string, Promise<ReadOnlyDecision>>();
  /** Rows read ahead for a segment (`entity:id` -> row or null), each used once: a later change of the same id in the push reads it again. */
  private readonly ahead = new Map<string, Record<string, unknown> | null>();
  /**
   * Farms and subjects (batches, dogs, animals) held earlier in this push, with the error they were held with. A change that names one of them (its
   * `farm_id` or `subject_id`) is held with the same error: the row it needs is not written yet (a new farm or batch created offline), so the service would
   * answer 404 and the device would drop the change for good (revue MAJ-2); after payment the device resends them in order and all are applied.
   */
  private readonly heldIds = new Map<string, unknown>();
  /** Subjects of the push (their farm never changes). */
  private readonly subjectsSeen = new Map<string, Promise<SubjectInfo | null>>();

  constructor(
    private readonly deps: GateDeps,
    private readonly user: AuthUser,
    private readonly now: Date,
  ) {}

  /** Reads ahead the rows of [changes] (entities already validated by the caller): one query per entity instead of one per change. */
  async prefetch(changes: readonly GateChange[]): Promise<void> {
    const byEntity = new Map<string, string[]>();
    for (const c of changes) byEntity.set(c.entity, [...(byEntity.get(c.entity) ?? []), c.id]);
    for (const [entity, ids] of byEntity) {
      const found = new Map((await this.deps.rows(entity, ids)).map((r) => [r.id as string, r]));
      for (const id of ids) this.ahead.set(`${entity}:${id}`, found.get(id) ?? null);
    }
  }

  private async existing(ch: GateChange): Promise<Record<string, unknown> | null> {
    const key = `${ch.entity}:${ch.id}`;
    if (this.ahead.has(key)) {
      const row = this.ahead.get(key) ?? null;
      this.ahead.delete(key);
      return row;
    }
    return this.deps.row(ch.entity, ch.id);
  }

  async check(ch: GateChange): Promise<GateVerdict> {
    const { verdict, unwritten } = await this.decideChange(ch);
    // Only a parent with no row yet is remembered: an EXISTING farm or batch held (e.g. renamed in read-only) is still there for its children, which
    // are decided on their own (an act closing a reminder of that batch stays rappel_fait).
    if (verdict.kind === 'held' && unwritten && HELD_PARENTS.includes(ch.entity)) this.heldIds.set(ch.id, verdict.entry.error);
    return verdict;
  }

  /** The verdict, and whether the row of the change does not exist yet (`unwritten`): a new row, or a child of a parent held unwritten. */
  private async decideChange(ch: GateChange): Promise<{ verdict: GateVerdict; unwritten: boolean }> {
    for (const ref of [ch.data?.farm_id, ch.data?.subject_id]) {
      if (typeof ref === 'string' && this.heldIds.has(ref)) return { verdict: { kind: 'held', entry: { id: ch.id, entity: ch.entity, error: this.heldIds.get(ref) } }, unwritten: true };
    }
    const existing = await this.existing(ch);
    return { verdict: await this.decideRow(ch, existing), unwritten: existing === null };
  }

  private async decideRow(ch: GateChange, existing: Record<string, unknown> | null): Promise<GateVerdict> {
    const refs = changeRefs(ch.entity, ch.op, existing, ch.data);
    const resolved = await this.targets(refs);
    if (!resolved?.targets.length) return { kind: 'pass' };
    const decisions = await Promise.all(resolved.targets.map((t) => this.decide(t, ORDINARY_WRITE)));
    const refusal = decisions.find((d) => !d.allowed);
    if (!refusal) return { kind: 'pass' };
    // A subject is only read from the data of an upsert (changeRefs): an act aimed at its subject's farm.
    if (ch.entity === 'health_events' && resolved.subject) {
      const done = await this.reminderDone(ch.id, ch.data as Record<string, unknown>, existing, resolved.subject);
      if (done) return done;
    }
    return { kind: 'held', entry: heldEntry(ch, refusal) };
  }

  /**
   * Contract allowed_actions.rappel_fait, channel `synchro`: a NEW act carrying protocol_step that closes an open step of the engine for its subject (any
   * date, not cancelled) within sync_act_restrictions (no stock, no cost: an ordinary write) passes when the policy permits the action; the same id already recorded by a confirmation is
   * acknowledged without effect ONLY when the change carries the stored act unchanged (actUnchanged): a correction made offline (notes, cost...) is held,
   * then applied after payment, never answered `applied` and overwritten by the server copy. Anything else is held.
   */
  private async reminderDone(id: string, data: Record<string, unknown>, existing: Record<string, unknown> | null, subject: { info: SubjectInfo; target: FarmTarget }): Promise<GateVerdict | null> {
    if (existing) {
      if (existing.deleted_at || existing.subject_id !== subject.info.id || !actUnchanged(data, existing)) return null;
      const rows = await this.deps.query(`SELECT 1 AS one FROM reminders WHERE health_event_id = $1 AND status = 'confirme' LIMIT 1`, [id]);
      return rows.length ? { kind: 'no_effect', existing } : null;
    }
    // Without a step, or beyond sync_act_restrictions (stock, cost: an ordinary write), the act cannot close a reminder: the engine is not run.
    if (typeof data.protocol_step !== 'string' || !data.protocol_step || syncActExcess(data)) return null;
    const farm = subject.target.farm;
    const today = await todayOfFarm(this.deps.params, farm);
    const cancelled = await this.deps.query(`SELECT step, due_date FROM reminders WHERE subject_type = $1 AND subject_id = $2 AND step = $3 AND status = 'annule'`, [
      subject.info.type,
      subject.info.id,
      data.protocol_step,
    ]);
    const step = openStep(await this.deps.reminders.compute(subject.info, farm, today), data, cancelled);
    if (!step) return null;
    return (await this.decide(subject.target, REMINDER_DONE)).allowed ? { kind: 'rappel_fait', step: step.step, disease: step.disease, protocol: step.protocol ?? null } : null;
  }

  private decide(t: Target, action: string): Promise<ReadOnlyDecision> {
    const key = `${t.key}|${action}`;
    let d = this.decisions.get(key);
    if (!d) {
      d = this.deps.policy.decide(t.target, action, { replay: true, now: this.now });
      this.decisions.set(key, d);
    }
    return d;
  }

  /** The targets of [refs], or null when one of them is out of the actor's reach (the service decides). */
  private async targets(refs: ChangeRefs): Promise<{ targets: Target[]; subject: { info: SubjectInfo; target: FarmTarget } | null } | null> {
    const out: Target[] = [];
    let info: SubjectInfo | null = null;
    const farmIds = [...refs.farmIds];
    if (refs.subject) {
      const ref = refs.subject;
      const key = `${ref.type}:${ref.id}`;
      let seen = this.subjectsSeen.get(key);
      if (!seen) {
        seen = this.reachable(() => this.deps.subjects.load(ref.type, ref.id));
        this.subjectsSeen.set(key, seen);
      }
      info = await seen;
      if (!info) return null;
      if (!farmIds.includes(info.farm_id)) farmIds.push(info.farm_id);
    }
    const byFarm = new Map<string, FarmTarget>();
    for (const id of farmIds) {
      const farm = await this.reachable(() => this.deps.access.farm(this.user, id, 'read'));
      if (!farm) return null;
      const t: FarmTarget = { key: `farm:${farm.id}`, target: { farm: { id: farm.id, owner_id: farm.owner_id, organisation_id: farm.organisation_id, country: farm.country } }, farm };
      byFarm.set(id, t);
      out.push(t);
    }
    if (refs.organisationId) {
      if (!(await this.deps.access.membership(this.user, refs.organisationId))) return null;
      const rows = await this.deps.query(`SELECT country FROM organisations WHERE id = $1 AND deleted_at IS NULL`, [refs.organisationId]);
      const country = rows[0]?.country;
      if (typeof country !== 'string' || !country) return null;
      out.push({ key: `org:${refs.organisationId}`, target: { organisation: { id: refs.organisationId, country } } });
    }
    if (refs.account) {
      const rows = await this.deps.query(`SELECT country FROM users WHERE id = $1`, [this.user.id]);
      const country = rows[0]?.country;
      if (typeof country !== 'string' || !country) return null;
      out.push({ key: `user:${this.user.id}`, target: { user_id: this.user.id, country } });
    }
    return { targets: out, subject: info ? { info, target: byFarm.get(info.farm_id)! } : null };
  }

  /** A business refusal (not found, out of scope) means "not reachable": the service gives its own answer. Anything else propagates (503). */
  private async reachable<T>(load: () => Promise<T>): Promise<T | null> {
    try {
      return await load();
    } catch (e) {
      if (e instanceof AppError) return null;
      throw e;
    }
  }
}
