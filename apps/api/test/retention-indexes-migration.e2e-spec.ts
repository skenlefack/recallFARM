/**
 * DI-07 (BE-12, Q-ESSAI-10, Q-ESSAI-22): migration 1761500000033 (RetentionIndexes). Up, down, up (two cycles, rows kept), the shape of the two partial
 * indexes, refusal of an invalid or differently defined object of the same name (names the index), and EXPLAIN of the two queries of the retention
 * (e-mail journal at 90 days, trial fingerprints of the accounts deleted for 24 months) on a volume (RETENTION_IDX_ROWS to change it), before and after.
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import type { DataSource } from 'typeorm';
import { OUTBOUND_EMAIL_RETENTION_INDEX, USERS_DELETED_INDEX } from '../src/database/migrations/1761500000033-RetentionIndexes';
import { RESET_SQL } from './db-harness';
import { undoThrough } from './migration-steps';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const NAME = 'RetentionIndexes1761500000033';
const ROWS = Number(process.env.RETENTION_IDX_ROWS || 300000);
let db: Client;
let ds: DataSource;
const executedNames = async () => (await db.query(`SELECT name FROM typeorm_migrations`)).rows.map((r: { name: string }) => r.name);
const def = async (name: string) => (await db.query(`SELECT indexdef FROM pg_indexes WHERE indexname = $1`, [name])).rows[0]?.indexdef as string | undefined;
const rerun = async () => (await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name);
/** Estimated total cost of the plan (the planner's own unit): the proof that the index makes the query cheaper, not only that it is chosen. */
const cost = async (sql: string): Promise<number> => ((await db.query(`EXPLAIN (FORMAT JSON) ${sql}`)).rows[0]['QUERY PLAN'] as Array<{ Plan: { 'Total Cost': number } }>)[0].Plan['Total Cost'];
const plan = async (sql: string): Promise<string> => ((await db.query(`EXPLAIN ${sql}`)).rows as Array<Record<string, string>>).map((r) => r['QUERY PLAN']).join('\n');

/** BE-12 (a): e-mail rows still attached to an account, older than 90 days (the anonymisation clears recipient_user_id: a treated row leaves the index). */
const EMAIL_90 = `SELECT id FROM outbound_messages WHERE channel = 'email' AND recipient_user_id IS NOT NULL AND queued_at < now() - interval '90 days'`;
const EMAIL_90_UPDATE = `UPDATE outbound_messages SET recipient_phone = CASE WHEN recipient_phone IS NULL THEN NULL ELSE '***' END, body = NULL, recipient_user_id = NULL WHERE channel = 'email' AND recipient_user_id IS NOT NULL AND queued_at < now() - interval '90 days'`;
/** BE-12 (b): trial fingerprints of the accounts deleted more than 24 months ago. */
const GRANTS_24 = `SELECT g.id FROM trial_grants g JOIN users u ON u.id = g.user_id WHERE u.deleted_at IS NOT NULL AND u.deleted_at < now() - interval '24 months'`;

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

