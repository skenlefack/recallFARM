import { MigrationInterface, QueryRunner } from 'typeorm';
import { PAYMENT_BACKUP_SCHEMA } from './1761500000021-PaymentAggregators';

/** Actions that notify the other administrators (contract `x-notifications.actions`, Q-PAY-28). */
export const ADMIN_NOTIFICATION_ACTIONS: readonly string[] = ['routage_remplace', 'arret_global', 'reprise_globale', 'suspension', 'reprise', 'activation'];

/**
 * Notifications of the administrators (Q-PAY-28, BE-A02-11): when an administrator changes the payment routing or an aggregator, every other
 * active user with `platform_admin` or `ops` gets one row, written in the transaction of the change and of its `audit_log` line. The table is
 * never synchronised to the mobile app (no entity, no pull). Purged after 90 days by the daily scheduler; `audit_log` stays the permanent trace.
 *
 * Also `users_platform_staff_idx`: the recipients are found without scanning `users`.
 *
 * Return (down): the index is dropped; the table is MOVED to the schema `rf_backup_payment` (nothing is lost, as for 021) and the next `up`
 * takes it back unchanged.
 */
export class AdminNotifications1761500000022 implements MigrationInterface {
  name = 'AdminNotifications1761500000022';

  async up(q: QueryRunner): Promise<void> {
    const kept = await q.query(`SELECT to_regclass('${PAYMENT_BACKUP_SCHEMA}.admin_notifications') AS t`);
    if (kept[0]?.t) {
      await q.query(`ALTER TABLE ${PAYMENT_BACKUP_SCHEMA}.admin_notifications SET SCHEMA public`);
    } else {
      const actions = ADMIN_NOTIFICATION_ACTIONS.map((a) => `'${a}'`).join(', ');
      await q.query(`CREATE TABLE admin_notifications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        recipient_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        action text NOT NULL CHECK (action IN (${actions})),
        entity text NOT NULL CHECK (entity IN ('payment_routing', 'payment_aggregator')),
        entity_id uuid,
        aggregator_code text,
        version int,
        actor_id uuid,
        reason text,
        read_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz,
        created_by uuid,
        updated_by uuid,
        sync_version bigint NOT NULL DEFAULT nextval('sync_version_seq'),
        client_rev int NOT NULL DEFAULT 0,
        last_device_id text
      )`);
    }
    const left = await q.query(`SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '${PAYMENT_BACKUP_SCHEMA}' LIMIT 1`);
    if (!left.length) await q.query(`DROP SCHEMA IF EXISTS ${PAYMENT_BACKUP_SCHEMA} RESTRICT`);
    await q.query(`CREATE INDEX IF NOT EXISTS admin_notifications_recipient_idx ON admin_notifications (recipient_id, created_at DESC, id DESC)`);
    await q.query(`CREATE INDEX IF NOT EXISTS admin_notifications_unread_idx ON admin_notifications (recipient_id) WHERE read_at IS NULL AND deleted_at IS NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS admin_notifications_created_idx ON admin_notifications (created_at)`);
    await q.query(`DROP TRIGGER IF EXISTS admin_notifications_sync_version ON admin_notifications`);
    await q.query(`CREATE TRIGGER admin_notifications_sync_version BEFORE INSERT OR UPDATE ON admin_notifications FOR EACH ROW EXECUTE FUNCTION rf_bump_sync_version()`);
    await q.query(`CREATE INDEX IF NOT EXISTS users_platform_staff_idx ON users (id) WHERE cardinality(platform_roles) > 0 AND deleted_at IS NULL`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS users_platform_staff_idx`);
    await q.query(`DROP TRIGGER IF EXISTS admin_notifications_sync_version ON admin_notifications`);
    await q.query(`CREATE SCHEMA IF NOT EXISTS ${PAYMENT_BACKUP_SCHEMA}`);
    await q.query(`DROP TABLE IF EXISTS ${PAYMENT_BACKUP_SCHEMA}.admin_notifications CASCADE`);
    await q.query(`ALTER TABLE admin_notifications SET SCHEMA ${PAYMENT_BACKUP_SCHEMA}`);
  }
}
