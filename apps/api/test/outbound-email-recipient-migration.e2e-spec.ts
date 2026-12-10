/**
 * DI-EM-03 (D-14): migration 1761500000030 (OutboundMessagesEmailRecipient), `migration_030.test` of the rappels-email specification.
 * Up, down, up, two cycles: an sms row (number kept), an old e-mail row WITH a number (kept), an e-mail row without number (NULL given back at the up),
 * an sms row without number (refused, 23514), a pre-existing copy (refused), '***' after the down.
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import type { DataSource } from 'typeorm';
import { OUTBOUND_BACKUP_SCHEMA, OUTBOUND_EMAIL_PHONE_COPY, OUTBOUND_PHONE_CHECK } from '../src/database/migrations/1761500000030-OutboundMessagesEmailRecipient';
import { RESET_SQL } from './db-harness';
import { undoThrough } from './migration-steps';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const NAME = 'OutboundMessagesEmailRecipient1761500000030';
/** Migrations executed after 030 (undone and replayed with it by `undoThrough`); each has its own up/down/up test. */
const LATER = ['PurgeNoticeChannels1761500000031', 'UsersAccountOrigin1761500000032', 'RetentionIndexes1761500000033', 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036'];
let db: Client;
let ds: DataSource;
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const exists = async (t: string) => !!(await one(`SELECT to_regclass($1) AS t`, [t])).t;
const phoneOf = async (id: string) => (await one(`SELECT recipient_phone AS p FROM outbound_messages WHERE id = $1`, [id])).p as string | null;
const nullable = async () => (await one(`SELECT is_nullable AS n FROM information_schema.columns WHERE table_name = 'outbound_messages' AND column_name = 'recipient_phone'`)).n as string;
async function row(channel: string, phone: string | null): Promise<string> {
  const id = randomUUID();
  await db.query(`INSERT INTO outbound_messages (id, recipient_user_id, recipient_phone, channel, template_code) VALUES ($1, $2, $3, $4, 'rappel')`, [id, randomUUID(), phone, channel]);
  return id;
}
const rerun = async () => (await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name);
/** SQLSTATE of a failing statement (the server speaks French: a message is never asserted). */
const code = async (p: Promise<unknown>): Promise<string | undefined> => {
  try {
    await p;
    return undefined;
  } catch (e) {
    return (e as { code?: string }).code;
  }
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
});
afterAll(async () => {
  await ds?.destroy();
  await db?.end();
});

describe('migration 030 OutboundMessagesEmailRecipient', () => {
  it('up: the number is nullable for an e-mail only; every other channel still needs one (23514)', async () => {
    expect(await nullable()).toBe('YES');
    await row('sms', '+237690000001');
    await row('email', null);
    await row('email', '+237690000002');
    expect(await code(row('sms', null))).toBe('23514');
    expect(await code(row('whatsapp', null))).toBe('23514');
    expect((await one(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = $1`, [OUTBOUND_PHONE_CHECK])).d).toMatch(/channel = 'email'.*recipient_phone IS NOT NULL/);
    await db.query(`DELETE FROM outbound_messages`);
  });

  it('two cycles down/up: sms and old e-mail numbers kept, NULL e-mail rows get the marker at the down and NULL back at the up', async () => {
    const sms = await row('sms', '+237690000001');
    const oldEmail = await row('email', '+237690000002');
    const noPhone = await row('email', null);
    const noPhone2 = await row('email', null);
    for (let cycle = 1; cycle <= 2; cycle++) {
      expect(await undoThrough(ds, NAME)).toEqual([NAME, ...LATER]);
      expect(await nullable()).toBe('NO');
      expect(await phoneOf(sms)).toBe('+237690000001');
      expect(await phoneOf(oldEmail)).toBe('+237690000002');
      expect(await phoneOf(noPhone)).toBe('***');
      expect(await phoneOf(noPhone2)).toBe('***');
      expect((await one(`SELECT count(*)::int AS n FROM ${OUTBOUND_EMAIL_PHONE_COPY}`)).n).toBe(2);
      expect(await code(db.query(`INSERT INTO outbound_messages (recipient_phone, channel, template_code) VALUES (NULL, 'email', 'x')`))).toBe('23502'); // NOT NULL again
      expect(await rerun()).toEqual([NAME, ...LATER]);
      expect(await nullable()).toBe('YES');
      expect(await phoneOf(sms)).toBe('+237690000001');
      expect(await phoneOf(oldEmail)).toBe('+237690000002');
      expect(await phoneOf(noPhone)).toBeNull();
      expect(await phoneOf(noPhone2)).toBeNull();
      expect(await exists(OUTBOUND_EMAIL_PHONE_COPY)).toBe(false);
      expect(await one(`SELECT 1 AS x FROM pg_namespace WHERE nspname = $1`, [OUTBOUND_BACKUP_SCHEMA])).toBeUndefined();
      expect(await code(row('sms', null))).toBe('23514');
    }
    await db.query(`DELETE FROM outbound_messages`);
  });

  it('a down finding the copy already there refuses and changes nothing', async () => {
    const noPhone = await row('email', null);
    await undoThrough(ds, LATER[0]); // the later migrations first: 030 must be the last one executed for this check
    await db.query(`CREATE SCHEMA IF NOT EXISTS ${OUTBOUND_BACKUP_SCHEMA}`);
    await db.query(`CREATE TABLE ${OUTBOUND_EMAIL_PHONE_COPY} (id uuid)`);
    await expect(ds.undoLastMigration({ transaction: 'each' })).rejects.toThrow(/existe deja/);
    expect(await nullable()).toBe('YES');
    expect(await phoneOf(noPhone)).toBeNull();
    expect((await db.query(`SELECT name FROM typeorm_migrations ORDER BY id DESC LIMIT 1`)).rows[0].name).toBe(NAME);
    await db.query(`DROP SCHEMA ${OUTBOUND_BACKUP_SCHEMA} CASCADE`);
    expect(await rerun()).toEqual(LATER);
    await db.query(`DELETE FROM outbound_messages`);
  });

  it('the up gives NULL back only to a row of the copy that still holds the marker on the e-mail channel (a number written meanwhile is kept)', async () => {
    const kept = await row('email', null);
    const rewritten = await row('email', null);
    const gone = await row('email', null);
    await undoThrough(ds, NAME);
    await db.query(`UPDATE outbound_messages SET recipient_phone = '+237690000009' WHERE id = $1`, [rewritten]); // the old code wrote a real number meanwhile
    await db.query(`DELETE FROM outbound_messages WHERE id = $1`, [gone]);
    await rerun();
    expect(await phoneOf(kept)).toBeNull();
    expect(await phoneOf(rewritten)).toBe('+237690000009');
    expect(await one(`SELECT 1 AS x FROM outbound_messages WHERE id = $1`, [gone])).toBeUndefined(); // not recreated
    await db.query(`DELETE FROM outbound_messages`);
  });

  it('the purge of the retention leaves an e-mail row without number and without body alone (nothing to anonymise)', async () => {
    const id = await row('email', null);
    await db.query(`UPDATE outbound_messages SET recipient_phone = '***', body = NULL WHERE queued_at < now() + interval '1 day' AND (recipient_phone <> '***' OR body IS NOT NULL)`);
    expect(await phoneOf(id)).toBeNull();
    await db.query(`DELETE FROM outbound_messages`);
  });
});