describe('migration 033 RetentionIndexes', () => {
  it('up creates the two partial indexes with the exact column and predicate', async () => {
    expect(await def(OUTBOUND_EMAIL_RETENTION_INDEX)).toMatch(/ON public\.outbound_messages USING btree \(queued_at\) WHERE .*channel.*'email'.*recipient_user_id IS NOT NULL/);
    expect(await def(USERS_DELETED_INDEX)).toMatch(/ON public\.users USING btree \(deleted_at\) WHERE \(deleted_at IS NOT NULL\)/);
  });

  it('two cycles up, down, up: the down drops exactly the two indexes and keeps every row', async () => {
    const mail = randomUUID();
    await db.query(`INSERT INTO outbound_messages (id, recipient_user_id, recipient_phone, channel, template_code) VALUES ($1, $2, NULL, 'email', 'rappel_email')`, [mail, randomUUID()]);
    const user = randomUUID();
    await db.query(`INSERT INTO users (id, phone, deleted_at) VALUES ($1, '+237690077001', now())`, [user]);
    for (let cycle = 1; cycle <= 2; cycle++) {
      expect(await undoThrough(ds, NAME)).toEqual([NAME, 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036']);
      expect(await def(OUTBOUND_EMAIL_RETENTION_INDEX)).toBeUndefined();
      expect(await def(USERS_DELETED_INDEX)).toBeUndefined();
      expect((await db.query(`SELECT 1 FROM outbound_messages WHERE id = $1`, [mail])).rowCount).toBe(1);
      expect((await db.query(`SELECT 1 FROM users WHERE id = $1`, [user])).rowCount).toBe(1);
      expect(await rerun()).toEqual([NAME, 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036']);
      expect(await def(OUTBOUND_EMAIL_RETENTION_INDEX)).toBeDefined();
      expect(await def(USERS_DELETED_INDEX)).toBeDefined();
    }
    await db.query(`DELETE FROM outbound_messages`);
    await db.query(`DELETE FROM users WHERE id = $1`, [user]);
  });

  describe('a same-named object left behind is never taken for ours (CREATE INDEX IF NOT EXISTS skips it)', () => {
    afterEach(async () => {
      await db.query(`DROP INDEX IF EXISTS ${OUTBOUND_EMAIL_RETENTION_INDEX}`);
      await db.query(`DROP INDEX IF EXISTS ${USERS_DELETED_INDEX}`);
      await db.query(`DELETE FROM users WHERE phone LIKE '+23769007%'`);
      await rerun(); // back to the migrated state (033 is no longer in typeorm_migrations after the failed up)
    });
    it('an INVALID index (a CONCURRENTLY build that failed) stops the up and names the index; nothing is recorded, the first index is rolled back', async () => {
      await undoThrough(ds, NAME);
      await db.query(`INSERT INTO users (phone, deleted_at) VALUES ('+237690077002', '2020-01-01T00:00:00Z'), ('+237690077003', '2020-01-01T00:00:00Z')`);
      await expect(db.query(`CREATE UNIQUE INDEX CONCURRENTLY ${USERS_DELETED_INDEX} ON users (deleted_at) WHERE deleted_at IS NOT NULL`)).rejects.toThrow();
      expect((await db.query(`SELECT i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = $1`, [USERS_DELETED_INDEX])).rows[0].indisvalid).toBe(false);
      await expect(rerun()).rejects.toThrow(new RegExp(`${USERS_DELETED_INDEX}.*invalide`));
      expect(await executedNames()).not.toContain(NAME);
      expect(await def(OUTBOUND_EMAIL_RETENTION_INDEX)).toBeUndefined(); // rolled back with the transaction of the migration
    });
    it('an index of the same name with another definition stops the up and names it', async () => {
      await undoThrough(ds, NAME);
      await db.query(`CREATE INDEX ${OUTBOUND_EMAIL_RETENTION_INDEX} ON outbound_messages (queued_at)`);
      await expect(rerun()).rejects.toThrow(new RegExp(`${OUTBOUND_EMAIL_RETENTION_INDEX}.*autre definition`));
      expect(await executedNames()).not.toContain(NAME);
    });
    it('a same-named index with the right column but a weaker predicate is refused too', async () => {
      await undoThrough(ds, NAME);
      await db.query(`CREATE INDEX ${USERS_DELETED_INDEX} ON users (deleted_at)`);
      await expect(rerun()).rejects.toThrow(new RegExp(`${USERS_DELETED_INDEX}.*autre definition`));
      expect(await executedNames()).not.toContain(NAME);
    });
  });

  it(`EXPLAIN on ${ROWS} e-mail rows: the two retention queries use the partial indexes; without them they scan the table`, async () => {
    await db.query(`TRUNCATE outbound_messages`);
    // ~1 row in 20 is older than 90 days (the rest is the quarter to come), 2/3 e-mail, a third of them already anonymised (no account any more)
    await db.query(
      `INSERT INTO outbound_messages (recipient_user_id, recipient_phone, channel, template_code, queued_at)
       SELECT CASE WHEN g % 3 = 1 THEN NULL ELSE gen_random_uuid() END, CASE WHEN g % 3 = 1 THEN '***' ELSE '+237690000001' END, CASE WHEN g % 5 = 0 THEN 'sms' ELSE 'email' END,
              'rappel_email', CASE WHEN g % 20 = 0 THEN now() - interval '91 days' - ((g % 400) || ' days')::interval ELSE now() - ((g % 89) || ' days')::interval END
         FROM generate_series(1, $1::int) g`,
      [ROWS],
    );
    await db.query(`UPDATE outbound_messages SET recipient_phone = 'x' WHERE channel <> 'email' AND recipient_phone IS NULL`);
    await db.query(`ANALYZE outbound_messages`);
    const after = await plan(EMAIL_90);
    // eslint-disable-next-line no-console
    console.log(`EXPLAIN apres (journal e-mail a 90 jours)\n${after}`);
    expect(after).toContain(OUTBOUND_EMAIL_RETENTION_INDEX);
    expect(after).not.toContain('Seq Scan');
    expect(await plan(EMAIL_90_UPDATE)).toContain(OUTBOUND_EMAIL_RETENTION_INDEX);
    const emailAfter = await cost(EMAIL_90);

    // trial fingerprints of the accounts deleted for 24 months: few deleted users among many
    await db.query(`DELETE FROM users`);
    await db.query(
      `INSERT INTO users (phone, deleted_at, account_status)
       SELECT '+2376' || lpad(g::text, 9, '0'), CASE WHEN g % 50 = 0 THEN now() - ((g % 40) || ' months')::interval END, 'actif' FROM generate_series(1, 60000) g`,
    );
    await db.query(`TRUNCATE trial_grants`);
    await db.query(
      `INSERT INTO trial_grants (phone_hmac, email_hmac, hash_key_id, user_id, trial_code, source)
       SELECT md5(u.id::text) || md5(u.id::text || 'p'), md5(u.id::text || 'e') || md5(u.id::text || 'q'), 'k1', u.id, 'decouverte', 'email_verify' FROM users u`,
    );
    await db.query(`ANALYZE users`);
    await db.query(`ANALYZE trial_grants`);
    const grants = await plan(GRANTS_24);
    // eslint-disable-next-line no-console
    console.log(`EXPLAIN apres (empreintes d'essai a 24 mois)\n${grants}`);
    expect(grants).toContain(USERS_DELETED_INDEX);
    expect(grants).not.toMatch(/Seq Scan on users/);
    const grantsAfter = await cost(GRANTS_24);

    await undoThrough(ds, NAME);
    await db.query(`ANALYZE outbound_messages`);
    await db.query(`ANALYZE users`);
    const before = await plan(EMAIL_90);
    // eslint-disable-next-line no-console
    console.log(`EXPLAIN avant (journal e-mail a 90 jours)\n${before}`);
    // without the partial index the planner falls back on outbound_recipient_idx (queued_at is its SECOND column: the whole index is read) or on the table
    expect(before).not.toContain(OUTBOUND_EMAIL_RETENTION_INDEX);
    expect(await cost(EMAIL_90)).toBeGreaterThan(emailAfter);
    const grantsBefore = await plan(GRANTS_24);
    // eslint-disable-next-line no-console
    console.log(`EXPLAIN avant (empreintes d'essai a 24 mois)
${grantsBefore}`);
    expect(grantsBefore).toMatch(/Seq Scan on users/);
    expect(await cost(GRANTS_24)).toBeGreaterThan(grantsAfter);
    await rerun();
    await db.query(`TRUNCATE outbound_messages`);
    await db.query(`TRUNCATE trial_grants`);
    await db.query(`DELETE FROM users`);
  }, 240000);
});
