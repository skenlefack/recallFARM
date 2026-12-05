import { Injectable, Optional } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuthUser, hasPlatformRole } from '../../common/auth';
import { Errors } from '../../common/errors';
import { MetricsService } from '../../metrics/metrics.service';

/** Actions that notify (contract `x-notifications.actions`). */
export type AdminChangeAction = 'routage_remplace' | 'arret_global' | 'reprise_globale' | 'suspension' | 'reprise' | 'activation';
export const ADMIN_CHANGE_ACTIONS: readonly AdminChangeAction[] = ['routage_remplace', 'arret_global', 'reprise_globale', 'suspension', 'reprise', 'activation'];

export interface AdminChange {
  action: AdminChangeAction;
  entity: 'payment_routing' | 'payment_aggregator';
  entityId: string | null;
  aggregatorCode: string | null;
  version: number | null;
  reason: string | null;
}

export const NOTIFICATION_RETENTION_DAYS = 90;

/**
 * Notifications of the administrators (Q-PAY-28, BE-A02-11): a change of the routing or of an aggregator is told to every OTHER active user who
 * has `platform_admin` or `ops` (the platform roles hold for the whole deployment: "same company"). The rows are written in the transaction
 * of the change and of its audit line (`notify`), the counter after its commit (`changed`). The detail stays in the journals.
 */
@Injectable()
export class AdminNotificationsService {
  constructor(
    private readonly ds: DataSource,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  /**
   * One row per recipient (platform_admin or ops, not deleted, not suspended nor closed (m-2: such an account cannot sign in, the row would
   * only pile up), not the author). Call it only when something changed.
   */
  async notify(m: EntityManager, author: AuthUser, c: AdminChange): Promise<number> {
    const rows: Array<{ id: string }> = await m.query(
      `INSERT INTO admin_notifications (recipient_id, action, entity, entity_id, aggregator_code, version, actor_id, reason, created_by)
       SELECT u.id, $1, $2, $3, $4, $5, $6, $7, $6 FROM users u
        WHERE u.deleted_at IS NULL AND u.account_status NOT IN ('suspendu', 'cloture') AND cardinality(u.platform_roles) > 0 AND u.platform_roles && ARRAY['platform_admin', 'ops']::text[] AND u.id <> $6
       RETURNING id`,
      [c.action, c.entity, c.entityId, c.aggregatorCode, c.version, author.id, c.reason],
    );
    return rows.length;
  }

  /** After the commit of the change: `rf_payment_admin_changes_total{action}` (neither author nor code as a label). */
  changed(action: AdminChangeAction): void {
    this.metrics?.paymentAdminChanges.inc({ action });
  }

  private reader(user: AuthUser): void {
    if (!hasPlatformRole(user, 'ops')) throw Errors.forbidden();
  }

  async list(user: AuthUser, o: { limit: number; offset: number; unreadOnly: boolean }) {
    this.reader(user);
    const rows: Array<{
      id: string; action: string; entity: string; aggregator_code: string | null; version: number | null; actor_id: string | null; actor_name: string | null;
      reason: string | null; created_at: Date; read_at: Date | null;
    }> = await this.ds.query(
      `SELECT n.id, n.action, n.entity, n.aggregator_code, n.version, n.actor_id, u.full_name AS actor_name, n.reason, n.created_at, n.read_at
         FROM admin_notifications n LEFT JOIN users u ON u.id = n.actor_id AND u.deleted_at IS NULL
        WHERE n.recipient_id = $1 AND n.deleted_at IS NULL AND ($2::boolean = false OR n.read_at IS NULL)
        ORDER BY n.created_at DESC, n.id DESC LIMIT $3 OFFSET $4`,
      [user.id, o.unreadOnly, o.limit + 1, o.offset],
    );
    return {
      data: rows.slice(0, o.limit).map((r) => ({
        id: r.id, action: r.action, entity: r.entity, aggregator: r.aggregator_code, version: r.version, actor_id: r.actor_id, actor_name: r.actor_name,
        reason: r.reason, created_at: r.created_at.toISOString(), read_at: r.read_at?.toISOString() ?? null,
      })),
      unread_count: await this.unread(user.id),
      hasMore: rows.length > o.limit,
    };
  }

  private async unread(userId: string): Promise<number> {
    const [r]: Array<{ n: number }> = await this.ds.query(`SELECT count(*)::int AS n FROM admin_notifications WHERE recipient_id = $1 AND read_at IS NULL AND deleted_at IS NULL`, [userId]);
    return r.n;
  }

  /** The caller's own notifications only: another recipient's id, or an unknown one, is ignored without a word (no oracle). Idempotent. */
  async markRead(user: AuthUser, input: { ids?: string[]; all?: true }): Promise<{ unread_count: number }> {
    this.reader(user);
    if ((input.ids === undefined) === (input.all === undefined)) throw Errors.validation({ ids: 'ids ou all, pas les deux ni aucun' });
    if (input.all) {
      await this.ds.query(`UPDATE admin_notifications SET read_at = now(), updated_by = $1 WHERE recipient_id = $1 AND read_at IS NULL AND deleted_at IS NULL`, [user.id]);
    } else {
      await this.ds.query(`UPDATE admin_notifications SET read_at = now(), updated_by = $1 WHERE recipient_id = $1 AND id = ANY($2::uuid[]) AND read_at IS NULL AND deleted_at IS NULL`, [user.id, input.ids]);
    }
    return { unread_count: await this.unread(user.id) };
  }

  /** Daily purge: rows older than 90 days, read or not (`audit_log` is the permanent trace). Returns the number purged. */
  async purge(): Promise<number> {
    const rows: Array<{ id: string }> = await this.ds.query(`DELETE FROM admin_notifications WHERE created_at < now() - make_interval(days => $1) RETURNING id`, [NOTIFICATION_RETENTION_DAYS]);
    return rows.length;
  }
}
