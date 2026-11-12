import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AccessService } from '../common/access.service';
import { AuthUser } from '../common/auth';
import { AppError, Errors } from '../common/errors';
import { RequestMemo } from '../common/request-memo';
import { FarmInput, FarmsService } from '../farms/farms.service';
import { HealthEventInput, HealthEventsService } from '../health/health-events.service';
import { TaskInput, TasksService } from '../health/tasks.service';
import { DailyLogInput, JournalService, mergeDailyLogs } from '../journal/journal.service';
import { AnimalInput, BatchInput, DogInput, LivestockService } from '../livestock/livestock.service';
import { ParamsService } from '../params/params.service';
import { ExpenseInput, MovementInput, SaleInput, StockSalesService } from '../stock-sales/stock-sales.service';

export const PUSH_ENTITIES = ['farms', 'batches', 'dogs', 'animals', 'daily_logs', 'health_events', 'tasks', 'stock_movements', 'sales', 'expenses'] as const;
export const PULL_ENTITIES = [...PUSH_ENTITIES, 'reminders', 'alerts', 'params'] as const;
const TABLE: Record<string, string> = {
  farms: 'farms', batches: 'batches', dogs: 'dogs', animals: 'animals', daily_logs: 'daily_logs', health_events: 'health_events', tasks: 'tasks',
  stock_movements: 'stock_movements', sales: 'products_sales', expenses: 'expenses', reminders: 'reminders', alerts: 'alert_events',
};
/** Derived aggregates are never accepted in push (RG-SYN-01). */
const DERIVED: Record<string, string[]> = {
  batches: ['current_count', 'mortality_total', 'mortality_pct', 'age_days'],
  dogs: ['rabies_status', 'rabies_valid_until', 'age_days'],
  sales: ['amount', 'amount_minor'],
  daily_logs: ['computed', 'alert_event_id'],
};
const SERVER_FIELDS = ['created_at', 'updated_at', 'deleted_at', 'created_by', 'updated_by', 'sync_version', 'client_rev', 'last_device_id', 'geog', 'param_version', 'owner_id'];

export interface PushChange {
  entity: string;
  op: 'upsert' | 'delete';
  id: string;
  client_rev: number;
  data?: Record<string, unknown>;
}

type Outcome =
  | { kind: 'applied'; entry: { id: string; sync_version: number; server_fields?: Record<string, unknown> } }
  | { kind: 'conflict'; entry: { id: string; server_data: unknown; merged_data: unknown } }
  | { kind: 'rejected'; entry: { id: string; error: unknown } };

/** Result of one change before the final rows are read back (one query per entity for a whole segment). */
type Pending =
  | { kind: 'done'; outcome: Outcome }
  | { kind: 'applied'; rowId: string; entity: string; sent: Record<string, unknown> | undefined }
  | { kind: 'applied_now'; id: string }
  | { kind: 'conflict'; id: string; rowId: string; entity: string; serverData: unknown }
  | { kind: 'dup'; of: number };

/** Per-segment cache: receipts and rows are read with one query for the whole segment instead of one per change. */
interface SegmentCtx {
  receipts: Map<string, Outcome>;
  rows: Map<string, Record<string, unknown> | null>;
  touched: Set<string>;
}

/** Entities whose row is only changed by their own changes (no side effect from another entity): safe to prefetch. */
const PREFETCH = ['daily_logs', 'health_events', 'tasks', 'stock_movements', 'sales', 'expenses'];
/** Entities other changes can depend on (subjects, farm): their changes and their dependants stay in order on the main lane. */
const OWNER_ENTITIES = ['farms', 'batches', 'dogs', 'animals'];
/** Entities whose write has per-subject side effects (batch recount, reminders, alerts). */
const SUBJECT_ENTITIES = ['daily_logs', 'health_events'];
/** Receipts are written (and rows read back) every SEGMENT changes: bounds the work replayed after a crash. */
const SEGMENT = 50;
/** Server-owned bookkeeping the device does not need in the push acknowledgement. */
const ACK_SKIP = new Set(['id', 'created_by', 'updated_by', 'last_device_id', 'client_rev', 'deleted_at', 'geog', 'key_hash', 'sync_version']);

