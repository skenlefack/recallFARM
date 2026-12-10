/**
 * Migration SyncPushLocks (P0.1 sync-perf) : up / down / up sur une base amorcee (seed) avec des recus existants.
 */
import { mkdtempSync } from 'fs';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { Client } from 'pg';
import { DataSource, MigrationInterface, QueryRunner } from 'typeorm';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { OPEN_PAYMENT_STATUSES } from '../src/billing/billing.service';
import { undoThrough } from './migration-steps';
import { RESET_SQL, appUrl, requireTwoRoles } from './db-harness';
import { SCOPE_HISTORY_FUNCTIONS } from '../src/database/migrations/1761500000018-MembershipScopeHistory';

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
const { runMigrations, createDataSource, dataSourceOptions, MIGRATIONS } = require('../src/database/data-source');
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
  await c.query(RESET_SQL);
  await c.end();
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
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
      expect(undone).toEqual(['MetricsPartialIndexes1761500000011', 'SyncCursorSafe1761500000013', 'ConsentsKeysetIndex1761500000014', 'AuditLogAppendOnly1761500000015', 'ConsentsSharedIndex1761500000016', 'DefinerFunctionsHardening1761500000017', 'MembershipScopeHistory1761500000018', 'ReminderRecomputePending1761500000019', 'PaymentAggregators1761500000021', 'AdminNotifications1761500000022', 'PasswordAuth1761500000025', 'TrialAccountColumns1761500000026', 'SignupTrialTables1761500000027', 'SignupPassword1761500000028', 'OutboundMessagesEmailIndexes1761500000029', 'OutboundMessagesEmailRecipient1761500000030', 'PurgeNoticeChannels1761500000031', 'UsersAccountOrigin1761500000032', 'RetentionIndexes1761500000033', 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036']); // undoThrough also undoes the later migrations, replayed below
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
      expect(undone).toEqual(['SyncCursorSafe1761500000013', 'ConsentsKeysetIndex1761500000014', 'AuditLogAppendOnly1761500000015', 'ConsentsSharedIndex1761500000016', 'DefinerFunctionsHardening1761500000017', 'MembershipScopeHistory1761500000018', 'ReminderRecomputePending1761500000019', 'PaymentAggregators1761500000021', 'AdminNotifications1761500000022', 'PasswordAuth1761500000025', 'TrialAccountColumns1761500000026', 'SignupTrialTables1761500000027', 'SignupPassword1761500000028', 'OutboundMessagesEmailIndexes1761500000029', 'OutboundMessagesEmailRecipient1761500000030', 'PurgeNoticeChannels1761500000031', 'UsersAccountOrigin1761500000032', 'RetentionIndexes1761500000033', 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036']); // the later migration too, replayed below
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
      expect(undone).toEqual(['ConsentsKeysetIndex1761500000014', 'AuditLogAppendOnly1761500000015', 'ConsentsSharedIndex1761500000016', 'DefinerFunctionsHardening1761500000017', 'MembershipScopeHistory1761500000018', 'ReminderRecomputePending1761500000019', 'PaymentAggregators1761500000021', 'AdminNotifications1761500000022', 'PasswordAuth1761500000025', 'TrialAccountColumns1761500000026', 'SignupTrialTables1761500000027', 'SignupPassword1761500000028', 'OutboundMessagesEmailIndexes1761500000029', 'OutboundMessagesEmailRecipient1761500000030', 'PurgeNoticeChannels1761500000031', 'UsersAccountOrigin1761500000032', 'RetentionIndexes1761500000033', 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036']);
      expect(await def()).toBeNull();
      expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(undone);
    } finally {
      await ds.destroy();
    }
    expect(await def()).toContain('(user_id, created_at DESC, id DESC)');
  });

  it('AuditLogAppendOnly (M11) : up, down, up ; UPDATE, TRUNCATE et DELETE recent refuses, DELETE de plus de 5 ans permis ; index prouves par EXPLAIN', async () => {
    const guard = async () => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid = 'audit_log'::regclass AND NOT tgisinternal`))[0].n;
    const idx = async () =>
      (await q<{ indexname: string }>(`SELECT indexname FROM pg_indexes WHERE tablename = 'audit_log' AND indexname LIKE 'audit_log_%' AND indexname <> 'audit_log_pkey' ORDER BY indexname`)).map((r) => r.indexname);
    const wanted = ['audit_log_actor_at_idx', 'audit_log_at_idx', 'audit_log_entity_idx', 'audit_log_farm_at_idx'];
    const marker = async () => (await q<{ c: string | null }>(`SELECT obj_description('audit_log'::regclass) AS c`))[0].c;
    expect(await marker()).toBe('rf:append-only');
    expect(await guard()).toBe(2);
    expect(await idx()).toEqual(wanted);

    const id = randomUUID();
    await q(`INSERT INTO audit_log (entity, entity_id, action, actor_id) VALUES ('farms', $1, 'delete', $2)`, [id, randomUUID()]);
    await expect(q(`UPDATE audit_log SET action = 'create' WHERE entity_id = $1`, [id])).rejects.toThrow(/ajout seul/);
    await expect(q(`DELETE FROM audit_log WHERE entity_id = $1`, [id])).rejects.toThrow(/ajout seul/);
    await expect(q(`TRUNCATE audit_log`)).rejects.toThrow(/ajout seul/);
    expect((await q(`SELECT 1 FROM audit_log WHERE entity_id = $1`, [id])).length).toBe(1);
    // Retention (GOV-07: 5 years) is the only way out, enforced by the trigger itself.
    const old = randomUUID();
    await q(`INSERT INTO audit_log (entity, entity_id, action, at) VALUES ('farms', $1, 'delete', now() - interval '5 years 1 day')`, [old]);
    await q(`DELETE FROM audit_log WHERE entity_id = $1`, [old]);
    expect((await q(`SELECT 1 FROM audit_log WHERE entity_id = $1`, [old])).length).toBe(0);

    // Indexes justified by EXPLAIN on a realistic volume: the plans use them (no sequential scan).
    await q(`INSERT INTO audit_log (entity, entity_id, action, actor_id, on_behalf_of_farm_id, at)
             SELECT 'farms', gen_random_uuid(), 'update', gen_random_uuid(), CASE WHEN g % 50 = 0 THEN gen_random_uuid() END, now() - (g || ' minutes')::interval
               FROM generate_series(1, 30000) g`);
    await q(`ANALYZE audit_log`);
    const plan = async (sql: string, p: unknown[]) => (await q<{ 'QUERY PLAN': string }>(`EXPLAIN ${sql}`, p)).map((r) => r['QUERY PLAN']).join(' ');
    expect(await plan(`SELECT * FROM audit_log WHERE entity = 'farms' AND entity_id = $1`, [id])).toMatch(/audit_log_entity_idx/);
    const actor = (await q<{ actor_id: string }>(`SELECT actor_id FROM audit_log WHERE actor_id IS NOT NULL LIMIT 1`))[0].actor_id;
    expect(await plan(`SELECT * FROM audit_log WHERE actor_id = $1 ORDER BY at DESC LIMIT 50`, [actor])).toMatch(/audit_log_actor_at_idx/);
    const farmId = (await q<{ f: string }>(`SELECT on_behalf_of_farm_id AS f FROM audit_log WHERE on_behalf_of_farm_id IS NOT NULL LIMIT 1`))[0].f;
    expect(await plan(`SELECT * FROM audit_log WHERE on_behalf_of_farm_id = $1 ORDER BY at DESC`, [farmId])).toMatch(/audit_log_farm_at_idx/);
    expect(await plan(`SELECT id FROM audit_log WHERE at < now() - interval '5 years' LIMIT 1000`, [])).toMatch(/audit_log_at_idx/);

    const ds = createDataSource(TEST_DB);
    await ds.initialize();
    try {
      const undone = await undoThrough(ds, 'AuditLogAppendOnly1761500000015');
      expect(undone).toEqual(['AuditLogAppendOnly1761500000015', 'ConsentsSharedIndex1761500000016', 'DefinerFunctionsHardening1761500000017', 'MembershipScopeHistory1761500000018', 'ReminderRecomputePending1761500000019', 'PaymentAggregators1761500000021', 'AdminNotifications1761500000022', 'PasswordAuth1761500000025', 'TrialAccountColumns1761500000026', 'SignupTrialTables1761500000027', 'SignupPassword1761500000028', 'OutboundMessagesEmailIndexes1761500000029', 'OutboundMessagesEmailRecipient1761500000030', 'PurgeNoticeChannels1761500000031', 'UsersAccountOrigin1761500000032', 'RetentionIndexes1761500000033', 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036']);
      expect(await guard()).toBe(0);
      expect(await marker()).toBeNull();
      expect(await idx()).toEqual([]);
      // Down keeps the evidence: the lines are still there (and can be corrected by an operator, which is the point of the return plan).
      expect((await q(`SELECT 1 FROM audit_log WHERE entity_id = $1`, [id])).length).toBe(1);
      // A line written by the former sync merge (whole rows, names and places) is cleaned by `up`, before the trigger exists: names of fields only.
      const old = randomUUID();
      await q(`INSERT INTO audit_log (entity, entity_id, action, diff) VALUES ('farms', $1, 'conflict_merge', $2::jsonb)`, [
        old,
        JSON.stringify({ server: { name: 'Ferme Secrete', locality: 'Quartier Secret', region: 'Centre' }, incoming: { name: 'Autre Nom', locality: 'Quartier Secret', region: 'Centre' } }),
      ]);
      expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(undone);
      const cleaned = (await q<{ diff: unknown }>(`SELECT diff FROM audit_log WHERE entity_id = $1`, [old]))[0].diff;
      expect(cleaned).toEqual({ fields: ['name'] });
      expect(JSON.stringify(cleaned)).not.toMatch(/Secret|Autre/);
    } finally {
      await ds.destroy();
    }
    expect(await guard()).toBe(2);
    expect(await marker()).toBe('rf:append-only');
    expect(await idx()).toEqual(wanted);
    await expect(q(`UPDATE audit_log SET action = 'create' WHERE entity_id = $1`, [id])).rejects.toThrow(/ajout seul/);
  });

  it('ConsentsSharedIndex: up, down, up ; index of the latest consent per (user, scope, organisation)', async () => {
    const def = async () => (await q<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE indexname = 'consents_shared_idx'`))[0]?.indexdef ?? null;
    expect(await def()).toContain('(user_id, scope, organisation_id, created_at DESC, id DESC)');
    const ds = createDataSource(TEST_DB);
    await ds.initialize();
    try {
      const undone = await undoThrough(ds, 'ConsentsSharedIndex1761500000016');
      expect(undone).toEqual(['ConsentsSharedIndex1761500000016', 'DefinerFunctionsHardening1761500000017', 'MembershipScopeHistory1761500000018', 'ReminderRecomputePending1761500000019', 'PaymentAggregators1761500000021', 'AdminNotifications1761500000022', 'PasswordAuth1761500000025', 'TrialAccountColumns1761500000026', 'SignupTrialTables1761500000027', 'SignupPassword1761500000028', 'OutboundMessagesEmailIndexes1761500000029', 'OutboundMessagesEmailRecipient1761500000030', 'PurgeNoticeChannels1761500000031', 'UsersAccountOrigin1761500000032', 'RetentionIndexes1761500000033', 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036']);
      expect(await def()).toBeNull();
      expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(undone);
    } finally {
      await ds.destroy();
    }
    expect(await def()).toContain('(user_id, scope, organisation_id, created_at DESC, id DESC)');
  });

  it('DefinerFunctionsHardening: up, down, up ; search_path epingle, EXECUTE retire a PUBLIC, fonction d age ; down rend la purge de la migration 015', async () => {
    const cfg = async () => (await q<{ conf: string | null }>(`SELECT proconfig::text AS conf FROM pg_proc WHERE proname = 'rf_purge_audit_log'`))[0]?.conf ?? null;
    const hasAge = async () => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'rf_sync_cursor_hold_age'`))[0].n;
    expect(await cfg()).toContain('search_path=pg_catalog, public, pg_temp');
    expect(await hasAge()).toBe(1);
    expect((await q<{ ok: boolean }>(`SELECT has_function_privilege('public', 'rf_purge_audit_log()', 'EXECUTE') AS ok`))[0].ok).toBe(false);
    expect((await q<{ age: number }>(`SELECT rf_sync_cursor_hold_age() AS age`))[0].age).toBe(0);
    const ds = createDataSource(TEST_DB);
    await ds.initialize();
    try {
      const undone = await undoThrough(ds, 'DefinerFunctionsHardening1761500000017');
      expect(undone).toEqual(['DefinerFunctionsHardening1761500000017', 'MembershipScopeHistory1761500000018', 'ReminderRecomputePending1761500000019', 'PaymentAggregators1761500000021', 'AdminNotifications1761500000022', 'PasswordAuth1761500000025', 'TrialAccountColumns1761500000026', 'SignupTrialTables1761500000027', 'SignupPassword1761500000028', 'OutboundMessagesEmailIndexes1761500000029', 'OutboundMessagesEmailRecipient1761500000030', 'PurgeNoticeChannels1761500000031', 'UsersAccountOrigin1761500000032', 'RetentionIndexes1761500000033', 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036']);
      expect(await cfg()).toContain('search_path=public');
      expect(await cfg()).not.toContain('pg_catalog');
      expect(await hasAge()).toBe(0);
      expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(undone);
      expect(await cfg()).toContain('pg_catalog');
      expect(await hasAge()).toBe(1);
    } finally {
      await ds.destroy();
    }
  });

  it('MembershipScopeHistory (m-7, revue v8) : up, down, up ; down garde la table hors de portee de rf_app, up la reprend et complete l amorce ; rf_app en lecture seule', async () => {
    const where = async () => (await q<{ t: string | null }>(`SELECT n.nspname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relname = 'membership_scope_history'`))[0]?.t ?? null;
    const allFns = ['rf_purge_membership_scope_history', 'rf_scope_history_guard', 'rf_scope_history_purgeable', 'rf_scope_visible_farms', 'rf_sync_record_visible', 'rf_sync_revoked_farm_ids'];
    const fns = async () => (await q<{ proname: string }>(`SELECT proname FROM pg_proc WHERE proname = ANY($1) ORDER BY proname`, [allFns])).map((r) => r.proname);
    expect(await where()).toBe('public');
    expect(await fns()).toEqual(allFns);
    for (const fn of SCOPE_HISTORY_FUNCTIONS) {
      expect((await q<{ ok: boolean }>(`SELECT has_function_privilege('public', $1, 'EXECUTE') AS ok`, [fn]))[0].ok).toBe(false);
      expect((await q<{ conf: string }>(`SELECT proconfig::text AS conf FROM pg_proc WHERE oid = $1::regprocedure`, [fn]))[0].conf).toContain('search_path=pg_catalog, public, pg_temp');
    }

    // Former data: an organisation, a sharing owner, an agent who sees the farm now, an agent taken out of the scope (trace in audit_log only),
    // a vétérinaire who was a member while the sharing held; and, NOT to be engraved (MIN-2): a farm of another organisation whose owner
    // consented to the first one, and an agent whose membership ended before the consent was given.
    const user = async () => (await q<{ id: string }>(`INSERT INTO users (phone) VALUES ($1) RETURNING id`, [`+2376920${String(Math.floor(Math.random() * 1e5)).padStart(5, '0')}`]))[0].id;
    const o = (await q<{ id: string }>(`INSERT INTO organisations (name, country, currency) VALUES ('Coop migration 018', 'CM', 'XAF') RETURNING id`))[0].id;
    const ob = (await q<{ id: string }>(`INSERT INTO organisations (name, country, currency) VALUES ('Coop migration 018 B', 'CM', 'XAF') RETURNING id`))[0].id;
    const owner = await user();
    const [seeing, removed, vet, ended] = [await user(), await user(), await user(), await user()];
    const farm = randomUUID();
    const farmB = randomUUID();
    await q(`INSERT INTO memberships (user_id, organisation_id, role, status) VALUES ($1, $2, 'membre', 'actif')`, [owner, o]);
    await q(`INSERT INTO memberships (user_id, organisation_id, role, farmer_scope, status, created_at, deleted_at) VALUES ($1, $2, 'agent', $3::jsonb, 'retire', now() - interval '3 days', now() - interval '2 days')`, [ended, o, JSON.stringify([farm])]);
    for (const scope of ['partage_organisation', 'partage_veterinaire']) {
      await q(`INSERT INTO consents (user_id, organisation_id, scope, granted, text_version) VALUES ($1, $2, $3, true, 'v1')`, [owner, o, scope]);
    }
    await q(`INSERT INTO farms (id, owner_id, organisation_id, name, speculations, country, currency) VALUES ($1, $2, $3, 'Ferme 018', ARRAY['volaille'], 'CM', 'XAF')`, [farm, owner, o]);
    await q(`INSERT INTO farms (id, owner_id, organisation_id, name, speculations, country, currency) VALUES ($1, $2, $3, 'Ferme 018 B', ARRAY['volaille'], 'CM', 'XAF')`, [farmB, owner, ob]);
    await q(`INSERT INTO memberships (user_id, organisation_id, role, farmer_scope, status) VALUES ($1, $2, 'agent', $3::jsonb, 'actif')`, [seeing, o, JSON.stringify([farm, farmB])]);
    const removedM = (await q<{ id: string }>(`INSERT INTO memberships (user_id, organisation_id, role, status) VALUES ($1, $2, 'agent', 'actif') RETURNING id`, [removed, o]))[0].id;
    await q(`INSERT INTO audit_log (entity, entity_id, action, diff) VALUES ('memberships', $1, 'update', $2::jsonb)`, [removedM, JSON.stringify({ removed_farm_ids: [farm, farmB] })]);
    await q(`INSERT INTO memberships (user_id, organisation_id, role, status, created_at) VALUES ($1, $2, 'veterinaire', 'retire', now() - interval '1 day')`, [vet, o]);
    const recorded = async (f = farm) =>
      (await q<{ user_id: string }>(`SELECT user_id FROM membership_scope_history WHERE farm_id = $1 ORDER BY user_id`, [f])).map((r) => r.user_id);
    // A line only a pull could have written (not derivable from the current state nor from audit_log): it must survive down/up (MIN-4).
    const pulled = randomUUID();
    await q(`INSERT INTO membership_scope_history (user_id, farm_id, organisation_id, first_role) VALUES ($1, $2, $3, 'veterinaire')`, [pulled, farm, o]);

    const ds = createDataSource(TEST_DB);
    await ds.initialize();
    try {
      const undone = await undoThrough(ds, 'MembershipScopeHistory1761500000018');
      expect(undone).toEqual(['MembershipScopeHistory1761500000018', 'ReminderRecomputePending1761500000019', 'PaymentAggregators1761500000021', 'AdminNotifications1761500000022', 'PasswordAuth1761500000025', 'TrialAccountColumns1761500000026', 'SignupTrialTables1761500000027', 'SignupPassword1761500000028', 'OutboundMessagesEmailIndexes1761500000029', 'OutboundMessagesEmailRecipient1761500000030', 'PurgeNoticeChannels1761500000031', 'UsersAccountOrigin1761500000032', 'RetentionIndexes1761500000033', 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036']);
      expect(await where()).toBe('rf_backup');
      expect(await fns()).toEqual([]);
      expect((await q<{ t: string | null }>(`SELECT to_regclass('scope_history_retention_proofs')::text AS t`))[0].t).toBeNull();
      // C-MIN-4: a copy kept by the first version of the branch (membership_id, role) is renamed when taken back.
      await q(`ALTER TABLE rf_backup.membership_scope_history RENAME COLUMN first_role TO role`);
      await q(`ALTER TABLE rf_backup.membership_scope_history RENAME COLUMN first_membership_id TO membership_id`);
      // Out of reach of the application role during the rollback window.
      const role = process.env.DB_APP_ROLE;
      if (role) expect((await q<{ ok: boolean }>(`SELECT has_schema_privilege($1, 'rf_backup', 'USAGE') AS ok`, [role]))[0].ok).toBe(false);
      // Down touches no business data.
      expect((await q(`SELECT 1 FROM memberships WHERE organisation_id = $1`, [o])).length).toBe(5);
      expect((await q(`SELECT 1 FROM audit_log WHERE entity_id = $1`, [removedM])).length).toBe(1);
      expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(undone);
    } finally {
      await ds.destroy();
    }
    expect(await where()).toBe('public');
    expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_namespace WHERE nspname = 'rf_backup'`))[0].n).toBe(0);
    expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'membership_scope_history' AND column_name IN ('first_role', 'first_membership_id')`))[0].n).toBe(2);
    expect((await q<{ t: string | null }>(`SELECT to_regclass('scope_history_retention_proofs')::text AS t`))[0].t).toBe('scope_history_retention_proofs');
    expect(await fns()).toEqual(allFns);
    expect(await recorded()).toEqual([seeing, removed, vet, pulled].sort());
    expect(await recorded(farmB)).toEqual([]);
    expect((await q(`SELECT 1 FROM membership_scope_history WHERE user_id = ANY($1)`, [[owner, ended]])).length).toBe(0);
    // The rights of the application role: withdrawn by the migration itself (MIN-5), and by the grants replayed after the migrations.
    if (requireTwoRoles()) {
      const role = process.env.DB_APP_ROLE as string;
      const priv = async (p: string) => (await q<{ ok: boolean }>(`SELECT has_table_privilege($1, 'membership_scope_history', $2) AS ok`, [role, p]))[0].ok;
      for (const p of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) expect(await priv(p)).toBe(false); // before the grants block
      await runMigrations(TEST_DB);
      expect(await priv('SELECT')).toBe(true);
      for (const p of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) expect(await priv(p)).toBe(false);
      for (const p of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) {
        expect((await q<{ ok: boolean }>(`SELECT has_table_privilege($1, 'scope_history_retention_proofs', $2) AS ok`, [role, p]))[0].ok).toBe(false);
      }
      expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM information_schema.column_privileges WHERE grantee = $1 AND table_name = 'membership_scope_history' AND privilege_type = 'INSERT'`, [role]))[0].n).toBe(0);
      const exec = async (fn: string) => (await q<{ ok: boolean }>(`SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok`, [role, fn]))[0].ok;
      expect(await exec('rf_sync_record_visible(uuid)')).toBe(true);
      expect(await exec('rf_sync_revoked_farm_ids(uuid, uuid[], bigint)')).toBe(true);
      expect(await exec('rf_purge_membership_scope_history()')).toBe(false);
      expect(await exec('rf_scope_visible_farms(uuid)')).toBe(false);
      expect(await exec('rf_scope_history_purgeable(uuid, uuid)')).toBe(false);
    }
  });

  it('ReminderRecomputePending (Q-PAR-WF-08) : up, down, up ; la table existe, down la retire sans toucher aux donnees metier, rf_app la lit et l ecrit', async () => {
    const exists = async () => (await q<{ t: string | null }>(`SELECT to_regclass('reminder_recompute_pending')::text AS t`))[0].t;
    expect(await exists()).toBe('reminder_recompute_pending');
    const ds = createDataSource(TEST_DB);
    await ds.initialize();
    try {
      const undone = await undoThrough(ds, 'ReminderRecomputePending1761500000019');
      expect(undone).toEqual(['ReminderRecomputePending1761500000019', 'PaymentAggregators1761500000021', 'AdminNotifications1761500000022', 'PasswordAuth1761500000025', 'TrialAccountColumns1761500000026', 'SignupTrialTables1761500000027', 'SignupPassword1761500000028', 'OutboundMessagesEmailIndexes1761500000029', 'OutboundMessagesEmailRecipient1761500000030', 'PurgeNoticeChannels1761500000031', 'UsersAccountOrigin1761500000032', 'RetentionIndexes1761500000033', 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036']);
      expect(await exists()).toBeNull();
      expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(undone);
    } finally {
      await ds.destroy();
    }
    expect(await exists()).toBe('reminder_recompute_pending');
    if (requireTwoRoles()) {
      await runMigrations(TEST_DB); // grants of the application role replayed
      const role = process.env.DB_APP_ROLE as string;
      for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        expect((await q<{ ok: boolean }>(`SELECT has_table_privilege($1, 'reminder_recompute_pending', $2) AS ok`, [role, p]))[0].ok).toBe(true);
      }
    }
  });

  it('PasswordAuth (D-13, ADR-020) : up remplit phone_verified_at des comptes prouves ; CHECKs du hache et des jetons ; down garde tout dans rf_backup_password, up le rend ; up, down, up', async () => {
    const BACKUP = 'rf_backup_password';
    const hash = `$scrypt$v=1$ln=15,r=8,p=3$${'A'.repeat(22)}$${'B'.repeat(43)}`;
    const cols = async () => (await q<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'users' AND column_name IN ('password_hash', 'password_changed_at', 'phone_verified_at') ORDER BY 1`)).map((r) => r.column_name);
    const tableIn = async (schema: string) => (await q<{ t: string | null }>(`SELECT to_regclass('${schema}.auth_link_tokens')::text AS t`))[0].t;
    expect(await cols()).toEqual(['password_changed_at', 'password_hash', 'phone_verified_at']);

    // Back-fill : un compte prouve par un code recoit phone_verified_at ; aucun mot de passe n'est touche.
    const [verified] = await q<{ id: string }>(`INSERT INTO users (phone, country, otp_verified, account_status) VALUES ('+237690770001', 'CM', true, 'actif') RETURNING id`);
    const [unproven] = await q<{ id: string }>(`INSERT INTO users (phone, country, otp_verified, account_status) VALUES ('+237690770002', 'CM', false, 'actif') RETURNING id`);
    expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM users WHERE password_hash IS NOT NULL`))[0].n).toBe(0);

    // CHECKs : forme du hache, jetons.
    await expect(q(`UPDATE users SET password_hash = 'motdepasse-en-clair' WHERE id = $1`, [verified.id])).rejects.toThrow(/users_password_hash_format_ck/);
    await q(`UPDATE users SET password_hash = $2, password_changed_at = now(), phone_verified_at = '2026-01-02T03:04:05Z' WHERE id = $1`, [verified.id, hash]);
    await expect(q(`INSERT INTO auth_link_tokens (purpose, token_hash, expires_at) VALUES ('password_reset', 'h1', now())`)).rejects.toThrow(/auth_link_tokens_reset_user_ck/);
    await expect(q(`INSERT INTO auth_link_tokens (purpose, token_hash, expires_at) VALUES ('email_verify', 'h2', now())`)).rejects.toThrow(/auth_link_tokens_verify_owner_ck/);
    await expect(q(`INSERT INTO auth_link_tokens (purpose, user_id, token_hash, delivery, expires_at) VALUES ('password_reset', $1, 'h3', 'operator', now())`, [verified.id])).rejects.toThrow(/auth_link_tokens_operator_ck/);
    await expect(q(`INSERT INTO auth_link_tokens (purpose, user_id, token_hash, delivery, expires_at) VALUES ('mauvais', $1, 'h4', 'email', now())`, [verified.id])).rejects.toThrow(/check/);
    await q(`INSERT INTO auth_link_tokens (purpose, user_id, token_hash, delivery, operator, expires_at) VALUES ('password_reset', $1, 'hash-garde', 'operator', 'Ops', now() + interval '1 hour')`, [verified.id]);
    await expect(q(`INSERT INTO auth_link_tokens (purpose, user_id, token_hash, expires_at) VALUES ('password_reset', $1, 'hash-garde', now())`, [verified.id])).rejects.toThrow(/auth_link_tokens_hash_uq/);
    // Supprimer le compte supprime ses jetons.
    const [gone] = await q<{ id: string }>(`INSERT INTO users (phone, country, account_status) VALUES ('+237690770003', 'CM', 'actif') RETURNING id`);
    await q(`INSERT INTO auth_link_tokens (purpose, user_id, token_hash, expires_at) VALUES ('password_reset', $1, 'hash-cascade', now())`, [gone.id]);
    await q(`DELETE FROM users WHERE id = $1`, [gone.id]);
    expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM auth_link_tokens WHERE token_hash = 'hash-cascade'`))[0].n).toBe(0);

    const ds = createDataSource(TEST_DB);
    await ds.initialize();
    try {
      for (let cycle = 0; cycle < 2; cycle++) {
        const undone = await undoThrough(ds, 'PasswordAuth1761500000025');
        expect(undone).toEqual(['PasswordAuth1761500000025', 'TrialAccountColumns1761500000026', 'SignupTrialTables1761500000027', 'SignupPassword1761500000028', 'OutboundMessagesEmailIndexes1761500000029', 'OutboundMessagesEmailRecipient1761500000030', 'PurgeNoticeChannels1761500000031', 'UsersAccountOrigin1761500000032', 'RetentionIndexes1761500000033', 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036']); // 026 et 027 s'executent apres 025 : elles partent avec elle
        expect(await cols()).toEqual([]);
        expect(await tableIn('public')).toBeNull();
        expect(await tableIn(BACKUP)).toBe(`${BACKUP}.auth_link_tokens`);
        const kept = await q<{ id: string; password_hash: string | null }>(`SELECT id, password_hash FROM ${BACKUP}.users_password`);
        expect(kept.find((k) => k.id === verified.id)).toMatchObject({ password_hash: hash });
        expect(kept.find((k) => k.id === unproven.id)).toBeUndefined(); // rien a garder pour un compte sans valeur
        expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM ${BACKUP}.auth_link_tokens WHERE token_hash = 'hash-garde'`))[0].n).toBe(1);
        expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(undone);
        expect(await cols()).toEqual(['password_changed_at', 'password_hash', 'phone_verified_at']);
        expect(await tableIn('public')).toBe('auth_link_tokens');
        expect(await q(`SELECT 1 FROM pg_namespace WHERE nspname = '${BACKUP}'`)).toHaveLength(0); // le schema de retour est vide : supprime
      }
    } finally {
      await ds.destroy();
    }
    const [back] = await q<{ password_hash: string; phone_verified_at: Date; password_changed_at: Date | null }>(`SELECT password_hash, phone_verified_at, password_changed_at FROM users WHERE id = $1`, [verified.id]);
    expect(back.password_hash).toBe(hash);
    expect(back.phone_verified_at.toISOString()).toBe('2026-01-02T03:04:05.000Z'); // la valeur d'avant (pas created_at) est rendue
    expect(back.password_changed_at).not.toBeNull();
    expect((await q<{ phone_verified_at: Date | null }>(`SELECT phone_verified_at FROM users WHERE id = $1`, [unproven.id]))[0].phone_verified_at).toBeNull();
    expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM auth_link_tokens WHERE token_hash = 'hash-garde'`))[0].n).toBe(1);
  });

  it('PasswordAuth ne depend que du schema de main : une migration plus ancienne arrivant apres elle est executee par TypeORM', async () => {
    // Constat sur TypeORM, pas une pratique : interdit par A-02 point 10 (026 et 027 portent des horodatages APRES 025, voir la garde de numerotation).
    class LateRegisteredOldStampMigration1761500000020 implements MigrationInterface {
      name = 'LateRegisteredOldStampMigration1761500000020';
      async up(qr: QueryRunner): Promise<void> {
        await qr.query('CREATE TABLE zz_older_migration (id int)');
      }
      async down(qr: QueryRunner): Promise<void> {
        await qr.query('DROP TABLE zz_older_migration');
      }
    }
    const names = async () => (await q<{ name: string }>(`SELECT name FROM typeorm_migrations ORDER BY id`)).map((r) => r.name);
    expect(await names()).toContain('PasswordAuth1761500000025');
    const ds = new DataSource({ ...dataSourceOptions(TEST_DB, { extra: { max: 2 } }), migrations: [...MIGRATIONS, LateRegisteredOldStampMigration1761500000020] });
    await ds.initialize();
    try {
      expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(['LateRegisteredOldStampMigration1761500000020']);
      expect((await q<{ t: string | null }>(`SELECT to_regclass('zz_older_migration')::text AS t`))[0].t).toBe('zz_older_migration');
      const done = await names();
      expect(done.indexOf('LateRegisteredOldStampMigration1761500000020')).toBeGreaterThan(done.indexOf('PasswordAuth1761500000025')); // executee APRES, malgre son horodatage plus ancien
      expect(await ds.runMigrations({ transaction: 'each' })).toEqual([]);
    } finally {
      await ds.destroy();
    }
    await q('DROP TABLE zz_older_migration');
    await q(`DELETE FROM typeorm_migrations WHERE name = 'LateRegisteredOldStampMigration1761500000020'`);
  });

  it('PasswordAuth : une sauvegarde ancienne dans rf_backup_password, ou une table vivante en double, fait REFUSER la migration avec un message (rien n est change)', async () => {
    const ds = createDataSource(TEST_DB);
    await ds.initialize();
    try {
      // down : sauvegarde d'un down precedent jamais reprise.
      await q(`CREATE SCHEMA rf_backup_password`);
      await q(`CREATE TABLE rf_backup_password.auth_link_tokens (id int)`);
      await expect(undoThrough(ds, 'PasswordAuth1761500000025')).rejects.toThrow(/contient deja une sauvegarde.*rien n'est change/);
      expect((await q<{ t: string | null }>(`SELECT to_regclass('public.auth_link_tokens')::text AS t`))[0].t).toBe('auth_link_tokens'); // intact (026 et 027, deja defaites, sont separees : une transaction chacune)
      expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'password_hash'`))[0].n).toBe(1);
      await q(`DROP SCHEMA rf_backup_password CASCADE`);
      // up : sauvegarde ET table vivante.
      await undoThrough(ds, 'PasswordAuth1761500000025');
      await q(`CREATE TABLE public.auth_link_tokens (id int)`);
      await expect(ds.runMigrations({ transaction: 'each' })).rejects.toThrow(/existent : rien n'est change/);
      await q(`DROP TABLE public.auth_link_tokens`);
      expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(['PasswordAuth1761500000025', 'TrialAccountColumns1761500000026', 'SignupTrialTables1761500000027', 'SignupPassword1761500000028', 'OutboundMessagesEmailIndexes1761500000029', 'OutboundMessagesEmailRecipient1761500000030', 'PurgeNoticeChannels1761500000031', 'UsersAccountOrigin1761500000032', 'RetentionIndexes1761500000033', 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036']);
    } finally {
      await ds.destroy();
    }
  });
});
