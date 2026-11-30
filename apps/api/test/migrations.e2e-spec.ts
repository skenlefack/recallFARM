/**
 * Migration SyncPushLocks (P0.1 sync-perf) : up / down / up sur une base amorcee (seed) avec des recus existants.
 */
import { mkdtempSync } from 'fs';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { Client } from 'pg';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { OPEN_PAYMENT_STATUSES } from '../src/billing/billing.service';
import { undoThrough } from './migration-steps';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
Object.assign(process.env, {
  NODE_ENV: 'test',
  TZ: 'Africa/Douala',
  DATABASE_URL: TEST_DB,
  OTP_DEV_ECHO: 'true',
  SCHEDULER_ENABLED: 'false',
  PAYMENT_SIM_AUTOCONFIRM_MS: '0',
  KEYS_DIR: mkdtempSync(`${tmpdir()}/rf-keys-`),
  EXPORTS_DIR: mkdtempSync(`${tmpdir()}/rf-exports-`),
});
delete process.env.REDIS_URL;

/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../src/config');
const { runMigrations, createDataSource } = require('../src/database/data-source');
const { createApp } = require('../src/bootstrap');
const { runSeed } = require('../src/seed/seed');
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;

async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  try {
    return (await c.query(sql, params)).rows as T[];
  } finally {
    await c.end();
  }
}
const pkColumns = async () =>
  (
    await q<{ attname: string }>(
      `SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
        WHERE i.indrelid = 'sync_receipts'::regclass AND i.indisprimary ORDER BY a.attname`,
    )
  ).map((r) => r.attname);

beforeAll(async () => {
  reloadConfig();
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: TEST_DB, logger: false });
  await app.init();
  await runSeed(app);
  await app.close();
});

