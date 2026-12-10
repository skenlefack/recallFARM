/**
 * DI-EM-01 (D-14): migration 1761500000029 (OutboundMessagesEmailIndexes). Up, down, up; the shape of the two partial indexes; EXPLAIN of the
 * three filter keys of the `rappels-email` specification (last bounce of an account, reminder idempotence, alert idempotence) on a volume of
 * 300 000 rows (EMAIL_IDX_ROWS to change it; the 3 M of the lot are run by hand, see the README).
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import type { DataSource } from 'typeorm';
import { OUTBOUND_ALERT_INDEX, OUTBOUND_RECIPIENT_USER_INDEX } from '../src/database/migrations/1761500000029-OutboundMessagesEmailIndexes';
import { RESET_SQL } from './db-harness';
import { undoThrough } from './migration-steps';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const NAME = 'OutboundMessagesEmailIndexes1761500000029';
/** 029 and the migration that follows it (030, DI-EM-03): undoThrough undoes everything executed after NAME, the next run replays both. */
const ALL = [NAME, 'OutboundMessagesEmailRecipient1761500000030', 'PurgeNoticeChannels1761500000031', 'UsersAccountOrigin1761500000032', 'RetentionIndexes1761500000033', 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036'];
const ROWS = Number(process.env.EMAIL_IDX_ROWS || 300000);
let db: Client;
let ds: DataSource;
const executedNames = async () => (await db.query(`SELECT name FROM typeorm_migrations`)).rows.map((r: { name: string }) => r.name);
const def = async (name: string) => (await db.query(`SELECT indexdef FROM pg_indexes WHERE indexname = $1`, [name])).rows[0]?.indexdef as string | undefined;
/** EXPLAIN of a query with its parameters inlined as literals (EXPLAIN cannot plan a parameter of unknown type). */
async function plan(sql: string, params: unknown[]): Promise<string> {
  const inlined = sql.replace(/\$(\d+)/g, (_m, n) => `'${String(params[Number(n) - 1])}'`);
  const rows = (await db.query(`EXPLAIN ${inlined}`)).rows as Array<Record<string, string>>;
  return rows.map((r) => r['QUERY PLAN']).join('\n');
}

async function explainPrepared(stmt: string): Promise<string> {
  return ((await db.query(`EXPLAIN ${stmt}`)).rows as Array<Record<string, string>>).map((r) => r['QUERY PLAN']).join(' | ');
}
const LAST_BOUNCE = `SELECT 1 FROM outbound_messages WHERE recipient_user_id = $1 AND channel = 'email' AND status = 'rebondi' AND queued_at >= now() - interval '30 days' LIMIT 1`;
const LAST_BOUNCE_MANY = `SELECT recipient_user_id, max(queued_at) FROM outbound_messages WHERE recipient_user_id = ANY($1::uuid[]) AND channel = 'email' AND status = 'rebondi' AND queued_at >= now() - interval '30 days' GROUP BY recipient_user_id`;
/** E-mails of the local day per account (max_email_per_day): accounts of the pass, e-mail channel, reminder template, window of the day. */
const EMAIL_CAP = `SELECT recipient_user_id, count(*)::int AS n FROM outbound_messages WHERE recipient_user_id = ANY($1::uuid[]) AND channel = 'email' AND template_code = 'rappel_email' AND queued_at >= $2 AND queued_at < $3 GROUP BY recipient_user_id`;
const REMINDER_ROW = `SELECT id FROM outbound_messages WHERE reminder_id = $1 AND plan_offset = $2 AND channel = 'email'`;
const ALERT_ROW = `SELECT id FROM outbound_messages WHERE alert_event_id = $1 AND channel = 'email'`;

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

describe('migration 029 OutboundMessagesEmailIndexes', () => {
  it('creates the two partial indexes with the exact columns and predicates', async () => {
    expect(await def(OUTBOUND_RECIPIENT_USER_INDEX)).toMatch(/\(recipient_user_id, channel, queued_at\) WHERE \(recipient_user_id IS NOT NULL\)/);
    expect(await def(OUTBOUND_ALERT_INDEX)).toMatch(/\(alert_event_id, channel\) WHERE \(alert_event_id IS NOT NULL\)/);
    expect(await def('outbound_reminder_idx')).toMatch(/\(reminder_id, plan_offset, channel\)/); // idempotence of the reminders: already there
  });

  it('up, down, up: the down drops the two indexes and keeps every row; the next up brings them back', async () => {
    const id = randomUUID();
    await db.query(`INSERT INTO outbound_messages (id, recipient_user_id, recipient_phone, channel, template_code) VALUES ($1, $2, 'x', 'email', 'rappel_email')`, [id, randomUUID()]);
    expect(await undoThrough(ds, NAME)).toEqual(ALL);
    expect(await def(OUTBOUND_RECIPIENT_USER_INDEX)).toBeUndefined();
    expect(await def(OUTBOUND_ALERT_INDEX)).toBeUndefined();
    expect((await db.query(`SELECT 1 FROM outbound_messages WHERE id = $1`, [id])).rowCount).toBe(1);
    expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(ALL);
    expect(await def(OUTBOUND_RECIPIENT_USER_INDEX)).toBeDefined();
    expect(await def(OUTBOUND_ALERT_INDEX)).toBeDefined();
    // a second cycle changes nothing
    expect(await undoThrough(ds, NAME)).toEqual(ALL);
    expect(await def(OUTBOUND_RECIPIENT_USER_INDEX)).toBeUndefined();
    expect(await def(OUTBOUND_ALERT_INDEX)).toBeUndefined();
    expect((await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(ALL);
    expect(await def(OUTBOUND_RECIPIENT_USER_INDEX)).toBeDefined();
    expect(await def(OUTBOUND_ALERT_INDEX)).toBeDefined();
    expect((await db.query(`SELECT 1 FROM outbound_messages WHERE id = $1`, [id])).rowCount).toBe(1);
  });

  describe('a same-named object left behind is never taken for ours (CREATE INDEX IF NOT EXISTS skips it)', () => {
    afterEach(async () => {
      await db.query(`DELETE FROM outbound_messages`);
      await db.query(`DROP INDEX IF EXISTS ${OUTBOUND_ALERT_INDEX}`);
      await db.query(`DROP INDEX IF EXISTS ${OUTBOUND_RECIPIENT_USER_INDEX}`);
      await ds.runMigrations({ transaction: 'each' }); // back to the migrated state (029 is no longer in typeorm_migrations after the failed up)
    });
    it('an INVALID index (a CONCURRENTLY build that failed) stops the up with a clear message, and nothing is recorded', async () => {
      await undoThrough(ds, NAME);
      const alert = randomUUID();
      for (let i = 0; i < 2; i++) await db.query(`INSERT INTO outbound_messages (alert_event_id, recipient_phone, channel, template_code) VALUES ($1, 'x', 'email', 'a')`, [alert]);
      await expect(db.query(`CREATE UNIQUE INDEX CONCURRENTLY ${OUTBOUND_ALERT_INDEX} ON outbound_messages (alert_event_id, channel) WHERE alert_event_id IS NOT NULL`)).rejects.toThrow();
      expect((await db.query(`SELECT i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = $1`, [OUTBOUND_ALERT_INDEX])).rows[0].indisvalid).toBe(false);
      await expect(ds.runMigrations({ transaction: 'each' })).rejects.toThrow(new RegExp(`${OUTBOUND_ALERT_INDEX}.*invalide`));
      expect(await executedNames()).not.toContain(NAME);
      expect(await def(OUTBOUND_RECIPIENT_USER_INDEX)).toBeUndefined(); // the first index was rolled back with the transaction
    });
    it('an index of the same name with another definition stops the up and names the expected definition', async () => {
      await undoThrough(ds, NAME);
      await db.query(`CREATE INDEX ${OUTBOUND_RECIPIENT_USER_INDEX} ON outbound_messages (recipient_user_id)`);
      await expect(ds.runMigrations({ transaction: 'each' })).rejects.toThrow(new RegExp(`${OUTBOUND_RECIPIENT_USER_INDEX}.*autre definition`));
      expect(await executedNames()).not.toContain(NAME);
    });
  });

  it(`EXPLAIN on ${ROWS} rows: the three filter keys use an index, not a sequential scan`, async () => {
    await db.query(`TRUNCATE outbound_messages`);
    await db.query(
      `INSERT INTO outbound_messages (reminder_id, alert_event_id, recipient_user_id, recipient_phone, channel, template_code, status, plan_offset, queued_at)
       SELECT CASE WHEN g % 10 < 9 THEN gen_random_uuid() END, CASE WHEN g % 10 = 9 THEN gen_random_uuid() END,
              ('00000000-0000-4000-8000-' || lpad((g % 20000)::text, 12, '0'))::uuid,
              'x', CASE WHEN g % 3 = 0 THEN 'sms' ELSE 'email' END, 'rappel_email', (ARRAY['delivre','envoye','rebondi','echoue'])[1 + g % 4], g % 4,
              now() - ((g % 90) || ' days')::interval
         FROM generate_series(1, $1::int) g`,
      [ROWS],
    );
    await db.query(`ANALYZE outbound_messages`);
    const user = '00000000-0000-4000-8000-000000000007';
    const one = (await db.query(`SELECT reminder_id, plan_offset FROM outbound_messages WHERE reminder_id IS NOT NULL LIMIT 1`)).rows[0];
    const alert = (await db.query(`SELECT alert_event_id FROM outbound_messages WHERE alert_event_id IS NOT NULL LIMIT 1`)).rows[0];
    const p1 = await plan(LAST_BOUNCE, [user]);
    // eslint-disable-next-line no-console
    console.log(`EXPLAIN apres (dernier rebond)\n${p1}`);
    expect(p1).toContain(OUTBOUND_RECIPIENT_USER_INDEX);
    expect(p1).not.toContain('Seq Scan');
    const p2 = await plan(REMINDER_ROW, [one.reminder_id, one.plan_offset]);
    expect(p2).toContain('outbound_reminder_idx');
    expect(p2).not.toContain('Seq Scan');
    const p3 = await plan(ALERT_ROW, [alert.alert_event_id]);
    expect(p3).toContain(OUTBOUND_ALERT_INDEX);
    expect(p3).not.toContain('Seq Scan');
    // m3: the same probes as PREPARED statements with a generic plan (what a driver with prepared statements ends up using after 5 runs): still the indexes
    await db.query(`SET plan_cache_mode = force_generic_plan`);
    try {
      await db.query(`PREPARE last_bounce(uuid) AS ${LAST_BOUNCE}`);
      await db.query(`PREPARE many_bounce(uuid[]) AS ${LAST_BOUNCE_MANY}`);
      await db.query(`PREPARE email_cap(uuid[], timestamptz, timestamptz) AS ${EMAIL_CAP}`);
      const g1 = await explainPrepared(`EXECUTE last_bounce('${user}')`);
      expect(g1).toContain(OUTBOUND_RECIPIENT_USER_INDEX);
      expect(g1).not.toContain('Seq Scan');
      const g2 = await explainPrepared(`EXECUTE many_bounce(ARRAY['${user}']::uuid[])`);
      expect(g2).toContain(OUTBOUND_RECIPIENT_USER_INDEX);
      expect(g2).not.toContain('Seq Scan');
      const g3 = await explainPrepared(`EXECUTE email_cap(ARRAY['${user}']::uuid[], now() - interval '1 day', now())`);
      expect(g3).toContain(OUTBOUND_RECIPIENT_USER_INDEX);
      expect(g3).not.toContain('Seq Scan');
      // the cap query run with real values answers (one account, one day)
      await db.query(`EXECUTE email_cap(ARRAY['${user}']::uuid[], now() - interval '100 days', now())`);
    } finally {
      await db.query(`DEALLOCATE ALL`);
      await db.query(`RESET plan_cache_mode`);
    }
    // and without the indexes the same probes scan the table (the reason for the migration)
    await undoThrough(ds, NAME);
    await db.query(`ANALYZE outbound_messages`);
    const before = await plan(LAST_BOUNCE, [user]);
    // eslint-disable-next-line no-console
    console.log(`EXPLAIN avant (dernier rebond)\n${before}`);
    expect(before).toContain('Seq Scan');
    expect(await plan(ALERT_ROW, [alert.alert_event_id])).toContain('Seq Scan');
    await ds.runMigrations({ transaction: 'each' });
  }, 180000);
});
