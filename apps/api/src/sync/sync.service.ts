import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource, QueryFailedError } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { AccessService } from '../common/access.service';
import { AuthUser } from '../common/auth';
import { AppError, Errors } from '../common/errors';
import { RequestMemo } from '../common/request-memo';
import { FarmInput, FarmsService } from '../farms/farms.service';
import { HealthEventInput, HealthEventsService } from '../health/health-events.service';
import { TaskInput, TasksService } from '../health/tasks.service';
import { DailyLogInput, JournalService, mergeDailyLogs } from '../journal/journal.service';
import { AnimalInput, BatchInput, DogInput, LivestockService } from '../livestock/livestock.service';
import { ParcoursFarmService } from '../livestock/parcours/parcours-farm.service';
import { ParamsService } from '../params/params.service';
import { isInfrastructureError, isTimeoutError } from '../common/infra-errors';
import { config } from '../config';
import { dbOf, TxContext } from '../common/tx-context';
import { Semaphore } from '../common/semaphore';
import { MetricsService } from '../metrics/metrics.service';
import { ExpenseInput, MovementInput, SaleInput, StockSalesService } from '../stock-sales/stock-sales.service';
import { ReadOnlyPolicy } from '../billing/read-only';
import { RemindersService } from '../health/reminders.service';
import { SubjectsService } from '../health/subjects.service';
import { GateVerdict, SyncHeldEntry, SyncWriteGate } from './sync-write-gate';

export const PUSH_ENTITIES = [
  'farms', 'batches', 'dogs', 'animals', 'daily_logs', 'health_events', 'tasks', 'stock_movements', 'sales', 'expenses',
  // Breeding paths (contract parcours x-sync, Q-PARC-11): written by livestock/parcours (union of entries, journal judged at reception).
  'parcours_enrollments', 'parcours_adjustments', 'parcours_task_logs', 'farm_baselines',
] as const;
/** Entities of the breeding paths: their own merge rules (never the generic field merge nor the conflict copy). */
const PARCOURS_ENTITIES: readonly string[] = ['parcours_enrollments', 'parcours_adjustments', 'parcours_task_logs', 'farm_baselines'];
/** Append-only (SEC-PARC-29, B4): an entry is never deleted by a device. */
const NO_DELETE: readonly string[] = ['parcours_adjustments', 'parcours_task_logs'];
export const PULL_ENTITIES = [...PUSH_ENTITIES, 'reminders', 'alerts', 'params'] as const;
/** Farm action needed to write an entity (01 §3.2): acts of health for the vétérinaire, stocks and sales are not his. */
const writeActionOf = (entity: string): 'write' | 'write_health' | 'write_finance' =>
  entity === 'health_events' ? 'write_health' : ['stock_movements', 'sales', 'expenses'].includes(entity) ? 'write_finance' : 'write';
// The vétérinaire reads neither the farm's baseline (margins) nor its journal of adjustments, as by REST (review of BE-PARC-01, point 2).
const readActionOf = (entity: string): 'read' | 'read_finance' =>
  ['stock_movements', 'sales', 'expenses', 'farm_baselines', 'parcours_adjustments'].includes(entity) ? 'read_finance' : 'read';
