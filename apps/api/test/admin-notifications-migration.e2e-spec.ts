/**
 * Q-PAY-28 (BE-A02-11), BE-A02-7: migration 1761500000022 AdminNotifications and the index `payments_manual_refund_ref_uq` of 021.
 * Up, down, up without loss (the table goes to rf_backup_payment and comes back unchanged), the CHECKs, the indexes, the rights of the
 * application role, and the guard of the numbering of the migrations (strictly increasing, no inversion).
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import type { DataSource } from 'typeorm';
import { PAYMENT_BACKUP_SCHEMA } from '../src/database/migrations/1761500000021-PaymentAggregators';
import { itTwoRoles, RESET_SQL } from './db-harness';
import { undoThrough } from './migration-steps';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
let db: Client;
let ds: DataSource;
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const exists = async (schema: string, t: string) => !!(await one(`SELECT to_regclass($1) AS t`, [`${schema}.${t}`])).t;
const index = async (name: string) => !!(await one(`SELECT 1 AS x FROM pg_indexes WHERE indexname = $1`, [name]));

async function user(roles: string[] = ['platform_admin']) {
  const id = randomUUID();
  await db.query(`INSERT INTO users (id, phone, platform_roles) VALUES ($1, $2, $3)`, [id, `+2376900${Math.floor(Math.random() * 90000 + 10000)}`, roles]);
  return id;
}

beforeAll(async () => {
  /* eslint-disable-next-line @typescript-eslint/no-var-requires */
  const { createDataSource, runMigrations } = require('../src/database/data-source');
  db = new Client({ connectionString: TEST_DB });
  await db.connect();
  await db.query(RESET_SQL);
  await db.query(`DROP SCHEMA IF EXISTS ${PAYMENT_BACKUP_SCHEMA} CASCADE`);
  await runMigrations(TEST_DB);
  ds = createDataSource(TEST_DB);
  await ds.initialize();
});
afterAll(async () => {
  await ds?.destroy();
  await db?.end();
});