/** Excludes the rows whose current version is the one the device got in its own push acknowledgement (applied or merged conflict). */
const RECEIVED_BY_DEVICE = `AND NOT EXISTS (
  SELECT 1 FROM sync_receipts r
   WHERE r.entity_id = t.id AND r.device_id = $4
     AND COALESCE(r.outcome->'entry'->>'sync_version', r.outcome->'entry'->'merged_data'->>'sync_version')::bigint = t.sync_version)`;

/** Columns whose server value differs from what the device sent (or that it did not send): computed fields, normalised attributes, timestamps. */
function serverFields(row: Record<string, unknown>, sent: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (ACK_SKIP.has(k)) continue;
    if (k in sent && JSON.stringify(sent[k]) === JSON.stringify(v)) continue;
    out[k] = v;
  }
  return out;
}

function clean(row: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!row) return null;
  const { geog: _g, key_hash: _k, ...rest } = row;
  return rest;
}

/** Money fields accept both API (`{amount_minor, currency}`) and column (`*_minor` + currency) shapes. */
function normaliseMoney(entity: string, d: Record<string, unknown>): Record<string, unknown> {
  const out = { ...d };
  const m = (minor: unknown, currency: unknown) => (minor === null || minor === undefined ? undefined : { amount_minor: Number(minor), currency: String(currency ?? 'XAF') });
  if (entity === 'sales' && !out.unit_price) out.unit_price = m(out.unit_price_minor, out.currency);
  if (entity === 'expenses' && !out.amount) out.amount = m(out.amount_minor, out.currency);
  if (entity === 'health_events' && !out.cost && out.cost_minor !== undefined) out.cost = m(out.cost_minor, out.currency);
  if (entity === 'stock_movements' && !out.unit_cost && out.unit_cost_minor !== undefined) out.unit_cost = m(out.unit_cost_minor, out.currency);
  for (const k of ['unit_price_minor', 'amount_minor', 'cost_minor', 'unit_cost_minor']) delete out[k];
  if (['sales', 'expenses', 'health_events', 'stock_movements'].includes(entity)) delete out.currency;
  return out;
}

/** Offline-first synchronisation (05 §20): push with idempotency by (id, client_rev) and conflict merge, pull by global sync_version. */
@Injectable()
export class SyncService {
  private readonly logger = new Logger('Sync');

  constructor(
    private readonly ds: DataSource,
    private readonly access: AccessService,
    private readonly farms: FarmsService,
    private readonly livestock: LivestockService,
    private readonly journal: JournalService,
    private readonly health: HealthEventsService,
    private readonly tasks: TasksService,
    private readonly stock: StockSalesService,
    private readonly params: ParamsService,
  ) {}

  private async row(entity: string, id: string): Promise<Record<string, unknown> | null> {
    const rows = await this.ds.query(`SELECT * FROM ${TABLE[entity]} WHERE id = $1`, [id]);
    return clean(rows[0] ?? null);
  }

  async push(user: AuthUser, deviceId: string, changes: PushChange[]) {
    if (changes.length > 200) throw Errors.validation({ changes: '200 changements au maximum par lot' });
    // Lookups repeated for every change (farm access, overrides) are memoised for the duration of this push only.
    return RequestMemo.run(async () => {
      const applied: Array<{ id: string; sync_version: number; server_fields?: Record<string, unknown> }> = [];
      const conflicts: Array<{ id: string; server_data: unknown; merged_data: unknown }> = [];
      const rejected: Array<{ id: string; error: unknown }> = [];
      for (let i = 0; i < changes.length; i += SEGMENT) {
        for (const o of await this.segment(user, deviceId, changes.slice(i, i + SEGMENT))) {
          if (o.kind === 'applied') applied.push(o.entry);
          else if (o.kind === 'conflict') conflicts.push(o.entry);
          else rejected.push(o.entry);
        }
      }
      return { applied, conflicts, rejected, server_version: await this.serverVersion() };
    });
  }

