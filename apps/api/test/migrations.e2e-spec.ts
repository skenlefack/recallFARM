/**
 * Migration SyncPushLocks (P0.1 sync-perf) : up / down / up sur une base amorcee (seed) avec des recus existants.
 */
import { mkdtempSync } from 'fs';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { Client } from 'pg';
import type { NestExpressApplication } from '@nestjs/platform-express';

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
      await ds.undoLastMigration({ transaction: 'each' });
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
      await ds.undoLastMigration({ transaction: 'each' });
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
});