describe('migration AdminNotifications (022)', () => {
  it('creates the table, its three indexes, the partial index of the staff, and the CHECKs on action and entity', async () => {
    expect(await exists('public', 'admin_notifications')).toBe(true);
    for (const i of ['admin_notifications_recipient_idx', 'admin_notifications_unread_idx', 'admin_notifications_created_idx', 'users_platform_staff_idx']) expect(await index(i)).toBe(true);
    const staff = (await one(`SELECT indexdef FROM pg_indexes WHERE indexname = 'users_platform_staff_idx'`)).indexdef as string;
    expect(staff).toMatch(/WHERE .*cardinality\(platform_roles\) > 0.*deleted_at IS NULL/);
    const u = await user();
    await expect(db.query(`INSERT INTO admin_notifications (recipient_id, action, entity) VALUES ($1, 'inconnue', 'payment_routing')`, [u])).rejects.toThrow(/check/i);
    await expect(db.query(`INSERT INTO admin_notifications (recipient_id, action, entity) VALUES ($1, 'activation', 'autre')`, [u])).rejects.toThrow(/check/i);
    await db.query(`INSERT INTO admin_notifications (recipient_id, action, entity) VALUES ($1, 'activation', 'payment_aggregator')`, [u]);
    // recipients are deleted with their user
    await db.query(`DELETE FROM users WHERE id = $1`, [u]);
    expect((await one(`SELECT count(*)::int AS n FROM admin_notifications WHERE recipient_id = $1`, [u])).n).toBe(0);
  });

  it('down then up: the table is MOVED to the backup schema and comes back with its rows; the staff index follows', async () => {
    const u = await user(['ops']);
    await db.query(`INSERT INTO admin_notifications (recipient_id, action, entity, reason) VALUES ($1, 'arret_global', 'payment_routing', 'garde')`, [u]);
    const undone = await undoThrough(ds, 'AdminNotifications1761500000022');
    expect(undone).toEqual(['AdminNotifications1761500000022', 'PasswordAuth1761500000025', 'TrialAccountColumns1761500000026', 'SignupTrialTables1761500000027', 'SignupPassword1761500000028', 'OutboundMessagesEmailIndexes1761500000029', 'OutboundMessagesEmailRecipient1761500000030', 'PurgeNoticeChannels1761500000031', 'UsersAccountOrigin1761500000032', 'RetentionIndexes1761500000033', 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036']);
    expect(await exists('public', 'admin_notifications')).toBe(false);
    expect(await exists(PAYMENT_BACKUP_SCHEMA, 'admin_notifications')).toBe(true);
    expect(await index('users_platform_staff_idx')).toBe(false);
    expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(undone);
    expect(await exists('public', 'admin_notifications')).toBe(true);
    expect(await index('users_platform_staff_idx')).toBe(true);
    expect((await one(`SELECT reason FROM admin_notifications WHERE recipient_id = $1`, [u])).reason).toBe('garde');
    // a second cycle: the copy left by the first is replaced, nothing breaks
    expect(await undoThrough(ds, 'AdminNotifications1761500000022')).toEqual(['AdminNotifications1761500000022', 'PasswordAuth1761500000025', 'TrialAccountColumns1761500000026', 'SignupTrialTables1761500000027', 'SignupPassword1761500000028', 'OutboundMessagesEmailIndexes1761500000029', 'OutboundMessagesEmailRecipient1761500000030', 'PurgeNoticeChannels1761500000031', 'UsersAccountOrigin1761500000032', 'RetentionIndexes1761500000033', 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036']);
    await ds.runMigrations({ transaction: 'each' });
    expect((await one(`SELECT count(*)::int AS n FROM admin_notifications WHERE recipient_id = $1`, [u])).n).toBe(1);
  });

  itTwoRoles('the application role reads and writes the table (not owner, no DDL)', async () => {
    const role = process.env.DB_APP_ROLE as string;
    for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) expect((await one(`SELECT has_table_privilege($1, 'admin_notifications', $2) AS ok`, [role, p])).ok).toBe(true);
    expect((await one(`SELECT has_table_privilege($1, 'admin_notifications', 'TRUNCATE') AS ok`, [role])).ok).toBe(false);
  });
});

describe('index payments_manual_refund_ref_uq (021, BE-A02-7)', () => {
  it('exists, is unique on the manual external reference only, and goes away with 021 (down) and comes back (up)', async () => {
    expect(await index('payments_manual_refund_ref_uq')).toBe(true);
    const payer = await user([]);
    const pay = async (raw: object) => {
      const id = randomUUID();
      await db.query(`INSERT INTO payments (id, payer_type, payer_id, amount_minor, currency, method, status, raw) VALUES ($1, 'user', $2, 100, 'XAF', 'orange_money', 'rembourse', $3)`, [id, payer, JSON.stringify(raw)]);
      return id;
    };
    await pay({ refund: { manual: true, external_ref: 'REF-X' } });
    await expect(pay({ refund: { manual: true, external_ref: 'REF-X' } })).rejects.toThrow(/payments_manual_refund_ref_uq/);
    // an AUTOMATIC refund carrying the same string is not a manual reference
    await pay({ refund: { id: 'x', status: 'rembourse', external_ref: 'REF-X' } });
    const undone = await undoThrough(ds, 'PaymentAggregators1761500000021');
    expect(undone).toEqual(['PaymentAggregators1761500000021', 'AdminNotifications1761500000022', 'PasswordAuth1761500000025', 'TrialAccountColumns1761500000026', 'SignupTrialTables1761500000027', 'SignupPassword1761500000028', 'OutboundMessagesEmailIndexes1761500000029', 'OutboundMessagesEmailRecipient1761500000030', 'PurgeNoticeChannels1761500000031', 'UsersAccountOrigin1761500000032', 'RetentionIndexes1761500000033', 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036']);
    expect(await index('payments_manual_refund_ref_uq')).toBe(false);
    expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(undone);
    expect(await index('payments_manual_refund_ref_uq')).toBe(true);
  });
});

describe('guard of the numbering of the migrations', () => {
  it('the timestamps are unique and increase in the order of the list; 022, 025, 026, 027, 028, 029, 030, 031, 032, 033, 034, 035 and 036 follow 021', () => {
    /* eslint-disable-next-line @typescript-eslint/no-var-requires */
    const { MIGRATIONS } = require('../src/database/data-source');
    const stamps = (MIGRATIONS as Array<{ name: string }>).map((m) => Number(/(\d{13})$/.exec(m.name)![1]));
    expect(new Set(stamps).size).toBe(stamps.length);
    expect([...stamps].sort((a, b) => a - b)).toEqual(stamps);
    expect(stamps.slice(-14)).toEqual([1761500000021, 1761500000022, 1761500000025, 1761500000026, 1761500000027, 1761500000028, 1761500000029, 1761500000030, 1761500000031, 1761500000032, 1761500000033, 1761500000034, 1761500000035, 1761500000036]);
  });
});