  /** Applies a segment of changes in order, then reads the final rows back and records the receipts, each in one query per table. */
  private async segment(user: AuthUser, deviceId: string, changes: PushChange[]): Promise<Outcome[]> {
    const ctx: SegmentCtx = { receipts: await this.loadReceipts(changes), rows: await this.prefetchRows(changes), touched: new Set() };
    const pend: Pending[] = new Array<Pending>(changes.length);
    const seen = new Map<string, number>();
    const replayed = new Set<number>();
    const todo: number[] = [];
    for (const [i, ch] of changes.entries()) {
      const key = `${ch.id}:${ch.client_rev}`;
      // Idempotent replay: same (id, client_rev) returns the recorded outcome.
      const prior = ctx.receipts.get(key);
      if (prior) {
        pend[i] = { kind: 'done', outcome: prior };
        replayed.add(i);
        continue;
      }
      const earlier = seen.get(key);
      if (earlier !== undefined) {
        pend[i] = { kind: 'dup', of: earlier };
        replayed.add(i);
        continue;
      }
      seen.set(key, i);
      todo.push(i);
    }
    await this.runLanes(user, deviceId, changes, todo, pend, ctx);
    const outcomes = await this.finalize(changes, pend);
    for (const [i, p] of pend.entries()) if (p.kind === 'dup') outcomes[i] = outcomes[p.of];
    // Rejections are not recorded so that a corrected change can be replayed with the same client_rev.
    const fresh = changes.map((ch, i) => ({ ch, o: outcomes[i], i })).filter((x) => !replayed.has(x.i) && x.o.kind !== 'rejected');
    if (fresh.length) {
      await this.ds.query(
        `INSERT INTO sync_receipts (entity, entity_id, client_rev, device_id, user_id, outcome)
         SELECT e, i, r, $4, $5::uuid, o::jsonb FROM unnest($1::text[], $2::uuid[], $3::int[], $6::text[]) AS t(e, i, r, o)
         ON CONFLICT DO NOTHING`,
        [fresh.map((x) => x.ch.entity), fresh.map((x) => x.ch.id), fresh.map((x) => x.ch.client_rev), deviceId, user.id, fresh.map((x) => JSON.stringify(x.o))],
      );
    }
    return outcomes;
  }

