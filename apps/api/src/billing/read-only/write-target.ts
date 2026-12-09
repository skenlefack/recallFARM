import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AccessService } from '../../common/access.service';
import { AuthUser } from '../../common/auth';
import { dbOf } from '../../common/tx-context';
import { Farm } from '../../database/entities';
import type { WriteScopeTarget } from '../entitlements.service';

/** Answer of `resolve` for a write the guard lets through because of the state it read (CONDITIONAL_EXEMPTIONS of read-only.constants.ts). */
export const CONDITIONALLY_EXEMPT = 'exemption_conditionnelle' as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

/** Collections whose `/:id` is a row of a farm: first path segment -> table (closed list, never built from the request). */
const FARM_ROWS: Readonly<Record<string, string>> = {
  animals: 'animals', batches: 'batches', dogs: 'dogs', 'daily-logs': 'daily_logs', 'health-events': 'health_events', reminders: 'reminders', tasks: 'tasks', alerts: 'alert_events',
};
/** Subject of a health event or parent of a mating check: type -> table. */
const SUBJECTS: Readonly<Record<string, string>> = { batch: 'batches', dog: 'dogs', animal: 'animals' };

export interface RequestShape {
  /** Route pattern, e.g. `/v1/farms/:farmId/animals`. */
  route: string;
  params: Record<string, unknown>;
  body: unknown;
}

/**
 * What a write is aimed at (contract x-read-only-policy.rule), and ONLY within the actor's perimeter: the farm named by the route, by the row of a farm the
 * route designates, by the subject of a health event or the sire of a mating check, the organisation (route, member, import, `organisation_id` of a farm
 * creation), else the account. Never a `farm_id` read from the query or from a body: no write DTO carries one, and a value of the caller's choosing would let
 * them borrow the rights of any farm. A target the actor cannot reach (unknown, out of scope, not a member) is null: the guard lets the request through and
 * the service answers 403 or 404, so the guard never tells whether a row exists.
 */
@Injectable()
export class WriteTargetResolver {
  constructor(
    private readonly ds: DataSource,
    private readonly access: AccessService,
  ) {}

  private get db() {
    return dbOf(this.ds);
  }

  private async farm(user: AuthUser, id: string): Promise<WriteScopeTarget | null> {
    const farm = await this.db.getRepository(Farm).findOne({ where: { id } });
    if (!farm || !(await this.access.canAccessFarm(user, farm, 'read'))) return null;
    return { farm: { id: farm.id, owner_id: farm.owner_id, organisation_id: farm.organisation_id, country: farm.country } };
  }

  private async farmOfRow(user: AuthUser, table: string, id: string): Promise<WriteScopeTarget | null> {
    const rows: Array<{ farm_id: string | null }> = await this.db.query(`SELECT farm_id FROM ${table} WHERE id = $1`, [id]);
    return rows[0]?.farm_id ? this.farm(user, rows[0].farm_id) : null;
  }

  private async organisation(user: AuthUser, id: string): Promise<WriteScopeTarget | null> {
    if (!(await this.access.membership(user, id))) return null;
    const rows: Array<{ id: string; country: string | null }> = await this.db.query(`SELECT id, country FROM organisations WHERE id = $1 AND deleted_at IS NULL`, [id]);
    return rows[0]?.country ? { organisation: { id: rows[0].id, country: rows[0].country } } : null;
  }

  private async account(userId: string): Promise<WriteScopeTarget | null> {
    const rows: Array<{ country: string | null }> = await this.db.query(`SELECT country FROM users WHERE id = $1`, [userId]);
    return rows[0]?.country ? { user_id: userId, country: rows[0].country } : null;
  }

  /** Farm of the sire of a mating check: the table named by `sire_type`, else the dogs then the animals (as the route does). */
  private async farmOfSire(user: AuthUser, body: Record<string, unknown>): Promise<WriteScopeTarget | null> {
    if (!isUuid(body.sire_id)) return null;
    const tables = typeof body.sire_type === 'string' && SUBJECTS[body.sire_type] ? [SUBJECTS[body.sire_type]] : ['dogs', 'animals'];
    for (const t of tables) {
      const rows: Array<{ farm_id: string | null }> = await this.db.query(`SELECT farm_id FROM ${t} WHERE id = $1`, [body.sire_id]);
      if (rows[0]?.farm_id) return this.farm(user, rows[0].farm_id);
    }
    return null;
  }

  async resolve(user: AuthUser, req: RequestShape): Promise<WriteScopeTarget | typeof CONDITIONALLY_EXEMPT | null> {
    const segs = req.route.split('/').filter(Boolean).slice(1); // after the version prefix
    const first = segs[0];
    const id = req.params.id;
    const body = req.body !== null && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    if (isUuid(req.params.farmId)) return this.farm(user, req.params.farmId);
    if (first === 'farms' && isUuid(id)) return this.farm(user, id);
    if (first === 'farms' && isUuid(body.organisation_id)) return this.organisation(user, body.organisation_id);
    if (first === 'organisations' && isUuid(id)) return this.organisation(user, id);
    if (first === 'members' && isUuid(id)) {
      const rows: Array<{ organisation_id: string }> = await this.db.query(`SELECT organisation_id FROM memberships WHERE id = $1`, [id]);
      return rows[0] ? this.organisation(user, rows[0].organisation_id) : null;
    }
    if (first === 'imports') {
      // A JSON body names its organisation; a multipart form is not parsed yet when a guard runs (its organisation_id is invisible here): the write then
      // falls back to the account (the user and their organisations), and the import service must call ReadOnlyPolicy itself (docs/plan/requests.md).
      if (isUuid(body.organisation_id)) return this.organisation(user, body.organisation_id);
      if (isUuid(id)) {
        const rows: Array<{ organisation_id: string | null; status: string }> = await this.db.query(`SELECT organisation_id, status FROM import_jobs WHERE id = $1`, [id]);
        if (!rows[0]) return null;
        // Conditional exemption (x-read-only-policy.conditional_exemptions, DI-05bis): the replay of a commit already done writes nothing.
        if (segs[2] === 'commit' && rows[0].status === 'importe') return CONDITIONALLY_EXEMPT;
        return rows[0].organisation_id ? this.organisation(user, rows[0].organisation_id) : this.account(user.id);
      }
    }
    if (FARM_ROWS[first] && isUuid(id)) return this.farmOfRow(user, FARM_ROWS[first], id);
    if (first === 'health-events' && typeof body.subject_type === 'string' && SUBJECTS[body.subject_type] && isUuid(body.subject_id)) {
      return this.farmOfRow(user, SUBJECTS[body.subject_type], body.subject_id);
    }
    if (first === 'mating-checks') return this.farmOfSire(user, body);
    return this.account(user.id);
  }
}
