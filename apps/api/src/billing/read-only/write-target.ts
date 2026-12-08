import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { dbOf } from '../../common/tx-context';
import type { WriteScopeTarget } from '../entitlements.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

/** Collections whose `/:id` is a row of a farm: first path segment -> table (closed list, never built from the request). */
const FARM_ROWS: Readonly<Record<string, string>> = {
  animals: 'animals', batches: 'batches', dogs: 'dogs', 'daily-logs': 'daily_logs', 'health-events': 'health_events', reminders: 'reminders', tasks: 'tasks', alerts: 'alert_events',
};
/** Subject of a health event: `subject_type` -> table. */
const SUBJECTS: Readonly<Record<string, string>> = { batch: 'batches', dog: 'dogs', animal: 'animals' };

export interface RequestShape {
  /** Route pattern, e.g. `/v1/farms/:farmId/animals`. */
  route: string;
  params: Record<string, unknown>;
  body: unknown;
  query: Record<string, unknown>;
}

/**
 * What a write is aimed at (contract x-read-only-policy.rule): the farm it names (route, row of a farm, `farm_id` of the body or of a health event's
 * subject), else the organisation, else the account. null = the target does not exist: the guard lets the request through and the service answers 404
 * or 403 (the guard never reveals whether a row exists).
 */
@Injectable()
export class WriteTargetResolver {
  constructor(private readonly ds: DataSource) {}

  private get db() {
    return dbOf(this.ds);
  }

  private async farm(id: string): Promise<WriteScopeTarget | null> {
    const rows: Array<{ id: string; owner_id: string; organisation_id: string | null; country: string }> = await this.db.query(
      `SELECT id, owner_id, organisation_id, country FROM farms WHERE id = $1 AND deleted_at IS NULL`,
      [id],
    );
    return rows[0] ? { farm: rows[0] } : null;
  }

  private async farmOfRow(table: string, id: string): Promise<WriteScopeTarget | null> {
    const rows: Array<{ farm_id: string | null }> = await this.db.query(`SELECT farm_id FROM ${table} WHERE id = $1`, [id]);
    return rows[0]?.farm_id ? this.farm(rows[0].farm_id) : null;
  }

  private async organisation(id: string): Promise<WriteScopeTarget | null> {
    const rows: Array<{ id: string; country: string | null }> = await this.db.query(`SELECT id, country FROM organisations WHERE id = $1 AND deleted_at IS NULL`, [id]);
    return rows[0]?.country ? { organisation: { id: rows[0].id, country: rows[0].country } } : null;
  }

  private async account(userId: string): Promise<WriteScopeTarget | null> {
    const rows: Array<{ country: string | null }> = await this.db.query(`SELECT country FROM users WHERE id = $1`, [userId]);
    return rows[0]?.country ? { user_id: userId, country: rows[0].country } : null;
  }

  async resolve(userId: string, req: RequestShape): Promise<WriteScopeTarget | null> {
    const segs = req.route.split('/').filter(Boolean).slice(1); // after the version prefix
    const first = segs[0];
    const id = req.params.id;
    const body = req.body !== null && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    if (isUuid(req.params.farmId)) return this.farm(req.params.farmId);
    if (first === 'farms' && isUuid(id)) return this.farm(id);
    if (first === 'organisations' && isUuid(id)) return this.organisation(id);
    if (first === 'members' && isUuid(id)) {
      const rows: Array<{ organisation_id: string }> = await this.db.query(`SELECT organisation_id FROM memberships WHERE id = $1`, [id]);
      return rows[0] ? this.organisation(rows[0].organisation_id) : null;
    }
    if (first === 'imports' && isUuid(id)) {
      const rows: Array<{ organisation_id: string | null }> = await this.db.query(`SELECT organisation_id FROM import_jobs WHERE id = $1`, [id]);
      return rows[0]?.organisation_id ? this.organisation(rows[0].organisation_id) : this.account(userId);
    }
    if (FARM_ROWS[first] && isUuid(id)) return this.farmOfRow(FARM_ROWS[first], id);
    if (first === 'health-events' && typeof body.subject_type === 'string' && SUBJECTS[body.subject_type] && isUuid(body.subject_id)) {
      return this.farmOfRow(SUBJECTS[body.subject_type], body.subject_id);
    }
    if (isUuid(body.farm_id)) return this.farm(body.farm_id);
    if (isUuid(req.query.farm_id)) return this.farm(req.query.farm_id);
    return this.account(userId);
  }
}
