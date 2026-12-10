/**
 * DI-04 (D-11 point 10, Q-D14-02): migration 1761500000031 (PurgeNoticeChannels).
 * Up, down, up, two cycles: an item with two stamped channels (rendered identical), an item with none, `notice_sent_at` and its index untouched,
 * a pre-existing copy refused (nothing changed), an item deleted meanwhile not recreated, a stamp written meanwhile kept.
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import type { DataSource } from 'typeorm';
import { PURGE_NOTICE_COLUMNS, PURGE_NOTICE_COPY } from '../src/database/migrations/1761500000031-PurgeNoticeChannels';
import { RESET_SQL } from './db-harness';
import { undoThrough } from './migration-steps';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const NAME = 'PurgeNoticeChannels1761500000031';
/** Migrations executed after 031 (undone and replayed with it by `undoThrough`); each has its own up/down/up test. */
const LATER = ['UsersAccountOrigin1761500000032', 'RetentionIndexes1761500000033', 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036'];
let db: Client;
let ds: DataSource;
let runId: string;
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const exists = async (t: string) => !!(await one(`SELECT to_regclass($1) AS t`, [t])).t;
const hasColumn = async (c: string) => !!(await one(`SELECT 1 AS x FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'account_purge_items' AND column_name = $1`, [c]));
const rerun = async () => (await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name);
const T1 = '2026-11-01T08:00:00.000Z';
const T2 = '2026-11-01T08:05:00.000Z';
async function item(stamps: { sms?: string; email?: string; app?: string; sent?: string } = {}): Promise<string> {
  const id = randomUUID();
  await db.query(`INSERT INTO account_purge_items (id, run_id, user_id, notice_sent_at) VALUES ($1, $2, $3, $4)`, [id, runId, randomUUID(), stamps.sent ?? null]);
  if (stamps.sms || stamps.email || stamps.app) {
    await db.query(`UPDATE account_purge_items SET notice_sms_at = $2, notice_email_at = $3, notice_app_at = $4 WHERE id = $1`, [id, stamps.sms ?? null, stamps.email ?? null, stamps.app ?? null]);
  }
  return id;
}
const stamps = async (id: string) => {
  const r = await one(`SELECT notice_sms_at AS s, notice_email_at AS e, notice_app_at AS a, notice_sent_at AS n FROM account_purge_items WHERE id = $1`, [id]);
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  return { sms: iso(r.s), email: iso(r.e), app: iso(r.a), sent: iso(r.n) };
};

beforeAll(async () => {
  /* eslint-disable-next-line @typescript-eslint/no-var-requires */
  const { createDataSource, runMigrations } = require('../src/database/data-source');
  db = new Client({ connectionString: TEST_DB });
  await db.connect();
  await db.query(RESET_SQL);
  await runMigrations(TEST_DB);
  ds = createDataSource(TEST_DB);
  await ds.initialize();
  runId = (await one(`INSERT INTO account_purge_runs (criteria_version) VALUES ('1.3.0') RETURNING id`)).id;
});
afterAll(async () => {
  await ds?.destroy();
  await db?.end();
});

describe('migration 031 PurgeNoticeChannels', () => {
  it('up: the three columns are nullable timestamptz, notice_sent_at and its index are unchanged', async () => {
    for (const c of PURGE_NOTICE_COLUMNS) {
      const col = await one(`SELECT data_type AS t, is_nullable AS n FROM information_schema.columns WHERE table_name = 'account_purge_items' AND column_name = $1`, [c]);
      expect(col).toEqual({ t: 'timestamp with time zone', n: 'YES' });
    }
    expect(await hasColumn('notice_sent_at')).toBe(true);
    expect((await one(`SELECT indexdef AS d FROM pg_indexes WHERE indexname = 'account_purge_items_due_idx'`)).d).toMatch(/notice_sent_at/);
  });

  it('two cycles down/up: stamped channels come back identical, other columns untouched, no copy left', async () => {
    const two = await item({ sms: T1, email: T2, sent: T1 });
    const app = await item({ app: T2 });
    const none = await item();
    const before = [await stamps(two), await stamps(app), await stamps(none)];
    for (let cycle = 1; cycle <= 2; cycle++) {
      expect(await undoThrough(ds, NAME)).toEqual([NAME, ...LATER]);
      for (const c of PURGE_NOTICE_COLUMNS) expect(await hasColumn(c)).toBe(false);
      expect(await hasColumn('notice_sent_at')).toBe(true);
      expect((await one(`SELECT notice_sent_at AS n FROM account_purge_items WHERE id = $1`, [two])).n.toISOString()).toBe(T1);
      expect((await one(`SELECT count(*)::int AS n FROM ${PURGE_NOTICE_COPY}`)).n).toBe(2); // the item without any stamp is not copied
      expect(await rerun()).toEqual([NAME, ...LATER]);
      expect([await stamps(two), await stamps(app), await stamps(none)]).toEqual(before);
      expect(await exists(PURGE_NOTICE_COPY)).toBe(false);
    }
    expect(before[0]).toEqual({ sms: T1, email: T2, app: null, sent: T1 });
    await db.query(`DELETE FROM account_purge_items`);
  });

  it('a down finding the copy already there refuses and changes nothing', async () => {
    const id = await item({ sms: T1 });
    await undoThrough(ds, LATER[0]); // 031 must be the last migration executed for this check
    await db.query(`CREATE SCHEMA IF NOT EXISTS rf_backup_trial`);
    await db.query(`CREATE TABLE ${PURGE_NOTICE_COPY} (id uuid)`);
    await expect(ds.undoLastMigration({ transaction: 'each' })).rejects.toThrow(/existe deja/);
    expect(await hasColumn('notice_sms_at')).toBe(true);
    expect((await stamps(id)).sms).toBe(T1);
    expect((await db.query(`SELECT name FROM typeorm_migrations ORDER BY id DESC LIMIT 1`)).rows[0].name).toBe(NAME);
    await db.query(`DROP TABLE ${PURGE_NOTICE_COPY}`);
    expect(await rerun()).toEqual(LATER);
    await db.query(`DELETE FROM account_purge_items`);
  });

  it('the up does not recreate a deleted item and keeps a stamp written meanwhile', async () => {
    const kept = await item({ sms: T1, email: T1 });
    const gone = await item({ sms: T1 });
    await undoThrough(ds, NAME);
    await db.query(`DELETE FROM account_purge_items WHERE id = $1`, [gone]);
    await db.query(`ALTER TABLE account_purge_items ADD COLUMN notice_sms_at timestamptz`);
    await db.query(`UPDATE account_purge_items SET notice_sms_at = $2 WHERE id = $1`, [kept, T2]);
    await db.query(`ALTER TABLE account_purge_items DROP COLUMN notice_sms_at`);
    await rerun();
    expect((await stamps(kept)).sms).toBe(T1);
    expect((await stamps(kept)).email).toBe(T1);
    expect(await one(`SELECT 1 AS x FROM account_purge_items WHERE id = $1`, [gone])).toBeUndefined();
    await db.query(`DELETE FROM account_purge_items`);
  });

  it('nothing to keep, nothing created: a down with no stamped item leaves no copy and no schema; a foreign copy of rf_backup_trial is never dropped', async () => {
    await undoThrough(ds, NAME);
    expect(await exists(PURGE_NOTICE_COPY)).toBe(false);
    expect(await one(`SELECT 1 AS x FROM pg_namespace WHERE nspname = 'rf_backup_trial'`)).toBeUndefined();
    await db.query(`CREATE SCHEMA rf_backup_trial`);
    await db.query(`CREATE TABLE rf_backup_trial.other_copy (id int)`);
    await rerun();
    expect(await exists('rf_backup_trial.other_copy')).toBe(true);
    await db.query(`DROP SCHEMA rf_backup_trial CASCADE`);
  });

  it('the schema holding only this copy is dropped by the up', async () => {
    await item({ app: T1 });
    await undoThrough(ds, NAME);
    expect(await exists(PURGE_NOTICE_COPY)).toBe(true);
    await rerun();
    expect(await one(`SELECT 1 AS x FROM pg_namespace WHERE nspname = 'rf_backup_trial'`)).toBeUndefined();
    await db.query(`DELETE FROM account_purge_items`);
  });
});