  /**
   * Changes that share state run in order on one lane; independent lanes run concurrently (SYNC_PUSH_CONCURRENCY, default 3,
   * 1 = fully sequential). Shared state means: the subject of the change (recount, reminders and alerts are per subject)
   * and anything created in the same segment that other changes may depend on (farms, batches, dogs, animals):
   * those, changes whose subject is unknown, and unknown entities all go to the ordered "main" lane.
   */
  private async runLanes(user: AuthUser, deviceId: string, changes: PushChange[], todo: number[], pend: Pending[], ctx: SegmentCtx): Promise<void> {
    const concurrency = Math.max(1, Number(process.env.SYNC_PUSH_CONCURRENCY ?? 3));
    const hasFarm = todo.some((i) => changes[i].entity === 'farms');
    if (concurrency === 1 || hasFarm || todo.length < 2) {
      for (const i of todo) pend[i] = await this.one(user, deviceId, changes[i], ctx);
      return;
    }
    const owners = new Set(todo.filter((i) => OWNER_ENTITIES.includes(changes[i].entity)).map((i) => changes[i].id));
    const lanes = new Map<string, number[]>();
    for (const i of todo) {
      const key = this.laneKey(changes[i], owners);
      const lane = lanes.get(key);
      if (lane) lane.push(i);
      else lanes.set(key, [i]);
    }
    const queue = [...lanes.values()];
    const worker = async () => {
      for (let lane = queue.shift(); lane; lane = queue.shift()) {
        for (const i of lane) pend[i] = await this.one(user, deviceId, changes[i], ctx);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  }

  private laneKey(ch: PushChange, owners: Set<string>): string {
    if (!(PUSH_ENTITIES as readonly string[]).includes(ch.entity) || OWNER_ENTITIES.includes(ch.entity)) return 'main';
    const subject = ch.data?.subject_id;
    if (typeof subject === 'string' && owners.has(subject)) return 'main';
    // Writing these entities recounts / recomputes reminders and alerts of their subject: the subject must be known.
    if (SUBJECT_ENTITIES.includes(ch.entity)) return typeof subject === 'string' && ch.op === 'upsert' ? `subject:${subject}` : 'main';
    return `id:${ch.id}`;
  }

  private async loadReceipts(changes: PushChange[]): Promise<Map<string, Outcome>> {
    const rows: Array<{ entity_id: string; client_rev: number; outcome: Outcome }> = await this.ds.query(
      `SELECT entity_id, client_rev, outcome FROM sync_receipts WHERE entity_id = ANY($1::uuid[])`,
      [changes.map((c) => c.id)],
    );
    return new Map(rows.map((r) => [`${r.entity_id}:${r.client_rev}`, r.outcome]));
  }

  private async prefetchRows(changes: PushChange[]): Promise<Map<string, Record<string, unknown> | null>> {
    const out = new Map<string, Record<string, unknown> | null>();
    for (const entity of PREFETCH) {
      const ids = changes.filter((c) => c.entity === entity).map((c) => c.id);
      if (!ids.length) continue;
      for (const id of ids) out.set(`${entity}:${id}`, null);
      const rows: Array<Record<string, unknown>> = await this.ds.query(`SELECT * FROM ${TABLE[entity]} WHERE id = ANY($1::uuid[])`, [ids]);
      for (const r of rows) out.set(`${entity}:${r.id as string}`, clean(r));
    }
    return out;
  }

  /** Row as it was at the start of the segment, unless a change of the segment already touched it. */
  private async rowOf(ctx: SegmentCtx, entity: string, id: string): Promise<Record<string, unknown> | null> {
    const k = `${entity}:${id}`;
    if (ctx.rows.has(k) && !ctx.touched.has(k)) return ctx.rows.get(k) ?? null;
    return this.row(entity, id);
  }

  private async one(user: AuthUser, deviceId: string, ch: PushChange, ctx: SegmentCtx): Promise<Pending> {
    try {
      if (!(PUSH_ENTITIES as readonly string[]).includes(ch.entity)) {
        throw Errors.validation({ entity: `entité non modifiable par synchronisation : ${ch.entity}` });
      }
      return ch.op === 'delete' ? await this.remove(user, ch, ctx) : await this.upsert(user, deviceId, ch, ctx);
    } catch (e) {
      const err = e instanceof AppError ? (e.getResponse() as { error: unknown }).error : { code: 'SERVER_ERROR', message: 'Erreur interne' };
      if (!(e instanceof AppError)) this.logger.error(`push ${ch.entity}/${ch.id}: ${(e as Error).stack}`);
      return { kind: 'done', outcome: { kind: 'rejected', entry: { id: ch.id, error: err } } };
    } finally {
      ctx.touched.add(`${ch.entity}:${ch.id}`);
      // A farm change can alter access and settings: forget what was memoised for it.
      if (ch.entity === 'farms') RequestMemo.clear();
    }
  }

  /** Reads back the rows written by the segment (one query per table) to fill sync_version, server fields and merged data. */
  private async finalize(changes: PushChange[], pend: Pending[]): Promise<Outcome[]> {
    const want = new Map<string, Set<string>>();
    for (const p of pend) {
      if (p.kind === 'applied' || p.kind === 'conflict') {
        if (!want.has(p.entity)) want.set(p.entity, new Set());
        want.get(p.entity)!.add(p.rowId);
      }
    }
    const rows = new Map<string, Record<string, unknown>>();
    for (const [entity, ids] of want) {
      const found: Array<Record<string, unknown>> = await this.ds.query(`SELECT * FROM ${TABLE[entity]} WHERE id = ANY($1::uuid[])`, [[...ids]]);
      for (const r of found) rows.set(`${entity}:${r.id as string}`, clean(r)!);
    }
    let current: number | undefined;
    const now = async () => (current ??= await this.serverVersion());
    const out: Outcome[] = [];
    for (const [i, p] of pend.entries()) {
      if (p.kind === 'done') out.push(p.outcome);
      else if (p.kind === 'dup') out.push({ kind: 'rejected', entry: { id: changes[i].id, error: { code: 'SERVER_ERROR', message: 'unresolved duplicate' } } });
      else if (p.kind === 'applied_now') out.push({ kind: 'applied', entry: { id: p.id, sync_version: await now() } });
      else if (p.kind === 'conflict') out.push({ kind: 'conflict', entry: { id: p.id, server_data: p.serverData, merged_data: rows.get(`${p.entity}:${p.rowId}`) ?? null } });
      else {
        const row = rows.get(`${p.entity}:${p.rowId}`);
        const fields = row && p.sent ? serverFields(row, p.sent) : undefined;
        out.push({
          kind: 'applied',
          entry: { id: p.rowId, sync_version: row ? Number(row.sync_version) : await now(), ...(fields && Object.keys(fields).length ? { server_fields: fields } : {}) },
        });
      }
    }
    return out;
  }

  private async remove(user: AuthUser, ch: PushChange, ctx: SegmentCtx): Promise<Pending> {
    const existing = await this.rowOf(ctx, ch.entity, ch.id);
    if (!existing) return { kind: 'applied_now', id: ch.id };
    const farmId = (ch.entity === 'farms' ? existing.id : existing.farm_id) as string;
    const farm = await this.access.farm(user, farmId);
    if (ch.entity === 'farms' && farm.owner_id !== user.id) throw Errors.forbidden('Seul le propriétaire peut supprimer');
    await this.ds.query(`UPDATE ${TABLE[ch.entity]} SET deleted_at = now(), updated_by = $2, client_rev = GREATEST(client_rev, $3) WHERE id = $1`, [ch.id, user.id, ch.client_rev]);
    if (ch.entity === 'batches' || ch.entity === 'dogs') {
      // Close reminders of removed subjects.
      await this.ds.query(`UPDATE reminders SET status = 'clos', cancel_reason = 'sujet supprimé' WHERE subject_id = $1 AND status IN ('a_venir','envoye')`, [ch.id]);
    }
    if (ch.entity === 'daily_logs' && existing.subject_type === 'batch') await this.livestock.recount(existing.subject_id as string);
    return { kind: 'applied', rowId: ch.id, entity: ch.entity, sent: undefined };
  }

  private async apply(user: AuthUser, entity: string, data: Record<string, unknown>, opts: { deviceId: string; clientRev: number }): Promise<string> {
    const farmId = data.farm_id as string;
    switch (entity) {
      case 'farms':
        return (await this.farms.upsert(user, data as unknown as FarmInput, opts)).id;
      case 'batches':
        return (await this.livestock.upsertBatch(user, farmId, data as BatchInput, opts)).id;
      case 'dogs':
        return (await this.livestock.upsertDog(user, farmId, data as DogInput, opts)).id;
      case 'animals':
        return (await this.livestock.upsertAnimal(user, farmId, data as AnimalInput, opts)).id;
      case 'health_events':
        return (await this.health.upsert(user, data as unknown as HealthEventInput, opts)).id;
      case 'tasks':
        return (await this.tasks.upsert(user, farmId, data as unknown as TaskInput, opts)).id;
      case 'stock_movements':
        return (await this.stock.upsertMovement(user, farmId, data as unknown as MovementInput, opts)).id;
      case 'sales':
        return (await this.stock.upsertSale(user, farmId, data as unknown as SaleInput, opts)).id;
      case 'expenses':
        return (await this.stock.upsertExpense(user, farmId, data as unknown as ExpenseInput, opts)).id;
      case 'daily_logs':
        return (await this.journal.save(user, farmId ?? null, data as unknown as DailyLogInput, { ...opts, mode: 'upsert' })).id;
      default:
        throw Errors.validation({ entity: 'entité inconnue' });
    }
  }

  private async upsert(user: AuthUser, deviceId: string, ch: PushChange, ctx: SegmentCtx): Promise<Pending> {
    const raw = { ...(ch.data ?? {}) };
    for (const k of [...SERVER_FIELDS, ...(DERIVED[ch.entity] ?? [])]) delete raw[k];
    const opts = { deviceId, clientRev: ch.client_rev };
    const existing = await this.rowOf(ctx, ch.entity, ch.id);
    let data = normaliseMoney(ch.entity, { ...raw, id: ch.id });
    if (existing && ch.entity !== 'daily_logs') {
      // Partial changes: fields absent from the change keep the server value (field-level merge).
      const base: Record<string, unknown> = { ...existing };
      for (const k of [...SERVER_FIELDS, ...(DERIVED[ch.entity] ?? [])]) delete base[k];
      data = { ...normaliseMoney(ch.entity, base), ...data };
    }
    if (existing && ch.entity !== 'farms' && !data.farm_id) data.farm_id = existing.farm_id;

    if (ch.entity === 'daily_logs') {
      // Same subject and date under another id (two devices): merge into the server log.
      const other =
        data.subject_type && data.subject_id && data.log_date
          ? await this.journal.findBySubjectDate(String(data.subject_type), String(data.subject_id), String(data.log_date))
          : null;
      const server = other && other.id !== ch.id ? (other as unknown as Record<string, unknown>) : existing && this.isConflict(existing, ch, deviceId) ? existing : null;
      if (server) {
        const serverData = await this.rowOf(ctx, 'daily_logs', server.id as string);
        ctx.touched.add(`daily_logs:${server.id as string}`);
        const merged = mergeDailyLogs(serverData as never, data as never);
        const input = { ...merged, id: server.id, subject_type: serverData!.subject_type, subject_id: serverData!.subject_id, log_date: serverData!.log_date, farm_id: serverData!.farm_id };
        await this.journal.save(user, null, input as unknown as DailyLogInput, { ...opts, mode: 'upsert' });
        await this.ds.query(`INSERT INTO audit_log (entity, entity_id, action, actor_id, diff) VALUES ('daily_logs', $1, 'conflict_merge', $2, $3)`, [
          server.id, user.id, JSON.stringify({ incoming_id: ch.id, server: serverData, incoming: data }),
        ]);
        return { kind: 'conflict', id: ch.id, rowId: server.id as string, entity: 'daily_logs', serverData };
      }
    } else if (existing && this.isConflict(existing, ch, deviceId)) {
      // Field-level last-write-wins: the incoming fields (latest write) win, the others keep the server value.
      const id = await this.apply(user, ch.entity, data, opts);
      await this.ds.query(`INSERT INTO audit_log (entity, entity_id, action, actor_id, diff) VALUES ($1, $2, 'conflict_merge', $3, $4)`, [
        ch.entity, id, user.id, JSON.stringify({ server: existing, incoming: data }),
      ]);
      return { kind: 'conflict', id: ch.id, rowId: id, entity: ch.entity, serverData: existing };
    }
    const id = await this.apply(user, ch.entity, data, opts);
    return { kind: 'applied', rowId: id, entity: ch.entity, sent: ch.data ?? {} };
  }

  /** Concurrent edit: another device already wrote this revision (or a later one). */
  private isConflict(existing: Record<string, unknown>, ch: PushChange, deviceId: string): boolean {
    return Number(existing.client_rev ?? 0) >= ch.client_rev && !!existing.last_device_id && existing.last_device_id !== deviceId;
  }

  async serverVersion(): Promise<number> {
    const r: Array<{ v: string }> = await this.ds.query(`SELECT CASE WHEN is_called THEN last_value ELSE 0 END AS v FROM sync_version_seq`);
    return Number(r[0].v);
  }

  /**
   * Changes since `since`. With `deviceId` (and since > 0) a row is not sent back to the device that pushed it when the
   * device already received that exact version in its push acknowledgement (receipt sync_version = row sync_version):
   * a later change of the row (another device, server recount) has a newer version and is delivered. A full pull
   * (since = 0, e.g. after a reinstall) always returns everything.
   */
  async pull(user: AuthUser, since: number, entities: string[], limit: number, deviceId?: string) {
    const unknown = entities.filter((e) => !(PULL_ENTITIES as readonly string[]).includes(e) && e !== 'ref');
    if (unknown.length) throw Errors.validation({ entities: `entités inconnues : ${unknown.join(', ')}` });
    const farmIds = await this.access.farmIds(user);
    type Change = { entity: string; op: 'upsert' | 'delete'; id: string; sync_version: number; data: Record<string, unknown> };
    const all: Change[] = [];
    let more = false;
    for (const e of entities.filter((x) => TABLE[x])) {
      if (!farmIds.length) break;
      const col = e === 'farms' ? 'id' : 'farm_id';
      const skipOwn = !!deviceId && since > 0 && (PUSH_ENTITIES as readonly string[]).includes(e);
      const rows: Array<Record<string, unknown>> = await this.ds.query(
        `SELECT t.* FROM ${TABLE[e]} t WHERE t.${col} = ANY($1) AND t.sync_version > $2
           ${skipOwn ? RECEIVED_BY_DEVICE : ''}
         ORDER BY t.sync_version LIMIT $3`,
        skipOwn ? [farmIds, since, limit + 1, deviceId] : [farmIds, since, limit + 1],
      );
      if (rows.length > limit) more = true;
      for (const r of rows) {
        all.push({ entity: e, op: r.deleted_at ? 'delete' : 'upsert', id: r.id as string, sync_version: Number(r.sync_version), data: clean(r)! });
      }
    }
    let manifest: Awaited<ReturnType<ParamsService['manifest']>> | undefined;
    if (entities.includes('params') || entities.includes('ref')) {
      const farms = farmIds.length ? await Promise.all(farmIds.map((id) => this.access.farm(user, id))) : [];
      const entries = new Map<string, Awaited<ReturnType<ParamsService['manifest']>>[number]>();
      for (const f of farms.length ? farms : [undefined]) for (const m of await this.params.manifest(f)) entries.set(`${m.pack}@${m.version}`, m);
      manifest = [...entries.values()];
      const published = await this.params.publishedPacks();
      for (const m of manifest) {
        if (m.sync_version <= since) continue;
        const p = published.find((x) => x.doc.pack === m.pack && x.doc.version === m.version)!;
        all.push({ entity: 'params', op: 'upsert', id: `${m.pack}@${m.version}`, sync_version: m.sync_version, data: { ...m, content: p.doc } });
      }
    }
    all.sort((a, b) => a.sync_version - b.sync_version);
    const page = all.slice(0, limit);
    if (all.length > limit) more = true;
    const serverVersion = more && page.length ? page[page.length - 1].sync_version : await this.serverVersion();
    return { changes: page, server_version: serverVersion, has_more: more, ...(manifest ? { params_manifest: manifest } : {}) };
  }
}