const TABLE: Record<string, string> = {
  farms: 'farms', batches: 'batches', dogs: 'dogs', animals: 'animals', daily_logs: 'daily_logs', health_events: 'health_events', tasks: 'tasks',
  stock_movements: 'stock_movements', sales: 'products_sales', expenses: 'expenses', reminders: 'reminders', alerts: 'alert_events',
  parcours_enrollments: 'parcours_enrollments', parcours_adjustments: 'parcours_adjustments', parcours_task_logs: 'parcours_task_logs', farm_baselines: 'farm_baselines',
};
/** Derived aggregates are never accepted in push (RG-SYN-01). */
const DERIVED: Record<string, string[]> = {
  batches: ['current_count', 'mortality_total', 'mortality_pct', 'age_days'],
  dogs: ['rabies_status', 'rabies_valid_until', 'age_days'],
  sales: ['amount', 'amount_minor'],
  daily_logs: ['computed', 'alert_event_id'],
  // x-sync `derived` of the contract parcours: computed by the server, ignored on write.
  parcours_enrollments: ['effective_start_date', 'upgrade_offer', 'first_realisation_at', 'stamp', 'switched_at', 'switched_from_version_id', 'switched_from_org_version_id'],
  parcours_adjustments: ['outcome', 'reason', 'received_at', 'actor_id', 'version_hash'],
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
  | { kind: 'rejected'; entry: { id: string; error: unknown } }
  /** Aimed at a farm in read-only (BE-03): not applied, not rejected, no receipt; the device keeps it and resends it after payment. */
  | { kind: 'held'; entry: SyncHeldEntry };

const PASS: GateVerdict = { kind: 'pass' };

/**
 * What sync_receipts keeps for an idempotent replay: no row data, only identifiers, the version acknowledged and the
 * NAMES of the server fields. The values are re-read from the row at replay time (and access is checked again).
 */
interface Stored {
  kind: 'applied' | 'conflict';
  entry: { id: string; sync_version: number; server_field_names?: string[]; row_id?: string };
}

/** Result of one change before the final rows are read back (one query per entity for a whole segment). */
type Pending =
  | { kind: 'done'; outcome: Outcome }
  | { kind: 'applied'; rowId: string; entity: string; sent: Record<string, unknown> | undefined; before?: Record<string, unknown> | null }
  | { kind: 'applied_now'; id: string }
  | { kind: 'conflict'; id: string; rowId: string; entity: string; serverData: unknown }
  | { kind: 'replay'; entity: string; stored: Stored };

/** Rows a change has read before writing (undefined = not read). */
interface Known {
  existing: Record<string, unknown> | null;
  bySubjectDate?: { id: string } | null;
}

interface Lease {
  userId: string;
  deviceId: string;
  owner: string;
  /** Local deadline (ms epoch) of the lease as last extended: no write is started after it, whatever the database says. */
  until: number;
  /** The lease is extended again (one query) once this local time is reached: half of the lease after the last extension. */
  renewAt: number;
}

/** Push lease (sync_push_locks): config().syncLeaseMs (default 120 s): long enough for 200 changes on a slow day, short enough to free a crashed push quickly. */
const leaseMs = () => config().syncLeaseMs;
/** Same change answered by 503 this many times for a statement or lock timeout: it is rejected (SYNC-STUCK) so that it cannot block the queue. */
const STUCK_AFTER = 3;

/** Receipts are written (and rows read back) every SEGMENT changes: bounds the work replayed after a crash. */
const SEGMENT = 50;
/** Bound of `revoked_farm_ids` per pull (rf_sync_revoked_farm_ids returns one more row to detect the truncation). */
export const REVOKED_MAX = 1000;
const RETRY_AFTER_S = 5;
/** Server-owned bookkeeping the device does not need in the push acknowledgement. */
const ACK_SKIP = new Set(['id', 'created_by', 'updated_by', 'last_device_id', 'client_rev', 'deleted_at', 'geog', 'key_hash', 'sync_version']);

/** Excludes the rows whose current version is the one this user's device got in its own push acknowledgement. */
const RECEIVED_BY_DEVICE = `AND NOT EXISTS (
  SELECT 1 FROM sync_receipts r
   WHERE r.entity_id = t.id AND r.device_id = $4 AND r.user_id = $5
     AND (r.outcome->'entry'->>'sync_version')::bigint = t.sync_version)`;

function errorBody(e: unknown): unknown {
  return e instanceof AppError ? (e.getResponse() as { error: unknown }).error : { code: 'SERVER_ERROR', message: 'Erreur interne' };
}

/**
 * Columns whose server value differs from what the device sent (or that it did not send): computed fields, normalised attributes, timestamps.
 * A missing key means "unchanged" for the device (the Dart client merges the keys it receives into its local row). So a null column is
 * left out only when it really is unchanged: the device did not send it AND the row did not hold a value for it before this write
 * (`before`: the row as read before the write, null for a new row). A column brought back to null is always sent.
 */
export function serverFields(row: Record<string, unknown>, sent: Record<string, unknown>, before: Record<string, unknown> | null = null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (ACK_SKIP.has(k)) continue;
    if (k in sent && JSON.stringify(sent[k]) === JSON.stringify(v)) continue;
    if (v === null && !(k in sent) && (before === null || before[k] === null || before[k] === undefined)) continue;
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
const MONEY_ENTITIES = ['sales', 'expenses', 'health_events', 'stock_movements'];
const MINOR_FIELDS = ['unit_price_minor', 'amount_minor', 'cost_minor', 'unit_cost_minor'];

/** True when the change carries a flat `*_minor` amount without its currency: the currency then comes from the farm, never from a default. */
function needsFarmCurrency(entity: string, d: Record<string, unknown>): boolean {
  return MONEY_ENTITIES.includes(entity) && !d.currency && MINOR_FIELDS.some((k) => d[k] !== null && d[k] !== undefined);
}

/** `fallbackCurrency` = currency of the farm of the change; with no currency at all the change is rejected (no invented currency). */
function normaliseMoney(entity: string, d: Record<string, unknown>, fallbackCurrency?: string): Record<string, unknown> {
  const out = { ...d };
  const m = (minor: unknown, currency: unknown) => {
    if (minor === null || minor === undefined) return undefined;
    const cur = currency ?? fallbackCurrency;
    if (!cur) throw Errors.validation({ currency: 'devise introuvable pour ce montant' });
    return { amount_minor: Number(minor), currency: String(cur) };
  };
  // Only set a money object when there is an amount: an explicit `undefined` would erase the stored amount in a partial change.
  const set = (key: string, field: string) => {
    const v = m(out[field], out.currency);
    if (v !== undefined) out[key] = v;
  };
  if (entity === 'sales' && !out.unit_price) set('unit_price', 'unit_price_minor');
  if (entity === 'expenses' && !out.amount) set('amount', 'amount_minor');
  if (entity === 'health_events' && !out.cost && out.cost_minor !== undefined) set('cost', 'cost_minor');
  if (entity === 'stock_movements' && !out.unit_cost && out.unit_cost_minor !== undefined) set('unit_cost', 'unit_cost_minor');
  for (const k of ['unit_price_minor', 'amount_minor', 'cost_minor', 'unit_cost_minor']) delete out[k];
  if (['sales', 'expenses', 'health_events', 'stock_movements'].includes(entity)) delete out.currency;
  return out;
}

/** Offline-first synchronisation (05 §20): push with idempotency by (id, client_rev) and conflict merge, pull by global sync_version. */
@Injectable()
export class SyncService {
  private readonly logger = new Logger('Sync');
  /** Consecutive database timeouts per change (process memory: a restart only gives the change three more tries). */
  private readonly stuck = new Map<string, { n: number }>();
  /** Push transactions at the same time (pool minus 2): a transaction holds a connection from BEGIN to COMMIT, so the pool is never all taken by pushes. */
  private readonly slots = new Semaphore(config().syncTxSlots);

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
    private readonly metrics: MetricsService,
    private readonly audit: AuditService,
    private readonly readOnly: ReadOnlyPolicy,
    private readonly reminders: RemindersService,
    private readonly subjects: SubjectsService,
    private readonly parcours: ParcoursFarmService,
  ) {}

  /**
   * Read-only gate of this push (BE-03), only when TRIAL_ENFORCEMENT is on (off: nothing read, the push is unchanged). [now] = server time of the
   * reception, the only clock of the replay window (the device's is never trusted).
   */
  private gate(user: AuthUser, now: Date): SyncWriteGate | null {
    if (!this.readOnly.enforced) return null;
    return new SyncWriteGate(
      {
        policy: this.readOnly,
        access: this.access,
        subjects: this.subjects,
        reminders: this.reminders,
        params: this.params,
        row: (entity, id) => this.row(entity, id),
        rows: (entity, ids) => this.db.query(`SELECT * FROM ${TABLE[entity]} WHERE id = ANY($1::uuid[])`, [ids]),
        query: (sql, params) => this.db.query(sql, params),
      },
      user,
      now,
    );
  }

  private get db() {
    return dbOf(this.ds);
  }

  private async row(entity: string, id: string): Promise<Record<string, unknown> | null> {
    const rows = await this.db.query(`SELECT * FROM ${TABLE[entity]} WHERE id = $1`, [id]);
    return clean(rows[0] ?? null);
  }

  async push(user: AuthUser, deviceId: string, changes: PushChange[]) {
    if (changes.length > 200) throw Errors.validation({ changes: '200 changements au maximum par lot' });
    try {
      return await this.pushLeased(user, deviceId, changes);
    } catch (e) {
      // An infrastructure failure is never a verdict on a change: 503 + Retry-After, the device resends what was not acknowledged.
      if (isInfrastructureError(e)) {
        this.logger.error(`push ${user.id}/${deviceId} interrupted: ${(e as Error).message}`);
        throw new ServiceUnavailableException('Service momentanément indisponible');
      }
      throw e;
    }
  }

  private busy(message: string): AppError {
    return Errors.conflict(message, { rule: 'SYNC-BUSY', retry_after_s: RETRY_AFTER_S });
  }

  private async pushLeased(user: AuthUser, deviceId: string, changes: PushChange[]) {
    // One push at a time per (user, device), by lease in a table: no connection is held while the push runs, and a second
    // push (retry sent while the first attempt is still running, 2G) is answered at once with 409 SYNC-BUSY.
    const received = new Date();
    const lease: Lease = { userId: user.id, deviceId, owner: randomUUID(), until: 0, renewAt: 0 };
    if (!(await this.acquireLease(lease))) throw this.busy('Une synchronisation de cet appareil est déjà en cours');
    try {
      // Lookups repeated for every change (farm access, overrides) are memoised for the duration of this push only.
      return await RequestMemo.run(async () => {
        const applied: Array<{ id: string; sync_version: number; server_fields?: Record<string, unknown> }> = [];
        const conflicts: Array<{ id: string; server_data: unknown; merged_data: unknown }> = [];
        const rejected: Array<{ id: string; error: unknown }> = [];
        const held: SyncHeldEntry[] = [];
        // One gate for the whole push: one decision per distinct farm (organisation, account) and action.
        const gate = this.gate(user, received);
        for (let i = 0; i < changes.length; i += SEGMENT) {
          for (const o of await this.segment(user, deviceId, changes.slice(i, i + SEGMENT), lease, i === 0, gate)) {
            if (o.kind === 'applied') applied.push(o.entry);
            else if (o.kind === 'conflict') conflicts.push(o.entry);
            else if (o.kind === 'held') held.push(o.entry);
            else rejected.push(o.entry);
          }
        }
        if (held.length) this.logger.log(`push ${user.id}/${deviceId} : ${held.length} changement(s) retenu(s) en lecture seule`);
        return { applied, conflicts, rejected, held, server_version: await this.serverVersion() };
      });
    } finally {
      await this.releaseLease(lease);
    }
  }

  /** Takes the lease when nobody holds it or when the previous holder's lease has expired (crashed process). */
  private async acquireLease(l: Lease): Promise<boolean> {
    const t0 = Date.now();
    const rows: unknown[] = await this.ds.query(
      `INSERT INTO sync_push_locks (user_id, device_id, owner, expires_at) VALUES ($1, $2, $3, now() + make_interval(secs => $4))
       ON CONFLICT (user_id, device_id) DO UPDATE SET owner = EXCLUDED.owner, expires_at = EXCLUDED.expires_at
        WHERE sync_push_locks.expires_at < now()
       RETURNING owner`,
      [l.userId, l.deviceId, l.owner, leaseMs() / 1000],
    );
    if (rows.length > 0) this.stamp(l, t0);
    return rows.length > 0;
  }

  /**
   * Extends the lease and checks that we still own it: once per segment of 50 changes (and again when half of the lease is gone), not before every
   * change. A lease lost in between is still caught before the COMMIT of any later change: its receipt is written under FOR SHARE of the lock row
   * owned by us (writeReceipt), in the change's own transaction, so a change cannot commit once another push owns the device, and the share lock
   * keeps the take-over out until that COMMIT. Local deadline: assertLease.
   */
  private async holdLease(l: Lease): Promise<void> {
    const t0 = Date.now();
    const rows: unknown[] = await this.ds.query(
      // A CTE: through TypeORM an UPDATE ... RETURNING resolves to [rows, rowCount] (never empty), a SELECT resolves to the rows.
      `WITH u AS (UPDATE sync_push_locks SET expires_at = now() + make_interval(secs => $4) WHERE user_id = $1 AND device_id = $2 AND owner = $3 RETURNING owner)
       SELECT owner FROM u`,
      [l.userId, l.deviceId, l.owner, leaseMs() / 1000],
    );
    if (!rows.length) throw this.busy('La synchronisation de cet appareil a été reprise par un autre envoi');
    this.stamp(l, t0);
  }

  private stamp(l: Lease, t0: number): void {
    l.until = t0 + leaseMs() - 500;
    l.renewAt = t0 + leaseMs() / 2;
  }

  /** No write is started once the lease may have expired (a stall since the last check): another push may own the device by now. */
  private assertLease(l: Lease): void {
    if (Date.now() > l.until) throw this.busy('La synchronisation de cet appareil a pris trop de temps et a été interrompue');
  }

  /** Releases the lease; one short retry, then a log (the lease expires by itself). */
  private async releaseLease(l: Lease): Promise<void> {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await this.ds.query(`DELETE FROM sync_push_locks WHERE user_id = $1 AND device_id = $2 AND owner = $3`, [l.userId, l.deviceId, l.owner]);
        return;
      } catch (e) {
        if (attempt === 2) this.logger.error(`release lease ${l.userId}/${l.deviceId} failed, it will expire in ${leaseMs() / 1000}s: ${(e as Error).message}`);
        else await new Promise((r) => setTimeout(r, 200));
      }
    }
  }

  /**
   * Applies a segment of changes in order. The receipts of the segment are read with one query; each change is acknowledged by its
   * own receipt right after it is applied (window "applied without receipt" = one change). An infrastructure error stops the push.
   */
  private async segment(user: AuthUser, deviceId: string, changes: PushChange[], lease: Lease, firstSegment: boolean, gate: SyncWriteGate | null): Promise<Outcome[]> {
    // The first segment follows acquireLease, which has just extended the lease.
    let hold = !firstSegment;
    const receipts = await this.loadReceipts(user, deviceId, changes);
    // Read-only gate: the rows of the segment's new changes in one query per entity (not one per change).
    await gate?.prefetch(changes.filter((c) => (PUSH_ENTITIES as readonly string[]).includes(c.entity) && !receipts.has(`${c.id}:${c.client_rev}`)));
    const outcomes: Outcome[] = [];
    const seen = new Map<string, number>();
    for (const [i, ch] of changes.entries()) {
      const key = `${ch.id}:${ch.client_rev}`;
      // Idempotent replay: same (id, client_rev) by the same user and device returns the recorded outcome.
      const prior = receipts.get(key);
      if (prior) {
        outcomes.push((await this.finalize(user, [ch], [{ kind: 'replay', entity: prior.entity, stored: prior.stored }])).outcomes[0]);
        this.metrics.syncPushChanges.inc({ result: 'replayed' });
        continue;
      }
      const earlier = seen.get(key);
      if (earlier !== undefined) {
        outcomes.push(outcomes[earlier]);
        continue;
      }
      seen.set(key, i);
      if (hold || Date.now() >= lease.renewAt) {
        await this.holdLease(lease);
        hold = false;
      }
      const outcome = await this.one(user, deviceId, ch, lease, gate);
      outcomes.push(outcome);
      // Counted at each change, as soon as it is settled (its own transaction): a later failure (SYNC-BUSY, 503) never
      // hides what is already committed. A duplicate of the same batch (`earlier`) is not counted twice; a replay is "replayed".
      this.metrics.syncPushChanges.inc({ result: outcome.kind });
    }
    return outcomes;
  }

  /** The receipt is only written while we still own the lease: a push that lost it must not acknowledge anything. */
  private async writeReceipt(user: AuthUser, deviceId: string, ch: PushChange, stored: Stored, lease: Lease): Promise<void> {
    const res: Array<{ held: number }> = await this.db.query(
      `WITH held AS (SELECT 1 FROM sync_push_locks WHERE user_id = $5::uuid AND device_id = $4 AND owner = $7::uuid FOR SHARE),
            ins AS (
              INSERT INTO sync_receipts (entity, entity_id, client_rev, device_id, user_id, outcome)
              SELECT e, i, r, $4, $5::uuid, o::jsonb FROM unnest($1::text[], $2::uuid[], $3::int[], $6::text[]) AS t(e, i, r, o)
               WHERE EXISTS (SELECT 1 FROM held)
              ON CONFLICT DO NOTHING RETURNING 1)
       SELECT (SELECT count(*) FROM held)::int AS held`,
      [[ch.entity], [ch.id], [ch.client_rev], deviceId, user.id, [JSON.stringify(stored)], lease.owner],
    );
    if (!res[0]?.held) throw this.busy('La synchronisation de cet appareil a été reprise par un autre envoi');
  }

  /** Receipts of this user and device only (the key includes both): another user's acknowledgement is never replayed (it would disclose that user's row). */
  private async loadReceipts(user: AuthUser, deviceId: string, changes: PushChange[]): Promise<Map<string, { entity: string; stored: Stored }>> {
    const rows: Array<{ entity: string; entity_id: string; client_rev: number; outcome: Stored }> = await this.ds.query(
      `SELECT entity, entity_id, client_rev, outcome FROM sync_receipts WHERE entity_id = ANY($1::uuid[]) AND user_id = $2 AND device_id = $3`,
      [changes.map((c) => c.id), user.id, deviceId],
    );
    return new Map(rows.map((r) => [`${r.entity_id}:${r.client_rev}`, { entity: r.entity, stored: r.outcome }]));
  }

  private isBusy(e: unknown): boolean {
    return e instanceof AppError && (e.getResponse() as { error?: { details?: { rule?: string } } }).error?.details?.rule === 'SYNC-BUSY';
  }

  private stuckKey(user: AuthUser, deviceId: string, ch: PushChange): string {
    return `${user.id}:${deviceId}:${ch.id}:${ch.client_rev}`;
  }

  /**
   * Builds the outcome of a change and records its receipt. Rejections are not recorded so that a corrected change can be
   * replayed with the same client_rev.
   */
  private async settle(user: AuthUser, deviceId: string, ch: PushChange, pending: Pending, lease: Lease): Promise<Outcome> {
    const { outcomes, stored } = await this.finalize(user, [ch], [pending]);
    if (stored[0]) await this.writeReceipt(user, deviceId, ch, stored[0], lease);
    return outcomes[0];
  }

  /**
   * One change = one transaction, receipt included (Q-SYNC-01): the write, the conflict audit, the recount and the
   * receipt commit or roll back together. An infrastructure failure at any point leaves nothing behind, so the device's
   * resend is applied once (a journal merge cannot be counted twice).
   */
  private async one(user: AuthUser, deviceId: string, ch: PushChange, lease: Lease, gate: SyncWriteGate | null = null): Promise<Outcome> {
    const state = { existed: true };
    const stuckKey = this.stuckKey(user, deviceId, ch);
    if ((this.stuck.get(stuckKey)?.n ?? 0) >= STUCK_AFTER) {
      // The same change timed out in the database (statement / lock timeout) in 3 pushes: reject it, the queue must go on.
      this.stuck.delete(stuckKey);
      this.logger.error(`push ${ch.entity}/${ch.id}: rejected SYNC-STUCK after ${STUCK_AFTER} database timeouts`);
      return { kind: 'rejected', entry: { id: ch.id, error: { code: 'SYNC-STUCK', message: 'Ce changement n’a pas pu être traité par le serveur' } } };
    }
    try {
      if (!(PUSH_ENTITIES as readonly string[]).includes(ch.entity)) {
        throw Errors.validation({ entity: `entité non modifiable par synchronisation : ${ch.entity}` });
      }
      // Read-only (BE-03): decided before any transaction; a held change takes no slot, writes nothing and leaves no receipt.
      const verdict = gate ? await gate.check(ch) : PASS;
      if (verdict.kind === 'held') return { kind: 'held', entry: verdict.entry };
      if (!(await this.slots.acquire(config().syncTxWaitMs))) {
        // Saturated by other pushes: 503 + Retry-After before touching anything (what was acknowledged stays acknowledged).
        throw new ServiceUnavailableException('Service momentanément saturé');
      }
      let done: { result: Outcome; after: () => Promise<void> };
      try {
        done = await TxContext.transaction(this.ds, async () => {
          const pending =
            verdict.kind === 'no_effect'
              ? this.unchanged(ch, verdict.existing)
              : ch.op === 'delete'
                ? await this.remove(user, deviceId, ch, lease)
                : await this.upsert(user, deviceId, ch, state, lease, verdict.kind === 'rappel_fait' ? verdict : null);
          return this.settle(user, deviceId, ch, pending, lease);
        });
      } finally {
        this.slots.release();
      }
      // External effects (alert SMS) leave only now: the change is committed and its locks are released.
      await done.after();
      const outcome = done.result;
      this.stuck.delete(stuckKey);
      return outcome;
    } catch (e) {
      if (e instanceof ServiceUnavailableException) throw e; // no transaction slot: 503, never a verdict on the change
      if (e instanceof QueryFailedError && (e as unknown as { driverError?: { code?: string } }).driverError?.code === '23505') {
        const constraint = (e as unknown as { driverError?: { constraint?: string } }).driverError?.constraint;
        // Only a duplicate primary key on a row that did not exist when we read it means "another push inserted this id first":
        // it is applied, read it back. Any other unique violation (e.g. subject + date of a daily log) is a retryable conflict.
        if (ch.op === 'upsert' && !state.existed && constraint === `${TABLE[ch.entity]}_pkey`) {
          const again = await this.row(ch.entity, ch.id);
          if (again) {
            try {
              await this.access.farm(user, (ch.entity === 'farms' ? again.id : again.farm_id) as string, writeActionOf(ch.entity));
              // The failed transaction is rolled back: the row written by the other push is acknowledged outside it.
              return await this.settle(user, deviceId, ch, { kind: 'applied', rowId: ch.id, entity: ch.entity, sent: ch.data ?? {} }, lease);
            } catch (denied) {
              if (isInfrastructureError(denied)) throw denied; // never a verdict on the change
              return { kind: 'rejected', entry: { id: ch.id, error: errorBody(denied) } };
            }
          }
        }
        this.logger.warn(`push ${ch.entity}/${ch.id}: unique violation ${constraint ?? '?'}`);
        return { kind: 'rejected', entry: { id: ch.id, error: { code: 'CONFLICT', message: 'Conflit d’écriture' } } };
      }
      if (this.isBusy(e)) throw e; // the lease is lost: stop the push
      if (isInfrastructureError(e)) {
        if (isTimeoutError(e)) {
          if (this.stuck.size > 1000) this.stuck.clear();
          this.stuck.set(stuckKey, { n: (this.stuck.get(stuckKey)?.n ?? 0) + 1 });
        }
        throw e; // never a verdict on the change
      }
      if (!(e instanceof AppError)) this.logger.error(`push ${ch.entity}/${ch.id}: ${(e as Error).stack}`);
      return { kind: 'rejected', entry: { id: ch.id, error: errorBody(e) } };
    } finally {
      // A farm change can alter access and settings: forget what was memoised for it.
      if (ch.entity === 'farms') RequestMemo.clear();
    }
  }

  /** Reads back the rows written (or replayed) by the segment, one query per table, and builds the outcomes and the receipts to store. */
  private async finalize(user: AuthUser, changes: PushChange[], pend: Pending[]): Promise<{ outcomes: Outcome[]; stored: Array<Stored | undefined> }> {
    const want = new Map<string, Set<string>>();
    const need = (entity: string, id: string) => {
      if (!want.has(entity)) want.set(entity, new Set());
      want.get(entity)!.add(id);
    };
    for (const p of pend) {
      if (p.kind === 'applied' || p.kind === 'conflict') need(p.entity, p.rowId);
      else if (p.kind === 'replay') need(p.entity, p.stored.entry.row_id ?? p.stored.entry.id);
    }
    const rows = new Map<string, Record<string, unknown>>();
    for (const [entity, ids] of want) {
      const found: Array<Record<string, unknown>> = await this.db.query(`SELECT * FROM ${TABLE[entity]} WHERE id = ANY($1::uuid[])`, [[...ids]]);
      for (const r of found) rows.set(`${entity}:${r.id as string}`, clean(r)!);
    }
    let current: number | undefined;
    const now = async () => (current ??= await this.serverVersion());
    const outcomes: Outcome[] = [];
    const stored: Array<Stored | undefined> = [];
    const push = (o: Outcome, s?: Stored) => {
      outcomes.push(o);
      stored.push(s);
    };
    for (const [i, p] of pend.entries()) {
      if (p.kind === 'done') push(p.outcome);
      else if (p.kind === 'applied_now') {
        const sv = await now();
        push({ kind: 'applied', entry: { id: p.id, sync_version: sv } }, { kind: 'applied', entry: { id: p.id, sync_version: sv } });
      } else if (p.kind === 'conflict') {
        const merged = rows.get(`${p.entity}:${p.rowId}`) ?? null;
        const sv = merged ? Number(merged.sync_version) : await now();
        push({ kind: 'conflict', entry: { id: p.id, server_data: p.serverData, merged_data: merged } }, { kind: 'conflict', entry: { id: p.id, row_id: p.rowId, sync_version: sv } });
      } else if (p.kind === 'replay') {
        const rid = p.stored.entry.row_id ?? p.stored.entry.id;
        const row = rows.get(`${p.entity}:${rid}`);
        try {
          // The caller must still have access to the farm of the row before anything about it is returned.
          if (row) await this.access.farm(user, (p.entity === 'farms' ? row.id : row.farm_id) as string, readActionOf(p.entity));
        } catch (denied) {
          if (isInfrastructureError(denied)) throw denied; // never a verdict on the change: 503, the device resends
          push({ kind: 'rejected', entry: { id: changes[i].id, error: errorBody(denied) } });
          continue;
        }
        if (p.stored.kind === 'conflict') {
          push({ kind: 'conflict', entry: { id: p.stored.entry.id, server_data: row ?? null, merged_data: row ?? null } });
        } else {
          // Server fields are only returned while the row is still at the acknowledged version (otherwise a pull delivers it).
          const fields: Record<string, unknown> = {};
          if (row && Number(row.sync_version) === p.stored.entry.sync_version) for (const k of p.stored.entry.server_field_names ?? []) if (k in row) fields[k] = row[k];
          push({ kind: 'applied', entry: { id: p.stored.entry.id, sync_version: p.stored.entry.sync_version, ...(Object.keys(fields).length ? { server_fields: fields } : {}) } });
        }
      } else {
        const row = rows.get(`${p.entity}:${p.rowId}`);
        const fields = row && p.sent ? serverFields(row, p.sent, p.before ?? null) : undefined;
        const sv = row ? Number(row.sync_version) : await now();
        const names = fields ? Object.keys(fields) : [];
        push(
          { kind: 'applied', entry: { id: p.rowId, sync_version: sv, ...(fields && names.length ? { server_fields: fields } : {}) } },
          { kind: 'applied', entry: { id: p.rowId, sync_version: sv, ...(names.length ? { server_field_names: names } : {}) } },
        );
      }
    }
    return { outcomes, stored };
  }

  private async remove(user: AuthUser, deviceId: string, ch: PushChange, lease: Lease): Promise<Pending> {
    if (NO_DELETE.includes(ch.entity)) throw Errors.validation({ op: `${ch.entity} est en ajout seul : une entrée ne se supprime pas` });
    const existing = await this.row(ch.entity, ch.id);
    if (!existing) return { kind: 'applied_now', id: ch.id };
    const farmId = (ch.entity === 'farms' ? existing.id : existing.farm_id) as string;
    const farm = await this.access.farm(user, farmId, ch.entity === 'farms' ? 'delete_farm' : 'delete');
    if (ch.entity === 'farms' && farm.owner_id !== user.id) throw Errors.forbidden('Seul le propriétaire peut supprimer');
    if (this.isStale(existing, deviceId, ch)) return { kind: 'applied_now', id: ch.id };
    this.assertLease(lease);
    await this.db.query(`UPDATE ${TABLE[ch.entity]} SET deleted_at = now(), updated_by = $2, client_rev = GREATEST(client_rev, $3) WHERE id = $1`, [ch.id, user.id, ch.client_rev]);
    await this.audit.recordOnFarm(user, farm, { entity: ch.entity, entity_id: ch.id, action: 'delete' });
    if (ch.entity === 'batches' || ch.entity === 'dogs') {
      // Close reminders of removed subjects.
      await this.db.query(`UPDATE reminders SET status = 'clos', cancel_reason = 'sujet supprimé' WHERE subject_id = $1 AND status IN ('a_venir','envoye')`, [ch.id]);
    }
    if (ch.entity === 'daily_logs' && existing.subject_type === 'batch') await this.livestock.recount(existing.subject_id as string);
    return { kind: 'applied', rowId: ch.id, entity: ch.entity, sent: undefined };
  }

  /** `known`: what the change already read (its row, the log of the same subject and date): the services do not read it again. */
  private async apply(user: AuthUser, entity: string, data: Record<string, unknown>, opts: { deviceId: string; clientRev: number }, known: Known): Promise<string> {
    const withRow = { ...opts, existing: known.existing };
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
        return (await this.health.upsertForSync(user, data as unknown as HealthEventInput, withRow)).id;
      case 'tasks':
        return (await this.tasks.upsertForSync(user, farmId, data as unknown as TaskInput, withRow)).id;
      case 'stock_movements':
        return (await this.stock.upsertMovementForSync(user, farmId, data as unknown as MovementInput, withRow)).id;
      case 'sales':
        return (await this.stock.upsertSaleForSync(user, farmId, data as unknown as SaleInput, withRow)).id;
      case 'expenses':
        return (await this.stock.upsertExpenseForSync(user, farmId, data as unknown as ExpenseInput, withRow)).id;
      case 'daily_logs':
        return (await this.journal.saveForSync(user, farmId ?? null, data as unknown as DailyLogInput, { ...withRow, bySubjectDate: known.bySubjectDate })).id;
      case 'parcours_enrollments':
        return this.parcours.enrollmentForSync(user, data, opts);
      case 'parcours_adjustments':
        return this.parcours.adjustmentForSync(user, data, opts);
      case 'parcours_task_logs':
        return this.parcours.taskLogForSync(user, data, opts);
      case 'farm_baselines':
        return this.parcours.baselineForSync(user, data, opts);
      default:
        throw Errors.validation({ entity: 'entité inconnue' });
    }
  }

  /** Acknowledges [ch] with the row as it stands (nothing written): same id already recorded by a reminder confirmation, in read-only (BE-03). */
  private unchanged(ch: PushChange, existing: Record<string, unknown>): Pending {
    return { kind: 'applied', rowId: ch.id, entity: ch.entity, sent: ch.data ?? {}, before: existing };
  }

  /**
   * [reminderStep]: read-only, the act closes this open step (rappel_fait, BE-03). The open reminder row of the step, if any, is confirmed via `sync`
   * in the same transaction as the act (the recomputation then finds it closed); a row that appeared meanwhile is acknowledged without writing.
   */
  private async upsert(
    user: AuthUser,
    deviceId: string,
    ch: PushChange,
    state: { existed: boolean },
    lease: Lease,
    reminderStep: { step: string; disease: string; protocol: string | null } | null = null,
  ): Promise<Pending> {
    const raw = { ...(ch.data ?? {}) };
    for (const k of [...SERVER_FIELDS, ...(DERIVED[ch.entity] ?? [])]) delete raw[k];
    const opts = { deviceId, clientRev: ch.client_rev };
    const existing = await this.row(ch.entity, ch.id);
    state.existed = !!existing;
    if (reminderStep && existing) {
      // Recorded by POST /reminders/{id}/confirm between the gate and this transaction: the same act, acknowledged as it stands.
      await this.access.farm(user, existing.farm_id as string, 'read');
      return this.unchanged(ch, existing);
    }
    // Never merge with, nor answer from, a row of a farm the caller cannot access.
    if (existing) await this.access.farm(user, (ch.entity === 'farms' ? existing.id : existing.farm_id) as string, writeActionOf(ch.entity));
    // Stale write: the row already holds a newer revision from this very device (a push that stalled past its lease, a resend
    // after a lost receipt). Acknowledge without writing, so that an old revision never overwrites a newer one.
    // Not for the breeding paths (review B2): their rows are unions of immutable entries (or a server rule for the enrollment);
    // a lower revision of the same device may carry NEW entries, never skipped.
    if (existing && !PARCOURS_ENTITIES.includes(ch.entity) && this.isStale(existing, deviceId, ch)) return { kind: 'applied_now', id: ch.id };
    let farmCurrency: string | undefined;
    if (needsFarmCurrency(ch.entity, raw)) {
      const fid = (raw.farm_id ?? existing?.farm_id) as string | undefined;
      farmCurrency = fid ? ((await this.access.farm(user, fid, writeActionOf(ch.entity))).currency ?? undefined) : undefined;
      if (!farmCurrency) throw Errors.validation({ currency: 'devise introuvable : précisez la devise ou l’exploitation' });
    }
    let data = normaliseMoney(ch.entity, { ...raw, id: ch.id }, farmCurrency);
    if (existing && ch.entity !== 'daily_logs') {
      // Partial changes: fields absent from the change keep the server value (field-level merge).
      const base: Record<string, unknown> = { ...existing };
      for (const k of [...SERVER_FIELDS, ...(DERIVED[ch.entity] ?? [])]) delete base[k];
      data = { ...normaliseMoney(ch.entity, base, (existing.currency as string | undefined) ?? farmCurrency), ...data };
    }
    if (existing && ch.entity !== 'farms' && !data.farm_id) data.farm_id = existing.farm_id;

    let sameKey = false;
    let other: Awaited<ReturnType<JournalService['findBySubjectDate']>> = null;
    if (ch.entity === 'daily_logs') {
      // Same subject and date under another id (two devices): merge into the server log.
      sameKey = !!(data.subject_type && data.subject_id && data.log_date);
      other = sameKey ? await this.journal.findBySubjectDate(String(data.subject_type), String(data.subject_id), String(data.log_date)) : null;
      if (other) await this.access.farm(user, other.farm_id, writeActionOf(ch.entity));
      this.assertLease(lease); // after the reads, before any write
      const server = other && other.id !== ch.id ? (other as unknown as Record<string, unknown>) : existing && this.isConflict(existing, ch, deviceId) ? existing : null;
      if (server) {
        const serverData = await this.row('daily_logs', server.id as string);
        const merged = mergeDailyLogs(serverData as never, data as never);
        const input = { ...merged, id: server.id, subject_type: serverData!.subject_type, subject_id: serverData!.subject_id, log_date: serverData!.log_date, farm_id: serverData!.farm_id };
        await this.journal.saveForSync(user, null, input as unknown as DailyLogInput, { ...opts, existing: serverData });
        await this.db.query(`INSERT INTO audit_log (entity, entity_id, action, actor_id, diff) VALUES ('daily_logs', $1, 'conflict_merge', $2, $3)`, [
          server.id, user.id, JSON.stringify({ incoming_id: ch.id, fields: conflictFields(serverData, data) }),
        ]);
        return { kind: 'conflict', id: ch.id, rowId: server.id as string, entity: 'daily_logs', serverData };
      }
    } else if (existing && !PARCOURS_ENTITIES.includes(ch.entity) && this.isConflict(existing, ch, deviceId)) {
      this.assertLease(lease);
      // Field-level last-write-wins: the incoming fields (latest write) win, the others keep the server value.
      const id = await this.apply(user, ch.entity, data, opts, { existing });
      await this.db.query(`INSERT INTO audit_log (entity, entity_id, action, actor_id, diff) VALUES ($1, $2, 'conflict_merge', $3, $4)`, [
        ch.entity, id, user.id, JSON.stringify({ fields: conflictFields(existing, data) }),
      ]);
      return { kind: 'conflict', id: ch.id, rowId: id, entity: ch.entity, serverData: existing };
    }
    this.assertLease(lease);
    if (reminderStep) {
      await this.db.query(
        `UPDATE reminders SET status = 'confirme', confirmed_at = now(), confirmed_by = $4, confirmed_via = 'sync', health_event_id = $5
          WHERE subject_type = $1 AND subject_id = $2 AND step = $3 AND disease = $6 AND ($7::text IS NULL OR protocol_code = $7)
            AND status IN ('a_venir','envoye')`,
        [data.subject_type, data.subject_id, reminderStep.step, user.id, ch.id, reminderStep.disease, reminderStep.protocol],
      );
    }
    // The log of the same subject and date was read above (daily logs only): the journal does not read it again.
    const id = await this.apply(user, ch.entity, data, opts, { existing: existing ?? null, ...(sameKey ? { bySubjectDate: other } : {}) });
    return { kind: 'applied', rowId: id, entity: ch.entity, sent: ch.data ?? {}, before: existing ?? null };
  }

  /** A newer revision written by this same device is already stored: this change is a leftover (stale) and must not be written. */
  private isStale(existing: Record<string, unknown>, deviceId: string, ch: PushChange): boolean {
    return existing.last_device_id === deviceId && Number(existing.client_rev ?? 0) > ch.client_rev;
  }

  /** Concurrent edit: another device already wrote this revision (or a later one). */
  private isConflict(existing: Record<string, unknown>, ch: PushChange, deviceId: string): boolean {
    return Number(existing.client_rev ?? 0) >= ch.client_rev && !!existing.last_device_id && existing.last_device_id !== deviceId;
  }

  /** Highest version below every transaction still in flight (rf_sync_safe_cursor, migration 013). */
  private async safeCursor(): Promise<number> {
    const r: Array<{ v: string }> = await this.db.query(`SELECT rf_sync_safe_cursor() AS v`);
    return Number(r[0].v);
  }

  async serverVersion(): Promise<number> {
    const r: Array<{ v: string }> = await this.db.query(`SELECT CASE WHEN is_called THEN last_value ELSE 0 END AS v FROM sync_version_seq`);
    return Number(r[0].v);
  }

  /**
   * Farms the pull delivers, from ONE source (revue v8 MAJ-2): the farms the caller owns, plus the farms of other owners he sees through an
   * organisation, as computed AND recorded in `membership_scope_history` by `rf_sync_record_visible` (migration 018, SECURITY DEFINER) in the
   * same statement. Whatever is delivered is therefore recorded, and can be named in `revoked_farm_ids` later. One SQL round trip (the
   * former two `AccessService.farmIds` calls). `finance` = owned + farms seen as an agent (a vétérinaire does not read finances, 01 §3.2).
   * The rule is the SQL copy of AccessService.farmIds (parity e2e test, sec-scope-history).
   */
  async deliveredFarms(user: AuthUser): Promise<{ all: string[]; finance: string[] }> {
    const rows: Array<{ id: string; role: string }> = await this.ds.query(
      `SELECT d.id, d.role FROM (
         SELECT f.id, 'owner' AS role FROM farms f WHERE f.owner_id = $1 AND f.deleted_at IS NULL
         UNION ALL SELECT v.farm_id, v.role FROM rf_sync_record_visible($1) v) d
       JOIN farms f ON f.id = d.id ORDER BY f.created_at, f.id`,
      [user.id],
    );
    return { all: rows.map((r) => r.id), finance: rows.filter((r) => r.role !== 'veterinaire').map((r) => r.id) };
  }

  /**
   * Farms of other owners that the caller (agent, vétérinaire) received in a pull (or held when migration 018 ran) and no longer sees; the
   * device purges them (EF-CON-02, M6 D3, m-5, F2, m-7). Read from `membership_scope_history`, which the application role can only read:
   * a forged or missing audit line changes nothing, and a vétérinaire made « membre » is named like an agent out of scope.
   * Named: still in the organisation it was seen in (at every pull while the cause holds; the purge is idempotent), deleted or moved away since
   * the last pull (once). Never a farm the caller owns. `delivered` (this pull) can only narrow the answer. Incremental pulls only.
   * A farm deleted outright (no row left) is named too, at every pull (contre-revue v8 C-MAJ-2).
   * Bounded to 1000. Causes named once (deleted or moved since the last pull) come first, by version: when some are left out, `cap` is the
   * version just below the first one left out; the pull then returns server_version <= cap and has_more, so the next pull names them (no
   * definitive truncation, C-MAJ-3). Causes named at every pull come next, in an order that changes with the cursor.
   * Residue (docs/security/modele-menace-revocation.md): the application role writes memberships and consents, so it can make a real but
   * short-lived visibility recorded (the farm is then named).
   */
  private async revokedFarmIds(user: AuthUser, delivered: string[], since: number): Promise<{ ids: string[]; cap: number | null }> {
    if (since <= 0) return { ids: [], cap: null };
    const rows: Array<{ farm_id: string; once_version: number | null }> = await this.ds.query(
      `SELECT farm_id, once_version FROM rf_sync_revoked_farm_ids($1, $2::uuid[], $3)`,
      [user.id, delivered, since],
    );
    let cap: number | null = null;
    if (rows.length > REVOKED_MAX) {
      const first = rows[REVOKED_MAX].once_version;
      cap = first === null ? null : Number(first) - 1;
      this.logger.warn(
        cap === null
          ? `revoked_farm_ids tronquee a ${REVOKED_MAX} pour le compte ${user.id} : les fermes encore nommees a chaque pull tournent avec le curseur`
          : `revoked_farm_ids tronquee a ${REVOKED_MAX} pour le compte ${user.id} : curseur retenu a ${cap} (has_more) pour nommer la suite au pull suivant`,
      );
    }
    return { ids: rows.slice(0, REVOKED_MAX).map((r) => r.farm_id), cap };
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
    // Cursor bound: never past the lowest version still held by a transaction in flight (it may commit after this pull: RG-SYN-01).
    // Read BEFORE the rows, so that whatever is at or below the bound has committed and is visible to the queries below.
    const cap = Math.max(since, await this.safeCursor());
    // Recorded BEFORE anything is delivered (MAJ-2): the delivered farms are a subset of the scope history by construction.
    const { all: farmIds, finance: financeIds } = await this.deliveredFarms(user);
    type Change = { entity: string; op: 'upsert' | 'delete'; id: string; sync_version: number; data: Record<string, unknown> };
    const all: Change[] = [];
    let more = false;
    for (const e of entities.filter((x) => TABLE[x])) {
      const ids = readActionOf(e) === 'read_finance' ? financeIds : farmIds;
      if (!ids.length) continue;
      const col = e === 'farms' ? 'id' : 'farm_id';
      const skipOwn = !!deviceId && since > 0 && (PUSH_ENTITIES as readonly string[]).includes(e);
      const rows: Array<Record<string, unknown>> = await this.ds.query(
        `SELECT t.* FROM ${TABLE[e]} t WHERE t.${col} = ANY($1) AND t.sync_version > $2 AND t.sync_version <= ${skipOwn ? "$6" : "$4"}
           ${skipOwn ? RECEIVED_BY_DEVICE : ''}
         ORDER BY t.sync_version LIMIT $3`,
        skipOwn ? [ids, since, limit + 1, deviceId, user.id, cap] : [ids, since, limit + 1, cap],
      );
      if (rows.length > limit) more = true;
      for (const r of rows) {
        all.push({ entity: e, op: r.deleted_at ? 'delete' : 'upsert', id: r.id as string, sync_version: Number(r.sync_version), data: clean(r)! });
      }
    }
    let manifest: Awaited<ReturnType<ParamsService['manifest']>> | undefined;
    if (entities.includes('params') || entities.includes('ref')) {
      const farms = farmIds.length ? await Promise.all(farmIds.map((id) => this.access.farm(user, id, 'read'))) : [];
      const entries = new Map<string, Awaited<ReturnType<ParamsService['manifest']>>[number]>();
      const manifests = farms.length
        ? await Promise.all(farms.map((f) => this.params.manifest(f)))
        : [await this.params.baseManifest(await this.params.contextCountry({ userId: user.id }))]; // no farm yet: the account's country
      for (const list of manifests) for (const m of list) entries.set(`${m.pack}@${m.version}`, m);
      manifest = [...entries.values()];
      const published = await this.params.publishedPacks();
      for (const m of manifest) {
        if (m.sync_version <= since || m.sync_version > cap) continue;
        const p = published.find((x) => x.doc.pack === m.pack && x.doc.version === m.version)!;
        all.push({ entity: 'params', op: 'upsert', id: `${m.pack}@${m.version}`, sync_version: m.sync_version, data: { ...m, content: p.doc } });
      }
    }
    all.sort((a, b) => a.sync_version - b.sync_version);
    const page = all.slice(0, limit);
    if (all.length > limit) more = true;
    let serverVersion = more && page.length ? page[page.length - 1].sync_version : cap;
    const revoked = await this.revokedFarmIds(user, farmIds, since);
    if (revoked.cap !== null && revoked.cap < serverVersion) {
      // Revocations left out by the bound: the cursor stays below them so that the next pull names them (changes above are sent again: idempotent).
      serverVersion = revoked.cap;
      more = true;
    }
    return { changes: page, server_version: serverVersion, has_more: more, revoked_farm_ids: revoked.ids, ...(manifest ? { params_manifest: manifest } : {}) };
  }
}

/**
 * Names of the fields on which an incoming change and the server row differ. The audit trail keeps NAMES only, never values: a value
 * can be a name, a place or a free text, and the trail cannot be anonymised afterwards (append only, loi 2024/017).
 */
export function conflictFields(server: Record<string, unknown> | null | undefined, incoming: Record<string, unknown>): string[] {
  return Object.keys(incoming)
    .filter((k) => JSON.stringify(incoming[k]) !== JSON.stringify(server?.[k]))
    .sort();
}