describe('migration SyncPushLocks (up / down / up)', () => {
  it('RG-SYN-01 : up cree les baux et la cle a 4 colonnes ; down la remet a 2 colonnes sans erreur malgre des recus en double ; up de nouveau', async () => {
    expect(await pkColumns()).toEqual(['client_rev', 'device_id', 'entity_id', 'user_id']);
    expect((await q(`SELECT to_regclass('sync_push_locks') AS t`))[0].t).toBe('sync_push_locks');

    const id = randomUUID();
    const user = randomUUID();
    for (const dev of ['dA', 'dB']) {
      await q(`INSERT INTO sync_receipts (entity, entity_id, client_rev, device_id, user_id, outcome) VALUES ('expenses', $1, 2, $2, $3, '{}')`, [id, dev, user]);
    }

    const ds = createDataSource(TEST_DB);
    await ds.initialize();
    try {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      await undoThrough(ds, 'SyncPushLocks1761500000006');
      expect(warn.mock.calls.flat().join(' ')).toContain('1 duplicate sync_receipts removed');
      warn.mockRestore();
      expect(await pkColumns()).toEqual(['client_rev', 'entity_id']);
      expect((await q(`SELECT to_regclass('sync_push_locks') AS t`))[0].t).toBeNull();
      expect((await q(`SELECT count(*)::int AS n FROM sync_receipts WHERE entity_id = $1`, [id]))[0].n).toBe(1);
      // Old receipts written before the migration may have no user and no device (nullable columns).
      const legacy = randomUUID();
      await q(`INSERT INTO sync_receipts (entity, entity_id, client_rev, device_id, user_id, outcome) VALUES ('expenses', $1, 1, NULL, NULL, '{}')`, [legacy]);
      await ds.runMigrations({ transaction: 'each' });
      const mig = (await q<{ device_id: string; user_id: string }>(`SELECT device_id, user_id FROM sync_receipts WHERE entity_id = $1`, [legacy]))[0];
      expect(mig).toEqual({ device_id: '', user_id: '00000000-0000-0000-0000-000000000000' });
      await undoThrough(ds, 'SyncPushLocks1761500000006');
      const back = (await q<{ device_id: string | null; user_id: string | null }>(`SELECT device_id, user_id FROM sync_receipts WHERE entity_id = $1`, [legacy]))[0];
      expect(back).toEqual({ device_id: null, user_id: null });
      await ds.runMigrations({ transaction: 'each' });
    } finally {
      await ds.destroy();
    }
    expect(await pkColumns()).toEqual(['client_rev', 'device_id', 'entity_id', 'user_id']);
    expect((await q(`SELECT to_regclass('sync_push_locks') AS t`))[0].t).toBe('sync_push_locks');
    expect((await q(`SELECT count(*)::int AS n FROM sync_receipts WHERE entity_id = $1`, [id]))[0].n).toBe(1);
  });

  it('MoneyCurrencyCheck: up stops on an amount without currency (listed, unchanged), then holds the invariant ; up, down, up', async () => {
    const [mv] = await q<{ id: string; currency: string }>(`SELECT id::text AS id, currency FROM stock_movements WHERE unit_cost_minor IS NOT NULL ORDER BY id LIMIT 1`);
    expect(mv).toBeDefined();
    const ds = createDataSource(TEST_DB);
    await ds.initialize();
    try {
      const undone = await undoThrough(ds, 'MoneyCurrencyCheck1761500000007');
      await q(`UPDATE stock_movements SET currency = NULL WHERE id = $1`, [mv.id]);
      await expect(ds.runMigrations({ transaction: 'each' })).rejects.toThrow(new RegExp(`sans devise.*stock_movements : .*${mv.id}`));
      expect((await q(`SELECT currency FROM stock_movements WHERE id = $1`, [mv.id]))[0].currency).toBeNull();
      // The operator restores the currency, then the migration passes.
      await q(`UPDATE stock_movements SET currency = $2 WHERE id = $1`, [mv.id, mv.currency]);
      expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(undone);
      await expect(q(`UPDATE stock_movements SET currency = NULL WHERE id = $1`, [mv.id])).rejects.toThrow(/stock_movements_unit_cost_currency_ck/);
      await undoThrough(ds, 'MoneyCurrencyCheck1761500000007');
      await q(`UPDATE stock_movements SET currency = NULL, unit_cost_minor = NULL WHERE id = $1`, [mv.id]);
      await ds.runMigrations({ transaction: 'each' });
      await q(`UPDATE stock_movements SET currency = $2, unit_cost_minor = 260 WHERE id = $1`, [mv.id, mv.currency]);
    } finally {
      await ds.destroy();
    }
    const ck = await q(`SELECT conname FROM pg_constraint WHERE conname IN ('health_events_cost_currency_ck', 'stock_movements_unit_cost_currency_ck') ORDER BY conname`);
    expect(ck.map((c) => c.conname)).toEqual(['health_events_cost_currency_ck', 'stock_movements_unit_cost_currency_ck']);
  });

  it('RecomputeIndexes: up, down, up (indexes of the recomputation filter keys)', async () => {
    const names = async () =>
      (await q<{ indexname: string }>(`SELECT indexname FROM pg_indexes WHERE indexname IN ('reminders_protocol_open_idx', 'param_publications_version_action_idx') ORDER BY indexname`)).map((r) => r.indexname);
    expect(await names()).toEqual(['param_publications_version_action_idx', 'reminders_protocol_open_idx']);
    const ds = createDataSource(TEST_DB);
    await ds.initialize();
    try {
      const undone = await undoThrough(ds, 'RecomputeIndexes1761500000010');
      expect(await names()).toEqual([]);
      expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(undone);
    } finally {
      await ds.destroy();
    }
    expect(await names()).toEqual(['param_publications_version_action_idx', 'reminders_protocol_open_idx']);
  });

  it('MetricsPartialIndexes: up, down, up ; the gauges of /v1/metrics read the partial indexes ; the payment predicate lists OPEN_PAYMENT_STATUSES', async () => {
    const defs = async () =>
      Object.fromEntries((await q<{ indexname: string; indexdef: string }>(`SELECT indexname, indexdef FROM pg_indexes WHERE indexname IN ('outbound_pending_idx', 'payments_open_age_idx')`)).map((r) => [r.indexname, r.indexdef]));
    const before = await defs();
    expect(Object.keys(before).sort()).toEqual(['outbound_pending_idx', 'payments_open_age_idx']);
    for (const st of OPEN_PAYMENT_STATUSES) expect(before.payments_open_age_idx).toContain(`'${st}'`);
    expect(before.payments_open_age_idx.match(/'[a-z_]+'::text/g)).toHaveLength(OPEN_PAYMENT_STATUSES.length);
    const ds = createDataSource(TEST_DB);
    await ds.initialize();
    try {
      const undone = await undoThrough(ds, 'MetricsPartialIndexes1761500000011');
      expect(undone).toEqual(['MetricsPartialIndexes1761500000011', 'SyncCursorSafe1761500000013', 'ConsentsKeysetIndex1761500000014', 'ConsentsSharedIndex1761500000016']); // undoThrough also undoes the later migrations, replayed below
      expect(await defs()).toEqual({});
      expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(undone);
    } finally {
      await ds.destroy();
    }
    expect(await defs()).toEqual(before);
    // The two queries of MetricsService use the indexes (planner forced away from the sequential scan: the tables are tiny here).
    const plan = async (sql: string) => {
      const c = new Client({ connectionString: TEST_DB });
      await c.connect();
      try {
        await c.query('SET enable_seqscan = off');
        return (await c.query(`EXPLAIN ${sql}`)).rows.map((r) => r['QUERY PLAN']).join(' ');
      } finally {
        await c.end();
      }
    };
    expect(await plan(`SELECT channel, count(*), min(queued_at) FROM outbound_messages WHERE status = 'en_file' GROUP BY channel`)).toContain('outbound_pending_idx');
    const list = OPEN_PAYMENT_STATUSES.map((st) => `'${st}'`).join(', ');
    expect(await plan(`SELECT created_at FROM payments WHERE status IN (${list}) ORDER BY created_at LIMIT 1`)).toContain('payments_open_age_idx');
  });

  it('SyncCursorSafe: up, down, up ; down restaure le trigger d origine (plus de verrou par version, plus de rf_sync_safe_cursor), up le remet', async () => {
    const hasFn = async (n: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_proc WHERE proname = '${n}'`))[0].n;
    const trigger = async () => (await q<{ src: string }>(`SELECT prosrc AS src FROM pg_proc WHERE proname = 'rf_bump_sync_version'`))[0].src;
    expect(await hasFn('rf_sync_safe_cursor')).toBe(1);
    expect(await trigger()).toContain('pg_advisory_xact_lock_shared');
    // The proof of the cursor (comment of the migration) assumes CACHE 1: with a cache, a backend serves values below last_value.
    expect((await q<{ cache_size: string }>(`SELECT cache_size::text FROM pg_sequences WHERE sequencename = 'sync_version_seq'`))[0].cache_size).toBe('1');
    expect(await trigger()).not.toContain('pg_advisory_lock(-1)');
    expect((await q<{ src: string }>(`SELECT prosrc AS src FROM pg_proc WHERE proname = 'rf_sync_safe_cursor'`))[0].src).toContain('pg_is_in_recovery()'); // not safe on a replica: it refuses // no session lock: nothing can outlive a cancelled statement
    const ds = createDataSource(TEST_DB);
    await ds.initialize();
    try {
      const undone = await undoThrough(ds, 'SyncCursorSafe1761500000013');
      expect(undone).toEqual(['SyncCursorSafe1761500000013', 'ConsentsKeysetIndex1761500000014', 'ConsentsSharedIndex1761500000016']); // the later migration too, replayed below
      expect(await hasFn('rf_sync_safe_cursor')).toBe(0);
      expect(await trigger()).not.toContain('advisory');
      expect(await trigger()).toContain("nextval('sync_version_seq')");
      expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(undone);
    } finally {
      await ds.destroy();
    }
    expect(await hasFn('rf_sync_safe_cursor')).toBe(1);
    expect(await trigger()).toContain('pg_advisory_xact_lock_shared');
    expect(Number((await q<{ v: string }>(`SELECT rf_sync_safe_cursor()::text AS v`))[0].v)).toBeGreaterThan(0);
  });

  it('ConsentsKeysetIndex: up, down, up ; index of the keyset pagination of GET /me/consents (user_id, created_at DESC, id DESC)', async () => {
    const def = async () => (await q<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE indexname = 'consents_user_created_id_idx'`))[0]?.indexdef ?? null;
    expect(await def()).toContain('(user_id, created_at DESC, id DESC)');
    const ds = createDataSource(TEST_DB);
    await ds.initialize();
    try {
      const undone = await undoThrough(ds, 'ConsentsKeysetIndex1761500000014');
      expect(undone).toEqual(['ConsentsKeysetIndex1761500000014', 'ConsentsSharedIndex1761500000016']);
      expect(await def()).toBeNull();
      expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(undone);
    } finally {
      await ds.destroy();
    }
    expect(await def()).toContain('(user_id, created_at DESC, id DESC)');
  });

  it('ConsentsSharedIndex: up, down, up ; index of the latest consent per (user, scope, organisation)', async () => {
    const def = async () => (await q<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE indexname = 'consents_shared_idx'`))[0]?.indexdef ?? null;
    expect(await def()).toContain('(user_id, scope, organisation_id, created_at DESC, id DESC)');
    const ds = createDataSource(TEST_DB);
    await ds.initialize();
    try {
      const undone = await undoThrough(ds, 'ConsentsSharedIndex1761500000016');
      expect(undone).toEqual(['ConsentsSharedIndex1761500000016']);
      expect(await def()).toBeNull();
      expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(undone);
    } finally {
      await ds.destroy();
    }
    expect(await def()).toContain('(user_id, scope, organisation_id, created_at DESC, id DESC)');
  });
});
