import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { from, Observable } from 'rxjs';
import { mergeMap } from 'rxjs/operators';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { AuthUser } from '../common/auth';
import { dbOf, TxContext } from '../common/tx-context';

/** Actions of the trail (03 section 8, extended by the security review v5 M11). */
export type AuditAction = 'create' | 'update' | 'delete' | 'restore' | 'conflict_merge' | 'access' | 'role_change' | 'export' | 'import';

export interface AuditEntry {
  entity: string;
  entity_id?: string | null;
  action: AuditAction;
  /** `null` = the system (nightly job). */
  actor?: Pick<AuthUser, 'id' | 'platform_roles'> | null;
  actor_role?: string;
  /** Farm on behalf of which a non-owner (agent, manager) writes (01 section 3.2). */
  on_behalf_of_farm_id?: string | null;
  /** Minimal before/after: ids, codes, counts. Never a phone number, a name or any free text. */
  diff?: Record<string, unknown>;
}

interface FarmRef {
  id: string;
  owner_id: string;
  organisation_id: string | null;
}

/**
 * Append-only audit trail (audit_log, guarded by a trigger). `record` writes in the transaction of the action
 * (`dbOf`, or the manager given): the action and its trace commit together, or neither does. A failure to write the line fails
 * the action (never a silent loss of evidence).
 */
@Injectable()
export class AuditService {
  constructor(private readonly ds: DataSource) {}

  async record(entry: AuditEntry, manager?: EntityManager): Promise<void> {
    const m = manager ?? dbOf(this.ds);
    await m.query(
      `INSERT INTO audit_log (entity, entity_id, action, actor_id, actor_role, on_behalf_of_farm_id, diff) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        entry.entity,
        entry.entity_id ?? null,
        entry.action,
        entry.actor?.id ?? null,
        entry.actor_role ?? (entry.actor ? entry.actor.platform_roles.join(',') || 'utilisateur' : 'systeme'),
        entry.on_behalf_of_farm_id ?? null,
        entry.diff ? JSON.stringify(entry.diff) : null,
      ],
    );
  }

  /**
   * Runs `fn` in one transaction: joins the current one (a sync change) or opens one (REST). Services written with `dbOf`
   * use that transaction, so the action and its audit line are atomic. Deferred effects run after the COMMIT.
   */
  async atomic<T>(fn: () => Promise<T>): Promise<T> {
    if (TxContext.current()) return fn();
    const { result, after } = await TxContext.transaction(this.ds, fn);
    await after();
    return result;
  }

  /** Role of `user` toward a farm: eleveur (owner), role of the membership in the farm's organisation, else platform roles. */
  async roleOnFarm(user: Pick<AuthUser, 'id' | 'platform_roles'>, farm: FarmRef, manager?: EntityManager): Promise<string> {
    if (farm.owner_id === user.id) return 'eleveur';
    if (farm.organisation_id) {
      const rows: Array<{ role: string }> = await (manager ?? dbOf(this.ds)).query(
        `SELECT role FROM memberships WHERE user_id = $1 AND organisation_id = $2 AND status = 'actif' AND deleted_at IS NULL LIMIT 1`,
        [user.id, farm.organisation_id],
      );
      if (rows[0]) return rows[0].role;
    }
    return user.platform_roles.join(',') || 'utilisateur';
  }

  /** Action on a farm or on its data by its owner or by someone else (`on_behalf_of_farm_id` is set for a non-owner). */
  async recordOnFarm(
    user: Pick<AuthUser, 'id' | 'platform_roles'>,
    farm: FarmRef,
    entry: Omit<AuditEntry, 'actor' | 'actor_role' | 'on_behalf_of_farm_id'>,
    manager?: EntityManager,
  ): Promise<void> {
    await this.record(
      {
        ...entry,
        actor: user,
        actor_role: await this.roleOnFarm(user, farm, manager),
        on_behalf_of_farm_id: farm.owner_id === user.id ? null : farm.id,
      },
      manager,
    );
  }

  /**
   * Write of a non-owner (agent, manager) on a farm's data: the line is what 01 section 3.2 asks for (`on_behalf_of_farm_id`).
   * The owner's own writes are not traced here (volume): the row carries `created_by` / `updated_by`.
   */
  async recordWrite(user: Pick<AuthUser, 'id' | 'platform_roles'>, farm: FarmRef, entity: string, entityId: string, existed: boolean, manager?: EntityManager): Promise<void> {
    if (farm.owner_id === user.id) return;
    await this.recordOnFarm(user, farm, { entity, entity_id: entityId, action: existed ? 'update' : 'create' }, manager);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;
/** Query parameters whose value may enter the trail (identifiers and periods). Any other parameter keeps its NAME only. */
const LOGGED_QUERY = new Set(['farm_id', 'organisation_id', 'subject_id', 'from', 'to', 'period', 'month', 'status']);
const SAFE_VALUE = /^([0-9a-f-]{36}|\d{4}-\d{2}(-\d{2})?|\d{1,3}d|[a-z_]{1,24})$/i;

/**
 * Every read by the platform role `support` is traced, once per request (M11, 01 section 3.2: "les donnees individuelles sont
 * privees au proprietaire"). The line is written BEFORE the handler runs, so nothing is returned (JSON, PDF or any `@Res()` stream)
 * when it cannot be written, and an attempt that ends in 403 or 404 is traced too. The line carries the route, the identifiers of the
 * path and of the query (`farm_id`, `organisation_id`, never a free text such as `q`) and a request id, also sent back in the
 * `x-request-id` header, to be matched with the nginx and Loki logs (short retention) without storing an IP for 5 years.
 */
@Injectable()
export class SupportAccessInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const http = ctx.switchToHttp();
    const req = http.getRequest<{
      method: string;
      user?: AuthUser;
      route?: { path?: string };
      path: string;
      params?: Record<string, string>;
      query?: Record<string, unknown>;
      headers?: Record<string, string | string[] | undefined>;
    }>();
    const user = req.user;
    if (!user || req.method !== 'GET' || !user.platform_roles.includes('support')) return next.handle();
    const template = (req.route?.path ?? req.path).replace(/^\/v\d+\//, '');
    const id = Object.values(req.params ?? {}).find((v) => UUID.test(v)) ?? null;
    const query: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.query ?? {})) {
      query[k] = LOGGED_QUERY.has(k) && typeof v === 'string' && SAFE_VALUE.test(v) ? v : '[omis]';
    }
    const incoming = req.headers?.['x-request-id'];
    const requestId = typeof incoming === 'string' && REQUEST_ID.test(incoming) ? incoming : randomUUID();
    http.getResponse<{ setHeader?: (n: string, v: string) => void }>()?.setHeader?.('x-request-id', requestId);
    return from(
      this.audit.record({ entity: template, entity_id: id, action: 'access', actor: user, actor_role: 'support', diff: { method: 'GET', query, request_id: requestId } }),
    ).pipe(mergeMap(() => next.handle()));
  }
}
